# Protocol22 Compute runtime contract — candidate

## Verified baseline and open provider question

The accepted historical P22 server source and curated Git package both declared npm engines.node = ">=24.19.0 <25"; the lockfile agreed. onreza.toml selected runtime = "node" without a Node version. The accepted Git-based deployment succeeded; its actual serving Node patch and effective provider version selector have not been independently recorded here. Prior Node 24.22.3 tests are not evidence of the serving process version. Legacy GAS tooling uses Node 22 in separate workflows and is outside this contract.

The latest protected CLI dry preflight reported APPLICATION_RUNTIME_INVALID (invalid admitted Node version syntax). This is a version admission error, not proof of an incompatible Node major or proof that engines.node was its input. The original CLI's exact parser/input and the provider effective configuration remain to be checked. Official provider documentation selects major lines 22, 24 and 26 in project settings and recommends 24; patch/minor may change within a selected line. The Functions runtime check is a separate signed runtime, not the Compute Node version.

## Candidate policy, not approved for live execution

Use Node 24 LTS; minimum stable 24.19.0, major change forbidden until separately qualified. CI/Codex reproducibility pin 24.22.3 via .node-version; an updated pin requires matching policy, pin and test evidence. Provider major selector candidate "24"; do not copy a semver range into a provider setting. Candidate npm engines.node "24" and lockfile agree; this is broader than the former floor when npm alone is used, so runtime-check must run before npm ci, and build enforces the floor independently. Do not remove the floor or claim provider acceptance merely because the local check passed.

Commands from server/alchemist/onreza26:
- node runtime-check.mjs --runner (exact test runner pin)
- node runtime-check.mjs (compatible build runtime and static contract)
- node --test test/runtime_contract.test.mjs (isolated policy and actual source/runtime checks)
- node runtime-check.mjs --provider 24 24.22.3 (example ONLY; supply actual independently observed selector/version, no invented values)
- node build.mjs (guard before output, receipt records actual build Node)

The last provider-mode command checks local consistency, not attestation of any input or provider admission. Missing/unknown readback is BLOCKED. The provider selector remains a candidate until actual CLI/provider preflight passes. Exact actual deployed Node, CLI parser/input and admission remain OPEN. Do not change server project config or roll out candidate without separately approved scope. No new provider resources, no credentials. Existing PROBE-02 approval is for the original verified package only; preserve it unchanged. If old package passes after network correction, continue its existing protected release procedure without inserting this candidate. If not, establish exact failure source and qualify minimal correction before a new package or approval. No repeated broad test runs without evidence of changed code/config.

Sources: https://docs.onreza.ru/projects/build-settings/ ; https://docs.onreza.ru/projects/frameworks/ ; https://docs.onreza.ru/onreza-functions.html ; https://docs.onreza.ru/cli-api.html .

34 isolated policy scenarios executed in JS; Node24 actual package/CI/provider candidate checks NOT_RUN at authoring. Full prior protected package tests remain separate evidence.

## Guard the actual curated release path

The historical release package used a separate root build.mjs that copies onreza26, experimental and runtime-manifest.json; it did not invoke the source build.mjs. Guard both paths. In a separately qualified candidate packaging workspace, place runtime-policy.mjs, runtime-check.mjs, runtime-contract.json and .node-version at the curated root, and use runtime-curated-build.mjs as the root build.mjs. Ensure candidate root and nested onreza26 package.json and package-lock.json all use the same engine selector. Run node runtime-check.mjs --curated before npm ci/build and the guarded build itself checks again before any output. The template retains the existing copy pattern and emits a separate runtime build receipt. Run the existing package/manifest/hash checks and provider preflight too; this is not a complete replacement for the release packer or a proof of provider admission. Never retrofit an already approved immutable release package. If the confirmed provider syntax differs from the candidate, review and requalify rather than weakening checks.
