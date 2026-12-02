# №25 — текущий итог кандидата29

- [x] Frozen source737ea741,574Flutter/2SKIP/114Node,source335/native31pins; текущиеQAtools76PASS.
- [x] Две реальные APK29, прежняя подпись/IDs, independentSHA/aapt/apksigner/config/content scans.
- [x] Полные native update/cold/data scopes:CLIENT14(15PASS),MASTER14/15(17PASS).
- [x] QA reader→author observer исправлен и nativeGREEN подтверждён; appBack не изменялся.
- [x] Последний AOSP35/36 trial завершён:CLIENT old28 QEMUSIGSEGV,36/deliverySKIPPED; no blind reruns.
- [ ] BLOCKED: стабильная isolated native среда иполный4scope gate35/36; не выдавать APK доPASS.
- [ ] Owner installed-version readback/отдельное phoneQAсогласие/два реальных Google-пользователя.
- [ ] Исторический24→25UNKNOWN,Diary17productionpatch и22/23livegaps остаются открытыми.

# №25 — интеграция (отдельная ветка, без merge/deploy)

- [x] Проверить 11 файлов официального пакета, манифест и 55 критериев; ancestry PR51→52→54→55→56.
- [x] Добавить сквозную локальную проверку программы MASTER→CLIENT, трёх файлов, истории, холодного открытия и ручной паузы очереди.
- [x] Проверить доступный candidate backend при выключенных флагах обеих редакций.
- [x] Read-only source gate: неизменность всех runtime/native/signing/production источников, отказ при подмене и symlink.
- [ ] Подтверждённая защищённая signing job для актуального immutable SHA и Android normal-update на синтетических native-данных.
- [ ] Независимая проверка реально собранных APK, затем отдельная приёмка владельцем. Пока выдача запрещена.

# №19 — только G0–G1

- [x] Проверены SHA/CRC/manifest6файлов, actualGit/APK28provenance; отдельный worktree/ветка от363a024.
- [x] Read-only source audit и401/sameID controlled reproduction; phone trigger UNKNOWN.
- [x] OfficialPKCE/native comparison, isolateddefaultOFF nativebroker, protectedpersistence/refresh/owner/epoch gates.
- [x] 493Flutter(2SKIP), targeted5, JVM28, Node47+24, analyze и AndroidSDK36typecompile PASS.
- [ ] Supabase staging config/liveGoogle/15–30–60мин/двеPHONE — OWNER_SETUP.
- [ ] Android runtime/Keystore/packaging: hostedrunnerblockedbilling; localdaemonloss/OOMobserved; APK19невыдавать.
- [ ] G2–G7: DEFERRED_NOT_AUTHORIZED, нет миграции/bridge/billing/Storage/productiondeploy.

# №18 — P0: полноценная фоновая передача MASTER и CLIENT

[ТЗ](docs/task18/TASK_RU.md) · [Контрольная точка](reports/task18/PROGRESS.md). Отдельная ветка feat/task18-native-background-transfer от506619a/PR48. Исторический №17 остаётся PARTIAL; владелец остановил тяжёлую физическую приёмку до готовности фона. Native JobService/dataSync + отдельный headless executor в разработке; новые APK ещё не выданы. Production GAS6, OAuth/ACL/signing/main и данные27 сохраняются. Не выдавать CODE/controlled tests за native/OWNER PASS.

# №17 — текущая корректировка

MASTER25/26→27 и CLIENT25→27: native PASS. Пара APK27 независимо скачана и проверена, готова к приёмке. [Точка продолжения](reports/task17/PROGRESS.md) · [Результат](reports/task17/RESULT_17.md). Draft PR48; main/GAS6/подпись/ACL/старые №16 сохранены. Настоящие Google и два Android NOT_RUN, №17 не закрыто.

# №16-Г — текущий приоритет

- [x] G0:7файлов/manifest/33критерия, PR45/46 ancestry, отдельная ветка.
- [x] G1 controlled: native no-delete handler, derivative-copy preflight, startup GC отключён;11storage negative/WAL/hot-journal cases; same-owner scoped alias сохранён. Полный native upgrade ещё G4.
- [x] G2 controlled: existing Google singleflight/role/transport preserved; program/module/diary text-only/CLIENT graph regression добавлен; real Google/Drive/phone NOT_RUN.
- [x] G3: пользовательские Программы, сохранены template IDs/table/wire/capsule;3new+23reused tests PASS.
- [x] G4 full verify:448Flutter/3CLIENT/46+24Node/analyze/format PASS source1190989; дальнейшие executable trees идентичны.
- [x] G4 controlled:actualUI25→26/cold/integrity/rows/mediaSHA/nativeAudio/CLIENTlabels13PASS+3appfaultPASS; pair26issuedprivateDraft/independentdownloadcertSHAconfigPASS;7Drive reports rawreadbackPASS.
- [ ] G4 owner:реальныеGoogle/Drive/два телефона/слышимость/CLIENT25update и полныйаппаратныйWALfaultmatrix —11PARTIAL,№16не закрыт.
- [ ] K-034/K-036 FUTURE ONLY: «Курс → Программа → Фаза → Модуль → Трек/Пауза». Ни курса/анкеты/подбора, ни новых экранов/редизайна в16G нет.

# №16-В P0 data preservation

Историческая постановка. В текущем №16-Г владелец исключил извлечение/recovery старых объектов; старые пункты24→candidate/forensic ниже не являются планом16G. Новый controlled gate —25→26 на UI-created тестовых данных; исторический UNKNOWN не переименован в PASS.

