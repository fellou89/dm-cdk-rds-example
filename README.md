# Learn CDK with a PostgreSQL application

Build this example one component at a time: a network, an RDS instance, migrations,
a database user, browser sign-in, and an HTTPS API. Each component is a separate
CloudFormation stack so you can inspect and deploy it independently.

If you want browser SQL access without writing an application API backend, follow
the optional [Aurora Data API lesson](docs/05-aurora-data-api.md). It provisions a
new Aurora PostgreSQL cluster and uses AWS's HTTPS SQL interface. It also includes
a local draft construct the learner could contribute to `dm-cdk-constructs`.

Start with [AWS access and CDK from scratch](docs/01-aws-and-cdk.md), then follow
[the deployment walkthrough](docs/02-deploy-step-by-step.md). Both assume you are
new to CDK. The TypeScript files have teaching comments beside the constructs.

| Guide | What you will learn |
| --- | --- |
| [1. AWS access and CDK](docs/01-aws-and-cdk.md) | Account, IAM role, SSO profile, a new CDK app, bootstrapping and CDK vocabulary |
| [2. Deploy component by component](docs/02-deploy-step-by-step.md) | What each stack creates, how to inspect it, deployment order, updates and cleanup |
| [3. Browser access](docs/03-browser-access.md) | Sign-in, access tokens, CORS, API Gateway, Lambda permissions and private SQL access |
| [4. Construct library reference](docs/04-library-reference.md) | Exact shared-infra imports, library behavior, SQL grants and cross-account distinctions |
| [5. Aurora Data API alternative](docs/05-aurora-data-api.md) | New Aurora cluster, direct browser AWS requests, driver compatibility and a proposed library contribution |

```mermaid
flowchart LR
    Browser[Browser JavaScript] -->|sign in with PKCE| Cognito[Cognito]
    Browser -->|HTTPS and access token| Gateway[API Gateway JWT authorizer]
    Gateway --> Lambda[API Lambda in private subnets]
    Lambda -->|read application credential| Secret[Secrets Manager]
    Lambda -->|TLS on port 5432| RDS[Private RDS PostgreSQL]
    Migrator[Migration Lambda] --> RDS
    UserManager[User manager Lambda] --> RDS
```

In the `owned`/`shared` paths shown above, the browser calls the API; it receives
no database password or AWS access keys. The `aurora` path uses temporary AWS
credentials and grants application-secret read access; its authorization tradeoff
is explained in lesson 5.
The lab's invited users share one widgets dataset. See the browser guide before
adapting it to per-user or per-tenant data.

## Project layout

```text
.cdk/
  bin/app.ts                  # Instantiates stacks and declares dependencies
  lib/network-stack.ts        # 1. VPC, subnets, routes and NAT
  lib/database-stack.ts       # 2. RdsDatabase, admin secret and security group
  lib/migrations-stack.ts     # 3. RdsMigrator invokes the Go migration program
  lib/users-stack.ts          # 4. RdsUserManager creates the application login
  lib/auth-stack.ts           # 5. Cognito public client and OAuth scopes
  lib/api-stack.ts            # 6. JWT-protected HTTP API and private Lambda
  lib/aurora-data-api.ts      # Optional LOCAL prototype for a library contribution
  lib/aurora-stack.ts         # Alternative 2. New Aurora cluster with Data API
  lib/data-access-stack.ts    # Alternative 6. Browser identity pool and IAM grants
  lib/database-target.ts      # Imports existing shared-infra references
  test/synth.cjs              # Offline checks for all three deployment modes
migrations/                   # SQL source: the authoring location
cmd/migrator/                 # Go CloudFormation custom-resource handler
cmd/api/                      # Go HTTP API handler
queries/                      # SQL queries for sqlc
internal/db/                  # Generated models and query methods
web/                          # Small browser app using code + PKCE
  data-api-client.js          # Optional Aurora HTTP client, bundled with npm
certs/                        # Public RDS CAs used by the API's TLS connection
scripts/                      # Lambda packaging and browser config generation
sqlc.yaml                     # migrations + queries -> generated Go code
Makefile                      # Commands used in the lessons
```

`make build` produces `build/migrator/bootstrap` with a copy of **root**
`migrations/`, plus `build/api/bootstrap` and its public CA bundle.
`RdsMigrator.path` points to `build/migrator`: it needs an executable Lambda asset,
not only SQL files. Always edit the root migrations; build output is disposable.

## Deployment modes

| Mode | Stack order | Where the database lives |
| --- | --- | --- |
| `owned` | `network` → `database` → `migrations` → `users` → `auth` → `api` | New private RDS instance in a new VPC |
| `shared` | `migrations` → `users` → `auth` → `api` | Existing shared-infra instance, same account and primary region |
| `aurora` | `network` → `database` → `migrations` → `users` → `auth` → `data-access` | New Aurora PostgreSQL cluster; browser uses Data API |

The `auth` stack is independent of the database; the order above is the lesson
sequence. Both `api` and the alternative `data-access` depend on `auth` and `users`.
Aurora mode is a new deployment; it does not reuse or convert the shared instance.

After configuring AWS access, the first lesson's commands are:

```sh
make install
make check
make list DATABASE_MODE=owned
make synth COMPONENT=network DATABASE_MODE=owned
make diff COMPONENT=network DATABASE_MODE=owned
make deploy COMPONENT=network DATABASE_MODE=owned
```

Continue with the walkthrough before deploying the remaining components. The
deploy target requires an explicit component and uses `--exclusively` to avoid
deploying dependencies on your behalf. AWS must already contain the earlier steps.

The example pins `dm-cdk-constructs` v0.1.23 and `aws-cdk-lib` 2.206.0. It uses
Go 1.27.3, and generated models were produced with sqlc v1.30.0. Private Git access
to `arthrex/dm-cdk-constructs` and Docker are required to install/bundle the library.

The previous revision used one combined database stack. This teaching layout uses
new component stacks; it is not an automatic migration of an existing deployment.
Changing `owned` to `shared` also does not copy data.
