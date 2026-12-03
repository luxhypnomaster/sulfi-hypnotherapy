# №27 · §18 U2-S · серверный задел обновления P22

**CODE / CONTROLLED PASS. Provider preflight BLOCKED.** Ветка `feat/task27-mvp21-integration`, PR №93. База S4 `957c91041fb36de92a56f07a64c91b8bced5cdbf`. Проверенный коммит кода и тестов `7748a93faa80884e15a46fdbfceb1fa651383745`. Wire, SQL-профиль и Git-релиз имеют разные источники подтверждения. Этот результат относится к §18 и сохраняет действующий NO-GO для §17/D1-N2. Инцидент OPEN, E1 закрыт.

## Wire и граница допуска

Режим читается из deployment config вне PostgreSQL. В примере конфигурации задан явный `NORMAL`. Только это значение открывает пользовательский допуск. `DRAINING` и `MAINTENANCE` дают HTTP 503, `Cache-Control: no-store`, `Retry-After: 300` и тело по умолчанию:

```json
{"error":"P22_MAINTENANCE","mode":"DRAINING","retryAfterSeconds":300}
```

`P22_SERVICE_RETRY_AFTER_SECONDS` принимает целое 60–900, иначе используется 300. Опциональные публичные `P22_SERVICE_UPDATE_ID`, `P22_SERVICE_STARTED_AT` и `P22_SERVICE_PLANNED_END_AT` добавляются только в валидном формате. Даты принимаются в UTC с суффиксом `Z`, с секундами или миллисекундами. Некорректное или отсутствующее значение режима даёт 503 с `{"error":"P22_SERVICE_MODE_UNAVAILABLE"}` и `no-store`, без сообщения о запланированной остановке. Прошедшая дата и restart сами допуск не открывают. [Проверяемый wire fixture](../../server/alchemist/onreza26/test/fixtures/service-mode-wire.json)

| Маршруты (префикс `/_staging`) | Граница | Действия, блокируемые для нового запроса |
|---|---|---|
| Function GET `session/check`, `catalog/head` | Точные edge rules → route/method → режим → авторизация, KV | Проверка токена и проекций. Function не обращается к SQL. |
| Compute POST `session/restore`, `session/google` | Route/method → режим → окно и identity → схема → тело | Google exchange, восстановление сессии, регистрация, SQL и outbox. |
| POST `catalog/*`, `course/*`, `admin/*`, `contact/v1/*`, `ratings/v1/*`, `admin/backup/*` | Та же граница Compute, включая RPC чтения | SQL reads с побочными эффектами, изменения метаданных, публикация, доступы, rating/contact/backup work. |
| POST `transfer/*`, `content/v2/*`, `capsules/v2/*` | Та же граница Compute даже для renew, status и offset | Новые admissions и Drive grants, provider I/O через приложение, `commit-upload`, finish, prepare, publish, install, receipts и capsule jobs. |
| `/healthz`, неизвестные пути, неподдерживаемые методы | Существующие liveness 200 и маршрутизация 404/405 | Проверка состояния процесса без business/SQL readiness. Публичный status/polling endpoint не добавлен. |
| POST `ops/migrate` | Отдельный synthetic window, fixed DDL, пустое тело, capability и срок | Без своей действующей авторизации миграция недоступна при любом режиме. |
| Существующие `ops/drive-probe`, `ops/drive-rotation-pin`, `drive-oauth`, Function `native-probe` | Точные пути и отдельные конфигурационные окна, действующие ACL/capability/expiry | Режим не включает эти окна. Backup RPC проходят пользовательский gate и свою ACL. |

Уже допущенная операция доходит до SQL checkpoint по существующим правилам. Controlled test удержал direct-upload commit в проверке Drive, закрыл следующие запросы, затем подтвердил тот же объект и SHA и получил одну устойчивую квитанцию при повторе. Управляющий URL, который клиент получил раньше, может принимать provider I/O после закрытия P22. Для будущего переключения необходимо сверить точные object ID, hash, admission и durable receipt и доказать изоляцию или завершение pending writes. App TTL не подтверждает отзыв provider URL. ACL и перенос данных в этой работе не затрагивались.

