// Public identifiers only. `make browser-config` creates config.js from CDK outputs.
export const config = {
  apiUrl: "https://YOUR_API_ID.execute-api.us-east-1.amazonaws.com",
  loginDomain: "https://YOUR_DOMAIN.auth.us-east-1.amazoncognito.com",
  clientId: "YOUR_PUBLIC_COGNITO_CLIENT_ID",
  browserOrigin: "http://localhost:8080"
};
