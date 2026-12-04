# D1-P / PROBE-01 — фактический отчёт, 04.12.2026

**Итог — BLOCKED на P0.** STAGING gen66 подтверждён через ONREZA. Доступ текущего серверного Drive OAuth grant к целевой папке `00_Система/backups` остался непроверенным: в доступной среде не подтверждён разрешённый способ выполнить read-only проверку внутри защищённого серверного контура. R4 E0 не повторялся. [Поручение, §12](https://docs.google.com/document/d/1DwRAvcvdUV8Eg5vKoED9JJmVwo-S_5KT7kB_2mvhOWw/edit)

| Проверка | Статус | Результат |
| --- | --- | --- |
| P0, STAGING | PASS для serving gen66 и liveness | Целевой host совпал. Observed release `681bdbba-e246-4d39-ae5b-2cffc630bf43` и deployment `01a23ca8-0bdf-72b8-884b-2b626affd89c` совпали с R4. Observed известен, desired совпадает с observed, `generation=66`, `activeEverywhere=true`, `phase=FINISHED`. Текущий режим NORMAL отдельно не прочитан. |
| P0, server Vault | BLOCKED | ONREZA API позволил прочитать control plane. Действующий scoped application operator access и защищённая среда с существующим Vault не подтверждены. Исторический probe с Vault работал для `temp` и сейчас отвечает HTTP 404. Metadata `backups` от имени приложения не запрашивались. |
| P1, create/readback/conflict | NOT_RUN | P0 не пройден. Конкурентный обычный create, два resumable finalize на один ID и duplicate retry не запускались. |
| P2, lost response/restart | NOT_RUN для LIVE | Изучены код адаптера, обработка неопределённости и требования к checkpoint. Независимый действующий checkpoint не подтверждён. |
| P3, заранее выделенный ID | NOT_RUN | `generateIds` не вызывался. ID, время выделения и наблюдение за сроком жизни отсутствуют. |

## Read-only evidence

- `GET` ONREZA `/v1/workspace` и список проектов — HTTP 200. Подтверждён активный существующий Hobby и найден ровно один `protocol22-staging`. Токен использован только для ONREZA API.
- `GET` inventory окружений этого проекта и serving целевого окружения — HTTP 200. Readback завершён `2026-12-04T12:40:21Z`. Адрес совпал с `protocol22-staging-protokol22.onreza.app`.
- `GET /healthz` — HTTP 200, `{"status":"ok","environment":"staging"}`. Этот endpoint отвечает до обращения к Vault и не сообщает режим приложения.
- `GET /_staging/ops/drive-probe` и `GET /_staging/ops/e0-preflight` — HTTP 404. Запуск операторских операций не выполнялся. HTTP 404 относится к маршрутам P22, состояние прав Google Drive по нему определить нельзя.
- Google Drive requests в рамках PROBE-01 — 0. Synthetic object IDs, SHA256 payload и inventory отсутствуют. Сессии upload не открывались.

## Что допускает код на точном pin

GitLab project `89848224`, P22 source `94be0650ee83a6db874d249e7912d0bf2b5b1061`. [Исходники P22](https://gitlab.com/luxhypnomaster/sulfi-hypnotherapy/-/tree/94be0650ee83a6db874d249e7912d0bf2b5b1061/server/alchemist/onreza26)

- `backup_runtime.mjs` читает Vault с существующей привязкой к `temp` и отдельно создаёт DriveBinaryStore для `P22_BACKUP_PRIVATE_FOLDER_ID` с теми же credentials. Доступ к этому каталогу требует metadata readback самим приложением. `research/drive27.mjs` жёстко проверяет имя и родителя `temp`, а его сценарий удаляет тестовый объект после проверки. Этот маршрут не подходит для PROBE-01 по цели и условиям хранения объектов.
- `DriveBinaryStore.checkFolder()` проверяет ID, тип папки, private и точное owner-only permission. `allocateId()`, `begin()`, `upload()` и `verifyDirectUpload()` покрывают выделение ID, resumable create, подтверждение ID, parent, размера и SHA256 из метаданных. `DriveBackupStorage.read()` позволяет независимо перечитать байты и пересчитать SHA256. Простого create-маршрута для P1 в этом адаптере нет.
- Адаптер обрабатывает 401/403 как `DRIVE_AUTH_REQUIRED`, сеть и временные 429/5xx отдельно. Для 404/410 upload-сессии он проверяет объект по исходному ID и дескриптору. `DriveBackupStorage.put` при повторе с уже известным ID сначала сверяет существующий объект. Коды 409 на begin/upload сейчас сводятся к общим ошибкам и не имеют отдельного протокола reconcile конкурентного finalize. Для P1/P2 требуется отдельное снятие HTTP результата и повторное независимое чтение точного ID с проверкой ожидаемого хеша. Отсутствие известного объекта, неоднозначное чтение или ошибка доступа останавливают продолжение. Создание в другом слоте для той же операции не допускается.
- Google документирует 409 при повторной загрузке с тем же предварительно выделенным ID после успешной записи. Один 404 может означать отсутствие объекта либо права чтения. Документация `generateIds` не обещает подтверждённый срок пригодности неиспользованного ID. Одновременный finalize и требуемый интервал в этом контуре остались непроверенными. [Загрузки](https://developers.google.com/workspace/drive/api/guides/manage-uploads#use_a_pre-generated_id_to_upload_files) · [Ошибки Drive](https://developers.google.com/workspace/drive/api/guides/handle-errors) · [generateIds](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/generateIds)

## Независимый checkpoint

В draft MR !1 на `7d3c662150db9e59bd580f8992c02a87492ebd6b` kernel требует независимые `checkpoint.read` и условный `checkpoint.advance(expected,next)` с проверкой результата. Рабочий Drive grant, та же БД и тот же ONREZA контур могут деградировать вместе. Drive list, mtime и update не подтверждают условный атомарный переход.

- Для ручного recovery proof возможна защищённая офлайн-копия владельца в существующем независимом хранилище с `serverId/environment/epoch/sequence/objectId/cipherSha256`. Это вариант восстановления без новой подписки при наличии такого хранилища. Обновление выполняется вручную и не обеспечивает автоматический условный переход при конкурирующих writers.
- Для автоматического checkpoint требуется уже имеющийся независимый канал с узкой авторизацией, монотонным условным обновлением и повторным чтением после неопределённого ответа. Выбор канала и доказательство доступа независимо от Drive/ONREZA/SQL не завершены. GAS7 не требуется для ручной резервной копии. Новых расходов и ресурсов по проверке нет. Стоимость автоматизации не установлена. [Draft MR !1](https://gitlab.com/luxhypnomaster/sulfi-hypnotherapy/-/merge_requests/1)

## GitLab CI 3153079766

Readback GitLab подтвердил `failed`, source `push`, точный SHA `2b004612a67ad95c140f63c4cd33b46d9ff8ce2f`, jobs 0, bridges 0, `yaml_errors=null`. На этом SHA существовал root CI с одним Node job и правилом для `feat/mvp26-drive-ledger`. Job trace отсутствует, GitLab API не вернул конкретную причину отказа. Причина до старта job осталась UNKNOWN. Pipeline не возобновлялся. [Pipeline](https://gitlab.com/luxhypnomaster/sulfi-hypnotherapy/-/pipelines/3153079766)

## Возобновление

Первое действие владельца — предоставить штатный доступ к уже разрешённой защищённой операторской среде, которая может выполнить read-only `DriveBinaryStore.checkFolder()` для точной папки `backups` с credentials из текущего серверного Vault и исходной привязкой `temp`. Реквизиты остаются внутри среды. Сверить действующий STAGING NORMAL, область приложения и owner-only по редактированному результату. Если такой среды нет, для нового способа понадобится отдельное решение. После P0 PASS и доказанной изоляции продолжить P1–P3 по §12 без повторного R4.

Изменений ACL, consent, Vault, конфигурации, пользовательских данных и развёртываний не было. Backup, restore, scheduler и P4/P5 не запускались. E1 остаётся HOLD.
