# Подключение отдельного Google OAuth для P22 с телефона

В выделенном проекте **sulfi-p22-drive** (номер **48133443133**) созданы Web OAuth client и ключ Google Picker. Реквизиты внесены в существующий P22 STAGING. Для первого согласия нужен шаг 7 после подтверждения открытия окна.

Откройте ссылки в Chrome под аккаунтом **luxhypnomaster@gmail.com**. Если меню не помещается, нажмите **⋮ → Версия для ПК** и поверните телефон горизонтально.

## 1. Создайте отдельный Google Cloud project

1. На странице создания проекта в **Project name / Название проекта** введите **Sulfi P22 Drive**. В **Project ID** оставьте автоматически предложенное Google значение.
2. Нажмите **Create / Создать**. В селекторе проекта в верхней строке выберите **Sulfi P22 Drive**.
3. На странице **Dashboard / Панель управления** найдите **Project info / Информация о проекте**. Запишите публичные **Project ID** и **Project number**.

Ожидаемый результат — во всех следующих страницах выбран **Sulfi P22 Drive**. Его номер отличается от **325102995568** действующего Android проекта.

[Создать проект](https://console.cloud.google.com/projectcreate) · [Панель проекта](https://console.cloud.google.com/home/dashboard?project=sulfi-p22-drive)

## 2. Включите две API

Откройте **Google Drive API**, проверьте выбранный проект и нажмите **Enable / Включить**. Повторите для **Google Picker API**. Для обеих страниц появится **Manage / Управление** или состояние **API enabled**. Если Google потребует платёжный профиль, остановитесь на этом экране.

[Google Drive API](https://console.cloud.google.com/apis/library/drive.googleapis.com?project=sulfi-p22-drive) · [Google Picker API](https://console.cloud.google.com/apis/library/picker.googleapis.com?project=sulfi-p22-drive)

## 3. Настройте Google Auth Platform

1. Откройте **Overview / Обзор** → **Get started / Начать**. В **App name / Название приложения** укажите **Sulfi P22 Drive**. В **User support email** и **Contact information** укажите **luxhypnomaster@gmail.com**. В **Audience** выберите **External / Внешнее**, подтвердите политику Google и нажмите **Create / Создать**.
2. **Audience / Аудитория** → **Test users / Тестовые пользователи** → **Add users / Добавить пользователей**. Введите **luxhypnomaster@gmail.com** и нажмите **Save / Сохранить**.
3. **Data Access / Доступ к данным** → **Add or remove scopes / Добавить или удалить разрешения**. Добавьте ровно **https://www.googleapis.com/auth/drive.file**. Нажмите **Update / Обновить** и **Save / Сохранить**.

Для текущего испытания оставьте **Publishing status: Testing**, один тестовый аккаунт и только **drive.file**. Google выдаёт этому внешнему приложению в Testing refresh token со сроком до семи дней.

Для постоянного режима сначала заполните **Branding**. Потребуются название приложения, адрес поддержки и запрашиваемые Google сведения о сайте, политике конфиденциальности и домене. После завершения Branding и необходимых проверок Google можно использовать **Audience → Publish app** в выделенном проекте. После перехода заново выдайте согласие и проверьте обновление нового токена. Настройки действующего Android OAuth остаются в прежнем проекте.

[Брендинг](https://console.cloud.google.com/auth/branding?project=sulfi-p22-drive) · [Сроки действия OAuth-токенов](https://developers.google.com/identity/protocols/oauth2#expiration)

[Google Auth Platform](https://console.cloud.google.com/auth/overview?project=sulfi-p22-drive) · [Аудитория](https://console.cloud.google.com/auth/audience?project=sulfi-p22-drive) · [Доступ к данным](https://console.cloud.google.com/auth/scopes?project=sulfi-p22-drive)

## 4. Создайте Web OAuth client

1. **Clients / Клиенты** → **Create client / Создать клиент**. **Application type / Тип приложения** — **Web application / Веб-приложение**. **Name / Имя** — **Sulfi P22 Drive — STAGING**.
2. **Authorized JavaScript origins** → **Add URI** → **https://protocol22-staging-protokol22.onreza.app**
3. **Authorized redirect URIs** → **Add URI** → **https://protocol22-staging-protokol22.onreza.app/_staging/drive-oauth/callback**
4. Нажмите **Create / Создать**. Оставьте страницу с **Client ID** и **Client secret** доступной для шага 6. Если скачиваете JSON клиента, храните его в защищённом хранилище телефона.

Ожидаемый результат — отдельный Web client в новом проекте, один точный callback без завершающей косой черты. Начало Client ID совпадает с номером нового проекта.

[Клиенты OAuth](https://console.cloud.google.com/auth/clients?project=sulfi-p22-drive)

## 5. Ограничьте ключ Google Picker

1. В **Credentials / Учётные данные** нажмите **Create credentials → API key**. Откройте **Edit API key / Изменить ключ API** и задайте **P22 Picker — STAGING**.
2. **Application restrictions / Ограничения приложения** → **Websites / Веб-сайты** → **Add**. Введите `https://protocol22-staging-protokol22.onreza.app/*`.
3. **API restrictions / Ограничения API** → **Restrict key / Ограничить ключ** → **Google Picker API** → **Save / Сохранить**.

Ожидаемый результат — один разрешённый сайт с суффиксом /* и одна API.

[Учётные данные Google Cloud](https://console.cloud.google.com/apis/credentials?project=sulfi-p22-drive)

## 6. Реквизиты в ONREZA

В конфигурации единственного сервиса **protocol22-staging** проверены Client ID и тип **Secret** для Client Secret и ключа Google Picker. Реквизиты повторно вводить не требуется. Для ключа требуются ограничения из шага 5. Они требуют отдельной сверки в Google Cloud, поскольку из ONREZA доступны только формат и тип хранения ключа.

## 7. Подтвердите Google и выберите папку

Выполняйте после сообщения агента, что короткое окно открыто и указано время его закрытия.

1. Откройте **Подключение Google Drive** → нажмите **Продолжить в Google**.
2. Выберите **luxhypnomaster@gmail.com**, проверьте название **Sulfi P22 Drive** и нажмите **Продолжить / Continue**. Если Google блокирует доступ, перепишите код ошибки без адресной строки и секретов.
3. На странице P22 нажмите **Выбрать папку на Google Диске**. Откройте **Хранилище Сервера Проекта Алхимик → 90_Техническое → temp**. Нажмите **Выбрать / Select**.
4. На экране должно появиться **P22 Drive подключён** и «Папка, владелец и разрешение проверены. Окно можно закрыть». Сообщите только, что появилась эта надпись. Агент сверит зашифрованную запись и обновление доступа, закроет регистрацию и выполнит живые испытания передач.

[Подключение после активации](https://protocol22-staging-protokol22.onreza.app/_staging/drive-oauth) · [Точная папка для сверки](https://drive.google.com/drive/folders/1VvYsI8jwTGd_KcVPnFHYcKGyyTv5mSwW)
