# Graph Report - spec-102-review-fixes  (2026-11-30)

## Corpus Check
- 1024 files · ~528,013 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 29 file(s) not represented in the graph (top: (none) 7, .ttf 5, .example 4)

## Summary
- 5949 nodes · 17018 edges · 234 communities (205 shown, 29 thin omitted)
- Extraction: 98% EXTRACTED · 2% INFERRED · 0% AMBIGUOUS · INFERRED: 424 edges (avg confidence: 0.89)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `94db59cd`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- web/package.json
- package.json
- run-local.test.mjs
- release.py
- MVP: автоматизация подготовки заявления о банкротстве физического лица
- agents/index.ts
- Правила написания кода
- pull_request_template.md
- Архитектура Anyko
- launcher.py
- routes/works/index.ts
- document-workspace.tsx
- api/package.json
- agents/domain.md
- agents/triage-labels.md
- worker/package.json
- eslint-config/package.json
- scripts
- compilerOptions
- compilerOptions
- Issue tracker: GitHub
- modules/documents/index.ts
- exports
- web/tsconfig.json
- template-filling.ts
- Проверка качества
- Process
- idempotency/index.ts
- logger/package.json
- processing/index.ts
- workspaces
- server.json
- api/tsconfig.json
- worker/tsconfig.json
- creditor-registry.ts
- access.test.ts
- library.json
- smoke-windows-migrator.mjs
- ref_react
- dependencies
- architecture/tsconfig.json
- backend/package.json
- backend/tsconfig.json
- logger/tsconfig.json
- delivery.py
- database/package.json
- call.ts
- contracts/package.json
- processing-profiles.ts
- api-design.test.ts
- llm/package.json
- WorkspaceScope
- http/route.ts
- WorkError
- Первая вертикаль обработки документов
- catalog-deletion.ts
- access/index.ts
- contracts/tsconfig.json
- database/tsconfig.json
- scripts/tsconfig.json
- integration/tsconfig.json
- routes/documents/index.ts
- dependencies
- logger/src/index.ts
- calendar-date.ts
- .run
- devDependencies
- exports
- tests/idempotency.test.ts
- connection-form.tsx
- connections/module.ts
- application/chat.ts
- integration/idempotency.test.ts
- ref_bun_test
- src/works/index.ts
- facts/index.ts
- boundaries.test.ts
- automatic-value.ts
- stage-windows-migrator.mjs
- live-events.test.ts
- dev.mjs
- devDependencies
- fields.tsx
- WorkProcessingStore
- catalog/schemas.ts
- teach/SKILL.md
- startJobWorker
- jobs/index.ts
- scroll-sync.ts
- tempfile
- Codebase Design
- stage-windows-mineru.mjs
- journeys.spec.ts
- Решение
- src/works/index.ts
- ref_node_fs
- Серверная часть
- analysis-step.ts
- WorkDeletionStore
- modules/works/index.ts
- recovery.py
- PublishTest
- continue-session.ts
- database/src/index.ts
- app.ts
- llm/tsconfig.json
- profiles/fields.ts
- ref_node_path
- build-windows-portable.mjs
- [file]/route.ts
- apps/api
- Anyko — брендбук
- candidate-list.tsx
- common/index.ts
- Примеры v2
- bfl/fields.ts
- During the session
- exports
- build-windows-web.mjs
- read-logs.py
- deep-sky.ts
- HTML Report Format
- deletion-journal.ts
- packages/database
- AGENTS.md
- workspace-states.tsx
- template.sh
- works.test.ts
- packages/eslint-config
- Ask Matt
- correlationId
- Diagnosing Bugs
- ui/package.json
- work-review/edit-values.ts
- create-backend.ts
- render.ts
- document-viewer.tsx
- write-actions.ts
- Test-Driven Development
- session-gate.ts
- check-project.mjs
- reconcile-obligations.ts
- Process
- eslint.config.mjs
- ReleaseTest
- writing-for-agents/SKILL.md
- Principles
- stage-windows-release.mjs
- packages/document-values
- packages/llm
- Out-of-Scope Knowledge Base
- start.ts
- Button
- devDependencies
- pdf_ocr.py
- wayfinder/SKILL.md
- Данные, доступ и фоновые задания
- Examples
- connections/endpoints.ts
- DocumentStore
- to-spec/SKILL.md
- black-hole-renderer.ts
- approval
- Triage
- catalog-document-deletion.ts
- json
- RegistryCleanupTest
- e2e/tsconfig.json
- processing-profiles.ts
- smoke-windows-components.mjs
- Process
- ui/tsconfig.json
- document-values/tsconfig.json
- PdfRecoveryReview
- Process
- <Questionnaire title>
- image_cleanup.py
- Issue tracker: GitHub
- work-screen.tsx
- llm/src/index.ts
- bootstrap.mjs
- stage-windows-web.mjs
- architecture.md
- FakeEventSource
- Sections
- agent-github.mjs
- rehearse_recovery.py
- paintBlackHole
- Каталог HTTP API
- ProcessorReview
- packages/backend
- bfl-acceptance.test.ts
- packages/contracts
- 0010-shared-source-document-catalog.md
- hitl-loop.template.sh
- GLOSSARY.md Format
- implement-spec/SKILL.md
- CREDITS.md
- Приёмочный комплект БФЛ
- result-preview.tsx
- .test_exact_local_delete_preserves_stopped_shared_and_offline_previous
- scripts
- Endpoint
- Заполнение заявления о банкротстве гражданина
- VisualExportReview
- Решение
- Устройство репозитория
- bfl-creditor-registry.md
- Направления развития Anyko
- callApi
- processor.py
- Размещение и эксплуатация
- 0012-processing-profiles-and-package-descriptions.md
- job-host.test.ts
- setup.ts
- packages/typescript-config
- Работы, модели и заполнение документа
- Проверка тестов, написанных агентом
- Язык Anyko
- Инженерная основа Anyko
- work-list.tsx

## God Nodes (most connected - your core abstractions)
1. `Button()` - 124 edges
2. `WorkspaceScope` - 114 edges
3. `createBackend()` - 103 edges
4. `scripts` - 67 edges
5. `callApi()` - 61 edges
6. `WorkId` - 60 edges
7. `@tanstack/react-query` - 59 edges
8. `Tx` - 58 edges
9. `Notice()` - 55 edges
10. `WorkError` - 52 edges

## Surprising Connections (you probably didn't know these)
- `Повтор команд и журнал действий` --references--> `provisionLocalAccess()`  [INFERRED]
  docs/engineering/backend.md → packages/backend/src/modules/access/infrastructure/auth.ts
- `Контракт процессора` --references--> `createMineruParser()`  [INFERRED]
  docs/engineering/mineru.md → packages/backend/src/modules/documents/infrastructure/mineru.ts
- `HTTP по endpoint-описаниям` --references--> `conflict()`  [INFERRED]
  docs/adr/0009-backend-architecture.md → packages/backend/src/modules/templates/infrastructure/publish-packages.ts
