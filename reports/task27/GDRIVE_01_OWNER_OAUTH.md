# Согласие владельца для живого GDRIVE-01

После сообщения о готовности короткого окна выполните [шаг 7 инструкции с телефона](OWNER_OAUTH_SETUP_P22_RU.md#7-подтвердите-google-и-выберите-папку). Web OAuth-реквизиты и ключ Google Picker уже переданы в конфигурацию существующего P22 STAGING. Сервер сам обменивает код на токены и сохраняет refresh token в зашифрованном SQL-хранилище. В браузере потребуется подтвердить `drive.file` под аккаунтом владельца и выбрать существующую закрытую папку `90_Техническое/temp`.

Пока проект Google работает в Testing, выданный refresh token действует до семи дней. Переход к постоянному режиму отложен до готовности Branding.

После сохранения согласия агент закрывает окно и проверяет прямую передачу на новых синтетических объектах. Проверяются resumable upload, независимый receipt, redirects, Range, resume, SHA-256 и снятие временного доступа. Закрытый контент использует защищённый резервный транспорт, пока прямой защищённый вариант не подтверждён.

[Google OAuth offline access](https://developers.google.com/identity/protocols/oauth2/web-server#offline) · [Google Picker](https://developers.google.com/workspace/drive/picker/guides/overview)
