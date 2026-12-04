# packages/backend

Серверная предметная часть: модули-владельцы данных, сценарии нескольких владельцев, профиль БФЛ и единственная сборка для API и worker. Транспорт (HTTP, BullMQ) живёт в приложениях; backend не импортирует `@anyko/contracts`, BullMQ, ioredis и Elysia.

## Устройство

```text
src/modules/<name>/      владелец данных: index.ts (фасад и типы), module.ts (createXModule),
                         domain/, application/ (файл на команду или запрос), infrastructure/
src/workflows/<process>/ сценарии нескольких модулей через фасады и UnitOfWork
src/profiles/            общие схемы анализа и профили обработки; без I/O, Prisma и env
src/profiles/bfl/        комплекты, поля, план и политика агента БФЛ, инструкции и правила проверки
src/platform/            ошибки, scope, ID, часы, транзакции, определения заданий, storage
src/runtime/             createBackend, BackendConfig, реестр заданий — composition root
tests/                   unit-тесты пакета и tests/integration на PostgreSQL
```

[Карта модулей backend](../../docs/engineering/backend-modules.md) описывает владельцев всех модулей, размещение кода агентов и подключение нового профиля. Подготовка и публикация бланков описана в [README бланков](src/modules/templates/assets/README.md).

Профили перечислены в [registered-profiles.ts](src/profiles/registered-profiles.ts). Runtime выбирает профиль по версии пакета работы. Тексты и подсказки для БФЛ находятся в [instructions](src/profiles/bfl/instructions/analysis-steps.md), а правила принятия сведений — в evidence и obligations внутри профиля.

Внутри пакета `#backend/` ведёт от `src/` через `imports` в package.json. Например, `#backend/platform/ids` открывает `src/platform/ids.ts`, а `#backend/platform/scope/index` — `src/platform/scope/index.ts`. Для соседних файлов достаточно относительного импорта. Другие пакеты используют публичные экспорты `@anyko/backend`.

## Как добавлять

Таблица рецептов — [backend.md](../../docs/engineering/backend.md#как-добавлять): команда, сценарий, задание, модуль, интеграция, код ошибки. Дополнительно:

- **Unit-тест** лежит рядом с кодом и вписывается в команду из корневого `package.json` (`test:works` и соседние); без этого он не запускается.
- **Предел, таймаут или параллелизм** приходит через `BackendConfig` из env процесса, а не числом в коде ([правила кода](../../docs/engineering/code-rules.md#ошибки-и-побочные-эффекты)).
- **Промпт, инструмент агента или проверка кандидатов:** сначала класс ошибки по [правилу ответов модели](../../docs/engineering/code-rules.md#ответы-модели).
- **Новая версия бланка или пакета:** [README бланков](src/modules/templates/assets/README.md) и [ADR 0012](../../docs/adr/0012-processing-profiles-and-package-descriptions.md).

## Правила

[Серверная часть](../../docs/engineering/backend.md) — уровни, импорты, модуль, ошибки, задания, тесты. [Данные и задания](../../docs/engineering/data-and-jobs.md) — владение таблицами, транзакции, outbox. [Работы и модели](../../docs/engineering/work-pipeline.md) — конвейер анализа, агент, пределы, SSE. Границы проверяет `.dependency-cruiser.cjs`; новое межмодульное ребро добавляется туда и обсуждается на review.
