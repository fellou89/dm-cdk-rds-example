# Deploy each component and inspect the result

Complete [AWS access and bootstrap](01-aws-and-cdk.md) first. Run commands from
the project root with the same `AWS_PROFILE` and region throughout a deployment.
Start with `owned` in a sandbox to learn every resource. Use the shared-mode
section when the platform team has already provided RDS.

For the optional `aurora` mode, use [the separate Data API walkthrough](05-aurora-data-api.md).
Its database and final access component differ from this lesson.

## Before the first deployment

Edit the settings at the top of [.cdk/bin/app.ts](../.cdk/bin/app.ts): project,
stage, database name, SQL username and browser origin. For this walkthrough leave
the sample names and `http://localhost:8080`. Choose an appropriate VPC CIDR in
`network-stack.ts` if your organization assigns address ranges.

The commands below use the sample stack names:

```sh
export AWS_PROFILE=cdk-lab
export AWS_REGION=us-east-1
export AWS_DEFAULT_REGION="$AWS_REGION"
export STACK_PREFIX=example-project-dev-owned
aws sts get-caller-identity
make install
make check
make list DATABASE_MODE=owned
```

`make check` builds Go, runs tests, typechecks CDK, and synthesizes all three modes in
temporary folders with fake account IDs and dependency bundling disabled. It
does not prove AWS permissions, live SQL or sign-in. Normal `make synth` and
`deploy` use real dependency bundling and your selected account.

Check the library's pinned engine/class is offered before provisioning:

```sh
aws rds describe-orderable-db-instance-options --engine postgres \
  --engine-version 17.4 --db-instance-class db.t3.small \
  --query 'OrderableDBInstanceOptions[].{Version:EngineVersion,Class:DBInstanceClass}'
```

An empty result means you need a supported engine/class configuration before
deploying the instance. The current library defaults include 100 GiB storage with
a 1,000 GiB autoscaling limit and seven days of backups. The sample development
configuration uses a single-AZ instance; changing `isDevelop` affects reliability
presets. Inspect these in the generated template.

## Use the same cycle at each step

| Command | What happens |
| --- | --- |
| `make synth COMPONENT=...` | Runs the CDK app and generates a CloudFormation template; may bundle assets/look up context |
| `make diff COMPONENT=...` | Compares the proposed template with AWS; review IAM/network/replacement changes |
| `make deploy COMPONENT=...` | Uploads assets and asks CloudFormation to create/update this component |

`COMPONENT` is the **short CDK stack ID**, such as `database`. Its physical
CloudFormation name is different, such as `example-project-dev-owned-instance`.
Both appear in `cdk ls`. The Makefile writes per-component outputs to
`.cdk/outputs-owned-COMPONENT.json`.

