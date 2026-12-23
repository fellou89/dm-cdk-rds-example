# How the construct library fits together

This reference describes the **pinned `dm-cdk-constructs` v0.1.23** used by this
example, checked against its installed implementation and Milk's shared-infra
integration. Review the implementation when upgrading: older source checkouts
may differ from the installed package.

CDK is the infrastructure authoring framework; this library packages recurring
infrastructure patterns. It does not replace AWS IAM, VPC routing, PostgreSQL
permissions, or your application's migration program.

The optional [Aurora lesson](05-aurora-data-api.md) includes a local `AuroraDataApi`
prototype wrapping AWS CDK's `DatabaseCluster`. It is a proposed library addition,
not an export of the pinned version. It exposes an HTTP SQL interface while
keeping TCP references for the existing migration/user-management constructs.

## Follow the code

| Construct / code | Inputs you supply | Result and teaching file |
| --- | --- | --- |
| `ec2.Vpc` (AWS CDK) | Address range, AZ count, subnet types, NAT count | Network and routes; [network-stack.ts](../.cdk/lib/network-stack.ts) |
| `RdsDatabase` | VPC, groups, engine/size presets, database name, admin secret | RDS instance and supporting groups; [database-stack.ts](../.cdk/lib/database-stack.ts) |
| `RdsMigrator` | Database references, admin secret, executable asset path | Management Lambda, IAM, ingress and custom-resource invocation; [migrations-stack.ts](../.cdk/lib/migrations-stack.ts) |
| `RdsUserManager` | Database references, admin secret, new login/secret, grants | Management Lambda and custom resource that execute SQL and store credentials; [users-stack.ts](../.cdk/lib/users-stack.ts) |
| `ParamStoredVpc`, `ParamStoredSecGroup`, `ParamStoredSecret` | Names matching the shared owner's SSM contract | References to existing resources; [database-target.ts](../.cdk/lib/database-target.ts) |
| Cognito constructs (AWS CDK) | User policy, client, scopes and callback URLs | Application sign-in; [auth-stack.ts](../.cdk/lib/auth-stack.ts) |
| API Gateway/Lambda constructs (AWS CDK) | Code, JWT configuration, CORS, application secret and database location | Browser-facing HTTPS API; [api-stack.ts](../.cdk/lib/api-stack.ts) |

Every construct takes `(scope, id, props)`: its parent in the tree, a stable local
identifier, and configuration. The stack determines account/region and the
CloudFormation deployment boundary. A construct can create many AWS resources.
Use `make synth COMPONENT=...` to see what a short TypeScript call expands into.

Keep construct IDs, stack names and resource names stable after deployment.
Renaming a code variable is harmless; renaming a construct ID may change its
CloudFormation logical ID and replace the resource.

## Owned RDS

The example uses `RdsDatabase` with a uniquely named admin secret. In v0.1.23,
`GlobalRds` hardcodes `shared-rds-admin`, which is inappropriate for independent
projects sharing an account. The more direct construct avoids that collision.

`getEngineConfig(DatabaseEngine.POSTGRESQL_17)` in this pinned library selects
PostgreSQL 17.4. Check that your region still offers the version and instance
combination before deployment; the walkthrough includes AWS CLI checks.
`NONDEV_MULTAZ_ENGINE_UPDATE` depends on `devEnvironment`; this lab passes true
for dev/sand/test. Inspect the resulting template instead of inferring reliability
or cost from the enum's name.

We explicitly set `PubliclyAccessible=false`, deletion protection, encrypted
storage and retained instance/admin secret. The database security group starts
with no ingress. Each consumer creates its own rule later.

Keep a reference to the admin secret you created and pass it to the managers.
Do not rely on the `RdsDatabase.secret` member in this version: its declaration
does not provide the assigned secret used here.

## Migrations and generated Go models

There are two separate workflows:

```text
root migrations/*.sql + queries/*.sql --sqlc generate--> internal/db/*.go
root migrations/*.sql + cmd/migrator  --make build-----> build/migrator/
build/migrator/ --RdsMigrator deploy--> Lambda --dbmate--> PostgreSQL schema
```

