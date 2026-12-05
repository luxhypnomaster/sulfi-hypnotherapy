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
# Bind archive capture to exact source migration bytes without shipping SQL.
node --input-type=module - "$src" "$dest" <<'NODE'
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
const [src,dest]=process.argv.slice(2);
const contract=JSON.parse(readFileSync(join(src,'SCHEMA_CONTRACT.json'),'utf8'));
const hashes=Object.fromEntries(contract.migrations.map(({id,file})=>[
 id,createHash('sha256').update(readFileSync(join(src,file),'utf8')).digest('hex')
]));
writeFileSync(join(dest,'R1_ARCHIVE_MIGRATION_HASHES.json'),JSON.stringify(hashes)+'\n',{flag:'wx'});
NODE
test -z "$(find "$dest" -name '*.test.mjs' -o -name '*.sql' -o -name '*Fixture*')"
