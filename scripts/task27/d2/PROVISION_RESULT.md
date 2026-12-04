# APK-GL-01 — фактический отчёт, 04.12.2026

**Итог: BLOCKED.** Этап 1 — BLOCKED после частичного readback и локальной подготовки. Этап 2 — NOT_RUN. Этап 3 — BLOCKED.

| Проверка | Результат |
| --- | --- |
| Identity и членство | PASS через GitLab connector. `luxhypnomaster`, user ID `45138250`, Owner `50`, единственный участник по `members/all`. Проект `89848224` private, namespace личный, Container Registry и shared runners включены. |
| Доступ из Cloud | BLOCKED. Helper `audit` и `bootstrap` завершились `GITLAB_API_DENIED_OR_UNAVAILABLE`. В Cloud нет glab с действующим входом и привязки GitLab API. Прямой `GET /api/v4/user` вернул HTTP 401. Коннектор не предоставляет admin endpoints для полного аудита, защиты, lint и registry. Общий браузер не запустился. |
| CI и доступ извне | PASS для `no_one_allowed`, root CI path по умолчанию, Auto DevOps выключен. `public_jobs=true` в private project. Анонимный `GET /api/v4/projects/89848224` вернул HTTP 404. Фактический CI/artifact access, inbound job-token allowlist, внешние allowlist entries, все protected rules/wildcards/force push, глобальные/дублирующиеся variables и изоляция signer остаются UNKNOWN. |
| Ветки | `main` protected. `release/apk-control` вернула 404 Branch Not Found. Exact protection, control SHA и SHA256 активного root CI отсутствуют. Исходная подготовительная ветка не содержит root `.gitlab-ci.yml`. В отчётном коммите только документация. |
| CI Lint | NOT_RUN. На точном checkout локально отрендерен bootstrap: SHA256 `77055351d9745296b4e8d494eaff6d2629db203d0b016d09fd5143e7cc72370f`. Локально проверены YAML, запрет запуска по умолчанию, гейт `prepare_images` с SDK input, тег, timeout, retry и синтаксис четырёх shell script. Граф GitLab не симулировался. |
| Квота и запуск | 0 запусков, 0 минут по поручению. Плановый профиль `saas-linux-small-amd64`, ×1, 45m, retry 0. Фактическая доступность runner, остаток до/после и storage UNKNOWN. В списке проекта на момент проверки три прежних failed pipelines, активных среди возвращённых нет. По подготовительной ветке 0. Оперативный паспорт фиксирует недавний отказ GitLab с требованием identity verification в несвязанном IAM CI. Текущий статус допуска аккаунта к hosted runner UNKNOWN. |
| Постоянные образы | GitLab registry enabled, cleanup policy выключена. Наличие доверенных образов `apk-toolchain` / `apk-signer`, их размер, теги и digest UNKNOWN. Pipeline/job ID, duration и metadata artifact отсутствуют. |
| Подпись и выдача | Binding metadata, источник разрешённого ключа APK29 и независимое восстановление UNKNOWN. Исторический публичный cert SHA256 `0b7435682d27200e630d5837d40457fa64e905d8c43c4ea692c7e1a2d810afc6`. Привязка ключа не выполнялась. D2-CLEAN требует отдельного решения при подтверждённой недоступности прежнего ключа. Проверка authenticated download и anonymous denial для разрешённого контрольного артефакта NOT_RUN. `D2_PRIVATE_HANDOFF_VERIFIED` не устанавливался. |

## Проверенные исходники bootstrap

Проверенный SHA кода `53b5db304969dd957234b1ae55687b25afc6eefd`. От `b04d6d83c067ade71cc85f71bb3d00e03fdf3f34` изменены четыре подготовительных файла в `scripts/task27/d2`. GitLab HEAD и локальный checkout совпали. Текущий HEAD для `stage --base` — SHA отчётного коммита, если branch readback по-прежнему указывает на него. Helper, шаблон, Dockerfile, приложения и тесты не изменялись. Прежние 7/7 provisioning tests и py_compile PASS зафиксированы в PROVISION_REVIEW.md и в этом проходе не повторялись.

| Источник | Digest индекса | Digest linux/amd64 |
| --- | --- | --- |
| `docker.io/library/ubuntu:24.04` | `sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391` | `sha256:b7521181b30c566b297c6b60a0a59124213353c05552c67c76285ffef2866486` |
| `docker.io/moby/buildkit:v0.35.1-rootless` | `sha256:7d02292556e66feea6d2d89b7ec143503b57e4f59a4efc6b7ece8547e4d3e5be` | `sha256:6f24907d444607e49a0049e4a117c76b6daf928e528248c5e43fa2db74bc8624` |

Digest сверены через официальный Docker Hub Registry API функцией `public_pin`, по содержимому manifest и заголовку Docker-Content-Digest. BuildKit выбран из официального релиза [v0.35.1](https://github.com/moby/buildkit/releases/tag/v0.35.1). Flutter upstream tag `3.47.9` совпал с `c197ca5199e9ee5661e865596c9c07294dfab51c`.

Android CLI archive `commandlinetools-linux-15859902_latest.zip` проверен потоковым скачиванием из официального Google Android Repository без установки SDK. SHA256 фактического архива `4e4c464f145a7512b57d088ac6c278c03c9eea610886b35a5e0804e74eedf583` совпал с Dockerfile.

Действующее принятие Android SDK licenses не подтверждено. `accept_sdk_license=true` не передавался.

## Возобновление

Первое действие — подключить существующий разрешённый GitLab CLI/API владельца `luxhypnomaster` для полного metadata audit, CI Lint и защиты ветки. Выполнить `gitlab_provision.py audit`, затем штатный `bootstrap --buildkit-tag v0.35.1-rootless` и `stage` по [инструкции](APK_RUNBOOK.md). Перед запуском отдельно подтвердить registry readback, SDK license acceptance, фактический остаток compute/storage и допуск Small runner.

Контракт единственного разрешённого инфраструктурного запуска после прохождения условий `POST https://gitlab.com/api/v4/projects/89848224/pipeline` с JSON `{"ref":"release/apk-control","inputs":{"phase":"prepare_images","control_sha":"<точный SHA защищённого bootstrap ref>","accept_sdk_license":true}}`. Запуск допустим только при отсутствии уже пригодных образов. Один `apk_prepare_images`, без подстановки переменных и повторов. При неопределённом ответе сверить pipeline по ref и SHA.

Будущий контракт выпуска после этапа 3 и отдельной команды владельца использует тот же endpoint с `{"ref":"release/apk-control","inputs":{"phase":"release","control_sha":"<точный SHA защищённого release ref>","approval_sha":"<SHA256 точных байтов release-approval.json>"}}`. Граф `apk_build → apk_verify → apk_sign` использует native `needs:artifacts` и отдельную среду `apk-signing`. Release-конфигурация и receipt пока не сгенерированы, поскольку проверенные builder/signer digest и условия signer отсутствуют.

`APP_BUILD=NOT_RUN`, `APP_SIGN=NOT_RUN`, `APK_DELIVERY=NOT_RUN`, `PHYSICAL_QA=NOT_RUN`, `END_TO_END=NOT_RUN`, `E1/E2=HOLD`.
