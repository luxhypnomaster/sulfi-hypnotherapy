# GAS7-IAM-11 — controlled admission checkpoint
Status: BLOCKED. No new practical test or CI run. No deployment, resource, ACL, secret, main or live data change authorized or performed.

Base: GAS7-IAM-10 238d9bb7402aefcfe14a1b32c9c3ca3893d5c210. Android wire increment 949f92fb3295f30a715fa974d6ec22f4648311eb. R1 schema remains frozen at 408ca16542b44b818fce4d2ca053fd53121b982f. Prior Node24 evidence ae1e924050ce74f338205da64a5ffdbb31f7ae96. Prior CI 47508118102 (62/62 IAM; 151/152 P22, known skip), 47510784590 (4/4 targeted). Do not rerun these historical suites without a specific regression reason.

## Controlled changes
- Android explicit opt-in R1 wire; no legacy fallback in R1; request-bound step-up, role lookup projection, distinct finish-package direction, durable download requirement. Native credential coordinator absent; flag stays off. Five new test cases not executed.
- R1 archive capture can take authorization row locks and rolls back its transaction even on success. Legacy v1 behavior unchanged. Serving closure generates exact R1 migration fingerprints; capture consumes those fingerprints, restore still requires original verified migration SQL. No SQL activation. Changes unverified by CI.
- Full BackupService lifecycle, runtime composition and trusted ports remain unimplemented; archive adapter alone is not a production backup path.

## Hard admission gates
A. Android: implement shared foreground/headless native R1 credential coordinator with Credential Manager nonce, attested non-exportable key, atomic encrypted resume state, owner/epoch fence, step-up and logout; validate both editions and v2 durable marker. Use existing APK-01 builder, no new pipeline or release without explicit approval.
B. D1-P: explicitly select R1 in existing BackupService, use current R1 authority in the same capture transaction, bind independent archive receipt to encrypted object readback and security/role digests; restore exact SQL in a trusted isolated restore-only environment. Never promote archived roles; current independent security evidence and pending/deny reconciliation are mandatory.
C. Drive: qualify existing closed registry transport against a separately authorized test document and scoped credential; verify custody, CAS, ambiguous response readback, independently anchored current state and authorization ports. Never use project documents or backup credentials as registry fixtures. Fail closed if unavailable.
D. Node24/ONREZA: assemble exact integrated source with previously qualified toolchain and native verifier; verify closure, manifest, hashes and native execution; qualify trusted private transfer and provider preflight for that exact package. CLI-02 old dry evidence cannot authorize the new package. No publish, provider change or live deployment in this step.

## Practical acceptance (after implementation and explicit external-operation approval)
One bounded isolated cycle: Android MASTER/CLIENT enroll, restore, revoke, step-up and upload/download; R1 backup encrypted capture/readback/restore with zero effective privileges/sessions and independent reconciliation; closed Drive CAS/conflict/uncertain-write recovery and denial; exact Node24 package preflight and approved isolated runtime smoke. Existing GAS7 observer only as already scoped; no architecture extension. E1/E2 HOLD; I1 NOT_RUN; automatic recovery OFF.
