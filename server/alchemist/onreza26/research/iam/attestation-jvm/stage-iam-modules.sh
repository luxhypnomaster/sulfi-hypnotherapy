#!/usr/bin/env bash
# Build-only explicit source closure; no schema activation or secrets.
set -euo pipefail
src=$(cd "$(dirname "$0")/.." && pwd)
dest="$1"
mkdir -p "$dest"
test -z "$(find "$dest" -mindepth 1 -print -quit)"
for f in android_attestation android_build_policy auth_rate_gate bound_session durable_download enrollment_crypto enrollment_google enrollment_repository issue_access renewable_admin renewable_gateway renewable_http renewable_token restore_quarantine resume_crypto resume_repository security_revision stepup_repository strict_runtime trust_control special_role_docs special_role_docs_transport special_role_register special_role_sql special_role_publication p22_iam_candidate p22_application p22_r1_operations; do
 cp "$src/$f.mjs" "$dest/"
done
cp "$src/SCHEMA_CONTRACT.json" "$dest/"
test -z "$(find "$dest" -name '*.test.mjs' -o -name '*.sql' -o -name '*Fixture*')"
