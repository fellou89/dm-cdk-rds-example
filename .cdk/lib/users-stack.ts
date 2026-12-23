import { CfnOutput, RemovalPolicy, Stack, StackProps } from "aws-cdk-lib";
import * as sm from "aws-cdk-lib/aws-secretsmanager";
import { Construct } from "constructs";
import { DatabaseGrant, RdsUserAuthentication, RdsUserManager, RdsUserRemovalPolicy } from "dm-cdk-constructs";
import { importSharedDatabase, ManagedDatabase } from "./database-target";

interface UsersStackProps extends StackProps {
  database?: ManagedDatabase;
  namespace: string;
  databaseName: string;
  username: string;
}
/** Lesson 4: create an application SQL login separate from the admin login. */
export class UsersStack extends Stack {
  public readonly applicationSecret: sm.Secret;
  constructor(scope: Construct, id: string, props: UsersStackProps) {
    super(scope, id, props);
    const db = props.database ?? importSharedDatabase(this);
    // Starts as {}; the manager writes {username,password} during deployment.
    this.applicationSecret = new sm.Secret(this, "ApplicationSecret", {
      secretName: `${props.namespace}/db-user`, secretObjectValue: {},
    });
    this.applicationSecret.applyRemovalPolicy(RemovalPolicy.RETAIN);
    const manager = new RdsUserManager(this, "ApplicationUser", {
      namespace: props.namespace, databaseEndpoint: db.endpoint, databasePort: db.port,
      databaseName: props.databaseName, adminSecret: db.adminSecret,
      adminUsernameField: "username", adminPasswordField: "password", newUserUsername: props.username,
      // Explicit PASSWORD opts into v0.1.23 credential preservation on updates.
      authentication: RdsUserAuthentication.PASSWORD,
      // Passing the secret object grants this manager read/write IAM access.
      newUserSecret: this.applicationSecret, vpc: db.vpc, securityGroup: db.securityGroup,
      schemas: ["public"],
      // Table CRUD and future-table defaults; not ownership, DDL or sequences.
      grants: [DatabaseGrant.CONNECT, DatabaseGrant.SCHEMA_USAGE, DatabaseGrant.TABLE_ALL],
      removalPolicy: RdsUserRemovalPolicy.RETAIN,
    });
    // app.ts orders this stack AFTER migrations, so the schemas/tables exist.
    new CfnOutput(this, "ApplicationSecretArn", { value: this.applicationSecret.secretArn });
    new CfnOutput(this, "UserManagerFunctionName", { value: manager.lambda.functionName });
  }
}
