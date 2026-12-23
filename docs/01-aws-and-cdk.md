# AWS access and CDK from scratch

By the end of this lesson you will have temporary AWS credentials, know which
account and region they target, understand what CDK generates, and have the
deployment infrastructure called `CDKToolkit` in your sandbox account.

## 1. Obtain a sandbox account

For an Arthrex project, ask the platform administrator for the sandbox account ID,
allowed region, IAM Identity Center start URL, SSO region, and assigned deployment
permission set. Use the company account setup rather than creating a personal AWS
account for company data. Shared mode must target the account and primary region
that own `shared-databases`; another account is a different integration exercise.

If starting an independent lab with no AWS organization:

1. Create an AWS account through [AWS account signup](https://signin.aws.amazon.com/signup).
   Complete email, contact, billing and identity verification. This creates the
   initial root identity and a 12-digit account ID.
2. Set up MFA for the root identity. Use it for the initial account setup and
   account-only tasks; use the temporary role described below for development.
3. From the initial account, create an organization in AWS Organizations and add a
   separate account named `cdk-lab` for the resources in this tutorial.
4. In the organization management account, enable an **organization instance** of
   IAM Identity Center in your chosen home region, with AWS account access enabled.
   An account instance alone does not provide permission-set access to AWS accounts.
5. In the sandbox billing console, create an AWS Budget with an email alert at an
   amount you choose. RDS, NAT, storage and retained resources can continue charging
   when nobody is using the app. Budget alerts notify you; they are not a spending cap.

Identity Center's home region and the deployment region can differ. Keep both in
your notes. See [organization instances](https://docs.aws.amazon.com/singlesignon/latest/userguide/organization-instances-identity-center.html)
and [AWS account access](https://docs.aws.amazon.com/singlesignon/latest/userguide/manage-your-accounts.html).

## 2. Give the developer an AWS role

An administrator performs these steps. In a company account, use the existing
permission set/platform policy instead of replacing it with the lab policy.

1. In IAM Identity Center, create a user and a group named `CDKLabDevelopers`; add
   the user to the group. Complete the user's invitation and MFA setup.
2. Create a permission set named `CDKLabAdministrator`. For an isolated training
   sandbox, attach AWS's `AdministratorAccess` managed policy and choose a short
   session duration. This is intentionally broad for learning bootstrap and IAM
   resource creation; it is not a production least-privilege policy.
3. Under AWS accounts, select **only the sandbox account**, assign the group and
   that permission set, and wait for provisioning to finish.
4. Copy the AWS access portal URL. The developer signs in there and sees the
   sandbox account and role. Identity Center creates the account's IAM role and
   maintains its federation trust; you do not manually create an IAM user's keys.

A permission policy states what the role may do. A trust policy states who may
assume it. An SSO session gives the CLI temporary credentials for the assigned
role. Neither that role nor its credentials belongs in browser JavaScript.

For production, the platform team should scope the CloudFormation execution
policy and any permissions boundary as well as developer access. Merely narrowing
the developer's direct permissions does not remove the powers of an assumable
bootstrap deployment role. [CDK security guidance](https://docs.aws.amazon.com/cdk/v2/guide/best-practices-security.html).

## 3. Install tools and configure the CLI

Install AWS CLI v2, a supported Node.js LTS version (22.x or later)/npm, Go 1.27.3,
Git, Make, Python 3 and Docker. sqlc v1.30.0 is needed to regenerate Go models.
Start Docker before bundling the user-manager Lambda.
Use the [CDK prerequisites](https://docs.aws.amazon.com/cdk/v2/guide/prerequisites.html)
and [supported Node versions](https://docs.aws.amazon.com/cdk/v2/guide/node-versions.html)
when choosing a Node release. Commands in this tutorial assume a Bash/Zsh terminal.

```sh
aws --version
node --version
npm --version
go version
docker info
sqlc version

aws configure sso --profile cdk-lab
```

When prompted, supply the SSO session name (`cdk-lab`), your portal start URL,
SSO home region, the usual `sso:account:access` registration scope, sandbox account,
and assigned role. Set the CLI default region to the deployment region, for example
`us-east-1`, and output format to `json`.

```sh
aws sso login --profile cdk-lab
export AWS_PROFILE=cdk-lab
export AWS_REGION=us-east-1
export AWS_DEFAULT_REGION="$AWS_REGION"
aws sts get-caller-identity
```

Check that `Account` is the sandbox account and `Arn` names the intended assumed
role. Repeat login when the session expires. If exported `AWS_ACCESS_KEY_ID`,
`AWS_SECRET_ACCESS_KEY`, or `AWS_SESSION_TOKEN` from another session are present,
clear those stale values before relying on the profile. [CLI SSO instructions](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sso.html).

## 4. Understand the CDK vocabulary

| Term | Meaning in this project |
| --- | --- |
| App | The TypeScript program in `.cdk/bin/app.ts` that declares stacks |
| Stack | One independently deployable CloudFormation template, such as `network` |
| Construct | A reusable piece of infrastructure code inside an app/stack |
| L1 construct | Direct CloudFormation resource, such as `CfnSecurityGroupIngress` |
| L2 construct | AWS abstraction with defaults/helpers, such as `ec2.Vpc` |
| Library construct | Our composition of resources, such as `RdsMigrator` plus its Lambda/permissions/trigger |
| Props | The constructor's configuration object: VPC, names, engine and so on |
| Token | A value resolved later, such as the hostname of an instance not created yet |
| Asset | Packaged local files uploaded for deployment, such as a Lambda executable |
| Context | Input to synthesis, such as `-c databaseMode=shared` |

Read `new ec2.Vpc(this, "Vpc", {...})` as: create a VPC construct in **this stack**,
give it the stable construct ID **Vpc**, and configure it with **props**. CDK derives
CloudFormation logical IDs from construct paths. Moving/renaming constructs after
deployment can cause resource replacement.

## 5. Create a CDK app from scratch

This is a separate scratch exercise. Do not run `cdk init` over the example's
existing `.cdk` directory. The starter already includes these files.

```sh
mkdir cdk-scratch
cd cdk-scratch
npx --yes aws-cdk@2.1023.0 init app --language typescript --generate-only
npm install
npx cdk synth
```

`--generate-only` creates files without initializing a nested Git repository or
installing automatically. Look at `bin/`, `lib/`, `cdk.json`, `package.json`, and
`tsconfig.json`. The `app` entry in `cdk.json` tells the CLI how to run TypeScript.
`synth` produces a CloudFormation template under `cdk.out`; it does not deploy it.
[CDK init reference](https://docs.aws.amazon.com/cdk/v2/guide/ref-cli-cmd-init.html).

For an embedded CDK directory in your own application, initialize in an empty
temporary named directory and copy the generated files into `.cdk/`. Run CDK
commands from `.cdk` or through `npm --prefix .cdk`. Pin `aws-cdk-lib` to `2.206.0`
and install `dm-cdk-constructs` from tag `v0.1.23`, as in this example's package.json;
the library has an exact CDK peer dependency. The CDK **CLI** version has a separate
version sequence from `aws-cdk-lib`.

For that new project's `.cdk` directory, the explicit dependency commands are:

```sh
npm --prefix .cdk install --save-exact aws-cdk-lib@2.206.0 \
  'dm-cdk-constructs@git+https://github.com/arthrex/dm-cdk-constructs.git#v0.1.23'
npm --prefix .cdk install --save-dev --save-exact aws-cdk@2.1023.0
```

Your Git identity must have access to the private Arthrex repository. Keep the
resulting lockfile; colleagues use `npm ci` to install the same dependency tree.
These commands are unnecessary in this ready-made example: `make install` uses
its existing package.json and lockfile.

Return to this example's project root:

```sh
make install
make build
make list DATABASE_MODE=owned
```

`make build` packages both functions. The full app is evaluated even when selecting
one stack, so its asset directories must exist. Nothing in these commands deploys
RDS. Library bundling can use Docker/npm; synthesis may also perform AWS context
lookups for values such as availability zones.

## 6. Bootstrap the sandbox account and region

Bootstrapping creates the assets bucket, ECR repository, deployment/publishing/
lookup roles and CloudFormation execution role used by CDK. It does **not** create
the application's database. It is normally done once per account/region and
updated when required. [Bootstrap overview](https://docs.aws.amazon.com/cdk/v2/guide/bootstrapping.html).

From the example root, with your sandbox profile selected:

```sh
AWS_ACCOUNT_ID="$(aws sts get-caller-identity --query Account --output text)"
npm --prefix .cdk run cdk -- bootstrap "aws://$AWS_ACCOUNT_ID/$AWS_REGION"

aws cloudformation describe-stacks --stack-name CDKToolkit \
  --query 'Stacks[0].StackStatus' --output text
aws ssm get-parameter --name /cdk-bootstrap/hnb659fds/version \
  --query Parameter.Value --output text
```

The explicit environment lets bootstrap run without synthesizing the application.
Expect `CREATE_COMPLETE` or `UPDATE_COMPLETE` and a bootstrap version number. A
company environment may already have a customized bootstrap stack; check with its
owner instead of overwriting it. [Bootstrap instructions](https://docs.aws.amazon.com/cdk/v2/guide/bootstrapping-env.html).

There are two important identities during a deployment:

1. The CLI uses your SSO session to assume bootstrap roles that publish assets and
   request a stack deployment.
2. CloudFormation assumes its execution role to create/update resources. Each
   Lambda then runs under a separate runtime role generated by your app.

The default bootstrap execution policy is `AdministratorAccess`. In the lab this
matches the sandbox setup. A platform owner can provide managed-policy ARNs with
`--cloudformation-execution-policies` and enforce a boundary. Do not add `--trust`
merely because another CDK repository uses the same-account RDS; that option is
for trusted **AWS accounts** deploying across accounts. [Customize bootstrap](https://docs.aws.amazon.com/cdk/v2/guide/bootstrapping-customizing.html).

Continue with [deploying the components](02-deploy-step-by-step.md).
