# №27 · GDRIVE-01 · PARTIAL

Официальный checkpoint 47c2ecf. Реализация прямого пути в 386ddff. Рабочая ветка feat/task27-p22-integration, PR78.

## Живые наблюдения

- В действующем закрытом хранилище подтверждена цепочка «Хранилище Сервера Проекта Алхимик / 90_Техническое / temp». Разделы переиспользованы без создания папок и без изменений существующих материалов, ACL или GAS6.
- Новый безличный тестовый WAV P22-GDRIVE01-synthetic-6f2dcc9.wav прочитан через авторизованный Drive-канал. Совпали 600 044 байта и SHA-256 698a84727536385c07594c81a8501762d006bc9c61c65c54f40241ec1dfe3d89. Readback ACL подтвердил только владельца. Это проверка реального объекта и байтов, а не прямой передачи из приложения.
- Запрос Range без авторизации к браузерным адресам Drive перенаправился на accounts.google.com и вернул HTML входа. Запрос к files.get alt=media вернул 403. Закрытые файлы направляются в защищённый fallback. Для опубликованного объекта с публичной ссылкой нужны отдельные 206/Content-Range и readback после отзыва ACL.
- Текущий Drive-коннектор загружает файл и читает его, но не выдаёт OAuth Compute, provider upload session или ACL типа anyone. Для этого файла публичный доступ не открывался. Живые bearer-free upload session, публичный скачиваемый диапазон, докачка, и отзыв публичного тестового ACL остаются BLOCKED. Наблюдения по закрытому объекту не подтверждают индивидуально ограниченную временную ссылку.

## Транспорт и совместимость

| Проверка | Статус | Что подтверждено |
| --- | --- | --- |
| Прямая загрузка в Drive | CONTROLLED PASS | Токен Google остаётся на сервере. URL одной resumable session, 308, контроль подтверждённой позиции и возобновление после потери ответа. Завершение требует media.commitUpload. Серверный адаптер отдельно сверяет ожидаемые fileId, folder, MIME, размер и SHA-256. |
| Прямое скачивание | CONTROLLED PASS | Grant сверяется с редакцией, SHA, размером и коротким сроком. Перенаправления только на разрешённые Google Drive адреса того же file ID. Разрешённые байты записываются в прежний журнал, целый SHA проверяется перед квитанцией. При закрытом/неподдерживаемом URL используется прежний защищённый downloadChunk. |
| Временная ссылка для закрытого материала | UNVERIFIED | Обычный webContentLink требует право чтения. expirationTime у ACL ограничен разрешениями user/group. Документированный files.download возвращает downloadUri, а 24 часа относятся к operation. Подготовленная проба проверяет немедленный Range и байты без общего credential. Срок самого URI, поведение при отзыве, полная докачка и возможные redirects требуют отдельных живых замеров. До доказательства сохраняется защищённый fallback. |
| Активация | BLOCKED LIVE | SULFI_P22_DIRECT_DRIVE выключен по умолчанию. Настоящий серверный package admission, OAuth refresh, выдача grant через принадлежащую операции SQL запись и end-to-end background transport ещё не включены. |

Оба пути используют один существующий AlchemistWorkQueue и прежние записи восстановления. Неизменяемые редакции, хеш-дедупликация и транзакционный импорт остаются в текущих механизмах. Серверное право отмены на конкретный пакет должно независимо проверяться при выдаче и commit. Нельзя обещать, что серверный срок автоматически прекращает принятие байтов по ранее выданному provider URL. Изолированный синтетический probe в server/alchemist/onreza26/research/drive27.mjs сохраняет только безопасные результаты. По умолчанию он выключен. При активации разрешение выдаётся только новому выделенному тестовому ID, затем удаляется и проверяется в closure.

Отдельная локальная интеграция Flutter с настоящим loopback HTTP-обработчиком Compute и PostgreSQL PGlite подтвердила wire SQL, проверку HEAD/снимка, отсутствие повторной загрузки при одинаковой версии, чтение offline из SQLite и отказ другому аккаунту. Этим не включён runtime в APK.

Источники: [OAuth scope Drive](https://developers.google.com/workspace/drive/api/guides/api-specific-auth) · [Скачивание и Range](https://developers.google.com/workspace/drive/api/guides/manage-downloads) · [Resumable upload](https://developers.google.com/workspace/drive/api/guides/manage-uploads) · [Drive permissions](https://developers.google.com/workspace/drive/api/reference/rest/v3/permissions) · [files.download](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/download)

## Регрессия и воспроизведение

- Flutter — 584 PASS, 2 SKIP после устранения ENOSPC. Адресно 11 PASS, включая оба прямых транспорта и прежние возобновляемые очереди.
- Node ONREZA — 91 PASS, 1 SKIP. Адресно 6 PASS для Drive, ACL и отдельного OAuth refresh. Анализатор Flutter без замечаний.
- Отдельный flutter test test_driver/task27_catalog_wire_test.dart — 1 PASS с фактическим TCP loopback и PGlite. Нативный запуск и внешние реальные Google-аккаунты не проверялись.
- Probe server/alchemist/onreza26/research/drive27.mjs — синтаксис прошёл, без флага возвращается PROBE_DISABLED. Живой запуск ждёт scoped credentials.
- Начальный параллельный прогон остановился из-за ENOSPC. После освобождения 1,7 ГиБ воспроизводимых Gradle transforms полный прогон прошёл. APK и данные сохранены.