- `Ошибки` --references--> `conflict()`  [INFERRED]
  docs/engineering/backend.md → packages/backend/src/modules/templates/infrastructure/publish-packages.ts
- `Правила зависимостей` --references--> `Tx`  [INFERRED]
  docs/engineering/repository.md → packages/backend/src/platform/transactions/index.ts

## Import Cycles
- None detected.

## Communities (234 total, 29 thin omitted)

### Community 0 - "web/package.json"
Cohesion: 0.08
Nodes (24): @anyko/contracts, @anyko/document-values, @anyko/logger, @anyko/typescript-config, @base-ui/react, lucide-react, react, @tanstack/react-form (+16 more)

### Community 1 - "package.json"
Cohesion: 0.06
Nodes (32): @anyko/backend, @anyko/contracts, @anyko/database, @anyko/llm, @anyko/logger, @anyko/typescript-config, @aws-sdk/client-s3, better-auth (+24 more)

### Community 2 - "run-local.test.mjs"
Cohesion: 0.17
Nodes (13): createLogWriter(), main(), stop(), tee(), parseLaunchArgs(), root, createTerminalLog(), consume() (+5 more)

### Community 3 - "release.py"
Cohesion: 0.11
Nodes (43): descriptor(), CommandOutcomeUnknown, mutation_receipt(), run_client(), accepted_releases(), activate_first(), state(), activate_ingress() (+35 more)

### Community 4 - "MVP: автоматизация подготовки заявления о банкротстве физического лица"
Cohesion: 0.11
Nodes (18): 10. Крупные задачи разработки, 11. Критерии готовности MVP, 12. Что остаётся определить и что отложено, 13. Технические ориентиры, 1. Цель и границы продукта, 2. Принятые решения, 3. Пользовательский сценарий, 4. Архитектура (+10 more)

### Community 5 - "agents/index.ts"
Cohesion: 0.06
Nodes (39): AgentTimelineEntry, ChatDelta, ChatProgress, ChatProgressFeed, chatProgressSchema, ProgressRow, ChecklistSuggestion, checklistSuggestionSchema (+31 more)

### Community 6 - "Правила написания кода"
Cohesion: 0.33
Nodes (6): Зависимости и читаемость, Ответственности и интерфейсы, Ответы модели, Ошибки и побочные эффекты, Правила написания кода, Типы и границы данных

### Community 7 - "pull_request_template.md"
Cohesion: 0.40
Nodes (4): Доказательства, Изменение контроля, Независимое рассмотрение, Поведение и источник требования

### Community 8 - "Архитектура Anyko"
Cohesion: 0.22
Nodes (9): 1. Выбранная структура, 2. Компоненты и границы, 3. Поток обработки, 4. Контракты и интеграции, 5. Размещение, 6. Проверка при реализации, 7. Расширение продукта, 8. Продолжение агентской сессии (+1 more)

### Community 9 - "launcher.py"
Cohesion: 0.09
Nodes (20): allow_restricted_user(), BasicLimits, command(), create_job(), create_mutex(), ExtendedLimits, initialize_database(), invoke() (+12 more)

### Community 10 - "routes/works/index.ts"
Cohesion: 0.04
Nodes (69): Sent, session, fieldKeySchema, fieldRowSchema, fieldValueSchema, fieldValuesSchema, pageResponseSchema(), agentHistoryEvent (+61 more)

### Community 11 - "document-workspace.tsx"
Cohesion: 0.05
Nodes (102): invalidateDocumentCatalog(), fileChecksum(), findUploadMatches(), actionNotice(), unavailableCatalogFiles(), describeDocumentError(), documentTexts, recognitionFailureText() (+94 more)

### Community 12 - "api/package.json"
Cohesion: 0.07
Nodes (27): dependencies, @anyko/backend, @anyko/contracts, @anyko/logger, elysia, zod, devDependencies, @anyko/typescript-config (+19 more)

### Community 15 - "worker/package.json"
Cohesion: 0.06
Nodes (33): dependencies, @anyko/backend, @anyko/llm, @anyko/logger, bullmq, ioredis, zod, devDependencies (+25 more)

### Community 16 - "eslint-config/package.json"
Cohesion: 0.09
Nodes (22): exports, ./base, ./frontend, ./server, eslint, @eslint/js, eslint-plugin-jsx-a11y-x, eslint-plugin-react-hooks (+14 more)

### Community 17 - "scripts"
Cohesion: 0.03
Nodes (67): scripts, access:provision-local, agent:github, api:catalog, artifacts:migrate, boundaries, build, build:windows (+59 more)

### Community 18 - "compilerOptions"
Cohesion: 0.17
Nodes (11): compilerOptions, exactOptionalPropertyTypes, forceConsistentCasingInFileNames, module, moduleResolution, noEmit, noUncheckedIndexedAccess, skipLibCheck (+3 more)

### Community 19 - "compilerOptions"
Cohesion: 0.17
Nodes (11): compilerOptions, allowJs, esModuleInterop, incremental, isolatedModules, jsx, lib, plugins (+3 more)

### Community 20 - "Issue tracker: GitHub"
Cohesion: 0.06
Nodes (30): Before exploring, read these, Domain Docs, File structure, Flag ADR conflicts, Use the glossary's vocabulary, Conventions, Issue tracker: GitHub, Pull requests as a triage surface (+22 more)

### Community 21 - "modules/documents/index.ts"
Cohesion: 0.05
Nodes (78): deleteDocument(), documents, failed, queued, store(), unused(), listDocuments(), listPendingDeletions() (+70 more)

### Community 22 - "exports"
Cohesion: 0.25
Nodes (7): exports, ./base.json, ./library.json, ./next.json, ./server.json, name, private

### Community 23 - "web/tsconfig.json"
Cohesion: 0.22
Nodes (8): compilerOptions, paths, plugins, types, exclude, extends, include, @anyko/typescript-config/next.json

### Community 24 - "template-filling.ts"
Cohesion: 0.07
Nodes (72): checklistWithContracts, capitals(), formatBankruptcyMoney(), formatBankruptcyScalar(), formatCreditorText(), normalCase(), normalizedPersonName(), russianQuotes() (+64 more)

### Community 25 - "Проверка качества"
Cohesion: 0.25
Nodes (8): Границы тестовых сред, Доказательства, Инструменты и обязательность, Как проектировать проверку правила, Проверка качества, Проверка самого контроля и исключения, Три уровня проверки, Что тестируем

### Community 26 - "Process"
Cohesion: 0.07
Nodes (25): 1. State the question, 2. Isolate the logic in a portable module, 3. Build the shareable HTML file, 4. Hand it over, 5. Capture the answer and the prototype, Anti-patterns, Logic Prototype, Process (+17 more)

### Community 27 - "idempotency/index.ts"
Cohesion: 0.11
Nodes (27): KeyedResponse, RouteEnv, memoryIdempotency(), Row, AcquireInput, AcquireOutcome, CommandResponse, CreatedResource (+19 more)