## Схема и проверка манифеста

[Машиночитаемый манифест](../../server/alchemist/onreza26/core/schema_manifest.json) содержит упорядоченные имена и SHA-256 SQL 001–008, ожидаемые таблицы, колонки, ограничения и валидные индексы. Каталоги используются для readback структуры. Например, `capsule_proof_single_running` должен иметь ожидаемое определение частичного уникального индекса. Одноимённый обычный индекс не проходит проверку.

| Сигнал | Ожидаемые миграции |
|---|---|
| Core | 001, 003 |
| Drive Vault | 004 |
| Package admission, media или V2 | 005 |
| Package media или V2 | 006 |
| Capsules V2 | 007 |
| Admin V1 | 008 |
| Billing cache | 002, отдельный профиль вне synthetic operator bundle |

Compute выводит профиль из включённых runtime-функций. Мигратор отдельно выбирает профиль из разрешённых migration flags. Имя БД проверяется против DB name из staging URI. ID ветки и принадлежность endpoint перед будущим live-исполнением требуют независимого provider readback. SQL запускается по фиксированному перечню с проверкой SHA-256, внутри существующих SERIALIZABLE и advisory transaction lock. Перед COMMIT проверяется фактическая структура. Ошибка readback или DDL откатывает bundle. Legacy ответ `migrations` по-прежнему описывает запрошенный список, а не историю. Исторический ledger и новая таблица не добавлены.

Схема проверяется после успешной проверки токена/identity у первого допустимого Compute-запроса. Успешная проверка кешируется на процесс. Закрытый запрос, Function и liveness проверку не запускают. В контролируемой БД отдельно наблюдались пустая схема, базовая форма, полный совместимый профиль, состояние после повторного запуска и несовместимость после подмены индекса. PGlite подтвердил отдельный профиль 002. Native PostgreSQL 17.12 подтвердил полный совместимый профиль без 002, откат неудачного перехода, повтор и независимое чтение каталогов.

## Дополнение к evidence mapping №27

Записи ниже дополняют [REQ_TST_MAPPING.csv](REQ_TST_MAPPING.csv) в границах §18. Приёмка S4 и остальная матрица сохраняют свой статус.

| Требования | Испытание | Результат |
|---|---|---|
| REQ-UPD-001/002/003 | TST-UPD-001 | **PASS CONTROLLED.** Общий wire Compute/Function, режимы, headers, невалидные метаданные, 200/404/405, denial произвольных operator calls, пустой счётчик body/портов. Нормальные ответы и отрицательные ACL подтверждены целевыми регрессиями. |
| REQ-UPD-002 | TST-UPD-002 | **PASS CONTROLLED / LIVE NOT_RUN.** Принятый запрос завершил транзакцию после закрытия. Новый запрос закрыт до side effects. Счётчик глобального drain и provider-wide old-writer proof отсутствуют. |
| REQ-UPD-005/006 | TST-UPD-005, серверная часть | **PASS CONTROLLED / LIVE NOT_RUN.** Grant до закрытия, провайдерский I/O смоделирован, новый grant и canonical commit закрыты, повтор использует тот же checkpoint и receipt. ACL, client queue/chunk behaviour и реальные запросы к Drive не испытывались в этом запуске. |
| REQ-UPD-007 | TST-UPD-006 | **PASS CONTROLLED.** SHA-256, profiles, независимый readback, repeat, wrong database, rollback failed bundle. История живой БД и branch pin отдельно. |
| REQ-UPD-008 | TST-UPD-008 | **PARTIAL / будущий runtime NOT_RUN.** Поля и порядок оператора ниже, проверка provider switch и rollback live не выполнялась. |

## Команды и результаты

Рабочий каталог `server/alchemist/onreza26`, Node 24.22.3. Тесты, сборка и CLI preflight выполнены без `NRZ_TOKEN`.