- [x] Зафиксировать normal update owner fact, physical bytes UNKNOWN; STOP-SHIP.
- [x] Exact APK/source/storage/Android read-only audit; отдельная hotfix-ветка012f7f69 и draft PR46.
- [x] Legacy diary scope RED→GREEN source patch без перезаписи строк/медиа; guest/CLIENT/other subject denied.
- [x] Read-only copy diagnostic, SQLite/WAL/hash/failure regressions.
- [ ] Native populated UI-created APK24→25 full dataset, реальная Google identity — см. отчёты №16-В; synthetic fixture не заменяет.
- [ ] Полная причина missing tracks+modules+drafts владельца, owner forensic acquisition и доказанное recovery — BLOCKED.
- [ ] Native24→candidate26, независимый review/snapshot/owner approval — до этого APK26 запрещена.

# №16/16-А · продолжение24

- [x] Проверить текущие отчёты без повторения C0/deploy/сервисного E2E.
- [x] Исправить Google login/logout состояние каталога и metadata происхождения в капсуле.
- [x] Сохранить localmode при восстановлении старых схем6/7/8; регрессия исправлена, target34 и full424 PASS.
- [x] Две QA APK24 sourcecbe, прежние подписи/packages, compiled config + независимые SHA/apksigner PASS.
- [x] Новая полная147матрица и10отчётов в существующей папке; originals сохранены.
- [ ] Реальные MASTER/CLIENT Google-входы, без whitelist/пароля/токена в чате.
- [ ] Реальные3трека Элмана→каталог→дневник→клиент→офлайн на2телефонах, сохранность update и времена.
- [ ] Остальные native/live PARTIAL после разблокировки OAuth; не объявлять полный PASS до приёмки.

# №16-А · текущий приоритет

- [x] Сохранить дополнение, public Web ID, packages/SHA1; не повторять C0.
- [x] Exact Web audience, единственный MASTER по verified sub; остальные CLIENT; CI identity только bootstrap/status.
- [x] Две роли в UI, смена аккаунта/выход, локальный экспорт, происхождение официальных установок, published-only ContentLink.
- [x] Локальные проверки: 422 Flutter, 42 Node; отдельные checkpoint-коммиты.
- [x] Обновить прежнее развёртывание version6/source1a0cf8e; полный ACL readback, health/private41/replay/live negatives PASS.
- [ ] Два настоящих Google-аккаунта: публикация/отказ и клиентская установка; фиктивные identity не считаются.
- [ ] Две подключённые APK после серверной приёмки и критический путь на двух телефонах.
- [x] Один signed auth-candidate23 доставлен через private GitHub draft; исходная подпись/package/compiled endpoint+WebID и независимое скачивание/SHA/apksigner PASS. Квота Actions artifacts не обходится удалением истории; APK на Drive не отправлялась.

# Задание 16 — активный этап

- [x] C0 независимый аудит и сверка20файлов/147критериев (не повторять).
- [x] Реальная проверка repository clasp OAuth из доверенного main без публикации/секретов в PR.
- [x] Разработаны GAS хранение, каталоги, дневник, медиа, точные ревизии, grants/sync/audit; Node33PASS.
- [x] Flutter автор/клиент: публикации, выборочная установка, видео, очереди, private-cache/read-state; целевые7PASS.
- [x] Flutter419/analyzer,33Node/24old backend; обе signedAPK0.4.14+22/sourcee4ed74b/CI42878716769 SUCCESS (поздние server/tool changes отдельно).
- [x] Новый private Script, полный source SHA readback, immutableversion4 и real deployment/readback metadata.
- [x] Текущая матрица147критериев и отчёты;97PASS/46PARTIAL/3BLOCKED/1NOT_RUN.
- [x] Настоящий anonymous runtime JSON health, private bootstrap41/replay и live negative checks; deploy42872816006 SUCCESS.
- [x] Real Flutter-service E2E42878030592 SUCCESS,6540746B в каждую сторону,10checkpoints; source/client SHA/resume/missing-only/receipt/metadata-only/private/withdraw/offline-copy PASS.
- [ ] Настроенный Android Google web OAuth client ID; физическая Android-приёмка остаётся NOT_RUN.

# Задание 14 · 09.11.2026 · 0.4.12+17

- [x] A/B: возврат домой из истории, семантическая подсветка и Undo; RunScreen №13 без изменений.
- [x] C: выборочный экспорт трека/модуля/шаблона через CapsuleService, перенос зависимостей без истории/дневника.
- [x] D: добавочный реестр immutable снимков, сохранение прежних определений и exact parent личной копии, защита прежних аудиобайтов.
- [x] E: настоящий локальный каталог выбранного ZIP, exact resolver, установка/отмена/проверки/rollback/retry, фильтры и existing preview.
- [x] F: чтение структурных локальных ContentLink, сохранение неизвестных полей, installed/unavailable UX; облако не изменяется.
- [ ] D/E продолжение: versioned audio reference в исполняемом snapshot и durable shared blob ownership/GC; старые удалённые байты не восстанавливаются.
- [ ] F live publication: BLOCKED до подтверждённого серверного контракта; авторский редактор ссылок — следующий этап.
- [ ] Физическая Android-приёмка обновления/SAF/фонового звука — NOT RUN, устройство недоступно.

[Отчёт](reports/task14_portable_content.md). Полная матрица 46 строк и результаты CI находятся в папке отчётов №14.

# Задание 6 · 08.11.2026 · 0.4.12+17

