# AGENTS.md

Repository context for AI agents — Copilot code review, Copilot coding agent, CLI agents. Read this first, then follow the links. This file points at the documentation; it does not duplicate it.

## What this is

**OrcaSQL Workbench** — a native **HarmonyOS NEXT** database client (ArkTS, Stage model) in the MySQL Workbench / DBeaver / Navicat category. Targets **PC / 2in1** first, tablet adaptively. The supported v1 engine is **MySQL**; MariaDB compatibility is experimental.

## Why the MySQL driver is hand-written

HarmonyOS is not Node.js, and no network MySQL driver exists for it. It does expose raw TCP/TLS sockets (`@ohos.net.socket`) and a crypto framework (`@kit.CryptoArchitectureKit`), so the **MySQL wire protocol is implemented in pure ArkTS** by **porting** the protocol layer of the MIT-licensed `mysql2` / `mysqljs` drivers onto HarmonyOS Kits, running it on a Worker thread.

It is a port — adapted, not rewritten from the specification and not run as-is. In protocol code, "this is not how you would write it from scratch" is usually the port staying faithful, which is intended.

## Module map

| Module | Type | Owns |
|---|---|---|
| `entry` | HAP | ArkUI app: shell, connections, object browser, SQL editor, result grid |
| `orcasql_core` | HAR, package name `@arkdb/mysql` | Database-neutral contracts under `core/`, MySQL implementation under `mysql/` |

`orcasql_core` **imports no UI code**. That is what keeps a future CLI/REPL or ohpm release essentially free. `orcasql_core/Index.ets` is its only public boundary — consumers must not deep-import HAR internals.

## Generated and vendored — do not review or hand-edit

- `entry/src/main/resources/rawfile/editor/` — generated CodeMirror 6 bundle (vendored, MIT)
- `build/`, `oh_modules/`, `.preview/`, `**/BuildProfile.ets`, `oh-package-lock.json5`

## Documentation

| Start here | For |
|---|---|
| [`README.md`](README.md) | Project introduction (中文) — purpose, status, architecture at a glance |
| [`docs/README.md`](docs/README.md) | Documentation index — what to read for what |
| [`docs/architecture.md`](docs/architecture.md) | ArkTS limits (§3.1), module layout (§4.2), threading (§4.3), portability contract (§4.4), security (§5), dependencies (§6) |
| [`docs/roadmap.md`](docs/roadmap.md) | **All** remaining work: future plan, pending backlog, current limitations |
| [`docs/contributing.md`](docs/contributing.md) | Environment, build commands, checks, ArkTS + doc conventions |
| `docs/<area>/design.md` | How the shipped feature area works: `connector`, `object-browser`, `sql-editor`, `logging`, `ui`, `release` |
| [`entry/README.md`](entry/README.md) · [`orcasql_core/README.md`](orcasql_core/README.md) | Day-to-day module references |

There are no per-module `plan.md` files. A `design.md` describes only what exists; anything outstanding belongs in `docs/roadmap.md` with a code reference.

For tooling changes, use the [responsibility map](docs/contributing.md#tooling-responsibilities).

## Checks that already run in CI

[`.github/workflows/sql-editor-checks.yml`](.github/workflows/sql-editor-checks.yml) runs the toolchain-free `npm run check:sql-editor` gate for app, core, and tooling changes. The gate includes [`tools/checks/check-architecture.mjs`](tools/checks/check-architecture.mjs) — a static architecture guard. Do not hand-report what it already fails on.

`npm run check` is the local full gate. It adds HAR/HAP compilation and both Hypium module suites through [`tools/harmonyos/run-hvigor.mjs`](tools/harmonyos/run-hvigor.mjs). Hosted ArkTS jobs remain blocked by the toolchain inputs recorded in [`docs/release/toolchain-evidence.md`](docs/release/toolchain-evidence.md).
