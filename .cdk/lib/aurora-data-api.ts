import { Duration, RemovalPolicy } from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as iam from "aws-cdk-lib/aws-iam";
import * as rds from "aws-cdk-lib/aws-rds";
import * as sm from "aws-cdk-lib/aws-secretsmanager";
import { Construct } from "constructs";
import { ManagedDatabase } from "./database-target";

export interface AuroraDataApiProps {
  vpc: ec2.IVpc;
  namespace: string;
  databaseName: string;
  engineVersion: rds.AuroraPostgresEngineVersion;
}

/**
 * LOCAL TEACHING PROTOTYPE, not an export from dm-cdk-constructs v0.1.23.
 * A starting point the learner can generalize/test and submit to that library.
 * Adds an HTTPS SQL interface while retaining native PostgreSQL TCP access.
 */
export class AuroraDataApi extends Construct {
  public readonly cluster: rds.DatabaseCluster;
  public readonly target: ManagedDatabase;

  constructor(scope: Construct, id: string, props: AuroraDataApiProps) {
    super(scope, id);
    const group = new ec2.SecurityGroup(this, "DatabaseGroup", { vpc: props.vpc });
    const adminSecret = new sm.Secret(this, "AdminSecret", {
      secretName: `${props.namespace}/aurora-admin`,
      generateSecretString: {
        secretStringTemplate: JSON.stringify({ username: "dbadmin" }),
        generateStringKey: "password", excludePunctuation: true, passwordLength: 32,
      },
      removalPolicy: RemovalPolicy.RETAIN,
    });
    this.cluster = new rds.DatabaseCluster(this, "Cluster", {
      clusterIdentifier: `${props.namespace}-postgres`,
      engine: rds.DatabaseClusterEngine.auroraPostgres({ version: props.engineVersion }),
      credentials: rds.Credentials.fromSecret(adminSecret),
      defaultDatabaseName: props.databaseName,
      vpc: props.vpc, vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
      securityGroups: [group],
      writer: rds.ClusterInstance.serverlessV2("Writer", { publiclyAccessible: false }),
      // Lab capacity; 0.5 ACU minimum keeps it running. This is not auto-pause.
      serverlessV2MinCapacity: 0.5, serverlessV2MaxCapacity: 2,
      enableDataApi: true, // CloudFormation EnableHttpEndpoint; Aurora only.
      storageEncrypted: true, backup: { retention: Duration.days(7) },
      deletionProtection: true, removalPolicy: RemovalPolicy.RETAIN,
      // Data API needs SCRAM credentials on modern Aurora PostgreSQL.
      parameters: { password_encryption: "scram-sha-256" },
    });
    // Existing TCP-based migration/user constructs can consume this interface.
    this.target = { vpc: props.vpc, securityGroup: group, adminSecret,
      endpoint: this.cluster.clusterEndpoint.hostname, port: this.cluster.clusterEndpoint.port };
  }

  /** Grant application SQL access, deliberately selecting the APPLICATION secret. */
  public grantApplicationAccess(grantee: iam.IGrantable, applicationSecret: sm.ISecret): void {
    if (applicationSecret === this.target.adminSecret) {
      throw new Error("Pass an application secret, never the Aurora admin secret");
    }
    // Do not use cluster.grantDataApiAccess here: it also grants the cluster's
    // own credential secret, which is the ADMIN secret in this example.
    iam.Grant.addToPrincipal({ grantee, actions: ["rds-data:ExecuteStatement"],
      resourceArns: [this.cluster.clusterArn] });
    applicationSecret.grantRead(grantee);
    // This grants GetSecretValue: the caller can retrieve the app SQL password.
    // See the lesson's trust model before exposing this role to application users.
  }
}