### Community 29 - "logger/package.json"
Cohesion: 0.10
Nodes (19): dependencies, pino, devDependencies, @anyko/typescript-config, @types/bun, typescript, @typescript/native, exports (+11 more)

### Community 30 - "processing/index.ts"
Cohesion: 0.08
Nodes (45): Единый механизм запусков, Выкат #22 в окно обслуживания, Выкат заданий и очередей, Выкат общего каталога (#44), AgentsModule, AgentsPorts, AgentsDeps, ConnectionsModule (+37 more)

### Community 31 - "workspaces"
Cohesion: 0.13
Nodes (14): entry, ignoreDependencies, entry, ignore, ignoreBinaries, entry, ignore, ignoreDependencies (+6 more)

### Community 33 - "server.json"
Cohesion: 0.40
Nodes (4): compilerOptions, types, extends, ./base.json

### Community 34 - "api/tsconfig.json"
Cohesion: 0.50
Nodes (3): extends, include, @anyko/typescript-config/server.json

### Community 36 - "worker/tsconfig.json"
Cohesion: 0.50
Nodes (3): extends, include, @anyko/typescript-config/server.json

### Community 37 - "creditor-registry.ts"
Cohesion: 0.11
Nodes (29): authorisedCreditorQuery(), Candidate, supportedQuery(), verifiedQuery(), CreditorLookup, creditorLookupInput, creditorNameKey(), creditorNameSchema (+21 more)

### Community 38 - "access.test.ts"
Cohesion: 0.11
Nodes (19): documentResponseSchema, getSession, rights, rightSchema, ADR-0009, membershipSchema, sessionResponseSchema, workResponseSchema (+11 more)

### Community 40 - "smoke-windows-migrator.mjs"
Cohesion: 0.14
Nodes (10): appdata, bin, data, env, identity, infra, migrator, migratorSource (+2 more)

### Community 41 - "ref_react"
Cohesion: 0.04
Nodes (62): WorkPage(), Content, NextStep(), Tone, tones, captionTones, Meta, stepMeta() (+54 more)

### Community 42 - "dependencies"
Cohesion: 0.09
Nodes (23): dependencies, @anyko/contracts, @anyko/document-values, @anyko/logger, @anyko/ui, @base-ui/react, docx-preview, katex (+15 more)

### Community 43 - "architecture/tsconfig.json"
Cohesion: 0.50
Nodes (3): extends, include, ../../packages/typescript-config/server.json

### Community 44 - "backend/package.json"
Cohesion: 0.10
Nodes (19): @anyko/database, @anyko/document-values, @anyko/llm, @anyko/logger, @anyko/typescript-config, @aws-sdk/client-s3, better-auth, @better-auth/prisma-adapter (+11 more)

### Community 45 - "backend/tsconfig.json"
Cohesion: 0.50
Nodes (3): extends, include, @anyko/typescript-config/server.json

### Community 46 - "logger/tsconfig.json"
Cohesion: 0.50
Nodes (3): extends, include, @anyko/typescript-config/server.json

### Community 47 - "delivery.py"
Cohesion: 0.19
Nodes (14): atomic_json(), Busy, Delivery, project_lock(), read_json(), receive_connections(), receive_signal(), serve() (+6 more)

### Community 48 - "database/package.json"
Cohesion: 0.06
Nodes (30): dependencies, pg, @prisma/adapter-pg, @prisma/client, @prisma/client-runtime-utils, devDependencies, @anyko/typescript-config, prisma (+22 more)

### Community 49 - "call.ts"
Cohesion: 0.07
Nodes (43): chatProgressKey(), useChatProgress(), useWorkEvents(), WorkLive, BodyField, CallArgs, callFileApi(), CallOptions (+35 more)

### Community 50 - "contracts/package.json"
Cohesion: 0.08
Nodes (24): dependencies, zod, devDependencies, @anyko/typescript-config, @types/bun, typescript, @typescript/native, exports (+16 more)

### Community 51 - "processing-profiles.ts"
Cohesion: 0.06
Nodes (65): readTemplateAsset(), conflict(), publishPackages(), readPublishedPackages(), RegisteredPublication, templateCatalogData(), bytes, requireTemplate() (+57 more)

### Community 52 - "api-design.test.ts"
Cohesion: 0.07
Nodes (36): actions, address(), boundedDirectories, collections, declaredOverlaps, entries, Entry, globals (+28 more)

### Community 53 - "llm/package.json"
Cohesion: 0.09
Nodes (21): dependencies, @ai-sdk/openai-compatible, zod, devDependencies, @anyko/typescript-config, @types/bun, typescript, @typescript/native (+13 more)

### Community 54 - "WorkspaceScope"
Cohesion: 0.04
Nodes (43): Доверенный scope и права, works, DocumentsCommands, DocumentsQueries, FactsCommands, FactsQueries, createGeneration(), listGenerations() (+35 more)

### Community 55 - "http/route.ts"
Cohesion: 0.11
Nodes (24): BodyOf, checkedJson(), createRoute(), FileResult, idempotencyKeyOf(), inputCode(), isFileResult(), ParsedPart (+16 more)

### Community 56 - "WorkError"
Cohesion: 0.10
Nodes (43): FactEvidence, FactsPorts, WorkError, WorkSourceRow, WorkSources, WorkSummary, AffectedWork, ChangeContext (+35 more)

### Community 57 - "Первая вертикаль обработки документов"
Cohesion: 0.11
Nodes (17): HTTP и данные, Артефакт и изображения, Запуск, Первая вертикаль обработки документов, Проверка, Удаление, HTTP и `/api/v1`, MinerU и RouterAI: граница совместимости (+9 more)

### Community 58 - "catalog-deletion.ts"
Cohesion: 0.06
Nodes (58): createAgentChatStore(), createAgentHistoryStore(), agentSessionStoreFor(), Connection, createAgentSessionStore(), Connection, createDocumentCommands(), lockLiveDocumentForResponse() (+50 more)

### Community 59 - "access/index.ts"
Cohesion: 0.14
Nodes (22): access, member, ownerOnlyRights, rightsForRole(), AccessSession, issueScope(), scopeFor(), AccessOptions (+14 more)

### Community 60 - "contracts/tsconfig.json"
Cohesion: 0.50
Nodes (3): extends, include, @anyko/typescript-config/library.json

### Community 61 - "database/tsconfig.json"
Cohesion: 0.50
Nodes (3): extends, include, @anyko/typescript-config/server.json

### Community 62 - "scripts/tsconfig.json"
Cohesion: 0.50
Nodes (3): extends, include, @anyko/typescript-config/server.json

### Community 63 - "integration/tsconfig.json"
Cohesion: 0.50
Nodes (3): extends, include, ../../packages/typescript-config/server.json

### Community 64 - "routes/documents/index.ts"
Cohesion: 0.06
Nodes (46): imageHeaders(), imageIndex(), sourceFileHeaders(), documentRoutes(), presentDocumentResult(), documentSummary(), workEventStream(), presentWork() (+38 more)

