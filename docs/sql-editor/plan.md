# SQL Editor — Implementation Plan

| | |
|---|---|
| **Module** | `sql-editor` — editor, execution, result grid, output/history, and transaction UX |
| **Design/specification** | [design.md](./design.md) |
| **Visual reference** | [../ui/mockup.html](../ui/mockup.html) — **SQL Workspace** screen |
| **Roadmap context** | [../roadmap.md](../roadmap.md) — Milestone 2 (Browse & Query) |
| **Last updated** | 2026-07-25 |
| **Status** | P1–P6 implemented and P7 implementation complete; API-24/Azure MySQL bridge, exact values, bounded volume, stored programs/multi-results, graceful cancellation/timeout, and reuse verified. Three external certification gates remain: backup migration, alternate form factors, and screen-reader announcement ordering/interruption. |

This is the SQL Editor module's standalone implementation plan. It includes required changes to the headless MySQL engine, Worker/RPC bridge, Web editor bundle, application state/stores, native ArkUI surface, and verification. Phases are numbered within this module and should be completed in order unless a task explicitly says it can run in parallel.

> **Approved v1 profile.** One lazy execution session per query tab; one shared browser/metadata session and one shared control session per saved profile; graceful `KILL QUERY`; default 1,000-row bounded results; read-only grid; private capped history; MySQL execution with a dialect-aware editor architecture.

> **Connector prerequisite.** The current MySQL engine is runtime-verified over plain TCP. TLS remains paused and is not reimplemented here. The editor must show the insecure-transport state until connector TLS is complete.

---

## Current status

- **Design and product specification: complete** — [design.md](./design.md).
- **Reference-client and dependency research: complete** — Workbench, DBeaver, Navicat, CodeMirror, `sql-formatter`, and MySQL cancellation/protocol behavior are reflected in the design.
- **Interactive workspace mockup: baseline and state matrix complete** — the **SQL Workspace** screen in [../ui/mockup.html](../ui/mockup.html) demonstrates primary, running/cancel, truncation, error/disconnect, memory-pressure, transaction, recovery, and responsive states.
- **Structural prerequisite: complete** — SQL-editor code belongs under `entry/.../features/sql-editor/`; RPC under `infrastructure/rpc`; shared metadata under `infrastructure/metadata`; Worker code uses neutral driver/factory/metadata contracts; MySQL implementation is isolated under `orcasql_core/.../mysql/`.
- **Legacy cleanup: complete (2026-07-18)** — inactive copies under `entry/src/main/ets/pages`, `dialog`, and `viewmodel` were removed and the HAP build remained green.
- **Production code: integrated through initial execution.** The mounted CodeMirror host requests a document snapshot, lazily opens an isolated editor session, and executes bounded SQL through versioned Worker events with exact tagged rows and one-chunk ACK backpressure.
- **Implemented foundation:** editor intelligence, acknowledged exact stream RPC, shared metadata, queued sessions, retained result/grid interactions, transaction controls, capability-gated Stop/timeout selector, deterministic interrupt/pending/shutdown cleanup, Worker-failure disconnection and recreation, shared workspace tab/runtime ownership, guarded profile context changes, private draft recovery, bounded history, system document Open/Save/Save As, and protocol/planner/result fixtures.
- **Known remaining gaps:** concurrent-profile validation plus target-device retained-Web/performance/accessibility verification.

### Phase dependencies

| Work | Can start after | Integration gate |
|---|---|---|
| P1 Web, file, and no-backup spikes | Refactor baseline | Blocks platform-dependent Web and persistence commitments |
| P2 neutral stream/status contracts + MySQL implementation | Refactor baseline | Blocks stream RPC and result UI |
| P3 session/control/RPC/transactions | P2 contracts | Atomically migrates existing browser metadata handlers into queued ownership before opening editor sessions; blocks integrated execution, Stop, and transaction UX |
| P4 planner and Web bundle | P1; pure planner work can run beside P2/P3 | Bridge integration requires P3 execution protocol |
| P5 pure stores/models | P1; may run beside P4 | Execution coordinator requires P3/P4; shared metadata requires P3 RPC |
| P6 native workspace | P3–P5 integrated | Must match the complete mockup state matrix |
| P7 hardening | P1–P6 | Release gate |

---

## P1 — Feasibility spikes and build pipeline

**Objective:** prove the platform-specific assumptions that can invalidate the editor, persistence, or privacy design before production components depend on them.

### Tasks

