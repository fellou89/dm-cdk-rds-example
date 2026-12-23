# Connect a browser application to your data

This guide covers the `owned` and `shared` modes with a Go API. For the alternative
that avoids writing an application API, see [Aurora with Data API](05-aurora-data-api.md).
That path creates a new Aurora cluster and uses a different browser identity and
SQL authorization model; it cannot enable HTTP on the existing standard RDS server.

Browser JavaScript talks to an authenticated HTTPS API. The API connects privately
to PostgreSQL. A browser cannot use the ordinary PostgreSQL TCP protocol directly,
and shipping database credentials or AWS access keys in a JavaScript bundle would
give every visitor those credentials.

This lesson supplies a small working example in [web/](../web/), backed by the
[API stack](../.cdk/lib/api-stack.ts) and [Go handler](../cmd/api/main.go). Deploy
the components in [lesson 2](02-deploy-step-by-step.md) first. The flow is identical
for owned and shared RDS; only the backend's database references change.

## Why a PostgreSQL driver cannot run in this page

JavaScript is the language; the runtime decides which networking APIs it can use.
Node.js provides [TCP sockets through `node:net`](https://nodejs.org/api/net.html).
A driver such as [node-postgres (`pg`)](https://node-postgres.com/features/connecting)
uses server-side networking to exchange PostgreSQL messages. `psql` is a separate
command-line client that also uses the PostgreSQL protocol, not a browser driver.

An ordinary web page has no general-purpose TCP socket API. Its
[`fetch()` API](https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API) sends
HTTP requests. Its [WebSocket API](https://developer.mozilla.org/en-US/docs/Web/API/WebSockets_API)
requires a server speaking the WebSocket protocol, including its handshake and
message framing. The RDS PostgreSQL endpoint speaks neither HTTP nor WebSocket.
Bundling a Node package into frontend JavaScript does not supply the missing
runtime capability or change the server's protocol.

A browser-compatible database client therefore needs a service that accepts a
browser protocol and talks to the database. Here, API Gateway and the Go Lambda
provide that service. In the [Aurora alternative](05-aurora-data-api.md), AWS Data
API provides it. Neither path opens a native PostgreSQL connection from the page.

Network reachability and authorization are separate requirements. Even a client
that can speak PostgreSQL needs a route to the private database, an allowed
security-group rule and a permitted SQL login. Putting a password in frontend
code exposes it to its users; CORS does not protect that password or authorize SQL.
The API path keeps the database login behind server-side code and exposes only
the operations that code implements.

## Which permission belongs where?

| Layer | Configuration in this example | What it allows |
| --- | --- | --- |
| Developer → AWS | Identity Center role and temporary CLI credentials | Deploy the infrastructure; unrelated to website sign-in |
| Person → application | Cognito user pool, invited user, public OAuth client | Sign in and obtain a short-lived access token |
| Browser → API | HTTPS, bearer access token, JWT authorizer and route scopes | GET requires `widgets/read`; POST requires `widgets/write` |
| Browser cross-origin rules | API Gateway CORS allows exactly `http://localhost:8080` | Browser may send the requested headers and read API responses |
| API Gateway → Lambda | CDK-generated Lambda resource permission | The gateway may invoke this function |
| Lambda → Secrets Manager | Lambda execution role gets `grantRead(applicationSecret)` | Read this application's SQL username/password |
| Lambda → RDS network | Lambda in the database VPC, ingress from its security group to the database group on port 5432 | Establish a private TCP connection |
| Lambda → PostgreSQL | Application SQL login with CONNECT, schema usage and table CRUD | Execute the queries allowed by the database grants |
| TLS | RDS public CA bundle and `sslmode=verify-full` | Encrypt the API's SQL connection and verify the server certificate/hostname |

CORS is a browser policy, not authentication. A command-line client can ignore
CORS. The JWT authorizer is still required. RDS has no “CORS setting,” and adding
your website domain to a database security group does not make browser SQL work.
The database remains private; do not add an internet-wide port-5432 rule.

There are three separate identities here: the developer's AWS identity, the
person's Cognito identity, and the backend's SQL login. A signed-in person does
not assume the Lambda role or receive the SQL password. No Cognito identity pool
or browser AWS SDK credentials are required for this API.

## 1. Understand the sign-in configuration

Read [auth-stack.ts](../.cdk/lib/auth-stack.ts). It creates:

1. A user pool with self-sign-up disabled. An administrator invites lab users.
2. A resource server defining the custom OAuth scopes `widgets/read` and
   `widgets/write`. This Cognito object names permissions; it is not an HTTP server.
3. A public app client: `generateSecret: false`. A client ID is a public identifier,
   not a password. Authorization code flow is enabled; implicit flow is not.
4. Exact callback and logout URLs, both `http://localhost:8080/` for this lab.
5. A Cognito login domain and 15-minute access tokens.

The browser generates a random **PKCE verifier**, sends its SHA-256 challenge with
the sign-in request, and exchanges the returned authorization code using that
verifier. It checks a random `state` value to match the response to the request.
The verifier/state survive the redirect briefly in session storage. Access tokens
stay in memory only; refreshing the page requires signing in again. This small
example does not implement refresh-token storage or silent token renewal.

Use the **access token** in `Authorization: Bearer …`. An ID token describes a
signed-in person and is not the API credential. API Gateway verifies issuer,
audience (or Cognito's `client_id` when there is no `aud`), signature, validity and
route scopes. The Lambda also requires the `token_use=access` claim.

See [Cognito code flow with PKCE](https://docs.aws.amazon.com/cognito/latest/developerguide/using-pkce-in-authorization-code.html)
and [API Gateway JWT authorizers](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-jwt-authorizer.html).

## 2. Configure and start the browser example

The deployment commands in lesson 2 save public stack outputs under `.cdk/`.
After deploying `auth` and `api`, run from the project root:

```sh
make browser-config DATABASE_MODE=owned
# For shared mode use DATABASE_MODE=shared instead.
make serve
```

Open **http://localhost:8080/** exactly. Do not substitute `127.0.0.1`, a different
port, or `file://`: those are different origins/redirects. The local server binds
only to your computer. Keep it running during sign-in.

The config generator reads `outputs-owned-auth.json` and `outputs-owned-api.json`
(or the shared equivalents) and creates ignored `web/config.js`. It contains only
the API URL, Cognito login domain, app client ID and browser origin. It contains no
secret ARN, password, admin credential, AWS key or bearer token.

If you deployed manually without output files, copy
[config.example.js](../web/config.example.js) to `web/config.js` and fill in those
four values from the `auth` and `api` stacks' CloudFormation Outputs tabs. Do not
use the user-pool issuer URL as `loginDomain`: the hosted login domain and token
issuer are different URLs.

In the Cognito console, create/invite a test user in the pool identified by the
`UserPoolId` output. Use an email address you control. Then:

1. Click **Sign in**. Complete Cognito's sign-in and temporary-password change.
2. After returning to the page, click **Load widgets**. Expect HTTP 200 and `[]`
   if the database is new.
3. Enter a name and click **Add widget**. Expect HTTP 201 with the created row.
4. Load again. The row is now in PostgreSQL. The list returns at most 100 rows.
5. Click **Sign out**. The page clears its in-memory token and ends the Cognito
   browser session. A previously issued bearer token may remain usable until it
   expires; this example does not implement immediate JWT revocation at the API.

## 3. Inspect the request path

In browser developer tools, open Network before adding a widget. You should see
the OAuth redirect/token exchange, an API `OPTIONS` preflight when needed, and
the authenticated API request. Do not paste live tokens into tickets or logs.

```text
Browser                       API Gateway              Go Lambda             RDS
  | OPTIONS /widgets ------------>|                        |                  |
  |<-- allowed origin/headers -----|                        |                  |
  | POST /widgets + access token ->|                        |                  |
  |                               | verify JWT and scope   |                  |
  |                               | invoke --------------->|                  |
  |                               |                        | read app secret  |
  |                               |                        | TLS + SQL ------>|
  |                               |                        |<-- inserted row --|
  |<----------------------- 201 JSON -----------------------|                  |
```

API Gateway handles CORS and preflight. There is no protected `$default` route
that would accidentally require a JWT for `OPTIONS`. The Lambda does not add its
own competing CORS headers. See [HTTP API CORS behavior](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-cors.html).

The Lambda uses its execution role to read Secrets Manager. The SDK obtains that
role's temporary credentials automatically; there is no key in an environment
variable. `DB_SECRET_ARN` identifies the application secret; it is not the secret
value. The function then authenticates to PostgreSQL with the SQL password stored
there. This example uses password-based SQL authentication, not RDS IAM database
authentication.

The API's packaged CA bundle comes from AWS's public trust store. Refresh it with
`make certificates`, rebuild and deploy `api` when AWS updates the applicable CAs.
See [RDS TLS and certificate bundles](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/UsingWithRDS.SSL.html).

## 4. Try the negative cases

| Test | Expected result / useful check |
| --- | --- |
| `curl -i API_URL/widgets` without a token | 401; Lambda should not be invoked |
| Expired token or token from another pool/client | Rejected by the JWT authorizer |
| Valid access token lacking the route's required scope | 403 |
| ID token used as API credential | Rejected because it lacks the required custom access scopes; Lambda also checks token type |
| POST empty name, unknown JSON fields or more than 100 bytes of name | 400 from the handler; no SQL write |
| Browser opened at another origin | Local demo stops with an origin message; API CORS also excludes that origin |

For a manual preflight check, substitute the actual API URL:

```sh
curl -i -X OPTIONS 'https://PASTE_API_ID.execute-api.us-east-1.amazonaws.com/widgets' \
  -H 'Origin: http://localhost:8080' \
  -H 'Access-Control-Request-Method: POST' \
  -H 'Access-Control-Request-Headers: authorization,content-type'
```

Look for the matching `access-control-allow-origin`, allowed methods and headers.
An OPTIONS success does not authorize a subsequent POST; that still needs a token.

## 5. Diagnose the layer that failed

| Symptom | Check first |
| --- | --- |
| Redirect mismatch | Exact client callback URL, scheme, port and trailing slash; regenerate browser config after auth changes |
| Login fails before returning | Invited user, password/invitation status, correct login domain and client |
| Token exchange fails | Code used only once, matching verifier/redirect URI, no stale session after changing configs |
| API 401/403 | Access token instead of ID token, expiry, issuer/client ID and custom scopes |
| Browser reports CORS | Actual Origin, preflight headers/method, API configuration; examine the underlying status too |
| API 500 with database connection failure in Lambda logs | Application secret populated, role permission, DNS/VPC routes, source-group ingress and RDS CA bundle |
| API 500 on query | Migration applied to this database; SQL grants/table names match; generated queries rebuilt |

Private Lambda subnets need a path to Secrets Manager (this owned VPC uses NAT).
The migration/user-manager functions also need their AWS services and the
CloudFormation response URL. “Private subnet” does not automatically provide
that connectivity. A company VPC may use service endpoints and other routing;
have its owner confirm the required paths.

## 6. Move beyond the localhost lesson

Set `browserOrigin` in [app.ts](../.cdk/bin/app.ts) to your frontend's exact HTTPS
origin, without a trailing slash. Deploy `auth` and `api`, regenerate browser
config, then publish the static frontend through your project's hosting process.
Callback/logout URLs include a trailing `/`; a CORS origin contains only scheme,
host and optional port. Localhost HTTP is for local development; use HTTPS for a
hosted frontend. Hosting/DNS/certificates for that frontend are outside this lab.

All invited users can request both scopes and share the same widgets dataset.
The demo proves authentication and backend SQL access; it does not implement
per-person ownership, tenant isolation, administrator-only writes, or object-level
authorization. Add those checks in your API and schema before using this pattern
for data that different users must not share. Do not trust a browser-supplied user
ID when the verified JWT already provides `sub`.

The Lambda opens one connection per invocation and reserves at most five
concurrent invocations. Production traffic needs a connection/concurrency plan,
timeouts, monitoring and suitable database capacity; consider pooling/RDS Proxy
where appropriate. The SQL grants also allow more operations than these two
routes expose, so narrow them for the actual service. Keep user-supplied values
parameterized as the sqlc queries do.
