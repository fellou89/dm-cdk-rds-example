// Exercise the actual app in all modes without AWS calls or Docker bundling.
// Fake account/context values are test fixtures, never deployment defaults.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const cdk = path.resolve(__dirname, "..");
const resources = (template, type) => Object.values(template.Resources).filter(r => r.Type === type);
const one = (template, type) => {
  const found = resources(template, type);
  assert.equal(found.length, 1, `Expected one ${type}`);
  return found[0];
};

for (const mode of ["owned", "shared", "aurora"]) {
  const outdir = fs.mkdtempSync(path.join(os.tmpdir(), `rds-lab-${mode}-`));
  try {
    execFileSync(process.execPath, ["-r", "ts-node/register", "bin/app.ts"], {
      cwd: cdk, stdio: "pipe",
      env: { ...process.env, CDK_DEFAULT_ACCOUNT: "111111111111", CDK_DEFAULT_REGION: "us-east-1",
        CDK_OUTDIR: outdir, CDK_CONTEXT_JSON: JSON.stringify({
          databaseMode: mode, "aws:cdk:bundling-stacks": [],
          "@aws-cdk/aws-ec2:restrictDefaultSecurityGroup": true,
          "availability-zones:account=111111111111:region=us-east-1": ["us-east-1a", "us-east-1b"],
        }),
      },
    });
    const assembly = JSON.parse(fs.readFileSync(path.join(outdir, "manifest.json")));
    assert.equal((assembly.missing || []).length, 0, "Offline context should resolve all lookups");
    const stacks = {};
    for (const [id, artifact] of Object.entries(assembly.artifacts)) {
      if (artifact.type !== "aws:cloudformation:stack") continue;
      stacks[id] = JSON.parse(fs.readFileSync(path.join(outdir, artifact.properties.templateFile)));
    }
    const runtime = mode === "aurora" ? "data-access" : "api";
    const expected = ["migrations", "users", "auth", runtime];
    if (mode !== "shared") expected.push("network", "database");
    assert.deepEqual(Object.keys(stacks).sort(), expected.sort());
    const dependsOn = (consumer, producer) => assert.ok(assembly.artifacts[consumer].dependencies.includes(producer), `${consumer} must depend on ${producer}`);
    dependsOn("users", "migrations");
    dependsOn(runtime, "users");
    dependsOn(runtime, "auth");
    for (const id of ["migrations", "users", "auth", runtime]) {
      assert.equal(resources(stacks[id], "AWS::RDS::DBInstance").length, 0);
      assert.equal(resources(stacks[id], "AWS::EC2::VPC").length, 0);
    }
    if (mode !== "shared") {
      dependsOn("database", "network");
      dependsOn("migrations", "database");
      one(stacks.network, "AWS::EC2::VPC");
      const instance = one(stacks.database, "AWS::RDS::DBInstance");
      assert.equal(instance.Properties.PubliclyAccessible, false);
      assert.equal(instance.DeletionPolicy, "Retain");
      assert.equal(resources(stacks.database, "AWS::EC2::SecurityGroupIngress").length, 0);
      if (mode === "owned") {
        assert.equal(instance.Properties.StorageEncrypted, true);
        assert.equal(instance.Properties.DeletionProtection, true);
      } else {
        const cluster = one(stacks.database, "AWS::RDS::DBCluster");
        assert.equal(cluster.Properties.Engine, "aurora-postgresql");
        assert.equal(cluster.Properties.EnableHttpEndpoint, true);
        assert.equal(cluster.Properties.StorageEncrypted, true);
        assert.equal(cluster.Properties.DeletionProtection, true);
        assert.equal(cluster.DeletionPolicy, "Retain");
        assert.equal(instance.Properties.DBInstanceClass, "db.serverless");
        assert.equal(one(stacks.database, "AWS::RDS::DBClusterParameterGroup").Properties.Parameters.password_encryption, "scram-sha-256");
      }
    }
    // Network access belongs to each consumer, and never permits a public CIDR.
    for (const id of ["migrations", "users", ...(mode === "aurora" ? [] : ["api"])]) {
      const ingress = one(stacks[id], "AWS::EC2::SecurityGroupIngress").Properties;
      assert.ok(ingress.GroupId && ingress.SourceSecurityGroupId);
      assert.equal(ingress.IpProtocol, "tcp");
      assert.ok(!ingress.CidrIp && !ingress.CidrIpv6);
    }
    assert.equal(one(stacks.migrations, "AWS::Lambda::Function").Properties.Runtime, "provided.al2023");
    const client = one(stacks.auth, "AWS::Cognito::UserPoolClient");
    assert.equal(client.Properties.GenerateSecret, false);
    assert.deepEqual(client.Properties.AllowedOAuthFlows, ["code"]);
    assert.deepEqual(client.Properties.CallbackURLs, ["http://localhost:8080/"]);
    assert.equal(one(stacks.auth, "AWS::Cognito::UserPool").Properties.AdminCreateUserConfig.AllowAdminCreateUserOnly, true);
    if (mode === "aurora") {
      assert.deepEqual(client.Properties.AllowedOAuthScopes, ["openid"]);
      const access = stacks["data-access"];
      assert.equal(resources(access, "AWS::Lambda::Function").length, 0);
      assert.equal(resources(access, "AWS::ApiGatewayV2::Api").length, 0);
      assert.equal(resources(access, "AWS::EC2::SecurityGroupIngress").length, 0);
      const identities = one(access, "AWS::Cognito::IdentityPool").Properties;
      assert.equal(identities.AllowUnauthenticatedIdentities, false);
      assert.equal(identities.AllowClassicFlow, false);
      assert.equal(identities.CognitoIdentityProviders.length, 1);
      assert.equal(identities.CognitoIdentityProviders[0].ServerSideTokenCheck, true);
      const trust = one(access, "AWS::IAM::Role").Properties.AssumeRolePolicyDocument.Statement[0];
      assert.equal(trust.Principal.Federated, "cognito-identity.amazonaws.com");
      assert.ok(trust.Condition.StringEquals["cognito-identity.amazonaws.com:aud"]);
      assert.equal(trust.Condition["ForAnyValue:StringLike"]["cognito-identity.amazonaws.com:amr"], "authenticated");
      const statements = resources(access, "AWS::IAM::Policy").flatMap(p => p.Properties.PolicyDocument.Statement);
      const sql = statements.filter(s => JSON.stringify(s.Action).includes("rds-data:"));
      assert.equal(sql.length, 1);
      assert.deepEqual([sql[0].Action].flat(), ["rds-data:ExecuteStatement"]);
      assert.notEqual(sql[0].Resource, "*");
      const secrets = statements.filter(s => JSON.stringify(s.Action).includes("secretsmanager:"));
      assert.equal(secrets.length, 1);
      assert.match(JSON.stringify(secrets[0].Resource), /ApplicationSecret/);
      assert.ok(![secrets[0].Action].flat().some(a => /Put|Delete|Create|Update|\*/.test(a)));
      assert.doesNotMatch(JSON.stringify(access), /AdminSecret|aurora-admin|rds-data:\*/);
      assert.deepEqual(Object.keys(one(access, "AWS::Cognito::IdentityPoolRoleAttachment").Properties.Roles), ["authenticated"]);
      console.log("aurora: private HTTP-enabled cluster, TCP management, authenticated federation, application-only SQL/secret access passed");
      continue;
    }
    const handler = one(stacks.api, "AWS::Lambda::Function").Properties;
    assert.equal(handler.Runtime, "provided.al2023");
    assert.equal(handler.ReservedConcurrentExecutions, 5);
    if (mode === "owned") {
      assert.equal(handler.VpcConfig.SubnetIds.length, 2);
    } else {
      assert.deepEqual(handler.VpcConfig.SubnetIds, {
        "Fn::Split": [",", { Ref: "ImportedPrivateSubnetIdsParameter" }],
      });
      assert.equal(stacks.api.Parameters.ImportedPrivateSubnetIdsParameter.Default,
        "/shared-networking/private-subnet-ids");
    }
    assert.equal(handler.Environment.Variables.DB_CA_FILE, "/var/task/rds-ca-bundle.pem");
    const policies = resources(stacks.api, "AWS::IAM::Policy").flatMap(p => p.Properties.PolicyDocument.Statement);
    const secretStatements = policies.filter(s => JSON.stringify(s.Action).includes("secretsmanager:"));
    assert.equal(secretStatements.length, 1);
    assert.ok(secretStatements[0].Action.includes("secretsmanager:GetSecretValue"));
    assert.ok(!secretStatements[0].Action.some(a => /Put|Delete|Create|Update|\*/.test(a)));
    assert.match(JSON.stringify(secretStatements[0].Resource), /ApplicationSecret/);
    assert.doesNotMatch(JSON.stringify(stacks.api), /admin-secret-arn|AdminSecret|ADMIN_SECRET_ARN/);
    const api = one(stacks.api, "AWS::ApiGatewayV2::Api").Properties;
    assert.deepEqual(api.CorsConfiguration.AllowOrigins, ["http://localhost:8080"]);
    assert.ok(api.CorsConfiguration.AllowHeaders.includes("authorization"));
    const routes = resources(stacks.api, "AWS::ApiGatewayV2::Route").map(r => r.Properties);
    assert.equal(routes.length, 2);
    for (const [key, scope] of [["GET /widgets", "widgets/read"], ["POST /widgets", "widgets/write"]]) {
      const route = routes.find(r => r.RouteKey === key);
      assert.equal(route.AuthorizationType, "JWT");
      assert.deepEqual(route.AuthorizationScopes, [scope]);
    }
    const authorizer = one(stacks.api, "AWS::ApiGatewayV2::Authorizer").Properties;
    assert.equal(authorizer.AuthorizerType, "JWT");
    assert.equal(authorizer.JwtConfiguration.Audience.length, 1);
    assert.ok(client.DependsOn.some(id => stacks.auth.Resources[id].Type === "AWS::Cognito::UserPoolResourceServer"));
    console.log(`${mode}: component boundaries, dependencies, private ingress, secret IAM and JWT routes passed`);
  } catch (error) {
    if (error.stderr) process.stderr.write(error.stderr);
    throw error;
  } finally {
    fs.rmSync(outdir, { recursive: true, force: true });
  }
}