- [x] Remove inactive pre-refactor copies of `pages/Index.ets`, `dialog/ConnectionDialog.ets`, and `viewmodel/ObjectTree.ets`; verify active routes/imports and rebuild the HAP.
- [x] Record the refactor ownership decisions: `DriverRegistry` is the only concrete composition root; cancellation uses a neutral execution-control contract; `SqlDialectProfile` contains editor syntax only; shared metadata belongs under `infrastructure/metadata`.
- [x] Create `tools/sql-editor-web/` with exact-pinned CodeMirror 6, `@codemirror/lang-sql`, `sql-formatter`, esbuild, and browser/unit harnesses.
- [x] Add a deterministic esbuild pipeline that writes generated local assets to `entry/src/main/resources/rawfile/editor/`.
- [x] Add the package lock and third-party MIT notices; document generated files.
- [x] Add a stale-bundle check that rebuilds in memory and fails when generated output differs.
- [x] Wire the stale-bundle check into CI or a repository prebuild once the non-DevEco Node 22 toolchain requirement is standardized for contributors/automation. The root package requires Node 22 and the SQL-editor workflow runs architecture tests, Web tests, and generated-asset freshness checks.
- [x] Build and HAP-compile a minimal local `Web` host with structured proxy events and base64 JSON commands; mount it in the connected workspace.
- [x] Select `javaScriptProxy` for Web → ArkTS and base64 JSON through `WebviewController.runJavaScript()` for ArkTS → Web; record the rationale in [design.md](./design.md#64-bridge-contract).
- [x] Verify local asset loading under CSP in a normal browser with zero remote resource requests. CodeMirror's runtime style modules require `style-src 'unsafe-inline'`; scripts/network remain restricted.
- [x] Validate the compiled proxy/base64 round trip on an API 24 target device. The API-24 2-in-1 emulator loaded the bundled editor, exchanged toolbar execution and version-matched snapshot events, opened a lazy editor session, and rendered the exact live scalar result.
- [x] Verify IME composition, selection handles, copy/paste, hardware shortcuts, focus transfer, and CodeMirror tab-focus escape on an API-24 target. The emulator's real Huawei IME displayed Chinese pinyin preedit `ce'shi` and candidate `测试`; physical Space committed exact `测试` into CodeMirror, and one Ctrl+Z removed the composition as one edit before English mode was restored. Focus mode moved physical Tab from CodeMirror to a native control, then Indent mode was restored. Pointer double-click selected `select` with two native handles and edit actions; dragging the right handle extended the range, and collapsing it left SQL unchanged. Copy/paste and execution shortcuts also pass; P7 additionally validates system-injected stylus events.
- [x] Verify one CodeMirror view can retain and swap 10 independent `EditorState`s (text and selection) without reload in browser tests.
- [x] Validate retained scroll/undo state and memory on target hardware. Browser tests prove per-tab text, selection, viewport, and independent CodeMirror undo stacks. On API-24, a unique edit survived a round trip through another profile-bound tab and hardware Ctrl+Z removed only that edit while restoring the original local-tab text; ten-tab memory and exact viewport restoration are also measured.
- [x] Benchmark practical large documents (for example 1 MiB/20k lines) and record target-device typing/tab-switch behavior. A 1,020,000-byte, 20,000-line document rendered through line 20,000, retained its viewport across tab switches, accepted an edit plus undo, and raised main RSS from 387,436 to 402,176 KiB with a 414,944 KiB high-water.
- [x] Verify HarmonyOS document picker open/save and direct URI reuse across process restart on target devices. API-24 Save As wrote the matrix document, process restart restored the URI-backed tab, direct Save reused that URI without a picker, and Open read back the appended marker exactly. After deleting the provider file, direct Save reported expired access, opened Save As, and picker cancellation preserved the dirty draft without recreating a file.
- [x] Prove a sandbox/no-backup path or backup rule that excludes drafts and query history. CI locks `backup_config.json`, module metadata, and both stores to the shared `sql-editor-private` root; HAP intermediates contain the compiled exclusion, and installed-bundle metadata exposes `EntryBackupAbility` with `$profile:backup_config`.
- [ ] Add a backup/restore spike demonstrating SQL drafts/history do not migrate. Verified absent on **all three** installed API-24 images (2-in-1, tablet, 2-in-1 foldable): none exposes a `bm backup`/`bm restore` subcommand, a backup or restore binary under `/system/bin`, any `*backup*` file under `/system`, a backup bundle, or a backup system ability — neither by name in `hidumper -ls` nor by the `5203` SA id. The public SDK ships only `@ohos.application.BackupExtensionAbility` and `@ohos.file.BackupExtensionContext`; the driving `@ohos.file.backup` session API is absent, so an app cannot initiate a backup itself. Direct `aa start` of the non-exported backup extension only leaves `EntryAbility` running and emits no `onBackup` callback marker. **Every link in the chain except the platform service is verified.** The built HAP packages `resources/base/profile/backup_config.json` containing exactly `{"excludes":[{"path":"file://<files>/sql-editor-private"}],"allowToBackupRestore":true}`; the installed bundle exposes `EntryBackupAbility` with `extensionTypeName: "backup"`, metadata `ohos.extension.backup` → `$profile:backup_config`, and its own `dev.orcas.orcasql:backup` process; and at runtime the excluded subtree exists at exactly the configured path — `…/haps/entry/files/sql-editor-private` — holding precisely the private artifacts (`manifest.json`, `draft-*.sql`, `history.json`) with only the PII-free `logs` directory beside it. What remains unprovable here is solely whether the platform *honours* that exclusion during a real backup/restore cycle, which requires a system image with the backup test harness.

### Touches

- `tools/sql-editor-web/` *(new)*
- `entry/src/main/resources/rawfile/editor/` *(generated)*
- temporary/prototype `entry/.../features/sql-editor/components/CodeEditorHost.ets`
- `entry/src/main/resources/base/profile/backup_config.json`
- active refactored paths under `entry/src/main/ets/app`, `features`, `infrastructure`, and `workers`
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
- No inactive legacy source path or pre-refactor import remains.

---

## P2 — Add neutral streaming contracts and make MySQL editor-safe

**Objective:** extend the database-neutral connection contract for bounded streaming and normalized session status, then implement it in MySQL while preserving the existing buffered object-browser API.

### Tasks

- [x] Add HAR-local fixtures for OK-only, classic EOF, `CLIENT_DEPRECATE_EOF`, ERR, row-limit drain, chunk boundaries, and multiple results. Empty/wide and exact-value fixtures remain below.
- [x] Complete OK/classic-EOF result terminator parsing with status flags and warnings.
- [x] Add `core/model/QueryStream.ets`: `QueryOptions`, `DatabaseSessionStatus`, result metadata/chunks/summaries, execution summary, and async sink.
- [x] Extend neutral `DbConnection` with `queryStream`, `setAutocommit`, `commit`, and `rollback`; return normalized status.
- [x] Extend result metadata/summaries with warnings, result ordinal, row/decoded-byte counts, normalized status, row/decoded-byte truncation, and client-observed queue/first-response/fetch/total timing. The engine summary retains its narrower execution duration; Worker timing progress records orchestration and acknowledged transfer separately.
- [x] Refactor `command/Query.ets` to emit bounded result chunks through an awaited sink.
- [x] Continue parsing while `SERVER_MORE_RESULTS_EXISTS` and preserve result ordering.
- [x] Keep `CLIENT_MULTI_STATEMENTS` disabled; script statements remain orchestration work.
- [x] Implement `MySqlConnection.queryStream(...)` and keep `query(sql)` as a buffered collector with `additionalResults`.
- [x] Implement MySQL autocommit/commit/rollback and normalize server status after commands.
- [x] Restore Ready after synchronized cancellation/timeout outcomes once P3 control-session tests prove the response is drained. MySQL interruption ERR 1317 is consumed as a server response and restores the driver to Ready before the Worker maps the winning intent to Cancelled/Timeout; API-24/Azure MySQL reused the same session successfully after both. Validation still fails before `COM_QUERY`, while protocol/network/unknown post-write failures remain fatal defensively.
- [x] Keep `ConnectionState.Querying` while stream parsing is active; direct concurrent calls are rejected by state.
- [x] Expose normalized `IN_TRANS`/`AUTOCOMMIT` state after command results.
- [x] Add tests for exact values: `NULL`, empty string, text `NULL`, utf8mb4, DECIMAL, signed/unsigned BIGINT boundaries, dates/times, JSON, and BLOB. Host-safe tests cover length-encoded NULL/empty/text framing, post-decode scalar typing, raw BLOB/BIT bytes, both BIGINT boundaries, and RPC round trips. The API-24/Azure MySQL matrix additionally verified real utf8mb4 decoding, live metadata, and exact binary rendering.
- [x] Set `supportsStreamingResults` and `supportsMultipleResults` after packet fixtures passed; keep protocol helpers private.
- [x] Build the HAR after each engine slice with the real ArkTS compiler.

### Touches

- `orcasql_core/src/main/ets/mysql/MySqlConnection.ets`
- `orcasql_core/src/main/ets/mysql/command/Query.ets`
- `orcasql_core/src/main/ets/mysql/command/ResultPackets.ets`
- `orcasql_core/src/main/ets/core/model/QueryResult.ets`
- `orcasql_core/src/main/ets/core/model/QueryStream.ets` *(new)*
- `orcasql_core/src/main/ets/core/connection/DbConnection.ets`
- `orcasql_core/src/main/ets/core/driver/DriverCapabilities.ets`
- `orcasql_core/Index.ets`
- engine test fixtures/tests

### Deliverable

The neutral HAR API can stream one or many result sets with backpressure and normalized status; MySQL implements it while existing metadata callers continue using `query()`.

### Acceptance

- Invalid SQL returns a typed server error, then `SELECT 1` succeeds on the same connection.
- A fatal socket/protocol failure does not leave a falsely Ready connection.
- Classic and deprecated EOF modes produce equivalent summaries.
- Every result from a multi-result statement is consumed and ordered.
- The buffered compatibility wrapper produces the same logical `QueryResult` as before.
- Autocommit/transaction status comes from parsed server state and transaction methods affect only that connection.
- Capability flags remain false until the corresponding concrete implementation is verified.
- The engine remains UI-free and compiles as a HAR.

---

## P3 — Session registry, neutral control plane, and stream RPC

**Objective:** support isolated editor sessions, strict per-session serialization, bounded UI streaming, transaction commands, and graceful cancellation.

### Tasks

- [x] Add explicit `profileId`, `sessionId`, session kind, `runId`, `statementId`, and `resultSetId` fields to versioned flat RPC envelopes.
- [x] Add `RpcEvent` while retaining one final `RpcResponse` per request. Result, timeout-requested/cancel-failed, and monotonic queue/first-response/fetch/complete progress events precede exactly one final response. Timing telemetry is failure-isolated and cannot change SQL outcome.
- [x] Add `core/execution/DbExecutionController.ets` with `cancel(connectionHandle)` and extend `DbDriverFactory` to create a controller from a dedicated control connection.
- [x] Implement `mysql/execution/MySqlExecutionController.ets`: validate the opaque handle as an unsigned numeric thread id and emit only fixed `KILL QUERY` SQL. No MySQL SQL or `driverId === 'mysql'` branch enters the Worker.
- [x] Create `workers/SessionRegistry.ets` with keyed browser/editor/control records and per-session queues.
- [x] Move current connection/metadata maps behind `SessionRegistry` and route connect/list-databases/list-objects/disconnect through the queue without changing RPC shapes.
- [x] Add a strict promise queue per session so no two operations touch one `DbConnection` concurrently; different session queues remain independent.
- [x] Atomically move `configFromProfile()` from the object-browser model into a connection-owned mapper, add `ConnectionProfile.autocommit` with migration default `true`, switch every existing caller to the mapper, and build-gate the change before adding editor-session callers. There is now one profile/config mapping implementation.
- [x] Implement lazy `openEditorSession(profileId, tabId, config, password)` and close-by-session/profile operations after the browser-session and mapper migrations.
- [x] Implement a reference-counted control session/controller per profile before its first cancelable execution; close it after the final editor reference and in-flight control action finish. Runtime creation remains gated by `supportsGracefulCancel`.
- [x] Store the neutral `ServerInfo.connectionHandle` on execution records; retain MySQL `connectionId` only inside the concrete compatibility model.
- [x] Include a versioned capability snapshot from the selected factory in session-open responses; UI controls do not infer runtime support from `driverId`.
- [x] Add `infrastructure/rpc/ResultCodec.ets` with versioned tagged `NULL`/string/number/BIGINT/binary values and decimal-text insert ids.
- [x] Add `EngineRpcClient.executeStatement()` execution handles with event callbacks, final promise, and deterministic completion/error cleanup.
- [x] Add chunk ACK messages; default to one in-flight chunk and block the sink until acknowledged.
- [x] Complete limit precedence from the design. Engine/RPC limits enforce first-hit row/result-byte reasons. Early cancellation uses an additive sink callback, an execution-wide single-flight control request, expected-1317 synchronization across multi-results, honest unknown totals, bounded `COM_PING` status refresh, and one monotonic 32-MiB/5-second budget covering the final ACK/control/read/refresh sequence; failure closes the session. The 64-MiB workspace decision offers Release older, Discard incoming, and Cancel query without silently evicting pinned data. On API-24 against local MySQL 8.0.44, a delayed 500-row query stopped at `100 rows · truncated (rowLimit)`, and a 300-row large-value query stopped at `83 rows · truncated (resultBytes) · total unknown`; both returned authoritative Autocommit, kept editor connection id 10, and reused it for `SELECT 1`. Azure's plain-TCP profile remains unavailable under server error 3159 (`require_secure_transport`); server security was not weakened.
- [x] Implement schema switch, autocommit, commit, rollback, ping, and session close operations.
- [x] Implement the correlated `cancel(statementId)` path through `DbExecutionController`; live capability enablement remains gated below.
- [x] Classify interruption errors inside the concrete controller, then map them to Cancelled only for user intent and Timeout only for timer intent; force intent wins. API-24/Azure MySQL user Stop, timer timeout, completion behavior, and reuse now pass.
- [x] Handle cancel/completion races as successful no-ops and ignore late stream events/ACKs safely at the RPC/controller layer. API-24/Azure MySQL reused the same session after user cancellation, timeout, and successful completion winning a Stop race.
- [x] Implement explicit force-disconnect fallback outside the busy session queue; require an inline destructive confirmation, reject blocked ACKs, close the socket, and mark the statement outcome unknown.
- [x] On session/profile close, finalize listeners, reject pending operations, and clear statement/control records. Shutdown force-finalizes active statement ownership before rejecting ACK waiters; profile close attempts every captured session even if one connection close fails, then reports the first failure.
- [x] On Worker error/termination, reject all pending requests/streams and mark runtime sessions disconnected. Terminal Worker, deserialization, protocol-version, and post failures now terminate the channel once, drain pending listeners/timers, reset every workspace runtime, detach object-browser loads with a reconnect message, discard the stale metadata source, and lazily create a fresh Worker on the next connection attempt.
- [x] Set `supportsGracefulCancel` only after the MySQL controller passes cancel/reuse/race tests. API-24 validation enabled the capability only after user Stop, a 5-second timeout, successful-response-after-Stop, and same-session reuse all passed against Azure MySQL 8.0.44.

### Touches

- `entry/src/main/ets/infrastructure/rpc/RpcMessages.ets`
- `entry/src/main/ets/infrastructure/rpc/EngineRpcClient.ets`
- `entry/src/main/ets/infrastructure/rpc/ResultCodec.ets` *(new)*
- `entry/src/main/ets/workers/SessionRegistry.ets` *(new)*
- `entry/src/main/ets/workers/engine.worker.ets`
- `entry/src/main/ets/features/connections/model/ConnectionProfile.ets`
- `entry/src/main/ets/features/connections/model/ConnectionProfileMapper.ets` *(new)*
- `entry/src/main/ets/features/object-browser/model/ObjectTree.ets` *(remove profile/config mapping)*
- `orcasql_core/src/main/ets/core/execution/DbExecutionController.ets` *(new)*
- `orcasql_core/src/main/ets/core/driver/DbDriverFactory.ets`
- `orcasql_core/src/main/ets/mysql/execution/MySqlExecutionController.ets` *(new)*
- `orcasql_core/src/main/ets/mysql/driver/MySqlDriverFactory.ets`
- Worker/RPC tests

### Deliverable

Two query tabs on one saved profile use separate editor sessions, stream exact bounded results through RPC, and share a control session that can stop either query.

### Acceptance

- Concurrent operations on one session serialize; operations on different sessions can progress independently.
- Two tab sessions expose different MySQL connection ids and independent transaction state.
- A query with `SLEEP(...)` as a delayed predicate stops with MySQL error 1317, reports Cancelled, and the same session then runs `SELECT 1`. Standalone `SELECT SLEEP(...)` follows MySQL's documented exception: interruption returns the successful value `1`, so the statement stays successful while the run stops and the session remains reusable.
- Timer cancellation reports Timeout; a late KILL does not corrupt the next command.
- Result codec round-trips every supported `SqlValue` exactly.
- Worker/UI queues never contain more unacknowledged result data than configured.
- Listener/pending maps are empty after completion, tab close, session close, timeout, and Worker failure.
- Manual mode alone does not enable Commit/Rollback; normalized `inTransaction` state does.
- `DriverRegistry` is the only concrete-driver import site in `entry`, and Worker/features contain no MySQL control SQL.

---

## P4 — Statement planner and CodeMirror editor

**Objective:** deliver the maintainable Web editor bundle with exact current/selection/script ranges, MySQL intelligence, formatting, and a robust structured bridge.

Pure planner and bundle work may proceed after P1 alongside P2/P3. Connecting execution requests, session state, and runtime capability enablement waits for P3.

### Tasks

- [x] Implement a pure MySQL `StatementPlanner` with UTF-16 source ranges.
- [x] Add an entry-layer `SqlDialectProfile`/registry for CodeMirror dialect, formatter language, quoting, delimiter/comment rules, and keyword casing. It contains no runtime capability flags.
- [x] Respect single/double strings, backticks, escapes, `#`, valid `-- ` comments, block/version comments, and custom delimiters.
- [x] Recognize line-leading `DELIMITER` as a local command and never submit it to MySQL.
- [x] Add planner fixtures for procedures/functions/triggers/events, delimiter changes, comments/literals containing delimiters, selection boundaries, and cursor boundaries.
- [x] Create one CodeMirror view with one retained `EditorState` per tab.
- [x] Configure MySQL `@codemirror/lang-sql`, uppercase keyword and shared metadata completion, history, search, comments, folding, bracket matching, selection highlighting, and an explicitly labeled editor surface.
- [x] Add high-precedence OrcaSQL key bindings so `Ctrl+Enter` executes instead of CodeMirror's default blank-line command; `Alt+X` plans a script and `Ctrl+Shift+F` formats.
- [x] Use `Compartment`s for dialect, theme, schema completion, keymap, read-only state, and diagnostics. Persisted settings v7 reconfigures Light/Dark, Tab indent/focus, editable/read-only, dialect/completion, and merged parser/server diagnostics without recreating Web; v1–v6 migrate to behavior-preserving defaults.
- [x] Convert capped Lezer error nodes into debounced, non-blocking hint diagnostics labeled **Parser hint**; emit versioned counts and use CSP-safe CSS markers.
- [x] Bundle and configure `sql-formatter` for MySQL.
- [x] Format selection/current statement as one undoable transaction; preserve text on formatter error.
- [x] Detect custom-delimiter/stored-program regions and disable formatting with a reason.
- [x] Implement the versioned bridge events/commands in [design.md](./design.md#64-bridge-contract). Tab activation/snapshot/dialect/format/focus/reveal/insert/execution, theme/read-only/keymap, server diagnostics, lazy completion metadata, and parser-hint count events are implemented. Context commands require exact active tab/version and reapply on every retained-state activation.
- [x] Debounce full document snapshots; do not post full SQL to ArkTS on every keystroke.
- [x] Reject stale commands/replies by tab id and document version. Replacement, execution snapshots, reveal, insertion, theme, read-only, keymap, and server-diagnostic commands are guarded.
- [x] Add Web unit/browser tests for planning, retained tab switching, key bindings, parser diagnostics, completion reconfiguration, formatting, and CSP. Target-device coverage remains under P7.
- [x] Validate the generated bundle in a normal browser and on the target device. Normal-browser planner/keymap/format/CSP tests pass; the API-24 2-in-1 emulator loaded CodeMirror, planned current SQL, preserved an explicit no-statement rejection at the delimiter-end caret, and executed successfully with the caret inside the statement.

### Touches

- `tools/sql-editor-web/`
- `entry/src/main/resources/rawfile/editor/`
- `entry/src/main/ets/features/sql-editor/services/StatementPlanner.ets` or shared generated planner contract
- `entry/src/main/ets/features/sql-editor/model/SqlDialectProfile.ets` *(new)*
- `entry/src/main/ets/features/sql-editor/services/SqlDialectRegistry.ets` *(new)*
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

Pure workspace/history/settings models and stores may proceed after P1 alongside P4. Execution coordination waits for P3/P4; shared metadata integration waits for P3 RPC.

### Tasks

- [x] Add lightweight models for `EditorTab`, run/statement/result state, messages, and catalog metadata. Message models retain statement/run identity, document version and UTF-16 source range, source lines, state, timestamp, durable result aggregates, warnings/truncation/errors, and client-observed total timing without SQL text.
- [x] Create `WorkspaceViewModel.ets` for tab lifecycle, active tab, layout, session/transaction state, and lightweight render revisions. Deterministic global lifecycle/profile projections/runtime reset/close policy are implemented; settings v7 persists Below/Beside and independent divider sizes outside runtime state.
- [x] Create `SqlExecutionCoordinator.ets` for planning, sequential script runs, stop-on-error/continue policy, stream events, result groups, messages, history, and cancellation. The pure coordinator owns run/statement IDs, defensive plans, advancement, Stop races, terminal progress, and both policies. `WorkspaceExecutionRegistry` gives each tab stable coordinator/result/active-RPC/pending-ACK/cancellation/status ownership; `QueryMessages` projects immutable statement entries and run summaries from retained result state, including aggregates that survive individual result closure.
- [x] Replace `Index.ets`'s single runtime assumption with profile-explicit workspace coordination. Per-tab runtime/RPC ownership and global rendering are profile-bound; `activeConnId` selects only shell/editor context, while Disconnect/Delete resolves matching tab transactions sequentially before profile teardown.
- [x] Preserve existing connection list/detail/object-browser flows while allowing mixed-profile open query tabs. One global strip switches retained CodeMirror states across saved profiles, independent background runs retain their originating RPC profile, and deleted-profile documents remain saveable/rebindable without discarding SQL.
- [x] Create `EditorWorkspaceStore.ets`: versioned manifest, one private draft per tab, debounced atomic writes, recovery, and cleanup.
- [x] Persist document/tab/layout state but never result rows, runtime session ids, or resumable transaction state. Documents, bindings, selection/scroll, lower-pane mode, narrow choice, Below/Beside, and independent height/width recover without runtime state. Workspace schema v2 migrates v1 manifests with zero offsets; bridge v2 snapshots and restores bounded per-tab viewports.
- [x] Implement system Open/Save/Save As and expired document-URI permission fallback. Documents are bounded to 16 MiB, Save consumes a fresh tab-addressed Web snapshot, and URI/title binding changes only after a flushed write.
- [x] Add dirty-close and app-background flush behavior. Background/disappear/tab-switch snapshots are tab-addressed; tab close blocks execution/commands, resolves transactions, and supports Save/Discard/Cancel with cleanup ordered before model/Web removal.
- [x] Create `QueryHistoryStore.ets` with 30-day/500-entry/5-MiB default compaction.
- [x] Add history enable/disable, retention settings, Clear, search, open-in-new-tab, copy, and explicit rerun. Open and exact-statement Run restore the recorded profile/schema through the global mixed-profile workspace and reject only entries whose saved connection no longer exists.
- [x] Ensure SQL/history/drafts never enter `Logger` and remain excluded from backup/sync. Both stores have no logger path and live under the backup-excluded private subtree.
- [x] Create `infrastructure/metadata/MetadataCatalog.ets` as the cross-feature source for browser and completion; neither feature depends on the other's model.
- [x] Route schemas, objects, and neutral `MetadataProvider.listColumns()` through `SessionRegistry`/RPC. MySQL metadata SQL remains inside `MySqlMetadataProvider`.
- [x] Add cache generations/TTL, stale state, cancellable requests, explicit refresh invalidation, and conservative successful-DDL invalidation. Generations, TTL, in-flight deduplication, profile/schema/column invalidation, browser refresh hooks, mounted active-tab propagation, inactive-tab refresh-on-activation, rejection of pre-invalidation completion responses, non-destructive navigator stale indicators/reload behavior, per-node logical cancellation/detached-result suppression, and failure-isolated profile-wide invalidation after accepted DDL are implemented.
- [x] Feed CodeMirror schema completion through strict versioned metadata snapshots; request table/view columns lazily when a known unloaded qualifier is typed.
- [x] Add pure tests for workspace recovery/migration, history compaction, metadata cache/invalidation, script sequencing, and tab/session state. An injectable private-file adapter now covers draft-before-manifest ordering, v1 workspace migration, committed-snapshot recovery after rename failure, persisted history compaction, and Clear; target-device filesystem durability and live concurrent-tab races remain release gates.

### Touches

- `entry/src/main/ets/features/sql-editor/model/EditorTab.ets` *(new)*
- `entry/src/main/ets/features/sql-editor/model/QueryExecution.ets` *(new)*
- `entry/src/main/ets/features/sql-editor/services/WorkspaceViewModel.ets` *(new)*
- `entry/src/main/ets/features/sql-editor/services/SqlExecutionCoordinator.ets` *(new)*
- `entry/src/main/ets/features/sql-editor/services/WorkspaceExecutionRegistry.ets` *(new)*
- `entry/src/main/ets/infrastructure/metadata/MetadataCatalog.ets` *(new; consumes neutral provider/RPC contracts)*
- `entry/src/main/ets/features/sql-editor/data/EditorWorkspaceStore.ets` *(new)*
- `entry/src/main/ets/features/sql-editor/data/QueryHistoryStore.ets` *(new)*
- `entry/src/main/ets/features/sql-editor/data/SqlDocumentFileService.ets` *(new)*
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

- [x] Add contextual SQL toolbar with document, context, execution, result-limit, and transaction control groups. Visible Run/Script enter the same guarded Web planners as keyboard shortcuts; row choices 100/500/1,000/5,000, timeout, and script error policy freeze per tab before async session opening.
- [x] Add scrollable editor tabs with dirty, connection, running, success/error, and close states. The global mixed-profile strip supports New query, cross-profile switching during independent execution, stable destination text, independent TX/dirty indicators, OPEN/RUN/STOP and terminal OK/ERR/CXL/TIME/? markers, retained results, and transaction/dirty-safe close. API-24 exposed plain `EditorTab` children being retained under id-only `ForEach` keys after offline rebinding; render keys now include displayed durable identity/dirty fields, and live Azure → Local → Azure transitions update selector and tab label together.
- [x] Add connection/schema selectors; require explicit confirmation when changing an active tab binding with an open transaction. Offline rebinding is durable, live rebinding closes the old idle session first, and Commit/Rollback status is applied before the connection/schema continuation; failure preserves the old binding.
- [x] Embed `CodeEditorHost` in a stable, non-recreating layout. Native activation revisions switch retained Web `EditorState`s and flush the previous tab without recreating `Web`.
- [x] Add resizable editor/lower split with horizontal/vertical orientation, hide/restore/maximize, and per-orientation persistence. Settings v7 uses one stable-axis Flex, wide-only Beside fallback, independent clamped height/width gestures, and retained zero-size Web/ResultPane tracks.
- [x] Add lower-pane tabs: Results, Messages, History. Messages contain statement entries plus run summaries, automatically restore/open after a new terminal failure, and remain compatible with collapsed/maximized and narrow primary-pane modes.
- [x] Implement result-set/group tab strip and pin/close behavior under memory budgets. Tabs carry run-qualified statement/result ordinals, selected-run pinning preserves groups across normal replacement, explicit all-older release retains the active identity, and individual close releases exact statement/run/workspace bytes only after the owning statement is terminal.
- [x] Implement virtualized read-only `ResultGrid` with sticky header, synchronized horizontal scroll, stable/resizable columns, row ordinals, and compact/comfortable density. API-24 `LazyForEach` virtualizes all visible filtered/sorted rows with stable result/source keys; the fixed header and body share one horizontal scroll surface, all columns render at per-result 80–480 vp resizable widths, and row ordinals remain independent. Compact/comfortable density, arrow-key navigation, Shift extension, Ctrl+C/dedicated Copy, touch Range mode, and virtual-row reveal are implemented. Target-device profiling traversed rows 1 through 10,000 without blanking.
- [x] Add exact value renderers and a full-value detail pane for long text/JSON/BLOB. Grid previews cap long text and binary hex without changing exact retained values; selecting a cell opens a scrollable source-row/column detail band with full-value copy.
- [x] Add loaded-row filtering, stable three-state sorting with MySQL NULL order, row and rectangular cell selection, and selected-cell/selected-row/filtered/loaded TSV pasteboard copy with spreadsheet-formula neutralization, 10k-row/8-MiB guards, and clear scope labels. Shift-click extends a hardware selection; touch Range mode uses anchor/focus taps over visible row order.
- [x] Add loaded-row CSV/JSON export via document picker, including truncation warning and CSV quoting/options. Export snapshots all loaded rows, requires confirmation for truncated results, caps UTF-8 output at 64 MiB, supports headers/delimiter/quote/line-ending/NULL CSV choices with spreadsheet-formula neutralization, and emits duplicate-safe JSON names with exact BIGINT/DECIMAL/BLOB representations. Target-device picker/write behavior remains under P7.
- [x] Add Messages entries and navigation back to source ranges. Entries show timestamp, ordinal/line range, state, result/row/affected/insert/warning/truncation aggregates, monotonic queue/first-response/fetch/total timings, and typed error code/SQLSTATE/message. Reveal rejects changed document versions natively and again in Web before selecting the exact UTF-16 range.
- [x] Add searchable History view and explicit open/rerun actions. Search/copy/Clear plus mixed-profile Open and exact-statement Run actions are implemented.
- [x] Add desired autocommit mode plus authoritative server transaction status. Active-tab autocommit, Commit/Rollback gating, autocommit resolution, tab close, active-tab connection/schema continuation, and sequential profile-level Disconnect/Delete continuation all apply returned server status before proceeding.
- [x] Add running/cancelling/timeout/truncated/memory-limit/reconnect/Worker-error/Web-error states. Terminal Worker failure preserves the mounted workspace/documents/decoded results behind a persistent reconnect band; local Web load/render/bridge/hang failures show a generic reload overlay with stale-safe recovery from the latest native snapshot.
- [x] Provide production equivalents for every preview state: complete, row/byte truncation, empty, server error, cancelled, disconnected/unknown outcome, workspace memory pressure, full-value detail, export options, recovered drafts, transaction-close confirmation, and dedicated Worker/Web recovery surfaces. Target-device interaction/performance remains under P7.
- [x] Add persistent plain-TCP warning while connector TLS remains paused; switch to TLS status only from authoritative session-open information.
- [x] Add object-browser actions: explicit row menus provide schema-bound empty queries, one-shot generated **Select first 100**, same-profile selection replacement via guarded `insertText`, dialect-quoted clipboard names, and scoped metadata refresh. System folders/placeholders expose no inappropriate actions.
- [x] Adapt navigator/toolbars/panes with label-to-icon collapse, portrait navigator drawer, narrow Editor/Results primary-pane switching, stable scrollable tracks, font scaling, keyboard/touch focus, live announcements, non-color state text, and 44-vp hit targets. Full/Compact/Narrow toolbar modes, always-visible context selectors, symbol+tip document controls, horizontal session/result/history tracks, semantic tab/result/failure state, 44-vp SQL workspace/result actions, persisted one-pane switching, a stable-tree native portrait/narrow navigator drawer, and failure-isolated API-24 announcements for execution, truncation, and transaction transitions are implemented without recreating Web. API-24 system text-size level 3 kept editor/results reachable and used truncation/scrolling without overlap before baseline level 2 was restored; physical screen-reader/stylus validation is tracked once under P7.
- [x] Ensure all parent reactive inputs use the correct `@Prop`/`@Link`/`@ObjectLink` pattern. A full component/call-site audit found all changing parent values decorated; `workspaceModel` and `executionRegistry` remain intentional stable pass-once owners and are never reassigned.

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
- The row-limit selector includes the specified bounded choices through 5,000 rows, filtering reports visible versus loaded rows, and sorting exposes direction without changing server order until requested.

---

## P7 — Integration hardening and release gate

**Objective:** prove correctness, memory safety, privacy, and device UX across engine, bridge, and native UI before the roadmap marks the module implemented.

**Implementation status:** complete. One unchecked row remains — the backup/restore migration spike in P1, which needs a backup-enabled system image.

> **These gates were not paperwork.** Every device gate that was actually exercised produced a shipped defect. A reader-equipped tablet image showed announcements dispatching with no text (`text`/`description`/`contents` instead of `EventInfo.textAnnouncedForAccessibility`). A portrait instance showed ArkUI's built-in `SideBarContainer` toggle overlapping the page subtitle as an unlabeled control. A foldable image with window decorations showed the app titled `label`, the unreplaced DevEco template string. All three are fixed and re-verified on device.

### Automated tests

- [x] Statement planner lexical/delimiter/source-range fixtures.
- [x] Query packet fixtures for OK/ERR/EOF/deprecated EOF/multiple results.
- [x] Fatal versus recoverable connection-state tests. Core policy tests prove consumed server ERR packets return Ready, client options fail before command write, and validation/protocol/network/cancel/timeout errors escaping after a write poison and close defensively.
- [x] Result codec version/tag/exact-value/error tests.
- [x] Session queue ordering and cross-session concurrency tests.
- [x] Stream ACK/backpressure/late-event/listener-cleanup tests at the registry/protocol level, plus live API-24 Worker termination, state preservation, fresh-Worker reconnect, and explicit rerun.
- [x] Cancellation/timeout/completion-race tests. Pure first-intent/force/completion/late-request races, concrete interruption classification, progress decoding, and force teardown are covered. Live API-24/Azure MySQL validation covered error-1317 user cancellation, 5-second timer cancellation, standalone-`SLEEP` successful-response-after-Stop behavior, and same-session reuse after each terminal path.
- [x] Script sequencing and stop-on-error/continue policy tests, including Stop suppression, stale completion rejection, defensive plans, terminal progress, continued-run failure aggregation, and per-tab coordinator/result isolation.
- [x] Result budget/truncation/pinning tests.
- [x] Metadata cache/TTL/generation/invalidation tests.
- [x] Workspace manifest migration/recovery/atomic-write tests. In-memory adapter tests verify v1 migration, draft-before-manifest commit ordering, retry, and old-manifest recovery after injected rename failure.
- [x] History age/count/byte compaction and Clear tests. Model tests cover all three limits; injected-store tests verify persisted compaction, atomic rename failure, and Clear deletion.
- [x] Web browser tests for CodeMirror states, bridge, keymaps, CSP, formatting, diagnostics, and completion.
- [x] Architecture guard tests/searches: only `DriverRegistry` imports concrete factories in `entry`; MySQL-specific control/metadata SQL stays in the concrete driver; retired root source paths stay empty; Logger calls cannot include raw exception or RPC error messages; backup profile/module/store paths remain aligned. Exact result stores stay outside ArkUI observation so typed arrays are never proxied, while their UI-safe resolver consumes active tab/revision props so lower-pane nodes refresh. `CodeEditorHost` activation seed props must precede the watched revision trigger in V1 update order. ACK/listener cleanup remains behavior-tested by the registries. Two guards were added after device testing found the corresponding defects in shipped code: `EntryAbility_label`/`EntryAbility_desc`/`module_desc` may not retain DevEco template placeholder values, and `SqlAccessibility` must send `textAnnouncedForAccessibility` rather than the silent `text`/`description`/`contents` fields.

### Live MySQL matrix

- [x] MySQL 8.0 and 8.4; MySQL 5.7 where available. API-24 live coverage now spans Azure/local MySQL 8.0.44, disposable MySQL 8.4.10, and disposable MySQL 5.7.44. The shipped HAP authenticated 8.4 through `caching_sha2_password` and 5.7 through `mysql_native_password`, created separate editor/control sessions, completed one-row scalars in authoritative Autocommit state, and rendered exact version markers 84 and 57 respectively.
- [x] `SELECT`, DDL, DML, OK-only statements, and syntax/permission/constraint errors. A session-local six-statement probe completed DROP/CREATE TEMPORARY TABLE, INSERT, UPDATE, DELETE, and SELECT; the recovered row was exactly `2, gamma`, and cleanup completed. Live server errors covered syntax, duplicate-key 1062, unknown-column, and protected-schema access denial; each consumed ERR left the same session reusable for `SELECT(1)`.
- [x] Invalid SQL followed by successful reuse of the same connection. Live `SELECT(orcas_missing_column)` returned the expected server unknown-column error, retained authoritative Autocommit session state, and `SELECT(1)` then returned one row on the same editor tab/session.
- [x] `NULL`, empty/text NULL, utf8mb4, DECIMAL, BIGINT boundaries, date/time, JSON, BLOB. One live Azure MySQL 8.0.44 statement returned all eleven values on the API-24 emulator. The virtual grid preserved `123.4500`, signed/unsigned 64-bit boundaries, `2026-07-23`, `12:34:56`, `{"k": "v"}`, and rendered `0x00FF` as `2 bytes · 00 ff` without terminating the app.
- [x] Empty, duplicate-name, wide-column, 10k+, and multi-result responses. A zero-row SELECT and duplicate-name two-column SELECT completed together; the eleven-column exact-value matrix covered wide rendering. A 10,001-row recursive response completed in about 2.1 seconds, retained 1,000 rows, disclosed `truncated: rowLimit`, drained the remainder, and restored its session recursion limit. A stored-procedure `CALL` emitted three protocol results and two rows (`results=3 rows=2/2`) without losing either result set. The newer early-KILL path is live-verified on API-24/local MySQL 8.0.44 for row and result-byte first-hit limits, expected interruption synchronization, unknown total disclosure, authoritative status refresh, identical connection-id reuse, and a subsequent scalar query. Azure still rejects this profile's plain TCP with error 3159.
- [x] Stored procedure/function script using `DELIMITER`. API-24 CodeMirror planned line-leading `DELIMITER //` scripts correctly; a procedure created two SELECT result sets, executed through `CALL`, and dropped, while a deterministic stored function separately created, returned one row, and dropped. No probe object remains.
- [x] `SLEEP(...)` user cancel and query timeout followed by session reuse. On Azure MySQL 8.0.44, Stop mapped a delayed-predicate error 1317 to `Statement cancelled.`, the 5-second timer mapped the same server interruption to `Statement timed out.`, and `SELECT(1)` then returned one row on the same Query 3 session after each. Standalone `SELECT(SLEEP(60))` also exercised the completion path: MySQL returned `1` without an error, the run stopped without rewriting statement success, and the session remained reusable.
- [x] Manual transaction begin/write/commit/rollback and isolation between two tabs. Query 3 entered manual mode with Commit/Rollback disabled until an InnoDB write opened a transaction. Query 4, on its own Autocommit session, saw `0 rows` before Query 3 committed and `1 row` afterward. A second Query 3 write was rolled back; Query 4 saw `0 rows` for that key. Both commands returned the owner to `Manual · no transaction`, the probe table was dropped, and Query 3 was restored to Autocommit.
- [x] Mid-query socket loss and unknown write outcome without replay. API-24 detected an Azure idle socket close as a typed network failure and did not replay SQL; fatal execution kinds now evict that Worker session and mark the tab disconnected. A local MySQL 8.0.44 procedure inserted one marker, committed, and entered `SLEEP(300)` before its response; independent `KILL CONNECTION` left exactly one committed row. The first live pass exposed fatal post-dispatch failures as ordinary Failed, so fatal `network`/`tls`/`auth`/`protocol` responses now project `unknownOutcome`. The rebuilt HAP displayed `Outcome unknown` and `Statement outcome is unknown. Connection closed by server`, changed immediately to `Session opens on first run`, and did not reconnect or replay. A later explicit query opened a fresh editor/control pair, returned the one row, and the marker count remained exactly one.
- [x] Metadata refresh after representative successful DDL; native leading-token classification covers create/alter/drop/rename/truncate and MySQL executable comments, then conservatively invalidates the profile catalog.

### Device/manual matrix

- [x] 2-in-1 wide landscape, tablet landscape/portrait, and split-screen/narrow widths. API-24 2-in-1 maximized and 1,125 × 1,675 minimum-window layouts load and switch Editor/Results correctly; hidden retained tracks collapse to zero height, so the active primary pane reaches the status bar without overlap. Tablet landscape (2,880 × 1,920) is verified on the MatePad Pro 13 image. **Tablet portrait is verified on a custom 1,920 × 2,880 / 320-dpi instance (960 × 1,440 vp)** created with `Emulator -create ... -screen "1920 2880 320 13.2"`, because every stock tablet profile is landscape, `DisplayManagerService` exposes no rotate command, and the app window is fullscreen Mode 1. Portrait rendered the connections shell with **zero** out-of-bounds geometry and a correctly anchored status bar; the engine picker, connection form, and system IME also laid out correctly, with the keyboard raising the dialog instead of clipping it and a secure keyboard shown for the password field. **This gate found a real defect:** in drawer mode the shell passed `showControlButton(true)` to `SideBarContainer`, so ArkUI's built-in toggle rendered at `[8,402][104,498]` directly over the page subtitle at `[52,433][892,463]` and exposed a clickable control with no accessible name. The shell now sets `showControlButton(false)` and renders an explicit 40-vp `☰` toolbar button carrying `accessibilityText`; re-verification showed the overlapping button/image gone and the subtitle clean. The **SQL workspace itself is then certified in portrait** against live MySQL 8.0.44 over the forwarded port: connecting produced `Browser connected · MySQL · 127.0.0.1`, CodeMirror loaded with syntax highlighting and line numbers, the Compact toolbar exposed Run/Script/Rows/Timeout/Stop-on-error/Keywords/Theme in a horizontally scrollable track, and Script returned `Completed 1 statement · 1 rows` with the grid rendering exact `1 BIGINT` and `1 visible / 1 loaded` in authoritative Autocommit. Layout audits recorded 136 elements before execution and 171 after, both with **zero** out-of-bounds geometry. Both pane orientations are covered in portrait: `beside` splits editor/results horizontally, and switching to `below` reported `Results pane moved below`, gave the editor the full `[0,772][1920,2355]` width with the Results/Messages/History track beneath it, and audited 175 elements with **zero** out-of-bounds. Force-stopping and reconnecting restored the same durable tab id `query-5da6528d…`, and the Compact toolbar's overflow controls (`Tab`, `Read only`, `Pane`) were reachable by horizontally scrolling its track. One UX observation, not a defect: the `beside` default leaves the result pane about 279 vp wide in portrait, so `below` suits a tall shell better. The `Huawei_2in1_Foldable` image adds a third form factor — a freeform desktop window (`root [235,922][2237,2257]`, ~1,112 × 742 vp) with visible window decorations, where the app connected and executed normally in both orientations. That decorated environment exposed a further defect: the entry module still shipped the DevEco template strings, so the window title, launcher, and recents all read `label`; `EntryAbility_label` is now `OrcaSQL` (with real `EntryAbility_desc`/`module_desc` values), verified as the window title after reinstall. **Split-screen and narrow widths are certified there too**, because that image honours `aa start --wl/--wt/--ww/--wh` in freeform Mode 102 (tablets ignore it and force fullscreen Mode 1). At a half-display `[0,0,1648,2472]` window (916 vp) the app subtree rendered 127 elements with **zero** out-of-window geometry, connected, and returned `Completed 1 statement · 1 rows` in Autocommit; at `[0,100,1200,2200]` (667 vp) the navigator correctly collapsed to drawer mode with the `☰` toggle at `[42,222][73,277]` clear of the adjacent `New Connection` control, and 295 elements again had **zero** out-of-display geometry. Only the cosmetic case of tiling a *second* app beside it is unavailable: system apps reject `aa start` window options with `10106002 … does not support app with release signature`, which constrains the other app, not this one.
- [x] IME composition, hardware shortcuts, mouse/stylus/touch selection, focus escape. API-24 hardware `Ctrl+Enter` executed exactly the current statement (`1 statement · 1 row`) and `Alt+X` executed the full two-statement script (`2 statements · 2 rows`) through the structured planner. Native `Copy loaded` placed exact TSV headers/values on the system pasteboard, and hardware `Ctrl+V` inserted the expected two-line tab-separated text into CodeMirror. In Focus mode, physical Tab moved accessibility focus from CodeMirror to a native control outside the WebView; Indent mode was restored. Pointer double-click plus handle drag produced and extended a visible native selection without changing SQL. The real Huawei Chinese IME displayed pinyin preedit/candidates, committed exact `测试`, and undid it as one edit before English mode was restored. Finally, API-24 `uinput -S` stylus events long-pressed `select`, displayed two native handles/edit actions, dragged the right handle through `stylus_selection`, and collapsed the selection with the SQL unchanged.
- [x] Tab/pane resizing, orientation changes, font scaling, screen reader labels/announcements. On API-24, dragging the Below divider changed editor/result geometry and reported `Lower pane resized`; Hide/Show restored the exact resized boundary. Beside mode independently resized and persisted its width, then returning Below restored its prior height. System text size `2 → 3` preserved reachable editor/results, full semantic labels, and non-overlapping scrollable/truncated controls; level 2 was restored. **Screen-reader labels and announcements are certified** on the reader-equipped MatePad Pro 13 image (`accessible: 1`, `touchGuide: 1`, `client num: 1`, `com.huawei.hmos.screenreader`): explore-by-touch focus spoke control labels through TTS, and a History rerun of `select sleep(2), 1` dispatched `announceForAccessibility` at `12:47:48.335` with TTS `text length: 13` (`Query started`), then at `12:47:50.379` with `text length: 29` (`Query completed. 1 row loaded`). The 2.04-second separation matches `SLEEP(2)`, proving start-before-completion ordering; both carried `isInterrupt=true`, and the completion announcement interrupted an in-progress 54-character utterance, proving interruption. No `text is null or text length = 0` error remained. **Live orientation change is certified** on the `Huawei_2in1_Foldable` image, whose `DisplayManagerService` uniquely exposes `-motion,N` (sensor rotation), `-p`/`-y`/`-z` (fold states), and `-rotationlock`. With the SQL workspace connected, `-motion,0` rotated 3,296 × 2,472 landscape to 2,472 × 3,296 portrait: 312 elements, **zero** out-of-display geometry, and connection/tab/session state preserved. Rotating **during an active query** is also clean — `select sleep(25), 1` was mid-flight (`Dequeued after 0 ms · statement 1 / 1`) when `-motion,1` rotated back to landscape; the run still reported `Completed 1 statement · 1 rows`, the editor text and `Autocommit` state survived, and 325 elements had **zero** out-of-display geometry.
- [x] App background/foreground during idle, editing, streaming, cancellation, and open transaction. A dirty two-line draft flushed on background, survived process death, and recovered exactly. A five-minute query retained active ownership and Stop across background/foreground; graceful cancellation completed while backgrounded and returned as Cancelled. An open manual transaction retained authoritative state and enabled Commit/Rollback after foreground, then rolled back cleanly and returned to Autocommit.
- [x] Web/Worker recreation, offline documents, reconnect, and already-decoded-result retention. API-24 Web recovery preserved native decoded results, restored the active document, and then seeded a previously unseen retained tab with its own text/selection payload rather than the prior tab's seed; per-tab Messages changed `3 → 0 → 3`. Stopping the local MySQL target left exact SQL visible, evicted the stale session to `Session opens on first run`, and did not replay. For Worker recovery, a temporary test-only call to the existing `EngineRpcClient.terminate()` path closed browser/editor/control sessions 8/9/10, showed the persistent failure band, preserved exact SQL plus decoded BIGINT `424242`, and marked the editor session lazy. Reconnect created a fresh Worker/browser session 13; the retained grid remained visible, and an explicit rerun completed through fresh editor/control sessions 15/16. The trigger was removed before the final HAP build.
- [x] Open/Save/Save As, URI expiration fallback, CSV/JSON export. API-24 Save As wrote the exact-value SQL document to shared Documents; after process restart the persisted URI supported direct Save without reopening the picker, and Open read back the appended marker exactly. Actual matrix CSV and JSON exports wrote 387 and 420 bytes respectively, including binary serialization. After external deletion, direct Save reported expired access and opened Save As; cancellation preserved the dirty draft without recreating a file. All P7 files were deleted afterward.
- [x] Verify draft/history clearing and backup-exclusion configuration. Background flush and process-death draft recovery are verified, and the backup configuration remains statically guarded. On API-24, destructive Clear removed the `history.json` file and the 147-entry History UI; the exact 66,321-byte backup was then restored through the app sandbox with matching SHA-256 `8BE42C825621696BB0EEF154DBA5F0B589328F6C13F15574B21E0EC94FF7F371`. Actual system backup/restore migration remains the single canonical P1 gate above.
- [x] Memory profiling for large script, 10 tabs, wide/10k results, pinned result pressure. API-24 retained ten tabs with main-process RSS rising only from 366,184 to 370,424 KiB. Production exposes the documented 100/500/1k/5k/10k/50k choices. A 10,001-row query retained 10,000 rows and traversed the virtual grid through rows 9,995–10,000 without blanking; final main RSS was 432,108 KiB with a 439,316 KiB high-water and total process RSS stayed bounded under recycling. Controlled pressure retained two pinned ~24 MiB runs and 2,142 rows of a third before the 64 MiB guard withheld ACK. The production decision band keeps Release older, Discard incoming, and Cancel query visible above secondary result controls: live Cancel retained the 2,142 loaded rows, Discard released them into an explicit tombstone, and Release removed pinned older runs then completed all 3,000 rows. Pressure overrides a selected History pane; at the 1,125-pixel minimum window width, the 44-vp action track remains fully visible and horizontally scrolls to reveal the complete Cancel action. Each path returned to Autocommit, and the same session subsequently completed `SELECT(1)`. A 1,020,000-byte, 20,000-line SQL document opened through the system picker, rendered through line 20,000, restored its end viewport across tab switches, and accepted an edit plus undo; main RSS rose from 387,436 to 402,176 KiB with a 414,944 KiB high-water. The test tab and fixture were removed afterward.
- [x] Verify no SQL/result/credential data appears in hilog or rotating files. API-24 capture scanned Orca-tagged hilog plus `main.log` and `engine.log`: zero matches for the known host/user, SQL/probe identifiers, exact decimal/BIGINT/binary/JSON/text results, or password/secret/salt/private-key markers. Engine output contained only stable masked `host=#…` and `user=#…` tokens. Static guards continue to reject raw exception/RPC error messages.

### Build and static checks

- [x] Run VS Code diagnostics on each touched file.
- [x] Build `orcasql_core` HAR after every engine slice:

  ```pwsh
  $env:DEVECO_SDK_HOME = "C:\Program Files\Huawei\DevEco Studio\sdk"
  $env:PATH = "C:\Program Files\Huawei\DevEco Studio\tools\node;" + $env:PATH
  & "C:\Program Files\Huawei\DevEco Studio\tools\hvigor\bin\hvigorw.bat" `
      --mode module -p module=orcasql_core@default -p product=default `
      assembleHar --no-daemon
  ```

- [x] Build the entry HAP after every Worker/UI slice:

  ```pwsh
  $env:DEVECO_SDK_HOME = "C:\Program Files\Huawei\DevEco Studio\sdk"
  $env:PATH = "C:\Program Files\Huawei\DevEco Studio\tools\node;" + $env:PATH
  & "C:\Program Files\Huawei\DevEco Studio\tools\hvigor\bin\hvigorw.bat" `
      --mode module -p module=entry@default -p product=default `
      assembleHap --no-daemon
  ```

- [x] Build/test the Web bundle and verify generated assets are current. The Node 22 workflow runs Web tests and rejects stale generated assets.
- [x] Validate Markdown links and the HTML mockup. All relative documentation targets resolve and the mockup loads without script errors.
- [x] Exercise every mockup state at desktop, tablet landscape/portrait, and narrow split-screen widths; verify no overlap and accessible state/controls. All 12 workspace states passed at 1200×760, 800×1100, and 480×800 with no page overflow.

### Release gate

The module is not marked implemented until:

- all P1–P7 acceptance criteria relevant to v1 pass;
- engine and HAP builds are green;
- live query/cancel/transaction flows are runtime-verified;
- result memory/backpressure budgets are measured on target hardware;
- SQL drafts/history are proven excluded from backup/sync;
- logs are proven free of SQL/result/credential data;
- neutral driver boundaries and capability gates pass their architecture checks;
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
- The Worker serializes every command per neutral `DbConnection`; different sessions can progress independently and the UI remains responsive.
- Query errors are recoverable when the protocol is synchronized; fatal failures are closed defensively.
- Multi-result statements, exact SQL values, cancellation, timeout, and result limits are correct.
- Documents/history are local, capped, clearable, no-backup, and absent from logs.
- The result grid is read-only, virtualized, accessible, adaptive, and memory-bounded.
- MySQL is the only enabled execution dialect, but editor behavior is selected through `SqlDialectProfile`.
- Runtime controls are enabled from `DriverCapabilities`, not duplicated in `SqlDialectProfile` or inferred from `driverId`.
- Documentation, mockup, tests, HAR/HAP builds, and runtime-verification records match the shipped behavior.
