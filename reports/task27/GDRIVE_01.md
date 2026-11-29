# GDRIVE-01 · PARTIAL

Закрытый шлюз Drive реализован в server/alchemist/onreza26/adapters/drive_binary.mjs. OAuth access token, URL докачки и Drive ID остаются на сервере. Подключённой к Compute передачи пока нет.

- Проверка metadata требует единственного ожидаемого владельца, отсутствие sharing и корзины, ожидаемый parent, размер, MIME и SHA-256. Предварительно выделенный Drive ID позволяет перепроверить результат после потери последнего ответа.
- Запись идёт частями до 256 КиБ. Перед подключением HTTP каждая операция должна быть связана с проверенным principal, неизменяемым манифестом и направлением. Для итогового receipt нужен readback. Для установки получатель сверяет SHA-256 целого файла.
- В трёх тестах с локальным обработчиком проверены потеря receipt после записи, докачка, чужой URL, изменение ACL, чужой parent, checksum mismatch и некорректный Content-Range.
- Авторизованный Drive-коннектор обслуживает отчёты. Из него нельзя подтвердить выдачу offline grant для Compute, применимость к папке drive.file, состояние OAuth consent или автоматическое обновление токена. Google ID token авторизует пользователя в P22. Для Drive нужен отдельный access token.

Для GDRIVE-01 потребуется отдельно согласовать минимальный серверный OAuth grant проектному аккаунту и одной закрытой синтетической папке. Проверить 403 к соседней папке, refresh, отзыв токена, запись и чтение, SHA-256 и восстановление receipt. Начинать с серверного gateway. Прямой скачиваемый объект требует самостоятельной проверки и разрешения на целевой тестовый ACL.

[Drive OAuth scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth) · [Drive resumable uploads](https://developers.google.com/workspace/drive/api/guides/manage-uploads) · [Drive file metadata](https://developers.google.com/workspace/drive/api/reference/rest/v3/files)
