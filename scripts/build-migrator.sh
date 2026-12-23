#!/usr/bin/env bash
set -euo pipefail

project_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$project_root"
mkdir -p build
staging_dir="$(mktemp -d "$project_root/build/migrator.XXXXXX")"
trap 'rm -rf -- "$staging_dir"' EXIT

CGO_ENABLED=0 GOOS=linux GOARCH=amd64 \
  go build -tags lambda.norpc -o "$staging_dir/bootstrap" ./cmd/migrator
cp -R migrations "$staging_dir/migrations"

# Replace only generated output so deleted migrations cannot linger in an asset.
rm -rf -- "$project_root/build/migrator"
mv -- "$staging_dir" "$project_root/build/migrator"
