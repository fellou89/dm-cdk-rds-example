import { CfnOutput, Duration, RemovalPolicy, Stack, StackProps } from "aws-cdk-lib";
import * as cognito from "aws-cdk-lib/aws-cognito";
import { Construct } from "constructs";

interface AuthStackProps extends StackProps { namespace: string; browserOrigin: string; useApiScopes?: boolean; }
/** Lesson 5: human application sign-in. This is separate from AWS CLI SSO. */
export class AuthStack extends Stack {
  public readonly issuer: string;
  public readonly clientId: string;
  public readonly userPool: cognito.UserPool;
  public readonly client: cognito.UserPoolClient;
  public readonly readScope = "widgets/read";
  public readonly writeScope = "widgets/write";
  constructor(scope: Construct, id: string, props: AuthStackProps) {
    super(scope, id, props);
    const pool = new cognito.UserPool(this, "Users", {
      selfSignUpEnabled: false, // The administrator explicitly invites lab users.
      signInAliases: { email: true }, autoVerify: { email: true },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    const read = new cognito.ResourceServerScope({ scopeName: "read", scopeDescription: "Read lab widgets" });
    const write = new cognito.ResourceServerScope({ scopeName: "write", scopeDescription: "Create lab widgets" });
    const server = props.useApiScopes === false ? undefined
      : pool.addResourceServer("WidgetScopes", { identifier: "widgets", scopes: [read, write] });
    const client = pool.addClient("BrowserClient", {
      generateSecret: false, // A browser cannot keep an OAuth client secret.
      supportedIdentityProviders: [cognito.UserPoolClientIdentityProvider.COGNITO],
      accessTokenValidity: Duration.minutes(15),
      oAuth: {
        flows: { authorizationCodeGrant: true }, // Browser adds PKCE.
        callbackUrls: [`${props.browserOrigin}/`], // Exact URL, including slash.
        logoutUrls: [`${props.browserOrigin}/`],
        scopes: server ? [cognito.OAuthScope.OPENID,
          cognito.OAuthScope.resourceServer(server, read),
          cognito.OAuthScope.resourceServer(server, write)] : [cognito.OAuthScope.OPENID],
      },
    });
    // Custom scopes must exist before Cognito accepts them on the client.
    if (server) client.node.addDependency(server);
    const domain = pool.addDomain("LoginDomain", {
      cognitoDomain: { domainPrefix: `${props.namespace}-${this.account}` },
    });
    this.issuer = `https://cognito-idp.${this.region}.${this.urlSuffix}/${pool.userPoolId}`;
    this.clientId = client.userPoolClientId;
    this.userPool = pool;
    this.client = client;
    new CfnOutput(this, "UserPoolId", { value: pool.userPoolId });
    new CfnOutput(this, "Issuer", { value: this.issuer });
    new CfnOutput(this, "ClientId", { value: this.clientId });
    new CfnOutput(this, "LoginDomain", { value: domain.baseUrl() });
    new CfnOutput(this, "BrowserOrigin", { value: props.browserOrigin });
  }
}
