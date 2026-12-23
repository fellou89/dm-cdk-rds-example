import { CfnOutput, Stack, StackProps } from "aws-cdk-lib";
import * as cognito from "aws-cdk-lib/aws-cognito";
import * as iam from "aws-cdk-lib/aws-iam";
import * as sm from "aws-cdk-lib/aws-secretsmanager";
import { Construct } from "constructs";
import { AuroraDataApi } from "./aurora-data-api";

interface DataAccessStackProps extends StackProps {
  database: AuroraDataApi;
  applicationSecret: sm.ISecret;
  databaseName: string;
  userPool: cognito.IUserPool;
  client: cognito.IUserPoolClient;
}

/** Alternative lesson 6: signed AWS HTTPS requests, with no application API Lambda. */
export class DataAccessStack extends Stack {
  constructor(scope: Construct, id: string, props: DataAccessStackProps) {
    super(scope, id, props);
    const identities = new cognito.CfnIdentityPool(this, "Identities", {
      allowUnauthenticatedIdentities: false,
      allowClassicFlow: false,
      cognitoIdentityProviders: [{ clientId: props.client.userPoolClientId,
        providerName: props.userPool.userPoolProviderName, serverSideTokenCheck: true }],
    });
    const browserRole = new iam.Role(this, "AuthenticatedBrowserRole", {
      assumedBy: new iam.FederatedPrincipal("cognito-identity.amazonaws.com", {
        StringEquals: { "cognito-identity.amazonaws.com:aud": identities.ref },
        "ForAnyValue:StringLike": { "cognito-identity.amazonaws.com:amr": "authenticated" },
      }, "sts:AssumeRoleWithWebIdentity"),
    });
    // A shared lab SQL identity: all invited users get its database privileges.
    // This is more powerful than the fixed GET/POST API routes in the other modes.
    props.database.grantApplicationAccess(browserRole, props.applicationSecret);
    new cognito.CfnIdentityPoolRoleAttachment(this, "IdentityRoles", {
      identityPoolId: identities.ref, roles: { authenticated: browserRole.roleArn },
    });
    new CfnOutput(this, "IdentityPoolId", { value: identities.ref });
    new CfnOutput(this, "UserPoolProvider", { value: props.userPool.userPoolProviderName });
    new CfnOutput(this, "ClusterArn", { value: props.database.cluster.clusterArn });
    new CfnOutput(this, "ApplicationSecretArn", { value: props.applicationSecret.secretArn });
    new CfnOutput(this, "DatabaseName", { value: props.databaseName });
    new CfnOutput(this, "Region", { value: this.region });
  }
}