### Community 65 - "dependencies"
Cohesion: 0.13
Nodes (15): dependencies, @anyko/database, @anyko/document-values, @anyko/llm, @anyko/logger, @aws-sdk/client-s3, better-auth, @better-auth/prisma-adapter (+7 more)

### Community 66 - "logger/src/index.ts"
Cohesion: 0.04
Nodes (53): DocumentParser, SourceStorage, createS3Storage(), createSourceCleanup(), BackendConfig, connectionApi(), db, encryptionKey (+45 more)

### Community 67 - "calendar-date.ts"
Cohesion: 0.06
Nodes (50): CalendarDate, formatCalendarDate(), hundreds, local, localDate, monthNames, months, ordinalGenitive() (+42 more)

### Community 70 - ".run"
Cohesion: 0.16
Nodes (3): Processor, ZipWriter, PdfTableOrigins

### Community 71 - "devDependencies"
Cohesion: 0.13
Nodes (15): devDependencies, @anyko/typescript-config, happy-dom, @happy-dom/global-registrator, tailwindcss, @tailwindcss/postcss, @testing-library/dom, @testing-library/react (+7 more)

### Community 72 - "exports"
Cohesion: 0.15
Nodes (13): exports, ./access, ./connections, ./documents, ./errors, ./idempotency, ./ids, ./jobs (+5 more)

### Community 73 - "tests/idempotency.test.ts"
Cohesion: 0.12
Nodes (15): createApp(), authRoutes(), remove(), Analyze, appWith(), run(), withServer(), logger (+7 more)

### Community 74 - "connection-form.tsx"
Cohesion: 0.07
Nodes (41): ConnectionsPage(), clientReady(), emailSchema, passwordSchema, serverReady(), SignIn(), subscribe(), connectionKeys (+33 more)

### Community 75 - "connections/module.ts"
Cohesion: 0.17
Nodes (11): AuditModule, input, currentConnection(), LlmConfiguration, LlmSettingsInput, LlmSettingsStore, revokeConnection(), persistConnection() (+3 more)

### Community 76 - "application/chat.ts"
Cohesion: 0.06
Nodes (34): AgentChatMessage, AgentChatStore, AgentChecklistChange, AgentChecklistWrite, AgentFieldChange, AgentFieldWrite, AgentWriteReceipt, ChatRef (+26 more)

### Community 77 - "integration/idempotency.test.ts"
Cohesion: 0.13
Nodes (10): createIdempotencyMaintenanceStore(), IdempotencyMaintenanceStore, api, clock, current, db, logger, owned (+2 more)

### Community 78 - "ref_bun_test"
Cohesion: 0.05
Nodes (70): manrope, metadata, onest, RootLayout(), Providers(), WorkspaceLayout(), AppShell(), renderShell() (+62 more)

### Community 79 - "src/works/index.ts"
Cohesion: 0.11
Nodes (26): analysisRuns(), groupSteps(), Run, runProgress(), Step, Run, Step, visionVisuals() (+18 more)

### Community 80 - "facts/index.ts"
Cohesion: 0.06
Nodes (57): acceptRunCandidates(), Candidate, ref, confirmValues(), editValues(), projectRunFacts(), RunProposals, readAnalysisFacts() (+49 more)

### Community 81 - "boundaries.test.ts"
Cohesion: 0.08
Nodes (19): Files, Implementation vs Review, Reference, Steps, GitHub App агента, Защита GitHub, Применение и проверка, Разделение полномочий (+11 more)

### Community 82 - "automatic-value.ts"
Cohesion: 0.12
Nodes (43): balanceDates(), businessStatements(), Candidate, citationContainsValue(), citationsByDocument(), comparableCitationText(), contractLines(), contractTypeCitations() (+35 more)

### Community 83 - "stage-windows-migrator.mjs"
Cohesion: 0.22
Nodes (8): cache, checkModules(), install, modules, output, prepare, prismaCache, root

### Community 84 - "live-events.test.ts"
Cohesion: 0.10
Nodes (21): ConnectionHttpOptions, WorkHttpOptions, connections, openEventStream(), workspaceEventStream(), Receive, ConnectionSettingsApi, DatabaseEventSignal (+13 more)

### Community 85 - "dev.mjs"
Cohesion: 0.36
Nodes (7): children, command(), launch(), probe(), root, stop(), wait()

### Community 86 - "devDependencies"
Cohesion: 0.06
Nodes (31): devDependencies, @anyko/backend, @anyko/contracts, @anyko/database, @anyko/eslint-config, @anyko/llm, @anyko/logger, @anyko/typescript-config (+23 more)

### Community 87 - "fields.tsx"
Cohesion: 0.20
Nodes (14): fieldContext, formContext, useFieldContext, useFormContext, InputProps, messageOf(), RadioGroupField(), RadioOption (+6 more)

### Community 88 - "WorkProcessingStore"
Cohesion: 0.14
Nodes (4): isActive(), listRuns(), WorkProcessingStore, createProcessingModule()

### Community 89 - "catalog/schemas.ts"
Cohesion: 0.17
Nodes (11): listDocumentPackages, documentPackageSchema, documentTemplateSchema, generationFileSchema, packagesResponseSchema, PreviewBlock, previewBlockSchema, previewCellSchema (+3 more)

### Community 90 - "teach/SKILL.md"
Cohesion: 0.07
Nodes (25): Learning Record Format, Numbering, Optional sections, Supersession, Template, What does _not_ qualify, When to write a learning record, MISSION.md Format (+17 more)

### Community 91 - "startJobWorker"
Cohesion: 0.07
Nodes (29): parseBackendEnv(), schema, parseApiConfig(), schema, startApi(), analysisStepwiseSchema, minModelContextSchema, parseBackendEnv() (+21 more)

### Community 92 - "jobs/index.ts"
Cohesion: 0.04
Nodes (55): RenderBoundary, apps/worker, Как добавлять, Правила, Устройство, dispatchOutbox(), reconcileJobs(), deliverBeforeStartingConsumers() (+47 more)

### Community 93 - "scroll-sync.ts"
Cohesion: 0.31
Nodes (8): Anchor, correspondingTop(), Position, positions(), scrollRange(), synchronizeScrolling(), topInViewport(), uniqueAnchors()

### Community 94 - "tempfile"
Cohesion: 0.05
Nodes (26): main(), client(), configure_watchdog(), interrupted(), stop_process(), supervised_client(), matches_sha256(), model_path() (+18 more)

### Community 95 - "Codebase Design"
Cohesion: 0.09
Nodes (21): 1. In-process, 2. Local-substitutable, 3. Remote but owned (Ports & Adapters), 4. True external (Mock), Deepening, Dependency categories, Seam discipline, Testing strategy: replace, don't layer (+13 more)

### Community 96 - "stage-windows-mineru.mjs"
Cohesion: 0.22
Nodes (7): cache, env, installDir, modelHome, output, pyRelative, rejectLinks()

### Community 97 - "journeys.spec.ts"
Cohesion: 0.22
Nodes (5): sessionCookieNames, @playwright/test, ObservedEventSource, required(), signIn()

