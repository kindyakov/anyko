# Contributing to Anyko

Start with [open issues](https://github.com/kindyakov/anyko/issues) and the [roadmap](docs/roadmap.md). For a bug, tell us where the result diverged along this path: **source document → reviewed fields → DOCX**. For a feature, describe a specific task and how someone could verify it.

1. Branch from `master`. Read the [project guide](docs/engineering/agent-workflow.md) and the relevant AGENTS.md before changing code.
2. Follow the [setup instructions](README.md). Reproduce the problem with a synthetic document with invented names and amounts.
3. Keep the patch focused and add a regression check when behaviour changes. From the repository root run `bun run verify:fast`. For a packaging change also test the Windows build. Fast checks alone do not exercise storage or queues.
4. Open a pull request against `master`. Link the issue, explain the observable change and list commands, results and any checks skipped. For documentation edits, verify paths and commands against the current tree.

Only contribute material you have the right to share under [MPL 2.0](LICENSE). Identify third-party sources and retain their notices. Keep credentials and user files out of patches. Follow the [security policy](SECURITY.md) for private reports.
