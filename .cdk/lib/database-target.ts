import { Fn, Token } from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as sm from "aws-cdk-lib/aws-secretsmanager";
import { Construct } from "constructs";
import { ParamStoredSecret, ParamStoredSecGroup, ParamStoredVpc } from "dm-cdk-constructs";

/** References locate the database; IAM, network rules and SQL grants authorize use. */
export interface DatabaseLocation {
  vpc: ec2.IVpc;
  securityGroup: ec2.ISecurityGroup;
  endpoint: string;
  port: number;
}
/** Only database management functions need the admin credential. */
export interface ManagedDatabase extends DatabaseLocation { adminSecret: sm.ISecret; }

/** Milk's same-account, same-primary-region contract, imported in each consumer. */
export function importSharedLocation(scope: Construct): DatabaseLocation {
  return {
    vpc: new ParamStoredVpc(scope, "SharedVpc", { name: "shared-networking" }).vpc,
    // This helper appends "sec-group-id" directly; keep the final slash.
    securityGroup: new ParamStoredSecGroup(scope, "SharedDatabaseGroup", {
      name: "shared-databases/psql-rds/",
    }).securityGroup,
    endpoint: Fn.importValue("shared-databases-rds-writer-endpoint"),
    // Unknown until deployment: preserve it as a CDK numeric token.
    port: Token.asNumber(Fn.importValue("shared-databases-rds-port")),
  };
}
export function importSharedDatabase(scope: Construct): ManagedDatabase {
  return {
    ...importSharedLocation(scope),
    // SSM holds the secret ARN, not its password. Keep the final hyphen.
    adminSecret: new ParamStoredSecret(scope, "SharedAdminSecret", {
      name: "shared-databases/psql-rds/admin-",
    }).secret,
  };
}
