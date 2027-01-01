# Anyko

[Русский](README.ru.md) · [Contributing](CONTRIBUTING.md) · [Roadmap](docs/roadmap.md) · [Security](SECURITY.md) · [MPL 2.0](LICENSE)

Anyko prepares related documents from a shared set of reviewed data. The first workflow targets Russian personal bankruptcy paperwork. It groups the application, asset inventory and creditor list in one workspace so a correction can be applied across the forms.

## How a document moves through Anyko

1. Start a work item with a versioned set of templates. Use fictitious data for development.
2. Upload source files and follow processing progress in the web client. Review extracted values against the originals.
3. Generate individual DOCX files and check the tables and formatting before use.

See the [workflow design](docs/engineering/work-pipeline.md), [template notes](packages/backend/src/modules/templates/assets/README.md) and [MVP scope](mvp.md) in Russian. The scope describes intended behaviour. Verify support for your documents before relying on output.

## Try a synthetic example

Create a test work item for “Example Person” with two fictitious creditors, “Example A” (1,000 RUB) and “Example B” (2,000 RUB). Enter the shared fields once. Change the second amount to 2,500 RUB and export the documents again. Check that the creditor list has two distinct rows, the updated amount appears wherever applicable and the asset inventory has no duplicated rows. Use test data only.

## Build a portable Windows copy

On Windows x64, install Bun 1.4.4, Node.js 26.13.0 and uv 0.13.2. Run the following in PowerShell from the repository root.

```powershell
bun run build:windows
```

This downloads dependencies and models. Keep the checkout unchanged and run one build at a time. Extract the resulting Anyko-windows-x64.zip under work/windows-builds and read Anyko/README.txt before starting Anyko.exe. Cloud AI requires provider configuration and internet access. Check what leaves your device before using real data.

## Develop locally

The Next.js client talks to an Elysia API. A BullMQ worker processes background jobs. Use Bun and Node.js at the versions above.

```sh
bun install --frozen-lockfile
bun run verify:fast
bun run build
```

These commands check and build the workspace. For environment variables, storage setup and starting all three processes, follow the [runtime guide](README.ru.md#запуск-и-диагностика). Read the [engineering guide](docs/engineering/README.md) before changing module boundaries.

## License

Original Anyko source code is covered by the [Mozilla Public License 2.0](LICENSE), except where otherwise indicated. This grant excludes third-party material, trademarks, branding and media assets. See [Third-party notices](THIRD_PARTY_NOTICES.md).

> This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at http://mozilla.org/MPL/2.0/.
