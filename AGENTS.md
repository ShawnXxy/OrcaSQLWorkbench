# AGENTS.md

Repository context for AI agents — Copilot code review, Copilot coding agent, CLI agents. Read this first, then follow the links. This file points at the documentation; it does not duplicate it.

## What this is

**OrcaSQL Workbench** — a native **HarmonyOS NEXT** database client (ArkTS, Stage model) in the MySQL Workbench / DBeaver / Navicat category. Targets **PC / 2in1** first, tablet adaptively. The supported v1 engine is **MySQL**; MariaDB compatibility is experimental.

## Driver ownership

Workbench consumes the independently maintained [ArkDB](https://github.com/OrcaSQL-Workbench/ArkDB) **`@arkdb/mysql` bytecode HAR**. The archive is under `libs/`; its version, source commit and checksum are pinned in `release/config/arkdb-driver.json`. `npm run check:arkdb-driver` verifies the package and application dependency.

ArkDB serves HarmonyOS consumers beyond Workbench. Driver-interface changes, protocol fixes and driver tests belong upstream. Workbench owns profiles, credentials, form validation, application tags and Worker orchestration. Consume a verified new HAR for an upstream change rather than copying driver code or adding a local fallback.

## Module map

| Module | Type | Owns |
|---|---|---|
| `entry` | HAP | ArkUI app: shell, connections, object browser, SQL editor, result grid |
| `libs/arkdb-mysql-1.0.2.har` | External HAR, package name `@arkdb/mysql` | Headless connection/query, metadata, metrics and diagnostics interface |

Only `entry` is a local build module. Import the driver through `@arkdb/mysql`, never HAR internals. Saved-profile metadata and driver selection remain outside the driver's `ConnectionConfig`.

## Generated and vendored — do not review or hand-edit

- `entry/src/main/resources/rawfile/editor/` — generated CodeMirror 6 bundle (vendored, MIT)
- `libs/*.har` — immutable upstream distribution artifacts; replace only with a verified version and matching pin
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
| [`entry/README.md`](entry/README.md) | Day-to-day application reference |

There are no per-module `plan.md` files. A `design.md` describes only what exists; anything outstanding belongs in `docs/roadmap.md` with a code reference.

For tooling changes, use the [responsibility map](docs/contributing.md#tooling-responsibilities).

## Checks that already run in CI

[`.github/workflows/sql-editor-checks.yml`](.github/workflows/sql-editor-checks.yml) runs the toolchain-free `npm run check:sql-editor` gate for app, core, and tooling changes. The gate includes [`tools/checks/check-architecture.mjs`](tools/checks/check-architecture.mjs) — a static architecture guard. Do not hand-report what it already fails on.

`npm run check` is the local full gate. It adds application/test-HAP compilation and the application Hypium suite through [`tools/harmonyos/run-hvigor.mjs`](tools/harmonyos/run-hvigor.mjs). Driver implementation tests run in ArkDB; Workbench tests consume the pinned HAR interface. Hosted ArkTS jobs remain blocked by the toolchain inputs recorded in [`docs/release/toolchain-evidence.md`](docs/release/toolchain-evidence.md).
