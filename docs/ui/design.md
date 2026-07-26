# UI — Design (app shell + connection management)

| | |
|---|---|
| **Module** | `ui` — the ArkUI application (shell, navigation, connection management) |
| **Code (when built)** | `entry/` (HAP) |
| **Companion docs** | [mockup.html](./mockup.html) (visual guidance) · [../connector/design.md](../connector/design.md) (engine it drives) · [../connector/plan.md](../connector/plan.md) (build phases — incl. this UI's P4) · [../architecture.md](../architecture.md) (system context) |
| **Last updated** | 2026-07-18 |

The UI module is the ArkUI front end. It runs on the **UI thread** and talks to the headless [connector](../connector/design.md) running in a Worker via the Promise-based RPC bridge (see [../architecture.md](../architecture.md#43-threading-model)). The app shell, connection management, and object browser are built; the SQL workspace is now specified in [../sql-editor/design.md](../sql-editor/design.md) and planned in [../sql-editor/plan.md](../sql-editor/plan.md). The **object browser** (the post-login navigator tree of databases & objects) has its own design — see [../object-browser/design.md](../object-browser/design.md).

> **The UI has no standalone build plan.** It grows *adaptively* as modules are added: each module's plan includes the UI work that surfaces it (e.g. the connection-management screens are built in [../connector/plan.md](../connector/plan.md) **P4**). This document and [mockup.html](./mockup.html) are the cumulative design those phases build toward.

---

## 1. Layout (PC/2in1 first)

A classic three-pane desktop layout, implemented with ArkUI. The **object browser** (left navigator tree) is built ([../object-browser/design.md](../object-browser/design.md)); the editor/result/output panes below are the specified SQL workspace target ([../sql-editor/design.md](../sql-editor/design.md)).

```
┌───────────────────────────────────────────────────────────────────────┐
│  Top bar: OrcaSQL · [New Connection] [Run] [Stop] [Commit] … · profile │
├──────────────┬────────────────────────────────────────────────────────┤
│ Navigator    │  Tabbed work area                                       │
│ (SideBar)    │  ┌───────────────────────────────────────────────────┐  │
│ • Connections│  │ SQL Editor (CodeMirror)                            │  │
│   • DBs      │  │                                                   │  │
│     • Tables │  ├───────────────────────────────────────────────────┤  │
│     • Views  │  │ Result Grid (bounded rows, columns, filtering)    │  │
│     • Routines│  └───────────────────────────────────────────────────┘  │
├──────────────┴────────────────────────────────────────────────────────┤
│  Status bar: connection · server version · rows · elapsed · SSL badge  │
└───────────────────────────────────────────────────────────────────────┘
```

| Region | ArkUI building block |
|---|---|
| Top bar / toolbar | `Row` + `Button`/`SymbolGlyph` |
| Left navigator | `SideBarContainer` + custom expandable tree over `List`/`LazyForEach` — see [object browser](../object-browser/design.md#8-navigator-tree-ui) |
| Tabbed work area | `Tabs` / `TabContent` |
| SQL editor | one local `Web`/CodeMirror 6 view with a retained `EditorState` per tab |
| Result grid | native read-only virtualized `Grid`/`List` with a bounded row data source |
| Connection dialog | `CustomDialog` with internal `Tabs` |
| Status bar | `Row` with text + an SSL/state badge |

Tablet adaptation collapses the sidebar into a drawer and uses breakpoint-driven layout (`GridRow`/`GridCol`, `width`-based media rules).

## 2. Connection manager + dialog

This is the **v1 milestone surface** the current milestone delivers — rendered visually in [mockup.html](./mockup.html).

- **Home / connection list:** cards or rows of saved connections (name, host, user, last-used), plus **+ New Connection**. Row actions: Connect, Edit, Delete *(Duplicate is planned, not yet built)*.
- **New / Edit Connection dialog** — tabbed:
  - **General:** Connection Name, Host, Port (3306), Username, Password, Default Schema.
  - **SSL:** SSL Mode (`Disabled / Preferred / Required / Verify CA / Verify Identity`), CA Cert, Client Cert, Client Key, TLS versions/cipher.
  - **Advanced:** Connect timeout, Charset (utf8mb4), SQL Mode, Autocommit, connection attributes.
  - **Actions:** **Test Connection** (shows success/failure with server version + round-trip), **Cancel**, **Save**, **Save & Connect**.
- **Test Connection states:** idle → testing (spinner) → success (server version, TLS in-use badge) | failure (typed error: DNS, refused, timeout, auth failed, TLS error).

The dialog binds to a `ConnectionConfig` view-model; the canonical config and error shapes are owned by the connector ([../connector/design.md](../connector/design.md#9-configuration-model)). Passwords are stored via the Asset Store Kit, never in the saved config (see [../architecture.md](../architecture.md#5-security)).

### 2.1 Server identity (driver-neutral)

The workspace connection band shows the connection name on the first line and the server
identity on the metadata line, e.g. `Browser connected · MySQL 8.0.44 · 127.0.0.1:3306`.
The same value is reused, compacted, by the status bar and the connection detail row so the
surfaces cannot disagree.

- **Live only.** A product and version are rendered only while the session that reported them
  is open. Nothing is persisted, so a version can never be presented as current after it goes
  stale. `ConnectionProfile` deliberately carries no server version.
- **Offline placeholder.** With no live session the configured engine is shown instead:
  `Editor context · PostgreSQL · not connected · host:5432`. A live session that reports no
  version shows `· version unavailable` rather than a blank or a guess.
- **Compatible products.** When the detected product differs from the configured driver, both
  are disclosed: `Editor connected · MariaDB 11.4 · MySQL driver · host:3306`.
- **Selection order.** The active tab's ready editor session wins, then the connected browser
  session, then the offline placeholder.
- **Test Connection does not register identity.** Its session closes immediately, so it may
  report the product/version in the dialog but never populates the workspace band.
- **Adding an engine** means populating `ServerInfo.productName` and `ServerInfo.version` in the
  new driver. The UI has no engine-specific branch and never parses `driverId` or version strings.
- An endpoint edit (driver, host, port, user, or SSL) closes the live session and clears its
  identity, so a new endpoint is never shown beside the previous server's version.

## 3. SQL workspace (authoring + initial streamed execution built; retained result UI next)

The authoritative behavior, state, security, performance budgets, and module decomposition live in [SQL Editor — Design & Product Specification](../sql-editor/design.md). The shell-level decisions are:

- Bundle **CodeMirror 6** and `@codemirror/lang-sql` as local assets under `entry/src/main/resources/rawfile/editor/`; one Web view swaps retained per-tab `EditorState`s.
- Use a versioned structured ArkTS ↔ Web bridge for snapshots, selection/source ranges, execution requests, diagnostics, metadata completion, and theme/context changes. SQL is data, never interpolated JavaScript.
- Configure the MySQL dialect for parsing, highlighting, keyword/schema completion, comments, and bracket behavior. A shared `MetadataCatalog` feeds both the object browser and editor; the editor does not scrape the rendered tree.
- Treat Lezer parse errors as non-blocking **parser hints**. `@codemirror/lang-sql` does not include an authoritative MySQL linter or formatter.
- Bundle `sql-formatter` separately and disable it for unsupported stored-program/custom-`DELIMITER` regions.
- Give every query tab an isolated lazy execution session; stream exact, acknowledged, memory-bounded results into a native read-only virtualized grid.
- Place **Results · Messages · History** in a resizable lower pane. Keep connection, schema, row limit, transaction, and insecure-transport state visible.
- Enable runtime controls from the selected driver's capability snapshot. `SqlDialectProfile` configures editor syntax only; it does not claim transaction, streaming, cancellation, or explain support.
- Treat profile autocommit as the desired initial mode and normalized server status as authoritative. Manual mode can have no open transaction; Commit/Rollback enable only while `inTransaction` is true.
- Adapt the embedded navigator into a drawer and stack/switch panes at tablet portrait or narrow split-screen widths. Toolbar labels collapse to icons before controls disappear, tabs/toolbars remain horizontally scrollable, and coarse-pointer controls expand to 44-vp hit areas.

The **SQL Workspace** screen in [mockup.html](./mockup.html) demonstrates query tabs, current-statement highlighting, Run/Script/Stop, sorting/filtering, result pin/value/export affordances, Messages/History, transaction controls, recovery, and the plain-TCP warning. Its controls simulate local states and do not contact a database. The **Workspace preview** selector sits outside the product surface and exposes the required visual state matrix:

| Preview state | Required production meaning |
|---|---|
| Running / cancel requested | Progress is announced; repeated Stop is disabled while cancellation resolves |
| Complete / row-limit / byte-limit | Bounded result identifies whether it is complete and, when truncated, the exact reason and session outcome |
| Empty / server error | Empty success remains distinct from failure; ordinary server errors preserve a synchronized session |
| Disconnected / unknown outcome | No automatic replay; reconnect is explicit |
| Workspace memory pressure | Pause result intake and ask what retained result to close/unpin or whether to discard/cancel |
| Open transaction / close prompt | Manual mode alone is not a transaction; Commit/Rollback/Cancel protects real server-reported open work |
| Recovered drafts | Documents return, but sessions, results, and transactions do not |

Desktop keeps the navigator and editor/results split visible. At narrow widths the navigator becomes an explicit drawer and **Editor / Results** becomes a primary-pane switch. Both modes must preserve document/result state rather than recreate the Web editor or result data source.
