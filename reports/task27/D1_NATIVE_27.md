# №27 · D1-E0 и D1-E0-R1 · PostgreSQL и целевой P22



## R4 · §23 · MVP25 — STAGING и synthetic E0 PASS, D2 BLOCKED

- PR №93, source 81294abdd1b1cf056378de00059fe820ef287a66, CI 8/8 SUCCESS. Дешёвый контроль репозитория не нашёл оставшегося функционального gate по Drive Files.version или SQL storage_version. Остались необязательная диагностика, nullable колонка, тесты и обработка старого error code в Flutter. Domain revisions, хэши, private ACL, HEAD/CAS, leases и locator binding сохранены. Из существующего CI взяты drift/missing version, bad checksum, ACL/HEAD/lease/revoke и legacy proof. Дополнительный локальный тест PASS: старый durable download plan без locators сохранил planHash, скачался и установился при NULL version, DTO скрыл locators/versions, подмена locator для нового плана отклонена, лишней передачи/HEAD revision не было.
- Exact curated package e7715b77fb4003cf61632aeee0221d94288449b6. runtime bytes, manifest и 48h fixes сверены. Единственный Git deploy 01a23ca8-0bdf-72b8-884b-2b626affd89c. Поколение 66, release 681bdbba-e246-4d39-ae5b-2cffc630bf43, activeEverywhere, HTTPS pin совпал. Binding §19.3 прежний. NORMAL, synthetic enabled и Google disabled. A/B expiry=0, P22_E0_PROFILE пуст, legacy migration off, live A 404/B 403, пользователь без допуска 401. Последний managed schema readback R3: 001/003–008 compatible, 002 вне профиля. Миграции и A/B не запускались.
- Принят существующий HEAD revision 2 и закреплённый X. Прежний план Y от прогона 13:46 UTC к 16:07 UTC истёк. Новый requestId использовал те же META, contentId и HEAD, оба Drive файла вошли в reused, transfer=null. Prepare/publish Y и replay публикационной квитанции PASS. Повтор X и загрузка прежних файлов не потребовались.
- Все четыре направления TST-005 на live HTTP API PASS в synthetic E0: MASTER upload X (R3) и завершение Y без передачи (R4), CLIENT download и установка X/Y с SHA и квитанциями, CLIENT read sync по SQL HEAD revision 4 и его snapshot, MASTER download Y с SHA и transfer receipt. Подтверждены отрицательный ACL и ранний запрет Y до установки X, повтор install и publication receipts, общий файл в двух курсах без передачи, рейтинг CLIENT и чтение MASTER, offline decode полученных MP3 локальным ffmpeg. Реальные identities, Android playback/upgrade и физические устройства NOT_RUN.
- D2 BLOCKED после успешного E0. Доверенный маршрут APK29 жёстко привязан к защищённому main и старому кандидату. Подходящий signer с тем же сертификатом для exact R4 и закрытой выдачей недоступен. SD-002/003/004 и E1/E2 HOLD. SD-004: Drive version остаётся диагностикой, сравнение контента и действующий SQL locator сохраняются; controlled и live E0 evidence в карте. Резервирование вне R4. [D2](D2_MVP23_27.md) · [Карта доказательств](D1_E0_R4_EVIDENCE.csv)


## R3 · §22 · MVP25 — NORMAL PASS / LIVE E2E PARTIAL

Поколение 65, релиз d783d051-ab81-496a-8a2c-64ebaf5ae6ee, пакет fd4f9c46, активен на всех узлах в синтетическом NORMAL с Google off. Live A вернул 404, B — 403 MIGRATION_WINDOW_CLOSED. Неавторизованный пользовательский запрос вернул 401. Managed миграции 005–008 подтверждены предыдущим независимым readback.

