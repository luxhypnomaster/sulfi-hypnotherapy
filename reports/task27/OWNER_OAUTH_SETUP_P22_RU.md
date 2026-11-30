# Подключение отдельного Google OAuth для P22 с телефона

**Подтверждено владельцем:** создан выделенный Google Cloud project **sulfi-p22-drive**, номер **48133443133**. Drive API и Picker API включены, OAuth-конфигурация создана. **Продолжайте с шага 4** для завершения клиента и ключа. Шаги 1–3 ниже сохранены для сверки. Refresh token вводить вручную не потребуется.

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

Ожидаемый результат — только **drive.file** и один тестовый пользователь. Владелец согласовал постоянный режим только для выделенного **sulfi-p22-drive**. На **Audience / Аудитория** проверьте, что выбран этот проект, и используйте **Publish app / Опубликовать приложение**, если Google показывает **Publishing status: Testing**. После подтверждения ожидается **In production**. Если Google запрашивает проверку, выполните её штатным способом. Действующий Android проект не меняется. Название In production здесь относится к публикации согласия отдельного STAGING OAuth клиента в Google, разделение инфраструктур сохраняется.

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

## 6. Внесите начальные реквизиты прямо в защищённые настройки

Project ID и номер сверены по сообщению владельца. Здесь используется клиент только с префиксом **48133443133-**. Если у агента есть выделенный защищённый канал для начального JSON, он может внести настройки через проверенный ONREZA CLI. Сейчас такого доступа к значениям Google нет. Без него откройте ONREZA на телефоне. Выберите **protocol22-staging**, единственный сервис **Compute**, его среду **Production** и раздел **Variables / Переменные окружения**. Название Production здесь относится только к изолированному согласованному STAGING. По другому проекту ничего не вводите.

В добавлении переменной укажите точное имя и вставьте значение напрямую из Google. Для двух конфиденциальных значений выберите **Secret / Секрет**. У разных версий панели названия разделов могут отличаться. Если нет возможности сохранить как секрет, остановитесь на этом шаге.

| Имя | Значение | Режим |
| --- | --- | --- |
| P22_DRIVE_CLIENT_ID | Client ID из шага 4 | Обычная |
| P22_DRIVE_CLIENT_SECRET | Client secret из шага 4 | Secret |
| P22_DRIVE_PICKER_KEY | API key из шага 5 | Secret |

Ожидаемый результат — три имени видны в настройках только этого сервиса, два значения скрыты. Сообщите только факт сохранения. Client secret, JSON, ключи и токены не отправляйте в чат, Git или открытые документы. Агент настроит оставшиеся параметры, ключ шифрования, SQL и короткое окно регистрации.

[Панель ONREZA](https://app.onreza.ru/)

## 7. Подтвердите Google и выберите папку

Выполняйте после сообщения агента, что окно открыто. Сейчас маршрут возвращает 404.

1. Откройте **Подключение Google Drive** → нажмите **Продолжить в Google**.
2. Выберите **luxhypnomaster@gmail.com**, проверьте название **Sulfi P22 Drive** и нажмите **Продолжить / Continue**. Если Google блокирует доступ, перепишите код ошибки без адресной строки и секретов.
3. На странице P22 нажмите **Выбрать папку на Google Диске**. Откройте **Хранилище Сервера Проекта Алхимик → 90_Техническое → temp**. Нажмите **Выбрать / Select**.
4. На экране должно появиться **P22 Drive подключён** и «Папка, владелец и разрешение проверены. Окно можно закрыть». Сообщите только, что появилась эта надпись. Агент сверит зашифрованную запись и обновление доступа, закроет регистрацию и выполнит живые испытания передач.

[Подключение после активации](https://protocol22-staging-protokol22.onreza.app/_staging/drive-oauth) · [Точная папка для сверки](https://drive.google.com/drive/folders/1VvYsI8jwTGd_KcVPnFHYcKGyyTv5mSwW)
