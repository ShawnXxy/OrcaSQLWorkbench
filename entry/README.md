# `entry` — OrcaSQL Application HAP

`entry` is the executable HarmonyOS module. It owns ArkUI, application state, secure persistence, the UI-to-Worker RPC bridge, and the stateful database Worker. Database wire implementations remain in driver HAR packages.

The dependency is the verified `libs/arkdb-mysql-1.1.0.har`, pinned by `release/config/arkdb-driver.json` and imported only through `@arkdb/mysql`. There is no local driver build or fallback. See [connector integration](../docs/connector/design.md) for the ownership and upgrade contract.

| | |
|---|---|
| **Kind** | HAP (executable), form factors `2in1` + `tablet` |
| **Design docs** | [UI shell](../docs/ui/design.md) · [object browser](../docs/object-browser/design.md) · [SQL editor](../docs/sql-editor/design.md) · [server metrics](../docs/server-metrics/design.md) · [server-metrics live evidence](../docs/server-metrics/evidence.md) |
| **Remaining work** | [../docs/roadmap.md](../docs/roadmap.md) |

## Structure

```text
src/main/
├─ ets/
│  ├─ app/
│  │  ├─ ability/               EntryAbility and EntryBackupAbility
│  │  ├─ pages/                 Index root page/composition
│  │  ├─ services/              Profile context authorization and root shutdown sequencing
│  │  └─ shell/                 TitleBar, MenuBar, Toolbar, StatusBar
│  ├─ features/
│  │  ├─ connections/
│  │  │  ├─ components/         ConnectionCard
│  │  │  ├─ dialog/             ConnectionDialog
│  │  │  ├─ model/              ConnectionProfile, UI driver descriptors, profile mapper
│  │  │  ├─ services/           Connection search, save, and profile teardown lifecycle
│  │  │  └─ data/               Driver list and Preferences/Asset stores
│  │  ├─ object-browser/
│  │  │  ├─ components/         SideNav
│  │  │  └─ model/              ObjectTree nodes/builders/flattening
│  │  ├─ sql-editor/
│  │     ├─ components/         SqlWorkspace, CodeEditorHost, ResultPane
│  │     ├─ dialog/             PreferencesDialog
│  │     ├─ services/           View model, execution coordinator, result store, policies
│  │     ├─ model/              Editor tabs, settings, dialect profile, bridge messages
│  │     └─ data/               Workspace/history/settings stores, private FS, export
│  │  └─ server-metrics/
│  │     ├─ components/         Server Metrics page
│  │     ├─ model/              Metrics presentation state
│  │     └─ services/           Page lifecycle controller and refresh state
│  ├─ infrastructure/
│  │  ├─ driver/                DriverRegistry composition root
│  │  ├─ logging/               App-owned diagnostic tags
│  │  ├─ metadata/              MetadataCatalog (cached neutral metadata)
│  │  ├─ metrics/               Bounded metrics RPC models and codec
│  │  ├─ clipboard/             Pasteboard adapter
│  │  └─ rpc/                   EngineRpcClient and RpcMessages
│  ├─ shared/theme/             AppColors, AppDimens, AppFonts
│  └─ workers/                  engine.worker.ets + queued SessionRegistry
├─ resources/rawfile/editor/    Generated local CodeMirror HTML/JS/CSS bundle
├─ resources/                   HarmonyOS resources and page/backup profiles
└─ module.json5                 Ability, device, and permission declarations
```

Target-device SQL-editor tests live under `src/ohosTest/ets/test/sql-editor/`. The root and scoped `List.test.ets` registries are checked by `npm run check:ohos-tests`. The current suites exercise app-sandbox workspace recovery, retained tab and failure-projection state, stale snapshot rejection, and the 50,000-row ArkUI data source. `npm run build:ohos-test` compiles the test HAP. No approved physical-device install/run command is recorded yet; the blocked execution matrix and prerequisites are in [`docs/sql-editor/device-evidence/`](../docs/sql-editor/device-evidence/README.md).

## Production file map

