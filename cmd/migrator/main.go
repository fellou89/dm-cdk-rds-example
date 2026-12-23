package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/url"
	"os"

	"github.com/amacneil/dbmate/v2/pkg/dbmate"
	_ "github.com/amacneil/dbmate/v2/pkg/driver/postgres"
	"github.com/aws/aws-lambda-go/cfn"
	"github.com/aws/aws-lambda-go/lambda"
	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/service/secretsmanager"
)

func main() {
	// The wrapper sends SUCCESS/FAILED to CloudFormation's ResponseURL.
	lambda.Start(cfn.LambdaWrap(handler))
}

func handler(ctx context.Context, event cfn.Event) (string, map[string]interface{}, error) {
	physicalID := event.PhysicalResourceID
	if physicalID == "" {
		physicalID = event.LogicalResourceID
	}
	// Stack deletion and rollback deletion must preserve data.
	if event.RequestType == cfn.RequestDelete {
		return physicalID, nil, nil
	}
	if event.RequestType != cfn.RequestCreate && event.RequestType != cfn.RequestUpdate {
		return physicalID, nil, fmt.Errorf("unsupported request type %q", event.RequestType)
	}
	if err := migrate(ctx); err != nil {
		return physicalID, nil, err
	}
	return physicalID, map[string]interface{}{"Migrated": true}, nil
}

func migrate(ctx context.Context) error {
	for _, name := range []string{
		"ADMIN_SECRET_ARN", "ADMIN_USERNAME_FIELD", "ADMIN_PASSWORD_FIELD",
		"DATABASE_HOST", "DATABASE_PORT", "DATABASE_NAME",
	} {
		if os.Getenv(name) == "" {
			return fmt.Errorf("missing environment variable %s", name)
		}
	}
	cfg, err := config.LoadDefaultConfig(ctx)
	if err != nil {
		return fmt.Errorf("load AWS configuration: %w", err)
	}
	secretARN := os.Getenv("ADMIN_SECRET_ARN")
	result, err := secretsmanager.NewFromConfig(cfg).GetSecretValue(ctx,
		&secretsmanager.GetSecretValueInput{SecretId: &secretARN})
	if err != nil {
		return fmt.Errorf("read database credentials: %w", err)
	}
	if result.SecretString == nil {
		return fmt.Errorf("database credentials must be a JSON SecretString")
	}
	var credentials map[string]string
	if err := json.Unmarshal([]byte(*result.SecretString), &credentials); err != nil {
		return fmt.Errorf("decode database credentials: %w", err)
	}
	username := credentials[os.Getenv("ADMIN_USERNAME_FIELD")]
	password := credentials[os.Getenv("ADMIN_PASSWORD_FIELD")]
	if username == "" || password == "" {
		return fmt.Errorf("database credential fields are missing")
	}
	connection := &url.URL{
		Scheme: "postgres",
		User:   url.UserPassword(username, password),
		Host:   net.JoinHostPort(os.Getenv("DATABASE_HOST"), os.Getenv("DATABASE_PORT")),
		Path:   "/" + os.Getenv("DATABASE_NAME"),
	}
	query := connection.Query()
	query.Set("sslmode", "require")
	query.Set("connect_timeout", "15")
	query.Set("statement_timeout", "480000")
	query.Set("lock_timeout", "30000")
	connection.RawQuery = query.Encode()

	m := dbmate.New(connection)
	m.MigrationsDir = []string{"migrations"}
	// Lambda's application directory is read-only; no schema.sql export.
	m.AutoDumpSchema = false
	// Creates the logical database if absent, then applies pending migrations.
	// Owned mode already has the database; shared mode needs this creation step.
	if err := m.CreateAndMigrate(); err != nil {
		return fmt.Errorf("apply database migrations: %w", err)
	}
	return nil
}
