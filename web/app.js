// API modes use an access token. Aurora mode federates an ID token for temporary
// AWS credentials; those permit SQL and application-secret reads. See lesson 5.
const status = document.querySelector("#status");
const result = document.querySelector("#result");
let config;
let accessToken = ""; // Kept only in memory; refresh the page => sign in again.
let expiresAt = 0;
let dataApiSession;
const callbackUrl = () => `${config.browserOrigin}/`;
const base64url = bytes => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
const randomValue = () => base64url(crypto.getRandomValues(new Uint8Array(32)));
const report = error => { status.textContent = error.message; };

async function signIn() {
  const verifier = randomValue();
  const state = randomValue();
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  // Only a short-lived PKCE verifier/state survive the redirect. No tokens here.
  sessionStorage.setItem("rds-lab-oauth", JSON.stringify({ verifier, state, createdAt: Date.now() }));
  const authorize = new URL(`${config.loginDomain}/oauth2/authorize`);
  authorize.search = new URLSearchParams({
    response_type: "code", client_id: config.clientId, redirect_uri: callbackUrl(),
    scope: config.transport === "data-api" ? "openid" : "openid widgets/read widgets/write", state,
    code_challenge_method: "S256", code_challenge: challenge,
  });
  location.assign(authorize);
}

async function finishSignIn() {
  const params = new URLSearchParams(location.search);
  if (!params.has("code") && !params.has("error")) return;
  // Remove the authorization code from the address bar and browser history.
  history.replaceState({}, "", location.pathname);
  const pending = JSON.parse(sessionStorage.getItem("rds-lab-oauth") || "null");
  sessionStorage.removeItem("rds-lab-oauth");
  if (!pending || params.get("state") !== pending.state || Date.now() - pending.createdAt > 600000) {
    throw new Error("Sign-in state expired or did not match. Start sign-in again.");
  }
  if (params.has("error")) throw new Error(`Sign-in failed: ${params.get("error")}`);
  const tokenResponse = await fetch(`${config.loginDomain}/oauth2/token`, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", client_id: config.clientId,
      code: params.get("code"), redirect_uri: callbackUrl(), code_verifier: pending.verifier }),
  });
  if (!tokenResponse.ok) throw new Error(`Token exchange failed (${tokenResponse.status}). Sign in again.`);
  const tokens = await tokenResponse.json();
  if (!tokens.access_token || !Number.isFinite(tokens.expires_in)) throw new Error("Missing access token or expiry");
  // The API needs the ACCESS token with widgets scopes, not the OIDC ID token.
  accessToken = tokens.access_token;
  expiresAt = Date.now() + tokens.expires_in * 1000;
  if (config.transport === "data-api") {
    // Bundle the SDK locally with `make browser-build` before this lesson.
    const { createDataApiSession } = await import("./data-api.bundle.js");
    dataApiSession = createDataApiSession(config, tokens.id_token);
  }
  document.querySelector("#load").disabled = false;
  document.querySelector("#save").disabled = false;
  status.textContent = dataApiSession
    ? "Signed in. SQL requests use temporary AWS credentials through Data API."
    : "Signed in. Requests use the access token in the Authorization header.";
}

async function callApi(method, body) {
  if (!accessToken || Date.now() >= expiresAt) throw new Error("Sign in to obtain a fresh access token.");
  if (dataApiSession) {
    const data = await dataApiSession.request(method, body);
    result.textContent = JSON.stringify(data, null, 2);
    status.textContent = "Data API ExecuteStatement completed over HTTPS.";
    return;
  }
  const reply = await fetch(`${config.apiUrl}/widgets`, {
    method, headers: { Authorization: `Bearer ${accessToken}`, ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await reply.json();
  // textContent avoids interpreting widget names as HTML.
  result.textContent = JSON.stringify(data, null, 2);
  if (!reply.ok) throw new Error(`API returned ${reply.status}. See the browser-access troubleshooting guide.`);
  status.textContent = `${method} /widgets returned ${reply.status}`;
}

async function start() {
  try { ({ config } = await import("./config.js")); }
  catch { throw new Error("Run make browser-config for your deployment mode, then reload."); }
  if (location.origin !== config.browserOrigin) throw new Error(`Open ${config.browserOrigin}/ exactly.`);
  document.querySelector("#connection").textContent = config.transport === "data-api"
    ? "Aurora lab: invited users can run SQL with a shared application login through AWS Data API."
    : "Sign in, then create and read widgets through the HTTPS API.";
  document.querySelector("#login").onclick = () => signIn().catch(report);
  document.querySelector("#load").onclick = () => callApi("GET").catch(report);
  document.querySelector("#create").onsubmit = event => {
    event.preventDefault();
    callApi("POST", { name: document.querySelector("#name").value }).catch(report);
  };
  document.querySelector("#logout").onclick = () => {
    accessToken = ""; expiresAt = 0;
    dataApiSession?.close(); dataApiSession = undefined;
    sessionStorage.removeItem("rds-lab-oauth");
    const logout = new URL(`${config.loginDomain}/logout`);
    logout.search = new URLSearchParams({ client_id: config.clientId, logout_uri: callbackUrl() });
    location.assign(logout);
  };
  status.textContent = "Ready. Sign in with the lab user your administrator invited.";
  await finishSignIn();
}
start().catch(report);
