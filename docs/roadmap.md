# OrcaSQL — Roadmap

| | |
|---|---|
| **Companion docs** | [architecture.md](./architecture.md) (system design), per-module `design.md` / `plan.md` |
| **Last updated** | 2026-06-27 |
| **Near-term goal** | A GUI that can **configure, test, save, and establish a successful MySQL connection.** |

This roadmap is a **living, additive** document: as functionality is planned it is sketched here, then the detail **graduates** into the relevant module's own `plan.md` when work begins. Milestones are user-visible outcomes; each **functional module owns a standalone phase plan** numbered from **P1** with no cross-module phase dependencies. The **UI has no separate plan** — it grows adaptively, and each module's plan includes the UI work to surface that module.

### Module status

| Module | Docs | Status | Phases |
|---|---|---|---|
| **Connector** (engine + connection GUI) | [design](./connector/design.md) · [plan](./connector/plan.md) | **Milestone 1 — core achieved** (P1–P2 done · engine unit tests pending; P3 auth done, **TLS paused**; P4 GUI mostly done) · runtime-verified vs MySQL 8.0.44 plain TCP | P1–P4, standalone in [connector/plan.md](./connector/plan.md) |
| **Object browser** | [design](./object-browser/design.md) · [plan](./object-browser/plan.md) | **Milestone 2 — P1–P4 ✅ implemented & runtime-verified** (browse vs MySQL 8 over plain TCP) | P1–P4, standalone in [object-browser/plan.md](./object-browser/plan.md) |
| **SQL editor + result grid** | staged below | Planned | graduates to `sql-editor/` (own P1…) |
| **Server metrics** | staged below | Planned | graduates to `server-metrics/` (own P1…) |
| **UI** (shell + mockup) | [design](./ui/design.md) · [mockup](./ui/mockup.html) | Grows with each module | *no separate plan* — folded into each module's phases |
| **Logging & diagnostics** *(cross-cutting)* | [design](./logging/design.md) · [plan](./logging/plan.md) | ✅ **Implemented** — hilog + rotating PII-free file sink, both threads (builds green) | P1–P6, standalone in [logging/plan.md](./logging/plan.md) |

> **Module convention.** The modules below the current one are summarized here for now. When work on one begins, create its `docs/<module>/` folder (with `design.md` and a standalone `plan.md` numbered from **P1**, including the UI work that surfaces it), move the detailed tasks there, grow [ui/design.md](./ui/design.md) + [ui/mockup.html](./ui/mockup.html) accordingly, and add a `README.md` inside the corresponding **code** module once it is implemented.

---

# Milestone 1 — Successful MySQL Connection (current focus)

**Outcome:** from the GUI, a user creates a connection, clicks **Test Connection**, gets a success result, saves it, and connects.

Delivered entirely by the **Connector** module's standalone plan ([connector/plan.md](./connector/plan.md)):