The deploy commands use **`--exclusively`**: only the selected stack is deployed,
even if its code declares dependencies. Complete prerequisites in order. Without
that flag, CDK normally includes dependencies, which could rerun a migration when
you intended only to update the API. [CDK deploy reference](https://docs.aws.amazon.com/cdk/v2/guide/ref-cli-cmd-deploy.html).

## Step 1 — Network

Read [network-stack.ts](../.cdk/lib/network-stack.ts).

```sh
make synth COMPONENT=network DATABASE_MODE=owned
make diff COMPONENT=network DATABASE_MODE=owned
make deploy COMPONENT=network DATABASE_MODE=owned
```

In `.cdk/cdk.out/network.template.json` or the CloudFormation template view, find
the VPC, six subnets across two availability zones, route tables, internet gateway
and NAT gateway. CDK's `Vpc` construct creates this whole group of resources.

In the AWS VPC console, use the `VpcId` output to inspect routes. Public subnets
reach the internet gateway; function subnets have outbound access through NAT;
database subnets have no internet default route. A subnet being called “public”
does not by itself grant inbound access to every resource.

**Checkpoint:** CloudFormation reports completion and the VPC exists. There is no
RDS instance, application secret or application Lambda yet. NAT and public IPv4
resources can incur charges from this point.

## Step 2 — Database instance

Read [database-stack.ts](../.cdk/lib/database-stack.ts).

```sh
make synth COMPONENT=database DATABASE_MODE=owned
make diff COMPONENT=database DATABASE_MODE=owned
make deploy COMPONENT=database DATABASE_MODE=owned
```

Find `AWS::RDS::DBInstance`, the subnet/parameter groups, a security group with no
application ingress, and a generated admin secret. The secret's JSON fields are
`username` and `password`; the template contains generation instructions rather
than a password. RDS uses Secrets Manager dynamic references for its credentials.

```sh
aws rds describe-db-instances \
  --db-instance-identifier example-project-dev-owned-postgres \
  --query 'DBInstances[0].{Status:DBInstanceStatus,Public:PubliclyAccessible,Host:Endpoint.Address,Port:Endpoint.Port}'
```

**Checkpoint:** status is `available`, `Public` is false, and the endpoint/port
match the stack outputs. RDS created the initial logical database
`exampleprojectdev`, but the `widgets` table and application login do not exist.
Provisioning the instance can take several minutes.

The parameter group enables `pg_stat_statements` and statement logging through
the library preset. Review logging requirements for a real project. The example
keeps deletion protection and retention enabled; learn cleanup before deleting
durable stacks.

## Step 3 — Database creation and migrations

Read [migrations-stack.ts](../.cdk/lib/migrations-stack.ts),
[the Go handler](../cmd/migrator/main.go), and [the first migration](../migrations/20261118000100_create_widgets.sql).

```sh
make synth COMPONENT=migrations DATABASE_MODE=owned
make diff COMPONENT=migrations DATABASE_MODE=owned
make deploy COMPONENT=migrations DATABASE_MODE=owned
```

The build compiles the Go handler and copies the root SQL files into the asset.
The stack creates a private Lambda, a role allowed to read the **admin** secret,
an ingress rule permitting that Lambda's group to reach RDS on the database port,
and a custom resource that invokes the Lambda during deployment.

The handler creates the logical database if absent, applies pending dbmate
migrations and responds to CloudFormation. Owned mode already has the database;
shared mode needs this creation step. Delete requests preserve data.

In CloudWatch Logs, open `/aws/lambda/<MigratorFunctionName output>` and look for
the migration execution. You can also use:

```sh
aws logs tail /aws/lambda/PASTE_MIGRATOR_FUNCTION_NAME --since 10m
```

**Checkpoint:** the custom resource reports success. The database contains
`public.widgets` and dbmate's migration ledger. Once the API is deployed, its
first GET will give you an application-level confirmation of the schema.

The library adds a timestamp to its trigger at synthesis, so each newly synthesized
migration-stack deployment runs the handler again. dbmate applies only pending
versions. CloudFormation rollback does not roll back SQL already committed.

## Step 4 — Application user and credentials

Read [users-stack.ts](../.cdk/lib/users-stack.ts).

```sh
make synth COMPONENT=users DATABASE_MODE=owned
make diff COMPONENT=users DATABASE_MODE=owned
make deploy COMPONENT=users DATABASE_MODE=owned
```

This creates a credential secret and another management Lambda/custom resource.
Using the admin secret, it creates `example_project_dev_app`, grants connection,
schema usage and table CRUD, and saves the generated application password.

Inspect the manager's role: admin-secret read and application-secret read/write.
Inspect its separate database ingress rule. The password is not a stack output;
`ApplicationSecretArn` is only the identifier of the secret.

**Checkpoint:** the manager succeeds and Secrets Manager shows a current version
of the application secret. There is still no public API. Runtime services will
read this application's credentials, not the admin credentials.

The table uses UUID IDs, so sequence grants are unnecessary. `TABLE_ALL` in this
library is table CRUD, not SQL ownership or schema modification. See the
[grant reference](04-library-reference.md#sql-permissions-and-passwords).

## Step 5 — Browser sign-in

Read [auth-stack.ts](../.cdk/lib/auth-stack.ts).

```sh
make synth COMPONENT=auth DATABASE_MODE=owned
make diff COMPONENT=auth DATABASE_MODE=owned
make deploy COMPONENT=auth DATABASE_MODE=owned
```

This creates a Cognito user pool, the `widgets/read` and `widgets/write` OAuth
scopes, a **public client without a client secret**, and a login domain.

In the Cognito console, select the `UserPoolId` output, create a test user with
an email address you control, and send the invitation. The user sets/changes the
temporary password during sign-in. Self-sign-up is disabled. This user is an
application user; it is unrelated to the AWS Identity Center developer account.

**Checkpoint:** the pool has your invited user. The app client's authorization
code grant is enabled, and callback and sign-out URLs both contain
`http://localhost:8080/`. Keep the trailing slash.

## Step 6 — API with private database access

Read [api-stack.ts](../.cdk/lib/api-stack.ts) and [cmd/api/main.go](../cmd/api/main.go).

The example reserves five concurrent API Lambda invocations to limit database
connections. Check the region's available unreserved concurrency before deploying:

```sh
aws lambda get-account-settings \
  --query 'AccountLimit.UnreservedConcurrentExecutions'
```

AWS requires 100 units to remain unreserved, so this value must be at least 105
before adding this function's reservation. A new account may have a smaller quota;
request an increase through Service Quotas, or use an established sandbox, before
this step. See [reserved concurrency](https://docs.aws.amazon.com/lambda/latest/dg/configuration-concurrency.html)
and [new-account deployment quotas](https://docs.aws.amazon.com/lambda/latest/dg/troubleshooting-deployment.html).

```sh
make synth COMPONENT=api DATABASE_MODE=owned
make diff COMPONENT=api DATABASE_MODE=owned
make deploy COMPONENT=api DATABASE_MODE=owned
```

This creates an HTTPS API Gateway endpoint, JWT authorizer, protected GET/POST
routes, and a Go Lambda in private subnets. The Lambda's role can read only the
application secret. Its security group is allowed to reach RDS. It connects with
TLS certificate/hostname verification and executes parameterized sqlc queries.

Inspect the synthesized template before deployment: both `/widgets` routes have
`AuthorizationType: JWT` and a scope; CORS lists exactly `http://localhost:8080`;
RDS ingress references the Lambda's security-group ID rather than a public CIDR.

**Checkpoint:** use the `ApiUrl` output without a token:

```sh
curl -i https://PASTE_API_ID.execute-api.us-east-1.amazonaws.com/widgets
```

Expect `401 Unauthorized`. A public HTTPS endpoint can still require authenticated
requests. It is not a public database endpoint.

Now follow [browser access](03-browser-access.md) to sign in and create a widget.

## Shared RDS path

Shared mode deploys **four consumer stacks** and imports the shared VPC, RDS group,
admin-secret ARN and writer endpoint. The shared owner must permit the management
Lambdas to read the admin secret and the deployer to add ingress rules.

Use the shared database account's profile and primary region. Confirm these first:

```sh
aws sts get-caller-identity
aws cloudformation list-exports \
  --query "Exports[?starts_with(Name, 'shared-databases-')].[Name,Value]"
aws ssm get-parameters --names \
  /shared-networking/vpc-id /shared-networking/availability-zones \
  /shared-networking/private-subnet-ids /shared-networking/private-route-table-ids \
  /shared-databases/psql-rds/sec-group-id \
  /shared-databases/psql-rds/admin-secret-arn
```

There should be no missing parameters. Coordinate the logical database and SQL
username with the shared owner; roles are instance-wide. Then do steps 3–6, changing
each command's mode to `shared`. For example:

```sh
make list DATABASE_MODE=shared
make synth COMPONENT=migrations DATABASE_MODE=shared
make diff COMPONENT=migrations DATABASE_MODE=shared
make deploy COMPONENT=migrations DATABASE_MODE=shared
# Continue users, auth, api in that order, each with synth/diff/deploy.
```

Expect no new RDS instance, VPC or NAT gateway. Each consumer's ingress rule is
owned by that consumer stack. Different repositories can use the same-account
resources without a special “trust another CDK app” relationship. See the
[exact import and permission contract](04-library-reference.md).

## Change code and synchronize the deployment

There is no required `cdk sync` step. The normal sequence is edit → build/generate
→ synth → diff → deploy. Pick the component whose behavior changed:

| Change | What to deploy |
| --- | --- |
| New SQL migration | `migrations`; regenerate models if schema changed, then deploy API changes as needed |
| Query or Go HTTP handler | Run `make generate` for query changes, `make check`, then deploy `api` |
| User grants/schema list | `users` after schema migrations |
| Browser origin | Update `browserOrigin` in app.ts, deploy `auth` and `api`, regenerate browser config |
| Browser HTML/JS only | Refresh the local browser; for a hosted frontend, publish its files separately |
| VPC/RDS settings | Review/deploy the owning stack, paying attention to replacement warnings |

For a small migration exercise, add a new versioned SQL file creating an index on
`widgets.name`, run `make generate`, and deploy `migrations` twice. The second run
should find no pending migration. Do not edit a migration already applied to a
shared/deployed database. For an API-only edit:

```sh
make check
make synth COMPONENT=api DATABASE_MODE=owned
make diff COMPONENT=api DATABASE_MODE=owned
make deploy COMPONENT=api DATABASE_MODE=owned
```

`cdk watch` is an optional later convenience. It defaults to hotswap, which can
bypass CloudFormation and introduce drift. A Go app also needs a watch build hook;
watching source files alone will not rebuild `bootstrap`. Use the explicit loop
above for this lesson and for database changes. [CDK watch](https://docs.aws.amazon.com/cdk/v2/guide/ref-cli-cmd-watch.html).

## Diagnose a failed step

Open that stack's CloudFormation Events first and identify the first failed
resource. For a custom-resource failure, check its Lambda log. Fix the cause and
redeploy the same component; if the stack is in a rollback state, resolve that
state in CloudFormation first. A failed creation in `ROLLBACK_COMPLETE` may need
the failed stack deleted before retrying; inspect retained resources first.

| Symptom | Check |
| --- | --- |
| Wrong account or expired credentials | `aws sts get-caller-identity`; renew SSO login |
| Missing bootstrap bucket/SSM parameter | Correct account/region bootstrapped with the expected qualifier |
| Missing export on a component deployment | Earlier steps deployed; `--exclusively` intentionally does not deploy prerequisites |
| Ingress permission denied in shared mode | Deployer/CloudFormation role can modify the existing RDS security group |
| Custom resource times out | Private subnet routes, NAT or endpoints, database ingress, secret permissions and response-URL access |
| User-manager Docker bundle fails | Docker is running; dependency installation has npm access |
| Reserved concurrency exceeds quota | Complete the Lambda quota check in step 6 |
| API error | Use the separate browser troubleshooting guide to distinguish JWT, CORS, network and SQL failures |

## Cleanup and retained data

The default retains RDS, its admin secret, the application secret/login and the
Cognito user pool. Retention preserves data but does not stop charges. Consumer
functions/rules can be removed in reverse order, after deciding you no longer
need this deployment:

```sh
npm --prefix .cdk run cdk -- destroy api --exclusively -c databaseMode=owned
npm --prefix .cdk run cdk -- destroy auth --exclusively -c databaseMode=owned
npm --prefix .cdk run cdk -- destroy users --exclusively -c databaseMode=owned
npm --prefix .cdk run cdk -- destroy migrations --exclusively -c databaseMode=owned
```

For shared mode, use `databaseMode=shared`; never destroy the shared infrastructure
as part of this consumer lab. The shared owner handles intentional SQL database/
role removal after checking ownership and retention needs.

For a disposable **owned** lab, full cleanup requires a deliberate data decision:

1. Take/verify any backup you need. Removing the instance removes its live data.
2. After deleting consumers, change the instance's removal policy to `DESTROY` and
   `deletionProtection` to `false` in `database-stack.ts`. Review and deploy only
   `database` so CloudFormation receives that policy change.
3. Destroy `database`, then `network`. Do not destroy networking while a retained
   database still uses its subnets/security group.
4. Review retained application/admin secrets and the Cognito user pool separately;
   delete them explicitly only when no longer needed. Name reuse can conflict with
   retained resources or secrets pending deletion.

Keep `CDKToolkit` if other projects use it. Do not use account-wide cleanup commands
to remove this example.
