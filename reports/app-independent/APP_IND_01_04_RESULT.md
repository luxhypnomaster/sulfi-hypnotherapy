# APP-IND-01–04 — результат независимого source-only цикла

06.12.2026 · OWNER authorized independent source changes only · REL-H04 accepted / REL-01 §19 · IMPLEMENTED_UNVERIFIED / PARTIAL

## Scope and pins

- Branch: `feat/app-mvp-independent`; base PR93 `94be0650ee83a6db874d249e7912d0bf2b5b1061`.
- Original source candidate (before first report): `841795023a3c6c2cee90dd5bbe577f9e9b63383f`.
- Final reviewed source/test candidate (before this documentation-only update): `889a07671e9dd9d7dc1c5cbb98af85d3b6121a3b`.
- Three source commits:
  - `4a1a9b203648d88832dc55e425bd230f70fa3578` APP-IND-01: personal/official library navigation.
  - `dd9924b5e558dd0c6b973367ef67fefe8b3fa272` APP-IND-02: home diary relevance independent of rotation.
  - `841795023a3c6c2cee90dd5bbe577f9e9b63383f` APP-IND-03: local data and backup notice.
- APP-IND-04: this report, exact file readback and diff inspection; no test execution.
- Read-only ref verification: IAM c32c1d223136b8bf1888cff010e744fd468759bf; GAS7 fe46f628bc2806c7d5fb991b60eb882c7cc1e8a3; D1-P 84ff34208a1f14a060e88b023169d3eb92c31168; main ef32862e07f5da07b610d29c721677b27ce1704e. No changes to these refs by APP.

## Delivered delta and acceptance mapping

| Scope | Changed files | Evidence and remaining work | Acceptance |
|---|---|---|---|
| W01 (part), APP-IND-01 | lib/ui/home_screen.dart, home_composition.dart, product_library_screen.dart, course22_editor.dart | Home bottom CLIENT label «Моё»; personal UI wrapper reuses existing stores; official library only course/program catalogue entry; local programs and constructor under «Моё»; legacy personal course plan/list remains accessible; new personal course creation action hidden and null-ID open guarded in existing list route. MASTER creation path preserved. No new data types, deletion, migration or new server admission. Existing personal editor/model code retained. | APP-05 T01/T02/T04/T14/T27, amended test/mvp20_library_navigation_test.dart, NOT_RUN |
| W01 (part), APP-IND-02 | lib/models/diary_publication.dart, lib/services/diary_controller.dart, lib/ui/diary_home.dart | Sticker chooses active unread publication by urgent > highPriority > latest activatedAt, ID as deterministic tie break; evaluated at tap time, not rotation cursor. Existing author-workspace list, empty fallback, reader permissions and carousel unchanged. Does not advance rotation on sticker tap. Preserves prior active/unread eligibility; exact tie-break is engineering choice, not a new product priority. | APP-05 T14/T20; amended test/task15_diary_test.dart with ranking/expired/closed/read and rotation independence assertions, NOT_RUN |
| D03 (part), APP-IND-03 | lib/ui/space_sheet.dart | Local audio, notes, attachments/history notice and ZIP warning; separate publication/voluntary rating wording. Does not advertise progress synchronization before W05 implementation. Final wording when actual sync qualified remains pending. | APP-05 T10/T11/T28, NOT_RUN |

Original checkpoint changed source/test files: 10, 164 additions, 60 deletions according to summed compare stats (see exact GitHub compare; counts are not acceptance). Actual readback: 10/10 expected code/test markers present on source SHA; compare from base shows three commits ahead, zero behind; only the listed lib/test files. Not a compiler or runtime validation.

## Explicitly not implemented / dependencies

- W01 active-program strip ready-only selector, empty official fallback, official plan admission, course-to-HOME durable run binding remain dependent on W02/W04/W05. Current active strip still shares existing navigation; current readiness and transfer semantics unchanged. Official catalogue entries still route through existing implementation; no claim that W02 ordinary P22 showcase is complete. Legacy local course list remains usable; official course addition to plan not yet connected. Full local programme readiness, removal/GC, inherited revisions, new snapshot, progress sync, ratings, publication authority and notification delivery are outside this source-only delta.
- W06 DND/headset/native service/manifest not touched; W08 server diary not touched. No edit to SessionController, IAM credential/transfer workers, shared P22 routes, admin22_screen.dart or protected operations.
- OWNER clarified during this cycle that GAS7 MVP is being revised to include OWNER-initiated manual recovery of ONREZA in addition to observation. W09/W10 administration and recovery are deliberately untouched; reconcile updated exact GAS7/REL contract and manual confirmation/permissions/evidence before any APP implementation. Do not equate manual recovery with automatic/autonomous recovery; no new execution permission or claim of qualified recovery. B07/T5 remains mandatory per current REL.
- REL §19.4 F037/R1 foreground restriction unresolved; no fallback or bypass. B03 independent current proof BLOCKED; B02/B04/B05/B07 and joint manifest outstanding. B06 PARTIAL, R06/E1/E2 HOLD.

## Source and CI control

