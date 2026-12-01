# Задание №27 · PARTIAL

Ветка feat/task27-p22-integration, открытый draft PR78. Проверенный исходник a8ac09d925a62e6abb8dc00380999fcd7dfe46d1. База a4047dfe732b443d1230a6411f36bc010c00c2d4. Защищённая main наблюдалась на ef32862e07f5da07b610d29c721677b27ce1704e.

На действующем ONREZA Hobby STAGING проверены миграции PostgreSQL, запись и чтение синтетического снимка, идемпотентный receipt и два отказа чужому CLIENT. После окна сервер подтвердил закрытие HTTP 403 и SQL stopped. Deploy pin 82ee1eeaeb5f70e4e94ccd76c1b7678e0645a60b относится к проверочному серверному комплекту, а не к полной интеграции Android. Политика и закрытый паспорт описаны в DEPLOYMENT_RECOVERY.md.

В приложениях проверены сохранение позиции курса, защита от старой ревизии, отзыв доступа, авторский и читательский дневник, блокировка позднего ответа прошлой Google-сессии и точная отдельная иконка CLIENT. Локальные SQLite regression fixtures сохранили аудио, пользовательские объекты и очередь. Итоговые проверки: Flutter 581 PASS / 2 SKIP, ONREZA Node 88 PASS / 1 SKIP и серверная регрессия 79 PASS. Анализатор без замечаний.

Обе Android версии 0.4.22+30 собраны без подписи в режиме smoke на 47f14c1a83e1b724ef248afaeed71086794d36a0. Версии, оба package ID, ресурсы и SHA-256 проверены внутри реальных файлов. Подключённой подписанной пары нет. Владелец отложил физическое обновление в №28.

Блокирующие выпуск пункты: интеграция сетевого контракта обоих APK с P22, доступ Compute к закрытому Drive, допуск неизменяемого пакета и четыре направления передачи, установка и playback, backup/restore, E1 и доверенная подпись. Серверный runtime для реальных Google-учёток выключен. Комплект и полный остаток в TESTS.md, ISSUES.md и GATE_MATRIX.csv. GAS6, production, main, OAuth, ACL и ключ подписи в этом цикле не изменялись.

[Draft PR №78](https://github.com/luxhypnomaster/sulfi-hypnotherapy/pull/78) · [Отчёты на Google Drive](https://drive.google.com/drive/folders/1sVjRqzqBpSx9Tb45I9CC7gpivbpXDevA)
