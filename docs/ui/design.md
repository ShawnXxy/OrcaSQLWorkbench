# UI — Design (app shell + connection management)

| | |
|---|---|
| **Module** | `ui` — the ArkUI application (shell, navigation, connection management) |
| **Code (when built)** | `entry/` (HAP) |
| **Companion docs** | [mockup.html](./mockup.html) (visual guidance) · [../connector/design.md](../connector/design.md) (engine it drives) · [../connector/plan.md](../connector/plan.md) (build phases — incl. this UI's P4) · [../architecture.md](../architecture.md) (system context) |
| **Last updated** | 2026-07-16 |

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
│     • Views  │  │ Result Grid (rows, columns, paging)               │  │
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

## 3. SQL workspace (specified, built next)

The authoritative behavior, state, security, performance budgets, and module decomposition live in [SQL Editor — Design & Product Specification](../sql-editor/design.md). The shell-level decisions are:

- Bundle **CodeMirror 6** and `@codemirror/lang-sql` as local assets under `entry/src/main/resources/rawfile/editor/`; one Web view swaps retained per-tab `EditorState`s.
- Use a versioned structured ArkTS ↔ Web bridge for snapshots, selection/source ranges, execution requests, diagnostics, metadata completion, and theme/context changes. SQL is data, never interpolated JavaScript.
- Configure the MySQL dialect for parsing, highlighting, keyword/schema completion, comments, and bracket behavior. A shared `MetadataCatalog` feeds both the object browser and editor; the editor does not scrape the rendered tree.
- Treat Lezer parse errors as non-blocking **parser hints**. `@codemirror/lang-sql` does not include an authoritative MySQL linter or formatter.
- Bundle `sql-formatter` separately and disable it for unsupported stored-program/custom-`DELIMITER` regions.
- Give every query tab an isolated lazy execution session; stream exact, acknowledged, memory-bounded results into a native read-only virtualized grid.
- Place **Results · Messages · History** in a resizable lower pane. Keep connection, schema, row limit, transaction, and insecure-transport state visible.
- Adapt the embedded navigator into a drawer and stack/switch panes at tablet portrait or narrow split-screen widths.

The **SQL Workspace** screen in [mockup.html](./mockup.html) now demonstrates query tabs, current-statement highlighting, Run/Script/Stop, result pin/filter/export affordances, Messages/History, manual transaction controls, and the plain-TCP warning. Its controls simulate local states and do not contact a database.
