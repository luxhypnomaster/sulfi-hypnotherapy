# №26-Б v1.0 — контрольные точки

## B0 — PASS READ_ONLY (26.11.2026)

- PR77 OPEN DRAFT, точный head23ab5df2895c7ff1ca413c16f2e7352f772edae4; basefeat/task22-server-ratings-admin. Рабочая ветка восстановлена изкоммита послеутратыRAM, безreset/переписыванияветки; чужиеworktrees/файлы не затронуты.
- Preflight19:42UTC: HOBBY ACTIVE/NOT_REQUIRED; exactworkspace/project/service/Production-as-STAGING/active deployment/composition/SQL/2Functions совпали сзакрытымпаспортом. FINISHED/SUCCEEDED/activeEverywhere. SQLobserved/desiredstopped. Никакихresource mutations/nativeHTTPзапросов.
- Live sourcepin1ad664552af20ec06e2e077f2aea051e243165e4,curatedeb7056dab8f104402e28dd6972d15c8629766ba2; deploymentветкасовпала. Previousworkingreleaseсохранёнвowner-onlyпаспорте.
- Docs26.11: native list(options:{prefix,limit,cursor}) →{keys,cursor}; limitbackendcap1000. get/delete описаны; setбезttl иttl0 документированы какнеистекающие. ЭтоDOCUMENTED,пока неLIVE capabilityPASS.
- Compute globalno-wake UNVERIFIABLE: известныйservingreadback показываетrelease, несонвсехпроцессов. SQLcontrolplane даётточечныйobservedstate. До/послеstoppedнебудетполнымPASS; закрытыеAPI неищем. B3допускаетодинFunctionreadсчестнымPARTIAL.
- НоваяденежнаястоимостьPENDING; existingownerUIbaselineизпрофилянеявляетсяновымAPIзамером. БезэкстраполяцийилиугадыванияквотыCodex. Новыересурсы/тарифы/idle не меняются.

ДалееB1: единственныйнеобходимыйcodedeploy существующегоprotectedprobe; отдельныйсинтетическийrunjournal доnativewrite. GuardsреальногоHEAD/reader/publisher неослаблять. Max5keysодновременно/max30nativeHTTP; B4cleanup/closureобязательны.

## B1 — PREPARED, до deploy/записей

Изолированный version-probe добавлен в прежнююFunction; реальные reader/publisher/adapters не изменены.11адресныхCONTROLLED testsPASS, включаяsecurity, cursor/incomplete-list, immutablebytes, lateV1, badhash/scope, high-water иcleanup/recovery. ExactproviderFunctions runtime принял2Functions/3прежнихправила. Полные69/Flutter/Android не запускались. RUN_JOURNAL_26B.json сохраняет8точныхключей(одинзаведомоmissing)до первойзаписи; одновременно≤5. NativeHTTP пока0, codeDeploy пока0. Никакого admin test-invoke/KVv2.

## Возобновление 29.11.2026 — B1 deploy ожидается

Read-only preflight 16:08:39–16:08:44 UTC: exact target совпал, HOBBY ACTIVE / NOT_REQUIRED, SQL stopped, прежний application deployment сохранён. Composition отличается от старого паспорта после подготовленного окна 26.11; application/source не менялись. Старое окно истекло, native HTTP и versioned writes до возобновления: 0.

Новая capability только в памяти, окно до 16:32:33 UTC; runId прежнего заранее сохранённого журнала. Единственный code push: curated `d9725700e6d2beec4547dd135a71c95075a6e6e5`, source `4189d558284918e17ee04436d26e8c3ac1152996`. Все 26 runtime hashes совпали. Изменены только native probe и SOURCE_PIN; существующий auto-deploy включён, ручной второй deploy не запускается. Записи KV пока не начаты; после observed release сначала адресная recovery-cleanup.

## B1 — LIVE PASS 29.11, 16:15 UTC

Один Git build curated d972570, source4189d55: LIVE; serving observed указывает новый deployment. Завершение control-plane transition ещё ожидается, второй deploy не запускался. Native Functions bound=true.

