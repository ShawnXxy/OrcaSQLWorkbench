# OrcaSQL — Documentation

OrcaSQL is a native **HarmonyOS** database client (like MySQL Workbench / DBeaver / Navicat) for **PC/2in1 and tablet**, starting with **MySQL**. It targets DBAs and developers who manage remote database servers.

## The one-paragraph summary

HarmonyOS isn't Node.js, and no network MySQL driver exists for it — but it does expose raw **TCP/TLS sockets** (`@ohos.net.socket`) and a **crypto framework** (`@kit.CryptoArchitectureKit`). So OrcaSQL implements the **MySQL wire protocol in pure ArkTS** by porting the protocol layer of an MIT-licensed JS driver (`mysql2`) onto HarmonyOS Kits, running it on a **Worker thread**. The UI is an adaptive ArkUI app; credentials are stored in the **Asset Store Kit**.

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
| **SQL editor + result workspace** — documents, execution, results, output/history | [design/spec](./sql-editor/design.md) · [plan](./sql-editor/plan.md) | `entry/` + streaming support in `orcasql_core/` | Design complete; implementation planned (P1–P7) |
| **Logging & diagnostics** *(cross-cutting)* | [design](./logging/design.md) · [plan](./logging/plan.md) | `orcasql_core/.../diag/` · wired across `entry/` | ✅ Implemented — P1–P6 (hilog + rotating PII-free file sink) |
| **UI** — app shell + connection screens *(grows per module)* | [design](./ui/design.md) · [mockup](./ui/mockup.html) | `entry/` (HAP) | Shell + connection + browser built · *no separate plan* |

Future module staged in the roadmap: **server metrics**. The SQL editor has graduated into its own design and plan above.

## Doc ↔ code map

| Doc folder | Code module |
|---|---|
| `docs/connector/` | `orcasql_core/` (HAR — headless engine) |
| `docs/ui/` | `entry/` (HAP — ArkUI app) |
| `docs/logging/` | `orcasql_core/.../diag/` (Logger + sinks, exported) · wired across `entry/` |
| `docs/object-browser/` | `entry/.../components/SideNav.ets` (tree) + `entry/.../viewmodel/ObjectTree.ets` |
| `docs/sql-editor/` | `entry/.../components/` workspace/grid + `entry/.../resources/rawfile/editor/` + Worker/RPC and `orcasql_core` query streaming |
| `docs/server-metrics/` *(future)* | `entry/.../pages/` metrics |

## Current status

**Milestone 1 — Successful MySQL Connection:** the `orcasql_core` engine + a GUI to **configure → Test → Save → Connect** are built and **runtime-verified against MySQL 8.0.44 over plain TCP**. Outstanding to fully close: **TLS/SSL** (paused — see [connector/plan.md](./connector/plan.md) P3), engine **unit tests**, and connection-form input validation.

**Milestone 2 — Browse & Query:** the **object browser** is ✅ implemented (navigator tree, lazy-loaded over a live session). The **SQL editor + result workspace** now has an implementation-ready [design/specification](./sql-editor/design.md), [P1–P7 plan](./sql-editor/plan.md), and interactive mockup; production code is not built yet, so ad-hoc SQL is still unavailable in the GUI.

See the [roadmap](./roadmap.md) for full milestone context.

> **Preview the UI:** open [ui/mockup.html](./ui/mockup.html) in any browser. Use the top switcher to view **Connections**, the interactive **SQL Workspace**, **Connection Detail**, **Choose Engine**, and **New Connection**. Workspace controls simulate tabs, Run/Stop, transactions, result panes, pinning, and loaded-row filtering; they do not contact a database.
