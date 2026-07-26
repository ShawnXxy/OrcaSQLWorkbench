# OrcaSQL Workbench

OrcaSQL is a native **HarmonyOS** database client (like MySQL Workbench / DBeaver / Navicat) for **PC/2in1 and tablet**, starting with **MySQL**. It targets DBAs and developers who manage remote database servers.

## The one-paragraph summary

HarmonyOS isn't Node.js, and no network MySQL driver exists for it — but it does expose raw **TCP/TLS sockets** (`@ohos.net.socket`) and a **crypto framework** (`@kit.CryptoArchitectureKit`). So OrcaSQL implements the **MySQL wire protocol in pure ArkTS** by porting the protocol layer of an MIT-licensed JS driver (`mysql2`) onto HarmonyOS Kits, running it on a **Worker thread**. The UI is an adaptive ArkUI app; credentials are stored in the **Asset Store Kit**.

## Repository at a glance

```text
OrcaSQL/
├─ AppScope/                 Application identity and app-wide resources
├─ entry/                    Executable ArkUI HAP
├─ orcasql_core/             Headless HAR, imported as @arkdb/mysql
├─ docs/                     This guide, architecture, feature designs, plans, and UI mockup
├─ hvigor/                   Hvigor build configuration
├─ build-profile.json5       Product and module registration
├─ hvigorfile.ts             Root application build entry
├─ oh-package.json5          HarmonyOS project dependencies
└─ package.json              Developer npm tooling only
```

There are two build modules today:

```mermaid
flowchart LR
	UI[entry HAP] --> RPC[EngineRpcClient]
	RPC <--> Worker[engine.worker]
	Worker --> Registry[DriverRegistry]
	Registry --> Factory[DbDriverFactory]
	Factory --> Driver[MySQL implementation]
	Driver --> DB[(MySQL)]
```

- [`entry`](../entry/README.md) owns application lifecycle, ArkUI, feature state, persistence, RPC, and the off-UI Worker.
- [`orcasql_core`](../orcasql_core/README.md) owns neutral database contracts plus the current MySQL implementation.
- `entry` imports the HAR through the stable package name `@arkdb/mysql`, mapped locally to `file:../orcasql_core`.

## Source structure

### Application (`entry`)

```text
entry/src/main/ets/
├─ app/
│  ├─ ability/               HarmonyOS lifecycle and backup abilities
│  ├─ pages/                 Root page and composition
│  └─ shell/                 App-wide title, menu, toolbar, and status chrome
├─ features/
│  ├─ connections/           Connection UI, models, driver descriptors, and persistence
│  └─ object-browser/        Navigator UI and tree model
├─ infrastructure/
│  ├─ driver/                Concrete driver composition root
│  └─ rpc/                   Worker RPC client and @Sendable messages
├─ shared/
│  └─ theme/                 Reusable visual tokens
└─ workers/
	 └─ engine.worker.ets      Stateful off-UI database host
```

New user-facing work belongs under `features/<feature-name>/`. Cross-feature UI primitives belong under `shared/`. Device and service adapters belong under `infrastructure/`. Only `app/` composes all layers. See the [`entry` module guide](../entry/README.md) for placement and dependency details.

### Driver package (`orcasql_core` / `@arkdb/mysql`)

```text
orcasql_core/src/main/ets/
├─ core/                     Database-neutral contracts and reusable services
│  ├─ connection/            DbConnection
│  ├─ driver/                DbDriverFactory and DriverCapabilities
│  ├─ metadata/              Neutral metadata models and provider
│  ├─ model/                 Config, errors, server, result, and context models
│  ├─ diagnostics/           Logger and sinks
│  └─ transport/             Reusable TCP byte stream
└─ mysql/                    MySQL/MariaDB implementation only
	 ├─ auth/                   Handshake and authentication plugins
	 ├─ command/                COM_QUERY and result packets
	 ├─ driver/                 MySqlDriverFactory
	 ├─ metadata/               MySQL information_schema provider
	 ├─ protocol/               MySQL framing and packet codecs
	 ├─ value/                  MySQL value mapping
	 └─ MySqlConnection.ets     Concrete connection implementation
```

