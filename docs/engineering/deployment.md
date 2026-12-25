# Первый выпуск Anyko в Dokploy

Ручной исполнитель выпуска рассчитан на свежий Linux/amd64-проект Docker
Compose рядом с существующим Traefik Dokploy. До приёмки используйте тестовый
аккаунт и синтетические документы.

Целевая схема первого выпуска описана в [проекте production-развёртывания](production-deployment.md).

## Образы и ресурсы

Из чистого checkout выпуска соберите образы для Linux/amd64. `SOURCE_SHA`
должен совпадать с Git SHA этого checkout:

```sh
for component in api worker web migrator; do
  docker build --platform linux/amd64 -f infra/containers/Dockerfile \
    --build-arg "ANYKO_RELEASE=$SOURCE_SHA" --target "$component" \
    -t "anyko-$component:$SOURCE_SHA" .
done
docker build --platform linux/amd64 -f infra/containers/Dockerfile.mineru \
  --build-arg "ANYKO_RELEASE=$SOURCE_SHA" -t "anyko-mineru:$SOURCE_SHA" .
```

Мигратор содержит закреплённый Prisma CLI и историю миграций. Образ MinerU
устанавливает Python-зависимости по хешам и скачивает ONNX-модели при сборке.
При запуске MinerU доступен worker через выделенную сеть Docker без внешнего
маршрута. Образ также содержит синтетический растровый PDF для smoke.

## Манифест и настройки VPS

На VPS требуются Python 3.10+, Docker Engine, Compose с поддержкой
`up --wait` и `env_file.format: raw`, достаточное место для всех образов и
томов, доступ на чтение реестра и работающий Traefik с Docker provider.
Подготовьте один JSON-файл следующего вида. Подставьте полный Git SHA и
digest каждого образа в реестре. Указанные digest PostgreSQL и Redis относятся
к 18.6 и 8.10.3 соответственно.

```json
{
  "sourceSha": "<40-символьный Git SHA>",
  "images": {
    "postgres": "postgres@sha256:e3d24f6906d0760bf4da0dae872415391ededefad23fd471c47dc53b0ddf3c42",
    "redis": "redis@sha256:71885d8cc6e42f2bc0aa2eb853bfc4be200b5108a46ac50e117ae1df0531fb80",
    "mineru": "<repository>@sha256:<digest>",
    "migrator": "<repository>@sha256:<digest>",
    "worker": "<repository>@sha256:<digest>",
    "api": "<repository>@sha256:<digest>",
    "web": "<repository>@sha256:<digest>"
  }
}
```

Храните рабочие настройки и состояние в каталоге оператора вне checkout,
например в `/srv/anyko-release`, с правами каталога `0700`. Два файла
конфигурации должны иметь права `0600`.

В `runtime.env` задайте:

| Переменная                                 | Значение                                                                      |
| ------------------------------------------ | ----------------------------------------------------------------------------- |
| `ANYKO_DOMAIN`                             | Публичное DNS-имя без схемы, порта и пути                                     |
| `TRAEFIK_NETWORK`, `TRAEFIK_CERT_RESOLVER` | Сеть и TLS resolver Traefik, по умолчанию `dokploy-network` и `letsencrypt`   |
| `ANYKO_INGRESS_MIDDLEWARE`                 | Имя управляемой политики Traefik с provider, обязательное для обоих маршрутов |
| `POSTGRES_PASSWORD`                        | Случайный пароль из не менее 24 URL-safe символов `A–Z a–z 0–9 . _ ~ -`       |
| `AUTH_SECRET`                              | Случайный ключ Better Auth от 32 символов                                     |
| `LLM_CONFIG_ENCRYPTION_KEY`                | 64 шестнадцатеричных символа                                                  |
| `S3_ENDPOINT`, `S3_BUCKET`                 | HTTPS endpoint S3-compatible провайдера и отдельный приватный рабочий бакет   |
| `S3_ACCESS_KEY`, `S3_SECRET_KEY`           | Рабочие права приложения                                                      |

