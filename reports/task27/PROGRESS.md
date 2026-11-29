# №27 · контрольная точка Б в работе

База `a4047dfe732b443d1230a6411f36bc010c00c2d4`, контрольная точка А `0f84b3e3d1887a8b69f973ada90a446d6f858601`. Рабочая ветка `feat/task27-p22-integration`. Изолированная среда использует Git checkout в /dev/shm из-за 3.7 МБ свободного места на постоянном разделе. Полностью восстановить работу можно из remote branch. Исходный исполнительный ZIP повторно получать только при утрате локальной копии; проверить SHA из AUDIT_A.md и использовать прежние результаты.

Добавлены SQL HEAD/snapshot в существующий Compute, read-only внутри текущей session/role authority. POST `/_staging/catalog/sql-head` не пересекается с прежним edge rule на `/_staging/catalog/head`. Вход `{scope}`, результат `{source:"authoritative-sql",head}`. Снимок `/_staging/catalog/snapshot`, вход `{scope,snapshotId}`, результат `{snapshot}`. Scope фиксирован client:public. Проверяется текущая сессия, связь HEAD со снимком и canonical hash. Запрос устаревшего snapshot ID получает 409. Эти маршруты пока в существующем synthetic readiness gate, клиентское подключение и адаптация к общему P22 wire впереди.

VersionedPublicHead использует provider-shaped list/get/set с ограниченной пагинацией, HMAC, числовой ревизией, фиксированным публичным scope и set без TTL. SQL coalescing читает текущую committed редакцию, подтверждение старой записи не закрывает новую. Реконструкция/cleanup при неполном обходе не запускаются. Native binding в №27 не подключён. Для активации нужно сериализовать запись идентичной SQL-ревизии, подключить реальный runtime и проверить retention/cleanup и fallback. Общий сборщик проекта и №26-Б сохранены.

В SQLite content cache исправлена гонка одного revision с разными hash при двух конкурентных refresh. Conflict при commit сохраняет проверенный current. Отдельный ratings high-water и реальные перезапуски относятся к последующим проверкам.

Проверки:
- А: Node sandbox 17 PASS. Read-only preflight живого ONREZA PASS в границах идентичности и состояния.
- Б: npm test 78 PASS, 1 SKIP официальной CLI-проверки. После уточнения маршрута и coalescing 5 адресных Node PASS, включая build packaging. PostgreSQL — локальный PGlite. KV — controlled binding.
- Flutter pub get offline PASS. Targeted 14 PASS. Тест гонки RED → GREEN. Адресный анализ Flutter без замечаний.
- Прежний archived Actions run 45103325755 возвращает пустой список artifacts. Подтверждённые исторические метаданные сохранены. Зафиксировать, где получить оригинальную APK29 по утверждённому хешу для native upgrade.
- Main-only signer workflow №25 фиксирует source 737ea74, versionCode29, legacy endpoint и выключенный P22. Нужен отдельный защищённый путь №27: unsigned build без секретов, отдельная проверка provenance, data-only signing прежним ключом, independent verify. Workflow №25 и main не изменены.

Остаток Б: live wiring, защищённая миграция SQL и readback, Google IAM/installation block, GDRIVE-01 либо защищённый gateway, закрытый backup/restore, backend endpoints для полного курса и передачи. После этого В, Г и Д. Полнота точного action/route mapping, E1, APK и upgrade остаются открыты. Непрерывный no-wake и биллинг отложены по согласованному §17.

В этом цикле были только read-only ONREZA запросы. Развёртывание и signed APK №27 пока не проведены. Production GAS6, main, ACL, OAuth, signing и пользовательские данные сохранены.

## Б · PostgreSQL authority для installationId

Добавочная миграция `003_installation_authority.sql` выполняется явно в одной транзакции с 001. Существующие сессии получают generation 0. После смены поколения старый токен не возвращает доступ даже при разблокировке. Обновление роли и регистрация другой установки не меняют запись блокировки. SQL проверяет блокировку при restore и проверяет generation при current session lookup. Команда администратора ещё не открыта. Тест устанавливает блокировку прямой SQL-фикстурой на синтетической БД. Это доказательство проверки состояния, без приёмки owner action, Google или Android.

Служебный read-back исторического Actions артефакта APK29: список пуст. Файлы с точными именами APK29 и название исходного quarantine также не найдены в доступной области Drive. Перед Д нужен оригинальный установщик со совпадающим SHA или безопасный экспорт с изолированного Android по отдельно согласованной процедуре.

План восстановления при последующем включении SQL security: сохранить pre-migration backup и проверить отдельно. Схема добавочная. После первого реального изменения installation generation откат к коду, который игнорирует запись блокировки, небезопасен. При сбое закрывать сетевые маршруты и исправлять вперёд с сохранением поколений, записей аудита и SQL ревизий; не восстанавливать старый допуск.

Повторная серверная регрессия после изменения SQL authority: 80 PASS, 1 SKIP provider CLI. Отдельный адресный тест миграции существующей сессии PASS. Оба лога приложены. Входные документы и принятые эксперименты №26-Б повторять не требуется.