- [x] Актуальная основа №5, отдельная ветка/PR; успешное обновление №5 подтверждено владельцем, прежний конфликт снят с действующих дефектов.
- [x] Текст и мультимедиа конкретной истории: общий компактный диктофон, галерея, камера, просмотр, подтверждённое удаление; без регистрации голоса в библиотеке.
- [x] Добавочная схема v8, атомарные ссылки и отдельный приватный каталог, shared-file/ошибка SQLite/уборка без потери данных; снимок/fingerprint неизменяемы.
- [x] Капсула 8, совместимость 6/7, восстановление 5+ историй и вложений с прежними ID, повторный импорт без дублей.
- [x] Общий PreviewPlayer/панель и адаптер дневника, продолжение при навигации, исключение с основной сессией.
- [x] Аудит сквозных номеров, read-only диагностика количества; необязательные будущие поля STT/раздельного чтения без активных функций.
- [x] 328 Flutter-тестов и 24 Node-теста локально, анализ/формат и отдельный CLIENT; реальные Flutter-рендеры и матрица приёмки.
- [x] Локальный ARM64 APK, прежний сертификат и ID, versionCode 16→17, CRC/12 прежних assets PASS; универсальный GitHub APK и финальный CI SUCCESS, APK-only ссылка в отчёте.
- [ ] Физическая приёмка №5→№6, микрофон/камера/галерея/звук/фон/SAF/клавиатура — NOT RUN, нет устройства.
- [ ] Будущие STT, ротация дневника и Alchemica — отложены согласно ТЗ; облако не менялось.

[Подробный отчёт](reports/task6_history_multimedia_preview.md). Никаких загрузок APK на Google Drive; main/develop не изменяются.

# «Задание 3» · 0.4.9+14

- [x] Получен и прочитан правильный архив из указанной папки Google Drive, TXT и шесть изображений; текущая рабочая ветка сохранена.
- [x] Главная: жёлтый исходный знак, крупный вихрь/нити, активный/пустой запуск, компактные номер/дата и две строки темы.
- [x] Библиотека: компактная шапка/сводка, один ряд трёх групп, поиск/строки на рабочую ширину, прежние реальные действия с файлами.
- [x] Множественный фильтр с цветами/галочками без закрытия, OR без дублей, AND поиска/раздела, сброс только категорий, прокрутка и закрытие/возврат.
- [x] Повторная вставка из библиотеки в выбранную фазу/модуль, отдельный Play и возврат в редактор; изоляция до применения сохранена.
- [x] Структура: без верхнего плюса, четыре компактных закреплённых действия с добавлением фазы слева; прежние вложенность, drag и часы.
- [x] Шесть новых сценариев; все 258 Flutter- и 24 Node-теста, формат/анализ PASS, реальные рендеры трёх экранов/фильтра и дополнительных состояний.
- [x] Локальный ARM64 debug APK, версия/подпись/CRC, 11 прежних assets и один новый оригинал проверены.
- [x] Универсальный APK на GitHub и повторный CI SUCCESS; ссылка и срок хранения добавлены в отчёт.
- [ ] Приёмка на физическом Android и реальные скриншоты из установленного APK — BLOCKED, нет устройства/эмулятора.
- [ ] Постоянная подпись и согласованный перенос текущей установки — отдельная задача, ключ/applicationId здесь не меняются.

[Полный отчёт](reports/task3_home_library_structure.md). Нижний ряд из четырёх действий по новому TXT заменяет три из «Задания 2». Другие пункты общего списка не объявляются завершёнными.

# Точечная правка 0.4.8+13 · структура сессии

- [x] Только полноэкранная структура: непрерывные фуксиевые рамки фаз, светлые вложенные модули и компактные строки без отдельных карточек.
- [x] Постоянные стрелки, отдельные меню, три нижних действия и плюс добавления фазы сверху по последнему заданию.
- [x] Вставка после выбранного места, правильный родитель и порядок повторных аудио, прямые треки/паузы вперемешку с модулями.
- [x] Проверен долгий drag заголовка; целый модуль сохраняет состав, ID, длительность и исполняемый порядок.
- [x] Подтверждения удаления, изолированные правки/применение/шаблоны; модели, сервисы, SQLite v5, аудио и часы сохранены.
- [x] Пять новых сценариев; все 252 Flutter- и 24 Node-теста, анализ и формат PASS; ARM64 APK, версия/подпись/CRC и 11 прежних runtime assets PASS; универсальный GitHub APK и CI SUCCESS; реальные рендеры на тестовых данных.
- [ ] Физическая приёмка и реальный скриншот Android, обновление с личными данными, касания и TalkBack.

[Отчёт и сборка](reports/session_structure_hierarchy.md). Последнее задание заменяет прежнее требование о четырёх нижних действиях только для полноэкранной структуры.

# Уточнение 0.4.7+12 · модули и главная

- [x] Главная: «Шаблоны и модули», две вкладки, сохранены действия шаблонов.
- [x] Создание сразу открывает редактор с названием/описанием, добавлением треков/пауз и сохранением полного состава в каталог.
- [x] Отмена без пустой записи, валидация, старые пустые заготовки открываются для заполнения, ошибки SQLite допускают повтор.
- [x] Явное «Сохранить как модуль» для ранее собранного экземпляра без перезаписи исходного определения.
- [x] Главная по `2479.jpg`: декоративная шапка, левый дневник, первая строка сессии внутри рамки, компактный обзор, нижний шаблон, фиксированные запуск и навигация.
- [x] 8 новых тестов, все 247 Flutter- и 24 Node-теста, анализ/формат, локальный ARM64 APK, реальные скриншоты.
- [ ] Визуальная приёмка владельцем и физический Android: обновление, звук/микрофон/фон, вибрация и TalkBack.

[Отчёт](reports/modules_catalog_home.md). Замечание об отдельных треках/паузах отозвано; их логика сохранена.

# MVP 05.11.2026 · первая поставка 0.4.6+11