**Yes, the Go models come from migration SQL**, together with the query definitions
and [sqlc.yaml](../sqlc.yaml). sqlc reads those files locally; it does not introspect
the deployed RDS database in this example. It generates row types and typed,
parameterized query functions. `make generate` neither changes AWS nor applies SQL.
Commit regenerated `internal/db/` files with relevant SQL changes. Do not edit the
generated Go files manually.

`RdsMigrator.path` is a **Lambda asset directory**, not a bare migrations directory.
The construct does not interpret SQL or implement dbmate. Our build script places
an executable named `bootstrap` beside a copy of root `migrations/`; our Go handler
runs dbmate against that copy. Edit only the root SQL files and rebuild.

The library provisions a private Lambda, grants admin-secret read access, adds a
consumer-owned database ingress rule, and invokes it as a CloudFormation custom
resource. The handler must answer CloudFormation's response URL. Our Go program
uses `cfn.LambdaWrap`, creates the logical database if needed, applies pending
migrations on Create/Update, and intentionally does nothing on Delete.

In v0.1.23 the migrator defaults to `provided.al2`, x86_64, 512 MB and a ten-minute
timeout. The example overrides the underlying runtime to `provided.al2023` and
builds a static Linux/amd64 Go executable. Its custom resource has a synthesis-time
update trigger; deploying a newly synthesized migration stack invokes it again.
dbmate's version ledger prevents already-applied migrations from running twice.

Add new versioned migrations instead of rewriting applied files. A successful SQL
commit is not undone by CloudFormation rollback. Deploy the migration component
deliberately and consider compatibility with still-running application code.

## SQL permissions and passwords

The user manager is an administrator during provisioning. The application uses a
separate, less privileged SQL login after provisioning. PostgreSQL roles exist
across the whole instance, so coordinate unique login names even when logical
database names differ.

The example passes:

```ts
authentication: RdsUserAuthentication.PASSWORD,
newUserSecret: applicationSecret,
schemas: ["public"],
grants: [DatabaseGrant.CONNECT, DatabaseGrant.SCHEMA_USAGE, DatabaseGrant.TABLE_ALL],
removalPolicy: RdsUserRemovalPolicy.RETAIN,
```

`CONNECT` permits database connections. `SCHEMA_USAGE` permits resolving objects
in the named schemas. `TABLE_ALL` here means SELECT, INSERT, UPDATE and DELETE on
existing tables plus default privileges for future tables created by the role
executing those grants. It does not mean SQL ownership, schema DDL, or sequence
permissions. UUID IDs in this example avoid a sequence grant. For serial/identity
columns, inspect the sequence grants needed by the application.

Schemas must already exist when the manager grants privileges. That is why
`users` depends on `migrations`. If a different SQL owner creates future tables,
the admin role's default privileges do not automatically cover that owner's
objects. Coordinate defaults or reapply the appropriate grants.

Removing a grant from the construct configuration is not a promise to revoke
previous SQL privileges. Inspect current grants and use an explicit, reviewed
revocation when required. Existing `PUBLIC` permissions and other role memberships
also matter: these constructs alone do not establish strict tenant isolation.

Passing `newUserSecret` grants the manager read/write access to that secret. In
the explicit PASSWORD path in v0.1.23, existing credentials and other JSON fields
are preserved on ordinary updates; `forceUpdate` requests a password change.
The older ARN/assumed-role path **without explicit authentication mode** can rotate
the password on updates and replace the secret payload with username/password.
Do not copy that older call pattern without checking the version's behavior.

This example retains both the SQL login and secret on deletion. The `users` stack
does not run on every migration deployment: a stack dependency orders deployment,
but does not itself cause another stack's custom resource to update. Deploy
`users` when its configuration or required grants change.

## Exact shared-infra import contract

Use the account and primary region that contain `shared-databases`. The following
values were traced from shared-infra and Milk; names and punctuation are part of
the interface:

| Helper/input | Published values consumed |
| --- | --- |
| `ParamStoredVpc({name: "shared-networking"})` | `/shared-networking/vpc-id`, `/shared-networking/availability-zones`, `/shared-networking/private-subnet-ids`, `/shared-networking/private-route-table-ids` |
| `ParamStoredSecGroup({name: "shared-databases/psql-rds/"})` | `/shared-databases/psql-rds/sec-group-id` |
| `ParamStoredSecret({name: "shared-databases/psql-rds/admin-"})` | `/shared-databases/psql-rds/admin-secret-arn` |
| `Fn.importValue("shared-databases-rds-writer-endpoint")` | RDS writer hostname |
| `Fn.importValue("shared-databases-rds-port")` | PostgreSQL port, converted with `Token.asNumber(...)` |