### Community 98 - "Решение"
Cohesion: 0.22
Nodes (9): HTTP по endpoint-описаниям, Архитектура серверной части: модули, доверенный scope, HTTP по контрактам и реестр заданий, Композиция процесса, Отвергнуто, Ошибки, Последствия, Решение, Транзакции (+1 more)

### Community 99 - "src/works/index.ts"
Cohesion: 0.06
Nodes (55): agentHistoryQuery(), agentHistoryRunKey(), analysisRunsQuery(), describeFieldRestoreError(), AnalysisJournal(), dateFormat, HistoryRun, runStatuses (+47 more)

### Community 100 - "ref_node_fs"
Cohesion: 0.11
Nodes (11): { existsSync, readdirSync }, knownModules, moduleEdges, webKnownFeatureViolations, output, hook, root, downloads (+3 more)

### Community 101 - "Серверная часть"
Cohesion: 0.10
Nodes (20): Контекст, Контракты, Модуль: фасад команд и запросов, Как добавлять, Как проверяются правила, Модуль, Ошибки, Повтор команд и журнал действий (+12 more)

### Community 102 - "analysis-step.ts"
Cohesion: 0.07
Nodes (59): analysisProposalsSchema(), documentExtractionPolicy(), stepwiseAnalysisInstructions, Candidate, createAnalysisStepAgent(), evidenceBinder(), addressKey(), addressMentionsTerritory() (+51 more)

### Community 104 - "modules/works/index.ts"
Cohesion: 0.06
Nodes (25): activeDocument(), attachDocuments(), createWork(), findWork(), listEvents(), listWorks(), notifyDocumentChanged(), readCursor() (+17 more)

### Community 105 - "recovery.py"
Cohesion: 0.08
Nodes (24): Bucket, read(), capture_point(), check_object(), checkpoint_quiesced(), bucket(), deletion_suffix(), digest() (+16 more)

### Community 106 - "PublishTest"
Cohesion: 0.27
Nodes (4): PublishTest, branch_contents(), call(), promote()

### Community 107 - "continue-session.ts"
Cohesion: 0.12
Nodes (35): WorkspaceActorScope, AnalysisStepInput, DocumentAnalysis, selectPackageCandidates(), WorkAttempt, AnalysisCheckpoint, failureOf(), isAppError() (+27 more)

### Community 108 - "database/src/index.ts"
Cohesion: 0.06
Nodes (38): BackendDependencies, createDatabaseEvents(), signalSchema, config, countingSeams(), logger, changeDeps, config (+30 more)

### Community 109 - "app.ts"
Cohesion: 0.10
Nodes (36): ApiInput, AppOptions, registerScopedRoutes(), versionedRoutes(), transportErrorCodes, errorHandling(), statusByKind, noStore() (+28 more)

### Community 110 - "llm/tsconfig.json"
Cohesion: 0.50
Nodes (3): extends, include, @anyko/typescript-config/server.json

### Community 111 - "profiles/fields.ts"
Cohesion: 0.08
Nodes (30): factsSchema, AttemptWrite, claimWorkAttempt(), analysisCheckpointSchema, AnalysisRecovery, CachedWorkStep, ClaimedWorkRun, StepOutput (+22 more)

### Community 112 - "ref_node_path"
Cohesion: 0.16
Nodes (7): config, bunTestPaths(), flagsWithValues, uncoveredBunTests(), links, marker, [target, link]

### Community 113 - "build-windows-portable.mjs"
Cohesion: 0.33
Nodes (3): env, lock, root

### Community 114 - "[file]/route.ts"
Cohesion: 0.40
Nodes (3): assetTypes, GET(), Подключение модели

### Community 115 - "apps/api"
Cohesion: 0.50
Nodes (4): apps/api, Как добавлять, Правила, Устройство

### Community 116 - "Anyko — брендбук"
Cohesion: 0.08
Nodes (20): This is NOT the Next.js you know, 10. Дальнейшее развитие, 1. Основа бренда, 2. Преемственность, 3. Логотип, 4. Маскот, 5. Цветовая система, 6. Типографика и композиция (+12 more)

### Community 117 - "candidate-list.tsx"
Cohesion: 0.14
Nodes (29): courtOptions(), candidateSelection(), invalidReviewValue(), normalizedReviewValue(), reviewCandidateValue(), ReviewField, reviewFields(), ReviewFilter (+21 more)

### Community 118 - "common/index.ts"
Cohesion: 0.08
Nodes (30): buildOpenApi(), Json, jsonSchema(), operation(), parameters(), requestBody(), successResponse(), HTTP (+22 more)

### Community 119 - "Примеры v2"
Cohesion: 0.15
Nodes (12): C1, C2, C3, C4, C5, C6, C7, C8 (+4 more)

### Community 120 - "bfl/fields.ts"
Cohesion: 0.08
Nodes (35): generateDocument(), candidateSchema, bankObligationColumns, bflField(), collectionLabels, ColumnDescription, emptyFieldValues(), fieldDefinitions (+27 more)

### Community 121 - "During the session"
Cohesion: 0.09
Nodes (19): ADR Format, Numbering, Optional sections, Template, What qualifies, When to offer an ADR, GLOSSARY.md Format, Rules (+11 more)

### Community 122 - "exports"
Cohesion: 0.07
Nodes (29): dependencies, lvovich, devDependencies, @anyko/typescript-config, typescript, @typescript/native, exports, ./attachments (+21 more)

### Community 124 - "read-logs.py"
Cohesion: 0.12
Nodes (13): reader(), InvalidQuery, journal_command(), main(), parse_time(), project_event(), project_failure(), project_fields() (+5 more)

### Community 125 - "deep-sky.ts"
Cohesion: 0.11
Nodes (36): DeepSkyBackdrop(), bandDistance(), Cloud, clouds, createGalaxies(), DeepSky, Field, fit() (+28 more)