- [x] Аудит актуальной базы с рабочими локальным дневником, аудио и часами; исходное сводное ТЗ и два JPG сохранены.
- [x] Изолированный черновик структуры, явное применение/отмена и защита от устаревшей конфигурации/ошибки SQLite.
- [x] Три уровня, постоянные плюс/минус и отдельное меню, четыре фиксированных действия, суммы фаз/сессии по исходным миллисекундам.
- [x] Реальный drag всех уровней, автопрокрутка, точный родитель добавления и независимые повторные экземпляры.
- [x] Локальный редактор определения/экземпляра модуля, сохранение названия/описания/последовательности и версии определения.
- [x] Минимальные связи Home: обзор и время после применения, без автоматического запуска.
- [x] Все 239 Flutter- и 24 Node-теста, формат/анализ, ARM64 APK, 6 реальных Flutter-рендеров; подпись/CRC/версия и исходные runtime assets проверены.
- [ ] Физический Android: обновление с личными данными, касания/drag, системные панели, звук/фон/вибрация, TalkBack.
- [ ] Этап 2: библиотека/диктофон/пауза по новым модульным требованиям.
- [ ] Этап 3: поздние изменения плеера/истории; убрать prev/next из часов плеера, сохраняя прежнюю художественную композицию.
- [x] Главная по JPG и две вкладки «Шаблоны и модули» реализованы в уточнении 0.4.7+12.
- [ ] Дальнейшая полная приёмка каталога шаблонов/модулей по всем модульным требованиям этапа 4.
- [ ] Этап 5: дневник/интеграционная регрессия; реальное облако только после подтверждения endpoint и авторизации.

Подробности: [отчёт](reports/mvp_session_structure.md). Ниже сохранена история предыдущих этапов; при противоречиях действует сводное ТЗ 05.11.2026.

# Мультимедийный дневник 0.4.5+10

- [x] Отдельная ветка от актуальной работающей базы; аудит существующих моделей/SQLite/Google Drive без записей в облако.
- [x] Совместимые блоки и медиа; независимые черновики и публичный кэш; атомарный порядок, стабильные номера и даты.
- [x] Импорт реальных изображений и аудио в отдельное хранилище, отклонение видео, безопасная замена и сборка бесхозных файлов при запуске по всем ссылкам.
- [x] Редактор с автосохранением, обработкой ошибки, настоящим drag, доступными Выше/Ниже, Undo и общим предпросмотром.
- [x] Мультимедийная пагинация по реальной геометрии, Unicode, якорь чтения, целые медиа, 50+ страниц, единые зелёные/серые состояния навигации.
- [x] Отдельный плеер на существующем just_audio/audio_session: seek, позиции блоков, один трек, пауза при листании/сворачивании, запрет поверх сессии, без автоматического продолжения.
- [x] Раздельные авторский и читательский журнал, поиск/фильтр, порядок только в полном ручном списке, подтверждение удаления, стикер на кромке главной.
- [x] SQLite v4→v5 без сброса; испорченная строка не удаляется и не блокирует остальные, при повреждении сборка мусора пропускается.
- [x] 215 Flutter + 24 Node PASS, analyze/format PASS, локальный ARM64 APK и универсальный GitHub APK PASS; 7 скриншотов и 11.4 с демонстрации.
- [ ] Живая мультимедийная публикация/медиа/серверный порядок/удаление/идемпотентность: BLOCKED — нет подтверждённого deployment/OAuth/контракта. Изменений рабочего каталога и публичности не выполнялось.
- [ ] Физический Android: ощущение интерфейса, picker, звук/фокус/наушники, TalkBack, обновление с сохранением файлов.
- [ ] Художественная приёмка плотности редактора, фильтров журнала, размеров стикера и продолжений страниц по рендерам.

# Окончательная настройка паузы — 0.4.4+9

- [x] Отдельная fix-ветка; изменения ограничены паузой, необходимым сохранением, ресурсами, тестами и отчётом.
- [x] Одна композиция 9:16 и одно табло; точный исходный сигил, три настоящие кнопки, без форм/мини-плеера/прокрутки.
- [x] Два больших цилиндрических маховика: реальное движение металлических зубцов, вертикальные жесты всей поверхностью, шаги 60/1 секунда, перенос и заимствование.
- [x] Применить/отмена/обнуление/системный возврат; сохранение и повторное открытие в модуле, структуре сессии и задержке перед треком.
- [x] 21 новая проверка, общий набор 185 тестов PASS; доступность, haptics, DPI, крупный шрифт, перестановка/удаление без изменения длительностей.
- [x] Скриншоты реальных Flutter-виджетов и 11-секундная демонстрация настоящих pointer-жестов.
- [x] Локальный ARMv7/ARM64 APK и универсальная CI-сборка PASS; версия/подпись/исходная графика в APK проверены, файлы доставлены на закрытый Диск.
- [ ] Приёмка владельцем на физическом Android: ощущение маховиков, системная вибрация, установка поверх прежней версии.

# Текущая коррекция v4.2 — 0.4.2+7

- [x] Отдельная ветка от develop с сохранением всех изменений v4.1, аудит и пакет требований.
- [x] Категории Установки/Безопасное место/Прогрессия независимо от происхождения; защита личной записи.
- [x] Компактный выбор аудио тапом, отдельное прослушивание, повторы без закрытия каталога.
- [x] Одна пользовательская Пауза, ноль по умолчанию, утверждённые золотые часы и независимые вертикальные крутилки; совместимость прежних Silence/FreeWork.
- [x] Один scroll/reorder для структуры, захваты фаз/модулей, +/− и отдельное меню, три закреплённых действия.
- [x] Компактные шаблоны, двухстрочная тема и диктофон; корректный экран 0:00/пустого дубля.
- [x] Полноценная колба, мини-плеер на часах и круговой seek; статусы и автоматическая история.
- [x] Дневник: модели/SQLite v4, опубликованный кеш, читатель с пагинацией, авторский редактор/черновики/предпросмотр, защищённый HTTP адаптер и контракт.
- [x] Миграционные, движковые, жестовые и widget-тесты, рендеры Flutter.
- [ ] Живой backend дневника/вход автора: BLOCKED, требуется инфраструктура и авторизация владельца.
- [ ] Физический Android: запись, звонки/Bluetooth, блокировка, вибрация, обновление APK с сохранением данных.
- [ ] Постоянная подпись и зашифрованный экспорт личных данных перед широким распространением.

