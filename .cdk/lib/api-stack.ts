import { CfnOutput, Duration, Stack, StackProps, Token } from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as sm from "aws-cdk-lib/aws-secretsmanager";
import * as apigateway from "aws-cdk-lib/aws-apigatewayv2";
import { HttpJwtAuthorizer } from "aws-cdk-lib/aws-apigatewayv2-authorizers";
import { HttpLambdaIntegration } from "aws-cdk-lib/aws-apigatewayv2-integrations";
import { Construct } from "constructs";
import { DatabaseLocation, importSharedLocation } from "./database-target";

interface ApiStackProps extends StackProps {
  database?: DatabaseLocation;
  databaseName: string;
  applicationSecret: sm.ISecret;
  assetPath: string;
  browserOrigin: string;
  issuer: string;
  clientId: string;
  readScope: string;
  writeScope: string;
}
/** Lesson 6: authenticated HTTPS outside the VPC, private PostgreSQL inside it. */
export class ApiStack extends Stack {
  constructor(scope: Construct, id: string, props: ApiStackProps) {
    super(scope, id, props);
    const db = props.database ?? importSharedLocation(this);
    const handler = new lambda.Function(this, "ApiFunction", {
      runtime: lambda.Runtime.PROVIDED_AL2023, architecture: lambda.Architecture.X86_64,
      handler: "bootstrap", code: lambda.Code.fromAsset(props.assetPath),
      timeout: Duration.seconds(15), memorySize: 256,
      reservedConcurrentExecutions: 5, // Bound concurrent connections for this lab.
      vpc: db.vpc, vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      environment: {
        DB_SECRET_ARN: props.applicationSecret.secretArn, DB_HOST: db.endpoint,
        DB_PORT: Token.asString(db.port), DB_NAME: props.databaseName,
        DB_CA_FILE: "/var/task/rds-ca-bundle.pem",
      },
    });
    // IAM permits secret retrieval. This is NOT network access or a SQL grant.
    // The API has application-secret read access only; never admin-secret access.
    props.applicationSecret.grantRead(handler);
    // Own this rule here to avoid a reverse dependency from the database stack.
    // The same pattern lets a consumer stack add rules to the shared RDS group.
    new ec2.CfnSecurityGroupIngress(this, "ApiToDatabase", {
      groupId: db.securityGroup.securityGroupId,
      sourceSecurityGroupId: handler.connections.securityGroups[0].securityGroupId,
      ipProtocol: "tcp", fromPort: db.port, toPort: db.port,
      description: "API Lambda to PostgreSQL",
    });
    const authorizer = new HttpJwtAuthorizer("BrowserAccessToken", props.issuer, {
      jwtAudience: [props.clientId],
    });
    const api = new apigateway.HttpApi(this, "HttpApi", {
      // CORS permits browser access from this origin. JWT authenticates callers.
      corsPreflight: {
        allowOrigins: [props.browserOrigin],
        allowMethods: [apigateway.CorsHttpMethod.GET, apigateway.CorsHttpMethod.POST, apigateway.CorsHttpMethod.OPTIONS],
        allowHeaders: ["authorization", "content-type"], maxAge: Duration.minutes(5),
      },
    });
    const integration = new HttpLambdaIntegration("GoApi", handler);
    api.addRoutes({ path: "/widgets", methods: [apigateway.HttpMethod.GET], integration,
      authorizer, authorizationScopes: [props.readScope] });
    api.addRoutes({ path: "/widgets", methods: [apigateway.HttpMethod.POST], integration,
      authorizer, authorizationScopes: [props.writeScope] });
    // No protected $default route: Gateway answers OPTIONS without a JWT.
    new CfnOutput(this, "ApiUrl", { value: api.apiEndpoint });
    new CfnOutput(this, "ApiFunctionName", { value: handler.functionName });
  }
}