Запросы 1–4: отказ без capability401; неизвестная операция422; обязательная recovery cleanup вернула CLEANUP_VERIFIED/8miss/0residual; native list пустого run-prefix дал complete=true/pages1. Записей пока0. Реальный cursor и версия будут проверены в B2. Старые reader/publisher/HEAD guards сохранены. Отдельная capability не является NRZ_TOKEN, окно до16:32:33UTC. Журнал с точными ключами обновлён на Drive перед первыми записями.

## B2 — LIVE + CONTROLLED PASS 29.11, 16:17:53 UTC

Native запросы5–12: seed V1/V2/neighbor → V2; sweep удалил только V1; publish V3 сохранил V2; late identical V1 → снова V3; второй sweep удалил только V1. Пагинация limit2 реально дала2–3страницы. Два объекта с bad hash/wrong scope отклонены, missing объект отклонён; invalid fixtures удалены в finally. Максимум5ключей одновременно.

Отдельная no-TTL запись создана после проверенного cleanup, точный ключ уже в Git/Drive журнале. После повторного чтения журнала controller выполнил live recovery: wasPresent=true, deletion/miss verified. Это проверка восстановления по журналу (CONTROLLED recovery orchestration + LIVE get/delete), не принудительная авария ONREZA и не доказательство бесконечного хранения.

High-water downgrade/equal-revision conflict и incomplete/error/cursor-cycle no-cleanup — CONTROLLED, ранее11 testsPASS; provider lag не имитируется как LIVE. Выбор max visible и cleanup на текущем регионе не гарантируют SQL freshness/global consistency. V2/V3/neighbor оставлены доB3, остальные ключи удалены. Всего12/30nativeHTTP, повторных code deploy0. Следующий шаг: естественный idle, один select, затемB4cleanup/closure.

## B3 — native read PASS / no-wake PARTIAL

Deployment завершился FINISHED/SUCCEEDED (control readback16:19:41UTC). Последняя запись/recovery закончилась16:17:53UTC; после подтверждённого завершения deployment дополнительно выдержан idle60s без Function/health/SQL query.

Один select #13 начался16:20:50.787568UTC:200/MAX_VISIBLE_VALID/V3, hash совпал с B2; latency1929.22ms, nativeReleaseBound=true. SQL observed/desiredstopped в точках16:18:53.997957 и16:21:02.358478UTC. Это POINT_ONLY, не непрерывный интервал. Compute global process telemetry недоступна; Usage/BFU/CU/новые денежные данные PENDING. Никакого доказательства краткого/глобального отсутствия wake нет: T26-25 PARTIAL. Повтор Function read ради того же результата не выполнялся.

## B4 — cleanup и закрытие подтверждены, финальная control-plane стабилизация ожидается

#14 16:21:37.453834UTC: CLEANUP_VERIFIED/8miss/0residual, только точные ключи текущего run, послеB3. Config modeoff принят16:21:49.463799UTC. Первый closure #15 через3.6s ещё200/NO_VALID_OBJECT — настройка не успела примениться к Function. Никаких новых записей; прежний журнал очищен. Это зафиксированный отрицательный результат, не закрытый PASS по одному configPUT.

Readback16:22:46 показал desired/observed release match при той же application deployment. Один обоснованный повтор #16 16:22:52.844350UTC получил403/DIAGNOSTIC_WINDOW_CLOSED до expiry16:32:33. Больше closure повторов не требуется. Всего16/30 nativeHTTP, один code build. SQL по финальной промежуточной точке stopped, один прежний Service/SQL; HobbyACTIVE/NOT_REQUIRED. Штатный config rollout ещёEXECUTING, без второго code build/rollback/health/SQLquery; ждём FINISHED и затем сохраняем private passport и окончательный checkpoint.

## B4 — FINAL

Финальныйcontrolreadback FINISHED/SUCCEEDED; тотжекод/deployment, одинпрежнийService/SQL, SQLstopped/0.25CU, HobbyACTIVE/NOT_REQUIRED. Очистка8miss иmodeoff403 подтверждены доexpiry. Секретныйпроцесс закрытпослесохраненияprivateпаспортa. См. FINAL_TRACE иотдельный CLOSED_PROCESS receipt. T26-23/24/26 PASSвграницахопыта, T26-25 PARTIAL. NativeHTTP16, codebuild1, maxkeys5.
