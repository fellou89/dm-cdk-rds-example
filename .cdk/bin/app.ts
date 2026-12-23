import * as cdk from "aws-cdk-lib";
import * as path from "path";
import { NetworkStack } from "../lib/network-stack";
import { DatabaseStack } from "../lib/database-stack";
import { MigrationsStack } from "../lib/migrations-stack";
import { UsersStack } from "../lib/users-stack";
import { AuthStack } from "../lib/auth-stack";
import { ApiStack } from "../lib/api-stack";
import { AuroraStack } from "../lib/aurora-stack";
import { DataAccessStack } from "../lib/data-access-stack";

// An App contains stacks. Running it synthesizes templates locally.
// Only a subsequent `cdk deploy <stack-id>` changes AWS infrastructure.
const app = new cdk.App();
const mode = app.node.tryGetContext("databaseMode");
if (!["owned", "shared", "aurora"].includes(mode)) throw new Error("Choose -c databaseMode=owned, shared or aurora");
const account = process.env.CDK_DEFAULT_ACCOUNT;
const region = process.env.CDK_DEFAULT_REGION;
if (!account || !region) throw new Error("Run the CDK CLI with your AWS profile and region");

// Edit BEFORE first deployment. Later name/ID changes can replace AWS resources.
const project = "example-project";
const stage = "dev";
const databaseName = "exampleprojectdev";
const databaseUsername = "example_project_dev_app";
const browserOrigin = "http://localhost:8080";
const namespace = `${project}-${stage}-${mode}`;
const root = path.resolve(__dirname, "../..");
const stackProps = (suffix: string): cdk.StackProps => ({
  env: { account, region }, stackName: `${namespace}-${suffix}`,
  tags: { Project: project, Environment: stage, Purpose: "CDK learning" },
});

// Short IDs (network, database, ...) select stacks on the CLI. All stacks are
// always synthesized so automatic exports exist from the first deployment.
let database: DatabaseStack | AuroraStack | undefined;
if (mode !== "shared") {
  const network = new NetworkStack(app, "network", stackProps("network"));
  database = mode === "aurora" ? new AuroraStack(app, "database", {
    ...stackProps("cluster"), vpc: network.vpc, namespace, databaseName,
  }) : new DatabaseStack(app, "database", {
    ...stackProps("instance"), vpc: network.vpc, namespace, databaseName,
    isDevelop: ["dev", "sand", "test"].includes(stage),
  });
  database.addDependency(network);
}
const migrations = new MigrationsStack(app, "migrations", {
  ...stackProps("migrations"), database: database?.target, databaseName,
  assetPath: path.join(root, "build/migrator"),
});
if (database) migrations.addDependency(database);
const users = new UsersStack(app, "users", {
  ...stackProps("users"), database: database?.target, namespace, databaseName, username: databaseUsername,
});
users.addDependency(migrations); // Schemas must exist before GRANT statements.
const auth = new AuthStack(app, "auth", {
  ...stackProps("auth"), namespace, browserOrigin, useApiScopes: mode !== "aurora",
});
if (database instanceof AuroraStack) {
  const access = new DataAccessStack(app, "data-access", {
    ...stackProps("data-access"), database: database.database,
    applicationSecret: users.applicationSecret, databaseName,
    userPool: auth.userPool, client: auth.client,
  });
  access.addDependency(users);
  access.addDependency(auth);
} else {
  const api = new ApiStack(app, "api", {
    ...stackProps("api"), database: database?.target, databaseName,
    applicationSecret: users.applicationSecret, assetPath: path.join(root, "build/api"),
    browserOrigin, issuer: auth.issuer, clientId: auth.clientId,
    readScope: auth.readScope, writeScope: auth.writeScope,
  });
  api.addDependency(users);
  api.addDependency(auth);
}