Ниже — история прежних этапов; актуальный статус выше и в reports/v4_2_TESTS.md.

# v4.1 — 0.4.1+6, feature/v41-final-player

- [x] Аудит исходного состояния; нормативный ночной пакет получен и прочитан, V4 baseline совпадает.
- [x] Timeline по ID экземпляров, track/module/phase navigation, paused load без play, seek, completed/skipped IDs.
- [x] Общий forecast/процент/убывание жидкости, включая неизвестную длительность и нулевой общий план.
- [x] Финальный интерактивный плеер: утверждённые орнаменты, прокручиваемая шкала, часы, 6 переходов, одно завершение с подтверждением.
- [x] Контекстные действия FreeWork через ⓘ, сохранены real recorder/library/templates/history и full frozen plan.
- [x] Unit/widget регрессии и Flutter-рендеры; физическая приёмка ниже остаётся отдельной.
- [ ] Реальный Android: MP3 / mic / lock-screen / long silence / Bluetooth / calls / update signing и сохранение базы телефона.
- [ ] Рекомендации каталожных модулей: отдельный UI редактирования необязательных tags/recommendedPhaseIds.
- [ ] Постоянный ключ подписи и зашифрованная резервная копия — отдельный этап.
- [ ] Визуальная приёмка владельцем реального устройства; референс не является скриншотом готового приложения.
- [ ] Дневник: строго отложен; реализацию/облако не начинать без отдельного задания.

# V4 — 0.4.0+5 (feature branch, не релиз)

- [x] SQLite v3 и идемпотентная миграция с архивом исходных JSON, без удаления media.
- [x] Фазы, каталог модулей и независимые экземпляры; полный снимок запуска, disabled и pre-delay.
- [x] Назначение модулей при импорте/записи, создание/редактирование/архивация каталога.
- [x] Полноширинная главная, модульный конструктор, часы, компактная история и повтор полного плана.
- [x] Нативный диктофон record/AAC, реальные временные файлы, независимые finish/save и обработка ошибок.
- [x] Android audio_service/MediaSession, интервалы вне экранных виджетов, focus/noisy, checkpoint и корректный ранний выход.
- [x] Telegram владельца, конфигурируемая почта, спираль/adaptive launcher, label «Сульфи».
- [x] Автотесты модели, файлового lifecycle диктофона, миграции, истории, media handler и прокрутки; рендеры экранов.
- [ ] Физический Android: нативный микрофон/decoder, permission, слышимый preview, хранение при сбоях.
- [ ] Физический Android: экран off, длинные интервалы, уведомления, Bluetooth, звонки, ограничения батареи.
- [ ] Физический Android: обновление старой установки без потери данных, launcher masks, внешние контакты.
- [x] Контакты владельца подтверждены: Telegram и `luxhypnomaster@gmail.com`.
- [ ] Постоянный ключ подписи и зашифрованная резервная копия отдельным этапом.
- [ ] Проверка владельцем художественной близости к референсам; поставленная готовая спираль отличается от нарисованной.

Предыдущие этапы ниже — исторические; противоречащие им требования заменены V4. Подробная приёмка: [docs/VERIFICATION_V4.md](docs/VERIFICATION_V4.md).

# Build plan

## Owner remarks 0.2.2+4
- [x] Built-in stage list with descriptions, visible empty stages, per-section insertion and category routing without sorting execution.
- [x] Explicit zero pre-delay for new tracks; distinguish track duration and overall session duration, with an empty-state label.
- [x] Fixed, non-scrolling clock page; vertical-only wheels, haptic detents, visible controls and compact real preview at small sizes.
- [x] Preserve legacy group fingerprints and separate snapshots; cover the changes with storage and UI regression checks.
- [x] Superseded by final V4: ten approved phase types; legacy groups preserved by migration.

## Visual correction 0.2.1+3
- [x] Bring main / structure / pocket watch composition closer to the approved references with real controls.
- [x] Keep start and the single navigation row visible on a 360×720 phone; verify round-trip navigation and preview teardown.
- [x] Replace procedural flat panel with clean decorative leather artwork; compact technical editor controls.
- [ ] Owner device review of the revised layout, touch targets and haptics.

## Diary — publication entirely inside Sulfi (0.4.3+8)
- [x] Native Google login instead of token-entry UI; independent reader, local author and server publication permission.
- [x] One app: autosave/preview, explicit cloud draft backup/restore, publish/unpublish.
- [x] Apps Script/Drive server with RS256 verification, version conflicts, locks and private/public projections.
- [x] Tests for account gating, logout/races, cloud failures/conflicts, redirects, signatures and storage.
- [ ] Authorized Apps Script management, real OAuth clients, stable signing and deployment to the owner's project; existing source backed up.
- [ ] Real Google login, private draft backup, publication/unpublish and sync on two physical phones.
- [ ] Review UI for edits of the same draft across devices; restore currently imports missing IDs and preserves all existing local work.

## Milestone 0 — bootstrap
- [x] Initialize Flutter application and Android target; configure Russian locale and theme.
- [x] Choose and check current compatible packages; establish SQLite v1 and private app-controlled audio storage. Flutter 3.47.9 / Dart 3.13.7; dependencies pinned with lockfile.
- [x] Add lint/tests/CI (GitHub Actions on PR/push develop). `flutter analyze` and 28 tests pass locally; see docs/VERIFICATION.md for Android build/CI results.