Live E2E подтвердили SQL HEAD/snapshot revision 1, повтор входа, отказ при смене учётной записи и неверной области, V2 capabilities, запрет публикации для CLIENT, роли MASTER/CLIENT в admin, повтор contact receipt, загрузку X из MASTER и повтор квитанции публикации. Подготовка Y остановилась на 409 V2_STORAGE_VERSION_CHANGED в /content/v2/prepare. Сервер проверяет версию объекта в Drive относительно закреплённой версии в SQL. Конкретный объект и причина расхождения в этом прогоне не установлены. Сценарий не повторялся, проверка версии сохранена. CLIENT download и MASTER download NOT_RUN. CLIENT read sync подтверждён на исходном SQL HEAD/snapshot, сквозной sync после публикации курса не выполнен. D2 и E1 HOLD.


### Диагностика V2_STORAGE_VERSION_CHANGED · 03.12.2026

Без записи в STAGING сверены два объекта из плана Y. Оба находятся в настроенной папке Drive, private, checksum совпадает с исходным fixture. Для каждого Drive возвращает одну доступную содержательную ревизию.

| Объект | Роль в Y | SHA-256 | Создан UTC |
|---|---|---|---|
| 1Ao5c1IF8vMMaPpnIDf7yV48B01RIA4H7 | shared.mp3, 10 074 B, загружен при X, повторно использован Y | bbe5e9557cbef19c19ecb11b96d78e30110a5bc9703d50c8df7a2d6cc0fc2a70 | 13:46:18.780 |
| 1sY-TchYNnNgrNETRxVqVXMHz6wgYB3YW | other.mp3, 6 939 B, новая загрузка Y | 1d1fffdc184c1de0f1ffc1e669f3ad8d9fe16f7c141750728659419daf25f667 | 13:46:39.956 |

