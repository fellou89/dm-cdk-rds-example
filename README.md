# Learn CDK with a PostgreSQL application

This project teaches you to give a browser app access to PostgreSQL on AWS, then
build the required infrastructure one component at a time. The sample app lists
and creates “widgets”: simple rows with an ID, name and creation time.

## Why the browser needs an HTTP service

Amazon RDS is AWS's managed database service. A standard RDS PostgreSQL endpoint
speaks the PostgreSQL protocol over TCP, usually on port 5432. An ordinary browser
page cannot open that kind of socket.
Its `fetch()` calls speak HTTP; WebSockets speak another protocol that PostgreSQL
does not accept. Installing a JavaScript PostgreSQL driver such as Node's `pg`
does not add Node's TCP networking APIs to the browser.

The `owned` (new RDS instance) and `shared` (existing instance) modes use this route:

**Browser → HTTPS API → private PostgreSQL connection → RDS**

AWS API Gateway checks the user's sign-in token, then invokes a small Go function
in AWS Lambda. That function validates input and runs fixed SQL operations. The
database password stays in AWS; the browser receives neither it nor AWS access
keys. Opening a firewall port or changing CORS rules cannot replace this service.

Read [why a browser cannot use a PostgreSQL driver](docs/03-browser-access.md#why-a-postgresql-driver-cannot-run-in-this-page)
for the protocol/runtime distinction. The rest of that guide explains sign-in,
credentials, network rules and CORS: the browser's cross-origin response policy.

## The alternative: Aurora's Data API

If you want to avoid writing an application API, this project also supports a
**new Aurora PostgreSQL cluster with RDS Data API**, an AWS-managed HTTPS SQL service:

**Browser → signed HTTPS SQL request → AWS Data API → private Aurora cluster**

This works because the browser calls an HTTP service. AWS manages the database
connections. After sign-in, Amazon Cognito, AWS's user identity service, gives the
browser temporary AWS credentials through an identity pool. The AWS JavaScript
SDK uses them to sign Data API requests. This mode needs no Go application API.
See the [AWS Data API overview](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/data-api.html).

The choice changes both access and client code:

- It requires Aurora; it cannot enable HTTP on the existing shared RDS instance.
- Aurora PostgreSQL still supports `psql` and normal PostgreSQL drivers where TCP
  access is available. The **browser's HTTP path** uses the AWS SDK or a compatible
  adapter, with different request, result and transaction handling.
- In this example, signed-in users share one SQL login. Their AWS role can read
  that login's password and submit any SQL its database grants allow. Browser
  buttons do not restrict those permissions. This assumes trusted users sharing
  one dataset; it does not provide per-user data isolation.

Follow the [Aurora lesson](docs/05-aurora-data-api.md) for the full permission model,
compatibility limits and deployment steps. Its `AuroraDataApi` construct is a
**local prototype** you can propose as a contribution to `dm-cdk-constructs`; it
is not part of the library version used here.

## What the Go code does in each path

**Aurora removes the Go application API, but still uses the Go migrator.**
Lambda runs these programs on AWS, not in the browser.

| Code | Job | Used in |
| --- | --- | --- |
| [cmd/migrator/main.go](cmd/migrator/main.go) | During deployment, read the admin secret, create the logical database if absent, and use dbmate to apply pending SQL migrations. Report success/failure to CloudFormation. | All three modes |
| [cmd/api/main.go](cmd/api/main.go) | Handle browser requests passed through API Gateway: list/create widgets, validate input, and query PostgreSQL using the application login. | `owned`, `shared` |
| [internal/db/](internal/db/) | Generated Go row types and query methods used by the API. These files neither create tables nor apply migrations. | `owned`, `shared` |

`RdsUserManager` supplies a Node.js Lambda to create the SQL user; no Go program
is needed for that. Go follows Milk's example; neither CDK nor RDS requires it.

```text
migrations/*.sql + queries/*.sql → make generate → internal/db/*.go
migrations/*.sql + cmd/migrator  → make build    → deploy migrations → database tables
```

`make generate` runs **sqlc** against local SQL files; it does not inspect or change
a live database. Edit SQL sources and regenerate, rather than editing `internal/db/`.
The [Aurora browser client](web/data-api-client.js) sends SQL through the AWS SDK
and does not use the generated Go code.

`make build` packages both Go programs as Lambda executables named `bootstrap`
and copies root `migrations/` into `build/migrator/`.
**`RdsMigrator.path` points to that built package, not directly to the SQL folder.**
Edit root migrations; build output is disposable. The build also compiles the API
in Aurora mode, but does not deploy it.
See [migration and model generation details](docs/04-library-reference.md#migrations-and-generated-go-models).

## Choose a path and follow its lessons

Start with [1. AWS access and CDK from scratch](docs/01-aws-and-cdk.md). It covers
an account, deployment role, temporary credentials, tools, creating a CDK app and
**bootstrapping**: preparing an account/region to receive CDK deployments.
Your developer credentials are separate from the browser user's sign-in.

Then choose one path:

| `DATABASE_MODE` | What you build or reuse | Walkthrough |
| --- | --- | --- |
| `owned` (default) | New private RDS instance and network, plus the Go API | [2. Deploy component by component](docs/02-deploy-step-by-step.md), then [3. Connect the browser](docs/03-browser-access.md) |
| `shared` | A new logical database/user on the existing shared RDS instance, plus the Go API; same AWS account and primary region as shared-infra | Shared-mode steps in [lesson 2](docs/02-deploy-step-by-step.md), then [lesson 3](docs/03-browser-access.md) |
| `aurora` | New private Aurora cluster and network, with browser access through Data API | [5. Aurora Data API](docs/05-aurora-data-api.md) after lesson 1 |

Lesson 5 does not require deploying lessons 2–3 first. All modes share one widgets
dataset; sign-in alone does not implement per-user data ownership.
Keep [4. Construct library reference](docs/04-library-reference.md) nearby for
exact inputs, shared-infra names, SQL grants and permissions.

## How CDK and the library fit into your project

**AWS Cloud Development Kit (CDK)** turns infrastructure code into a
**CloudFormation template**: a description AWS uses to create and update resources.
In this project that code is TypeScript under `.cdk/`; it is separate from the
JavaScript browser app and the Go Lambda programs.

- An **app** is the CDK program. [.cdk/bin/app.ts](.cdk/bin/app.ts) selects a mode,
  sets project/database names, and connects the components.
- A **stack** is a group of resources deployed together. Each lesson component
  has its own stack so you can inspect and deploy it separately.
- A **construct** is a reusable building block inside a stack. It may describe
  several resources, permissions and connections with one constructor call.

`aws-cdk-lib` supplies AWS building blocks such as networks and Lambda functions.
`dm-cdk-constructs` combines them into patterns used by our projects:

| Construct | What your project supplies | Example to read |
| --- | --- | --- |
| `RdsDatabase` | Network, database settings and admin secret | [.cdk/lib/database-stack.ts](.cdk/lib/database-stack.ts) |
| `RdsMigrator` | Database address, network, admin secret and built migration program | [.cdk/lib/migrations-stack.ts](.cdk/lib/migrations-stack.ts) |
| `RdsUserManager` | Database references, new login/secret and SQL grants | [.cdk/lib/users-stack.ts](.cdk/lib/users-stack.ts) |
| `ParamStoredVpc`, `ParamStoredSecGroup`, `ParamStoredSecret` | Names published by shared-infra to locate existing resources | [.cdk/lib/database-target.ts](.cdk/lib/database-target.ts) |

To use these in another project, create a CDK app as shown in lesson 1 and install
`dm-cdk-constructs` as an npm dependency in that app's package. This example pins
it to v0.1.23 in [.cdk/package.json](.cdk/package.json). Import the needed classes
with `import { RdsMigrator, RdsUserManager } from "dm-cdk-constructs"`, then create
them inside your stacks using the working examples above. Their arguments are
`scope` (parent), `id` (stable local name), and `props` (configuration).

Installing or importing the library does not deploy resources. **Your CDK app**
decides what to create, where to deploy, and which application code to package.
Pass a new instance's references to the managers, or import shared RDS references
and supply your own logical database and login names.

A different repository or CDK app does not need “trust between apps.” Access needs
AWS role permissions, network rules and SQL grants; importing a reference grants
none of these. Consumer stacks create the permissions and ingress rules when the
deployer's policies allow it.
Read [how another CloudFormation application gets access](docs/04-library-reference.md#how-another-cloudformation-application-gets-access)
before using shared mode; cross-account access is a separate setup.

## Find the rest of the code

After `app.ts` and the construct examples above, follow your chosen mode's files:

| Location | Purpose |
| --- | --- |
| [.cdk/lib/network-stack.ts](.cdk/lib/network-stack.ts) | Private network, subnets and routes for new databases |
| [.cdk/lib/auth-stack.ts](.cdk/lib/auth-stack.ts) | Browser sign-in through Cognito |
| [.cdk/lib/api-stack.ts](.cdk/lib/api-stack.ts) | `owned`/`shared`: API Gateway, Go Lambda and its access permissions |
| [.cdk/lib/aurora-stack.ts](.cdk/lib/aurora-stack.ts), [aurora-data-api.ts](.cdk/lib/aurora-data-api.ts) | `aurora`: cluster stack and local construct prototype |
| [.cdk/lib/data-access-stack.ts](.cdk/lib/data-access-stack.ts) | `aurora`: browser identity pool and AWS access permissions |
| [migrations/](migrations/), [queries/](queries/), [sqlc.yaml](sqlc.yaml) | Table definitions, API queries and Go generation configuration |
| [web/app.js](web/app.js) | Shared browser UI and sign-in; selects your API or the Data API client |
| [scripts/](scripts/), [certs/](certs/), [Makefile](Makefile) | Packaging, browser configuration, public database TLS certificates and lesson commands |
| [.cdk/test/synth.cjs](.cdk/test/synth.cjs), [cmd/api/main_test.go](cmd/api/main_test.go), [web/test-data-api.mjs](web/test-data-api.mjs) | Local infrastructure, API and Data API client checks; no live AWS deployment |

## Inspect, deploy and update one component at a time

Use the tools and AWS profile from lesson 1. The example pins `aws-cdk-lib` 2.206.0,
uses Go 1.27.3, and has Go models generated with sqlc 1.30.0. The private library
needs Git access to `arthrex/dm-cdk-constructs`; bundling its user manager needs Docker.

Run commands from this project's root. For the first `owned` component:

```sh
make install
make check
make list DATABASE_MODE=owned
make synth COMPONENT=network DATABASE_MODE=owned
make diff COMPONENT=network DATABASE_MODE=owned
make deploy COMPONENT=network DATABASE_MODE=owned
```

`check` builds and runs local checks. `list` shows stacks. `synth` generates the
CloudFormation template for inspection; `diff` compares proposed and deployed
resources; `deploy` applies changes to AWS and can create billable resources.
Follow your walkthrough's checkpoints between components:

| Mode | Lesson deployment order |
| --- | --- |
| `owned` | `network` → `database` → `migrations` → `users` → `auth` → `api` |
| `shared` | `migrations` → `users` → `auth` → `api` |
| `aurora` | `network` → `database` → `migrations` → `users` → `auth` → `data-access` |

The `auth` stack can be deployed independently; the table gives the teaching
sequence. The final `api` or `data-access` stack needs both `auth` and `users`.
The deploy command requires an explicit component and uses CDK's `--exclusively`
option, so earlier dependencies must already be deployed. Use lesson 5's commands
for Aurora, including its browser SDK build.

For later edits, repeat check, synth, diff and deploy for the affected component.
Deploy uploads the packaged code; saving a file does not sync it to AWS.
[Lesson 2](docs/02-deploy-step-by-step.md#change-code-and-synchronize-the-deployment)
covers updates and watch mode. Both deployment lessons include cleanup steps.

Switching modes does not convert a database or copy its data. This component
layout also does not migrate deployments from the older combined-stack example.
Keep names and construct IDs stable after deployment. Databases, SQL users and
secrets are deliberately retained on removal; follow the cleanup lesson to avoid
leaving resources and charges behind.