Preflight read 23 workflow headers at PR93 and checked 4 differing default-branch workflow headers (main has 14 workflows); no matching push/create trigger for this isolated branch observed. No PR/release/workflow dispatch created. GitHub run lookup for push on all three source SHAs returned zero runs; create lookup on initial commit returned zero. Source readback checks only, no Flutter analyzer, Dart tests, native compile, APK build/sign, deployment, actual resources/ACL/secrets, main or live state. Codex usage: zero in this cycle. No claim of CI or DEVICE PASS. Any new ref/trigger change requires recheck before further write.

## Handoff

REL can accept the exact APP independent delta into C-A candidate scope after source/contract review; do not merge entire unrelated branches. Retest only affected paths when authorized, then real APK acceptance under §13.9/REL. Existing APP-03 W01–W10 remain target scope except completed source delta; no new task number and no unapproved integration.

APP-03 / REL-H04: https://docs.google.com/document/d/1VjQv5wCv_cG7MsHhY4W1FyyYhdzziAK5qNxNTr7dyZs/edit
APP-05: https://docs.google.com/document/d/1g_UXZm-4jc6dciv75uMqeZX70DfKweApdsyTa5gdmQE/edit
REL-01 §19: https://docs.google.com/document/d/1g2READRssx-9vdMpawdHpr4cp0qLGGqZdA-oCF0ZkXA/edit

## Final APP-IND-04 checkpoint — 06.12.2026

- OWNER-requested sequential source review APP-IND-01/02/03 completed at exact candidate `889a07671e9dd9d7dc1c5cbb98af85d3b6121a3b`. No new concrete defect found within reviewed independent delta; no additional application code edits. Source review only, not compiled or executed. STATUS: SOURCE_REVIEW_COMPLETED / IMPLEMENTED_UNVERIFIED / B06 PARTIAL.
- Compared to PR93 `94be0650ee83a6db874d249e7912d0bf2b5b1061`: 5 commits ahead, 0 behind, merge base equals PR93. 8 lib files, 3 test files, 1 report (12 paths total; source/test delta 188 additions, 71 deletions). Since the original report checkpoint `704188f1527cef3c1ce43e55a2d608cada7b7577`, only test/mvp20_personal_course_test.dart changed (+24/-11): CLIENT navigation creation hidden, existing local course preservation/edit and MASTER creation coverage. Direct internal editor tests retained; hiding creation UI is not a new authorization boundary. Test execution NOT_RUN.
- IND-01: personal/official navigation and legacy materials checked against W01; existing program strip, official course plan and exact readiness/context binding remain dependent W02/W04/W05. IND-02: urgent/high/latest active unread selection, tap-time evaluation, unchanged carousel and author workspace checked; T14/T20 NOT_RUN. IND-03: local data/ZIP warning and separate publication/rating wording checked; backup_screen.dart explicitly warns ZIP unencrypted; update progress notice only after W05 actual capability. T10/T11/T28 NOT_RUN.
- Final allowed path list: lib/models/diary_publication.dart; lib/services/diary_controller.dart; lib/ui/course22_editor.dart, diary_home.dart, home_composition.dart, home_screen.dart, product_library_screen.dart, space_sheet.dart; test/mvp20_library_navigation_test.dart, mvp20_personal_course_test.dart, task15_diary_test.dart; reports/app-independent/APP_IND_01_04_RESULT.md. No server, native, workflow, auth, recovery or shared transfer source changed by this branch delta.
- Fresh read-only refs match prior pins: IAM c32c1d223136b8bf1888cff010e744fd468759bf; GAS7 fe46f628bc2806c7d5fb991b60eb882c7cc1e8a3; D1-P 84ff34208a1f14a060e88b023169d3eb92c31168; main ef32862e07f5da07b610d29c721677b27ce1704e. Prior trigger review remains applicable to unchanged workflow/default ref. GitHub Actions branch query total_count=0 before report update. No PR, dispatch or build requested.
- Remaining C-A: shared P22 graph/snapshot/revision/completion contract W02/W03/W05 first, then receipt/readiness/queue W04, remaining W01/W02 UI, W07 ratings and W08 diary; W06 native ownership agreement and targeted Android checks. F037/R1 foreground restriction remains explicit coordination/OWNER decision, no independent bypass. Stage 05 is contract coordination, not source execution of dependent changes.
- REL §21.14 and APP-03 MANAGED-MVP-01 APP contract response: logical compatibility confirmed for W09/W10 existing block7 including OWNER-confirmed manual recovery, journal and single notice path; exact C-B freeze HOLD, closed-app transport BLOCKED/UNCONFIRMED, canonical GAS7 M01 direct read unavailable during that review. Passive plus managed target scope, AUTO OFF. No implementation here. B07/T5 and T5-M mandatory before E1; no duplicate test or new job. B02/B03 blocked, B04 partial, B05 prepared not activated, R06/E1/E2 HOLD.
- Handoff: integrate the reviewed source/test pin once into C-A candidate after REL scope/contract review. This final report update is documentation-only; its enclosing commit SHA must be recorded externally after readback (not self-referential). No CI, Codex, APK, main, deployment, resources, ACL, secrets or actual test operations. Do not repeat independent work. Next APP stage 05: focused dependency/contract coordination only.