### Community 126 - "HTML Report Format"
Cohesion: 0.10
Nodes (18): Call-graph collapse, Candidate card, Cross-section (good for layered shallowness), Diagram patterns, Hand-built boxes-and-arrows (when Mermaid's layout fights you), Header, HTML Report Format, Mass diagram (good for "interface as wide as implementation") (+10 more)

### Community 127 - "deletion-journal.ts"
Cohesion: 0.12
Nodes (13): BackendConfigErrorCode, backendConfigSchema, encryptionKey, httpUrl, postgresUrl, redisUrl, createDeletionJournal(), deletionJournalConfig (+5 more)

### Community 128 - "packages/database"
Cohesion: 0.50
Nodes (4): packages/database, Как добавлять, Правила, Устройство

### Community 129 - "AGENTS.md"
Cohesion: 0.15
Nodes (8): graphify, Автор изменения, Изменение правил и инструкции, Проверяющий агент, Работа агентов и независимая проверка, TypeScript 7 и программный API, Версии и совместимость инструментов, Database client generation

### Community 130 - "workspace-states.tsx"
Cohesion: 0.07
Nodes (33): apps/web, Интерфейс, Устройство и правила, dynamic, relay(), WorkspaceLoading(), WorkspaceUnavailable(), RootError() (+25 more)

### Community 131 - "template.sh"
Cohesion: 0.22
Nodes (18): ask(), ask_secret(), banner(), _clear(), _existing(), finish(), note(), open_url() (+10 more)

### Community 132 - "works.test.ts"
Cohesion: 0.04
Nodes (39): runFacts(), fixture(), workspaceWithWork(), completionStream(), memberScope(), getWorkAgentHistory, upload(), waitFor() (+31 more)

### Community 133 - "packages/eslint-config"
Cohesion: 0.67
Nodes (3): packages/eslint-config, Как добавлять, Правила

### Community 134 - "Ask Matt"
Cohesion: 0.12
Nodes (14): Phase boundaries, Primary and secondary sources, The five options, The tree, These are judgement calls, Ask Matt, Codebase health, Context hygiene (+6 more)

### Community 135 - "correlationId"
Cohesion: 0.06
Nodes (30): Agent skills, Domain docs, Engineering, Issue tracker, Triage labels, Доставка проверенного выпуска, Запуск и критерии первого выпуска, Манифест и настройки VPS (+22 more)

### Community 136 - "Diagnosing Bugs"
Cohesion: 0.13
Nodes (14): Completion criterion: a tight loop that goes red, Diagnosing Bugs, Minimise, Non-deterministic bugs, Phase 1: Build a feedback loop, Phase 2: Reproduce + minimise, Phase 3: Hypothesise, Phase 4: Instrument (+6 more)

### Community 137 - "ui/package.json"
Cohesion: 0.06
Nodes (33): dependencies, @base-ui/react, lucide-react, @shadcn/react, devDependencies, @anyko/typescript-config, react, @tanstack/react-form (+25 more)

### Community 138 - "work-review/edit-values.ts"
Cohesion: 0.06
Nodes (56): AttachmentSuggestion, attachmentSuggestions(), applyRevision(), FactsDraft, FactsDraftEvent, FactsDraftTransition, FactsRevision, hasFactsDraftEdits() (+48 more)

### Community 139 - "create-backend.ts"
Cohesion: 0.05
Nodes (48): createAgentsModule(), AuditContext, AuditEvent, AuditRecord, AuditTarget, ADR-0009, AuditCommands, AuditConnection (+40 more)

### Community 140 - "render.ts"
Cohesion: 0.18
Nodes (16): attribute(), Cell, cellLines(), fontSize(), padding(), paragraphFonts(), Part, positive() (+8 more)

### Community 141 - "document-viewer.tsx"
Cohesion: 0.07
Nodes (42): WorkNotFound(), useUploadDocument(), documentKeys, DocumentFilters, DocumentOwner, documentResultQueryOptions(), documentSourceQueryOptions(), documentsQueryOptions() (+34 more)

### Community 142 - "write-actions.ts"
Cohesion: 0.17
Nodes (17): brandWorkId(), ChatInput, prepareChatWriter(), queueWrite(), writeChecklist(), writeField(), WriteArgs, WriteChecklist (+9 more)

### Community 143 - "Test-Driven Development"
Cohesion: 0.15
Nodes (10): Designing for Mockability, When to Mock, Anti-patterns, Rules of the loop, Seams: where tests go, Test-Driven Development, What a good test is, Bad Tests (+2 more)

### Community 144 - "session-gate.ts"
Cohesion: 0.26
Nodes (9): decodeSegment(), GateDecision, GateInput, lastWorkspaceCookie, sessionGate(), plain, secure, config (+1 more)

### Community 145 - "check-project.mjs"
Cohesion: 0.14
Nodes (15): apiCatalogIsCurrent(), anchorSources, architectureFiles, documents, errors, manifests, markdown, markdownFiles() (+7 more)

### Community 146 - "reconcile-obligations.ts"
Cohesion: 0.18
Nodes (21): automaticValue(), bflFactPolicy, isKnownObligationType(), hasRussianPassportCitizenship(), russianPassportCitation(), balanceDate(), Candidate, compatibleBreakdown() (+13 more)

### Community 147 - "Process"
Cohesion: 0.15
Nodes (12): 1. Gather context, 2. Explore the codebase (optional), 3. Draft vertical slices, 4. Quiz the user, 5. Publish the tickets to the configured tracker, Acceptance criteria, Blocked by, <NN>: <Ticket title> (+4 more)

### Community 148 - "eslint.config.mjs"
Cohesion: 0.13
Nodes (8): browserStorageRules, ADR-0009, architectureRules, ioGlobals, restrictedIoGlobals, frontendLibrary, frontendTests, @eslint-community/eslint-plugin-eslint-comments

### Community 150 - "writing-for-agents/SKILL.md"
Cohesion: 0.15
Nodes (11): Context pointers, Information hierarchy, Leading words, Invocation, Router skills, Skill mechanics, Splitting by invocation, Pruning (+3 more)

### Community 151 - "Principles"
Cohesion: 0.29
Nodes (8): Behavioral, not procedural, Complete acceptance criteria, Durability over precision, Explicit scope boundaries, Principles, paint(), schedule(), tick()

### Community 152 - "stage-windows-release.mjs"
Cohesion: 0.17
Nodes (10): build, collectNotices(), components, executables, inputs, noticeIndex, noticeRoot, output (+2 more)

### Community 153 - "packages/document-values"
Cohesion: 0.50
Nodes (4): packages/document-values, Как добавлять, Правила, Устройство

### Community 154 - "packages/llm"
Cohesion: 0.50
Nodes (4): packages/llm, Как добавлять, Правила, Устройство

### Community 155 - "Out-of-Scope Knowledge Base"
Cohesion: 0.29
Nodes (4): Directory structure, File format, Out-of-Scope Knowledge Base, Prior requests

### Community 156 - "start.ts"
Cohesion: 0.07
Nodes (29): chatModelFetch, completionRequest, userMessage, values, E2E_QUEUE_PREFIX, parseE2eConfig(), schema, valid (+21 more)

### Community 157 - "Button"
Cohesion: 0.07
Nodes (56): Candidate, CourtSource, draftForSave(), FactsFormChange, conflictSummary(), describeFactsSaveError(), factsSaveTexts, fieldsWord() (+48 more)

### Community 158 - "devDependencies"
Cohesion: 0.40
Nodes (5): devDependencies, @anyko/typescript-config, @types/bun, typescript, @typescript/native

### Community 159 - "pdf_ocr.py"
Cohesion: 0.12
Nodes (29): box_coordinates(), comparable_text(), configure_primary_ocr(), continued_table_pages(), detect_image_boxes(), export_page_evidence(), markdown_row(), markdown_text() (+21 more)

### Community 161 - "wayfinder/SKILL.md"
Cohesion: 0.17
Nodes (11): Chart the map, Fog of war, Invocation, Out of scope, Plan, don't do, Refer by name, The Map, The map body (+3 more)

### Community 162 - "Данные, доступ и фоновые задания"
Cohesion: 0.20
Nodes (10): member(), Владение и изоляция, Данные, доступ и фоновые задания, Доставка и исполнение, Единые таблицы запусков, Отмена, удаление и аудит, Ревизии подключения модели, Реестр заданий и обслуживание (+2 more)

### Community 163 - "Examples"
Cohesion: 0.29
Nodes (7): Bad agent brief, Examples, Good agent brief (bug), Good agent brief (enhancement), Good agent brief (PR), Template, Writing Agent Briefs

### Community 164 - "connections/endpoints.ts"
Cohesion: 0.18
Nodes (11): ADR-0008, ADR-0009, workspaceIdSchema, workspaceParams, getLlmSettings, revokeLlmSettings, saveLlmSettings, ADR-0009 (+3 more)

### Community 166 - "to-spec/SKILL.md"
Cohesion: 0.22
Nodes (8): Further Notes, Implementation Decisions, Out of Scope, Problem Statement, Process, Solution, Testing Decisions, User Stories

### Community 167 - "black-hole-renderer.ts"
Cohesion: 0.20
Nodes (8): DiskProjection, HoleFrame, startBlackHole(), paint(), tick(), visibility(), createGalaxyRenderer(), createLensedSky()

### Community 168 - "approval"
Cohesion: 0.33
Nodes (6): Прерванный выкат и откат, GHCR, VPS, Очистка образов Anyko, Прерванные операции, approval()

### Community 169 - "Triage"
Cohesion: 0.22
Nodes (9): Invocation, Needs-info template, Quick state override, Reference docs, Resuming a previous session, Roles, Show what needs attention, Triage (+1 more)

### Community 170 - "catalog-document-deletion.ts"
Cohesion: 0.20
Nodes (5): deleteCatalogDocument(), DeletionPorts, ImpactPorts, impactToken(), readDeletionImpact()

### Community 171 - "json"
Cohesion: 0.16
Nodes (13): main(), Promotion, eligible(), main(), publish(), approved_compatibility(), compatibility(), verify_candidate() (+5 more)

### Community 172 - "RegistryCleanupTest"
Cohesion: 0.24
Nodes (3): CleanupTest, RegistryCleanupTest, run()

### Community 174 - "e2e/tsconfig.json"
Cohesion: 0.50
Nodes (3): extends, include, ../../packages/typescript-config/server.json

### Community 175 - "processing-profiles.ts"
Cohesion: 0.10
Nodes (25): validateAnalysisPlan(), bflAgentPolicy, court, creditor, bflAnalysisPlan(), manualFields, attachmentInstructions(), businessAbsenceInstructions() (+17 more)

### Community 176 - "smoke-windows-components.mjs"
Cohesion: 0.14
Nodes (8): components, env, metadata, python, pythonRelative, root, source, root

### Community 177 - "Process"
Cohesion: 0.29
Nodes (6): 1. Scope the procedure, 2. Map each stage's journey, 3. Author the wizard, 4. Verify and hand off, Process, Wizard

### Community 178 - "ui/tsconfig.json"
Cohesion: 0.29
Nodes (6): compilerOptions, jsx, lib, extends, include, @anyko/typescript-config/library.json

### Community 179 - "document-values/tsconfig.json"
Cohesion: 0.50
Nodes (3): extends, include, @anyko/typescript-config/library.json

### Community 181 - "Process"
Cohesion: 0.25
Nodes (7): 1. Pin the fixed point, 2. Identify the spec source, 3. Identify the standards sources, 4. Spawn both sub-agents in parallel, 5. Aggregate, Process, Why two axes

### Community 182 - "<Questionnaire title>"
Cohesion: 0.25
Nodes (7): Anything else?, Context, Document structure, How to answer, <Questionnaire title>, <Theme heading>, What load is the system expected to handle at launch?

### Community 184 - "image_cleanup.py"
Cohesion: 0.09
Nodes (21): NoRedirect, Registry, remote_inventory(), execute(), delete(), docker(), main(), protection_reasons() (+13 more)

### Community 185 - "Issue tracker: GitHub"
Cohesion: 0.50
Nodes (4): Issue tracker: GitHub, Operations, Pull requests as a triage surface, Skill instructions

### Community 186 - "work-screen.tsx"
Cohesion: 0.10
Nodes (29): LogoLink(), LegacyRecognitionPage(), HomePage(), NoWorkspacePage(), SignInScreen(), SignInPage(), LegacyWorkPage(), RecognitionPage() (+21 more)

### Community 187 - "llm/src/index.ts"
Cohesion: 0.07
Nodes (43): answer(), connectionSchema, LlmErrorCode, llmErrorMessages, modelSchema, ModelSelection, createLocalModelTrace(), responseMetadata() (+35 more)

### Community 188 - "bootstrap.mjs"
Cohesion: 0.29
Nodes (6): child, metadata, mineru, path, python, root

### Community 189 - "stage-windows-web.mjs"
Cohesion: 0.50
Nodes (4): copyTree(), destination, links, within()

### Community 191 - "architecture.md"
Cohesion: 0.14
Nodes (10): Один модульный монолит с отдельными процессами, Рабочая область является границей владения данными, PostgreSQL хранит намерение обработки, очередь доставляет работу, API и worker, Backend, Feature-based web и модульный backend с ports/adapters, Web, Последствия (+2 more)

### Community 193 - "Sections"
Cohesion: 0.33
Nodes (5): Evidence, Guidance, Merge Danger, Sections, Summary

### Community 194 - "agent-github.mjs"
Cohesion: 0.30
Nodes (11): assertNoLocalAuthHeaders(), assertPermissions(), commandEnvironment(), commandTimeout(), main(), mintToken(), permissions, readResponse() (+3 more)

### Community 195 - "rehearse_recovery.py"
Cohesion: 0.16
Nodes (4): fixture_objects(), LinuxFixture, main(), seed()

### Community 196 - "paintBlackHole"
Cohesion: 0.47
Nodes (5): paintBlackHole(), annulus(), disk(), drawSpacecraft(), project()

### Community 197 - "Каталог HTTP API"
Cohesion: 0.50
Nodes (4): catalog, connections, session, Каталог HTTP API

### Community 198 - "ProcessorReview"
Cohesion: 0.15
Nodes (6): ProcessorReview, fake_parse(), sync_parse(), parse(), parse(), Result

### Community 199 - "packages/backend"
Cohesion: 0.50
Nodes (4): packages/backend, Как добавлять, Правила, Устройство

### Community 200 - "bfl-acceptance.test.ts"
Cohesion: 0.10
Nodes (17): Api, Candidate, delete(), digest(), Fixture, fixtureRoot, fixtures, fixtureSchema (+9 more)

### Community 201 - "packages/contracts"
Cohesion: 0.50
Nodes (4): packages/contracts, Как добавлять, Правила, Устройство

### Community 203 - "hitl-loop.template.sh"
Cohesion: 0.83
Nodes (3): capture(), hitl-loop.template.sh script, step()

### Community 204 - "GLOSSARY.md Format"
Cohesion: 0.50
Nodes (3): GLOSSARY.md Format, Rules, Structure

### Community 214 - "Приёмочный комплект БФЛ"
Cohesion: 0.40
Nodes (4): Локальная сверка, Приёмочный комплект БФЛ, Сверка с живым провайдером, Эталон заполнения для #87

### Community 215 - "result-preview.tsx"
Cohesion: 0.22
Nodes (8): cyrillicMathMacros, schema, react-markdown, rehype-katex, rehype-raw, rehype-sanitize, remark-gfm, remark-math

### Community 216 - ".test_exact_local_delete_preserves_stopped_shared_and_offline_previous"
Cohesion: 0.42
Nodes (7): RealDockerCleanupTest, cached(), checked(), docker(), new_image(), remove_image(), start()

### Community 219 - "scripts"
Cohesion: 0.33
Nodes (6): scripts, build, dev, start, test, typecheck

### Community 221 - "Заполнение заявления о банкротстве гражданина"
Cohesion: 0.20
Nodes (10): Заполнение заявления о банкротстве гражданина, Кредиторы и обязательства, Кто определяет состояние, Правила заполнения, Правила заполнения и открытые формулировки, Предлагаемая модель данных, Предлагаемый порядок реализации, Работа, семья, имущество и приложения (+2 more)

### Community 223 - "Решение"
Cohesion: 0.22
Nodes (9): Архитектура web-приложения: уровни, маршруты рабочей области и общий UI-пакет, Общий UI-пакет, Отвергнуто, Последствия, Проверка сессии на сервере, Рабочая область в адресе, Разделы, Решение (+1 more)

### Community 224 - "Устройство репозитория"
Cohesion: 0.29
Nodes (7): Frontend, Как добавлять новое, Правила зависимостей, Приложения и пакеты, Серверный пакет, Структура запуска приложений, Устройство репозитория

### Community 228 - "Направления развития Anyko"
Cohesion: 0.33
Nodes (6): Агентский слой продукта, Когда разделять дальше, Коммерческая модель, Направления развития Anyko, Расширения и точки подключения, Что закладывается в первую реализацию

### Community 229 - "callApi"
Cohesion: 0.07
Nodes (65): deletionBatches(), readDeletionImpacts(), RecognitionAction, requestBulkDeletion(), requestRetry(), runForDocuments(), useRecognitionAction(), useRetryDocument() (+57 more)

### Community 231 - "processor.py"
Cohesion: 0.08
Nodes (18): image_png(), media_entries(), prepare_docx(), replace_missing_visuals(), erase(), health(), log_parse(), parse() (+10 more)

### Community 232 - "Размещение и эксплуатация"
Cohesion: 0.25
Nodes (8): Восстановление и данные, Выкат опубликованных пакетов документов, Начальная топология, Порядок выпуска, Процесс и наблюдаемость, Размещение и эксплуатация, Рост без смены модели, Удаление работ на пакетах БФЛ v1–v11

### Community 235 - "0012-processing-profiles-and-package-descriptions.md"
Cohesion: 0.12
Nodes (13): Постоянная сессия работы и отдельные потоки попыток, Выводы агента, продолжение анализа и форматы подстановки, Контекст, Отвергнуто, Последствия, Профили обработки и описания пакетов, Решение, Единая агентская сессия от исходников до чата (+5 more)

### Community 240 - "job-host.test.ts"
Cohesion: 0.10
Nodes (32): createQueueProbe(), claimDocumentAttempt(), documentOcrPolicy, activeAttempt(), claimRun(), finishRun(), NotifyDocumentRun, recoverRuns() (+24 more)

### Community 243 - "packages/typescript-config"
Cohesion: 0.67
Nodes (3): packages/typescript-config, Как добавлять, Правила

### Community 244 - "Работы, модели и заполнение документа"
Cohesion: 0.14
Nodes (13): Dokploy и доказательства, Runtime и диагностика, Конфигурация и жизненный цикл, Ответственность, Очередь, Поток обновлений работы, Агентский контекст и данные, Владельцы и исполнение (+5 more)

### Community 247 - "Проверка тестов, написанных агентом"
Cohesion: 0.40
Nodes (5): Глубина проверки по риску, Как доказать способность обнаружить ошибку, Подсказки LLM, Проверка тестов, написанных агентом, Что reviewer устанавливает для каждого изменения

### Community 249 - "Язык Anyko"
Cohesion: 0.40
Nodes (5): Документы и сведения, Заявление о банкротстве, Обработка и подготовка результата, Участники и доступ, Язык Anyko

### Community 254 - "Инженерная основа Anyko"
Cohesion: 0.50
Nodes (4): Инженерная основа Anyko, Итог технических дебатов, Карта решений, Порядок первого воплощения

### Community 261 - "work-list.tsx"
Cohesion: 0.12
Nodes (25): WorkListPage(), documentPackageKeys, workKeys, useCreateWork(), documentPackagesQueryOptions(), workDeletionQueryOptions(), worksQueryOptions(), readWorkListParams() (+17 more)

## Knowledge Gaps
- **157 isolated node(s):** `@anyko/backend`, `@anyko/contracts`, `@anyko/logger`, `zod`, `@anyko/typescript-config` (+152 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 2297 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **29 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `Задания` connect `jobs/index.ts` to `Серверная часть`, `RegistryCleanupTest`, `WorkspaceScope`, `startJobWorker`, `processing/index.ts`?**
  _High betweenness centrality (0.118) - this node is a cross-community bridge._
- **Are the 4 inferred relationships involving `WorkspaceScope` (e.g. with `Доверенный scope и права` and `Последствия`) actually correct?**
  _`WorkspaceScope` has 4 INFERRED edges - model-reasoned connections that need verification._
- **What connects `@anyko/backend`, `@anyko/contracts`, `@anyko/logger` to the rest of the system?**
  _157 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `web/package.json` be split into smaller, more focused modules?**
  _Cohesion score 0.08 - nodes in this community are weakly interconnected._
- **Why does `WorkspaceScope` connect `WorkspaceScope` to `routes/documents/index.ts`, `Решение`, `Серверная часть`, `modules/works/index.ts`, `work-review/edit-values.ts`, `connections/module.ts`, `app.ts`, `write-actions.ts`, `live-events.test.ts`, `modules/documents/index.ts`, `http/route.ts`, `WorkProcessingStore`, `WorkError`, `access/index.ts`, `jobs/index.ts`, `processing/index.ts`?**
  _High betweenness centrality (0.076) - this node is a cross-community bridge._
- **Are the 11 inferred relationships involving `createBackend()` (e.g. with `Композиция процесса` and `Последствия`) actually correct?**
  _`createBackend()` has 11 INFERRED edges - model-reasoned connections that need verification._
- **Should `package.json` be split into smaller, more focused modules?**
  _Cohesion score 0.06060606060606061 - nodes in this community are weakly interconnected._