[`orcasql_core/Index.ets`](../orcasql_core/Index.ets) is the only public package boundary. Consumers must not deep-import HAR internals.

## Multi-database rules

The application is database-neutral even though the first implementation is MySQL:

1. UI and Worker code depend on `DbConnection`, `DbDriverFactory`, `MetadataProvider`, and capability flags.
2. [`DriverRegistry.ets`](../entry/src/main/ets/infrastructure/driver/DriverRegistry.ets) is the only entry-side composition root that imports `MySqlDriverFactory` or a future concrete factory.
3. Database-specific wire protocol, authentication, metadata SQL, value decoding, and cancellation remain inside that driver's folder or module.
4. Do not distribute `driverId === 'mysql'` branches through features. Add behavior to the driver contract or capabilities instead.

When PostgreSQL starts, add a separate `@arkdb/postgres` HAR and register its factory. Once two implementations prove the common boundary, `orcasql_core/src/main/ets/core/` can move mechanically to `@arkdb/core` without redesigning application behavior or interfaces.

## Source versus generated files

Work primarily in `src/main/ets`, `src/main/resources`, module manifests, and `docs`.

Do not hand-edit:

- `build/` — generated outputs, intermediates, and compiler cache;
- `oh_modules/` — ohpm-managed packages and local links;
- `.preview/` — DevEco preview artifacts;
- `oh-package-lock.json5` — generated lockfiles.

## Build

The repository uses the DevEco-bundled toolchain:

```powershell
$env:DEVECO_SDK_HOME = "C:\Program Files\Huawei\DevEco Studio\sdk"
$env:PATH = "C:\Program Files\Huawei\DevEco Studio\tools\node;" + $env:PATH

# Headless driver HAR
& "C:\Program Files\Huawei\DevEco Studio\tools\hvigor\bin\hvigorw.bat" `
	--mode module -p module=orcasql_core@default -p product=default `
	assembleHar --no-daemon

# Full application HAP
& "C:\Program Files\Huawei\DevEco Studio\tools\hvigor\bin\hvigorw.bat" `
	--mode module -p module=entry@default -p product=default `
	assembleHap --no-daemon
```

Use both VS Code diagnostics and the real Hvigor compiler. Hvigor catches ArkTS restrictions that the editor language service can miss.

## How these docs are organized

The documentation **mirrors the code**, with three kinds of document:

- **Cross-cutting** (top level): the system [architecture](./architecture.md) and a **living** [roadmap](./roadmap.md) that grows as functionality is planned.
- **Functional modules** (one folder per module, e.g. `connector/`): a `design.md` (what & how) and a **standalone `plan.md`** whose phases are numbered from **P1** with no cross-module dependencies.
- **UI** (`ui/`): a `design.md` and a single `mockup.html` that **grow adaptively** as modules are added — the UI has **no separate plan**; the work to build each UI surface lives in the owning module's plan (e.g. the connection screens are [connector/plan.md](./connector/plan.md) **P4**).

> **Convention — module READMEs ship with the code.** The files under `docs/` are the forward-looking design & plan. When a module is actually *implemented*, add a short `README.md` **inside that code module** (e.g. `orcasql_core/README.md`) for day-to-day reference, linking back to its design/plan here. New feature areas follow the same pattern: add a sibling folder under `docs/` with the same files.

## Documents

### Cross-cutting

| Document | Purpose |
|---|---|
| [architecture.md](./architecture.md) | System architecture, the ArkTS-vs-Node analysis, threading model, security, dependencies, risks. |
| [roadmap.md](./roadmap.md) | Milestones and the phase-by-phase build order across all modules. |

### Modules