Paths below are relative to `entry/`. Tests, resources, and generated editor assets are intentionally excluded.

### Application shell

| File | Purpose |
|---|---|
| `src/main/ets/app/ability/EntryAbility.ets` | Selects logging verbosity from the app build, restores language and window color mode, then loads the privacy-gated root page; file logging waits for privacy admission. |
| `src/main/ets/app/ability/EntryBackupAbility.ets` | Backup extension entry point that records backup and restore lifecycle events. |
| `src/main/ets/app/pages/Index.ets` | Root coordinator that composes the shell and owns connection, navigator, workspace, and Server Metrics page lifecycle state. |
| `src/main/ets/app/privacy/PrivacyConsent.ets` | First-launch decision state with explicit policy review, revision-bound consent, fail-closed persistence recovery, and independent snapshots. |
| `src/main/ets/app/privacy/PrivacyConsentStore.ets` | Preferences consent adapter and bounded offline policy-resource reader; retains pending compensation across gate recreation. |
| `src/main/ets/app/privacy/PrivacyGate.ets` | Prominent startup gate with native full-policy reading, explicit agree/refuse/exit actions, and visible retryable failures. |
| `src/main/ets/app/privacy/PrivacyPolicy.ets` | Published policy source and fingerprint, bounded text validation, and original paragraph/heading presentation model. |
| `src/main/ets/app/privacy/PrivacyPolicyView.ets` | Shared native policy content and the read-only Preferences policy dialog. |
| `src/main/ets/app/services/ProfileContextCoordinator.ets` | Shared execution/command/transaction authorization for endpoint saves, disconnect, and delete; retains requests through explicit transaction choices and rejects stale session replies. |
| `src/main/ets/app/services/RootShutdownCoordinator.ets` | Sequences metrics disposal and the final Worker shutdown attempt without hiding either failure. |
| `src/main/ets/app/services/SavedConnectionOpener.ets` | Opens current saved connections only after a successful credential read and projects failures only onto the originating active load. |
| `src/main/ets/app/shell/MenuBar.ets` | Desktop menu surface and callback boundary for the working v1 actions, including refresh, lifecycle-gated Query Editor, and capability-gated Server Status navigation. |
| `src/main/ets/app/shell/NavigatorLayout.ets` | Pure helpers for responsive navigator layout, connection-page selection, refresh and Query Editor eligibility, and Server Metrics layout. |
| `src/main/ets/app/shell/StatusBar.ets` | Bottom status surface for connection, server, transaction, and transport state. |
| `src/main/ets/app/shell/TitleBar.ets` | Application title chrome and branding. |
| `src/main/ets/app/shell/Toolbar.ets` | Primary connection actions with refresh eligibility, Home-only search, and optional connection and schema selectors. |

### Connections

| File | Purpose |
|---|---|
| `src/main/ets/features/connections/components/ConnectionCard.ets` | Saved-connection summary card used by the home grid. |
| `src/main/ets/features/connections/data/ConnectionStore.ets` | Preferences-backed persistence for connection profiles without passwords. |
| `src/main/ets/features/connections/data/CredentialPersistence.ets` | Credential intent, secret-free save errors, and injectable password mutation/compensation boundary. |
| `src/main/ets/features/connections/data/DbDrivers.ets` | Driver descriptor registry and available-category filters for the engine picker. |
| `src/main/ets/features/connections/data/SecretStore.ets` | Asset Store Kit adapter that stores passwords by connection id. |
| `src/main/ets/features/connections/dialog/ConnectionDialog.ets` | Create/edit/test dialog for engine, endpoint, TLS, and advanced settings. |
| `src/main/ets/features/connections/model/ConnectionProfile.ets` | Persisted profile model, codec, endpoint-change detection, and SSL display ordering. |
| `src/main/ets/features/connections/model/ConnectionProfileMapper.ets` | Maps profiles to driver options and maps dialog options back to app-owned profiles without adding metadata to the HAR model. |
| `src/main/ets/features/connections/services/ConnectionFormValidation.ets` | Combines app-owned profile-name validation with the driver's typed endpoint/TLS issues. |
| `src/main/ets/features/connections/model/DbDriver.ets` | UI-facing driver metadata used by the picker and connection cards. |
| `src/main/ets/features/connections/model/ServerIdentity.ets` | Formats consistent live and offline server identity text across shell surfaces. |
| `src/main/ets/features/connections/services/ConnectionSearch.ets` | Pure allow-listed matching for the Home connection-card search. |
| `src/main/ets/features/connections/services/ConnectionProfileLifecycleCoordinator.ets` | Serializes saves and deletion with authorization and teardown; awaits credential/profile storage, retains explicit deletion retry state, and guards each affected profile. |