## Milestone 1 — working audio library
- [x] Implement MP3/M4A/WAV import through Android system picker with private copy and decoder validation; device acceptance pending below.
- [x] Implement duration/category/format/size display, foreground preview, rename, category edit, confirmed delete and local reset.
- [x] Automated tests: rejected/canceled/empty/missing/decoder-failed import, persistence, deletion, reset and UI flows. Picker/decoder/player are injected in tests.
- [ ] Complete real-Android acceptance for native picker, three actual formats, decoder corruption/missing-file errors, audio focus and phone storage behavior (docs/ANDROID_TEST_PLAN.md).
- [x] Prevent deleting audio referenced by current draft, templates or an active run; show dependencies. History snapshots keep their metadata independently.

## Milestone 2 — session constructor
- [x] Persist distinct AUDIO / SILENCE / FREE_WORK / RECORD_MIC models. AUDIO/SILENCE/FREE_WORK are editable/executable; mic execution is a separate pending stage.
- [x] Reorder/duplicate/remove/replace; edit delays and timed work; validate timeline. Recording controls remain disabled.
- [x] Save/load/version/copy/rename/delete templates; maintain an independent autosaved draft and duration estimates.

## Milestone 3 — player engine
- [x] Foreground sequential execution, per-block pre-delay and serialized transitions. Logical tests prevent duplicate/skipped transitions; audible gap measurements remain for device acceptance.
- [ ] Background playback, lock-screen handling, pause/resume/next.
- [x] Foreground Finish and exit, explicit exit-track choice, safe text fallback and truthful early-finish status.

## Milestone 4 — session records
- [ ] Pre-session topic recording with permission, consent and playback/delete.
- [ ] Microphone recording blocks, clear recording indicator, playback/delete.
- [x] Local immutable execution snapshots, actual events/checkpoints, interruption on background/process death, rename/notes/repeat/create template. Voice-recording links still pending.

## Milestone 5 — Android testing and package
- [ ] Real-device manual validation with screen locked, earbuds, interruptions and denied permissions.
- [ ] Fix issues; build signed or debug APK as appropriate and explain installation.
- [ ] Document actual limitations and test status.

## Deferred
- [ ] GPT integration (explicitly not in current release).
- [ ] Cloud backup and sync (explicitly not in current release).

## Version control & release process (from day one)
- [x] Use existing `develop` from starter `main`; preserve `main` unchanged.
- [x] Initialize CHANGELOG.md and pubspec version 0.1.0+1. No release tag created.
- [x] Add GitHub Actions checks and debug APK artifacts on PR/push develop.
- [x] Prepare owner-published-release workflow: stable-main ancestry/version guard, repeated checks, explicitly labeled debug APK + checksum. No release published; workflow cannot publish one itself.
- [ ] Configure stable production signing and verify approved release workflow before distribution. Debug builds from different environments may have different keys.
- [ ] Test update migration of imported audio, templates and recordings before publishing releases.
- [ ] Plan encrypted local backup/export for personal session records before broad distribution.

## Iteration 0.2 — completed working slice
- [x] Import full CODEX_TASK_RU.md 2.0 and the approved references; document later owner clarifications in docs/DECISIONS_V2.md.
- [x] Additive migration SQLite v1 → v2, independent entities and immutable run snapshots; preserve private audio.
- [x] New home clipboard, full-screen structure, three-section library, templates and history screens.
- [x] Golden pause editor opened by the time badge; defaults 00:00, independent minute/second wheels, 5-second detents, haptics, manual input, cancel/apply.
- [x] Foreground audio/timed work engine, exact pause semantics, events/checkpoints and safe exit.
- [ ] Physical Android acceptance: actual audio, tactile feel, screen-reader actions, rotation/large font, missing files and update migration.

## Next working slice
- [ ] Implement standalone recorder: permission, visible recording, pause/resume, preview, title/description, save/delete; no fake active mic buttons.
- [ ] Keep new library recordings, optional topic recordings and in-session recordings separate, with explicit ownership/consent and IDs.
- [ ] Add tested RECORD_MIC execution and proper interruption/cleanup handling.
- [ ] Implement Android foreground media service, media session, notification, background/lock-screen playback and recording policies, Bluetooth and calls.
- [ ] Configure a persistent signing plan and verify upgrading the installed debug app without data loss; see docs/UPGRADING.md. No key/app ID changes made here.
- [ ] Build encrypted local backup/export before broad distribution; Git/APK do not back up personal data.
- [ ] Complete native/device scenarios K1–K10; K5 and background/recording acceptance are not claimed complete.
# Задание 4 · 07.11.2026

- [x] Исторический отказ обновления №4: после №5 владелец подтвердил успешное обновление с сохранением данных. Не считать прежний конфликт действующей ошибкой.

- [x] P0: безопасный импорт, идентичность аудио и внешний ZIP, полный/выборочный перенос и откат (автотесты).
- [x] Повторяемая подпись следующих тестовых сборок, диагностика APK; совместимость с фактической установкой требует её сертификата и устройства.
- [x] P1: связанные модули и архивный повтор истории.
- [x] Общий мини-плеер, выбор аудио дневника, активная сессия и диктофон по эталону (Flutter-проверки).
- [x] Полная регрессия (299 Flutter / 24 Node), нативная сборка и сертификат в CI, отчёт по A–J.
- [ ] Физический Android: совместимость с установленным APK, SAF, микрофон, звук/фон/блокировка. Живое облако дневника BLOCKED.


# Задание 5 · 07.11.2026