- **Connector P1 — Foundations** — create `orcasql_core`, core model types, `INTERNET` permission.
- **Connector P2 — Headless connect** — plain-TCP, `mysql_native_password`, `COM_QUERY`, text result-set parsing (engine, UI-free).
- **Connector P3 — TLS + MySQL 8 authentication** — SSL/TLS transport and `caching_sha2_password` (fast + full). Begins with the TLS-upgrade spike (risk #1 in [architecture.md](./architecture.md#8-risks--open-questions)).
- **Connector P4 — Connection-management GUI ⭐** — the visible surface: app shell + Worker bridge, create/edit, **Test Connection**, save securely, list, and connect. Mirrors [ui/mockup.html](./ui/mockup.html).

🟢 **Milestone 1 — core outcome achieved.** A successful MySQL connection is achievable entirely from the GUI (configure → Test → Save → Connect), **runtime-verified against MySQL 8.0.44 (Azure) over plain TCP**. **Remaining to fully close:** TLS/SSL (P3, paused), the engine unit-test suite (P2), and connection-form input validation (P4) — see [connector/plan.md](./connector/plan.md).

---

# Milestone 2 — Browse & Query

## Object browser *(module: [`object-browser/`](./object-browser/design.md))*

> ✅ **Graduated.** Full detail now lives in [object-browser/design.md](./object-browser/design.md) + [object-browser/plan.md](./object-browser/plan.md) (standalone **P1–P4**, including its UI phase). The summary below is retained for context.

**Objective:** populate the navigator tree from server metadata.

**Tasks** — ✅ P1–P4 implemented & runtime-verified; detail in [object-browser/plan.md](./object-browser/plan.md).
- [x] Worker ops: list databases (`SHOW DATABASES` / `information_schema`); per DB list tables · views · routines · triggers · events.
- [x] `viewmodel/ObjectTree.ets` + `components/SideNav.ets`: lazy-expanding tree with type icons and per-node loading/error states; Refresh re-queries.
- [ ] Per-table drill-down (columns / indexes / foreign keys) and context actions (data preview, copy name) — not yet built.

**Deliverable:** expandable Connection → Databases → Tables/Views/Routines tree.
**Acceptance:** large schemas expand lazily without blocking the UI; refresh works.

## SQL editor + result grid *(future module: `sql-editor/`)*

> Staged detail — graduates to `docs/sql-editor/plan.md` (own **P1…**, including its UI phase) when work begins. The full three-pane **workspace** mockup is (re)introduced in [ui/mockup.html](./ui/mockup.html) with this module.

**Objective:** write SQL with highlighting + syntax checking, execute, and view results.

**Tasks**
- [ ] Vendor CodeMirror 6 + `@codemirror/lang-sql` into `entry/src/main/resources/rawfile/editor/`; host in a `Web` component.
- [ ] ArkTS ↔ Web bridge (`javaScriptProxy`/`runJavaScript`): get selection/current statement, set content/theme, receive lint diagnostics.
- [ ] Schema-aware autocomplete fed by the object browser; SQL highlighting + linting; optional server-side `EXPLAIN`/prepare validation.
- [ ] `view/ResultGrid.ets`: virtualized grid (`Grid`/`LazyForEach`) with paging, column sort, single-row form view, copy/CSV export, execution stats.
- [ ] Multi-tab editors; run / run-selection / stop; surface ERR packets in an output pane.

**Deliverable:** type a query, run it, see a paginated result grid with stats.
**Acceptance:** highlighting + lint work; selection execution works; 10k+ row results stay responsive; errors are clearly surfaced.

> The SQL editor's design is already fixed (CodeMirror 6 in a `Web` component) — see the design note in [ui/design.md](./ui/design.md) and the rationale in [architecture.md](./architecture.md).

---

# Milestone 3 — Operate

## Server metrics / admin (read-only) *(future module: `server-metrics/`)*

> Staged detail — graduates to `docs/server-metrics/plan.md` (own **P1…**, including its UI phase) when work begins.

**Objective:** basic DBA visibility.

**Tasks**
- [ ] Dashboards over `SHOW GLOBAL STATUS`, `SHOW VARIABLES`, `SHOW PROCESSLIST` / `information_schema.PROCESSLIST`.
- [ ] Users & grants (read-only): `SELECT` from `mysql.user` / `SHOW GRANTS`.
- [ ] Auto-refresh interval + simple charts for key counters.

**Deliverable:** a read-only server status panel.
**Acceptance:** metrics render and refresh without blocking the UI.

---

## Future backlog (post-v1)

- Prepared/binary protocol (`COM_STMT_PREPARE`/`EXECUTE`) → parameterized queries + validation.
- Protocol compression (`@ohos.zlib`); connection pooling.
- SSH tunnel / SOCKS5 jump-host (socket stack already exposes proxy primitives).
- Result-grid inline editing / data write-back.
- Query history, saved snippets, ER diagrams, import/export wizards.
- **`@arkdb/postgres`** driver — reuse `@arkdb/core` (transport / Worker / UI); swap protocol + auth.
- **Package & publish the `@arkdb/*` driver family** — extract `@arkdb/mysql` (+ a shared `@arkdb/core`) to its own repo and publish to ohpm/GitHub, per the portability contract in [architecture.md](./architecture.md#44-reusability--distribution-portability-contract); optional external CLI/REPL on the same core.

---

## Suggested working order

1. **Connector P1** scaffolding → 2. **P2** headless connect (native) → 3. **P3** TLS + caching_sha2 → 4. **P4** connection GUI → **🎉 Milestone 1**. Then the **object browser** and **SQL editor** modules (browse + query), then **server metrics**.

> Tip: keep `orcasql_core` strictly UI-free and unit-tested at each phase — it is the asset that makes future drivers, a CLI, and an ohpm release cheap.