В рабочем S3-бакете версионирование никогда не включалось. Готовность
проверяется с рабочими credentials через `GetBucketVersioning` и запись,
чтение и удаление синтетического объекта в префиксе `_anyko-readiness/`.
Те же credentials должны иметь объектные права для путей рабочих данных.
Подготовьте отдельный бакет и отдельные права для резервного контура.
Перед запуском подготовьте версионированный внешний журнал по
[процедуре восстановления](recovery.md). API и worker проверяют
версионирование и чтение журнала на старте.

В отдельном `bootstrap.env` задайте `ANYKO_BOOTSTRAP_EMAIL` и
`ANYKO_BOOTSTRAP_PASSWORD` (12–128 символов) в формате `KEY=value`.
Значения читаются буквально. Их получают только одноразовые контейнеры
bootstrap и smoke. Команда bootstrap создаёт владельца и рабочую область
`production`. Повтор с тем же email сохраняет пароль. При другой почте
bootstrap сообщает ошибку. Публичный signup закрыт.
Первое развёртывание и его продолжение выполняют bootstrap до подтверждения
этого шага. Для следующих выпусков передайте актуальные учётные данные smoke
через `--smoke-env-file`. Формат записи email и пароля тот же.

## Запуск и критерии первого выпуска

Traefik должен принимать HTTPS на entrypoint `websecure` и выдавать
сертификат для `ANYKO_DOMAIN`. Compose-маршрут `/api` имеет более высокий
приоритет и сохраняет префикс. Остальные пути идут в Web. Перед запуском
оставьте доступ к домену у технических пользователей. PostgreSQL, Redis,
worker и MinerU остаются внутри Docker. PostgreSQL 18 и Redis используют
постоянные тома.

```sh
python3 infra/deploy/release.py /srv/anyko-release/manifest.json \
  --env-file /srv/anyko-release/runtime.env \
  --bootstrap-env-file /srv/anyko-release/bootstrap.env \
  --source-repository /srv/anyko-release/source.git \
  --ingress-command /usr/local/sbin/anyko-ingress \
  --state-dir /srv/anyko-release/state
```

Исполнитель проверяет манифест и конфигурацию, получает полный комплект
образов, проверяет их Linux-архитектуру, метки SHA и роль. Затем ждёт
готовности PostgreSQL, Redis и MinerU. Один мигратор применяет схему, после
него выполняются публикация базового каталога пакетов и bootstrap. Исполнитель
ждёт готовности worker, затем API и Web. Последний этап через фактический
HTTPS проверяет запрет публичной регистрации, вход и защищённый cookie,
переход Web в рабочую область, поток событий, загрузку растрового PDF,
версию результата MinerU и ожидаемый текст. Smoke запрашивает удаление
синтетического распознавания после успешной проверки.

`--source-repository` указывает на защищённый Git clone с полной историей
и `origin`, настроенным оператором на официальный GitHub-репозиторий Anyko.
Храните права чтения приватного репозитория в учётных данных Git исполнителя.
Тот же clone используют ручной CLI, listener и SSH control. Под блокировкой
допуска исполнитель запрашивает текущий `refs/heads/master` с проверкой TLS,
сверяет точный SHA и Git-предка принятого выпуска. При подтверждённом
устаревании до переключения квитанция становится `stale` и освобождает слот.
При сбое проверки источника `source_unverified` оставляет слот оператору для
повторного `run` или отмены. Начатое переключение продолжает тот же манифест.

Stdout и `state/status.json` содержат ID попытки, SHA, digest манифеста,
проверенные версии, этап и результат. Повтор успешного манифеста возвращает
сохранённый результат. При сбое позднего этапа повтор того же манифеста
пропускает подтверждённую миграцию. При сбое самого мигратора исполнитель
удерживает запуск до операторской сверки состояния схемы. После прерывания
подтвердите остановку прежнего процесса и отсутствие работающего мигратора
перед снятием блокировки `state/running`. Используйте один каталог
состояния для одного Compose-проекта.

Для тестового HTTPS с собственной CA можно указать доверенный сертификат
через `--ca-file`. Доставка из CI использует тот же исполнитель в режиме
зарезервированной попытки.

## Доставка проверенного выпуска

