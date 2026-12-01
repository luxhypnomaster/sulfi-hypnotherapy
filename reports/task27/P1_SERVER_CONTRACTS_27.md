# Задание №27 · P1-C1/P1-C2 · серверный контракт к ревизии K1

## Точка разделения

PR №93, ветка `feat/task27-mvp21-integration`. База `e514a362ca7ed523697b2a1822f5cf9d2c93e2c5`. До начала P1 рабочее дерево и удалённая ветка совпадали с S0. Клиентских изменений после S0 было **0**. Параллельная ветка ChatGPT остаётся отдельной. [Оперативное распределение работы, раздел 8](https://docs.google.com/document/d/1yJh3Jftb00XKFw5tu9Xz8y_tMVLVGZwxnimNgl6Wia8/edit)

Результат **CONTROLLED PASS** для описанного серверного контура. P2 и действующее развёртывание в эту проверку не входят.

## Общие правила новых API

- POST `/_staging/…`. Существующие заголовки `Authorization: Bearer <P22 session token>` и `Content-Type: application/json`. Текущая сессия, пользователь, установка и поколение полномочий проверяются в PostgreSQL. `scope` должен быть `client:public`. Публикация курса и массовая правка доступны OWNER/ADMIN. CLIENT может читать и устанавливать актуальные общедоступные курсы.
- Идентификаторы `courseId`, `programId`, `stepId`, `catalogItemId`, `requestId` — 1–128 ASCII символов из `[A-Za-z0-9_-]`. SHA-256 — 64 строчных hex-символа. `snapshotId` — `sha256-` и SHA-256. `Head` — существующий `{scope,catalogRevision,snapshotId,snapshotHash,schemaVersion,createdAt}`.
- Ошибка: HTTP c JSON `{error:"КОД"}`, без доверия к роли, указанной в запросе. `AUTH_REQUIRED` (401) означает нет действительного bearer. `SESSION_REVOKED`, `SCOPE_DENIED`, `PUBLISH_DENIED` (403) означают отказ в доступе. `BODY_TOO_LARGE` (413) означает превышение предела запроса.
- Миграций и новых таблиц нет. Используются `001`, `003`, `005`, `006` из существующего package media, `heads`, `snapshots`, `outbox`, `receipts` и существующий журнал передачи. Включение курса в будущем требует `P22_COURSES=enabled` поверх настроенного package media. По умолчанию курс выключен. Массовые маршруты размещены под существующим условием package media, как одиночные.
- Контракты `admin/overview`, `admin/backup/*`, `catalog/metadata-preview` и `catalog/metadata-apply` совместимы с S0. Для одиночной и массовой правки используется прежний расчёт `metadataRevisionId`. Правки общей передачи только добавляют правила для новых course META и зарезервированных идентификаторов `p22-course-…`.

## P1-C1 · курс, точная программа, локальная установка

### `course/publish`

Входной объект:

```text
{
  scope, courseId, requestId,
  expectedCatalogRevision: integer,
  expectedCourseRevisionId: SHA256 | null,
  definition: {
    title: string, annotation: string, description: string,
    programs: [{stepId, programId, programRevisionId, catalogItemId, zipSha256}]
  }
}
```

Первый выпуск использует `expectedCourseRevisionId: null`. У следующего выпуска должна совпасть текущая редакция курса. Оба выпуска требуют актуального `expectedCatalogRevision` из SQL HEAD. В курсе 1–200 упорядоченных программ, ID шагов и логические ID программ уникальны в пределах курса. Название, аннотация и описание ограничены 160, 400 и 2000 единицами UTF-16. Предел запроса 160 КиБ.

Каждый шаг сопоставляется с актуальной публичной карточкой `catalogItemId` и её точной ZIP-редакцией `zipSha256`. Карточка должна иметь ровно один проверяемый корень выбора `capsuleRoots[0]` типа `template`. `logicalId` корня равен `programId`, его `revision` и `digest` равны `programRevisionId`. Для новой карточки нужен существующий коммит передачи по правилам `catalog/publish-committed`. Публикация курса записывает одни метаданные и связи. Она не читает и не перезаписывает ZIP.

Ответ `{source:"authoritative-sql", receiptId, requestId, courseId, courseRevisionId, head}`. Один commit сохраняет новый снимок каталога, HEAD, outbox и квитанцию. Одинаковое содержимое подтверждается текущей редакцией. Для нового содержимого `revisionId` вычисляется по ID курса, хэшу содержимого и номеру выпуска каталога. Повтор с тем же `requestId` возвращает исходную квитанцию, подмена запроса получает `IDEMPOTENCY_CONFLICT` (409). Изменение прежних курсов также сохранит их четыре поля метаданных публичной карточки и пересчитает привязанный к новой редакции `metadataRevisionId`.

Изменения состава, порядка, названия, описания и аннотации передаются через этот маршрут. Прежняя публикация снимка может переносить готовую запись курса без изменений или исключить её при отзыве. Попытка вписать или изменить курс в обход маршрута получает `COURSE_PUBLICATION_REQUIRED` (409). При наличии зависимой карточки с точной ссылкой на старую редакцию курс не перезаписывается, пока зависимость не устранена по действующему контракту.

### `course/get`

Вход `{scope,courseId}`. Возвращает `{source:"authoritative-sql",head,entry,installations,nextInstallationStepId}`.

- `entry` имеет поля `contentId`, `revisionId`, `sha256`, `title`, `dependencies`, `course` и ранее записанные поля метаданных карточки. `contentId = courseId`, `course = {schemaVersion:1,...definition}`. `sha256 = canonicalDigest({courseId,course})`. `dependencies` — упорядоченный массив точных ссылок `{contentId:catalogItemId,revisionId:zipSha256,sha256:zipSha256}`. У META курса нет `mime`, `byteLength` или `capsuleRoots`. Запись также есть в обычном актуальном `catalog/snapshot`.
- `installations` — упорядоченный массив `{stepId,receipt}`, `receipt` может быть `null`. `nextInstallationStepId` — первый шаг без квитанции установки для текущего аккаунта, установки и поколения полномочий, либо `null`. Это серверный след установки, наличие фактических файлов нужно сверять локально.
- Для отозванного или отсутствующего в публичном HEAD курса — `COURSE_NOT_AVAILABLE` (404). Публичные исторические снимки новый маршрут не открывает.

### `course/admit`

Вход `{scope,courseId,courseRevisionId,snapshotId,stepId,reuseInstalled}`. `reuseInstalled` — boolean. Сервер сверяет HEAD, точную редакцию курса и шаг. При отсутствии подтверждённой установки любого предыдущего шага возвращает `COURSE_PREVIOUS_INSTALL_REQUIRED` (409). Это порядок допуска установки. Порядок прохождения сессий на устройстве остаётся частью P2.

- При `reuseInstalled:true` и существующей точной квитанции возвращает `{state:"installed",receipt}`. Клиент проверяет свой локальный файл и точный root. При утрате файла можно запросить тот же шаг с `reuseInstalled:false`.
- Для передачи возвращает `{state:"transfer",command,admission}`. `command` пригодна для существующей очереди: `{operationId,direction:"download",snapshotId,manifestHash,manifest:{schemaVersion:1,root,files}}`. В `root` точная карточка программы, в `files` единственный ZIP с хэшем, MIME и размером. `admission` — прежний результат `transfer/admit` с состоянием и сроком допуска.
- `operationId` один для того же точного манифеста на том же HEAD у текущей установки, в том числе для A в курсах X и Y. Передачу можно дочитать штатными маршрутами `transfer/*`. Прямое создание зарезервированного course operation или одного общего ZIP-допуска на курс возвращает `COURSE_STEP_ADMISSION_REQUIRED` (409). Точная повторная команда для ранее выданного допуска совместима с существующим `transfer/admit`, включая существующую команду продления `renew:true`.
- Обновление HEAD оставляет прежний манифест неизменным. При `PACKAGE_SNAPSHOT_CHANGED` (409) требуется прочитать HEAD и вновь запросить допуск на актуальный точный шаг. Правила ACL, диапазонов и прежний gateway остаются в существующем механизме передачи.

### `course/install`

Вызывать после проверки SHA ZIP и локального коммита выбранной программы. Вход:

```text
{
  scope, courseId, courseRevisionId, stepId, requestId,
  operationId, manifestHash, transferReceiptId,
  localCommit: {programId, programRevisionId, zipSha256}
}
```

Проверяются законченная серверная квитанция `transfer/finish-package`, точный допуск, SHA/манифест, выбранный шаг, текущая сессия и неизменившиеся версия роли и поколение установки. Завершившаяся передача остаётся доказательством после истечения срока её байтового допуска. Изменение или отзыв курса требуют повторной сверки. Ошибки `COURSE_DOWNLOAD_RECEIPT_REQUIRED` и `COURSE_INSTALL_EVIDENCE_MISMATCH` — HTTP 409.

Ответ:

```text
{
  source: "authoritative-sql", status: "CONFIRMED",
  receiptId, installedAt, transferReceiptId,
  program: {programId, programRevisionId, catalogItemId, zipSha256},
  localEvidence: "client-reported-commit"
}
```

Ответ подтверждает, что сервер сверил завершённую доставку и принял совпадающее заявление клиента о локальном коммите. Проверка SQLite и файлов выполняется приложением на P2, удалённой аттестации хранилища нет. Повтор сохраняет прежнюю квитанцию. Одна установка точной программы учитывается для других курсов на той же установке и в том же поколении полномочий. Чужая установка, отмена передачи и смена полномочий не дают повторно использовать прежний допуск. `requestId` сохраняется для повторов после потери ответа.

Другие ошибки курса: `COURSE_REQUEST_INVALID`, `COURSE_DEFINITION_INVALID`, `COURSE_STEP_INVALID` (422), `COURSE_CATALOG_UNAVAILABLE`, `COURSE_STEP_NOT_FOUND` (404), `COURSE_PROGRAM_NOT_CURRENT`, `COURSE_REVISION_CHANGED`, `COURSE_ID_ALREADY_USED`, `COURSE_DEPENDENT_REFERENCE`, `REVISION_CONFLICT`, `COURSE_CONCURRENT_WRITE` (409).

## P1-C2 · атомарная массовая правка

### `catalog/metadata-batch-preview`

Пример тела запроса. Для редактируемой карточки с имеющимися метаданными передаётся её текущий `metadataRevisionId`.

```json
{
  "scope": "client:public",
  "expectedCatalogRevision": 12,
  "targets": [
    {
      "contentId": "catalog-a",
      "revisionId": "release-a",
      "expectedMetadataRevisionId": null,
      "metadata": {
        "authorDisplayName": "Автор А",
        "categoryIds": ["training"],
        "tags": ["фокус"],
        "language": "ru"
      }
    },
    {
      "contentId": "catalog-b",
      "revisionId": "release-b",
      "expectedMetadataRevisionId": null,
      "metadata": {
        "authorDisplayName": "Автор Б",
        "categoryIds": ["training"],
        "tags": [],
        "language": null
      }
    }
  ]
}
```

1–20 уникальных `contentId`. Полный набор четырёх полей по каждой карточке, те же ограничения и семантика, что у одиночной правки. При редактировании отдельных полей клиент сохраняет текущие значения остальных в запросе. Предел запроса 256 КиБ. Сервер разрешает каждый ID, точную ревизию и текущее состояние метаданных по SQL снимку. Предпросмотр каталог не обновляет.

Ответ `{source:"authoritative-sql",previewId,preview:{scope,snapshotId,expectedCatalogRevision,targets}}`. Каждый элемент `targets` — исходная цель с вычисленными `sha256`, `metadataRevisionId` и `changed`. Цели возвращаются отсортированными по ASCII `contentId`. Подпись предпросмотра привязана к этому точному набору, участнику, установке, версии полномочий и снимку.

### `catalog/metadata-batch-apply`

Передать то же тело и два дополнительных поля `requestId` и `previewId`. Повтор может менять порядок массива целей. Добавление или удаление цели, изменение любого значения или подстановка предпросмотра другой установки сделают подпись непригодной. Клиент сохраняет точное тело с `requestId` перед отправкой.

Ответ `{source:"authoritative-sql",receiptId,requestId,head,targets}`. Проекция каждой цели совпадает с предпросмотром. При реальных изменениях коммит один для всего пакета: новый HEAD, snapshot, outbox, квитанция. Если все цели без изменений, записывается квитанция на прежний HEAD. Сбой до commit сохраняет старый снимок полностью. Потеря ответа после commit разрешается точным повтором: та же квитанция, без новой публикации. При другом теле и том же `requestId` — `IDEMPOTENCY_CONFLICT` (409).

Ошибки: `INVALID_METADATA_BATCH`, `INVALID_METADATA_EDIT`, `INVALID_CATALOG_METADATA`, `DUPLICATE_METADATA_TARGET` (422), `REVISION_CONFLICT`, `CATALOG_REVISION_NOT_CURRENT`, `METADATA_REVISION_CONFLICT`, `METADATA_PREVIEW_CHANGED`, `METADATA_BATCH_CONCURRENT_WRITE` (409). В случае 409 от CAS клиент перечитывает актуальный снимок и повторяет предпросмотр для всего набора. Прогон одиночных запросов не требуется.

## Открыто перед следующим этапом

- Граф P1 связывает курс с опубликованными точными капсулами. Два курса не получают копию одной общей программы. Выделение одинаковых внутренних треков из двух **разных** уже запечатанных ZIP потребует согласованного формата содержимого. P1 сохраняет существующий формат. Доказательство связывания серверной записи с реальным содержимым ZIP до публикации остаётся отдельной зависимостью существующего publisher/проверки капсулы.
- В P2 приложения подключают тип META, логический ID программы и ZIP-редакцию, локальную установку и клиентскую проверку файлов, восстановление очереди, офлайн-прохождение в порядке курса и неизменность активной сессии. Пакеты, завершённые по прежнему wire без квитанции установки P1, требуют обычной текущей сверки.
- Массовая правка поддерживает четыре поля согласованного одиночного контракта. Структура курса, публикация, отзыв, вложенные категории и произвольные поля не являются этой операцией. Правила существующей taxonomy не расширены.
- Живой ONREZA, Drive, реальная Android-приёмка и E1 в P1 не запускались. Изменение общего объёма назначения принадлежит контрольной ревизии K1. P2, merge и релиз ожидают команды после неё.

## Доказательства и контрольный SHA

Серверный результат `0957e064e43c4a1bfb74bd11c75212f61536c0da`. Первый коммит C1 — `b02a56e2ec3ecb805f37538ea89575f0a32e716d`. Точка S0 входит в ancestry обоих коммитов.

Адресный итог на Node v24.19.0 — **18 PASS, 0 FAIL, 0 SKIP**, 46,7 с. HTTP и PostgreSQL проверены локально с PGlite и синтетическими аккаунтами. Тест воссоздаёт доставку через заглушку закрытого Drive. Сбой до commit и потеря ответа после commit проверены через инъекции исключений в реальный транзакционный код.

```bash
node --test server/alchemist/onreza26/test/{course_p1,catalog_metadata_batch_p1,catalog_metadata27,package_admission27,package_media27,head27,backup27,staging_admin27,build}.test.mjs
```

- COURSE REQ-001/002/015/016, G27-01/05. X=[A,B,C] и Y=[A,D], одна передача A, точный манифест, отказ пропуска, чужой установки и неверного хэша. Вызов установки после истечения допуска при завершённой доставке. Прежняя квитанция после потери ответа. Обновление X до 4 программ сохраняет точную установку A, Y сохраняет свой состав. Отзыв курса и сессии проверены.
- CAT REQ-026 и P1-C2. Одинаковая подпись для перестановки целей, защита от подмены набора и чужого предпросмотра, конфликт ревизии отдельной карточки и HEAD. При сбое до outbox откатились все изменения. При потерянном ответе проверена единственная квитанция и один новый HEAD. Выборочная правка курса и программы сохраняет состав, SHA и квитанции установки.
- Регрессия общей области. Одиночная правка метаданных, текущие защищённые transfer, HEAD, блокировка установки, резервирование и локальная упаковка прошли адресные проверки.

Изменённые серверные файлы от S0:

| Файлы | Назначение |
|---|---|
| `adapters/course.mjs`, `core/course.mjs` | Курс, публикация, чтение, точный допуск и квитанция |
| `adapters/catalog_metadata_batch.mjs`, `core/catalog_metadata.mjs` | Массовая правка и совместимый расчёт ревизии четырёх полей |
| `adapters/package_admission.mjs`, `adapters/package_media.mjs`, `core/package_manifest.mjs` | Переиспользование общего допуска и квитанции, защита зарезервированного ID |
| `adapters/postgres.mjs`, `compute.mjs`, `environment.example` | Снимок, защищённые маршруты и флаг курсов |
| `test/course_p1.test.mjs`, `test/catalog_metadata_batch_p1.test.mjs` | Два новых сквозных сценария в выбранном наборе из 18 тестов |

Git diff от S0 по Flutter, Android, зависимостям, клиентским workflows и существующему admin/backup API пуст. Следующая точка — ревизия K1 двух веток. Серверный SHA выше закреплён для неё.

[Черновой PR №93](https://github.com/luxhypnomaster/sulfi-hypnotherapy/pull/93) · [Папка отчётов №27](https://drive.google.com/drive/folders/1sVjRqzqBpSx9Tb45I9CC7gpivbpXDevA)