Порядок фиксации из кода и квитанций: finish-package X фиксирует версию shared в v2_blobs.storage_version; при upload-plan Y проверяется тот же объект и при необходимости обновляется его привязка. finish-package Y проверяет и фиксирует версию other. Затем prepare Y заново проверяет оба объекта, включая папку, приватность, ACL, размер, MIME и SHA-256, и сравнивает возвращённую Drive version с SQL. Именно этот последний шаг возвратил 409, поэтому хэш объекта, на котором сравнение версии упало, успел пройти проверку во время ошибки. Drive version может увеличиваться при любых серверных изменениях. [Google Drive Files v3](https://developers.google.com/workspace/drive/api/reference/rest/v3/files)

Readback: Drive connector возвращает SHA-256 и историю ревизий, но опускает запрошенную числовую version. Активные маршруты STAGING не возвращают v2_blobs.storage_version, а сама строка v2_blobs хранит только последнее значение, без истории обновлений. Поэтому конкретный виновный объект и пара чисел SQL/Drive остаются BLOCKED. Для точной атрибуции нужен защищённый внутренний read-only вывод двух строк v2_blobs с соответствующими published_media.drive_file_id, сопоставленный с payload.missing/reused плана Y, и сырой Drive files.get с полями id, version, headRevisionId, sha256Checksum для этих двух id. DNS, внешнее SQL-подключение, выкладка и live E2E не повторялись.

Два адресных прогона на локальных fixtures воспроизвели ровно тот же 409 при изменении только версии 1→2 с теми же байтами и ACL, отдельно для shared и other. После ошибки SQL-версии остались прежними. Новый upload-plan для тех же META и HEAD с новым requestId перепроверил целостность и ACL, перепривязал версию, вернул оба файла как reused без передачи байтов, после чего prepare прошёл в обоих прогонах. Это минимальный путь восстановления через существующие API, если live readback подтвердит неизменный объект и SHA. На STAGING не применялся.

### История WAIT_EXTERNAL

**Продолжение: managed migration PASS, переход NORMAL — WAIT_EXTERNAL.** Подтверждён пакет fd4f9c46aaf14ad6f2151b0fe9f091ee23d31965. A сверила фактическую схему и согласованный digest. B вернула HTTP 200 SCHEMA_MIGRATED, applied 005/006/007/008. Независимая A подтвердила 001/003–008 compatible, 002 missing, digest прежний.

В управляющей конфигурации установлен синтетический NORMAL, Google disabled, профиль E0 пуст, сроки A/B равны нулю. Проверка поколения 64 обнаружила прежний обслуживаемый снимок MAINTENANCE. При проверке отзыва старый допуск B ещё был принят: повторный вызов после подтверждённой полной схемы прошёл по ветке no-op. Поэтому отзыв по HTTP пока не подтверждён. Ниже проверки 403/404 выполняются без старого допуска и после активации новой конфигурации.

ONREZA приняла deploy-set 01a23c20-1ec0-7ed1-a90a-5d5b81b4fba7, deployment 01a23c20-1ea6-7e67-96cf-721b24dec924, generation 65, PREPARING. Последний наблюдаемый релиз 6943dbde-6a9d-438f-83fe-505b515e5d02 (gen64). Тайм-аут CLI относится к ожиданию принятой заявки. Повторный deploy или B не требуется. Следующая команда: python /workspace/scratch/p22-r3-e2e.py. Она проверяет активный NORMAL и закрытие операторских маршрутов перед live E0. E2E NOT_RUN, D2/E1 HOLD.

### История отправки R3

**Продолжение 03.12.2026, 13:22 UTC.** CI 8/8 SUCCESS. Пакет fd4f9c46aaf14ad6f2151b0fe9f091ee23d31965 отправлен один раз. ONREZA приняла deploy 01a23c12-3149-7fcb-b53e-79fe0bc1399a, последний статус сборки queued. Control plane: поколение 62, операция 01a23c12-240b-769d-bdd7-67ac474d2cab, релиз 92ed3cca-ffc8-41bf-b03b-c65a2483fb5a, EXECUTING. HTTPS ещё не подтвердил точный пакет R3, автоматический исполнитель B не запускал. Подготовленные временные допуски истекают 05.12.2026 13:22:28 UTC. Следующий шаг — python /workspace/scratch/p22-r3-migrate.py, один serving readback и запуск A/B при подтверждении пакета и admission. Submit повторять не требуется.

### Предыдущая контрольная точка

- Readback подтвердил target и binding §19.3. Gen61 FINISHED, activeEverywhere=true, release 391e3000-9af3-434e-b11b-365a7886cb89, deployment 01a23bcb-2050-71fa-8e46-cd2e5ea06aa7, пакет ef51aa18f127258f5e86c2ba3daf962d6ea83941. Live health 200, пользовательский POST 503 P22_MAINTENANCE, оба operator POST 403 E0_WINDOW_CLOSED. Effective MAINTENANCE/UPGRADE_005_008, synthetic enabled, Google disabled, A/B until=0, legacy migration и native probe off, Drive bootstrap/probe disabled.
- Source 366552fc69e8ef135be37ee201188b6271f13a2b вводит максимум 48 ч для временных допусков E0 A/B, фиксированной legacy-миграции и gated synthetic STAGING. Адресно 3 PASS: полные 48 ч, положительный остаток после задержки, отказы и истечение срока. Curated package fd4f9c46aaf14ad6f2151b0fe9f091ee23d31965 локально собран на deployment ветке, runtime и manifest сверены. Пакет на ONREZA не отправлялся, новые окна не открывались.
- Последний readback CI точного source 03.12.2026 12:59:18 UTC: 3 SUCCESS (sql-http, verify, client-events), 5 IN_PROGRESS. Идентификаторы Actions в карте R3. Наблюдение остановлено после трёх запросов, фонового ожидания нет.
- Команда возобновления в Alchemist-P22 — python /workspace/scratch/p22-r3-submit.py. Один readback точного CI. При 8 SUCCESS сверяет gen61, binding, закрытие окон и package pin, выдаёт два независимых временных допуска и отправляет пакет один раз. После этого сверить существующую операцию по package SHA. При подтверждённом serving package — python /workspace/scratch/p22-r3-migrate.py для A → одного B → независимого A. При неоднозначном B сначала readback; сохранённое состояние запрещает автоматический повтор записи.
- Managed A/B и R3 schema readback NOT_RUN. Последний профиль R1 — 001/003/004 совместимы, 005–008 отсутствуют, 002 вне требуемого профиля. NORMAL и четыре направления TST-005 NOT_RUN. D2 и E1 HOLD.
- SD-001 OPEN: 48 ч увеличивают период доступности временного допуска. A/B сохраняют независимые capability, exact target, MAINTENANCE и expiry. При переходе в NORMAL закрыть оба окна и подтвердить live deny. Исторический диагностический native-probe.nrz-fn.mjs остаётся off с отдельным прежним пределом, вне цикла 005–008. OAuth bootstrap и rotation windows вне R3. SD-002/003 сохраняются. Резервирование — [статус R2](D1_PORTABLE_27.md).


## R2 · §21 · MVP25

- Сохранён target §19.3. Управляющий readback подтвердил рабочую область, сервис, существующую PostgreSQL `protocol22_staging`, branch `main`, endpoint и binding. На входе поколение 57, `MAINTENANCE`, окна A/B закрыты.
- Source `bd3a45d70a4e4adcb31fab0a50ebb6bb13adca60`, поверх `d603380`. Пакет `747858ead8c22112897a66f0466a32ba929dbdba`, ветка `deploy/task26-hobby-context`. Байты runtime сверены с source pin. SQL-файлы не менялись.
- `UPGRADE_005_008` допускает отсутствующую 005 только поверх совместимых 001/003/004 и при целиком отсутствующей группе 006–008. Операция проверяет контрольный target, независимый временный допуск, digest согласованного состава, отсутствие Google/других issuer, SHA256 SQL, транзакцию SERIALIZABLE с существующим advisory lock и readback перед COMMIT. 002 находится вне требуемого профиля. Режимы R1 и bootstrap сохранены.
- Адресная команда `node --test server/alchemist/onreza26/test/e0_r1.test.mjs`: 4 PASS, в том числе точный trace 005–008, rollback 005 при сбое в 007, запрет несинтетического issuer, повтор без записи. CI exact source 8/8 PASS, runs 47097502284, 47097502323, 47097502354, 47097502481, 47097502304, 47097502314, 47097502433, 47097502405. Curated build и проверка хэшей PASS.
- История `B_STAGING_LIVE.json` подтверждает два синтетических входа, одну публикацию с повтором квитанции, HEAD revision 1 и отдельный CLIENT deny. Состав R1 согласуется с этой историей: 2 синтетических identity, 2 authority без привилегированных назначений, 2 установки, 2 сессии, 1 snapshot/HEAD/receipt и 3 события outbox. Для выдачи live допуска R2 код требует свежую сверку агрегатов и схемы с R1.


**Итог R2 на момент остановки владельцем — PARTIAL, managed migration и E0 не завершены.**

- Первичная Git-сборка R2 дошла до live на поколении 59 после тайм-аута наблюдения. Штатный deploy-set с нулевыми сроками A/B дошёл до активного поколения 60, релиз `0c6675f4-fa01-4e4f-9e39-c13d694746fe`. Оба операторских маршрута поколения 60 вернули `403 E0_WINDOW_CLOSED`.
- Повторный пакет `ef51aa18f127258f5e86c2ba3daf962d6ea83941` меняет только назначение в `SOURCE_PIN.json`. ONREZA приняла deploy `01a23bcb-2050-71fa-8e46-cd2e5ea06aa7`, поколение 61. Последнее наблюдение — `PREPARING`, сборка `queued`, обслуживающий релиз — поколение 60. Повторный исполнитель остановлен по запросу владельца до вызова B. Сроки обеих capabilities в управляющей конфигурации снова обнулены. Уже принятая сборка может материализовать прежний снимок конфигурации с независимыми допусками, истекающими не позднее 12:22:23 UTC 03.12.2026.
- В R2 отсутствуют квитанция B, запись SQL и новый schema readback. Последний подтверждённый профиль из R1: 001/003/004 совместимы, 002 и 005–008 отсутствуют. NORMAL и четыре направления live synthetic E2E не запускались. D2 и E1 HOLD. Подробности резервирования в [D1_PORTABLE_27.md](D1_PORTABLE_27.md).

## R1 · до продолжения

**STAGING развёрнут в закрытом режиме. Операция A выполнена. Миграция B заблокирована отсутствием 005.**

## Продолжение после обновления Alchemist-P22 · 03.12.2026

- `GET /healthz` из Alchemist-P22 вернул HTTP 200. Свежий управляющий readback подтвердил рабочую область, проект, окружение, сервис, базу, ветку `main`, endpoint и binding из §19.3. Исходная обслуживаемая версия перед изменениями — `ec68fadb-0a57-4193-893e-3ecc07eff762`, поколение 51.
- Исходный кандидат `9ca33c928284ca76bdd6314f1bf416dad822127b`. Развёртывание штатной Git-сборкой из `deploy/task26-hobby-context`. Исправлен состав пакета: одна копия каждой ONREZA Function, общий модуль `light.nrz-fn.mjs` по исходному пути импорта Compute. Первая сборка получила duplicate Function, следующий пакет не загрузил отсутствующий модуль. Проверенный исходный код остался побайтно прежним. Итоговый пакет `5e2a9206219458857af144925059727c45a02bfe`. Релиз `12e99dd4-01fa-436d-a791-0b440a3445b0`, поколение 55, подтверждён как обслуживаемый на всех узлах при закрытых операторских окнах и выключенных identity modes.
- Операция A выполнена в `MAINTENANCE` и `E0_PREFLIGHT` после отдельного provider-side deploy. Наблюдаемый релиз `603f7732-2197-4ec6-9730-ac7b8714be99`, поколение 56, обслуживался на всех узлах. Пользовательский POST получил HTTP 503 `P22_MAINTENANCE`, POST A без допуска получил 401, POST B с допуском A получил 403. Google, backup, Drive bootstrap/probe, native diagnostic и общий migration mode были выключены. Защищённый POST A с пустым телом получил HTTP 200 и `Cache-Control: no-store`.
- Managed PostgreSQL `protocol22_staging`: `001/003/004` совместимы, `005` целиком отсутствует (`p22_stage26.package_admissions`, её колонки, ограничения и индекс). Отдельно проверенная `002` отсутствует. `006/007/008` отсутствуют. Неожиданных объектов 0. `baselineReady=false`.
- Из агрегатов A: 2 идентичности синтетического issuer, 0 Google, 0 других, 0 привилегированных назначений, 2 установки, 2 сессии, 1 HEAD, 1 snapshot, 1 receipt, 3 outbox. Это согласуется с синтетическими проверками в прежнем отчёте. По одним счётчикам полный состав E0 не аттестован.
- Окно A закрыто. `P22_E0_PREFLIGHT_UNTIL=0` развернуто штатной Git-сборкой, релиз `6fb775a9-778d-4e86-8460-83d075cf5602`, поколение 57, `activeEverywhere=true`. POST A со старым допуском вернул HTTP 403 `E0_WINDOW_CLOSED`. Сервис оставлен в изолированном `E0_PREFLIGHT` и `MAINTENANCE` с закрытыми A и B.
- **STOP по §20.5.** Отсутствие `005` блокирует B. Нужен отдельный согласованный путь применения только `005_package_admission.sql` и повторное подтверждение baseline и E0 перед B. SQL-миграций, SQL-записей, открытия `NORMAL` и backup в этом продолжении не было. E1 остаётся HOLD. Разработка и ранее пройденные тесты не повторялись.

## История до обновления окружения

**CODE / CONTROLLED PASS. LIVE был заблокирован до первого изменения.**

| Контроль | Доказательство |
|---|---|
| База R1 | Draft PR №93, `feat/task27-mvp21-integration`, `9b697673c3bac41fdf6ffbfadaa792b8a740c03c`. Коммиты U2-S/U2-C/ADM сохранены. |
| Candidate R1 | `9ca33c928284ca76bdd6314f1bf416dad822127b`, только `server/alchemist/onreza26/**` и целевые тесты. |
| Workspace, проект, окружение, сервис | `01a2123c-1952-7e3c-bfba-dc19aecd993a`, `01a21334-6ca1-7504-b994-a3b2a35445d4`, `01a21334-6ca0-760d-ad58-0ae8114257f7`, `01a21334-6ca1-752c-ad19-2ace271bde70`. |
| PostgreSQL §19.3 | `protocol22_staging`, managed ID `a35bf1db-9a2a-4e9a-8a7d-9a298478cf51`, Kaiki DB `db-73668cde0052`, `main` `br-05969923a336`, endpoint `ep-4f6418f5a208`, binding `01a21410-eb7b-7a88-a980-d6c8894512be`. Связь project/environment/service/branch подтверждена управляющим GET. |
| Обслуживаемый выпуск | `ec68fadb-0a57-4193-893e-3ecc07eff762`, поколение `51`, `activeEverywhere=true`. |
| Эффективные флаги | `P22_ENVIRONMENT=staging`, synthetic и Google disabled, стандартный migration mode off и until=0. `P22_SERVICE_MODE`, `P22_E0_PROFILE` и `P22_BACKUP` отсутствуют. Drive bootstrap и Drive probe отключены, native diagnostic off. |
| Ранее установлено для §19 | Pin `fb3860d0f5d45cd50df5ce62bf2b2384f4f1ecb7` имел 8/8 успешных CI runs. Curated ветка `deploy/task26-hobby-context` оставалась на `eb6935018b2819d94935dca5edef163bb31f299e`. R1 исправляет отсутствие фиксированного suffix; прежнее исследование внешнего SQL, PITR и ветвления не повторялось. |

## Операции и границы

- **A** — POST `/_staging/ops/e0-preflight`, пустое тело, профиль `E0_PREFLIGHT` или `UPGRADE_006_008`. Ответ с `no-store`. Возвращает allowlisted статусы 001–008 с ожидаемыми отсутствующими объектами и счётчики известных отношений, категорий issuer и authority. Строки, субъекты, Vault и реквизиты не выводятся. Отдельная READ ONLY REPEATABLE READ транзакция с ограничением времени SQL и блокировок. 002 виден как отдельная часть схемы.
- **B** — POST `/_staging/ops/migrate`, пустое тело, только профиль `UPGRADE_006_008` и собственная capability. SHA-256 исходных 006–008 сверяются с манифестом. В SERIALIZABLE проверяются имя БД, advisory lock 2726001, 001/003/004/005, состояние suffix и согласованность счётчиков. Применяются только 006, 007 и 008 с существующей идемпотентной инициализацией `admin_tracking`, затем выполняется catalog readback перед COMMIT. При ошибке откатывается весь bundle. Полный совместимый suffix даёт readback и `applied: []`. Частичный suffix и неизвестные объекты дают отказ.
- Обе операции требуют явных `MAINTENANCE`, synthetic mode, выключенного Google mode, утверждённого provider binding и независимых временных окон до 1200 секунд. Доступ к B дополнительно требует явно утверждённого `P22_E0_APPROVED_COUNTS_SHA256`. Это подтверждение оператора после оценки происхождения данных, а не автоматическое объявление базы синтетической. Digest фиксирует агрегаты и помогает обнаружить изменения счётчиков. Он не подтверждает неизменность каждой записи при равных счётчиках. Перед B всё ещё нужна проверка отсутствия старых writers.
- Изолированный режим не запускает обычные identity/Drive/backup adapters, не мигрирует при старте и не открывает пользовательский доступ. Существующий bootstrap остаётся отдельным режимом. Проверка имени БД подтверждает SQL target только вместе со свежим control-plane readback branch/binding.

## Испытания

- **29 PASS, 0 FAIL, 0 SKIP**, Node 24.22.3. Команда из `server/alchemist/onreza26` без `NRZ_TOKEN`:
  `node --test --test-concurrency=2 test/{e0_r1,schema_profile,service_mode,build,google27,drive_oauth_bootstrap27,drive_probe_control,native_probe26}.test.mjs`.
- PGlite и HTTP fixtures подтвердили отрицательные проверки до SQL, READ ONLY A, отсутствие пользовательских значений в ответе, точный trace 006–008, отдельный 002, wrong DB, missing/partial baseline и неожиданные таблицы, отказ при несовпадении digest согласованных счётчиков, полный rollback при ошибке после 007 и безопасный повтор. В PGlite точное имя ветки имитировалось в тестовом адаптере. Настоящее имя БД проверено отдельно на PostgreSQL 17.12.
- **PASS · локальный PostgreSQL 17.12** в одноразовом контейнере с запросами по loopback. Реальный Compute start в режиме A дал health 200, пользовательский 503, отказ B и правильный baseline. В отдельном запуске режима B проверены раздельные capability, миграция 006–008, новый независимый A и повтор с пустым `applied`. Контейнер остановлен. Managed PostgreSQL ONREZA не проверен.
- **GitHub CI · 8/8 SUCCESS** на exact candidate `9ca33c928284ca76bdd6314f1bf416dad822127b`. Runs `47033215544`, `47033215470`, `47033215367`, `47033215689`, `47033215508`, `47033215421`, `47033215370`, `47033215374`. Для последующего коммита с двумя отчётами повтор CI не запускался. [Проверки PR №93](https://github.com/luxhypnomaster/sulfi-hypnotherapy/pull/93/checks)
- **PASS · curated build.** `node build.mjs`, `node --check` собранных модулей, сравнение исходного и собранного манифеста, хэшей восьми SQL, entrypoint и новых E0-модулей. В контекст не попали Android, GAS6, тесты, node_modules и секреты.
- **BLOCKED · CLI Functions preflight.** `nrz 0.55.0 functions check dist` без `NRZ_TOKEN` завершился на загрузке runtime manifest с `releases.onreza.ru`: `Connect: tunnel error: unsuccessful`. Известный штатный путь provider-side Git build не запускался.

## Состояние LIVE

| Шаг | Статус |
|---|---|
| Управляющие read-only `GET .../serving`, `GET .../kaiki/databases/{id}`, `GET .../services/{serviceId}/config?environmentId=…` | PASS, HTTP 200 и точное соответствие §19.3. |
| Вызов существующего STAGING HTTPS | BLOCKED. Без токена или capability один GET `/healthz` завершился ещё на CONNECT с 403 от сетевого прокси. До ONREZA runtime запрос не дошёл. Инструмент браузера завершился до открытия панели из-за недоступного sandbox. |
| Закрытый provider-side deploy | NOT_RUN. Возможность подтвердить live 503, независимый A и закрытие окна нужна до отправки auto-deploy source. `P22_E0_PROFILE` и окна на ONREZA не включали. |
| A · фактические schema/data и E0 scope | NOT_RUN. Состояние 001–008 и происхождение данных на managed target UNKNOWN. |
| B · main, 006–008 | NOT_RUN. SQL-записей и миграций ONREZA не было. |
| Readback после B, старые capabilities, явный NORMAL и четыре направления E0 | NOT_RUN. E1 остаётся HOLD, инцидент OPEN. |

Для возобновления нужен утверждённый операторский **HTTPS-доступ из рабочей сессии к `protocol22-staging-protokol22.onreza.app`**. Он нужен для health, проверки 503, вызова A и подтверждения закрытия окон. SQL-интерфейс остаётся внутри ONREZA. После восстановления HTTPS и проверки CI последовательность по §20: свежий target/serving readback → provider-side curated build с `MAINTENANCE` и только A → проверка observed release/activeEverywhere и A → подтверждение состава E0 и отсутствия старых writers → отдельное окно B → независимый A → закрытие обоих окон и проверка отказа. Перед включением synthetic mode проверить, что настройки достанутся исключительно поколению с кодом R1. Если изменение конфигурации может перезапустить прежний выпуск с включённым synthetic mode, допустимо сначала применить один `MAINTENANCE` с сохранением обоих identity modes выключенными, затем подтвердить observed R1 и только после этого открыть окно A. Открытие NORMAL и portable backup следуют только после соответствующих подтверждений §19.

Действующий сервер, инфраструктура, клиентский код и GAS6 сохранены. Новых проектов, БД, веток, ACL, внешнего SQL-доступа и развёртываний не создавали. [D1_PORTABLE_27.md](D1_PORTABLE_27.md)