The SSM secret parameter contains an ARN, not the secret JSON. Importing that ARN
does not retrieve the password. An imported numeric value is a deployment-time
token; do not run `Number()`/`parseInt()` on it during synthesis.

## How another CloudFormation application gets access

A different repository/CDK app is not itself an AWS security principal. In the
same account, independent stacks can consume these exports/parameters and grant
permissions to their own Lambda roles. The actual authorizations are:

1. **Deployment identity:** the CDK/CloudFormation roles may read the referenced
   parameters, provision the consumer resources, manage their IAM roles and add
   ingress to the existing database security group. Company SCPs, boundaries and
   explicit denies still apply.
2. **Management Lambda IAM:** the migrator and user manager can call Secrets Manager
   to read the shared admin secret. `grantRead` supplies identity-policy grants;
   a same-account app boundary does not require a special trust policy between
   CloudFormation stacks.
3. **Network:** the functions use the imported VPC/private subnets. The constructs
   add `AWS::EC2::SecurityGroupIngress` resources owned by the **consumer** stack,
   referencing the shared RDS group and the consumer Lambda group. Database-owner
   code does not need a new source-group entry for each consumer when this is
   permitted by the platform's deployment policy.
4. **SQL:** the managers use the admin credential to create/migrate the named
   logical database and create/grant the application login.
5. **Application runtime:** only the API reads the application's secret. It has its
   own ingress rule and does not import or receive read access to the admin secret.

The deployer can create these IAM and ingress permissions only if its AWS policies
allow it. An import does not bypass owner restrictions. Treat shared-admin-secret
access as powerful administrative access; the shared owner may instead require
management deployments through an owner-controlled pipeline.

If a secret uses a customer-managed KMS key, the runtime role also needs decrypt
authorization and the key policy must permit it. This library's SSM secret helper
imports only the secret ARN and lacks the key reference, so do not assume
`grantRead` automatically supplies the missing KMS permissions. Import the known
key and grant the appropriate role access, with the owner's key policy configured.

CloudFormation exports are scoped to one account and region, and an export cannot
be removed/changed while another stack imports it. Delete consumers first when
cleaning up. See [CloudFormation cross-stack references](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/walkthrough-crossstackref.html)
and [Secrets Manager identity policies](https://docs.aws.amazon.com/secretsmanager/latest/userguide/auth-and-access_iam-policies.html).

## Do not confuse this with Milk's cross-account secret delivery

Milk's `sharedAccountSecrets` / destination assumed-role wiring addresses a
separate problem: delivering application credentials to a secret in another
account. It does not automatically authorize reading the RDS admin secret, grant
network reachability, or make CloudFormation exports cross-account.

For genuinely different accounts, plan the integration with the infrastructure
owner. Direct cross-account secret access needs identity permission, a secret
resource policy and customer-managed KMS-key permission. Assuming a destination
role additionally needs permission to assume it, a matching role trust policy and
the destination secret/key permissions. Cross-account VPC connectivity/security
rules are another independent requirement. See [AWS cross-account secret access](https://docs.aws.amazon.com/secretsmanager/latest/userguide/auth-and-access_examples_cross.html).

The simplest supported path in this teaching project is to deploy the database
management stacks in the RDS owner's account/region. Browser callers can be
anywhere because they call the authenticated HTTPS API, not the database.

## Boundaries of this example

The API verifies RDS TLS using AWS's CA bundle. The supplied dbmate migrator uses
`sslmode=require` (encrypted transport without the API's explicit hostname/CA
verification), and the library user manager has its own connection configuration.
Do not assume the API's TLS settings change those management clients. If your
policy requires verified TLS for every database client, update/test those clients
and the construct library as part of that rollout.

The user manager bundles its Node.js handler with Docker during synthesis. The
offline template checks deliberately skip bundling; a real `make synth`/`deploy`
still needs Docker and dependency-registry access. Local checks are not proof that
an AWS deployment, corporate policy or live SQL connection will succeed.