[Workflow выпуска](../../.github/workflows/production-release.yml) реагирует на
успешное завершение `Scaffold CI` для `push` в `kindyakov/anyko:master`. Checkout
и метки всех пяти образов используют `workflow_run.head_sha`. После публикации
workflow сверяет доступность каждого digest в GHCR. Манифест включает два
закреплённых образа инфраструктуры, их версии и `rollbackCompatibility:
unverified`. Это значение требует отдельной проверки совместимости перед
автоматическим откатом.

Workflow резервирует выпуск на VPS через ограниченную SSH-команду и обновляет
`deploy/production`. Продвижение требует исходный SHA в вершине `master` при
первой резервации. В ветку входят только `manifest.json`, `signal.json`,
`compose.yml` и `intake.py`. Commit добавляется к известной вершине. Если
удалённая ветка успела сдвинуться, push останавливается. До сверки результата
попытка удерживает единственный слот. Способ публикации образов и ветки
описан в [документации GitHub Actions](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_run).

Оператор настраивает окружения `production-release` и
`production-release-promotion`, секреты `ANYKO_DEPLOY_PUSH_TOKEN` и
`ANYKO_RELEASE_CONTROL_KEY`, переменные `ANYKO_RELEASE_CONTROL_TARGET`
(`user@host`, порт 22) и `ANYKO_RELEASE_KNOWN_HOSTS` с закреплённым ключом
сервера. Для записи пакетов используется `GITHUB_TOKEN`. Токен для записи
в защищённую `deploy/production` требуется только в окружении promotion.
Ограничьте запись ветки этим издателем. На VPS исполнитель использует свой
credential чтения образов. После проверки конфигурации оператор может
включить выпуск переменной репозитория `ANYKO_PRODUCTION_RELEASE_ENABLED=true`.

Храните доверенный checkout исполнителя отдельно от каталогов Dokploy.
Исполнитель и SSH-команда должны работать с одним Compose-проектом,
каталогом состояния и конфигурацией. Для сервиса с правами Docker можно
использовать следующий запуск под systemd. Группа с GID 10001 должна быть
выделена для IPC, каталог принадлежит оператору и недоступен группе на запись.
Пути хранилищ и минимум свободного места подберите по конфигурации Docker.

```ini
[Service]
Type=simple
User=root
UMask=0077
StandardOutput=null
StandardError=journal
SyslogIdentifier=anyko-production-release
ExecStartPre=/usr/bin/install -d -o root -g 10001 -m 2710 /run/anyko-intake
ExecStart=/usr/bin/python3 -B /opt/anyko/infra/deploy/release.py delivery --env-file /srv/anyko-release/runtime.env --bootstrap-env-file /srv/anyko-release/bootstrap.env --source-repository /srv/anyko-release/source.git --ingress-command /usr/local/sbin/anyko-ingress --state-dir /srv/anyko-release/state --storage-dir /var/lib/docker --minimum-free-gib 20 serve /run/anyko-intake/intake.sock
Restart=on-failure
```

Для отдельного SSH-ключа настройте `restrict,command="..."` на
root-owned wrapper. Wrapper вызывает тот же `release.py delivery` с теми же
фиксированными параметрами и действием `control`. Если ключ принадлежит
непривилегированному пользователю, разрешите через sudo только вызов этого
wrapper без аргументов. `control` читает ограниченный JSON из stdin и
поддерживает резервацию, чтение статуса и сверку успешного результата.

В Dokploy настройте отдельный Docker Compose с GitHub-источником
`kindyakov/anyko`, веткой `deploy/production` и путём `./compose.yml`.
Отключите создание env-файла, isolated deployment, домены и дополнительные
mounts для входа. В поле команды после префикса `docker` задайте:

```sh
compose -p anyko-intake -f compose.yml run --rm -T --no-deps intake
```

