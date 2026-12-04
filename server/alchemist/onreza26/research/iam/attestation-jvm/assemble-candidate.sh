#!/usr/bin/env bash
# ISOLATED CI ONLY: assemble a candidate without enabling IAM or deploying.
# Input: an existing curated build output from build.mjs, an independently
# built/tested verifier bundle, a new destination outside the source tree.
set -euo pipefail
base=$(realpath "$1")
bundle=$(realpath "$2")
out="$3"
src=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
test -d "$base/onreza26"
test -f "$base/.onreza/manifest.json"
test -f "$bundle/SHA256SUMS"
test ! -e "$out"
test -z "$(find "$bundle" -type l -print -quit)"
(cd "$bundle" && sha256sum -c SHA256SUMS --quiet)
mkdir -p "$out"
cp -a "$base/." "$out/"
out=$(realpath "$out")
dest="$out/onreza26/research/iam"
test ! -e "$dest"
mkdir -p "$dest" "$out/onreza26/vendor"
# Explicit shipping allowlist; no test harness, historical clock, fixtures,
# documentation or unapproved schema migrations in the candidate.
for f in android_attestation android_build_policy auth_rate_gate bound_session durable_download enrollment_crypto enrollment_google enrollment_repository issue_access renewable_admin renewable_gateway renewable_http renewable_token restore_quarantine resume_crypto resume_repository security_revision stepup_repository strict_runtime trust_control; do
 cp "$src/$f.mjs" "$dest/"
done
cp -a "$bundle" "$out/onreza26/vendor/iam-attestation"
test -x "$out/onreza26/vendor/iam-attestation/jre/bin/java"
(cd "$out/onreza26/vendor/iam-attestation" && sha256sum -c SHA256SUMS --quiet)
# Existing deployment manifest/entry point remain byte-identical.
cmp "$base/.onreza/manifest.json" "$out/.onreza/manifest.json"
cmp "$base/onreza26/compute.mjs" "$out/onreza26/compute.mjs"
cmp "$base/onreza26/core/schema_manifest.json" "$out/onreza26/core/schema_manifest.json"
test -z "$(find "$dest" -name '*.test.mjs' -o -name '*.sql' -o -name '*Fixture*')"
# Use the actual curated module layout and existing lockfile.
(cd "$out/onreza26" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund)
# Test import and native process in the assembled package, not the source tree.
(cd "$out/onreza26" && node --input-type=module -e '
import assert from "node:assert/strict";
import {resolve} from "node:path";
import {createStrictIamHandler} from "./research/iam/strict_runtime.mjs";
import {createLocalAttestationRunner} from "./research/iam/android_attestation.mjs";
assert.equal(typeof createStrictIamHandler,"function");
const root=resolve("vendor/iam-attestation");
const run=createLocalAttestationRunner({javaPath:root+"/jre/bin/java",classpath:root+"/lib/*"});
assert.deepEqual(await run({}),{status:"DENIED"});
console.log("IAM_ASSEMBLED_SMOKE=PASS");
')
echo "IAM_ASSEMBLED_BYTES=$(du -sb "$out" | cut -f1)"
echo "IAM_ASSEMBLED_FILES=$(find "$out" -type f | wc -l)"
echo "IAM_ASSEMBLED_BASE_BYTES=$(du -sb "$base" | cut -f1)"
# Conservative lab budget based on the documented historical Hobby 250 MB
# deployment cap. The actual current account limit remains a provider gate.
size=$(du -sb "$out" | cut -f1)
files=$(find "$out" -type f | wc -l)
test "$size" -le 250000000
test "$files" -le 20000
echo IAM_ASSEMBLED_LAB_BUDGET=PASS
