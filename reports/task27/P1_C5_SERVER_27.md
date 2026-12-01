# Задание №27 · P1-C5 · контрольная точка K1

Серверный результат `ac99a0cbd53cb6c1227f7d9d5344f28d7fd1ba8f`, база C4 `fd0678f895a6d0a3b9eec523f68333c17b286b16`. Ветка `feat/task27-mvp21-integration`, черновой PR №93. Источник — §8.4 и §8.5 актуального поручения. [Поручение](https://docs.google.com/document/d/1yJh3Jftb00XKFw5tu9Xz8y_tMVLVGZwxnimNgl6Wia8/edit) · [PR №93](https://github.com/luxhypnomaster/sulfi-hypnotherapy/pull/93).

## Реализация

- **ZIP.** Долговечные команды submit/status/run в PostgreSQL. Отдельная ограниченная попытка чтения открывает точный приватный объект, сверяет размер и хэш архива, ZIP CRC, хэши файлов, точные roots и замыкание зависимостей. Доказательство содержит версию объекта и идентификатор квитанции загрузки, либо точную ссылку на опубликованную историческую запись для backfill. Внутренние ссылки хранения в wire отсутствуют. ID доказательства неизменяем, указатель актуального результата обновляется отдельно.
- **Допуск публикации.** Новый или изменённый ZIP и новые ссылки на архивы требуют доказательства. Старая неизменённая часть каталога не читается. Publisher сверяет только затронутые версии приватных объектов, до четырёх параллельных проверок за волну. Курс V1 проверяет все точные зависимости от старых ZIP, курс V2 использует точные META pins. Механизмы правки метаданных C1/C2 сохраняют неизменяемую часть карточки. Старый publish не подменяет карточки V2.
- **Дедупликация.** План связан с HEAD, областью доступа, проверенным SQL-пользователем, установкой и поколениями их полномочий. Реестр привязывает SHA-256, размер и MIME к проверенной версии единственного канонического объекта в существующем `published_media`. Для только недостающих файлов формируется точный допуск в существующем `package_admissions`. Прежние `transfer/*`, `package_media`, resume, private ranges и package receipt используются дальше. План со всеми совпадающими файлами возвращает `transfer:null`, при этом сервер фиксирует точную подготовку или установку всего пакета.
- **META и курс.** Медиабайты не дублируются в ZIP нового формата. META хранит штатный manifest капсулы, точную логическую ревизию, полный closure hash, таблицу нужных файлов и ссылки зафиксированных редакций. Завершающая публикация сверяет proof/receipt и CAS HEAD в SQL. Курс состоит из упорядоченных точных pins. Старые опубликованные ZIP и исторические META-снимки, исходные логические ID, локальные установленные программы, история и сохранённые планы сессий сохраняются.
- **Резервирование.** Профиль 007 включён в существующий зашифрованный SQL+media архив. Проверяются точные FK, хэши META и ссылки активных и исторических снимков. Общий физический файл копируется только раз по SHA. Изолированное восстановление запрещает старые сессии, установки и допуски. Незавершённым ZIP-задачам после восстановления требуется новая авторизация. Drive Vault исключён из резервной копии существующим правилом.

## Контракт для подключения приложений

Все маршруты ниже — `POST /_staging/…`, JSON и обычный P22 Bearer. Область MVP `client:public`: она требует действующей SQL-сессии и не открывает права к объектам Google Drive. Для записи `OWNER` или `ADMIN`. `capabilities` и планы скачивания доступны авторизованным читателям. Объект MIME фиксируется вместе с хэшем и размером. MP3 означает `audio/mpeg`, M4A — `audio/mp4`, прежние `audio/aac`, `audio/wav`, `audio/ogg` также допускаются. Переупаковка или перекодирование байтов отсутствуют.

```json
{ "contentId": "program-x", "revisionId": "<64 hex logical root>", "sha256": "<64 hex immutable META>", "closureHash": "<64 hex exact dependency graph>" }
```

Это `pin`. `revisionId` совпадает с `roots[0].revision` из штатной канонической капсулы, а `sha256` обозначает целую неизменяемую META, отдельно от логической ревизии и хэшей файлов. Тип корня `track`, `module` или `template`. Внутри `meta` один конечный корень, оригинальный `manifest` формата `sulfi-capsule`, `schema:1`, поддерживаемая DB-схема 6–9, `files[]` с `{sha256,byteLength,mime}`. `manifest.files[]` имеет текущий формат `{path:"blobs/<sha>",sha256,bytes}`. В V2 эти пути логические. Имена, расширения и исходные массивы `records` и `dependencies` сохраняются. Редактирование опубликованного заголовка и аннотации идёт через штатный metadata CAS, exact pin при этом сохраняется.

### MASTER

| Путь | Точное тело запроса | Результат |
| --- | --- | --- |
| `content/v2/capabilities` | `{scope}` | `{capabilities:["p22.files.v2","p22.courses.v2"]}`. Вторая возможность только при включённом курсном контуре. OFF отвечает `404 NOT_FOUND`. |
| `content/v2/upload-plan` | `{scope,requestId,snapshotId,contentId,meta:{title,manifest,files}}` | План на 15 минут. `snapshotId:null` разрешён только при ещё пустом HEAD. |
| `content/v2/prepare` | `{scope,operationId,planHash,transferReceiptId}` | `{source,status:"VERIFIED",receiptId,operationId,planHash,pin,transferReceiptId}`. Проверяет полный набор, в том числе повторно используемые файлы. |
| `content/v2/publish` | `{scope,operationId,planHash,transferReceiptId,requestId,expectedRevision}` | Тот же каркас квитанции со `status:"PUBLISHED"` и `head`. Подготовка обязательна. `expectedRevision` — базовая числовая редакция каталога, `0` при пустом HEAD. |
| `course/publish-v2` | `{scope,courseId,requestId,expectedCatalogRevision,expectedCourseRevisionId,definition:{title,annotation,description,programs:[{stepId,programId,pin}]}}` | Прежний каркас course receipt `{source,receiptId,requestId,courseId,courseRevisionId,head}`. Для нового курса ожидаемая редакция курса `null`. `programId` совпадает с точным `template` root logicalId. |

Пример нового курса с двумя разными точными программами отправляет `programs:[{"stepId":"x","programId":"logical-x","pin":pinX},{"stepId":"y","programId":"logical-y","pin":pinY}]`. Курс V2 ссылается только на META V2, а курс V1 по-прежнему на точный legacy `zipSha256`. Удаление активной зависимости или её подмена на другую редакцию блокирует новый publish. Снятие такого ограничения и изменение состава курса выполняется явно, через курсную публикацию.

### CLIENT

| Путь | Точное тело запроса | Результат |
| --- | --- | --- |
| `content/v2/download-plan` | `{scope,requestId,snapshotId,pin,present:[{sha256,byteLength,mime}]}` | Допуск для текущей опубликованной точной редакции. `present` описывает локально перепроверенные байты. |
| `course/get` | `{scope,courseId}` | Прежний каркас, для нового курса `entry.course.schemaVersion:2`, списки шагов и `installations`, `nextInstallationStepId`. |
| `content/v2/course-admit` | `{scope,requestId,snapshotId,courseId,courseRevisionId,stepId,present}` | Тот же план с `{courseId,courseRevisionId,stepId,pin}`. Для следующих шагов учитывает квитанции установки предыдущих шагов. |
| `content/v2/install` | `{scope,operationId,planHash,transferReceiptId,localCommit:{pin,files,atomicCommit:true}}` | Квитанция со `status:"INSTALLED"` и `localEvidence:"client-reported-atomic-commit"`. `files` — **все** файлы `plan.meta.files` в полученном порядке, включая переиспользованные. Сервер сверяет data receipt для передаваемого поднабора. Commit SQLite на устройстве остаётся ответственностью приложения. |

Ответ планирования состоит из `{capability,operationId,direction,scope,snapshotId,expiresAt,pin,meta,missing,reused,transfer,course,planHash}`. `expiresAt` в миллисекундах Unix. В целой `meta` дополнительно возвращаются `schemaVersion`, `scope`, `contentId`, `roots`, `closureHash`. При наличии `transfer` он содержит `{operationId,direction,manifestHash,manifest}` и `snapshotId` для download. У `manifest` `schemaVersion:1`, в `files[]` только `missing` с транспортными `contentId` и `revisionId`, в download присутствует `root`. Сохранить план в существующей очереди. Не присылать `transfer/admit` повторно для server-generated `p22-v2-*`.

Для каждого файла конверт transport — `{operationId,manifestHash,contentId,revisionId}`. MASTER использует `open-upload`, `upload-offset`, `upload-chunk` (`offset`, `bytes` в base64) или существующий прямой offer, затем `commit-upload`. CLIENT вызывает `read-chunk` (`offset`, `length`) и `finish-download`. `finish-package` принимает `{operationId,manifestHash}` и даёт `receiptId` для `transferReceiptId`. Если `transfer:null`, поставить `transferReceiptId:null` и пропустить весь `transfer/*`. Закрытые файлы скачиваются через имеющийся защищённый серверный путь. План, квитанции и META не содержат Drive ID или доступа всей папки.

Для `present` CLIENT перепроверяет байты потоком и после скачивания сверяет SHA-256 и размер. На одной установке сериализовать работу по SHA внутри текущей durable очереди. Получив `V2_HEAD_CHANGED`, `V2_PLAN_EXPIRED` или `V2_STORAGE_VERSION_CHANGED`, обновить HEAD и получить новый план с новым `requestId` и повторно перепроверенными остатками. Для потери локального файла после подтверждённой установки использовать новый `requestId` и не указывать исчезнувший SHA. Та же операция с тем же payload идемпотентна. Другой payload для существующего `requestId` возвращает `IDEMPOTENCY_CONFLICT`; `V2_BLOB_LEASE_HELD` и `V2_CONCURRENT_WRITE` допускают ограниченный retry. `SESSION_REVOKED`, `SCOPE_DENIED`, `V2_PLAN_REVOKED` закрывают запрос. `transfer/cancel` отменяет план, если его пакет ещё не подтверждён. После смены аккаунта данные прежней установки в `present` не предлагать без новой явно разрешённой локальной верификации.

### Старые ZIP

- `capsules/v2/submit` принимает `{scope,requestId,operationId,item}`, где `item` — точная карточка ZIP с `contentId`, `revisionId`, `sha256`, `byteLength`, `mime`, `dependencies:[]` и `capsuleRoots`. Для нового ZIP нужен `operationId` реально завершённой загрузки владельца или администратора на том же устройстве. Для текущей исторической карточки оператор передаёт `operationId:null`. При отсутствии roots в старой карточке этот режим вычисляет их, сохраняя исходные байты.
- `capsules/v2/status` и `capsules/v2/run` принимают `{requestId}`. Wire `{requestId,state,attempts,proof,error}`. `pending` ждёт запуска, `running` занят другим обработчиком, `retry` допускает перезапуск, `verified` содержит долговечное доказательство, `rejected` отмечает детерминированную ошибку. `run` обрабатывает один ZIP и может длиться до двух минут. Потеря процесса восстанавливается после lease 180 секунд, статус `CAPSULE_JOB_INTERRUPTED`. Повтор завершившегося `run` возвращает прежний proof без чтения ZIP. Для действительно новой версии объекта нужна новая проверка.
- `proof` содержит `proofId`, `scope`, `catalogItemId`, `zipSha256`, `byteLength`, `validatorVersion`, `manifestId`, `databaseSchema`, `roots`, `closureHash`, `transferReceiptId`, `verifiedAt`. Сервер хранит привязку к приватному объекту отдельно. `catalog/publish-committed`, `course/publish` и старые transfer receipts сохраняют свои DTO и прежний путь V1. Добавление или изменение капсулы под включённым гейтом без готового доказательства выдаёт `CAPSULE_PROOF_REQUIRED`. `CAPSULE_STORAGE_BINDING_CHANGED` требует перепроверки хранения до публикации.

## Миграция, резервирование и интеграционные границы

1. `P22_CAPSULE_V2=disabled` и `P22_CAPSULE_V2_MIGRATION=disabled` — настройки по умолчанию. Изолированные SQL базы получают аддитивный `007_capsules_v2.sql` через `repository.migrate({capsulesV2:true})`. При будущем согласованном запуске миграция даёт `007` только в прежнем авторизованном migration window с явным переключателем, startup проверяет наличие схемы и сам её не меняет.
2. Сначала backfill только разрешённых текущих ZIP по прежнему HEAD, без изменения публичности, архивных ссылок и файлов. V2 включать совместно с клиентским handshake и проверкой интеграционных форматов. Уже установленное может использовать локальные данные. Для старого ZIP совместимость сохраняется. Новый V2 материал получает собственный идентификатор каталога при сохранении его логических ID, чтобы не заменить legacy слот. Метаданные курса V2 отдельны по версии схемы. Смешанный курс V1+V2 и перевыпуск legacy `catalogItemId` требуют отдельной миграции.
3. Изолированное восстановление проверяет SQL и сохранённые байты по хэшу. Для последующего подключения нового приватного физического объекта потребуется повторно сверить SHA, длину, MIME и версию и восстановить связь. Потерянный V2 объект штатно восстанавливается через новый авторизованный upload-plan, тот же exact pin сохраняется. Автоматический production rebinding архива, перепривязка новых Drive locators для всей базы и какие-либо удаления в этой точке не выполнялись.
4. Один активный SQL lease не выдаёт второй upload. При потере клиентом финального ответа новый допуск после истечения или отмены lease сначала ищет независимо проверенный объект старой попытки. Незавершённую сессию Drive, уже выданную по предыдущему транспортному контракту, нельзя отозвать SQL-командой: запоздалый PUT может оставить неприкреплённый физический объект. Он не получает публикационную квитанцию и недоступен через каталог. После K1 отдельно сверить контроль квоты, reconcile таких объектов и срок хранения планов. Передача P22 в одной принятой области доказана для завершённых загрузок и разрешённой докачки в тестах.
5. Практические лимиты C5 — 64 уникальных файла и 512 МиБ на пакет, запрос META до 2 МиБ, одна проверка ZIP в работе. Полные META в долговечных планах учитываются в текущем ограничении резервирования SQL. До развёртывания оценить объём типовых наборов и срок хранения допусков. Физические и клиентские испытания, настоящее Google/Drive, ONREZA, rollout, APK и смешивание с PR №94 — **NOT_RUN**.

## Фактические испытания

| Проверка | Статус | Доказательство |
| --- | --- | --- |
| Отказ по умолчанию, неподготовленный publish, подмена V2 через старый publisher | PASS CONTROLLED | Обычный HTTP handler, синтетические SQL-сессии. |
| Точные корни track/module/template, совместимость ZIP схем 6–9, проверка ZIP и зависимостей | PASS CONTROLLED | ZIP parser, хэш манифеста и повторный расчёт closure. |
| Потеря процесса, provider retry, ложный root, новая версия объекта, backfill, курс V1 | PASS CONTROLLED | Состояние из PostgreSQL после потери ответа, версия и байты Drive API fixture, текущий HEAD. |
| MASTER X→Y и CLIENT X→Y, общий MP3 один раз, M4A/AAC-LC, пустой missing, восстановление локальной копии | PASS CONTROLLED | Реальные байты пройдены через штатные обработчики транспорта и Drive adapter с эмуляцией ответов Google. SQL и квитанции проверены. |
| Параллельная запись, потеря receipt, истечение допуска, отзыв, stale HEAD, физическая потеря в fixture | PASS CONTROLLED | Отдельный локальный PostgreSQL 17.12 с двумя конкурентными соединениями и HTTP/PGlite сценарии. |
| Резервирование и изолированное восстановление | PASS CONTROLLED | Три уникальных зашифрованных файла, четыре ссылки META, точный pin курса, ноль активных сессий и допусков. |
| Совместимость с клиентами и настоящим Drive при включённом V2 | NOT_RUN | Требуется совместная интеграционная ревизия K1/K2. |

`shared.mp3` — 10 074 B, SHA-256 `bbe5e9557cbef19c19ecb11b96d78e30110a5bc9703d50c8df7a2d6cc0fc2a70`. `other.mp3` — 6 939 B, SHA-256 `1d1fffdc184c1de0f1ffc1e669f3ad8d9fe16f7c141750728659419daf25f667`. `recording.m4a` — 6 091 B, SHA-256 `40a3a639574be1252972c8c48c885871242d0a250e953bf41e3b7b5d7da1385e`. `ffprobe` распознал MP3 и AAC-LC. `ffmpeg` полностью декодировал все три синтетических файла без ошибок. Для X/Y измерено 17 013 B в каждую сторону против 27 087 B при пересылке аудио обоих пакетов целиком, экономия 10 074 B на направление. Суммы считают чистые байты MP3, без запросов, служебной META, заголовков и стоимости облачного тарифа.

Проверено read-only в исходниках Flutter, что экспорт M4A использует `audio/mp4` и импортёр сопоставляет `audio/mp4` расширению `.m4a`. Flutter, Android, клиентские CI, main и действующий сервер не изменялись. Серверный отчёт и тесты не заменяют проверки клиентского commit или физического аудио.

Полная серверная регрессия Node 24.19.0 дала **131 PASS, 0 FAIL, 1 SKIP**. Пропущен проверочный запуск ONREZA CLI, которому требуется `P22_NRZ_BIN`. Локальный curated build и `/healthz` прошли. Отдельная проверка двумя соединениями нативного PostgreSQL 17.12 дала PASS с одной фактической записью `audio/mpeg` в изолированном Drive fixture. `npm audit --omit=dev` обнаружил 0 известных уязвимостей в проверенном lockfile.

Воспроизводимые команды из `server/alchemist/onreza26`

```bash
node --test --test-concurrency=2 test/*.test.mjs
P22_C5_TEST_SOCKET=/dev/shm/task27-c5-pg/sock node test/manual/capsule_v2_pg17.mjs
npm audit --omit=dev
```

Вторая команда требует отдельный одноразовый локальный PostgreSQL без TCP с приватным Unix-сокетом. Она создаёт базу с уникальным именем внутри него. Настройка реального сервера не требуется.
