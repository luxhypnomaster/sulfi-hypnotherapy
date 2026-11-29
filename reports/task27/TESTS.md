# №27 · воспроизводимые проверки

Обозначения: LIVE — существующая инфраструктура ONREZA. CONTROLLED — локальные БД и синтетические identities/провайдеры. NATIVE SMOKE — настоящий Android compile и инспекция бинарника. PHONE — испытание на отдельном Android-устройстве владельца.

| Тип | Команда или проверка | Фактический результат | Доказательства |
| --- | --- | --- | --- |
| CODE | Исполнительный ZIP, CRC, SHA-256, manifest, index | 54 payload entries сверены. Входной SHA-256 34fa269cd54a6c3b1b7c4d2a2ad9093e02a813ca02c5efe559c246f3e4895638. | AUDIT_A.md |
| LIVE | Ограниченная сессия ONREZA, migration с несовпавшим и валидным допуском | 401 без допуска, 200 и фиксированные 001/003 с временным допуском. | B_STAGING_LIVE.json |
| LIVE | Synthetic owner → publish → retry → SQL HEAD/snapshot; независимый synthetic CLIENT | Один receipt и совпадающие immutable данные. CLIENT 200 для своей области, 403 для чужой области и публикации. | B_STAGING_LIVE.json |
| LIVE | Точное закрытие и проверка истечения | HTTP 403 STAGING_WINDOW_CLOSED. SQL observed stopped, временный auto-inject снят, Google mode off. | B_STAGING_LIVE.json |
| CONTROLLED | cd server/alchemist/onreza26 && npm test | 88 PASS, 1 SKIP. Параллельные и испорченные проекции, PGlite, тестовая криптографическая подпись Google, миграция установок, временный допуск, 3 Drive gateway теста. Пропущен отдельный официальный CLI-тест, реальный rollout подтверждён независимо. | D_ONREZA_NODE_FINAL.log |
| CONTROLLED | node --test server/alchemist/test/*.test.mjs | 79 PASS. Действующие публикации/ACL/передачи/каталог проверены на локальных системах. | D_GAS_NODE_REGRESSION.log |
| CONTROLLED | flutter analyze --no-pub | PASS на a8ac09d. | D_ANALYZE_FINAL.log |
| CONTROLLED | flutter test --no-pub --reporter expanded | 581 PASS, 2 SKIP на a8ac09d. Отдельно RED → GREEN для гонки сессии и 5 адресных тестов. До этого прогона было 580 PASS, 2 SKIP на предыдущем коде приложения. | D_FULL_FLUTTER_SOURCE_FINAL.log, D_FULL_FLUTTER_FINAL.log, G_EPOCH_RED.log, G_EPOCH_GREEN.log |
| CONTROLLED | Адресные тесты прав доступа, установки, курса и обновления данных | 19 тестов PASS для SQLite схем 6–9, сохранности операций и объектов, конкурентного курса, revoke и переоткрытия. | G_D_FLUTTER.log |
| NATIVE SMOKE | Android release arm64 для двух вариантов, а затем scripts/task27/verify_pair.py --unsigned-smoke с build-tools 36.0.0 | Обе версии 0.4.22+30. CRC ZIP, applicationId, versionCode, иконки, minSdk 24, targetSdk 36 и release manifest подтверждены. Сертификат в обоих отсутствует по назначению smoke. Прежние пакеты сохранены. | D_CLIENT_UNSIGNED.log, D_MASTER_UNSIGNED.log, D_UNSIGNED_METADATA.json |
| LIVE, PHONE | Реальная Google OAuth, STAGING bytes, E1, полный фоновый перенос, подписанная установка | BLOCKED / NOT_RUN по основаниям из ISSUES.md. | GATE_MATRIX.csv |
| CONTROLLED UI | Flutter widget render 360 × 640 с синтетическими записями | 1 PASS. Снимки главного окна, структуры и модуля. Home fixture не создаёт DiaryController. Дневник отдельно проверен адресными widget тестами. | D_UI_RENDER.log, evidence ZIP |
| PHONE | Обновление поверх APK29 | DEFERRED_TO_28 по решению владельца. | PROGRESS.md |

Smoke собран из 47f14c1a83e1b724ef248afaeed71086794d36a0. На этапе сборки не использовались пользовательские материалы, endpoint STAGING, ключ или signing credentials. Отдельный compile режим не пригоден для распространения.

Режим signed metadata verifier отверг обе smoke сборки. В рабочей среде SDK и adb доступны; Android Emulator, образы и /dev/kvm отсутствуют. Контролируемые Flutter проверки не подтверждают Android lock, reboot или native upgrade. Статус защищённой main сверялся по GitHub API. GitHub Actions с подписывающими секретами в этом цикле не запускался. Данные владельца и телефон не использовались.