- [x] Разобрана подтверждённая владельцем неудача №4; не объявлять совместимость установленного APK исправленной без телефона/старого сертификата. Добавлен read-only инструмент сравнения APK, ключ и ID не менялись.
- [x] AAC/isom/MP42 принимается как дневниковое аудио после проверки настоящих audio-only дорожек и декодирования. Тот же диктофон, отдельная форма вложения, SQLite commit перед удалением дубля, retry при отказе записи.
- [x] AUTHOR/CLIENT, самостоятельный раздел/происхождение аудио, сервисные ограничения и клиентская build-конфигурация, сохранение личного конструктора и локального дневника.
- [x] Подробная история, заметка перед открытой иерархией, реальные факты выполнения, durable переход после завершения/перезапуска, повтор и временный редактор без изменения истории.
- [x] SQLite v7 без сброса; совместимость капсул schema6/7 и повторного импорта, запрет изменения защищённых ресурсов через restore.
- [x] 321 Flutter-тест, 24 Node-теста, analyze/format и фиксированный CLIENT локально; CI SUCCESS, локальная ARM64 APK и универсальная GitHub APK собраны, сертификат проверен.
- [x] Владелец подтвердил обновление до №5 без удаления и сохранение аудио/дневника, реальную сессию и открытие истории.
- [ ] Остальная аппаратная приёмка №5: микрофон/restore, системный SAF, фон/блокировка — отдельные сценарии; успешное обновление их не заменяет.


## TASK15 — контрольная ветка

- [x] Occurrence-only semantic marker, shield Home, safe export filename/import.
- [x] Safe old revision startup retention + storage preflight + subprocess crash tests.
- [ ] Exact audio physical revision binding/ownership/GC migration (G3 PARTIAL; blocker в docs/task15).
- [x] Local diary lifecycle/categories/read state/ContentLink picker; injected provider contract and two-store e2e.
- [ ] Утверждение Home media K008 и Home draft preview.
- [x] Separate same-code client test build configuration; actual CI artifact verification tracked in Task15 report.
- [ ] Live provider deployment/auth decisions and physical two-device acceptance (следующее серверное ТЗ).

## №16-Б — продолжение №16/16-А
- [x] G0 фактический аудит и read-only runtime/ACL status.
- [x] G1–G4 кандидат: единая SDK identity, owner-bound транспорт и существующая очередь, отдельный каталог/анонс, обложка/категории.
- [ ] G5 exact-source CI, две APK25 и обновление APK24 на эмуляторе — отчёты reports/task16b.
- [ ] G6 физический MASTER → три трека → дневник → CLIENT → offline; новые live server checks после отдельного разрешения на candidate deploy.

## №17 — общая Google-сессия, существующая очередь и каталог

- [x] G0 CODE/CONTROLLED: точные source/PR baseline, RED→GREEN причины lifecycle pause, cold scope restore, frozen catalog credential и неверного version label; opt-in trace без секретов.
- [x] G1/G2 CODE/CONTROLLED: shared identity/role, silent recovery и explicit logout; durable atomic intent, same-owner Resume, status readback и идемпотентность без второй очереди.
- [x] G3/G4 CODE/CONTROLLED: раздельные каталог/дневник, точные ContentLink и зависимости, preview→queue, focus/profile/category guards и честные статусы/байты.
- [ ] G5: все три actual native upgrade gates, независимый download/cert readback и выдача пары27; текущее состояние в reports/task17/PROGRESS.md.
- [ ] Отдельное разрешение на узкий short-message Diary patch в существующем GAS. main/OAuth/ACL/signing не меняются.
- [ ] OWNER: Google MASTER+CLIENT,15/30/60мин, реальный модуль3треков/программа→дневник→CLIENT→слышимое offline. CI не заменяет физическую приёмку.

## Задание18 — P0 background transfers (in progress, STOP-SHIP до native safety)

- [x] G0/G1 inventory/root cause/OS-owned architecture; docs/task18/TASK_RU.md и reports/task18.
- [x] G2 native UIDT/FGS worker, durable bidirectional intents, owner/role/epoch, chunk/whole hash +receipt; targeted controlled regressions.
- [ ] G3 actual background/pause/network/process/notification API34/35/36 и native MASTER27/CLIENT27→28 integrity gates.
- [ ] Final exact-source verification, signed stable-key pair28, independent binary/SHA/config checks и ограниченная выдача.
- [ ] OWNER: реальные Google/два телефона/OEM/слышимость; без fake PASS. Production GAS6/main/ACL/OAuth/signing не менять.

- №18 continuation/source59: actual controlled API34 11PASS/API36 10PASS, exact CLIENT27→28 13PASS incl5supplemental legacy rows. MASTER pre-update semantics observer, API33 scheduler recovery and API35 SQLite contention unresolved; APK issuance remains BLOCKED. Isolated native two-handle causal experiment queued; no production migration/deploy/ACL/signing change. Reports updated in same private Task18 Drive folder and raw SHA readback verified.

- №18/current DE408: fullverify489Flutter/3CLIENT/47+24Node PASS; fullAPI34 11PASS incl actual OS cold recovery6,98sec; CLIENT normal27→28 13PASS. Native MASTERAPI35 15PASS + full33/35/36 по10PASS; old59/a894 do not issue. Device Google/OEM/hearing/live throughput NOT_RUN.

- №18/de408: six native gates PASS; actual private delivery43765843573 SUCCESS, independent uploaded-asset SHA/cert verified, old27 preserved. Two owner phones/Google/live GAS throughput still NOT_RUN; Task18 PARTIAL. No main/GAS/OAuth/ACL/signing change, no APK Drive upload.

# №20 · 21.11.2026 · PARTIAL

- [x] Verified ZIP/manifest, PR48/49/50 readback and isolated branch/draft PR51.
- [x] Tested injected HEAD/snapshot, exact metadata deps, whitelist, idempotency/CAS, config revision; no live Router mutation.
- [x] Existing queue metadata intent, scope-bound SQLite lastGood/prepared/current, zero fetch on unchanged HEAD, tamper/offline/older guards.
- [x] Local read, additive legacy protection, reader end/manual-audio semantics, carousel/pinned/full-cycle defaults and coalescing.
- [x] MASTER-only sticker/two tabs and honest local settings states, disabled unavailable server publication; existing artwork/player preserved.
- [ ] Approved production wire/atomic store+ACL overlay/negotiation, headless adapter binding and actual lastGood catalog UI integration. GAS6 remains unchanged.
- [ ] Static editor banner preview integration; existing reader preview preserved.
- [ ] Native/signature/upgrade/physical two-account candidate acceptance; do not replaceAPK28 with unverified build.
- [ ] Full seven-section management, server quota metrics and verified full backups after backend selection, future scope; no fake counters/success. №19 G2–G7 remains future.