### Object browser

| File | Purpose |
|---|---|
| `src/main/ets/features/object-browser/components/SideNav.ets` | Renders the flattened navigator tree, table-detail rows, loading/error states, selection, accessibility text, and row actions including connected-profile disconnect. |
| `src/main/ets/features/object-browser/model/ObjectBrowserActions.ets` | Restricts SQL, copy, disconnect, and refresh actions by navigator row kind and connection state. |
| `src/main/ets/features/object-browser/model/ObjectTree.ets` | Owns tree nodes, object/table-detail builders, lazy-load guards, targeted staleness tracking, and flattening. |

### SQL editor components and dialog

| File | Purpose |
|---|---|
| `src/main/ets/features/sql-editor/components/CodeEditorHost.ets` | Hosts the local CodeMirror `Web` view and the versioned native bridge. |
| `src/main/ets/features/sql-editor/components/ResultPane.ets` | Renders results, messages, history, copy/export, and retention-pressure actions. |
| `src/main/ets/features/sql-editor/components/SqlWorkspace.ets` | Composes tabs, toolbar, editor, results, sessions, transactions, persistence, and adaptive layout. |
| `src/main/ets/features/sql-editor/dialog/PreferencesDialog.ets` | Presents application language, read-only privacy-policy access, and SQL editor settings through the shell-owned editor context. |

### SQL editor data

| File | Purpose |
|---|---|
| `src/main/ets/features/sql-editor/data/EditorWorkspaceStore.ets` | Atomically persists recoverable workspace manifests and per-tab drafts. |
| `src/main/ets/features/sql-editor/data/PrivateFileSystem.ets` | Injectable file adapter shared by private workspace and history stores. |
| `src/main/ets/features/sql-editor/data/QueryHistoryStore.ets` | Loads, appends, compacts, searches, and clears private query history. |
| `src/main/ets/features/sql-editor/data/ResultExportFileService.ets` | Writes bounded CSV or JSON export text to a user-selected URI. |
| `src/main/ets/features/sql-editor/data/SqlDocumentFileService.ets` | Opens and saves SQL documents and derives display titles from document URIs. |
| `src/main/ets/features/sql-editor/data/SqlEditorSettingsStore.ets` | Persists the versioned SQL editor settings model in ArkData Preferences. |

### SQL editor models

| File | Purpose |
|---|---|
| `src/main/ets/features/sql-editor/model/EditorBridgeMessages.ets` | Defines versioned ArkTS-to-Web commands and Web-to-ArkTS event envelopes. |
| `src/main/ets/features/sql-editor/model/EditorTab.ets` | Durable editor-tab model and workspace snapshot codec. |
| `src/main/ets/features/sql-editor/model/QueryExecution.ets` | Run, statement, result, message, and streamed payload state models. |
| `src/main/ets/features/sql-editor/model/QueryHistory.ets` | Query-history entry model, codec, compaction, and search helpers. |
| `src/main/ets/features/sql-editor/model/SqlDialectProfile.ets` | Driver-neutral editor syntax, formatting, delimiter, and quoting profile. |
| `src/main/ets/features/sql-editor/model/SqlEditorContext.ets` | Shell-facing editor state and command-handler bundle. |
| `src/main/ets/features/sql-editor/model/SqlEditorSettings.ets` | Versioned editor preferences, migrations, and pane-layout helpers. |

