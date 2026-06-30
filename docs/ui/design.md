# UI — Design (app shell + connection management)

| | |
|---|---|
| **Module** | `ui` — the ArkUI application (shell, navigation, connection management) |
| **Code (when built)** | `entry/` (HAP) |
| **Companion docs** | [mockup.html](./mockup.html) (visual guidance) · [../connector/design.md](../connector/design.md) (engine it drives) · [../connector/plan.md](../connector/plan.md) (build phases — incl. this UI's P4) · [../architecture.md](../architecture.md) (system context) |
| **Last updated** | 2026-06-30 |

The UI module is the ArkUI front end. It runs on the **UI thread** and talks to the headless [connector](../connector/design.md) running in a Worker via the Promise-based RPC bridge (see [../architecture.md](../architecture.md#43-threading-model)). For the current milestone it covers the **app shell** and **connection management**; the SQL editor and result grid are future modules (see [../roadmap.md](../roadmap.md)). The **object browser** (the post-login navigator tree of databases & objects) has its own design — see [../object-browser/design.md](../object-browser/design.md).

> **The UI has no standalone build plan.** It grows *adaptively* as modules are added: each module's plan includes the UI work that surfaces it (e.g. the connection-management screens are built in [../connector/plan.md](../connector/plan.md) **P4**). This document and [mockup.html](./mockup.html) are the cumulative design those phases build toward.

---

## 1. Layout (PC/2in1 first)

A classic three-pane desktop layout, implemented with ArkUI. The **object browser** (left navigator tree) is now built ([../object-browser/design.md](../object-browser/design.md)); the editor/grid panes below remain the **target** workspace shape, delivered by the future SQL-editor module — the current milestone builds the shell frame, the connection surface, and the navigator.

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
| SQL editor | `Web` component hosting CodeMirror 6 |
| Result grid | virtualized `Grid`/`List` with `LazyForEach` |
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

## 3. SQL editor (design fixed now, built later)

The SQL editor is a future module ([SQL editor in roadmap.md](../roadmap.md#sql-editor--result-grid-future-module-sql-editor)), but its approach is already decided so the shell can host it cleanly:

- **CodeMirror 6** bundled as static assets under `entry/src/main/resources/rawfile/editor/`, loaded into a `Web` component.
- Bridge ArkTS ↔ Web via `javaScriptProxy` / `runJavaScript`: read selection/current-statement, set content/theme.
- `@codemirror/lang-sql` (MySQL dialect) provides highlighting, bracket matching, and **schema-aware autocomplete** (fed table/column names from the object browser).
- **Syntax checking:** CodeMirror's SQL linter for client-side checks, optionally augmented by server-side `EXPLAIN`/prepare validation.

> The full three-pane **workspace** mockup (editor + result grid + object tree) will be (re)introduced with the SQL-editor module. The current [mockup.html](./mockup.html) intentionally shows only the **Connections** and **New Connection** screens.
