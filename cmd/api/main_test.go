package main

import (
	"context"
	"encoding/base64"
	"strings"
	"testing"

	"github.com/aws/aws-lambda-go/events"
)

// These requests must be rejected before any AWS call or SQL connection.
func TestHandlerRejectsUntrustedRequests(t *testing.T) {
	access := &events.APIGatewayV2HTTPRequestContextAuthorizerDescription{
		JWT: &events.APIGatewayV2HTTPRequestContextAuthorizerJWTDescription{
			Claims: map[string]string{"sub": "test-user", "token_use": "access"},
		},
	}
	idToken := &events.APIGatewayV2HTTPRequestContextAuthorizerDescription{
		JWT: &events.APIGatewayV2HTTPRequestContextAuthorizerJWTDescription{
			Claims: map[string]string{"sub": "test-user", "token_use": "id"},
		},
	}
	for _, tc := range []struct {
		name, path, method, body string
		auth                     *events.APIGatewayV2HTTPRequestContextAuthorizerDescription
		want                     int
	}{
		{"no authorizer", "/widgets", "GET", "", nil, 401},
		{"id token", "/widgets", "GET", "", idToken, 401},
		{"unknown route", "/admin", "GET", "", access, 404},
		{"unsupported method", "/widgets", "DELETE", "", access, 404},
		{"invalid input", "/widgets", "POST", `{"name":""}`, access, 400},
	} {
		t.Run(tc.name, func(t *testing.T) {
			event := events.APIGatewayV2HTTPRequest{RawPath: tc.path, Body: tc.body}
			event.RequestContext.Authorizer = tc.auth
			event.RequestContext.HTTP.Method = tc.method
			got, err := handler(context.Background(), event)
			if err != nil || got.StatusCode != tc.want {
				t.Fatalf("status=%d error=%v, want %d", got.StatusCode, err, tc.want)
			}
		})
	}
}

func TestWidgetInput(t *testing.T) {
	for _, tc := range []struct {
		name, body, want string
		encoded, bad     bool
	}{
		{"trim", `{"name":"  sample  "}`, "sample", false, false},
		{"base64", base64.StdEncoding.EncodeToString([]byte(`{"name":"encoded"}`)), "encoded", true, false},
		{"literal SQL text", `{"name":"'; DROP TABLE widgets; --"}`, "'; DROP TABLE widgets; --", false, false},
		{"invalid base64", "%%%", "", true, true},
		{"empty", `{"name":" "}`, "", false, true},
		{"missing", `{}`, "", false, true},
		{"null", `null`, "", false, true},
		{"wrong type", `{"name":123}`, "", false, true},
		{"unknown field", `{"name":"ok","admin":true}`, "", false, true},
		{"multiple objects", `{"name":"ok"} {"name":"other"}`, "", false, true},
		{"malformed suffix", `{"name":"ok"}oops`, "", false, true},
		{"long name", `{"name":"` + strings.Repeat("x", 101) + `"}`, "", false, true},
		{"large body", strings.Repeat(" ", 8193), "", false, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := widgetName(events.APIGatewayV2HTTPRequest{Body: tc.body, IsBase64Encoded: tc.encoded})
			if (err != nil) != tc.bad || got != tc.want {
				t.Fatalf("name=%q error=%v, want name=%q invalid=%t", got, err, tc.want, tc.bad)
			}
		})
	}
}