### SQL editor services

| File | Purpose |
|---|---|
| `src/main/ets/features/sql-editor/services/CancellationPolicy.ets` | Converts stop and timeout intent into coordinator cancellation state. |
| `src/main/ets/features/sql-editor/services/MetadataInvalidationPolicy.ets` | Detects successful SQL that should invalidate cached metadata. |
| `src/main/ets/features/sql-editor/services/ObjectBrowserSql.ets` | Quotes object names and builds bounded SQL for navigator actions. |
| `src/main/ets/features/sql-editor/services/ProfileTransactionResolver.ets` | Resolves transactions across a profile's tabs before destructive profile changes. |
| `src/main/ets/features/sql-editor/services/QueryMessages.ets` | Projects run and statement state into Messages and History rows. |
| `src/main/ets/features/sql-editor/services/QueryTabStatus.ets` | Derives compact tab badges and descriptions from runtime state. |
| `src/main/ets/features/sql-editor/services/ResultEventCodec.ets` | Decodes streamed worker result and progress payloads into typed models. |
| `src/main/ets/features/sql-editor/services/ResultExportModel.ets` | Serializes loaded result rows to bounded CSV or JSON. |
| `src/main/ets/features/sql-editor/services/ResultGridModel.ets` | Implements loaded-row sorting, filtering, selection, navigation, and copy helpers. |
| `src/main/ets/features/sql-editor/services/ResultPaneContentPolicy.ets` | Selects which lower-pane content should be visible for the current state. |
| `src/main/ets/features/sql-editor/services/ResultRowDataSource.ets` | `IDataSource` adapter that virtualizes result rows for `LazyForEach`. |
| `src/main/ets/features/sql-editor/services/RetentionPressurePolicy.ets` | Decides whether a blocked result continues, is discarded, or is cancelled. |
| `src/main/ets/features/sql-editor/services/ServerDiagnostics.ets` | Converts the latest failed statement into editor diagnostic payloads. |
| `src/main/ets/features/sql-editor/services/SessionControlPolicy.ets` | Computes enablement and actions for schema, transaction, stop, and connection controls. |
| `src/main/ets/features/sql-editor/services/SqlAccessibility.ets` | Builds privacy-safe accessibility announcements for execution and transaction changes. |
| `src/main/ets/features/sql-editor/services/SqlDialectRegistry.ets` | Registers and returns the current MySQL editor dialect profile. |
| `src/main/ets/features/sql-editor/services/SqlExecutionCoordinator.ets` | Serializes each tab's script and statement execution state machine. |
| `src/main/ets/features/sql-editor/services/WorkspaceExecutionRegistry.ets` | Owns immutable per-tab execution contexts, coordinators, and result stores. |
| `src/main/ets/features/sql-editor/services/WorkspaceFailurePolicy.ets` | Maps editor failure kinds to user-facing recovery messages. |
| `src/main/ets/features/sql-editor/services/WorkspaceResultStore.ets` | Retains in-memory runs and results under a workspace byte budget. |
| `src/main/ets/features/sql-editor/services/WorkspaceViewModel.ets` | Combines durable tabs with live per-tab runtime state and non-persisted session revisions for stale-response rejection. |

### Server metrics

| File | Purpose |
|---|---|
| `src/main/ets/features/server-metrics/components/ServerMetricsPane.ets` | Renders the capability-gated Server Metrics page, category availability, freshness, bounded process rows, and adaptive layout. |
| `src/main/ets/features/server-metrics/model/ServerMetricsState.ets` | Defines metrics load, freshness, category, and derived counter-rate presentation state. |
| `src/main/ets/features/server-metrics/services/ServerMetricsPageController.ets` | Opens, reads, and disposes the dedicated profile metrics session, then performs final profile teardown when requested. |
| `src/main/ets/features/server-metrics/services/ServerMetricsViewModel.ets` | Serializes refresh generations and polling, retains only current and preceding successful samples, derives rates, and rejects stale or detached responses. |

