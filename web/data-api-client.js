// Browser-only HTTPS implementation. It does not use pg, TCP sockets, or Go sqlc.
import { RDSDataClient, ExecuteStatementCommand } from "@aws-sdk/client-rds-data";
import { fromCognitoIdentityPool } from "@aws-sdk/credential-provider-cognito-identity";

export function createDataApiSession(config, idToken) {
  if (!idToken) throw new Error("Cognito did not return an ID token. Sign in again.");
  const client = new RDSDataClient({
    region: config.region,
    credentials: fromCognitoIdentityPool({
      clientConfig: { region: config.region }, identityPoolId: config.identityPoolId,
      // Identity Pool federation uses the ID token. This differs from the access
      // token sent to the API Gateway routes in the owned/shared lessons.
      logins: { [config.userPoolProvider]: idToken },
    }),
  });
  const execute = async (sql, parameters = []) => {
    const result = await client.send(new ExecuteStatementCommand({
      resourceArn: config.clusterArn, secretArn: config.applicationSecretArn,
      database: config.databaseName, sql, parameters, formatRecordsAs: "JSON",
    }));
    return JSON.parse(result.formattedRecords || "[]");
  };
  return {
    async request(method, body) {
      if (method === "GET") {
        return execute("SELECT id, name, created_at FROM public.widgets ORDER BY created_at, id LIMIT 100");
      }
      if (method !== "POST") throw new Error("Unsupported demo operation");
      const name = body?.name?.trim();
      // UX only: a caller can modify frontend code and submit other SQL. SQL
      // privileges/constraints, not this check, enforce the database boundary.
      if (!name || new TextEncoder().encode(name).length > 100) throw new Error("Name must be 1 to 100 bytes");
      const rows = await execute(
        "INSERT INTO public.widgets (name) VALUES (:name) RETURNING id, name, created_at",
        [{ name: "name", value: { stringValue: name } }],
      );
      return rows[0];
    },
    close() { client.destroy(); },
  };
}
