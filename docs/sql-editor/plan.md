# SQL Editor — Implementation Plan

| | |
|---|---|
| **Module** | `sql-editor` — editor, execution, result grid, output/history, and transaction UX |
| **Design/specification** | [design.md](./design.md) |
| **Visual reference** | [../ui/mockup.html](../ui/mockup.html) — **SQL Workspace** screen |
| **Roadmap context** | [../roadmap.md](../roadmap.md) — Milestone 2 (Browse & Query) |
| **Last updated** | 2026-07-16 |
| **Status** | Design complete; implementation not started |

This is the SQL Editor module's standalone implementation plan. It includes required changes to the headless MySQL engine, Worker/RPC bridge, Web editor bundle, application state/stores, native ArkUI surface, and verification. Phases are numbered within this module and should be completed in order unless a task explicitly says it can run in parallel.

> **Approved v1 profile.** One lazy execution session per query tab; one shared browser/metadata session and one shared control session per saved profile; graceful `KILL QUERY`; default 1,000-row bounded results; read-only grid; private capped history; MySQL execution with a dialect-aware editor architecture.

> **Connector prerequisite.** The current MySQL engine is runtime-verified over plain TCP. TLS remains paused and is not reimplemented here. The editor must show the insecure-transport state until connector TLS is complete.

---

## Current status

- **Design and product specification: complete** — [design.md](./design.md).
- **Reference-client and dependency research: complete** — Workbench, DBeaver, Navicat, CodeMirror, `sql-formatter`, and MySQL cancellation/protocol behavior are reflected in the design.
- **Interactive workspace mockup: complete** — use the **SQL Workspace** screen in [../ui/mockup.html](../ui/mockup.html) to inspect tabs, execution/cancellation, transaction, result, message, and history states.
- **Structural prerequisite: complete** — SQL-editor code belongs under `entry/.../features/sql-editor/`; RPC under `infrastructure/rpc`; Worker code uses neutral driver/factory/metadata contracts; MySQL implementation is isolated under `orcasql_core/.../mysql/`.
- **Production code: not started.** The existing object-browser `COM_QUERY` path is the implementation anchor.
- **Known prerequisite defects:** ordinary server query errors currently poison `MySqlConnection`; result sets are fully buffered; result terminator status/multiple results are not surfaced; the Worker has no strict per-session queue; complex SQL values cannot use raw JSON serialization.

---

## P1 — Feasibility spikes and build pipeline

**Objective:** prove the platform-specific assumptions that can invalidate the editor, persistence, or privacy design before production components depend on them.

### Tasks

