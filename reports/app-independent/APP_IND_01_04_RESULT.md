# APP-IND-01–04 — результат независимого source-only цикла

06.12.2026 · OWNER authorized independent source changes only · REL-H04 accepted / REL-01 §19 · IMPLEMENTED_UNVERIFIED / PARTIAL

## Scope and pins

- Branch: `feat/app-mvp-independent`; base PR93 `94be0650ee83a6db874d249e7912d0bf2b5b1061`.
- Source candidate (before this report): `841795023a3c6c2cee90dd5bbe577f9e9b63383f`.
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

Changed source/test files: 10, 164 additions, 60 deletions according to summed compare stats (see exact GitHub compare; counts are not acceptance). Actual readback: 10/10 expected code/test markers present on source SHA; compare from base shows three commits ahead, zero behind; only the listed lib/test files. Not a compiler or runtime validation.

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