## №21 — runtime metadata / independent vitrine stream

- [x] G0: точная ancestry PR51, архив/manifest и независимый source audit.
- [x] G1: исполняемый persistent SQLite sandbox, immutable readback, CAS+receipt, SIGKILL/rollback, scopes, expiry/revoke и lost-response.
- [x] G2: capability-gated shared UI/headless factory, existing queue18 priority, lastGood cached catalog, default OFF/legacy fallback, bounded transient probe retry.
- [x] G3: independent config prepare/commit → CLIENT, honest saved/applied/receipt states; static selected Home banner preview, old reader preview retained.
- [x] G4: final source8546, full Flutter526/2SKIP, analyze/format, Node62+24/JVM5, две Android bundles PASS. CI0steps/native BLOCKED_ENV. Draft PR52. G5 delivery/readback — reports/task21/DELIVERY_21.md.
- [ ] Native signed APK/upgrade and physical Google two-device acceptance; пригодный runner и отдельное решение владельца. Production provider/ACL atomicity not selected or deployed.

## №22 v1.7 — текущая отдельная ветка, без APK
- Добавлены изолированные server jobs/receipt, зашифрованное восстановление тестовой SQLite/media, provider-neutral UID/роли и независимый ratings overlay.
- Три рейтинга и заменяемая typed policy/strategy; weighted публично NOT_CALIBRATED до решения владельца. Добровольный локальный отзыв, consent/revoke, exposure и stable rating epoch.
- Курсы (точные ссылки/курсор/установка через очередь №18), семь разделов управления, пакетные metadata-правки и категории. Флаг SULFI_PROJECT22 по умолчанию OFF.
- Требуют продолжения: production adapter/полный GAS+Drive backup gate, автоматическая рематериализация official зависимостей, merge категорий/запланированный backup, утверждённая Rubedo-графика; реальные аккаунты/live не заявлены.
- APK/Gradle/эмуляторы/телефоны в №22 отложены владельцем. Подробная матрица и фактические проверки: reports/task22.

### №26-Б — versioned KV (изолированный STAGING)

- [x] Ограниченный protected probe с заранее сохранённым журналом, live list/get/delete, V1/V2/V3 и lateV1, no-TTL recovery, адресная cleanup и modeoff403.
- [x] Адресные11CONTROLLED tests и отдельный контракт будущего versioned adapter; действующие core guards сохранены.
- [ ] Доказать полный no-wake по интерваловой телеметрии всех Compute/SQL; Usage/расход PENDING.
- [ ] Отдельно согласовать wiring реального adapter/publisher и concurrent/region/SQL freshness guarantees. Не включать автоматически.

### №27 · P22 STAGING / MASTER / CLIENT

- [ ] G27-10: интегрировать серверный архив PostgreSQL и медиа, проверить согласованное закрытое хранилище и итоговую схему. [Контракт и регламент](reports/task27/G27_10_BACKUP.md).

- [ ] Довести интеграцию и совместимое обновление APK после P0-проверок. [Аудит и критерии](reports/task27/AUDIT_A.md).
- [x] Проверить P22 HTTP допуск, квитанции, защищённую докачку, выборочную установку из ZIP и изолированный архив редакции каталога с медиа. [Границы проверки](reports/task27/P22_ADMISSION_WIRE.md).

## №27 · прямой Drive transport

- [x] Сверить разделы действующего хранилища и точный хеш нового закрытого синтетического WAV.
- [x] Добавить opt-in Drive upload/download в прежние checkpoints и защищённые квитанции. Локальные регрессии range, resume и scope.
- [ ] Живой GDRIVE-01: scoped OAuth, resumable upload, public Range/redirect и проверенное снятие тестовой ACL.
- [ ] Сквозной допуск неизменяемого пакета, интеграция обоих приложений, P0/E1, прежняя подпись и две кандидатные APK.

## №27 · K4 · S2

- [x] Объединить C6 и G4 с сохранением истории, подключить авторизованную пакетную правку P22 и проверить общий журнал SQLite. См. [отчёт S2](reports/task27/K4_S2_27.md).
- [ ] LIVE и физическая Android-приёмка остаются за последующей стадией №27.

## №27 · P3-C7 · K5

- [x] Подготовить защищённые серверные контракты ADM, IAM, CONTACT-INTENT, рейтингов и диагностики, проверить изолированное восстановление 008. [Отчёт K5](reports/task27/C7_K5_27.md).
- [ ] Сверить G5 и подключить утверждённые контракты после ревизии K5. Живой контур, внешний backup, E1 и физическая приёмка остаются открытыми.

## №27 · K6 · S3

- [x] Объединить C7 и G5, подключить авторизованную сводку и проверенные действия P22. [Отчёт S3](reports/task27/K6_S3_27.md).
- [ ] P3b. Подключить отправку CONTACT-INTENT и рейтингов, закрытые уведомления MASTER, согласованные изменения IAM и подтверждённый источник показателей дневника. E1 остаётся открытой.

## №27 · K8 · S4

- [x] Сохранить историю G6–G8, связать клиентский журнал событий и рейтинг с существующей очередью P22. [Отчёт S4](reports/task27/K8_S4_27.md).
- [ ] Отдельный допуск E1, закрытый MASTER push, доверенная редакция установки, авторитетные агрегаты дневника и внешний backup/restore. Физические Android-проверки по №28.
