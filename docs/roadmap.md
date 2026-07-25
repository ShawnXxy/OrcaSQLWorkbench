# OrcaSQL — Roadmap

| | |
|---|---|
| **Companion docs** | [architecture.md](./architecture.md) (system design), per-module `design.md` / `plan.md` |
| **Last updated** | 2026-07-23 |
| **Near-term goal** | Build the specified **SQL editor + bounded result workspace** on the runtime-verified MySQL connection/browser foundation. |

This roadmap is a **living, additive** document: as functionality is planned it is sketched here, then the detail **graduates** into the relevant module's own `plan.md` when work begins. Milestones are user-visible outcomes; each **functional module owns a standalone phase plan** numbered from **P1** with no cross-module phase dependencies. The **UI has no separate plan** — it grows adaptively, and each module's plan includes the UI work to surface that module.

### Module status

| Module | Docs | Status | Phases |
|---|---|---|---|
| **Connector** (engine + connection GUI) | [design](./connector/design.md) · [plan](./connector/plan.md) | **Milestone 1 — core achieved** (P1–P2 done · engine unit tests pending; P3 auth done, **TLS paused**; P4 GUI mostly done) · runtime-verified vs MySQL 8.0.44 plain TCP | P1–P4, standalone in [connector/plan.md](./connector/plan.md) |
| **Object browser** | [design](./object-browser/design.md) · [plan](./object-browser/plan.md) | **Milestone 2 — P1–P4 ✅ implemented & runtime-verified** (browse vs MySQL 8 over plain TCP) | P1–P4, standalone in [object-browser/plan.md](./object-browser/plan.md) |
| **SQL editor + result grid** | [design/spec](./sql-editor/design.md) · [plan](./sql-editor/plan.md) | **P1–P6 implemented; API-24/Azure MySQL execution, exact values, bounded volume, multi-results, graceful Stop/timeout, and reuse verified; remaining P7 device/privacy/concurrency gates in progress** | P1–P7, standalone in [sql-editor/plan.md](./sql-editor/plan.md) |
| **Server metrics** | staged below | Planned | graduates to `server-metrics/` (own P1…) |
| **UI** (shell + mockup) | [design](./ui/design.md) · [mockup](./ui/mockup.html) | Grows with each module | *no separate plan* — folded into each module's phases |
| **Logging & diagnostics** *(cross-cutting)* | [design](./logging/design.md) · [plan](./logging/plan.md) | ✅ **Implemented** — hilog + rotating PII-free file sink, both threads (builds green) | P1–P6, standalone in [logging/plan.md](./logging/plan.md) |

> **Module convention.** The modules below the current one are summarized here for now. When work on one begins, create its `docs/<module>/` folder (with `design.md` and a standalone `plan.md` numbered from **P1**, including the UI work that surfaces it), move the detailed tasks there, grow [ui/design.md](./ui/design.md) + [ui/mockup.html](./ui/mockup.html) accordingly, and add a `README.md` inside the corresponding **code** module once it is implemented.

---

# Milestone 1 — Successful MySQL Connection (core achieved)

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
- [x] `features/object-browser/model/ObjectTree.ets` + `features/object-browser/components/SideNav.ets`: lazy-expanding tree with type icons and per-node loading/error states; Refresh re-queries.
- [x] Context actions — the `⋮` menu exposes schema-bound new query, `Select first 100 rows` data preview, qualified-name insert, copy name, and scoped refresh (`features/object-browser/model/ObjectBrowserActions.ets`).
- [ ] Per-table drill-down (columns / indexes / foreign keys) — not yet built. Tables/views are still tree leaves; `MetadataCatalog.listColumns` already exists for completion and would supply the column level, while indexes and foreign keys have no metadata path in any layer.

**Deliverable:** expandable Connection → Databases → Tables/Views/Routines tree.
**Acceptance:** large schemas expand lazily without blocking the UI; refresh works.

## SQL editor + result grid *(module: [`sql-editor/`](./sql-editor/design.md))*

> **Graduated.** The authoritative product/technical specification is [sql-editor/design.md](./sql-editor/design.md); its standalone P1–P7 build sequence is [sql-editor/plan.md](./sql-editor/plan.md). The interactive **SQL Workspace** is in [ui/mockup.html](./ui/mockup.html).

**Objective:** author/recover SQL documents, execute current/selected/script statements on isolated tab sessions, inspect bounded streamed results, and safely control cancellation and transactions.

**Approved v1 profile**

