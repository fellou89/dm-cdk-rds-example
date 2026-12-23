# Alternative: Aurora PostgreSQL with an HTTPS SQL interface

Choose this lesson if you want the browser to query through AWS's **RDS Data API**
without writing an application API backend. It provisions a **new Aurora PostgreSQL
cluster**. The existing shared-infra RDS PostgreSQL instance cannot enable this
Aurora feature. Switching modes does not migrate existing data.

This is an opt-in lab: `DATABASE_MODE=aurora`. The default `owned` and `shared`
lessons still use API Gateway and a Go API Lambda. This lesson keeps the migration
and user-management Lambdas, which run during infrastructure deployment, but
creates **no application API Gateway or application API Lambda**.

The new [AuroraDataApi construct](../.cdk/lib/aurora-data-api.ts) is a **local teaching
prototype**. It is not available from `dm-cdk-constructs` v0.1.23. The learner can
use it as the starting point for a contribution to that library; see the final
section for the intended scope of that contribution.

## Understand what changes

```mermaid
flowchart LR
    Browser[Browser JavaScript] -->|code + PKCE sign-in| UserPool[Cognito user pool]
    Browser -->|ID token| IdentityPool[Cognito identity pool]
    IdentityPool -->|temporary AWS credentials| Browser
    Browser -->|signed HTTPS SQL request| DataAPI[AWS RDS Data API]
    DataAPI -->|read application credential| Secret[Secrets Manager]
    DataAPI --> Aurora[Private Aurora PostgreSQL]
    Managers[Deployment-only migration/user Lambdas] -->|PostgreSQL over TCP| Aurora
```

The browser still cannot open a normal PostgreSQL TCP socket. Data API provides
the HTTP-speaking service between it and the database. AWS manages the endpoint
and database connections. There is no browser-to-database security-group rule and
no reason to make the writer public. [AWS Data API overview](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/data-api.html).

| Concern | Original API lesson | Aurora Data API lesson |
| --- | --- | --- |
| Database | Standard RDS PostgreSQL, new or shared | New Aurora PostgreSQL cluster |
| Browser request | `GET /widgets` or `POST /widgets` | AWS `ExecuteStatement` with SQL and parameters |
| Request authentication | Bearer access token checked by API Gateway | Temporary AWS credentials sign the Data API request |
| Backend application code | Go handler chooses SQL and validates input | Browser supplies SQL; IAM and PostgreSQL authorize it |
| Credentials | API Lambda reads the application secret | Federated browser role can read the application secret |
| Migration/user provisioning | Your existing library constructs over TCP | Same constructs over Aurora's TCP endpoint |
| Browser database client | HTTP fetch to your API | AWS Data API SDK/compatible adapter |

## Know the authorization tradeoff before choosing this path

This lab uses a shared application SQL login for all invited users. Each signed-in
user gets `rds-data:ExecuteStatement` on this cluster and `GetSecretValue` on this
application secret. **That role can retrieve the SQL password**, even though the
example frontend never explicitly requests or displays it. The admin secret is
not granted. IAM permissions are scoped to these resource ARNs.

Anyone holding these temporary credentials can submit other SQL that the login's
grants allow. The user-manager grants table SELECT/INSERT/UPDATE/DELETE in `public`;
the demo's two buttons do not reduce those privileges. Frontend validation cannot
enforce row ownership, tenant isolation or a rule such as “only update your own
widgets.” SQL constraints and a deliberately designed authorization model must
enforce the required boundaries. This lab assumes its invited users are trusted
with the same SQL privileges and dataset.

