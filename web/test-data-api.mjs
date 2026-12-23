// Exercise the browser bundle and SDK signing without making network requests.
// Every token, identity and credential below is a fabricated test fixture.
import assert from "node:assert/strict";

const queries = [];
const identityActions = [];
const idToken = "example-not-a-real-id-token";
const config = {
  region: "us-east-1", identityPoolId: "us-east-1:00000000-0000-0000-0000-000000000000",
  userPoolProvider: "cognito-idp.us-east-1.amazonaws.com/us-east-1_example",
  clusterArn: "arn:aws:rds:us-east-1:111111111111:cluster:example",
  applicationSecretArn: "arn:aws:secretsmanager:us-east-1:111111111111:secret:app-example",
  databaseName: "exampleprojectdev",
};
const row = { id: "00000000-0000-0000-0000-000000000001", name: "Example", created_at: "2026-01-01T00:00:00Z" };
globalThis.fetch = async input => {
  const request = input instanceof Request ? input : new Request(input);
  const url = new URL(request.url);
  const body = JSON.parse(await request.text());
  let result;
  if (url.hostname === "cognito-identity.us-east-1.amazonaws.com") {
    const action = request.headers.get("x-amz-target").split(".").at(-1);
    identityActions.push(action);
    assert.equal(body.Logins[config.userPoolProvider], idToken);
    if (action === "GetId") {
      assert.equal(body.IdentityPoolId, config.identityPoolId);
      result = { IdentityId: config.identityPoolId };
    } else {
      assert.equal(action, "GetCredentialsForIdentity");
      result = { IdentityId: config.identityPoolId, Credentials: {
        AccessKeyId: "EXAMPLEACCESSKEY00000", SecretKey: "example-not-a-real-secret",
        SessionToken: "example-not-a-real-session", Expiration: Date.now() / 1000 + 3600,
      } };
    }
  } else {
    assert.equal(url.hostname, "rds-data.us-east-1.amazonaws.com");
    assert.equal(url.pathname, "/Execute");
    assert.equal(request.method, "POST");
    assert.match(request.headers.get("authorization"), /^AWS4-HMAC-SHA256 /);
    assert.equal(request.headers.get("x-amz-security-token"), "example-not-a-real-session");
    assert.equal(body.resourceArn, config.clusterArn);
    assert.equal(body.secretArn, config.applicationSecretArn);
    assert.equal(body.database, config.databaseName);
    queries.push(body);
    result = { formattedRecords: JSON.stringify([row]) };
  }
  return new Response(JSON.stringify(result), { headers: { "content-type": "application/json" } });
};

const { createDataApiSession } = await import("./data-api.bundle.js");
assert.throws(() => createDataApiSession(config, ""), /ID token/);
const session = createDataApiSession(config, idToken);
assert.deepEqual(await session.request("GET"), [row]);
const name = "O'Reilly'); DROP TABLE widgets; --";
assert.deepEqual(await session.request("POST", { name }), row);
assert.deepEqual(identityActions, ["GetId", "GetCredentialsForIdentity"]);
assert.equal(queries.length, 2);
assert.match(queries[0].sql, /LIMIT 100$/);
assert.ok(!queries[1].sql.includes(name), "User text must remain a parameter");
assert.deepEqual(queries[1].parameters, [{ name: "name", value: { stringValue: name } }]);
await assert.rejects(session.request("POST", { name: " " }), /Name must/);
await assert.rejects(session.request("DELETE"), /Unsupported/);
assert.equal(queries.length, 2, "Invalid inputs must not make another SQL request");
session.close();
console.log("Browser bundle: ID-token federation, signed HTTPS requests, application secret selection, parameterization and result handling passed");
