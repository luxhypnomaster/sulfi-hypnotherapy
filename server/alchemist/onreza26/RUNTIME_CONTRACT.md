# Protocol22 Compute runtime contract — source-qualified candidate

## Verified baseline and exact CLI mechanism

The accepted historical P22 source and curated Git package both declared npm engines.node = ">=24.19.0 <25"; the lockfile agreed. onreza.toml selected runtime = "node" without a Node version. Git deployment succeeded with this valid npm range. The actual serving Node patch and effective provider version selector have not been independently recorded here.

The R4 GitHub Actions sql-http job 144381241337 (run 47142424777) logged setup-node 24.19.0, Node v24.19.0, npm 11.17.0. Five existing P22 workflows used this pin; Codex tested with Node 24.22.3/npm 11.19.1. Both are within the same supported range. Legacy GAS tooling uses Node 22 in separate workflows and is outside this contract.

The protected dry preflight reported APPLICATION_RUNTIME_INVALID (invalid admitted Node version syntax). Official nrz v0.55.0 source:
- https://github.com/ONREZA/nrz-cli/blob/v0.55.0/src/deploy/application_runtime.rs#L16-L24 : node_build_target parses RuntimeProfile and accepts only Node(major), mapping to node-<major>. The exact quoted error is returned for other inputs.
- https://github.com/ONREZA/nrz-cli/blob/v0.55.0/crates/nrz-contract/src/runtime_profile.rs : FromStr accepts canonical NODE_<major> for a selected Node major, not bare numeric, semver range, node-<major> or v<major.minor.patch>. NODE alone represents NodeAny and fails node_build_target. node-24 is a separate build-target representation.
- https://github.com/ONREZA/nrz-cli/blob/v0.55.0/src/config/mod.rs : ProjectBuildSettings.node_version (JSON nodeVersion) is copied into effective configuration. The non-platform validation path can begin with effective.node_version and normalizes to NODE_<major> if an actual executable version is measured.

This establishes the failing parser/representation, not the actual malformed value in the last execution. Read only the effective version field and the exact prior CLI arguments/path; do not dump configuration or invent a value. The provider UI selects Node 24; internal admitted profile NODE_24, build target node-24. Do not assume the provider update command accepts the internal spelling without checking that command contract. The signed Functions runtime check is separate from the Compute Node version.

## Standard, candidate implementation not approved for live execution

Node 24 LTS; minimum stable 24.19.0, major change forbidden until separately qualified. Preserve original npm range >=24.19.0 <25 in both package and lock. CI/Codex reproducibility pin 24.22.3 via .node-version; five P22 CI workflows now share this file and guard before npm ci. An updated pin requires matching policy, pin and test evidence. Provider major 24, internal profile NODE_24, build target node-24. Provider may qualify different minor/patch versions within a major; record actual serving patch, enforce minimum and rerun affected tests on drift. Do not copy npm range or precise runner patch into provider profile. No change to serving runtime or historical immutable package.

Commands from server/alchemist/onreza26:
- node runtime-check.mjs --runner (exact test runner pin)
- node runtime-check.mjs (compatible build runtime and static contract)
- node --test test/runtime_contract.test.mjs (isolated policy and actual source/runtime checks)
- node runtime-check.mjs --provider NODE_24 24.22.3 (example ONLY; supply independently observed admitted profile/version, no invented values)
- node build.mjs (guard before output, receipt records actual build Node)

Provider-mode checks local consistency, not attestation of input or actual provider admission. Missing/unknown readback is BLOCKED. Exact provider effective nodeVersion and serving version still OPEN; official preflight required. Existing PROBE-02 approval is for the original verified package only; preserve it unchanged. If old package passes after network correction, continue its existing protected release procedure without inserting this candidate. Otherwise establish the exact malformed value/why normalization did not occur and qualify minimal correction before a new package or approval. No repeated broad test runs without evidence of changed code/config.

## Guard the actual curated release path

The historical release package used a separate root build.mjs that copies onreza26, experimental and runtime-manifest.json; it did not invoke the source build.mjs. Guard both paths. In a separately qualified candidate packaging workspace, place runtime-policy.mjs, runtime-check.mjs, runtime-contract.json and .node-version at the curated root, and use runtime-curated-build.mjs as the root build.mjs. Ensure candidate root and nested onreza26 package.json and package-lock.json all use the same original engine range. Run node runtime-check.mjs --curated before npm ci/build and the guarded build itself checks again before any output. Template retains existing copy pattern and emits runtime receipt. Run existing package/manifest/hash checks and provider preflight too; not a complete replacement for release packer or proof of admission. Never retrofit an already approved immutable release package.

Sources: https://docs.onreza.ru/projects/build-settings/ ; https://docs.onreza.ru/projects/frameworks/ ; https://docs.onreza.ru/onreza-functions.html ; https://docs.onreza.ru/cli-api.html .

39 isolated policy scenarios executed in JS. Actual Node24 candidate package/CI/provider checks NOT_RUN at authoring. Full prior protected package tests remain separate evidence.
