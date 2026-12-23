import { CfnOutput, Stack, StackProps, Token } from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as rds from "aws-cdk-lib/aws-rds";
import { Construct } from "constructs";
import { AuroraDataApi } from "./aurora-data-api";
import { ManagedDatabase } from "./database-target";

interface AuroraStackProps extends StackProps {
  vpc: ec2.IVpc;
  namespace: string;
  databaseName: string;
}

/** Alternative lesson 2: new Aurora cluster, not the existing shared RDS server. */
export class AuroraStack extends Stack {
  public readonly database: AuroraDataApi;
  public readonly target: ManagedDatabase;
  constructor(scope: Construct, id: string, props: AuroraStackProps) {
    super(scope, id, props);
    this.database = new AuroraDataApi(this, "Database", {
      vpc: props.vpc, namespace: props.namespace, databaseName: props.databaseName,
      // Confirm availability in your region before deploying; see lesson 5.
      engineVersion: rds.AuroraPostgresEngineVersion.VER_17_4,
    });
    this.target = this.database.target;
    new CfnOutput(this, "ClusterArn", { value: this.database.cluster.clusterArn });
    new CfnOutput(this, "DatabaseHost", { value: this.target.endpoint });
    new CfnOutput(this, "DatabasePort", { value: Token.asString(this.target.port) });
    new CfnOutput(this, "DatabaseName", { value: props.databaseName });
  }
}