This differs from the original API, which keeps the SQL credentials behind the
handler and exposes fixed operations. If users must not hold that level of SQL
access, a generated API such as Amplify/AppSync can still avoid hand-written HTTP
handlers while keeping authorization in a service. See [Data API permissions](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/data-api.access.html)
and [Amplify's existing SQL integration](https://docs.amplify.aws/react/build-a-backend/data/connect-to-existing-data-sources/connect-postgres-mysql-database/).

## 1. Prepare the environment and inspect the code

Complete [AWS access and bootstrap](01-aws-and-cdk.md). Use a sandbox profile and
the same region throughout. The existing lesson's sample names remain valid;
`aurora` gets a separate physical stack/resource namespace.

```sh
export AWS_PROFILE=cdk-lab
export AWS_REGION=us-east-1
export AWS_DEFAULT_REGION="$AWS_REGION"
aws sts get-caller-identity
make install
make check
make list DATABASE_MODE=aurora
```

The stack IDs should be `network`, `database`, `migrations`, `users`, `auth`, and
`data-access`. The database's physical stack name is
`example-project-dev-aurora-cluster`.

Read these files in order:

1. [aurora-data-api.ts](../.cdk/lib/aurora-data-api.ts): local reusable prototype;
   creates a secret, security group, cluster and Serverless v2 writer. The HTTP
   interface is enabled with `enableDataApi: true`.
2. [aurora-stack.ts](../.cdk/lib/aurora-stack.ts): wraps the prototype in a deployment
   boundary and selects the engine version.
3. [app.ts](../.cdk/bin/app.ts): plugs the cluster's TCP references into the existing
   migrator and user manager, then selects the new `data-access` stack.
4. [data-access-stack.ts](../.cdk/lib/data-access-stack.ts): creates the identity
   pool, authenticated IAM role and application-only grants.

The sample pins Aurora PostgreSQL 17.4. Confirm your region supports both this
engine version and Data API before provisioning; use a supported version in
`aurora-stack.ts` if necessary:

```sh
aws rds describe-db-engine-versions --engine aurora-postgresql \
  --engine-version 17.4 --query 'DBEngineVersions[].EngineVersion'
aws rds describe-orderable-db-instance-options --engine aurora-postgresql \
  --engine-version 17.4 --db-instance-class db.serverless \
  --query 'OrderableDBInstanceOptions[].{Version:EngineVersion,Class:DBInstanceClass}'
```

Also check [Data API region/version support](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/data-api.regions.html).
Aurora Serverless v2 and Data API are separate features. This lab has a running
0.5-ACU minimum and a 2-ACU maximum; it does **not** configure auto-pause. One writer
and no readers is a teaching/cost choice, not a production availability design.
Aurora storage, compute, NAT and retained resources incur charges.

## 2. Deploy the network, then the cluster

As in the original lesson, inspect and deploy one component at a time:

```sh
make synth COMPONENT=network DATABASE_MODE=aurora
make diff COMPONENT=network DATABASE_MODE=aurora
make deploy COMPONENT=network DATABASE_MODE=aurora

make synth COMPONENT=database DATABASE_MODE=aurora
make diff COMPONENT=database DATABASE_MODE=aurora
make deploy COMPONENT=database DATABASE_MODE=aurora
```

The network still has isolated database subnets and private function subnets with
NAT for deployment-time managers. The cluster template should contain
`AWS::RDS::DBCluster` with `Engine: aurora-postgresql`, `EnableHttpEndpoint: true`,
encrypted storage, retention and deletion protection. Its writer should have
`DBInstanceClass: db.serverless` and `PubliclyAccessible: false`.

```sh
aws rds describe-db-clusters \
  --db-cluster-identifier example-project-dev-aurora-postgres \
  --query 'DBClusters[0].{Status:Status,Engine:Engine,HTTP:HttpEndpointEnabled,Writer:Endpoint}'
```

**Checkpoint:** the cluster is available and `HTTP` is true. The writer hostname
is the **TCP** endpoint. Do not use it in `fetch()`; the AWS SDK selects the
regional HTTPS Data API endpoint. [Enabling Data API](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/data-api.enabling.html).

## 3. Apply root migrations, then create the application user

```sh
make synth COMPONENT=migrations DATABASE_MODE=aurora
make diff COMPONENT=migrations DATABASE_MODE=aurora
make deploy COMPONENT=migrations DATABASE_MODE=aurora

make synth COMPONENT=users DATABASE_MODE=aurora
make diff COMPONENT=users DATABASE_MODE=aurora
make deploy COMPONENT=users DATABASE_MODE=aurora
```

The Go migrator still packages root `migrations/` and runs dbmate over TCP. The
library's user manager still creates the application login and secret over TCP.
Each manager owns an ingress rule to the cluster's security group. No browser
ingress is added. The cluster parameter group uses SCRAM password encryption for
Data API compatibility with modern Aurora PostgreSQL.

**Checkpoint:** both custom resources complete, and the application secret has a
credential version. These steps do not create a request-serving backend. The
Makefile still builds the existing Go assets for the app's other modes; the Go API
asset is not deployed in Aurora mode.

## 4. Deploy sign-in, then browser AWS permissions

```sh
make synth COMPONENT=auth DATABASE_MODE=aurora
make diff COMPONENT=auth DATABASE_MODE=aurora
make deploy COMPONENT=auth DATABASE_MODE=aurora

make synth COMPONENT=data-access DATABASE_MODE=aurora
make diff COMPONENT=data-access DATABASE_MODE=aurora
make deploy COMPONENT=data-access DATABASE_MODE=aurora
```

Invite a test user in the Cognito user pool identified by `UserPoolId`, as in the
original browser lesson. The public client uses authorization code + PKCE, with
`http://localhost:8080/` as its callback/logout URL. Aurora mode requests `openid`;
it does not use the original API's `widgets/read` and `widgets/write` route scopes.

The **user pool** signs the person in. The additional **identity pool** exchanges
their user-pool ID token for temporary AWS credentials. Only authenticated users
of this pool/client are accepted; there is no guest role. The IAM role's trust
policy restricts the identity-pool ID and requires authenticated identities.

The prototype's `grantApplicationAccess(role, applicationSecret)` grants only
`ExecuteStatement` on the cluster plus read access to the selected application
secret. It deliberately avoids CDK's `cluster.grantDataApiAccess(role)`: that
helper also grants the cluster credential secret, which here is the admin secret.
This distinction should be preserved in a library contribution.

**Checkpoint:** inspect the synthesized policies. There should be no admin-secret
grant, `rds-data:*`, unrestricted cluster resource, public database ingress, or
unauthenticated identity role. [Federating browser credentials](https://docs.aws.amazon.com/sdk-for-javascript/v3/developer-guide/loading-browser-credentials-cognito.html).

## 5. Build and run the browser client

```sh
make browser-install
make browser-build
make browser-config DATABASE_MODE=aurora
make serve
```

Open **http://localhost:8080/**, sign in, load widgets, create one and load again.
The same small page now chooses [data-api-client.js](../web/data-api-client.js).
Its SDK dependencies and lockfile live under `web/`; esbuild produces the ignored
`web/data-api.bundle.js`. No Node TCP libraries or `pg` polyfill are involved.

The generated config contains the cluster/application-secret ARNs, database name,
region, Cognito identifiers and browser origin. ARNs identify resources; they are
not credential values. ID tokens and temporary AWS credentials remain in memory.
The UI asks for sign-in again after its short session expires. Signing out does
not immediately revoke temporary AWS credentials that have already been issued.

In browser Network tools, expect Cognito federation calls followed by a signed
request to `https://rds-data.REGION.amazonaws.com/Execute`. The SDK supplies AWS
Signature Version 4 headers. A user-pool bearer token by itself does not authorize
Data API. Unlike the API Gateway lesson, there is no app-owned CORS origin list;
AWS handles the service's browser CORS response, while IAM authorizes requests.

The browser sends a parameterized `INSERT` or bounded `SELECT` and requests JSON
results. Parameterization avoids concatenating the name into SQL; it does not
prevent an authorized caller from making a different `ExecuteStatement` request.

For an independent check with your **developer profile**, take `ClusterArn`,
`ApplicationSecretArn` and `DatabaseName` from `.cdk/outputs-aurora-data-access.json`:

```sh
export DB_CLUSTER_ARN='PASTE_ClusterArn'
export APP_DB_SECRET_ARN='PASTE_ApplicationSecretArn'
export APP_DB_NAME='exampleprojectdev'
aws rds-data execute-statement \
  --resource-arn "$DB_CLUSTER_ARN" --secret-arn "$APP_DB_SECRET_ARN" \
  --database "$APP_DB_NAME" --sql 'SELECT current_user, current_database()' \
  --format-records-as JSON
```

Expect the application SQL username and database. This CLI check uses the
developer's AWS permissions, so it does not validate the browser role. To inspect
that role's behavior, test the browser's signed-in request and verify its role
policies. The automated synthesis checks verify the intended resource boundaries;
they do not substitute for a live AWS test.

## PostgreSQL compatibility and implementation choices

**Aurora PostgreSQL still supports PostgreSQL and `psql`.** With network access to
its TCP endpoint, native tools, the Node `pg` driver and the existing Go migration
handler can connect. Enabling Data API adds another interface; it does not force
you to switch to MySQL or disable the native PostgreSQL endpoint.
[Aurora connection tools](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/Aurora.Connecting.html).

The browser's HTTP implementation is different:

| Existing tool/assumption | What changes for Data API |
| --- | --- |
| `psql`, Node `pg`, Go `pgx` | Speak PostgreSQL over TCP; cannot target the HTTPS endpoint directly |
| ORM or query builder | Needs a Data API-compatible adapter; verify supported versions, transactions and type mapping |
| sqlc-generated Go methods | Still useful for the original Go backend; this browser implementation does not run them |
| SQL parameters/results | Data API named parameters and JSON/typed result fields; adapt serialization |
| Transactions | Separate Begin/Execute/Commit/Rollback API calls and transaction IDs; this sample grants only ExecuteStatement and uses single-statement auto-commit |
| Persistent sessions/features | Verify API session behavior, supported types, payload limits and feature support instead of assuming a native connection |

The database remains PostgreSQL-compatible, while the browser data-access layer
depends on an AWS-specific API. Check the chosen Aurora version's extensions and
features against project requirements too. [Data API operations](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/data-api-operations.html),
[API limitations](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/data-api.limitations.html),
[session management](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/data-api.session-management.html).

## Troubleshooting and cleanup

| Symptom | Check |
| --- | --- |
| Engine/version/class not available | Supported Aurora version, region and `db.serverless`; this is a cluster deployment |
| HTTP endpoint not enabled | Cluster's `HttpEndpointEnabled`, correct cluster ARN, Data API support |
| Identity federation denied | ID token, provider name, configured client, authenticated role attachment and trust conditions |
| Data API access denied | Cluster ARN, application-secret read permission, credential expiry and any organizational denies |
| Database authentication failure | User manager completed, application secret matches the SQL login, SCRAM password configuration |
| Missing browser bundle | `make browser-install`, then `make browser-build`; browser config must use Aurora mode |
| Missing table/SQL privilege | Migrations and user-manager deployments completed against this cluster/database |

After source changes, run `make check`; for browser changes also run
`npm --prefix web test` (bundles the SDK and uses stubbed AWS responses, no live
credentials). Deploy only the affected component with `--exclusively`,
as the Makefile does. Regenerate browser config after relevant output changes.

To remove consumers after deciding the lab is no longer needed:

```sh
npm --prefix .cdk run cdk -- destroy data-access --exclusively -c databaseMode=aurora
npm --prefix .cdk run cdk -- destroy auth --exclusively -c databaseMode=aurora
npm --prefix .cdk run cdk -- destroy users --exclusively -c databaseMode=aurora
npm --prefix .cdk run cdk -- destroy migrations --exclusively -c databaseMode=aurora
```

The cluster/writer, admin/application secrets, SQL login and user pool are retained
by default. For a disposable cluster, verify any required backups, then change
the cluster's `removalPolicy` to `DESTROY` and `deletionProtection` to `false` in
`aurora-data-api.ts`; review/deploy `database` before destroying it. Destroy
`network` only after the database is gone. Review retained secrets/user pool
separately. Retention does not stop Aurora or NAT charges.

## Turn the local prototype into a library contribution

`AuroraDataApi` is a proposed addition to **your** `dm-cdk-constructs` library,
built from existing AWS CDK constructs. It does not claim to invent or replace
AWS CDK's `DatabaseCluster`. Before submitting a PR:

1. Agree on a public name/API and supported Aurora engine versions. Expose
   project-specific choices such as capacity, readers, encryption, backups and
   retention instead of carrying this lab's fixed settings into every project.
2. Preserve separate admin/application secrets. Provide a grant helper that
   requires the intended application credential; test that it cannot silently
   grant administrative access. Document any customer-managed KMS permissions.
3. Expose both the cluster ARN for Data API and endpoint/VPC/security-group
   references for existing `RdsMigrator`/`RdsUserManager` consumers.
4. Keep application sign-in and identity-pool policy in the consuming app unless
   the library explicitly wants a separate opinionated browser-access construct.
5. Add library tests for encryption, retention, HTTP enablement, private networking,
   application-secret grants and TCP management compatibility; add documentation
   covering browser SQL privileges and native-driver/Data API differences.
6. Validate a real sandbox deployment, migrations, HTTP queries and a native
   PostgreSQL connection. Submit the construct, exports, tests and documentation
   as a PR. After release, replace this example's local import with the library's
   exported construct and pin the new version.

This example includes offline synthesis checks and a buildable browser client.
It has not been deployed to AWS or validated with a live sign-in/SQL session.