| Module | Docs | Code (when built) | Status |
|---|---|---|---|
| **Connector** — MySQL engine + connection GUI | [design](./connector/design.md) · [plan](./connector/plan.md) | `orcasql_core/` (HAR) · [README](../orcasql_core/README.md) | In progress — P1–P2 done (engine unit tests pending), P3 partial (auth done, **TLS paused**), P4 GUI mostly done · **runtime-verified vs MySQL 8.0.44 over plain TCP** |
| **Object browser** — navigator tree | [design](./object-browser/design.md) · [plan](./object-browser/plan.md) | `entry/` (HAP) | ✅ Implemented — P1–P4, runtime-verified (browse over plain TCP) |
| **SQL editor + result grid** | [design](./sql-editor/design.md) · [plan](./sql-editor/plan.md) | `entry/.../features/sql-editor/` + neutral engine/RPC extensions | Streamed execution, mixed-profile sessions/selectors, transaction continuation, graceful Stop/timeout, adaptive accessible controls and navigator, guarded object-browser query/insert/copy/refresh actions, terminal/recovery states, safe close, virtual results/export/Messages, documents, intelligence, and private history implemented · broader device gates remain |
| **Logging & diagnostics** *(cross-cutting)* | [design](./logging/design.md) · [plan](./logging/plan.md) | `orcasql_core/.../core/diagnostics/` · wired across `entry/` | ✅ Implemented — P1–P6 (hilog + rotating PII-free file sink) |
| **Build & release** — CI + distribution *(cross-cutting)* | [design](./release/design.md) · [plan](./release/plan.md) | `.github/actions/setup-harmonyos/` · `.github/workflows/build.yml` · `.github/workflows/release.yml` · `tools/run-hvigor.mjs` | Design + plan approved · nothing built — no CI job compiles ArkTS today · P1 starts with a toolchain spike |
| **UI** — app shell + connection screens *(grows per module)* | [design](./ui/design.md) · [mockup](./ui/mockup.html) | `entry/` (HAP) | Shell + connection + browser built · *no separate plan* |

The current implementation target is the **SQL editor + result workspace**; **server metrics** follows it. See [roadmap.md](./roadmap.md).

## Doc ↔ code map

| Doc folder | Code module |
|---|---|
| `docs/connector/` | `orcasql_core/core/` neutral contracts + `orcasql_core/mysql/` concrete driver |
| `docs/ui/` | `entry/` (HAP — ArkUI app) |
| `docs/logging/` | `orcasql_core/.../core/diagnostics/` (Logger + sinks, exported) |
| `docs/object-browser/` | `entry/.../features/object-browser/` |
| `docs/sql-editor/` | `entry/.../features/sql-editor/` + `resources/rawfile/editor/` |
| `docs/release/` | `.github/workflows/` + `.github/actions/` + `tools/` (build & release automation) |
| `docs/server-metrics/` *(future)* | `entry/.../features/server-metrics/` |

## Current status

**Milestone 1 — Successful MySQL Connection:** the `orcasql_core` engine + a GUI to **configure → Test → Save → Connect** are built and **runtime-verified against MySQL 8.0.44 over plain TCP**. Outstanding to fully close: **TLS/SSL** (paused — see [connector/plan.md](./connector/plan.md) P3), engine **unit tests**, and connection-form input validation.

**Milestone 2 — Browse & Query:** the **object browser** is ✅ implemented. The SQL editor executes bounded scripts through acknowledged Worker streams, switches global mixed-profile tabs through one retained CodeMirror host while independent tabs continue querying, retains profile-bound sessions/results/ACK state, safely changes context and resolves profile transactions, opens/saves documents, virtualizes/exports results, merges version-scoped server diagnostics with parser hints, persists selection/scroll plus keyword/theme/Tab/read-only and adaptive lower-pane preferences, adapts the navigator into a portrait/narrow drawer, recovers private drafts, and provides bounded cross-profile history. Graceful cancellation, timeout, and same-session reuse are live-verified; broader target-device validation remains.

See the [roadmap](./roadmap.md) for full milestone context.

> **Preview the UI:** open [ui/mockup.html](./ui/mockup.html) in any browser. Use the top switcher to view **Connections**, the interactive **SQL Workspace**, **Connection Detail**, **Choose Engine**, and **New Connection**. The preview-only state selector demonstrates running/cancellation, truncation, error/disconnect, memory pressure, transactions, and recovery; controls do not contact a database.