- [ ] Create `tools/sql-editor-web/` with pinned npm dependencies for CodeMirror 6, `@codemirror/lang-sql`, `sql-formatter`, and a small browser test harness.
- [ ] Add a deterministic bundler script (prefer a minimal tool such as esbuild) that writes generated local assets to `entry/src/main/resources/rawfile/editor/`.
- [ ] Commit the package lock and third-party MIT notices; document which files are generated.
- [ ] Add a stale-bundle check: build/CI regenerates assets and fails when committed output differs.
- [ ] Build a minimal local `Web` host and structured ArkTS ↔ JavaScript round trip on API 24.
- [ ] Compare `javaScriptProxy`, message-port, and `WebviewController.runJavaScript` approaches for structured request/reply. Choose one and record the rationale in [design.md](./design.md#64-bridge-contract).
- [ ] Verify local asset loading under a restrictive CSP and blocked external navigation/network.
- [ ] Verify IME composition, selection handles, copy/paste, hardware shortcuts, focus transfer, and CodeMirror tab-focus escape on target hardware.
- [ ] Verify one CodeMirror view can retain and swap at least 10 independent `EditorState`s (text, selection, scroll, undo) without reload or unacceptable memory use.
- [ ] Benchmark practical large documents (for example 1 MiB/20k lines) and record target-device typing/tab-switch behavior.
- [ ] Verify HarmonyOS document picker open/save and persisted URI permission across process restart; define the expired-permission fallback.
- [ ] Prove a sandbox/no-backup path or backup rule that excludes drafts and query history. Update `backup_config.json` only after testing the platform behavior.
- [ ] Add a backup/restore spike demonstrating SQL drafts/history do not migrate.

### Touches

- `tools/sql-editor-web/` *(new)*
- `entry/src/main/resources/rawfile/editor/` *(generated)*
- temporary/prototype `entry/.../features/sql-editor/components/CodeEditorHost.ets`
- `entry/src/main/resources/base/profile/backup_config.json`
- build/package scripts and notices

### Deliverable

A device-tested CodeMirror page can be loaded locally, exchange structured versioned messages, preserve multiple tab states, accept keyboard/IME input, save a picked file, and store private draft data outside backup.

### Acceptance

- No remote request occurs from the local editor page.
- SQL is passed as data, never interpolated into executable JavaScript.
- Two or more editor states retain independent undo/selection/scroll state.
- The selected bridge works after background/foreground and Web component recreation.
- URI permission behavior and no-backup storage have reproducible tests.
- Measured memory/latency is recorded and does not invalidate the single-Web/multiple-state architecture.

---

## P2 — Make the MySQL query path editor-safe

**Objective:** make one `MySqlConnection` execute repeated interactive statements safely, expose status/multiple results, and stream bounded rows while preserving the existing buffered API.

### Tasks

- [ ] Add packet fixtures for OK-only results, classic EOF result sets, `CLIENT_DEPRECATE_EOF` result sets, ERR packets, empty/wide rows, and multiple results.
- [ ] Complete result terminator parsing in `command/ResultPackets.ets`: status flags and warnings for OK/EOF forms.
- [ ] Extend query result metadata/summaries with status flags, warnings, result ordinal, first-response timing, fetch timing, and truncation state.
- [ ] Add `model/QueryStream.ets`: `QueryOptions`, `QueryResultMeta`, `QueryRowChunk`, `QueryResultSummary`, `QueryExecutionSummary`, and async `QueryResultSink`.
- [ ] Refactor `command/Query.ets` to emit result start, bounded row chunks, and result end through the sink.
- [ ] Continue parsing while `SERVER_MORE_RESULTS_EXISTS` so `CALL`/stored-program responses leave the connection synchronized.
- [ ] Keep `CLIENT_MULTI_STATEMENTS` disabled; multiple script statements remain a UI/Worker orchestration concern.
- [ ] Implement `MySqlConnection.queryStream(...)` and make existing `query(sql)` collect it into `QueryResult` for object-browser compatibility.
- [ ] Classify query failures: restore Ready after synchronized Server/Cancelled/Timeout/Validation outcomes; close/poison only on network, protocol, or unknown synchronization failure.
- [ ] Keep `ConnectionState.Querying` while a query stream is active and reject concurrent direct calls.
- [ ] Expose current server status (`IN_TRANS`, `AUTOCOMMIT`) after every command result.
- [ ] Add tests for exact values: `NULL`, empty string, text `NULL`, utf8mb4, DECIMAL, signed/unsigned BIGINT boundaries, dates/times, JSON, and BLOB.
- [ ] Build the HAR after each engine slice with the real ArkTS compiler.

### Touches

- `orcasql_core/src/main/ets/mysql/MySqlConnection.ets`
- `orcasql_core/src/main/ets/mysql/command/Query.ets`
- `orcasql_core/src/main/ets/mysql/command/ResultPackets.ets`
- `orcasql_core/src/main/ets/core/model/QueryResult.ets`
- `orcasql_core/src/main/ets/core/model/QueryStream.ets` *(new)*
- `orcasql_core/Index.ets`
- engine test fixtures/tests

### Deliverable

The HAR can stream one or many result sets with backpressure and status, while existing callers still use `query()`.

### Acceptance

- Invalid SQL returns a typed server error, then `SELECT 1` succeeds on the same connection.
- A fatal socket/protocol failure does not leave a falsely Ready connection.
- Classic and deprecated EOF modes produce equivalent summaries.
- Every result from a multi-result statement is consumed and ordered.
- The buffered compatibility wrapper produces the same logical `QueryResult` as before.
- The engine remains UI-free and compiles as a HAR.

---

## P3 — Session registry, control plane, and stream RPC

**Objective:** support isolated editor sessions, strict per-session serialization, bounded UI streaming, transaction commands, and graceful cancellation.

### Tasks

- [ ] Add explicit `profileId`, `sessionId`, session kind, `runId`, `statementId`, and `resultSetId` fields to versioned flat RPC envelopes.
- [ ] Add `RpcEvent` for `resultStart`, `rowChunk`, `resultEnd`, and progress events while retaining one final `RpcResponse` per request.
- [ ] Create `workers/SessionRegistry.ets` with browser/editor/control session records.
- [ ] Move the current raw session map behind `SessionRegistry` without changing object-browser behavior.
- [ ] Add a strict promise queue per session so no two commands touch one `DbConnection` concurrently.
- [ ] Implement lazy `openEditorSession(profileId, tabId, config, password)` and close-by-session/profile operations.
- [ ] Implement a reference-counted control session per profile; it never accepts user SQL.
- [ ] Reuse `ServerInfo.connectionId` as the execution session's server thread id.
- [ ] Add `infrastructure/rpc/ResultCodec.ets` with versioned tagged `NULL`/string/number/BIGINT/binary values and decimal-text insert ids.
- [ ] Add `EngineRpcClient.executeStatement()` execution handles with event callbacks, final promise, and deterministic cleanup.
- [ ] Add chunk ACK messages; default to one in-flight chunk and block the sink until acknowledged.
- [ ] Enforce row/chunk/result/workspace byte budgets from the design.
- [ ] Implement schema switch, autocommit, commit, rollback, ping, and session close operations.
- [ ] Implement `cancel(statementId)` through the control session using numeric-only `KILL QUERY <threadId>`.
- [ ] Map MySQL interruption 1317 to Cancelled only when user cancellation is pending, and to Timeout when timer cancellation is pending.
- [ ] Handle cancel/completion races as successful no-ops and ignore late stream events/ACKs safely.
- [ ] Implement explicit force-disconnect fallback; never perform it silently.
- [ ] On session/profile close, finalize listeners, reject pending operations, and clear statement/control records.
- [ ] On Worker error/termination, reject all pending requests/streams and mark runtime sessions disconnected.

### Touches

- `entry/src/main/ets/infrastructure/rpc/RpcMessages.ets`
- `entry/src/main/ets/infrastructure/rpc/EngineRpcClient.ets`
- `entry/src/main/ets/infrastructure/rpc/ResultCodec.ets` *(new)*
- `entry/src/main/ets/workers/SessionRegistry.ets` *(new)*
- `entry/src/main/ets/workers/engine.worker.ets`
- Worker/RPC tests

### Deliverable

Two query tabs on one saved profile use separate editor sessions, stream exact bounded results through RPC, and share a control session that can stop either query.

### Acceptance

- Concurrent operations on one session serialize; operations on different sessions can progress independently.
- Two tab sessions expose different MySQL connection ids and independent transaction state.
- `SELECT SLEEP(...)` stops, reports Cancelled, and the same session then runs `SELECT 1`.
- Timer cancellation reports Timeout; a late KILL does not corrupt the next command.
- Result codec round-trips every supported `SqlValue` exactly.
- Worker/UI queues never contain more unacknowledged result data than configured.
- Listener/pending maps are empty after completion, tab close, session close, timeout, and Worker failure.

---

## P4 — Statement planner and CodeMirror editor

**Objective:** deliver the maintainable Web editor bundle with exact current/selection/script ranges, MySQL intelligence, formatting, and a robust structured bridge.

### Tasks

- [ ] Implement a pure MySQL `StatementPlanner` with UTF-16 source ranges.
- [ ] Respect single/double strings, backticks, escapes, `#`, valid `-- ` comments, block/version comments, and custom delimiters.
- [ ] Recognize line-leading `DELIMITER` as a local command and never submit it to MySQL.
- [ ] Add planner fixtures for procedures/functions/triggers/events, delimiter changes, comments/literals containing delimiters, selection boundaries, and cursor boundaries.
- [ ] Create one CodeMirror view with one retained `EditorState` per tab.
- [ ] Configure MySQL `@codemirror/lang-sql`, uppercase keyword completion, history, search, comments, folding, bracket matching, selection highlighting, and accessibility extensions.
- [ ] Add high-precedence OrcaSQL key bindings so `Ctrl+Enter` executes instead of CodeMirror's default blank-line command.
- [ ] Use `Compartment`s for dialect, theme, schema completion, keymap, read-only state, and diagnostics.
- [ ] Convert Lezer error nodes into non-blocking diagnostics labeled **Parser hint**.
- [ ] Bundle and configure `sql-formatter` for MySQL.
- [ ] Format selection/current statement as one undoable transaction; preserve text on formatter error.
- [ ] Detect custom-delimiter/stored-program regions and disable formatting with a reason.
- [ ] Implement the versioned bridge events/commands in [design.md](./design.md#64-bridge-contract).
- [ ] Debounce full document snapshots; do not post full SQL to ArkTS on every keystroke.
- [ ] Reject stale commands/replies by tab id and document version.
- [ ] Add Web unit/browser tests for planning, tab switching, key bindings, diagnostics, completion reconfiguration, formatting, and CSP.
- [ ] Validate the generated bundle in a normal browser and on the target device.

### Touches

- `tools/sql-editor-web/`
- `entry/src/main/resources/rawfile/editor/`
- `entry/src/main/ets/features/sql-editor/services/StatementPlanner.ets` or shared generated planner contract
- `entry/src/main/ets/features/sql-editor/components/CodeEditorHost.ets` *(new)*
- Web tests/browser harness

### Deliverable

The local editor can hold multiple documents, plan and request execution modes, reconfigure MySQL/schema context, format safely, and preserve focus/undo through the ArkTS bridge.

### Acceptance

- Current statement and selected/script source ranges match all planner fixtures.
- `DELIMITER` scripts execute only statement bodies and formatting cannot damage them.
- Two tabs retain independent text, undo, selection, scroll, diagnostics, and schema context.
- Parser hints never block execution or claim to be server validation.
- The bridge sends no credentials and makes no remote requests.
- IME, hardware shortcuts, focus escape, background/foreground, and Web recreation work on-device.

---

## P5 — Workspace state, persistence, history, and metadata

**Objective:** move SQL workspace orchestration out of `Index.ets`, recover documents privately, and share lazy metadata between object browser and completion.

### Tasks

- [ ] Add lightweight models for `EditorTab`, run/statement/result state, messages, and catalog metadata.
- [ ] Create `WorkspaceViewModel.ets` for tab lifecycle, active tab, layout, session/transaction state, and lightweight render revisions.
- [ ] Create `SqlExecutionCoordinator.ets` for planning, sequential script runs, stop-on-error/continue policy, stream events, result groups, messages, history, and cancellation.
- [ ] Replace `Index.ets`'s single `activeConnId` assumption with profile/runtime session coordination delegated to the workspace view-model.
- [ ] Preserve existing connection list/detail/object-browser flows while allowing mixed-profile open query tabs.
- [ ] Create `EditorWorkspaceStore.ets`: versioned manifest, one private draft per tab, debounced atomic writes, recovery, and cleanup.
- [ ] Persist document/tab/layout state but never result rows, runtime session ids, or resumable transaction state.
- [ ] Implement system Open/Save/Save As and expired document-URI permission fallback.
- [ ] Add dirty-close and app-background flush behavior.
- [ ] Create `QueryHistoryStore.ets` with 30-day/500-entry/5-MiB default compaction.
- [ ] Add history enable/disable, retention settings, Clear, search, open-in-new-tab, copy, and explicit rerun.
- [ ] Ensure SQL/history/drafts never enter `Logger` and remain excluded from backup/sync.
- [ ] Create `MetadataCatalog.ets` as the shared source for browser and completion.
- [ ] Add lazy/batched column metadata Worker queries over the browser/metadata session.
- [ ] Add cache generations/TTL, stale state, cancellable requests, explicit refresh invalidation, and conservative successful-DDL invalidation.
- [ ] Feed CodeMirror schema completion through versioned metadata snapshots.
- [ ] Add pure tests for workspace recovery/migration, history compaction, metadata cache/invalidation, script sequencing, and tab/session state.

### Touches

- `entry/src/main/ets/features/sql-editor/model/EditorTab.ets` *(new)*
- `entry/src/main/ets/features/sql-editor/model/QueryExecution.ets` *(new)*
- `entry/src/main/ets/features/sql-editor/services/WorkspaceViewModel.ets` *(new)*
- `entry/src/main/ets/features/sql-editor/services/SqlExecutionCoordinator.ets` *(new)*
- `entry/src/main/ets/features/sql-editor/services/MetadataCatalog.ets` *(new; consumes neutral metadata contracts)*
- `entry/src/main/ets/features/sql-editor/data/EditorWorkspaceStore.ets` *(new)*
- `entry/src/main/ets/features/sql-editor/data/QueryHistoryStore.ets` *(new)*
- `entry/src/main/ets/features/sql-editor/data/SqlEditorSettingsStore.ets` *(new)*
- `entry/src/main/ets/app/pages/Index.ets`
- metadata Worker/RPC operations

### Deliverable

Open SQL documents survive process restart, history is useful but bounded/private, editor tabs own independent runtime sessions, and completion/object-browser metadata comes from one cache.

### Acceptance

- Recovered tabs restore order, content, dirty/file/profile/schema binding, cursor, and layout without results or false transaction recovery.
- History compacts by all three limits and Clear removes it.
- Backup/restore does not migrate SQL drafts/history.
- Open/Save/Save As works across restart and handles an expired URI grant.
- Metadata completion works from cache, loads missing columns lazily, and degrades to keywords when unavailable.
- Object browser and editor observe the same refreshed metadata generation.

---

## P6 — Native ArkUI workspace and result experience

**Objective:** replace the connected placeholder with the adaptive production workspace documented in the mockup.

### Tasks

- [ ] Add contextual SQL toolbar with document, context, execution, result-limit, and transaction control groups.
- [ ] Add scrollable editor tabs with dirty, connection, running, success/error, and close states.
- [ ] Add connection/schema selectors; require explicit confirmation when switching a tab with an open transaction.
- [ ] Embed `CodeEditorHost` in a stable, non-recreating layout.
- [ ] Add resizable editor/lower split with horizontal/vertical orientation, hide/restore/maximize, and per-orientation persistence.
- [ ] Add lower-pane tabs: Results, Messages, History.
- [ ] Implement result-set/group tab strip and pin/close behavior under memory budgets.
- [ ] Implement virtualized read-only `ResultGrid` with sticky header, synchronized horizontal scroll, stable/resizable columns, row ordinals, and compact/comfortable density.
- [ ] Add exact value renderers and a full-value detail pane for long text/JSON/BLOB.
- [ ] Add loaded-row sorting, filtering, selection, and TSV copy with clear scope labeling.
- [ ] Add loaded-row CSV/JSON export via document picker, including truncation warning and CSV quoting/options.
- [ ] Add Messages entries and navigation back to source ranges.
- [ ] Add searchable History view and explicit open/rerun actions.
- [ ] Add autocommit/open-transaction status, Commit/Rollback, close/disconnect transaction prompts, and unknown-outcome messaging.
- [ ] Add running/cancelling/timeout/truncated/memory-limit/reconnect/Worker-error/Web-error states.
- [ ] Add persistent plain-TCP warning while connector TLS remains paused.
- [ ] Add object-browser actions: New query in schema, Select first N, Insert/Copy qualified name, Refresh metadata.
- [ ] Adapt navigator/toolbars/panes for tablet portrait, landscape, split-screen, font scaling, keyboard, touch, and screen reader labels.
- [ ] Ensure all parent reactive inputs use the correct `@Prop`/`@Link`/`@ObjectLink` pattern.

### Touches

- `entry/src/main/ets/features/sql-editor/components/SqlWorkspace.ets` *(new)*
- `entry/src/main/ets/features/sql-editor/components/EditorTabs.ets` *(new)*
- `entry/src/main/ets/features/sql-editor/components/SqlToolbar.ets` *(new)*
- `entry/src/main/ets/features/sql-editor/components/CodeEditorHost.ets` *(new)*
- `entry/src/main/ets/features/sql-editor/components/ResultPane.ets` *(new)*
- `entry/src/main/ets/features/sql-editor/components/ResultGrid.ets` *(new)*
- `entry/src/main/ets/features/sql-editor/components/OutputPane.ets` *(new)*
- `entry/src/main/ets/features/object-browser/components/SideNav.ets`
- `entry/src/main/ets/app/shell/StatusBar.ets`
- `entry/src/main/ets/app/shell/Toolbar.ets`
- `entry/src/main/ets/app/pages/Index.ets`
- theme/resource files

### Deliverable

A user can create/open a query, select its connection/schema, edit and execute current/selection/script SQL, stop it, inspect/copy/filter/export bounded results, read errors/history, and safely commit/rollback on desktop and tablet layouts.

### Acceptance

- The [interactive mockup](../ui/mockup.html) states have production equivalents.
- No text/button/grid content overlaps or causes toolbar/result layout shifts at supported sizes.
- Hardware and touch workflows are both complete; focus can leave the Web editor.
- Results remain responsive at 10k loaded rows and memory budgets are enforced.
- A tab can disconnect/reconnect without losing its document or decoded existing result.
- An open transaction cannot be silently discarded by close, profile disconnect, or context switch.

---

## P7 — Integration hardening and release gate

**Objective:** prove correctness, memory safety, privacy, and device UX across engine, bridge, and native UI before the roadmap marks the module implemented.

### Automated tests

- [ ] Statement planner lexical/delimiter/source-range fixtures.
- [ ] Query packet fixtures for OK/ERR/EOF/deprecated EOF/multiple results.
- [ ] Fatal versus recoverable connection-state tests.
- [ ] Result codec version/tag/exact-value/error tests.
- [ ] Session queue ordering and cross-session concurrency tests.
- [ ] Stream ACK/backpressure/late-event/listener-cleanup tests.
- [ ] Cancellation/timeout/completion-race tests.
- [ ] Script sequencing and stop-on-error/continue policy tests.
- [ ] Result budget/truncation/pinning tests.
- [ ] Metadata cache/TTL/generation/invalidation tests.
- [ ] Workspace manifest migration/recovery/atomic-write tests.
- [ ] History age/count/byte compaction and Clear tests.
- [ ] Web browser tests for CodeMirror states, bridge, keymaps, CSP, formatting, diagnostics, and completion.

### Live MySQL matrix

- [ ] MySQL 8.0 and 8.4; MySQL 5.7 where available.
- [ ] `SELECT`, DDL, DML, OK-only statements, and syntax/permission/constraint errors.
- [ ] Invalid SQL followed by successful reuse of the same connection.
- [ ] `NULL`, empty/text NULL, utf8mb4, DECIMAL, BIGINT boundaries, date/time, JSON, BLOB.
- [ ] Empty, duplicate-name, wide-column, 10k+, and multi-result responses.
- [ ] Stored procedure/function script using `DELIMITER`.
- [ ] `SELECT SLEEP(...)` user cancel and query timeout followed by session reuse.
- [ ] Manual transaction begin/write/commit/rollback and isolation between two tabs.
- [ ] Mid-query socket loss and unknown write outcome without replay.
- [ ] Metadata refresh after representative DDL.

### Device/manual matrix

- [ ] 2-in-1 wide landscape, tablet landscape/portrait, and split-screen/narrow widths.
- [ ] IME composition, hardware shortcuts, mouse/stylus/touch selection, focus escape.
- [ ] Tab/pane resizing, orientation changes, font scaling, screen reader labels/announcements.
- [ ] App background/foreground during idle, editing, streaming, cancellation, and open transaction.
- [ ] Web/Worker recreation, offline documents, reconnect, and already-decoded-result retention.
- [ ] Open/Save/Save As, URI expiration fallback, CSV/JSON export.
- [ ] Draft/history backup exclusion and clearing.
- [ ] Memory profiling for large script, 10 tabs, wide/10k results, pinned result pressure.
- [ ] Verify no SQL/result/credential data appears in hilog or rotating files.

### Build and static checks

- [ ] Run VS Code diagnostics on each touched file.
- [ ] Build `orcasql_core` HAR after every engine slice:

  ```pwsh
  $env:DEVECO_SDK_HOME = "C:\Program Files\Huawei\DevEco Studio\sdk"
  $env:PATH = "C:\Program Files\Huawei\DevEco Studio\tools\node;" + $env:PATH
  & "C:\Program Files\Huawei\DevEco Studio\tools\hvigor\bin\hvigorw.bat" `
      --mode module -p module=orcasql_core@default -p product=default `
      assembleHar --no-daemon
  ```

- [ ] Build the entry HAP after every Worker/UI slice:

  ```pwsh
  $env:DEVECO_SDK_HOME = "C:\Program Files\Huawei\DevEco Studio\sdk"
  $env:PATH = "C:\Program Files\Huawei\DevEco Studio\tools\node;" + $env:PATH
  & "C:\Program Files\Huawei\DevEco Studio\tools\hvigor\bin\hvigorw.bat" `
      --mode module -p module=entry@default -p product=default `
      assembleHap --no-daemon
  ```

- [ ] Build/test the Web bundle and verify generated assets are current.
- [ ] Validate Markdown links and the HTML mockup.

### Release gate

The module is not marked implemented until:

- all P1–P7 acceptance criteria relevant to v1 pass;
- engine and HAP builds are green;
- live query/cancel/transaction flows are runtime-verified;
- result memory/backpressure budgets are measured on target hardware;
- SQL drafts/history are proven excluded from backup/sync;
- logs are proven free of SQL/result/credential data;
- plain TCP remains visibly disclosed and TLS is still tracked separately.

---

## Deferred backlog

The following do not block SQL Editor v1:

- prepared statements and dynamic parameter binding;
- inline result editing/write-back;
- database/server cursors and arbitrary full-result paging;
- full streaming export, Excel/XML/SQL INSERT formats;
- visual/table EXPLAIN analysis beyond an explicit raw command;
- snippets/favorites/templates and parameters panel;
- visual query builder;
- scheduled/background execution;
- detached result windows;
- customizable keymaps;
- AI query generation/explanation/fixing;
- executable PostgreSQL and other database drivers;
- TLS implementation (owned by connector P3).

---

## Definition of done

- A user can complete the end-to-end workflow in [design.md](./design.md): author/recover → bind connection/schema → execute current/selection/script → stream/inspect bounded results → read errors/history → stop safely → commit/rollback/export.
- Each query tab owns an isolated execution session; metadata/control sessions follow their documented lifetimes.
- The Worker serializes every command per MySQL connection and the UI remains responsive.
- Query errors are recoverable when the protocol is synchronized; fatal failures are closed defensively.
- Multi-result statements, exact SQL values, cancellation, timeout, and result limits are correct.
- Documents/history are local, capped, clearable, no-backup, and absent from logs.
- The result grid is read-only, virtualized, accessible, adaptive, and memory-bounded.
- MySQL is the only enabled execution dialect, but editor behavior is selected through `SqlDialectProfile`.
- Documentation, mockup, tests, HAR/HAP builds, and runtime-verification records match the shipped behavior.