- `npm ci --no-audit --no-fund` — PASS.
- `node --test test/google27.test.mjs test/staging.test.mjs` — **30 PASS / 0 FAIL / 0 SKIP**.
- `node --test --test-concurrency=2 test/{service_mode,schema_profile,build,drive_oauth_bootstrap27,drive_probe_control,native_probe26,backup27,package_media27,capsule_v2_c5,admin_v1,catalog_metadata_batch_p1,course_p1}.test.mjs` — **39 PASS / 0 FAIL / 0 SKIP**. Финальный повтор `node --test test/service_mode.test.mjs` после добавления отдельных проверок capability/expiry Drive — **4 PASS** из той же группы.
- Изолированный Docker `postgres:17-alpine`, PostgreSQL 17.12, только loopback, синтетическая база — **PASS** для отката 006–008 после ошибки, применения, повторного применения и независимого чтения каталогов. Контейнер остановлен.
- Curated build в `test/build.test.mjs`, `node --check` по собранным runtime-модулям и разбор TOML — **PASS**. Загрузки в ONREZA не было.
- `nrz 0.55.0 functions check dist` — **BLOCKED**. Клиент проверен по опубликованной контрольной сумме. Загрузка подписанного manifest runtime с `releases.onreza.ru` остановилась на `Connect: tunnel error: unsuccessful`. Локальный `preflight.mjs` подтвердил наличие CLI и отсутствие токена в процессе. Provider validation остаётся открытой.
- Flutter, полная регрессия S4 и проверки managed PostgreSQL — **NOT_RUN**. Для публикации этой серверной точки использован `[skip ci]`, чтобы повтор полной регрессии остался на совместную серверно-клиентскую интеграцию.

## Порядок будущей проверки и ограничения

В отдельной защищённой записи оператора фиксировать `updateId`, mode/revision, фазу и UTC, source/target release и Git SHA, source/target branch ID, наблюдаемую схему, оператора, lastGood, outcome/evidence и `openedAt`. После отдельного допуска сверить релиз, ветку и UTC-точку, подтвердить распространение режима на все обслуживающие экземпляры и отсутствие старых authoritative writers. После закрытия сверить SQL, deny, HEAD/high-water и точные Drive receipts. Открывать запись только явным операторским действием после readback. При наличии новых данных после открытия требуется отдельное решение о reconciliation перед возвратом к прежней БД.

Изменений действующего сервера, live SQL, инфраструктуры, GAS6, клиентского кода и работы с PITR/ветками в U2-S не было. D1-P и допуски §17 остаются открытыми. Смена deployment env на работающих экземплярах, завершение всех фоновых side effects и multi-generation drain в controlled scope не проверялись.

## Изменённые файлы

Пути в этом списке относительно `server/alchemist/onreza26/`.

- `adapters/postgres.mjs`
- `compute.mjs`
- `core/schema_manifest.json`
- `core/schema_profile.mjs`
- `core/staging_migration.mjs`
- `environment.example`
- `light.nrz-fn.mjs`
- `onreza.rules.toml`
- `test/admin_v1.test.mjs`
- `test/backup27.test.mjs`
- `test/capsule_proof27.test.mjs`
- `test/capsule_v2_c5.test.mjs`
- `test/catalog_metadata27.test.mjs`
- `test/catalog_metadata_batch_p1.test.mjs`
- `test/course_p1.test.mjs`
- `test/drive_oauth_bootstrap27.test.mjs`
- `test/fixtures/admin_flutter_k6.mjs`
- `test/fixtures/admin_iam_flutter_g8.mjs`
- `test/fixtures/catalog_flutter27.mjs`
- `test/fixtures/content_flutter_c6.mjs`
- `test/fixtures/metadata_flutter_k4.mjs`
- `test/fixtures/package_flutter27.mjs`
- `test/fixtures/service-mode-wire.json`
- `test/google27.test.mjs`
- `test/head27.test.mjs`
- `test/package_admission27.test.mjs`
- `test/schema_profile.test.mjs`
- `test/service_mode.test.mjs`
- `test/staging.test.mjs`
- `reports/task27/UPDATE_FOUNDATION_27.md` находится в корне репозитория относительно приведённого пути.