### Infrastructure and shared UI

| File | Purpose |
|---|---|
| `src/main/ets/infrastructure/clipboard/ClipboardService.ets` | Pasteboard adapter for copying SQL and qualified object names. |
| `src/main/ets/infrastructure/driver/DriverRegistry.ets` | Sole application composition root that selects concrete driver factories. |
| `src/main/ets/infrastructure/logging/AppLogTag.ets` | App-owned ability, UI, store, RPC and Worker tags, separate from ArkDB's driver tags. |
| `src/main/ets/infrastructure/metadata/MetadataCatalog.ets` | Caches schema, object, column, index, and foreign-key metadata with per-key de-duplication and generation-guarded invalidation. |
| `src/main/ets/infrastructure/metadata/MetadataModels.ets` | Primitive application DTOs for object and table metadata plus the catalog-source contract. |
| `src/main/ets/infrastructure/metadata/MetadataRpcCodec.ets` | Encodes and strictly decodes bounded Worker metadata JSON. |
| `src/main/ets/infrastructure/metrics/ServerMetricsModels.ets` | Defines flat metrics RPC payload models, category identifiers, and exact decimal counter transport fields. |
| `src/main/ets/infrastructure/metrics/ServerMetricsRpcCodec.ets` | Encodes and strictly decodes versioned, identity-correlated, bounded metrics requests and responses without raw server error text. |
| `src/main/ets/infrastructure/rpc/EngineWorkerPort.ets` | Nominal adapter for Worker messaging and lifecycle callbacks. |
| `src/main/ets/infrastructure/rpc/EngineRpcClient.ets` | Promise-based Worker client with bounded pending requests, metrics-operation deadlines, terminal cleanup, and separately observed timeout closes. |
| `src/main/ets/infrastructure/rpc/PendingRpcRegistry.ets` | Tracks and settles in-flight RPC requests by request id. |
| `src/main/ets/infrastructure/rpc/ResultCodec.ets` | Preserves typed SQL values across the JSON RPC boundary. |
| `src/main/ets/infrastructure/rpc/RpcMessages.ets` | Flat `@Sendable` request, response, and event envelopes, including metrics session identity, capability, and process-limit fields. |
| `src/main/ets/shared/theme/Tokens.ets` | Shared shell color, dimension, and typography constants. |

### Worker runtime

| File | Purpose |
|---|---|
| `src/main/ets/workers/ActiveStatementRegistry.ets` | Tracks active statements and their interruption state. |
| `src/main/ets/workers/SessionRegistry.ets` | Owns browser, editor, control, and dedicated metrics sessions with strict per-session queues, profile-open generations, and idempotent metrics close. |
| `src/main/ets/workers/StatementCancellationFlight.ets` | Coalesces concurrent cancellation requests for one statement. |
| `src/main/ets/workers/StatementInterruptionPolicy.ets` | Maps interrupted truncation and cancellation outcomes to terminal error kinds. |
| `src/main/ets/workers/StatementTimingTracker.ets` | Measures queue, first-response, fetch, and total statement timings. |
| `src/main/ets/workers/StreamAckRegistry.ets` | Tracks row chunks blocked on UI acknowledgements. |
| `src/main/ets/workers/engine.worker.ets` | Worker entry point for neutral RPC dispatch, session lifecycle, streaming, cancellation, and bounded metrics operations. |

## Dependency direction

```text
app  ───────→ features
 │              │
 ├──────────→ infrastructure
 └──────────→ shared

features ───→ shared
features ───→ infrastructure (service calls only)
workers  ───→ infrastructure + neutral @arkdb contracts
```

`DriverRegistry` is the only application file that selects concrete database drivers. Feature components and the Worker should otherwise use neutral contracts/capabilities.

## Runtime flow

