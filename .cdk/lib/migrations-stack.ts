import { CfnOutput, Stack, StackProps } from "aws-cdk-lib";
import * as lambda from "aws-cdk-lib/aws-lambda";
import { Construct } from "constructs";
import { RdsMigrator } from "dm-cdk-constructs";
import { importSharedDatabase, ManagedDatabase } from "./database-target";

interface MigrationsStackProps extends StackProps {
  database?: ManagedDatabase;
  databaseName: string;
  assetPath: string;
}
/** Lesson 3: a custom resource invokes Go code to create the DB and apply SQL. */
export class MigrationsStack extends Stack {
  constructor(scope: Construct, id: string, props: MigrationsStackProps) {
    super(scope, id, props);
    const db = props.database ?? importSharedDatabase(this);
    // The library grants secret reads and creates an ingress rule owned by THIS
    // stack on the RDS group. The project's Go code provides migration behavior.
    const migrator = new RdsMigrator(this, "Migrations", {
      databaseEndpoint: db.endpoint, databasePort: db.port, databaseName: props.databaseName,
      databaseAdminSecret: db.adminSecret, adminUsernameField: "username", adminPasswordField: "password",
      vpc: db.vpc, securityGroup: db.securityGroup,
      path: props.assetPath, // build/migrator: bootstrap plus ROOT migrations/.
    });
    // The library fixes its runtime to AL2; our static Go executable uses AL2023.
    (migrator.lambda.node.defaultChild as lambda.CfnFunction).runtime = lambda.Runtime.PROVIDED_AL2023.name;
    new CfnOutput(this, "MigratorFunctionName", { value: migrator.lambda.functionName });
  }
}
