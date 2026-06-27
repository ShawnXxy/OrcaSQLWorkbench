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
| **Connector** — MySQL engine + connection GUI | [design](./connector/design.md) · [plan](./connector/plan.md) | `orcasql_core/` (HAR) · [README](../orcasql_core/README.md) | In progress — P1–P2 done, P3 partial (TLS paused), P4 GUI mostly done |
| **UI** — app shell + connection screens *(grows per module)* | [design](./ui/design.md) · [mockup](./ui/mockup.html) | `entry/` (HAP) | Design complete · *no separate plan* |

Future modules (added under `docs/` following the same pattern as they are built): **SQL editor**, **object browser**, **server metrics** — see [roadmap.md](./roadmap.md).

## Doc ↔ code map

| Doc folder | Code module |
|---|---|
| `docs/connector/` | `orcasql_core/` (HAR — headless engine) |
| `docs/ui/` | `entry/` (HAP — ArkUI app) |
| `docs/logging/` | `orcasql_core/.../diag/` (Logger + sinks, exported) · wired across `entry/` |
| `docs/sql-editor/` *(future)* | `entry/.../pages/` editor + `entry/.../resources/rawfile/editor/` |
| `docs/object-browser/` *(future)* | `entry/.../pages/` browser |
| `docs/server-metrics/` *(future)* | `entry/.../pages/` metrics |

## Current milestone

**Milestone 1 — Successful MySQL Connection:** scaffold the `orcasql_core` engine + a GUI to **configure → Test → Save → Connect**. Delivered by the standalone [connector plan](./connector/plan.md) (**P1–P4**); see the [roadmap](./roadmap.md) for milestone context.

> **Preview the UI:** open [ui/mockup.html](./ui/mockup.html) in any browser. Use the top switcher to view **Connections**, **Choose Engine**, and **New Connection**. It is a static visual reference, not a functional app.
