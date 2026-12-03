# D2 owner-only APK pair — REVIEW, dormant signing

Parallel preparation only. No signing authorization, APK build, release, deploy, or main change. Use after D1 E0 actual acceptance and separate OWNER signing permission (§15.5/16.5/19–20). Preserve app IDs, APK29 certificate, non-debuggable release AOT, versionCode >29. The source pin must be the final compatible tested application commit, not automatically the present R1 report SHA.

The repository is PUBLIC (verified 03 Dec). Main is protected. Existing protected-main Task25 workflow is hard-coded to APK29/debug; it must not be dispatched for D2. Existing draft delivery helpers require a PRIVATE repository. Public GitHub Actions artifacts are not a private APK handoff. Do not copy the historical public quarantine approach or weaken its checks.

## Prepared executable helper
- validate: strict D1/owner approval record, source/version/release/generation, exact public Google ID, separate legacy GAS endpoint and fixed P22 host, explicit flags per edition; no implicit defaults or client admin flags. Approval fields are structural checks, not proof of actual authority.
- build: separate credential-free checkout of approved SHA and pinned Flutter 3.47.9; release builds via current unsigned Gradle config. No key, no debug fallback. Local private output with exact hash manifest.
- verify-unsigned: exact receipt hash plus independent CRC, package/version, minSdk24/target36, non-debuggable AOT, public config markers, alignment, unsigned markers and pair hash.
- sign: dormant until a separately reviewed workflow on protected main with exact owner manual confirmation and private handoff. Uses previous key, checks public cert before signing, uses APKs as data, checks both final signatures and removes temporary key. Never builds app source in signing stage. Outputs signed QUARANTINE, not deliverable/accepted. No network or publication code.

Commands for the approved future operator (not now):
    python3 owner_pair.py validate --approval approved.json
    python3 owner_pair.py build --approval approved.json --source /trusted/app --unsigned /private/d2-unsigned
    python3 owner_pair.py verify-unsigned --approval approved.json --unsigned /private/d2-unsigned --receipt-sha APPROVED_SHA256
    python3 owner_pair.py sign --approval approved.json --unsigned /private/d2-unsigned --signed /private/d2-signed --receipt-sha APPROVED_SHA256

The signing step copies the verified input to its own private temporary directory and rechecks its hash before signing. Non-signing subprocesses strip key-related environment variables. The signing guard expects protected main owner workflow .github/workflows/sulfi-d2-owner.yml; this workflow deliberately does not exist yet. Final trusted workflow must pin its helper hashes, not execute PR app/build scripts with secrets, and validate actual current D1, source CI and owner approval independently before any signing secret is made available. A string/boolean in a JSON or environment cannot establish authorization. Private transfer between jobs and owner-only delivery must be separately verified before activation; no public artifact containing either APK, no public Release, no new key, no permission change. Existing private delivery path may be reused only if actually private; otherwise stop with exact blocker. The build helper currently writes only local files.

Actual AOT marker check does not prove all compiled flags or actual P22 behavior; capture exact defines and verify effective runtime by physical QA. Approved CLIENT icon resource hash/visual comparison to original 3230.png, existing MASTER icon, current OAuth/feature flags, native upgrade gate and physical device checks still require final source/actual APK. No uninstall, no public beta before E1. Unit tests use fake APKs and mocked tools, not real Android signatures.

## Status
Source audit: f8951dd73c3ef14c1168812391aa5d51d5f1626e, PR93. Historical D_UNSIGNED_METADATA.json confirms unsigned release v30 on older pin, not current final build. APK29 historical actual cert from SIGNED_MANIFEST_CI_25.json. Separate D2 branch; no changes to server, lib, android, main, keys, or active Task27.