Webhook должен отслеживать push только ветки продвижения. Используйте
подписанный GitHub webhook Dokploy. Intake передаёт попытку и digest через
Unix socket. Контейнер работает под UID 10001 с выключенной сетью и
read-only mounts. IPC принимает только эти два поля, а исполнитель берёт
содержимое манифеста из своей резервации. Успех Compose означает
квитанцию доставки. Статус миграции, запуска и smoke сообщает исполнитель.
Поведение команды проверено в изолированном Dokploy v0.31.4 на
`linux/amd64`, образ
`dokploy/dokploy@sha256:5598a24f115f6ace99e4632278761252f1c45f297645bcc9bf7393126b77f4a3`.
Для изолированной проверки использован локальный Git-источник и webhook
Compose с синтетическим событием push. Источник GitHub и провайдера Dokploy
сверьте на целевом VPS перед включением автодоставки.
[Документация настройки Compose](https://docs.dokploy.com/docs/core/docker-compose).

### Повтор и отмена

В командах ниже `anyko-release` обозначает локальный операторский wrapper
над `release.py delivery` с фиксированными путями сервиса и без действия
`control`. ID и digest берутся из workflow либо из `signal.json`.

```sh
anyko-release status "$ATTEMPT" "$MANIFEST_SHA256"
anyko-release run "$ATTEMPT" "$MANIFEST_SHA256"
anyko-release cancel "$ATTEMPT" "$MANIFEST_SHA256"
anyko-release reconcile "$ATTEMPT" "$MANIFEST_SHA256"
```

- После таймаута сначала запросите `status`. Если сигнал потерян и попытка
  `reserved`, повторите доставку того же webhook либо вызовите `run`. При
  `queued` или активном `running` дождитесь результата исполнителя.
- После успешной миграции повтор той же попытки пропускает мигратор.
  При сбое или прерывании самой миграции исполнитель блокирует повтор до
  операторской сверки схемы. При прерванном `running` сначала установите
  состояние дочерних команд Docker и схему.
- После `succeeded` workflow сверяет попытку и завершает резервацию. Если
  workflow не получил ответ, повторный запуск того же workflow читает
  прежнюю попытку и её манифест. Для отмены сначала убедитесь, что исполнение
  остановлено и состояние зависимостей известно. Затем выполните `cancel`
  и отдельно `reconcile`. Для прерванной попытки с последним статусом
  `running` используйте `cancel --after-inspection` после сверки дочерних
  Docker-команд и схемы. Запоздалый intake отклоняется. Сигнал старого
  push может вызвать клонирование актуальной ветки и разбудить только её
  уже зарезервированную попытку.
- Для первого полностью ручного запуска остаётся интерфейс `release.py
MANIFEST ...`. При переходе на доставку из CI, после успешного завершения
  старой попытки, операторский запуск выполняется только через `delivery
run`. В `state/delivery.json` хранятся резервации, а в
  `state/<attempt>.json` — контрольные точки исполнения. Сохраняйте каталог
  при переклонировании ветки и предоставляйте его только исполнителю.

Поведенческая проверка исполнителя:

```sh
python3 -B -m unittest discover -s tests/deployment -v
```

Для локального Redis, отдельно от production:

```sh
docker compose -f infra/compose/local.yml up -d --wait
```

Он слушает только 127.0.0.1:16399. Тесты используют явный адрес; контейнеры и
volume принадлежат проекту `anyko-foundation-local`. Не применять к ним
глобальные prune-команды и не удалять другие Docker-ресурсы.

## Прерванный выкат и откат

Повторяйте `run ATTEMPT MANIFEST_SHA256` для той же зарезервированной
попытки. `status` показывает последнюю сохранённую фазу, включая
`maintenance`, `checkpoint`, `rollback` и `activate`. Повтор сигнала
запускает ещё ожидающую доставку. После начала выполнения он подтверждает
приём, а продолжение запускает оператор через `run`.

Исполнитель сначала проверяет конфигурацию, диск и все образы. После
подтверждения образов повтор использует локальные digest. Для миграции
сохраняется контейнер `PROJECT-migration-ATTEMPT`. Если исполнитель был
прерван внутри миграции, он продолжит только после сверки завершившегося
контейнера с проектом, попыткой, immutable image и успешным кодом выхода.
При отсутствии такой записи оператор сверяет контейнер и журнал миграций.
Сохраняйте контейнер до завершения сверки.

`rollbackCompatibility: {"verifiedAgainst": "MANIFEST_SHA256"}` означает,
что совместимость приложения с изменёнными схемой и каталогом, а также
совместимость заданий и результатов проверены для указанного принятого
манифеста. Значение пригодно при совпадении digest PostgreSQL и Redis.
Оставляйте `unverified`, пока такой проверки нет. Генератор CI по умолчанию
использует `unverified`. `incompatible`, отсутствующее объявление и
объявление для другого предшественника требуют режима обслуживания при
обновлении.

При совместимом отказе после переключения зависимостей или завершения
миграции исполнитель поднимает принятые образы с `--pull never` и ждёт
готовности. `rolled_back` завершает неуспешную попытку, а
`activeManifestSha256` показывает вернувшийся выпуск. `reconcile`
освобождает слот. Схема и данные остаются на достигнутом состоянии.

Для несовместимого обновления укажите исполнителю
`--maintenance-command ABSOLUTE_PATH --operator-storage-file FILE
--encryption-key-ref REF --secrets-ref REF`. Используйте формат файла
операторских прав из процедуры восстановления. Скрипт обслуживания
принадлежит оператору и получает аргументы `ACTION PROJECT ATTEMPT
MANIFEST_SHA256`. Действия повторяемы, ограничены указанным проектом и
возвращают ненулевой код, если подтверждение не получено.

- `close` включает сохраняющийся после перезагрузки барьер ingress. Для
  проверки нового выпуска оставьте доступ только выделенному источнику
  технического HTTPS smoke. Обычные клиенты, запись и постановка заданий
  должны оставаться закрытыми.
- `check` подтверждает действующее ограничение.
- После `check` Compose останавливает Web, API и worker с отведённым
  контейнерам временем для завершения активных запросов и обработок.
- `hold` после остановки проверяет неопределённые внешние
  операции и подтверждает завершение либо удержание работ. Исполнитель
  дополнительно проверяет незавершённые прогоны, группы загрузок и условия
  согласованного снимка. Затем сохраняет и проверяет точку прежнего выпуска
  через резервное хранилище. `recoveryPoint` появляется до запуска мигратора.
- `state` возвращает JSON с полями `web` и `api`. Значения `technical`
  подтверждают доступ только с выделенного внешнего источника и отказ
  обычному внешнему клиенту. Значения `open` подтверждают публичный доступ.
  Сверяйте действующие middleware и фактические внешние пробы обоих маршрутов.
  До первого запуска эти маршруты подготавливаются на Traefik оператором.
- `open` идемпотентно открывает обе записи после сохранения разрешения в
  `accepted.json`. После сбоя исполнитель читает фактическое состояние обеих
  записей до повтора действия. Для первого выпуска `open` разрешает только
  отдельный операторский `delivery activate-first`.

При сбое исполнитель сохраняет режим обслуживания и останавливает
прикладные сервисы. Если процесс прерван, закрытие ingress обеспечивается
постоянной настройкой площадки. Сверьте `status` и журнал, сохраните
ограничение до решения о продолжении или отдельном восстановлении.

Перед мутацией исполнитель синхронно записывает `external-command.json`.
Клиента Docker или psql в Linux контролирует отдельный процесс с дедлайном,
который удерживает flock до остановки своей группы. Запись удерживает допуск
выпуска, восстановления и очистки после завершения локального клиента.
Сверьте контейнер, daemon или сессию PostgreSQL и фактический результат
указанной операции. После терминальной сверки передайте ID попытки,
digest манифеста и `operationId` из квитанции в локальный
`delivery reconcile-external ATTEMPT DIGEST --operation-id ID --terminal-evidence REF`.
При interrupted open эта команда сначала закрывает и независимо сверяет
обе технические записи. Если закрытие невозможно подтвердить, исполнитель
пытается остановить Web, API и worker и сохраняет квитанцию. Перед повторным
открытием подтвердите техническое ограничение, здоровье приложений и smoke.
Адаптер `close` должен отменять последствия завершённого предыдущего
`open` для обеих записей указанного проекта и быть идемпотентным.

После публикации образов обычный CI завершает claim от имени конкретного
run attempt и привязывает digest исходного артефакта. Исполнитель освобождает
завершённый claim, если защищённый upstream отклонил устаревший SHA.
При прерванной или
неопределённой публикации сохраняйте claim до проверки завершения
указанного run attempt и его мутаций GHCR. После проверки вызовите
`delivery abandon-publication ATTEMPT RUN_ID-RUN_ATTEMPT --terminal-evidence REF`.

Оператор может передать `publish --compatibility-proof FILE` с закрытым JSON,
содержащим `candidateManifestSha256` (digest байтов полного манифеста со
значением `unverified`), `previousManifest` (точные исходные байты прежнего
манифеста в JSON-строке) и `approval` (ссылку на согласованную проверку).
Для уже собранного кандидата используйте
`publish.py approve-compatibility CANDIDATE PROOF MANIFEST`. Передайте тот же
файл через `delivery --compatibility-proof PROOF` на хосте. Исполнитель сверяет
согласование с кандидатом, принятым предшественником и digest PostgreSQL и Redis
перед автоматическим откатом. Операторское восстановление точки выполняется
отдельно по [процедуре восстановления](recovery.md).

CI сначала сохраняет исходный манифест артефактом publish job. Настройте
обязательное одобрение в GitHub Environment `production-release-promotion`.
Для двух окружений задайте одинаковый закрытый `ANYKO_PUBLICATION_KEY`
из случайных данных длиной от 32 символов. Для согласованного совместимого
SHA задайте `ANYKO_RELEASE_COMPATIBILITY_SHA` и поместите описанный выше proof
в секрет `ANYKO_ROLLBACK_COMPATIBILITY_PROOF` окружения promote. Approver
использует точные байты артефакта того же run и точный принятый манифест VPS.
Исполнитель получает защищённую копию proof через `--compatibility-proof`.
Для остальных SHA approve/promotion сохраняет исходную отметку `unverified`.

Для отчёта об очистке читайте под блокировкой проекта
`accepted.json` (`project`, `current` и `previous`, исходные строки
манифестов), `delivery.json` с ожидающей попыткой и её манифестом, а
также опубликованные каталоги резервных точек с полем `images`. На
хосте со старым исполнителем принятые доставки до первого обновления
`accepted.json` доступны в журнале резервации и квитанциях `succeeded`.

Процедура, отчёты и проверка прав описаны в [очистке образов VPS и GHCR](image-cleanup.md).
Для старого ручного релиза повторите запуск с его точным манифестом,
чтобы записать принятые digest.

## Хранение логов

Compose передаёт вывод API, worker, MinerU, Web и Redis через journald driver
с неблокирующей доставкой и буфером 4 MiB на контейнер. Тег
`anyko-production-<service>` сохраняется при пересоздании контейнера.
Выделите один production-проект на этот тег на выделенном VPS.
MinerU сохраняет структурированные события запроса обработки и коды ошибки,
а вывод OCR SDK, Uvicorn и его access log отключены в production.
События исполнителя идут в stderr, квитанции команд остаются в stdout.
Для ручного запуска или `delivery run` из Bash от root направьте stderr в тот же тег,
добавив `2> >(systemd-cat --identifier=anyko-production-release)` к команде.

На подготовленном VPS оператор устанавливает профиль и применяет его до
запуска Compose:

```sh
sudo install -D -m 0644 infra/diagnostics/60-anyko-journal.conf /etc/systemd/journald.conf.d/60-anyko.conf
sudo systemctl restart systemd-journald
sudo journalctl --flush
systemd-analyze cat-config systemd/journald.conf
sudo journalctl --disk-usage
```

Проверьте итоговые `Storage=persistent`, `SystemMaxUse=2G`,
`SystemKeepFree=1G`, `MaxRetentionSec=14day` и `MaxFileSec=1day` с учётом всех
drop-in. Бюджет относится ко всему persistent-журналу выделенного VPS.
Journald удаляет архивные файлы, поэтому активные файлы и старые накопленные
журналы нужно учитывать при проверке фактического размера. Ротация, резерв
диска и rate limiting могут сократить историю. Полная потеря VPS уничтожает
эту историю.

## Ограниченное чтение агентом

Оператор устанавливает `scripts/read-logs.py` как root-owned
`/usr/local/libexec/anyko-read-logs.py`; каталог и файл не доступны на запись
пользователю диагностики. Установить Python 3.10+ и проверить абсолютный путь
`/usr/bin/journalctl`.

Для отдельного пользователя `anyko-logs` добавить узкое sudoers-правило
через `visudo`, проверить синтаксис и владельцев всех родительских каталогов:

```text
anyko-logs ALL=(root) NOPASSWD: /usr/bin/python3 -I /usr/local/libexec/anyko-read-logs.py
```

Его единственный SSH-ключ получает forced command, остальные способы входа
не включаются. Пример записи authorized_keys (подставить публичный ключ):

```text
restrict,command="/usr/bin/sudo -n /usr/bin/python3 -I /usr/local/libexec/anyko-read-logs.py" ssh-ed25519 PUBLIC_KEY
```

Не добавлять пользователя в docker, adm, systemd-journal или sudo. Не выдавать
полный Dokploy API key. Forced command не исполняет переданную клиентом shell
команду. Запрос передаётся как JSON в stdin; клиент должен закрывать stdin
после запроса. Reader ограничивает всё выполнение 25 секундами, включая
ожидание stdin; Linux entry point использует SIGALRM.

Пример stdin:

```json
{
  "service": "worker",
  "environment": "production",
  "correlationId": "probe-123",
  "limit": 200
}
```

Разрешены сервисы api, worker, mineru, release, web, redis и среды production, staging. Без
дат берутся последние 30 минут; since/until — ISO timestamp с timezone,
интервал не более суток. Фильтры `requestId`, `correlationId`, `jobId`,
`errorDigest`, `release`, `releaseAttempt`, `phase` и `event` сравниваются
буквально. Логи возвращаются от новых к старым. Последняя
JSONL-запись summary содержит scanned, returned и truncated. Scope сервиса
проверяется повторно после journalctl. Поиск ограничен записями с доверенным
`_UID=0` от rootful Docker или исполнителя, который пишет от root.
Reader выдаёт только поля событий из
разрешённого списка. Текстовый crash-вывод даёт `parseStatus: "text"` без
самого текста. Oversized или повреждённые записи отмечаются усечением в summary.

Для сбоя обработки выполните запросы с тем же историческим интервалом:

1. `{"service":"api","requestId":"<код обращения>"}` возвращает `failure`
   и `correlationId`.
2. `{"service":"worker","correlationId":"<correlationId>"}` возвращает
   события обработки и `jobId`.
3. `{"service":"mineru","correlationId":"<correlationId>","jobId":"<jobId>"}`
   возвращает `processorAttempt` и `errorCode`, если запрос дошёл до
   обработки. При недоступном MinerU исход сбоя остаётся в worker.

Для выпуска возьмите `sourceSha` и `attempt` из квитанции. Запрос
`{"service":"release","release":"<sourceSha>","releaseAttempt":"<attempt>"}`
возвращает фазы этой попытки. Добавьте `"phase":"migrate"` или
`"phase":"smoke"`, чтобы увидеть `outcome`, безопасный `errorCode`
и код возврата Docker при его отказе.

Reader ограничивает запрос 8 KiB, число просмотренных строк 5000, ответ 1000
событиями/2 MiB, journal subprocess 15 секундами и 8 MiB временного файла.
Доступная история не обязана содержать каждое событие; усечённую выдачу нельзя
интерпретировать как доказанное отсутствие ошибки. Подтверждения из journald
не заменяют проверки полноты доставки stdout.

## Приёмка на реальном сервере

Для первого выпуска выполните [приёмку перед открытием доступа](first-release-acceptance.md).

До объявления release готовым проверить реальные health endpoints, выполнение
задания, reconnect Redis и остановку процессов. Для приёмки журнала создайте
событие синтетической обработки и сбоя выпуска. Сохраните их идентификаторы,
время и boot ID (`cat /proc/sys/kernel/random/boot_id`). После пересоздания
контейнера прочитайте обе цепочки ограниченным ключом. После запланированного
reboot подтвердите смену boot ID и повторите те же запросы за исходный интервал.
Сравните вывод `journalctl --disk-usage` и параметры журнала до и после.
Проверить отказ произвольного SSH-command, PTY, forwarding, чужого scope
и слишком широкого интервала. Проверить поведение при недоступном журнале и
превышении лимитов. Эти действия данным документом не объявлены выполненными.
