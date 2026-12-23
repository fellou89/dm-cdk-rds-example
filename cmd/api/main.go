// The browser calls API Gateway. Only this Lambda opens a PostgreSQL connection.
package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/url"
	"os"
	"strings"
	"time"

	"example.com/dm-cdk-rds-example/internal/db"
	"github.com/aws/aws-lambda-go/events"
	"github.com/aws/aws-lambda-go/lambda"
	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/service/secretsmanager"
	"github.com/jackc/pgx/v5"
)

func main() { lambda.Start(handler) }

func response(status int, body any) events.APIGatewayV2HTTPResponse {
	encoded, _ := json.Marshal(body)
	return events.APIGatewayV2HTTPResponse{StatusCode: status, Body: string(encoded),
		Headers: map[string]string{"content-type": "application/json", "cache-control": "no-store"}}
}

func handler(ctx context.Context, event events.APIGatewayV2HTTPRequest) (events.APIGatewayV2HTTPResponse, error) {
	// Gateway verifies JWT signatures/issuer/audience/expiry/scopes BEFORE invoking
	// Lambda. This guard also prevents processing an unauthenticated test event.
	auth := event.RequestContext.Authorizer
	if auth == nil || auth.JWT == nil || auth.JWT.Claims["sub"] == "" || auth.JWT.Claims["token_use"] != "access" {
		return response(401, map[string]string{"error": "An access token is required"}), nil
	}
	method := event.RequestContext.HTTP.Method
	if event.RawPath != "/widgets" || (method != "GET" && method != "POST") {
		return response(404, map[string]string{"error": "Route not found"}), nil
	}
	var name string
	if method == "POST" {
		var err error
		name, err = widgetName(event)
		if err != nil {
			return response(400, map[string]string{"error": err.Error()}), nil
		}
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	conn, err := connect(ctx)
	if err != nil {
		// Do not log tokens, secret JSON, request bodies or credential-bearing URLs.
		log.Printf("database connection failed; request=%s", event.RequestContext.RequestID)
		return response(500, map[string]string{"error": "Database connection failed"}), nil
	}
	defer conn.Close(context.Background())
	queries := db.New(conn)
	if method == "POST" {
		// sqlc generated a parameterized INSERT; names are never concatenated into SQL.
		widget, err := queries.CreateWidget(ctx, name)
		if err != nil {
			return response(500, map[string]string{"error": "Could not create widget"}), nil
		}
		return response(201, widget), nil
	}
	widgets, err := queries.ListWidgets(ctx)
	if err != nil {
		return response(500, map[string]string{"error": "Could not read widgets"}), nil
	}
	if widgets == nil {
		widgets = []db.Widget{}
	}
	return response(200, widgets), nil
}

func widgetName(event events.APIGatewayV2HTTPRequest) (string, error) {
	if len(event.Body) > 8192 {
		return "", errors.New("Request body is too large")
	}
	body := event.Body
	if event.IsBase64Encoded {
		decoded, err := base64.StdEncoding.DecodeString(body)
		if err != nil {
			return "", errors.New("Invalid request encoding")
		}
		body = string(decoded)
	}
	var input struct {
		Name string `json:"name"`
	}
	decoder := json.NewDecoder(strings.NewReader(body))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&input); err != nil {
		return "", errors.New("Expected JSON with a name field")
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		return "", errors.New("Expected one JSON object")
	}
	input.Name = strings.TrimSpace(input.Name)
	if len(input.Name) < 1 || len(input.Name) > 100 {
		return "", errors.New("Name must be 1 to 100 bytes")
	}
	return input.Name, nil
}

func connect(ctx context.Context) (*pgx.Conn, error) {
	for _, key := range []string{"DB_SECRET_ARN", "DB_HOST", "DB_PORT", "DB_NAME", "DB_CA_FILE"} {
		if os.Getenv(key) == "" {
			return nil, fmt.Errorf("missing %s", key)
		}
	}
	cfg, err := config.LoadDefaultConfig(ctx)
	if err != nil {
		return nil, err
	}
	secretARN := os.Getenv("DB_SECRET_ARN")
	secret, err := secretsmanager.NewFromConfig(cfg).GetSecretValue(ctx,
		&secretsmanager.GetSecretValueInput{SecretId: &secretARN})
	if err != nil {
		return nil, err
	}
	if secret.SecretString == nil {
		return nil, errors.New("credentials are missing")
	}
	var credentials struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := json.Unmarshal([]byte(*secret.SecretString), &credentials); err != nil {
		return nil, err
	}
	if credentials.Username == "" || credentials.Password == "" {
		return nil, errors.New("credential fields are missing")
	}
	connection := &url.URL{Scheme: "postgres", User: url.UserPassword(credentials.Username, credentials.Password),
		Host: net.JoinHostPort(os.Getenv("DB_HOST"), os.Getenv("DB_PORT")), Path: "/" + os.Getenv("DB_NAME")}
	query := connection.Query()
	query.Set("sslmode", "verify-full") // Verify the RDS certificate AND hostname.
	query.Set("sslrootcert", os.Getenv("DB_CA_FILE"))
	query.Set("connect_timeout", "5")
	connection.RawQuery = query.Encode()
	// One connection per invocation keeps this lesson simple. Production services
	// should design pooling/concurrency and may benefit from RDS Proxy.
	return pgx.Connect(ctx, connection.String())
}
