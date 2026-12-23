#!/usr/bin/env bash
set -euo pipefail
project_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$project_root"
test -s certs/rds-ca-bundle.pem || { echo 'Missing certs/rds-ca-bundle.pem; run make certificates' >&2; exit 1; }
mkdir -p build
staging_dir="$(mktemp -d "$project_root/build/api.XXXXXX")"
trap 'rm -rf -- "$staging_dir"' EXIT
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -tags lambda.norpc -o "$staging_dir/bootstrap" ./cmd/api
cp certs/rds-ca-bundle.pem "$staging_dir/rds-ca-bundle.pem"
rm -rf -- "$project_root/build/api"
mv -- "$staging_dir" "$project_root/build/api"
