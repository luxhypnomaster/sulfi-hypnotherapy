# №27 · D1-E0 и D1-E0-R1 · PostgreSQL и целевой P22

**CODE / CONTROLLED PASS. LIVE BLOCKED до первого изменения.** Два внутренних операторских шага реализованы. Облачная сессия не может достучаться до HTTPS-хоста сервиса, с которого требуется вызвать защищённую операцию A и проверить, что выпущенный диагностический режим закрыт.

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
