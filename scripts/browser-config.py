#!/usr/bin/env python3
"""Write browser identifiers from deployment outputs (never secret values)."""
import argparse
import json
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--mode", choices=["owned", "shared", "aurora"], required=True)
args = parser.parse_args()
root = Path(__file__).resolve().parent.parent

def output(component, key):
    file = root / ".cdk" / f"outputs-{args.mode}-{component}.json"
    if not file.exists():
        raise SystemExit(f"Missing {file.name}; deploy the {component} stack first")
    stacks = json.loads(file.read_text())
    matches = [values[key] for values in stacks.values() if key in values]
    if len(matches) != 1:
        raise SystemExit(f"Expected exactly one {key} in {file.name}")
    return matches[0]

config = {
    "loginDomain": output("auth", "LoginDomain"),
    "clientId": output("auth", "ClientId"),
    "browserOrigin": output("auth", "BrowserOrigin"),
}
if args.mode == "aurora":
    config.update({
        "transport": "data-api",
        "identityPoolId": output("data-access", "IdentityPoolId"),
        "userPoolProvider": output("data-access", "UserPoolProvider"),
        "clusterArn": output("data-access", "ClusterArn"),
        "applicationSecretArn": output("data-access", "ApplicationSecretArn"),
        "databaseName": output("data-access", "DatabaseName"),
        "region": output("data-access", "Region"),
    })
else:
    config["apiUrl"] = output("api", "ApiUrl")
(root / "web/config.js").write_text("// Public deployment identifiers only.\nexport const config = " + json.dumps(config, indent=2) + ";\n")
print(f"Wrote web/config.js for {args.mode}; identifiers only, no secret values")
