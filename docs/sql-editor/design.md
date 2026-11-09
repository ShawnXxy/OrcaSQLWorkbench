# SQL Editor — Design

| | |
|---|---|
| **Module** | `sql-editor` — SQL documents, execution, result inspection, history, and transaction controls |
| **Code** | `entry/src/main/ets/features/sql-editor/` (ArkUI workspace, stores, bridge) + `entry/src/main/ets/workers/engine.worker.ets` (RPC) + external `@arkdb/mysql` HAR (streaming query/result interface) + `tools/sql-editor-web/` (CodeMirror bundle) |
| **Companion docs** | [../architecture.md](../architecture.md) · [../connector/design.md](../connector/design.md) · [../object-browser/design.md](../object-browser/design.md) · [../ui/design.md](../ui/design.md) · [interactive mockup](../ui/mockup.html) · [../roadmap.md](../roadmap.md#44-sql-editor) (remaining work) |
| **Last updated** | 2026-10-13 |
| **Status** | Implemented. Repository-verifiable behavior covers authoring, bounded execution/results, cancellation, transactions, persistence, and recovery paths. The device-evidence contract and registered target-test source are present, while physical tablet and 2in1 rows remain blocked under [S3](../roadmap.md#s3). Backup migration remains [S1](../roadmap.md#s1), and Worker-exit target-device evidence remains [G5](../roadmap.md#g5). |
| **Initial engine** | MySQL; editor architecture is dialect-aware |

The SQL Editor is OrcaSQL's main working surface. It lets a developer or DBA create and recover SQL documents, bind each document to a connection and schema, execute a statement, selection, or script, inspect one or more returned result sets, control a transaction, stop long-running work, export loaded rows, and revisit private local history.

This document is the maintenance reference for the shipped module. Remaining work and known limitations are tracked in [../roadmap.md](../roadmap.md#44-sql-editor).

> **Scope boundary.** v1 provides a read-only result grid. Editing result cells and writing changes back to the database are explicitly deferred. TLS is owned by the connector; the workspace carries and displays the negotiated transport per live session.

> **How to read this document.** Where the document and the code disagree, the code is correct — please fix the document in the same change. Line references are indicative, not pinned.

---

## 1. Goals, non-goals, and release profile

### 1.1 Goals

- Provide a dependable SQL authoring surface with line numbers, undo/redo, search, comments, bracket matching, MySQL highlighting, completion, and formatting.
- Give precise, predictable execution semantics for the current statement, selected SQL, and a whole script.
- Keep each editor tab's schema, autocommit, and transaction state isolated from other tabs.
- Show query results without allowing an unbounded result to exhaust UI, Worker, or device memory.
- Stop a running MySQL statement without normally destroying its editor session or transaction.
- Preserve exact result values across the Worker boundary, including `BIGINT`, binary values, decimals, dates, and `NULL`.
- Keep the UI responsive by retaining all socket/protocol work on the Worker.
- Recover unsaved documents after process loss and keep a capped, searchable, private query history.
- Make MySQL the first concrete dialect without coupling the workspace UI to MySQL-specific classes.
- Reuse one metadata catalog for both the navigator and editor completion.

### 1.2 Non-goals for v1

- Inline result editing or generated `INSERT`/`UPDATE`/`DELETE` write-back.
- Prepared/binary protocol (`COM_STMT_*`) and bound query parameters.
- An unbounded **Fetch all** operation.
- Server cursors or fake offset-based paging for arbitrary user SQL.
- Full-result streaming export; v1 exports rows already loaded in the grid.
- Visual EXPLAIN graphs, visual query builder, debugger, scheduling, or AI assistance.
- Detached result windows or arbitrary user-configurable keymaps.
- Executing through any driver other than MySQL.

### 1.3 Approved v1 product choices

| Decision | v1 behavior |
|---|---|
| Editor session ownership | One lazy MySQL execution session per editor tab |
| Shared connections | One browser/metadata session and one control session per saved profile |
| First release | Balanced MVP: tabs, files/recovery, intelligence, execution, results, output/history, export, transactions, and Stop |
| Query history | Enabled by default in private local storage, capped and clearable |
| Stop behavior | Graceful cancellation through a neutral driver control contract; MySQL implements it with `KILL QUERY`; explicit force-disconnect fallback |
| Default row limit | 1,000 rows; no unbounded **All** choice |
| Results | Read-only and memory-bounded |

---

## 2. Research synthesis

Navicat, DBeaver, and MySQL Workbench converge on the same durable interaction model. OrcaSQL adopts that model while simplifying it for HarmonyOS tablets and 2-in-1 devices.

| Proven convention | Reference clients | OrcaSQL decision |
|---|---|---|
| Navigator beside a tabbed work area | All three | Keep the existing left object browser; center area owns mixed-profile query tabs |
| Editor above/beside results | DBeaver and Workbench | Resizable editor/result split; horizontal or vertical orientation |
| Separate output/history | Workbench and DBeaver | Lower pane tabs: **Results · Messages · History** |
| Execute current statement or selection | All three | `Ctrl+Enter`; selection wins, otherwise statement at cursor |
| Execute a script statement-by-statement | DBeaver and Workbench | Client-side planner, sequential execution, per-statement outcomes |
| Result tabs and pinning | DBeaver and Workbench | Group result tabs by run/statement/result set; pin prevents normal replacement |
| Active connection and schema selectors | DBeaver | Always visible in the SQL toolbar |
| Stop without restarting the connection | Workbench | Separate control connection sends `KILL QUERY` |
| Visible autocommit/commit/rollback | DBeaver and Workbench | State belongs to the active editor tab's session |
| Configurable row limit | Workbench | Default 1,000 with bounded choices |
| Metadata-aware completion | All three | Lazy shared metadata catalog feeds CodeMirror |
| Formatting, snippets, explain | All three | Formatting in v1; snippets and visual explain deferred |
| Searchable execution history | DBeaver and Workbench | Private local history with retention controls |

### 2.1 Improvements specific to OrcaSQL

- **Transaction isolation by default.** Workbench shares a transaction among query tabs in one connection. OrcaSQL spends an extra server connection per active tab to make accidental cross-tab commit/rollback impossible.
- **Visible destination identity.** Connection and schema remain next to Run, and the tab carries the connection identity, reducing wrong-server execution.
- **Bounded transport, not cosmetic virtualization.** Virtualizing a grid does not reduce memory if every row was already downloaded. OrcaSQL bounds the protocol parser and Worker/UI transport as well as rendering.
- **No misleading validation claim.** CodeMirror parser hints are useful but are not authoritative MySQL validation. Server errors remain authoritative.
- **No hidden replay after failure.** A network failure after a write can have an unknown outcome; OrcaSQL reports that and never silently retries user SQL.

### 2.2 Sources

- [MySQL Workbench Visual SQL Editor](https://dev.mysql.com/doc/workbench/en/wb-sql-editor.html), [toolbar](https://dev.mysql.com/doc/workbench/en/wb-sql-editor-toolbar.html), [result grid](https://dev.mysql.com/doc/workbench/en/wb-develop-sql-editor-results.html), and [output/history](https://dev.mysql.com/doc/workbench/en/wb-develop-sql-editor-history.html).
- [DBeaver SQL Editor](https://dbeaver.com/docs/dbeaver/SQL-Editor/), [SQL execution](https://dbeaver.com/docs/dbeaver/SQL-Execution/), and [SQL Assist](https://dbeaver.com/docs/dbeaver/SQL-Assist-and-Auto-Complete/).
- [Navicat Premium](https://www.navicat.com/en/products/navicat-premium) and Navicat 17 product/manual material.
- [CodeMirror reference](https://codemirror.net/docs/ref/), [`@codemirror/lang-sql`](https://www.npmjs.com/package/@codemirror/lang-sql), and [`sql-formatter`](https://github.com/sql-formatter-org/sql-formatter).
- [MySQL `KILL`](https://dev.mysql.com/doc/refman/8.4/en/kill.html) and [COM_QUERY response protocol](https://dev.mysql.com/doc/dev/mysql-server/latest/page_protocol_com_query_response.html).

---

## 3. Workspace information architecture

### 3.1 Desktop / 2-in-1 layout

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│ Title · menu                                                                 │
├──────────────────────────────────────────────────────────────────────────────┤
│ New  Open  Save │ connection ▼  schema ▼ │ Run  Script  Stop │ Limit 1000 ▼ │
├──────────────────┬───────────────────────────────────────────────────────────┤
│ Object browser   │ [orders.sql* · Prod] [Query 2 · Staging] [+]             │
│                  ├───────────────────────────────────────────────────────────┤
│ Connections      │  1  SELECT o.id, c.name, o.total                         │
│  └─ sales        │  2  FROM orders o                                        │
│     └─ Tables    │  3  JOIN customers c ON c.id = o.customer_id             │
│        └─ orders │                                                           │
│                  ├──────── draggable divider ────────────────────────────────┤
│                  │ Results (248) │ Messages (1) │ History                    │
│                  │ ┌──────┬──────────────┬──────────┐                        │
│                  │ │ id   │ customer     │ total    │                        │
│                  │ └──────┴──────────────┴──────────┘                        │
├──────────────────┴───────────────────────────────────────────────────────────┤
│ Prod · sales · Autocommit · 248 rows loaded · 42 ms · TLS                   │
└──────────────────────────────────────────────────────────────────────────────┘
```

The title/menu shell and navigator remain the existing app frame. The SQL workspace replaces the connected placeholder in `Index.ets`; it is not a separate navigation island.

### 3.2 Adaptive behavior

| Available width/orientation | Behavior |
|---|---|
| Wide landscape | Embedded navigator, horizontal editor/result split by default |
| Narrow landscape | Collapsible navigator; nonessential toolbar labels collapse to icons |
| Tablet portrait | Navigator becomes a drawer; editor and lower pane stack vertically |
| Split-screen/narrow window | One primary pane at a time with explicit Editor/Results toggle; tabs remain scrollable |

The implemented primary-pane fallback activates at measured body width ≤720 vp or height <340 vp. It persists the user's Editor/Results choice, but Results is effective only when lower-pane content exists; otherwise the editor remains visible. Settings v8 persists Below/Beside plus independent 240-vp below height and 420-vp beside width. New installs prefer Beside in wide workspaces; v1–v6 migrations preserve Below. Beside is effective only at width ≥900 vp, height ≥340 vp, normal pane mode, and with content; narrower/collapsed/maximized states fall back visually without overwriting the preference. One dynamic-axis `Flex` keeps stable editor/divider/result child order and flex-basis wrappers retain Web/ResultPane state at zero main-axis size. The existing native `SideBarContainer` switches from embedded to overlay at shell widths ≤970 vp or in portrait, closes on entry, reopens on return to wide layout, and keeps the same workspace component tree. Navigator visibility and result density remain to be persisted. Dynamic labels, loading states, and result counts must not resize fixed toolbar tracks.

### 3.3 Editor tabs

Each tab header contains:

- document title (`Query 1` or file name);
- dirty marker;
- connection color/name;
- running spinner, success marker, or error marker;
- close button.

Tabs may target different profiles. Selecting an object-browser node must not close or replace open tabs. A new query opened from a schema inherits that profile/schema but remains editable offline if the connection later drops.

A single `Web`/CodeMirror view owns one `EditorState` per tab and swaps states. Creating one Web component per tab would multiply memory, bridge instances, and focus bugs.

### 3.4 SQL toolbar

| Group | Controls | Enablement |
|---|---|---|
| Document | New, Open, Save, Save As | Always, subject to dirty/file state |
| Context | Connection selector, schema selector | Schema requires a connected profile or cached metadata |
| Execute | Run current/selection, Run script, Stop | Run requires SQL and a usable profile; Stop only while running/cancelling |
| Edit | Format, Find | Editor ready; Format disabled for unsupported regions |
| Results | Row-limit selector, Export | Export requires loaded rows |
| Transaction | Autocommit toggle, Commit, Rollback | Connected active tab; Commit/Rollback require manual mode/open transaction |

Buttons use familiar icons with tooltips and at least 44-vp hit areas. The visible control can remain compact while its hit target stays accessible.

The implemented toolbar uses measured, deterministic modes: **Full** above 1100 vp, **Compact** from 721–1100 vp (and before the first measurement), and **Narrow** at 720 vp or below. Connection/schema selectors remain visible in every mode. Document labels collapse to 44-vp symbol controls with native API-24 tips and semantic names; status text ellipsizes in the remaining context width. Session, transaction, lower-pane, filter/export, and history settings use horizontally scrollable fixed-height tracks instead of wrapping or overlapping, with Stop placed before secondary options. SQL workspace and result-pane actions use at least 44-vp targets; abbreviated query states expand to full screen-reader descriptions. Breakpoint changes never recreate the retained `CodeEditorHost`.

Visible **Run** and **Script** controls send a versioned `requestExecution` command that validates the active tab/document and enters the same CodeMirror planner used by `Ctrl+Enter` and `Alt+X`; no duplicate native planner exists. Delivery is bounded by a 3-second acknowledgement timeout and is never replayed after Web failure. The row-limit selector offers **100 / 500 / 1,000 / 5,000 / 10,000 / 50,000** rows, defaulting to 1,000 (`SqlWorkspace.ets` `resultLimitValues`; labels in `SqlEditorContext.ets` `ROW_LIMIT_LABELS`). 50,000 is a hard cap — there is no unbounded **All** ([roadmap L11](../roadmap.md#l11)). Row limit, timeout, and stop/continue-on-error policy freeze into the tab's execution context when execution is requested, before lazy session opening, so later tab switches or setting changes cannot alter a background script.

### 3.5 Lower pane

- **Results** — result-set tabs, read-only grid, copy/export/filter/sort, value details.
- **Messages** — one entry per statement plus run summary, warnings, typed errors, cancellation, and timing.
- **History** — searchable local execution history with rerun/open-in-new-tab actions.

The lower pane can be hidden, restored, maximized, or moved beside the editor. A failed run automatically reveals Messages; successful runs with rows reveal Results. The retained-host layout persists normal, 52-vp collapsed-header, and maximized modes plus independent vertical height and beside width. Vertical and horizontal pan gestures preview from a captured start, save once on end, and roll back on cancel/save failure. Below clamps to 160–600 vp while reserving 160 vp editor height; Beside clamps to 280–800 vp while reserving 320 vp editor width plus a 20-vp divider. Maximized and narrow one-pane modes keep the inactive Web/ResultPane mounted at zero main-axis size.

---

## 4. User workflows

### 4.1 Create, recover, open, and save

1. **New query** creates an untitled recoverable draft bound to the active profile/schema if available.
2. **Open** uses the system document picker for `.sql` and text files.
3. **Save** writes the existing document URI; **Save As** obtains a new URI.
4. Untitled/dirty documents are atomically autosaved to app-private recovery storage after a debounce and on background/tab switch.
5. Closing a dirty document prompts **Save · Discard · Cancel**.
6. On restart, recover tab order, active tab, title, connection/profile binding, schema, cursor/selection/scroll, and editor text. Do not recover result values or transaction state.
7. A recovered tab that previously had an open transaction shows a neutral notice that the old database session ended and uncommitted work was not preserved.
8. Failed or incomplete draft recovery shows a persistent warning and **Retry recovery**. Readable tabs remain available, but autosave is paused and **Save As** keeps current edits outside the recovery store. Retry adds recovered tabs without replacing current edits or running SQL.

The implemented tab close control blocks running and pending-command tabs, resolves an open transaction with **Commit · Rollback · Cancel**, and requires **Save · Discard · Cancel** for dirty drafts. Save requests a fresh tab-addressed Web snapshot before writing. A bound URI is written directly; unavailable or expired access falls back to the system Save As picker. Picker cancellation keeps the dirty tab and close prompt intact. Session cleanup succeeds before the durable model, execution context, manifest, and retained Web state are removed.

### 4.2 Execute current statement or selection

`Ctrl+Enter` follows this rule:

1. If the primary selection is non-empty, plan and execute the complete SQL in that selection.
2. Otherwise, locate the statement containing the main cursor and execute it.
3. Ignore whitespace/comment-only fragments.
4. Highlight the submitted source range while the statement runs.
5. Replace the previous unpinned result group for the tab; pinned groups remain.

A selection can contain multiple complete statements. They execute sequentially as a small script and produce one outcome per statement.

### 4.3 Execute script

`Alt+X` executes the whole document, or the selection when present.

- Parse client-side and send one statement per `COM_QUERY`.
- Default error policy: **stop on first error**.
- Optional run-level policy: **continue after error**.
- Do not automatically wrap the script in a transaction; MySQL DDL can implicitly commit.
- A script run has one `runId`; every statement has its own `statementId`, source range, result group, and history entry.
- Progress reports `statement n / total`; Stop targets the currently executing statement and prevents subsequent statements from starting.

The implemented toolbar exposes **Stop on error** (default) and **Continue on error**. Only ordinary server statement errors are continuable; cancellation, timeout, protocol, network, validation, and unknown-outcome failures always terminate the run. Run-level result state retains any earlier failure even when a later statement succeeds.

### 4.4 Stop and timeout

1. The active execution session exposes an opaque `ServerInfo.connectionHandle` learned during connect.
2. A separate control connection for the same profile is wrapped by the driver's neutral `DbExecutionController`.
3. The Worker asks that controller to cancel the execution handle; the MySQL implementation alone validates its numeric thread id and sends `KILL QUERY <threadId>`.
4. Stop enters `cancelRequested`; the button becomes a non-clickable cancelling state.
5. MySQL interruption error `1317` maps to `Cancelled` only when cancellation was requested. Timer-driven cancellation maps to `Timeout`.
6. The execution session normally returns to Ready, and an open transaction remains open.
7. If the statement completes before cancellation is dispatched, no control command is sent.
8. If graceful cancellation is unsupported or fails, offer **Force disconnect** with a warning that the tab session and uncommitted transaction will be lost.

Stop, timeout, and truncation share the statement's in-flight cancellation. A queued cancellation cannot target a different statement or a replacement editor session. After dispatch, the editor session cannot run another statement or session command, and the execution response does not complete, until cancellation settles. A definitive server or validation refusal leaves the statement's own result and transaction status intact, and a late no-op retry cannot turn that refusal into cancellation success. An uncertain control failure instead invalidates the originating editor session, waits for its cleanup, rejects blocked chunk acknowledgements, and reports an unknown outcome; SQL is not replayed. Other editor sessions remain usable, and their shared control references are retained.

If execution fails while a cancellation is still queued, the Worker retains the Stop or timeout owner while classifying a recognized interruption and marks the unsent cancellation accordingly; unrelated server errors retain their own kind. A successful execution can win before cancellation dispatch, or after a definitive refusal. Once dispatched, an accepted cancellation owns the outcome even if the driver returns success before the control acknowledgement. When history is enabled, the workspace records the completed dispatch before advancing the coordinator to a later statement or terminal state.

When the workspace receives a timeout request while a chunk is blocked by retention pressure, it prepares a reversible timeout stop so that a later result summary can be reconciled after the withheld acknowledgement is released. Already retained rows stay within the workspace budget, and later chunks are acknowledged without being retained. A refused timeout cancellation restores the blocked chunk and its pressure decision; an uncertain outcome remains unknown.

Late timeout, truncation, cancellation-failure, and completion callbacks cannot alter a replacement statement. Force disconnect still closes the originating session if its statement completes first, but does not close a replacement session or interrupt a later command.

### 4.5 Transactions

- `ConnectionConfig.autocommit` is the desired initial preference. Persist it in `ConnectionProfile` (migration default `true`) and apply it when an editor session opens.
- Normalized server status returned after connect and every command is authoritative for `autocommit` and `inTransaction`; the UI never infers transaction state from SQL text.
- Manual mode does **not** imply an open transaction. Commit/Rollback are enabled only while the server reports `inTransaction = true`.
- Switching from manual mode to autocommit while a transaction is open prompts **Commit · Rollback · Cancel**, because enabling MySQL autocommit may commit the transaction.
- Commit/Rollback apply only to the active tab's execution session.
- Closing a tab, disconnecting a profile, or changing its connection while `IN_TRANS` prompts **Commit · Rollback · Cancel**.
- Switching tabs never commits or rolls back.
- A network loss during a write can leave the result unknown. Report **Outcome unknown** and never automatically replay the SQL.

The current implementation permits ordinary tab/profile activation without touching another tab's transaction. Changing the active tab's own connection or schema provides inline **Commit · Rollback · Cancel**, then closes/replaces the old idle session before changing the durable binding; failures preserve the old binding, and deleted-profile documents remain saveable and rebindable. Profile Disconnect/Delete remains blocked while any matching tab is planning/running/cancelling or executing a session command. Open transactions instead show **Commit all · Roll back all · Cancel**; tabs resolve sequentially in workspace order, each returned status is applied immediately, and a later failure leaves the operation open so retry addresses only transactions still reported open. Dirty documents, retained results, and durable tabs are never removed by profile teardown. Tab close provides its own transaction resolution before continuing to dirty-draft confirmation.

### 4.6 Object-browser integration

The implemented navigator exposes these actions through an explicit 44-vp `⋮` menu without replacing normal row selection/expansion:

- database: **New query in schema**;
- table/view: **Select first N rows**;
- any object: **Insert qualified name**, **Copy qualified name**;
- schema/group/object: **Refresh metadata**.

Generated identifiers use the dialect profile's quoting rules. User-authored SQL is sent exactly as selected/planned.

**New query** opens an empty dirty tab bound to the selected profile/schema. **Select first 100 rows** opens a bound tab with one generated, bounded, dialect-quoted statement and executes it once through the existing exact native execution path. **Insert qualified name** replaces the active CodeMirror selection only when that tab belongs to the object's profile; cross-profile insertion is omitted/rejected to prevent wrong-server editing. The versioned `insertText` command is capped at 64 KiB, requires exact active tab/document version, and relies on the normal dirty/version/debounced-snapshot flow. It is never replayed after Web failure. Copy uses the system pasteboard; Refresh reloads the owning profile/schema/group scope through the shared metadata catalog.

---

## 5. Statement planning

OrcaSQL deliberately keeps `CLIENT_MULTI_STATEMENTS` disabled. Scripts are split by a client-side planner and each statement is sent separately, yielding clear progress, errors, history, and Stop behavior.

### 5.1 Planner contract

```typescript
export class SqlSourceRange {
  from: number = 0;       // UTF-16 CodeMirror offset, inclusive
  to: number = 0;         // exclusive
  startLine: number = 1;
  endLine: number = 1;
}

export class PlannedStatement {
  ordinal: number = 0;
  sql: string = '';
  delimiter: string = ';';
  range: SqlSourceRange = new SqlSourceRange();
}

export interface StatementPlanner {
  statementAt(sql: string, cursor: number): PlannedStatement | null;
  statementsIn(sql: string, from: number, to: number): PlannedStatement[];
}
```

### 5.2 MySQL lexical requirements

The MySQL planner must not split a delimiter inside:

- single- or double-quoted strings;
- backtick-quoted identifiers;
- escaped quote sequences;
- `#` comments;
- valid `-- ` line comments;
- `/* ... */` block comments;
- MySQL version comments such as `/*!80000 ... */`.

It recognizes line-leading `DELIMITER <token>` as a **client command**. That line changes the planner delimiter and is never sent to MySQL. This is required for procedures, functions, triggers, and events containing semicolons.

Every planned statement retains its source range. Results, errors, history, and navigation back to the editor use this range.

### 5.3 Parser hints versus validation

`@codemirror/lang-sql` supplies a Lezer parser. Error nodes may produce lightweight **Parser hint** diagnostics after a debounce. These hints:

- do not block execution;
- are labeled as parser hints, not MySQL errors;
- may be incomplete for server-version-specific syntax and stored programs;
- disappear or move with document edits through CodeMirror diagnostics.

Server ERR packets, including code and SQLSTATE, are authoritative. Visual `EXPLAIN` is not implemented ([roadmap L19](../roadmap.md#l19)); validation is never run silently on every edit.

---

## 6. Editor engine and Web bridge

### 6.1 Bundled editor

The local Web bundle contains:

- CodeMirror 6 core/state/view;
- history, search, comments, bracket matching, folding, selection matching, and autocompletion;
- `@codemirror/lang-sql` configured with the MySQL dialect;
- `sql-formatter` configured with `language: 'mysql'`;
- OrcaSQL theme, keymap, statement planner, and bridge code.

Source lives under `tools/sql-editor-web/`; generated assets are committed under `entry/src/main/resources/rawfile/editor/`. Dependencies and bundle output are pinned and reproducible. Third-party MIT notices ship with the app.

> `@codemirror/lang-sql` provides dialect parsing, highlighting, keyword completion, and schema completion. It does **not** provide a MySQL semantic linter or SQL formatter. Formatting is a separate dependency, and diagnostics require an OrcaSQL source.

### 6.2 Dynamic configuration

Use CodeMirror `Compartment`s to change without rebuilding the editor:

- SQL dialect;
- schema completion snapshot and default schema;
- light/dark theme;
- keymap/preferences;
- parser diagnostics.

Keyword completion uses uppercase labels by default. Persisted settings are at **version 8** (`SqlEditorSettings.ets`) and cover **UPPER/lower** keyword case, **Follow system/Light/Dark** theme, **Tab indents / Tab moves focus**, pane orientation and sizing, history retention, statement timeout, error policy, row limit, and autocommit; versions 1–7 migrate without resetting unrelated settings. New installs and versions 1–5, which had no theme preference, use **Follow system**. Version 6/7 Light/Dark values are preserved: those schemas do not record whether Light was defaulted or explicitly selected. Existing users can opt into **Follow system** in Preferences. Theme, keymap, dialect/completion, and diagnostics each use a retained CodeMirror compartment. Theme changes reconfigure active, retained, and future tab states; current preferences are also resent on activation/reload. Schema completion receives databases, tables/views, and lazily loaded columns from `MetadataCatalog`.

`CodeEditorHost` observes `currentColorMode`, resolves `system` to a concrete `light`/`dark`, and changes only the native Web appearance and theme bridge command. Explicit Light/Dark choices are not overwritten by system changes. Initial Web media preference selects the palette before native preferences arrive. Dark syntax highlighting uses authored high-contrast colors; the light syntax palette is unchanged. `setTheme` is application-wide, like `setLanguage`, so an in-flight tab activation or document edit cannot reject an appearance update on a stale SQL tab/version. Execution, insertion, and diagnostic commands retain their existing context checks. Theme reconfiguration preserves text, selection, document versions, scroll offsets, open search fields/focus, and undo history; it neither reloads Web nor writes preferences on system changes.

> **Read-only is retired.** A user-facing read-only toggle existed through settings v6. Legacy v6 and v7/v8 payloads still validate the boolean field so unrelated preferences remain readable, but decoding and encoding normalize it to `false`. Bridge version 3 has no `setReadOnly` command or CodeMirror read-only compartment; the editor remains writable.

### 6.3 Formatting

- `Ctrl+Shift+F` formats the selection, or current statement when no selection exists.
- Apply formatted text as one CodeMirror transaction so one Undo restores the original.
- Preserve the original text and show a non-destructive error if formatting fails.
- `sql-formatter` explicitly does not support stored procedures or alternate delimiters. Detect a `DELIMITER`/stored-program region and disable formatting with a clear reason rather than damage SQL.

### 6.4 Bridge contract

The bridge is structured and versioned. It never builds executable JavaScript strings containing SQL.

Web-to-ArkTS events use one allowlisted `javaScriptProxy` method, `orcasqlHost.postMessage(serializedEvent)`. ArkTS-to-Web commands use `WebviewController.runJavaScript()` only to invoke `receiveBase64('<base64-json>')`; SQL and document JSON never appear directly in executable script text. A browser-only custom event fallback supports the deterministic test harness.

**Web → ArkTS events**

| Event | Payload |
|---|---|
| `ready` | bridge version, capabilities |
| `documentChanged` | tab id, document version, dirty flag; full snapshot only on debounce/request |
| `selectionChanged` | tab id, version, anchor/head, cursor line/column |
| `executeRequested` | mode (`statement`/`script`), tab id, document version, planned ranges |
| `completionMetadataRequested` | profile/schema/table context, request id |
| `diagnosticsChanged` | parser-hint count and diagnostics |
| `focusChanged` | focused/unfocused |
| `bridgeError` | operation and sanitized message; no SQL text |

**ArkTS → Web commands**

| Command | Purpose |
|---|---|
| `activateTab` | Create/swap to the tab's `EditorState` |
| `closeTab` | Drop its Web editor state |
| `replaceDocument` | Open/recover/revert content with a new version |
| `getSnapshot` | Request text/selection/scroll state for persistence or execution |
| `setDialectContext` | Reconfigure dialect, schema, and completion snapshot |
| `formatRange` | Format and replace one source range |
| `setDiagnostics` | Apply server/parser diagnostics |
| `revealRange` | Navigate to an error/history source range |
| `insertText` | Replace the active selection with bounded, tab/version-addressed generated text |
| `requestExecution` | Invoke current/selection or script planning for the exact active tab/version |
| `setTheme` | Set the concrete light/dark appearance shared by all editor tabs |
| `setKeymap` | Switch Tab between indentation and focus traversal |
| `setLanguage` | Set the language shared by all editor tabs to `zh-Hans` or `en` |
| `focusEditor` | Restore keyboard focus |

Bridge version 3 rejects commands from earlier versions and rejects the removed `setReadOnly` command as unsupported. Every request/reply carries a request id and document version. Stale replies are discarded.

`setLanguage` accepts a payload with one language preference, `{ language: 'zh-Hans' }` or `{ language: 'en' }`. It uses the version-3 bridge envelope: `requestId` must be a string, `tabId` must be non-empty, and `documentVersion` must be a non-negative safe integer. Unlike document-specific commands, it does not require that the tab exist or be active, or that the document version match the editor's current revision. This independence does not bypass bridge version or payload validation.

The command updates the active editor and retained tab configurations without changing SQL text, document versions, selections, undo history, or viewports. An open search panel keeps its query, replacement fields, options, and focus when its labels are rebuilt. An unchanged language is acknowledged without rebuilding; invalid language values are rejected. `commandComplete` echoes the request's correlation fields and the applied language. Pending field edits remain effective for subsequent Find/Replace actions.

### 6.5 Web security

- Load only app-bundled local assets.
- Restrictive CSP: local scripts only; inline styles are allowed solely because CodeMirror installs generated style modules at runtime; fonts, images, frames, workers, and network remain blocked (`connect-src 'none'`).
- Do not expose host, user, password, certificates, or connection config to JavaScript.
- Allowlist the smallest bridge method set.
- Block external navigation and new windows.
- Keep user SQL only in the active/recoverable document path; never place it in a URL, log message, or interpolated script.
- Preserve a keyboard route out of the editor using CodeMirror tab-focus mode.

---

## 7. Dialect architecture

The UI chooses editor behavior through an entry-layer profile keyed by `ConnectionProfile.driverId`.

```typescript
// entry/src/main/ets/features/sql-editor/model/SqlDialectProfile.ets
export class SqlDialectProfile {
  driverId: string = '';               // neutral defaults — no engine baked in
  codeMirrorDialect: string = '';
  formatterLanguage: string = '';
  identifierOpen: string = '';
  identifierClose: string = '';
  defaultDelimiter: string = ';';
  supportsDelimiterCommand: boolean = false;
  keywordCase: string = 'upper';
}
```

The class deliberately defaults to **empty strings**, not MySQL values — a profile is meaningless until a driver fills it in, and a MySQL-shaped default would let a missing registration silently behave like MySQL. Concrete values come from `SqlDialectRegistry.ets` `createMySqlDialect()`: `driverId`/`codeMirrorDialect`/`formatterLanguage` = `'mysql'`, backtick identifier quoting, `;` delimiter, `supportsDelimiterCommand = true`.

`SqlDialectProfile` belongs to `entry/features/sql-editor/` and describes editor-only syntax behavior. Runtime enablement comes from the registered factory's `DriverCapabilities` (`supportsTransactions`, `supportsStreamingResults`, `supportsMultipleResults`, `supportsGracefulCancel`, `supportsExplain`, and related flags), returned to the UI when a session opens. The two sources must not duplicate capability state.

`SqlDialectRegistry` registers exactly one dialect today ([roadmap L21](../roadmap.md#l21)). The profile boundary keeps dialect syntax choices separate from driver metadata, streaming, and cancellation implementations.

Do not prematurely extract `@arkdb/core`. The repository's existing rule still applies: extract shared driver infrastructure when a second wire driver creates real common code.

---

## 8. Runtime architecture and session ownership

### 8.1 Component view

```mermaid
flowchart LR
  subgraph UI["entry · UI thread"]
    WS[WorkspaceViewModel]
    CE[CodeEditorHost]
    RG[ResultGrid]
    OP[Messages / History]
    MC[MetadataCatalog]
    ST[Workspace + History stores]
  end

  subgraph RPC["entry · Worker RPC and ownership"]
    CC[EngineRpcClient]
    SR[SessionRegistry + per-session queues]
    DR[DriverRegistry]
  end

  subgraph CORE["@arkdb/mysql · neutral contracts + MySQL adapters"]
    DC[DbConnection]
    MP[MetadataProvider]
    EC[DbExecutionController]
    QS[MySQL streaming parser]
  end

  DB[(MySQL)]

  CE <--> WS
  RG <--> WS
  OP <--> WS
  WS <--> CC
  MC <--> CC
  WS <--> ST
  CC <--> SR
  SR --> DR
  DR --> DC
  DR --> MP
  DR --> EC
  DC --> QS
  QS <--> DB
  MP <--> DB
  EC <--> DB
```

### 8.2 Session identities

A saved connection profile is not a live session.

| Identifier | Lifetime | Meaning |
|---|---|---|
| `profileId` | Persisted | Saved connection/credential identity |
| `tabId` | Persisted with draft | SQL document identity |
| `sessionId` | Runtime | One live `DbConnection`; editor session ids are derived/generated per tab |
| `runId` | One script/current run | Groups statement outcomes |
| `statementId` | One statement | Correlates streaming events, cancellation, errors, and history |
| `resultSetId` | One returned set | Identifies a grid tab within a statement |

### 8.3 Session types

| Kind | Count | Purpose |
|---|---|---|
| Browser/metadata | One per connected profile | Object tree and completion metadata through the driver's `MetadataProvider` |
| Editor execution | One per open/used tab | User SQL, schema, autocommit, transaction, result stream |
| Control | One per profile with cancelable editor sessions | A driver `DbExecutionController`; MySQL uses a dedicated connection for `KILL QUERY`; never accepts user SQL |

Editor sessions open lazily on first execution. Before the first cancelable editor execution for a profile, `SessionRegistry` ensures a control connection/controller exists. Each editor session holds one control reference; the reference is released when that editor session closes. The control session closes only after the last reference and in-flight control action finish. Profile disconnect resolves running-query and transaction decisions, then closes browser, editor, and control sessions. If a control session is lost, graceful Stop is unavailable until it is re-established; the UI may offer explicit force disconnect but must never route user SQL through the control connection.

An opening request has one `connectTimeoutMs` budget shared by permission activation, queueing, control acquisition, and editor connection setup. Expired queued work cannot start a connection or replace an existing session. Timeout cleanup removes the originating request's records and releases only its control reference; other editors retain their shared control connection. The control reference transfers inside the serialized operation that publishes the ready editor. If queued close removes the editor before opening completion is committed, the opening is rejected. Close releases that reference even when its socket cleanup fails. Candidate cleanup has a 3-second bound and reports rejection or non-settlement as a cleanup failure. Cleanup of independent candidates runs concurrently.

### 8.4 Strict per-session serialization

Two operations for the same `DbConnection` must never overlap — the MySQL wire protocol is a strict request/response sequence, so an interleaved command corrupts sequencing for every later statement on that connection.

`SessionRegistry` enforces this with a per-session promise queue. `SessionQueue` holds a `tail` promise; each `run()` chains onto the previous tail and returns the new one, so commands for one session execute strictly in order regardless of how the Worker's message handler is scheduled. Different editor sessions and the control session progress concurrently because each owns its own queue.

```typescript
// entry/src/main/ets/workers/SessionRegistry.ets — non-exported
class SessionRecord {
  sessionId: string = '';
  profileId: string = '';
  kind: string = '';                  // browser | editor | control
  connectionHandle: string = '';
  connection: DbConnection | null = null;
  metadata: MetadataProvider | null = null;
  controller: DbExecutionController | null = null;
  controlReferences: number = 0;
}
```

`SessionRecord` is intentionally **not exported** — it holds live `DbConnection` / `MetadataProvider` / `DbExecutionController` instances, which must never escape the Worker. The record carries no `state` / `autocommit` / `inTransaction`: session status is authoritative only as reported by the server on each response, and the UI-side copy lives in `WorkspaceTabRuntime`. `controlReferences` reference-counts the shared per-profile control session so it is closed only when the last user releases it.

### 8.5 Execution and cancellation sequence

```mermaid
sequenceDiagram
  participant UI as Workspace UI
  participant W as Worker / SessionRegistry
  participant E as Editor DbConnection
  participant C as DbExecutionController
  participant DB as MySQL

  UI->>W: execute(statementId, editorSessionId, sql, limit)
  W->>E: queued queryStream(sql)
  E->>DB: COM_QUERY
  DB-->>E: columns + rows
  E-->>W: resultStart + bounded rowChunk
  W-->>UI: stream event
  UI-->>W: chunkAck
  UI->>W: cancel(statementId)
  W->>C: cancel(connectionHandle)
  C->>DB: MySQL adapter sends KILL QUERY with validated numeric thread id
  DB-->>E: ERR 1317
  E-->>W: statementComplete(Cancelled, status)
  W-->>UI: final response and editor session remains usable
```

---

## 9. Engine requirements

### 9.1 Recoverable versus fatal errors

An ordinary server ERR packet — syntax error, duplicate key, missing table — is a *result*, not a connection fault. `MySqlConnection` therefore leaves the connection in `Ready` after a server ERR is fully consumed; only transport or framing failures are fatal. See [connector design §10](../connector/design.md#10-connection-lifecycle).

| Error kind | Connection after fully consumed response |
|---|---|
| Server ERR packet | Return to `Ready` |
| Requested cancellation / query timeout | Return to `Ready` when protocol remains synchronized |
| Client validation | Reject before entering `Querying` or writing `COM_QUERY`; remain `Ready` |
| Network/socket failure | Close and enter `Error`/`Closed` |
| Framing/protocol desynchronization | Close and enter `Error` |
| Unknown failure while response may remain unread | Close defensively |

The decisive acceptance test is: execute invalid SQL, receive a server error, then execute `SELECT 1` successfully on the same connection.

### 9.2 Status and multiple results

Parse and retain status/warning fields from both classic EOF and `CLIENT_DEPRECATE_EOF` OK terminators.

- `SERVER_STATUS_IN_TRANS` drives transaction state.
- `SERVER_STATUS_AUTOCOMMIT` drives autocommit state.
- `SERVER_MORE_RESULTS_EXISTS` causes the parser to consume the next result set from the same statement.

`CALL` and stored programs can return several result sets even though `CLIENT_MULTI_STATEMENTS` remains disabled. Every response must be consumed before the connection returns to Ready.

### 9.3 Streaming API

The neutral `DbConnection` contract exposes streaming while keeping its buffered method for metadata and compatibility callers:

```typescript
query(sql: string): Promise<QueryResult>;
queryStream(sql: string, options: QueryOptions, sink: QueryResultSink): Promise<QueryExecutionSummary>;
setAutocommit(enabled: boolean): Promise<DatabaseSessionStatus>;
commit(): Promise<DatabaseSessionStatus>;
rollback(): Promise<DatabaseSessionStatus>;

export interface QueryResultSink {
  onResultStart(meta: QueryResultMeta): Promise<void>;
  onRows(chunk: QueryRowChunk): Promise<void>;
  onTruncation?(truncation: QueryTruncation): Promise<boolean>;
  onResultEnd(summary: QueryResultSummary): Promise<void>;
}

export class DatabaseSessionStatus {
  autocommit: boolean = true;
  inTransaction: boolean = false;
}

export interface DbExecutionController {
  cancel(connectionHandle: string): Promise<void>;
}
```

The buffered `query()` becomes a collector over `queryStream()`. The object browser keeps using it unchanged for small metadata results. Stream/result models and normalized session status live in the neutral `core/` boundary; MySQL status bits, packets, and interruption codes stay under `mysql/`.

`DbDriverFactory.createExecutionController(controlConnection)` creates the neutral controller when `supportsGracefulCancel` is true. `MySqlExecutionController` validates the opaque handle as an unsigned numeric thread id and issues the fixed `KILL QUERY` command. The Worker never constructs database-specific control SQL.

### 9.4 Limits and truncation

Limits are enforced in this order:

1. **Transport chunk:** emit at most 200 rows or approximately 256 KiB encoded and wait for ACK before producing another chunk.
2. **Per-result cap:** stop forwarding when either the selected row limit or decoded-byte budget is reached; record the first limit hit as the truncation reason.
3. **Workspace retention:** before acknowledging a chunk that would exceed the workspace budget, ask the user to close/unpin retained results, discard the incoming result, or cancel. Never silently evict pinned data.

For row-limit detection, the parser reads at most the selected limit plus one row. If an extra row exists, or a byte cap is reached:

1. mark `truncated = true` and record `truncationReason`;
2. stop forwarding additional values to the UI;
3. request cancellation through `DbExecutionController` so the server stops producing the remaining result;
4. drain/discard only within a 32-MiB/5-second synchronization budget; the one monotonic deadline includes the final row-chunk ACK, control request, packet reads, and authoritative status refresh;
5. preserve the editor session when synchronization is proven, otherwise close it and explain the fallback.

The truncation callback is additive: sinks that do not implement it retain bounded drain-only behavior. A cancellation-aware sink returns `true` only after its control request succeeds. Truncation intent is execution-wide across all result sets. User Stop or timeout may promote it through one per-statement single-flight cancellation; promotion joins a successful KILL and retries exactly once only if the original control request fails.

When expected MySQL error 1317 proves synchronization, observed row packets are not presented as a complete total (`rowCountKnown = false`). Result status remains provisional (`statusKnown = false`) until a bounded `COM_PING` refreshes authoritative transaction state. If synchronization, row delivery, control cancellation, or status refresh exceeds the byte/time budget, the editor connection is closed.

This is a safety limit, not server-side paging. OrcaSQL must not rewrite arbitrary user SQL to append `LIMIT`, because doing so safely across dialect syntax, CTEs, existing limits, compound statements, and procedures is not reliable.

Truncation is a successful bounded result, not a query failure. If statement completion wins a cancellation race, the late cancel is ignored and the completed result state wins.

Manual validation has been reported for row- and byte-limit truncation with same-session reuse, but the evidence is not stored in the repository. Repeatable editor evidence is [roadmap S3](../roadmap.md#s3); the TLS matrix is [C4](../roadmap.md#c4).

| Event | Result state | Stream/session action |
|---|---|---|
| Chunk stays within all budgets | `streaming` | ACK and request the next chunk |
| Row or per-result byte cap is first | `truncated(rowLimit|resultBytes)` | Stop forwarding, request driver cancellation, bounded-drain to synchronization |
| Workspace budget would be exceeded | `retentionBlocked` | Withhold ACK and ask close/unpin, discard incoming, or cancel |
| User frees retention budget | `streaming` | Commit the pending chunk, ACK, and continue |
| User discards incoming result | `discarded` | Release its retained rows and cancel/drain the statement; this is not `workspaceBytes` truncation |
| User cancels because of workspace pressure | `cancelled` | Use normal cancel semantics; preserve synchronized session when possible |
| Synchronization cannot be proven within drain budget | `truncated` or `cancelled`, session `closed` | Close the editor session and surface the reason |

`workspaceBytes` is recorded only when the UI intentionally keeps the bounded incoming result after freeing/allocating enough space but the workspace cap itself is the reported stop reason. Discard and Cancel remain distinct terminal outcomes.

### 9.5 Timing

Expose honest timings:

- queue duration;
- time to first response/row;
- fetch/transfer duration;
- total client-observed duration.

Do not label total elapsed time as pure server execution time; the text protocol does not provide that distinction.

The Worker measures these phases with API-24 monotonic startup uptime, not wall-clock time. Queue duration runs from Worker request receipt to release from the per-session queue. First-response duration runs from dequeue to the first result metadata; a pre-result error uses time-to-error. Fetch duration runs from first response through parsing and acknowledged UI transfer, so it intentionally includes result backpressure. Total duration runs from Worker receipt through terminal completion and always equals the three phases. Timing progress is auxiliary and failure-isolated; the engine's existing execution duration remains separately available and is not relabeled as server-only time.

---

## 10. RPC and result streaming

### 10.1 Message model

Flat primitive-only `@Sendable` envelopes carry a protocol version and distinguish final responses from stream events.

```typescript
// entry/src/main/ets/infrastructure/rpc/RpcMessages.ets
@Sendable
export class RpcEvent {
  messageType: string = 'event';   // discriminates event from response on the same channel
  version: number = 1;
  requestId: number = 0;
  op: string = '';
  event: string = '';              // resultStart | rowChunk | resultEnd | progress
  profileId: string = '';
  sessionId: string = '';
  sessionKind: string = '';        // browser | editor | control
  runId: string = '';
  statementId: string = '';
  resultSetId: string = '';
  resultIndex: number = 0;         // ordinal within a multi-result statement
  rowOffset: number = 0;           // absolute index of the first row in this chunk
  sequence: number = 0;            // acknowledgement sequence for backpressure
  encodedBytes: number = 0;        // payload size, for the retention budget
  dataJson: string = '';
}
```

`sessionKind` lets the UI drop events from a session it no longer owns. `resultIndex` and `rowOffset` make each chunk self-describing, so a late or out-of-order chunk can be discarded rather than appended at the wrong position. `encodedBytes` feeds the retention budget without re-measuring `dataJson`.

`EngineRpcClient.executeStatement()` returns an execution handle with event callbacks/stream ownership plus a final promise. A `rowChunk` must be acknowledged before the Worker allows the parser to outrun the configured in-flight window.

Session-open responses also carry a versioned, non-sensitive capability snapshot derived from the selected factory's `DriverCapabilities`. The UI uses that snapshot to enable streaming, multiple-result, transaction, graceful-cancel, and explain controls; it never infers runtime support from `driverId` or `SqlDialectProfile`.

Browser, editor, and Test Connection requests carry `openDeadlineMs`, an absolute startup-uptime deadline. The Worker enforces it independently of the UI watchdog. If the response has not settled within the opening budget plus a 5-second cleanup/delivery allowance, the UI rejects it and sends `cancelOpening` with the originating request id. A late cancellation cannot close a replacement session with a different request id. Neither an opening timeout nor this cleanup terminates the Worker or disconnects an unrelated profile.

### 10.2 Event lifecycle

1. `resultStart` — columns and result ordinal.
2. `rowChunk` — encoded rows, sequence number, row offset.
3. UI decodes/appends and sends `chunkAck`.
4. `resultEnd` — row count, affected rows, warnings, last insert id, normalized session status, truncation reason.
5. Repeat 1–4 for additional result sets.
6. `progress: complete` — final monotonic queue/first-response/fetch/total timing snapshot.
7. One final response — success, error, cancel, timeout, and engine execution summary where available.

Listeners and pending promises are removed on completion, tab close, session close, timeout, Worker exit/error/message-deserialization failure, posting failure, and `EngineRpcClient.terminate()`. Terminal Worker signals share one cleanup path, and late events are ignored safely.

### 10.3 Typed JSON codec

Raw `JSON.stringify(QueryResult)` is invalid because `bigint` throws and `Uint8Array` does not preserve intended cell semantics.

Use a versioned codec with tagged values:

```json
{"v":1,"rows":[[
  {"t":"null"},
  {"t":"str","v":"125.40"},
  {"t":"i64","v":"9223372036854775807"},
  {"t":"bin","v":"3q2+7w=="},
  {"t":"num","v":42}
]]}
```

Rules:

- `NULL` remains distinct from empty string and text `"NULL"`.
- BIGINT and insert ids use decimal strings.
- DECIMAL/date/time values stay strings as the engine already defines.
- Binary uses base64 in transport and a byte array in the UI model.
- Duplicate column names remain valid because rows are indexed by column ordinal.
- Reject unknown codec versions/tags as protocol errors.

### 10.4 Budgets

| Budget | Initial value |
|---|---|
| Default row limit | 1,000 |
| User choices | 100, 500, 1k, 5k, 10k, 50k |
| Rows per chunk | Up to 200 |
| Encoded chunk target | Approximately 256 KiB |
| In-flight chunks | 1 by default; tune only after device profiling |
| One result decoded budget | Approximately 32 MiB |
| Workspace retained results | Approximately 64 MiB |

Pinned results count toward the workspace budget. When preserving a new result would exceed it, ask the user to close/unpin older results or discard the incoming result; never evict silently.

The row selector and decoded-byte cap are independent. The first cap reached determines `truncationReason` (`rowLimit`, `resultBytes`, or `workspaceBytes`); summaries expose both loaded rows and decoded bytes.

---

## 11. Result grid specification

### 11.1 Rendering

The v1 grid is read-only and uses vertical virtualization with a stable header/body layout.

The current native implementation uses one persistent API-24 `IDataSource` with `LazyForEach`, so filtering, sorting, streaming, and result switches reload stable result/source row keys while only visible rows are instantiated. Header and body are children of one horizontal `Scroll`, eliminating separate-offset synchronization. All columns render; widths default to 150 vp, clamp to 80–480 vp, and are retained per result for its lifetime. Row ordinals toggle row selection; selecting a cell switches exclusively to rectangular selection and clears prior row selections. Shift-click extends the rectangle for hardware input, and touch Range mode accepts anchor/focus taps. Compact/comfortable density changes row/header height without shifting columns. A focusable grid surface handles arrows, Shift+arrows, Ctrl+C, and the dedicated Copy key, revealing virtual rows and horizontally scrolling to selected columns. Repeatable target-device performance and interaction evidence is tracked by [roadmap S3](../roadmap.md#s3).

- Sticky header with type/nullable indicator.
- Synchronized horizontal scrolling between header and body.
- User-resizable columns with deterministic initial widths.
- Compact and comfortable density.
- Cell, row, rectangular/multi-cell selection as the ArkUI implementation permits.
- Keyboard navigation and `Ctrl+C` copy as TSV.
- Row ordinal gutter independent of result data.
- Empty result, loading, truncated, cancelled, error, and memory-limit states.

### 11.2 Cell display

| Type/value | Display |
|---|---|
| `NULL` | Muted italic `NULL`, never an empty cell |
| String | Exact text; single-line ellipsis in grid, full detail on activation |
| Number | Locale-neutral database representation; right aligned |
| BIGINT/DECIMAL | Preserved string; right aligned |
| Date/time | Preserved server text; no implicit timezone conversion |
| Binary/BLOB | Byte count + short hex preview; full hex/text detail view |
| Long JSON/text | Truncated preview; full scrollable detail view |

### 11.3 Sorting and filtering

Sorting and filtering are client-side over **loaded rows only** in v1. The UI labels this scope. They do not mutate or re-run the user's SQL automatically.

- Click header cycles unsorted/ascending/descending.
- Filter searches visible formatted values, with optional per-column mode later.
- Reset restores server-returned order among loaded rows.

### 11.4 Result groups and pinning

A run can produce multiple statements and each statement can produce multiple result sets. The lower pane represents:

```text
Run
└─ Statement 1
   ├─ Result 1
   └─ Result 2
└─ Statement 2
   └─ Update summary
```

The tab label includes its retained run plus statement/result ordinal, for example `Run 2 · Result 1.1`, so pinned results from different runs remain distinguishable. Unpinned results are replaced by the next normal run in that editor tab. Pinned results stay until explicitly closed, the document closes, or memory pressure requires user action. Individual close is enabled only after the owning statement reaches its final response; closing releases that result's exact statement, run, and workspace byte ownership without renumbering sibling results.

### 11.5 Copy and export

- Copy cells/rows as TSV with line breaks normalized appropriately.
- Export loaded rows as CSV or JSON through the system document picker.
- CSV options: include headers, UTF-8, delimiter, quote character, line ending, `NULL` representation.
- CSV quoting follows standard doubled-quote rules.
- JSON exports an array of objects; duplicate column names require a disambiguation strategy (`name`, `name_2`) recorded in the export summary.
- A truncated result displays a warning in the export dialog: only N loaded rows will be exported.

The implemented exporter snapshots all loaded rows and writes bounded UTF-8 through the system document picker. CSV controls cover headers, comma/tab/semicolon delimiters, double/single quote characters, CRLF/LF endings, and `NULL`/empty representations. Text cells with spreadsheet-formula prefixes are neutralized. JSON preserves SQL `NULL`, finite numbers, exact BIGINT/DECIMAL text, and binary as lowercase `0x` hex; duplicate and empty column names are made deterministic. Output is capped at 64 MiB, and truncated results require explicit confirmation.

Full streaming export, Excel, XML, and SQL INSERT formats are deferred.

---

## 12. Messages, history, and diagnostics

### 12.1 Messages

Each statement entry includes:

- timestamp and statement ordinal;
- source line range;
- queued/running/succeeded/failed/cancelled/timed-out state;
- result-set count and rows loaded;
- affected rows and last insert id;
- warning count;
- first-response/fetch/total timing;
- MySQL error code and SQLSTATE when present;
- truncated/limit and unknown-outcome warnings.

Selecting an entry reveals its source range in the editor. Raw SQL is not copied into application diagnostic logs.

The implemented Messages view is a pure projection over retained run/statement state, so closing row data does not erase diagnostics. Each run contributes one entry per statement plus an aggregate run summary. The first failed, cancelled, timed-out, or unknown-outcome statement in a run restores the lower pane and selects Messages; that acknowledgement is retained per editor tab so later failures in the same run or tab revisits do not repeatedly steal attention. Executed document version and UTF-16 offsets are retained with the statement. Reveal is serialized, times out safely if delivery fails, and is refused when the document has changed; command-scoped Web errors clear the pending request, while CodeMirror revalidates the active tab/version/bounds before selecting, center-scrolling, and focusing the range. Entries and run summaries report monotonic queue, first-response, fetch/transfer, and total client-observed durations.

### 12.2 Query history

`QueryHistoryStore` keeps executed SQL locally with:

- entry id, run id, and statement ordinal;
- timestamp;
- profile id/display name and schema;
- SQL text;
- outcome, error code/SQLSTATE;
- timing, affected rows, and loaded-row count.

Default retention is the first reached of:

- 30 days;
- 500 statements;
- 5 MiB serialized history.

Oldest entries are compacted first. Settings provide **Enable history**, retention limits, and **Clear history**. History can be searched, copied, opened in a new tab, or re-run after explicit user action. Result rows and parameter values are never stored.

History search matches SQL, profile names, schemas, error codes, SQLSTATE, and canonical outcome identifiers. It also accepts outcome labels in the current application language, including spaced English labels. These search labels do not change the stored outcome identifiers or entries.

The implemented store writes `history.json` atomically under the no-backup private subtree and applies the 30-day, 500-statement, and 5-MiB defaults using UTF-8 serialized bytes. Every terminal statement outcome is recorded independently, including partial counts and unknown outcomes. The native History tab supports search, SQL copy, surfaced write failures, confirmed Clear, opening SQL from the mounted profile as a new dirty query, and explicit rerun. Rerun preserves the original profile/schema, opens an isolated tab session with that schema, and submits the exact recorded statement through the native execution coordinator without replanning it in Web. Preferences persist history capture plus age (7/30/90/365 days), count (100/500/1,000/5,000 statements), and size (1/5/10/16 MiB) limits. Pausing capture preserves existing entries; changing a limit immediately compacts oldest-first. Target-device mixed-profile validation is tracked by [roadmap S3](../roadmap.md#s3).

Existence-check, read, and parse failures retain the store's cached entries and expose `hasLoadFailure`; the UI preserves its displayed history and shows the existing storage warning. Append and retention changes return failure without replacing the history file until a later load succeeds. Requested retention limits are kept even when that read fails, so later recovery uses the policy already saved and displayed by the UI. Read/list/search retries remain guarded, including after a failed Clear, so storage errors do not escape statement completion or the history actions. Explicitly confirmed Clear remains available: failure preserves the cache, while success empties it and resets the load-failure state.

### 12.3 Logging privacy

The existing `Logger` remains for operational diagnostics, but SQL text is sensitive and must not be logged. Log only:

- public runtime ids (`runId`, `statementId`, session kind);
- SQL length and a non-reversible in-process correlation hash if needed;
- counts, durations, error kind/code/state;
- no host/user/schema without existing masking;
- no SQL, result values, credentials, auth material, or file contents.

---

## 13. Metadata catalog and completion

### 13.1 Shared catalog

The editor does not scrape or depend on `ObjectTree`. `MetadataCatalog` lives under `entry/src/main/ets/infrastructure/metadata/` as the shared service consumed by both the navigator and SQL completion, avoiding a feature-to-feature dependency.

```typescript
export class CatalogColumn {
  name: string = '';
  dataType: string = '';
  nullable: boolean = true;
  ordinal: number = 0;
}

export class CatalogObject {
  profileId: string = '';
  schema: string = '';
  name: string = '';
  kind: string = '';       // table | view
  columns: CatalogColumn[] = [];
  columnsLoaded: boolean = false;
  generation: number = 0;
}
```

### 13.2 Loading and invalidation

- Route schemas, objects, and columns through the already-defined neutral `MetadataProvider` methods. The MySQL provider remains solely responsible for `SHOW`/`information_schema` SQL.
- Expose `MetadataProvider.listColumns()` through `SessionRegistry`/RPC and fetch columns lazily when completion context or object details need them.
- Cache by profile/schema/object with generation and TTL.
- Explicit navigator refresh invalidates the corresponding catalog scope and notifies the mounted editor for that profile. The active tab requests a fresh completion snapshot immediately; retained inactive tabs load current metadata when activated. Completion responses started before invalidation are ignored by a native request epoch.
- Loaded navigator connection/database/object-group nodes retain their children and expansion when invalidated but render a stale indicator. Explicit refresh reloads immediately; otherwise the next collapse/re-expand reloads lazily. Invalidation during an in-flight reload keeps the eventual row stale instead of presenting a pre-invalidation response as current.
- Navigator metadata loads use per-node versions and exact attached-node identity. Invalidation logically cancels matching schema/object loads and stops their spinners immediately; the underlying Worker operation may finish, but obsolete success/error callbacks are ignored. New generations can start without waiting for superseded source operations.
- Server-successful statements whose leading executable verb is `CREATE`, `ALTER`, `DROP`, `RENAME`, or `TRUNCATE` invalidate the full profile catalog. Profile-wide invalidation is intentionally conservative for qualified cross-schema DDL. Non-OK failed, cancelled, timed-out, and protocol-failed responses do not invalidate. If Stop intent races with an already successful DDL response, metadata still invalidates because the database change occurred even though the overall run stops. Refresh remains auxiliary and cannot change that execution outcome.
- Connection/session recreation does not discard useful cached names immediately, but marks them stale until refreshed.

### 13.3 Completion behavior

- `Ctrl+Space` always requests completion.
- Optional activate-on-typing uses a short delay and cached metadata only; requests are generation/version guarded. The current flat RPC has no metadata abort operation, so cancellation is consumer-side result suppression rather than transport interruption.
- Suggest keywords/functions, schemas, tables/views, aliases where the parser can infer them, and columns for known tables.
- Completion items show kind and qualified owner.
- Insert identifiers with dialect-appropriate quoting only when required.
- Empty/unavailable metadata falls back to keyword and current-document word completion.

---

## 14. Persistence, backup, and privacy

### 14.1 Workspace recovery

`EditorWorkspaceStore` uses a versioned manifest plus one draft per tab. Writes are debounced and atomic (temporary file then replace). Persist:

- tab id/order/title;
- SQL text or file URI reference plus unsaved recovery text;
- profile id and schema binding;
- dirty state;
- cursor/selection/scroll information;
- active tab and layout preferences.

The implemented foundation persists tab identity/order/title, SQL text, document URI, document version, dirty/profile/schema binding, active tab, cursor/selection/scroll, lower-pane mode, narrow choice, Below/Beside orientation, and independent divider sizes. Workspace schema v2 migrates v1 manifests with zero scroll offsets; bridge v2 captures the active DOM viewport on debounced snapshots and tab switches, then restores the retained viewport after state activation. It restores the globally active mixed-profile tab before CodeMirror activation. System Open reads bounded UTF-8 documents up to 16 MiB, Save writes and flushes the exact fresh Web snapshot, and Save As updates the durable URI/title binding only after a successful write. Repeatable retained-host validation across profile changes is tracked by [roadmap S3](../roadmap.md#s3).

`EditorWorkspaceStore.load()` returns an explicit `Absent`, `Loaded`, or `RecoveryRequired` result with a validated snapshot. A new store rejects `scheduleSave()` and `flush()` until load establishes absence or complete recovery. Existence/read/parse errors, unsupported manifests, invalid or missing draft entries, duplicate identities, and budget violations require recovery; they are not successful empty workspaces. A missing manifest with leftover draft or workspace temporary files also requires recovery. Filesystem existence-check errors propagate rather than being treated as missing files; only the documented file-not-found code is normalized to absence. The writer checks the complete manifest against the same 1-MiB UTF-8 byte limit before creating or writing any draft generation. Oversized metadata fails the flush without replacing the prior manifest or removing its drafts; the byte count reuses the deterministic history UTF-8 helper. Generation allocation inspects existing draft and draft-temporary filenames in the private directory and skips their generation identifiers. Existing names remain reserved across fresh store instances, restarts, and clock reuse; timestamp resolution and in-memory counters alone do not establish uniqueness. A directory-inspection failure rejects the write before mutation.

Each manifest entry is validated independently, within the existing 100-tab, per-document, and serialized-workspace limits. The 100-tab allowance counts admitted valid tabs, not raw manifest records: scanning continues past malformed or unreadable entries within the 1-MiB manifest bound. A recovery attempt also has a 64-MiB cumulative draft-read budget, checked using file sizes before reading or allocating draft text. Attempted reads consume this budget even if I/O or validation fails; oversized candidates are skipped so a later small draft can still fit. The budget allows up to four UTF-8 bytes per character of a valid workspace without raising any document or tab limit. A filename is reserved only after its entry passes validation and fits the workspace, so an invalid earlier entry cannot hide a later valid one. Already accepted tab IDs are rejected before any draft stat/read or read-budget consumption. The shared tab validator checks all text-independent metadata before I/O. Within one load, already-read draft text is reused under the same cumulative byte budget so repeated aliases with invalid text-relative selections cannot hide a later valid reference. This reuse ends with the load attempt and does not cache across retries. Readable valid tabs are returned even when another entry fails, with a valid remaining active tab if necessary. The original manifest and every draft remain untouched. No recovery read performs a write or orphan cleanup, and all saves stay blocked while recovery is incomplete. Loading cancels queued pre-load saves; a successful retry does not replay one of those stale snapshots.

`SqlWorkspace` keeps the recovery warning visible independently of transient editor status. When nothing is readable it opens a uniquely identified, empty in-memory **Recovery scratch** tab, not a replacement saved workspace. Recovery scratch tabs use a fresh UUID and a separate identity prefix, including the fallback after closing the last tab, so they cannot reuse an unreadable profile-default query's identity. Initial recovery and retries use `WorkspaceViewModel.mergeRecovered()` to add missing tabs without replacing current documents, active-tab selection, or live runtimes. Confirmed closes are remembered in the live model and excluded from later recovery merges. Close bookkeeping is restricted to IDs still referenced by the observed manifest/committed generation or the pending save, rather than the app's lifetime history of closed tabs. Manifest references include unreadable drafts; an unreadable manifest retains prior known references. The source updates after manifest replacement, so fulfilled close intentions are pruned without clearing still-needed intentions merely because recovery is Ready. These intentions and the pending-recovery gate are never serialized. Added tabs start offline; each receives a fresh session revision for endpoint-lifecycle guards, while existing live revisions remain unchanged. Revisions are never persisted, and recovery never executes SQL. If the combined workspace exceeds its limits, the merge changes nothing and autosave remains paused: save current work with **Save As**, close unused tabs, and retry. Only complete recovery and a successful merge admit a fresh autosave. Persistent corruption keeps recovery paused; there is no automatic reset, discard, or deletion of the previous generation.

`WorkspaceDraftRecovery` owns the appearance, retry, resolved-close, and write-admission commands used by `SqlWorkspace`. Ordinary reappearance does not reload or re-merge disk state, nor cancel the current pending save. A remounted controller checks its new store's write admission without replacing the already-initialized model; an existing recovery pause stays latched until explicit retry. When admission is complete, the remounted controller queues the authoritative model so a later flush persists it even without another edit. After the last tab's close has been resolved, recovery is attempted before creating another fallback. A previously unreadable 100-tab workspace can therefore occupy all 100 slots after the user saves or explicitly discards and closes the scratch, without silently dropping that scratch or increasing the tab budget. If recovery still fails, a fresh scratch remains available and persistence stays paused.

Do not persist:

- result rows or full cell values;
- live session ids;
- transaction state as if it could be resumed;
- passwords or connection configuration duplicates.

### 14.2 Backup exclusion

SQL drafts and history can contain credentials, customer data, or production statements. They are private local working data, not roaming configuration.

Drafts and bounded query history are stored under `filesDir/sql-editor-private`. The backup profile keeps backup enabled for unrelated application data and explicitly excludes `file://<files>/sql-editor-private`.

The Harmony resource/package validator accepts the exclusion. Target-device backup/restore validation remains [roadmap S1](../roadmap.md#s1).

### 14.3 Clearing data

Settings expose:

- clear query history;
- clear recovered drafts (with dirty/open-document confirmation);
- reset SQL editor preferences;
- disable persistent history.

Deletion is immediate from the catalog/manifest and completed asynchronously on disk with surfaced failure.

---

## 15. State models

### 15.1 Editor tab

`EditorTab` is the **durable** half of a tab: document identity and editor position only. Nothing that depends on a live connection is stored here, so a persisted workspace can always be restored without a server.

```typescript
// entry/src/main/ets/features/sql-editor/model/EditorTab.ets
export class EditorTab {
  id: string = '';
  title: string = 'Untitled';
  text: string = '';
  documentVersion: number = 0;
  dirty: boolean = false;
  profileId: string = '';          // binding only — not a live session
  schema: string = '';
  documentUri: string = '';        // persisted file URI, may expire
  selectionAnchor: number = 0;
  selectionHead: number = 0;
  scrollLeft: number = 0;
  scrollTop: number = 0;
}
```

Runtime state lives separately in `WorkspaceTabRuntime` (`WorkspaceViewModel.ets`): session id and state, execution state, active run/statement ids, `autocommit`, `inTransaction`, `supportsGracefulCancel`, TLS status, and server product/version. Splitting the two is what makes recovery safe — runtime state is reset on restore and *cannot* be serialised, so a stale session id can never be resurrected. There is no `dialectId` on the tab: the dialect is derived from the bound profile's `driverId` through `SqlDialectRegistry`.

Large editor text and result rows should not be copied through ArkUI `@State` on every keystroke/chunk. CodeMirror owns active document state; stores receive debounced snapshots. A result data source owns rows and emits lightweight revision/count state for rendering.

`Index` owns the shared `WorkspaceViewModel` across shell context changes. The ArkUI surface renders one global mixed-profile tab strip with connection and schema selectors; a removed saved profile remains visible as an unavailable binding so its SQL can be saved, closed, or rebound.

`WorkspaceExecutionRegistry`, also owned by `Index`, binds each tab id immutably to its current profile and retains its `SqlExecutionCoordinator`, `WorkspaceResultStore`, session-opening Promise, active `StatementExecutionHandle`, pending row-chunk/ACK state, counters, cancellation/timeout fallback, force-disconnect action, and status. Every RPC and stream callback carries that originating profile explicitly and updates ArkUI only when its tab is active. Safe connection rebinding closes the old idle session and removes its immutable context before constructing one for the new profile. This permits cross-profile background execution and concurrent work on independent editor sessions.

### 15.2 Execution states

```text
idle
  └─ planning
       ├─ validationError → idle
       └─ queued → running
                     ├─ streaming → succeeded → idle
                     ├─ cancelRequested → cancelled → idle
                     ├─ timeoutRequested → timedOut → idle
                     ├─ serverError → failed → idle
                     └─ fatalConnectionError → disconnected
```

The Run button is disabled from queued through finalization for that tab. Other tabs remain independently runnable on their own sessions.

### 15.3 Result state

```typescript
// entry/src/main/ets/features/sql-editor/model/QueryExecution.ets
export class ResultSetState {
  runId: string = '';
  statementId: string = '';
  statementOrdinal: number = 0;
  resultSetId: string = '';
  resultIndex: number = 0;
  hasRows: boolean = false;
  columns: ResultColumn[] = [];
  rows: ResultRow[] = [];
  state: string = '';              // single field, not loading/complete booleans
  rowCount: number = 0;
  rowCountKnown: boolean = false;
  loadedRowCount: number = 0;
  retainedBytes: number = 0;
  affectedRows: number = 0;
  lastInsertId: string = '';
  warningCount: number = 0;
  truncated: boolean = false;
  truncationReason: string = '';   // rowLimit | resultBytes | workspaceBytes
  released: boolean = false;
  discardPending: boolean = false;
  autocommit: boolean = true;
  inTransaction: boolean = false;
  statusKnown: boolean = false;
}
```

Three deliberate placements:

- **`state` is a single string, not `loading` + `complete` booleans.** Two booleans admit an impossible `loading && complete` combination; one field cannot.
- **`rowCount` is paired with `rowCountKnown`.** A streaming result has no total until the last chunk arrives, and `0` must not be mistaken for "empty result".
- **Pin, sort, filter, and column width are *not* here.** Pin state lives in `RunResultState` because it scopes to the run, and sort/filter/width are `ResultPane` component state because they are view concerns that must survive neither persistence nor a re-run.

---

## 16. Failure behavior

| Failure | Required behavior |
|---|---|
| SQL syntax/server error | Show typed error and source range; editor session remains usable |
| Permission error | Same as server error; no profile-wide disconnect |
| Socket drop before response | Mark session disconnected; report failure/possibly unknown outcome |
| Socket drop after write begins | Never auto-retry; tell user outcome may be unknown |
| Worker crash | Reject pending requests/streams, keep documents and already decoded results, mark sessions disconnected |
| Web editor load failure | Show recoverable error with retry and preserve document in ArkTS/store; do not silently replace with a feature-incompatible editor |
| Completion metadata failure | Keep editing/keyword completion; show non-blocking stale/unavailable state |
| Recovery read/parse/validation failure | Preserve the manifest and all drafts, expose valid tabs, pause autosave, and show persistent Retry recovery / Save As guidance |
| History/recovery write failure | Keep in-memory document, show storage warning, retry on next flush |
| Result memory limit | Stop accepting rows, cancel/close safely, retain bounded rows and explain limit |
| Cancel race | Successful completed statement wins if completion arrived first; no error on late KILL |
| Graceful cancel denied/fails | Offer force disconnect and explain transaction/session consequence |
| App backgrounds | Flush drafts; do not promise continued background execution; reconcile/ping on foreground |

After command dispatch, fatal `network`, `tls`, `auth`, and `protocol` responses are conservatively projected as `unknownOutcome`: the connection is invalidated, the statement is never replayed, and the user must explicitly run a later command to open a fresh session. Repeatable target-device evidence for the write-outcome scenario is tracked by [roadmap S3](../roadmap.md#s3). An explicit Stop or timeout remains the run outcome when a concrete server/cancel/timeout response arrives first; fatal transport responses still retain `unknownOutcome`.

The implemented Worker surface leaves an already-mounted workspace visible, resets every runtime, preserves durable documents and decoded results, and shows a persistent generic reconnect band until a fresh Worker operation succeeds. Failure elsewhere in the shell does not navigate into a hidden workspace. The implemented Web surface covers local resource-load, render-exit, bridge, and renderer-hang failures without implying database failure; it flushes the latest scheduled native snapshot, keeps the Web host mounted, and offers explicit API-24 `refresh(true)` recovery. Page epochs suppress stale command failures, and the overlay clears only after a uniquely addressed `activateTab` acknowledgement from the reloaded bridge (or renderer responsiveness returns without an explicit reload).

`EngineRpcClient` installs the API-24 `ThreadWorker.onexit` callback through `EngineWorkerPort`. An exit drains and rejects every pending request, cancels its timer, terminates the Worker once, and invokes `Index.handleEngineFailure()` once. That handler clears live session identity and marks workspace runtimes disconnected while durable documents and already decoded results remain UI-owned. A completed response remains completed, but its handle becomes unavailable: late chunk acknowledgements are suppressed, state-changing UI continuations are rejected, and a multi-statement run does not dispatch its next statement. The failed client does not post later requests or replay SQL. Lifecycle guards cover secret/TLS preflight as well as posted RPCs, settle immediately on terminal failure, and retain the client that originated multi-step operations. They also observe operations that failed while entering the terminal state, so the original rejection is not orphaned. Post-dispatch Worker loss records an unknown statement outcome, and late force-disconnect failures cannot restore a cleared run. Local tab teardown skips Worker RPC after invalidation, and editor session, command, and metadata operations reject instead of creating a replacement Worker. Profile disconnect/delete remains local when the engine is unavailable, and metadata promises use the originating lifecycle guard. Protocol-version and envelope validation precede request lookup, so incompatible or malformed messages enter terminal cleanup. Valid late or unknown request identities are ignored, while a response for a known identity must match its pending operation and profile/session/run/statement context; stream events must also target an `executeStatement` listener. Result events require a result-set identity, and row chunks start at sequence 1 and remain strictly contiguous. Result sets start and end in ordinal order before the final response is accepted. Payload-decoding failures from a known stream event enter terminal Worker cleanup before an ACK can leave the execute request blocked and retain an unknown post-dispatch statement outcome. Metadata handlers reject terminated captured clients before resolving a catalog. When Worker loss suppresses statements that otherwise would have continued, the run is `Interrupted` and the UI publishes a dedicated status/accessibility outcome without overriding explicit stop, timeout, force-disconnect, or Stop-on-error outcomes. A successful force disconnect still invalidates its originating session when statement completion wins the race, but cannot invalidate a replacement session generation. The tab remains execution-blocked until the pending force-disconnect request settles, even when the original statement settles first; schema, transaction, autocommit, connection-change, and tab-close actions cannot race that teardown. Profile disconnect/delete is also blocked when any tab for that profile has a pending force disconnect; endpoint edits and reconnects use the same profile-scoped gate. Recovery creates fresh sessions only through a later connection action. Tab close and connection rebinding also check the execution context directly before removing it, so a runtime reset cannot expose partially settled Worker cleanup.

On Worker recreation, do not assume previous sessions or transactions survived. Documents remain open offline and reconnect explicitly. Repeated Worker/Web crash-recovery evidence is tracked by [roadmap S3](../roadmap.md#s3).

---

## 17. Accessibility and input

- Every toolbar icon has an accessible label and hover/focus tooltip.
- Tab, result, status, and diagnostic state are not communicated by color alone.
- Hardware keyboard focus moves predictably among navigator, tabs, editor, result grid, and lower-pane tabs.
- CodeMirror tab-focus mode provides an escape from the editor.
- Screen reader announcements cover execution start, completion, failure, cancellation, row truncation, and transaction changes.
- Result grid exposes row/column semantics and selected-cell coordinates as ArkUI accessibility permits.
- Touch targets are at least 44 vp; resize handles have an expanded invisible hit region.
- IME composition must not trigger execution/completion state corruption.

The implemented announcer uses API-24 `announceForAccessibility` only for semantic transitions: run start, terminal completion/failure/cancel/timeout, the first row/byte truncation result, and transaction open/close. Streaming progress remains silent, announcements contain no SQL/server error text, and delivery failure cannot affect query state. Target-device ordering and interruption evidence is tracked by [roadmap S3](../roadmap.md#s3).
- Text remains readable under system font scaling without overlapping fixed toolbars or grid headers.

Implemented semantics include accessible names/descriptions for context selectors, tab destination/runtime/transaction/dirty state, document commands, transaction controls, lower-pane navigation, result tabs/actions, export settings, history controls, and failure recovery. Decorative labels paired with toggles are excluded from duplicate announcements. Native `bindTips` covers icon-only controls. Target-device screen-reader ordering, system font scaling, hardware focus traversal, touch ergonomics, and live-announcement evidence is tracked by [roadmap S3](../roadmap.md#s3).

Query-tab accessible names resolve runtime and last-outcome descriptions in the selected application language, alongside transaction and unsaved-change text. Compact status markers and their colors remain unchanged, and tab titles and profile names remain verbatim. Idle tabs with no reported outcome omit the status description. Narrow primary-pane buttons also localize their selected/action descriptions, and query-tab activation has a localized description. These descriptions do not change the selected pane, result availability, or tab activation behavior.

### 17.1 Default shortcuts

| Action | Shortcut |
|---|---|
| Execute current statement / selection | `Ctrl+Enter` |
| Execute script / selected script | `Alt+X` |
| Stop current statement | `Esc` when running and completion/search is not consuming it; toolbar always available |
| Save | `Ctrl+S` |
| Save As | `Ctrl+Shift+S` |
| Format selection/current statement | `Ctrl+Shift+F` |
| Completion | `Ctrl+Space` |
| Toggle line comment | `Ctrl+/` |
| Find | `Ctrl+F` |
| Go to line | `Ctrl+G` |
| Next/previous editor tab | `Ctrl+Tab` / `Ctrl+Shift+Tab` |
| Toggle results pane | `Ctrl+6` |

CodeMirror's default `Ctrl+Enter` inserts a blank line, so OrcaSQL's execution binding must have higher precedence.

---

## 18. Security model

- User-authored SQL is intentionally arbitrary and executes with the selected database user's privileges.
- App-generated metadata and execution-control operations go through neutral provider/controller contracts. Concrete drivers own fixed templates, handle validation, and dialect-specific escaping.
- `LOCAL INFILE` remains rejected by the engine.
- `CLIENT_MULTI_STATEMENTS` remains off.
- Passwords remain in Asset Store and never enter editor history, Web JavaScript, or logs.
- The control session is never selectable as an editor target and is reachable only through `DbExecutionController`. For MySQL, that adapter accepts an opaque connection handle, validates it as an unsigned numeric thread id, and emits only fixed `KILL QUERY` SQL.
- Result and SQL export use explicit user-selected destinations.
- History/recovery are local-only, capped, clearable, and excluded from backup/sync.
- Negotiated transport is prominently labeled as TLS or Plain TCP.

Potential destructive statements are not blocked in v1. A later safety policy may warn on unqualified `UPDATE`/`DELETE`, but naive client-side rules must not create false confidence.

---

## 19. Performance budgets and observability

### 19.1 User-facing budgets

| Scenario | Target |
|---|---|
| Open/switch an existing editor tab | No visible Web reload; state appears within one frame after bridge readiness |
| Typing | No ArkTS round-trip per keystroke; editor remains responsive on large practical scripts |
| Completion from cache | Popover begins within 100 ms after activation |
| Result rendering | First chunk visible as soon as decoded; scrolling remains smooth at 10k loaded rows |
| UI memory | Enforce per-result/workspace budgets from §10.4 |
| Backgrounding | Draft snapshot queued immediately; no SQL text lost after a completed flush |

These targets require the repeatable target-device evidence tracked by [roadmap S3](../roadmap.md#s3); desktop-browser behavior is not sufficient.

### 19.2 Operational telemetry

Use existing `LogTag.Query`, `LogTag.Rpc`, `LogTag.Worker`, `LogTag.Store`, and `LogTag.App` for:

- session open/close by kind and public id;
- queue and execution durations;
- result set/chunk/row/byte counts;
- cancellation state transitions;
- codec and bridge versions;
- memory-budget/truncation events;
- history/workspace flush success/failure.

No raw SQL or result data is logged.

### 19.3 Target-device evidence

[`device-evidence/`](device-evidence/README.md) defines the six-scenario tablet and 2in1 matrix and the `npm run check:editor-evidence` structural/privacy gate. The checked matrix currently contains blocked rows only; no physical-device observation or artifact is recorded.

Registered source under `entry/src/ohosTest/ets/test/sql-editor/` exercises retained tab state, app-sandbox workspace recovery with a fresh `EditorWorkspaceStore`, stale document snapshot rejection, runtime failure projection, and 50,000-row navigation through the persistent ArkUI `IDataSource`. These suites do not establish screen-reader ordering, font-scale layout, physical-device performance, Web renderer recovery, or Worker-exit behavior. Those claims require the approved fixtures and fault injection listed in the evidence contract.

---

## 20. Module/file decomposition

### 20.1 External headless engine (`@arkdb/mysql`)

The following paths describe ArkDB's source module, not files in Workbench. The app consumes only its public package interface; driver implementation and tests are maintained upstream.

| File/module | Responsibility |
|---|---|
| `mysql/MySqlConnection.ets` | Recoverable query state, streaming API, status tracking |
| `mysql/command/Query.ets` | Parse OK/ERR/result sets, stream rows, consume multiple result sets |
| `mysql/command/ResultPackets.ets` | Complete OK/EOF status and warning parsing |
| `core/model/QueryResult.ets` | Database-neutral buffered compatibility model |
| `core/model/QueryStream.ets` | Neutral stream metadata/chunks/summaries/sink contracts |
| `core/connection/DbConnection.ets` | Buffered/stream execution, context, transaction, and lifecycle contract |
| `core/execution/DbExecutionController.ets` | Neutral graceful-cancellation contract over opaque connection handles |
| `core/driver/DbDriverFactory.ets` | Connection, metadata-provider, and execution-controller creation contract |
| `mysql/execution/MySqlExecutionController.ets` | Numeric-handle validation and fixed MySQL `KILL QUERY` implementation |
| `Index.ets` | Export stable public query stream contracts only |

### 20.2 Worker/RPC (`entry`)

| File/module | Responsibility |
|---|---|
| `workers/SessionRegistry.ets` | Browser/editor/control sessions, per-session queues, lifetimes |
| `workers/engine.worker.ets` | Neutral RPC dispatch/session host and stream event emission |
| `infrastructure/driver/DriverRegistry.ets` | Sole application composition root for concrete factories |
| `infrastructure/rpc/RpcMessages.ets` | Versioned flat requests/responses/events |
| `infrastructure/rpc/EngineWorkerPort.ets` | Nominal adapter for API-24 Worker messaging and lifecycle callbacks |
| `infrastructure/rpc/EngineRpcClient.ets` | Pending requests, timers, terminal Worker cleanup, execution streams, ACK, cancellation, typed errors |
| `infrastructure/rpc/ResultCodec.ets` | Tagged SQL value encode/decode |

### 20.3 Application state/services (`entry`)

`features/sql-editor/` is organised as `services/` (22 files), `model/` (8), `data/` (6), `components/` (3), `dialog/` (1). The load-bearing pieces:

| File/module | Responsibility |
|---|---|
| `services/WorkspaceViewModel.ets` | Tabs, active document, layout; splits durable `EditorTab` from runtime `WorkspaceTabRuntime` |
| `services/WorkspaceDraftRecovery.ets` | Initial recovery, authoritative live reappearance, explicit retries, confirmed-close recovery, and guarded persistence |
| `services/WorkspaceExecutionRegistry.ets` | Immutable tab→profile execution contexts; owned by `Index.ets` |
| `services/SqlExecutionCoordinator.ets` | Sequential script runs, events, results/messages/history |
| `services/WorkspaceResultStore.ets` | Per-tab result sets and the retention budget |
| `services/ResultRowDataSource.ets` | `IDataSource` backing the virtualized grid |
| `services/ResultEventCodec.ets` | Typed JSON row decoding (§10.3) |
| `services/SqlDialectRegistry.ets` | Builds the MySQL `SqlDialectProfile` |
| `services/CancellationPolicy.ets` · `SessionControlPolicy.ets` | Cancel/timeout decisions and control-session lifetime |
| `services/RetentionPressurePolicy.ets` | Workspace stream result handling and reversible retention-stop decisions |
| `services/ResultPaneContentPolicy.ets` · `WorkspaceFailurePolicy.ets` · `MetadataInvalidationPolicy.ets` | Decision functions, unit-testable without UI |
| `services/SqlAccessibility.ets` | Screen-reader announcements |
| `model/EditorTab.ets` · `QueryExecution.ets` · `QueryHistory.ets` · `SqlEditorSettings.ets` · `SqlEditorContext.ets` · `SqlDialectProfile.ets` · `EditorBridgeMessages.ets` | Data shapes and bridge envelopes |
| `model/Utf8Length.ets` | Shared allocation-free UTF-8 byte counting for draft manifests and history budgets |
| `data/EditorWorkspaceStore.ets` | Draft and layout recovery (workspace schema v2) |
| `data/PrivateFileSystem.ets` | Injectable durable-write adapter shared by the private stores |
| `data/QueryHistoryStore.ets` | Capped private history |
| `data/SqlEditorSettingsStore.ets` | Limits, formatting, history, layout preferences (settings v8) |
| `data/SqlDocumentFileService.ets` · `ResultExportFileService.ets` | Document open/save and CSV/JSON export |
| `infrastructure/metadata/MetadataCatalog.ets` | Cross-feature lazy metadata cache over neutral provider/RPC contracts |
| `features/connections/model/ConnectionProfileMapper.ets` | Shared profile/config mapping, including autocommit migration/defaults |

There is **no ArkTS `StatementPlanner`**. Statement planning is TypeScript inside the web bundle (`tools/sql-editor-web/src/statement-planner.ts`); ArkTS only ever receives pre-planned ranges. This is deliberate — the planner must agree byte-for-byte with the CodeMirror document that produced the offsets, so keeping one implementation next to the editor removes a whole class of drift bugs. The cost is [roadmap L22](../roadmap.md#l22): any execution path that bypasses the editor has no planner.

### 20.4 UI (`entry`)

| File/module | Responsibility |
|---|---|
| `features/sql-editor/components/SqlWorkspace.ets` | Workspace composition: tab strip, toolbar, adaptive split, row-limit/timeout selectors |
| `features/sql-editor/components/CodeEditorHost.ets` | Local `Web` component and structured bridge |
| `features/sql-editor/components/ResultPane.ets` | Results grid, cell detail, copy/export, sort/filter, Messages and History tabs |
| `features/sql-editor/dialog/PreferencesDialog.ets` | Keyword case, Tab-key behavior, statement timeout, error policy, row limit, autocommit |
| `app/pages/Index.ets` | Shell ownership; owns `WorkspaceViewModel` and `WorkspaceExecutionRegistry` |
| `app/shell/Toolbar.ets` | Home/browser toolbar |

The tab strip, SQL toolbar, result grid, and output pane are **not** separate components — `SqlWorkspace.ets` composes the first two and `ResultPane.ets` the last two. They were split in the original design and merged during implementation: the tab strip and toolbar share too much execution state to separate cleanly, and Results/Messages/History are lower-pane tabs of one surface rather than independent panes. `check:architecture` asserts specific structure inside both files (retention buttons in a horizontal `Scroll` of `.height(44)`, `CodeEditorHost` prop order), so treat their shape as load-bearing.

### 20.5 Web assets

| Path | Responsibility |
|---|---|
| `tools/sql-editor-web/` | TypeScript source, pinned npm dependencies, tests, bundle script |
| `entry/src/main/resources/rawfile/editor/` *(generated)* | Local HTML/JS/CSS bundle and notices |

---

## 21. Verification checklist

### 21.1 Authoring and documents

- MySQL SQL highlights correctly, parser hints are non-blocking, completion uses cached/lazy metadata, and formatting is a single undoable edit.
- Two tabs preserve independent content, selection, scroll, undo history, connection, schema, and dirty state.
- Open/Save/Save As and crash recovery work on a target device.
- Stored-program/custom-delimiter SQL plans correctly and is protected from unsupported formatting.

### 21.2 Execution and sessions

- Current statement, selection, and full script execute according to §4/§5.
- Two tabs on one profile have different MySQL connection ids and independent transactions.
- Invalid SQL followed by `SELECT 1` succeeds on the same tab session.
- Multiple result sets from one statement are fully consumed and displayed separately.
- Commit/Rollback/close prompts affect only the owning tab.
- Manual mode alone does not enable Commit/Rollback; normalized server `inTransaction` state does.

### 21.3 Cancellation and failure

- A query using `SLEEP(...)` as a delayed predicate can be stopped through the control session, reports Cancelled from MySQL error 1317, and then runs `SELECT 1` on the same editor session. Standalone `SELECT SLEEP(...)` preserves MySQL's documented success-on-interrupt value `1` while stopping the run.
- Timeout reports Timeout, user Stop reports Cancelled, and a completion/KILL race does not corrupt the next command.
- Force disconnect is explicit and warns about transaction loss.
- Network failure never triggers automatic replay and surfaces unknown write outcome when applicable.

### 21.4 Results and performance

- `NULL`, utf8mb4, DECIMAL, signed/unsigned BIGINT, dates, duplicate column names, JSON, and BLOB values survive engine → Worker → UI exactly.
- Empty, wide, 10k+, multi-result, truncated, cancelled, and error results render without UI blocking.
- Chunks are acknowledged and stay within row/byte/memory budgets.
- Row, per-result byte, and workspace retention limits report deterministic truncation reasons and never silently evict pinned results.
- Loaded-row sort/filter/copy and CSV/JSON export are correct and clearly scoped.

### 21.5 Privacy and lifecycle

- SQL and result values never appear in operational logs.
- History compacts by age/count/bytes and Clear removes it.
- Drafts/history recover locally but are absent after backup/restore on another device/environment.
- Results and transaction state are not persisted.
- Worker/Web failure preserves document text and allows explicit recovery/reconnect.
- `entry` contains no concrete-driver imports outside `DriverRegistry`, and no MySQL control/metadata SQL outside the MySQL adapter/provider.

---

## 22. Implementation decisions

These resolved questions are retained because their answers explain the current design.

| Question | Resolution |
|---|---|
| Which HarmonyOS `Web` bridge shape gives reliable structured request/reply, IME, and hardware-key handling on API 24? | `javaScriptProxy` for Web→ArkTS plus `runJavaScript` for ArkTS→Web, with a MessagePort fallback. See §6.4 — this is why SQL is base64-framed rather than interpolated into script text. |
| Can CodeMirror tab `EditorState`s be retained and swapped without Web memory pressure? | The implementation caps retained tabs at 10 and resends global preferences on activation; repeatable target-device evidence is [roadmap S3](../roadmap.md#s3). |
| Does access to a previously picked document URI survive restart? | Not reliably. The round-trip works, but access can expire — hence the Save As fallback that never discards the recovered private draft. |
| What chunk byte/row and workspace memory budgets perform best on the minimum supported device? | 200 rows / 256 KiB per chunk with a single in-flight chunk; see §10.4. |
| Does graceful `KILL QUERY` preserve protocol synchronization across all query/result phases, including truncation after the row limit? | The implementation preserves synchronized sessions on confirmed interruption; repeatable device evidence is [roadmap S3](../roadmap.md#s3) and automated race coverage is [C9](../roadmap.md#c9). |

The draft/history backup-rule question is likewise settled: `filesDir/sql-editor-private` is excluded by the validated backup profile, and `check:architecture` asserts that wiring.