1. `EntryAbility` initializes logging and loads `app/pages/Index`.
2. `Index` loads saved connection profiles and renders app shell, workspace, and capability-gated Server Metrics features.
3. `EngineRpcClient` posts flat `@Sendable` requests to `engine.worker.ets`; Worker exit, error, message-deserialization failure, posting failure, and explicit termination drain pending work through one idempotent cleanup path.
4. The Worker obtains a `DbDriverFactory` from `DriverRegistry` and owns live `DbConnection` instances.
5. Browser, editor, control, and dedicated metrics sessions run through independent promise queues in `SessionRegistry`; one profile has at most one `metrics:<profileId>` connection.
6. Metadata requests use the driver's `MetadataProvider`; tables expand lazily into Columns, Indexes, and Foreign Keys, and MySQL SQL does not live in the app module.
7. Connected workspaces mount the local CodeMirror bundle through `CodeEditorHost`; first execution lazily opens an isolated editor session and streams exact bounded rows through acknowledged RPC events.
8. The active tab combines in-memory retained results with authoritative transaction state, capability-gated Stop/timeout selection, deterministic user/timeout/force intent, confirmed force fallback, and timeout progress states. Ordinary non-mutating RPCs have finite deadlines; stream listeners and timers clean up on every terminal channel path. Results are virtualized and exportable; only documents and private history persist across restarts.
9. A completed response remains available after a later Worker exit, but stale UI state changes, chunk acknowledgements, and remaining script statements are suppressed until explicit reconnect. Secret/TLS preflight and profile-wide transaction actions retain their originating Worker client and reject when that client terminates. Tab teardown does not spawn a replacement Worker, and run, metadata, and session commands reject until reconnect. Post-dispatch Worker loss records an unknown statement outcome. Profile teardown remains local after invalidation, and incompatible or malformed protocol messages terminate the Worker. Valid late/unknown request identities are ignored, while known responses and stream events must match their pending operation and full execution context. Result events validate result-set identity and contiguous chunk sequences; payload-decoding failures terminate and settle the stream instead of waiting for an ACK. Worker-suppressed continuation records an interrupted run and publishes a dedicated status and accessibility outcome without replacing explicit stop, timeout, force-disconnect, or Stop-on-error outcomes. Force-disconnect completion is scoped to its originating session generation, and the tab rejects new runs and session commands until that request settles. Profile teardown also waits for pending force disconnects on inactive tabs, including endpoint edit/reconnect paths.
10. Server Metrics opens its dedicated session on demand. Its versioned bounded RPC responses preserve exact unsigned counters as decimal strings; the page retains only current and preceding successful samples in memory, stops polling and drops stale responses during teardown, and never persists or logs metrics values.

Known gaps in this module are listed in [../docs/roadmap.md § 4](../docs/roadmap.md#4-pending-backlog) and [§ 5](../docs/roadmap.md#5-current-limitations).

## Placement guide

| New code | Location |
|---|---|
| SQL editor tabs/grid/history | `features/sql-editor/` |
| Server metrics presentation and lifecycle | `features/server-metrics/` |
| Connection form/profile behavior | `features/connections/` |
| Navigator/catalog behavior | `features/object-browser/` |
| Generic ArkUI control/theme | `shared/` |
| File, preference, platform, RPC adapter | `infrastructure/` or the owning feature's `data/` |
| Ability/root navigation/composition | `app/` |
| Worker entry/dispatch | `workers/` |

Avoid returning feature coordination to `Index.ets`; new features should own their view-model/coordinator and let `Index` compose them.

## Important configuration

- [`build-profile.json5`](build-profile.json5) registers `workers/engine.worker.ets`.
- [`src/main/module.json5`](src/main/module.json5) registers abilities and `ohos.permission.INTERNET`.
- [`src/main/resources/base/profile/main_pages.json`](src/main/resources/base/profile/main_pages.json) registers `app/pages/Index`.
- [`oh-package.json5`](oh-package.json5) maps `@arkdb/mysql` to the checksum-pinned external HAR under `libs/`.
- [`../tools/sql-editor-web/`](../tools/sql-editor-web/README.md) owns the pinned Web source and deterministic generator. Files under `src/main/resources/rawfile/editor/` are generated.
