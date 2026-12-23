import * as cdk from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as rds from "aws-cdk-lib/aws-rds";
import * as sm from "aws-cdk-lib/aws-secretsmanager";
import { Construct } from "constructs";
import { DatabaseEngine, getEngineConfig, RdsDatabase, RdsInstanceType,
  ReliabilityConfig, RemovalConfig, StorageConfig } from "dm-cdk-constructs";
import { ManagedDatabase } from "./database-target";

interface DatabaseStackProps extends cdk.StackProps {
  vpc: ec2.IVpc;
  namespace: string;
  databaseName: string;
  isDevelop: boolean;
}
/** Lesson 2: the PostgreSQL server and its admin credential. No tables/users yet. */
export class DatabaseStack extends cdk.Stack {
  public readonly target: ManagedDatabase;
  constructor(scope: Construct, id: string, props: DatabaseStackProps) {
    super(scope, id, props);
    // No ingress yet. Each consumer stack will own a rule granting its own access.
    const securityGroup = new ec2.SecurityGroup(this, "DatabaseGroup", {
      vpc: props.vpc, description: "PostgreSQL access from explicitly granted clients",
    });
    // AWS generates the password during deployment; it is not in source control.
    const adminSecret = new sm.Secret(this, "AdminSecret", {
      secretName: `${props.namespace}/rds-admin`,
      generateSecretString: {
        secretStringTemplate: JSON.stringify({ username: "dbadmin" }),
        generateStringKey: "password", excludePunctuation: true,
        includeSpace: false, passwordLength: 32,
      },
    });
    adminSecret.applyRemovalPolicy(cdk.RemovalPolicy.RETAIN);
    // Library abstraction: instance + subnet/parameter groups + presets.
    // GlobalRds v0.1.23 hardcodes shared-rds-admin; this avoids that collision.
    const database = new RdsDatabase(this, "Database", {
      nameArray: [props.namespace, "postgres"], instanceId: `${props.namespace}-postgres`,
      instanceType: RdsInstanceType.T3_SMALL,
      engineConfig: getEngineConfig(DatabaseEngine.POSTGRESQL_17),
      vpc: props.vpc, securityGroups: [securityGroup], dbName: props.databaseName,
      adminCredsSecret: adminSecret, adminUserSecretName: "username", adminPassSecretName: "password",
      storageConfig: StorageConfig.AWS_ENCRYPT,
      reliabilityConfig: ReliabilityConfig.NONDEV_MULTAZ_ENGINE_UPDATE,
      removalConfig: RemovalConfig.DEFAULT, devEnvironment: props.isDevelop,
    });
    database.instance.applyRemovalPolicy(cdk.RemovalPolicy.RETAIN);
    // L1 escape hatch: set properties on the underlying CloudFormation resource.
    const resource = database.instance.node.defaultChild as rds.CfnDBInstance;
    resource.deletionProtection = true;
    resource.publiclyAccessible = false;
    this.target = { vpc: props.vpc, securityGroup, adminSecret,
      endpoint: database.instance.instanceEndpoint.hostname, port: database.instance.instanceEndpoint.port };
    // Outputs resolve after deployment. Cross-stack usage creates CFN exports/imports.
    new cdk.CfnOutput(this, "DatabaseHost", { value: this.target.endpoint });
    new cdk.CfnOutput(this, "DatabasePort", { value: cdk.Token.asString(this.target.port) });
    new cdk.CfnOutput(this, "DatabaseName", { value: props.databaseName });
    new cdk.CfnOutput(this, "DatabaseSecurityGroupId", { value: securityGroup.securityGroupId });
  }
}