- One lazy execution session per query tab; one shared metadata/browser and control session per saved profile.
- CodeMirror 6 with MySQL parsing/highlighting/schema completion; `sql-formatter` is a separate formatter. Parser hints never pretend to be authoritative MySQL validation.
- Client-side MySQL statement planning (including `DELIMITER`), one `COM_QUERY` per statement, and multiple result-set consumption.
- Acknowledged bounded result chunks, a default 1,000-row limit, exact BIGINT/BLOB/NULL transport, and a read-only virtualized grid.
- Graceful Stop through a neutral execution-control contract (MySQL implements `KILL QUERY`), manual transaction controls, messages, private capped history, document open/save/recovery, and loaded-row CSV/JSON export.

**Plan summary**

- **In progress — P1:** reproducible editor bundle, compiled local host, system document workflow, packaged no-backup rule, and API-24 system-IME/focus/pointer/stylus feasibility are complete; actual system backup/restore migration requires a backup-enabled image/device.
- **Complete — P2:** neutral/MySQL bounded streaming, status, multiple results, transactions, exact-value fixtures, execution-wide limit cancellation, bounded synchronization, and honest unknown totals are complete. API-24 live coverage spans MySQL 8.0.44, 8.4.10, and 5.7.44, including both auth plugins, utf8mb4/binary values, 10,001-row drain behavior, stored-procedure multi-results, and row/result-byte early cancellation with identical-session reuse. Azure's managed target now enforces secure transport, so its plain-TCP profile remains unavailable without weakening server policy.
- **Complete — P3:** isolated sessions, stream RPC, exact codec, ACK backpressure, monotonic queue/first-response/fetch/total progress, transactions, neutral single-flight cancel, timeout intent/progress, retention Release/Discard/Cancel policy, deterministic pending/shutdown cleanup, terminal Worker-failure recovery, and confirmed force disconnect are implemented. Graceful Stop, timer timeout, completion races, same-session reuse, fatal connection eviction, unknown write outcome, and explicit no-replay recovery are live-verified.
- [x] **P4** — planner, retained CodeMirror states, execution bridge, dialect context, metadata completion, accessibility labeling, merged parser/server diagnostics, formatting, and browser/CSP gates are implemented; remaining target-device validation is tracked under P7.
- [x] **P5** — shared metadata with open-tab refresh propagation, navigator stale/cancellation, DDL invalidation, global profile-bound tab/runtime coordination, cross-profile concurrency, script policies, private recovery/history, system documents, persisted selection/scroll, keyword/theme/Tab/read-only and Below/Beside/per-orientation layout preferences, narrow switching, and backup exclusion are implemented; target-device recovery/backup gates remain under P7.
- [x] **P6** — mixed-profile query tabs with one retained CodeMirror host, adaptive accessible document/context/Run/Script/row-limit/transaction controls, request-time frozen run policy, runtime markers, profile-level transaction continuation, independent sessions/results/ACKs, bounded Results/Messages/History, virtual results, exact detail/copy/export, typed Messages/source reveal, guarded navigator query/insert/copy/refresh actions, a portrait/narrow overlay navigator, Stop/unknown-outcome fallback, and recoverable Worker/Web failures are implemented and API-24 interaction-tested.
- [ ] **P7** — implementation is complete and every device gate now passes except backup migration. Certified on API-24: screen-reader labels/ordering/interruption, tablet landscape and portrait, live orientation change (including rotation during an active query), and freeform split-screen/narrow widths down to 667 vp. Device testing exposed and fixed three real defects — the accessibility announcement field, an overlapping unlabeled portrait navigator button, and the unreplaced `label` app name. Only backup/restore migration remains, and it needs a backup-enabled system image.

**Deliverable:** open or write SQL, choose the destination, run it, stop it safely, and inspect/copy/filter/export bounded results without blocking the UI or confusing transaction ownership.

**Acceptance:** all criteria in [sql-editor/design.md §21](./sql-editor/design.md#21-acceptance-criteria) and [sql-editor/plan.md P7](./sql-editor/plan.md#p7--integration-hardening-and-release-gate) pass. TLS remains a separate connector production-readiness gate.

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
- Saved snippets, ER diagrams, import/export wizards.
- **`@arkdb/postgres`** driver — reuse `@arkdb/core` (transport / Worker / UI); swap protocol + auth.
- **Package & publish the `@arkdb/*` driver family** — extract `@arkdb/mysql` (+ a shared `@arkdb/core`) to its own repo and publish to ohpm/GitHub, per the portability contract in [architecture.md](./architecture.md#44-reusability--distribution-portability-contract); optional external CLI/REPL on the same core.

---

## Suggested working order

1. **Connector P1** scaffolding → 2. **P2** headless connect (native) → 3. **P3** TLS + caching_sha2 → 4. **P4** connection GUI → **Milestone 1 core** → 5. **Object browser P1–P4** ✅ → 6. **SQL editor P1–P7** → 7. **Server metrics**.

> Tip: keep `orcasql_core` strictly UI-free and unit-tested at each phase — it is the asset that makes future drivers, a CLI, and an ohpm release cheap.
