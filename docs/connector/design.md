# Connector integration — Design

| | |
|---|---|
| **Driver** | External `@arkdb/mysql` bytecode HAR from [ArkDB](https://github.com/OrcaSQL-Workbench/ArkDB) |
| **Application code** | `entry/src/main/ets/infrastructure/driver/`, `infrastructure/rpc/`, `workers/` and `features/connections/` |
| **Dependency identity** | [`release/config/arkdb-driver.json`](../../release/config/arkdb-driver.json) |
| **Companion docs** | [Architecture](../architecture.md) · [object browser](../object-browser/design.md) · [SQL editor](../sql-editor/design.md) · [logging](../logging/design.md) |

Workbench consumes the distributed HAR, not an ArkDB source checkout. Only `entry` is registered in the build profile; there is no local `orcasql_core` implementation or fallback. Protocol implementation and driver tests belong in ArkDB. The [package guide](https://github.com/OrcaSQL-Workbench/ArkDB/blob/mysql-v1.1.0/mysql/README.md) describes the pinned driver's interface and limitations.

## 1. Ownership

| Owner | Responsibilities |
|---|---|
| ArkDB | Connection options and validation, TCP/TLS/authentication, protocol and value mapping, bounded queries, transaction status, metadata/metrics providers, cancellation primitives and driver diagnostics |
| Workbench | Saved profiles and names, driver selection, credential storage, localized form feedback, Worker creation, RPC, session queues, result retention, UI and application diagnostic tags |

`ConnectionConfig` contains implemented connection options only. It does not contain profile IDs, names, groups, a driver ID, passwords or placeholder future settings. Workbench passes the selected driver ID separately in RPC and selects a factory in `DriverRegistry.ets`.

General-purpose driver defects or interface gaps are fixed in ArkDB and delivered through a new verified HAR. Workbench does not restore removed fields through compatibility exports or maintain a second protocol implementation.

## 2. Dependency and upgrade contract

`entry/oh-package.json5` points to `file:../libs/arkdb-mysql-1.1.0.har`. The dependency pin records its package/version, official download URL, upstream source commit, byte length and SHA-256. The single self-contained HAR embeds ArkDB's shared core; no separate core package is installed by Workbench.

`npm run check:arkdb-driver` verifies the pin, dependency path, single application build module, archive digest and package identity. It requires the API-24 HarmonyOS bytecode-HAR contract, normalized OHM URLs, declarations, bytecode and legal notices. Native build commands and the standard Node gate run this check. The production-source fingerprint includes the archive and pin, so an app's source identity changes when its driver changes.

An upgrade replaces the HAR and pin together, updates the dependency and exact unsigned-workflow artifact paths, restores OHPM dependencies and runs the application gate. The generated OHPM lockfile is restored by OHPM, not edited manually. [Contributing](../contributing.md#3-build) documents the commands. Local compilation and deterministic tests do not establish live compatibility or authorize a release.

## 3. Worker and session ownership

The application creates a long-lived Worker and registers its entry in `entry/build-profile.json5`. Socket and protocol work executes there, not in ArkUI callbacks. UI and Worker exchange only flat `@Sendable` DTOs. The Worker reconstructs driver model classes locally; connections, providers, errors and result objects do not cross the thread seam.

`SessionRegistry` owns browser, editor, control and metrics connections. Each connection has a promise queue; independent sessions can progress concurrently without overlapping commands on one connection. Replies carry their originating profile/session/request identity so superseded or detached results are discarded.

## 4. Bounded results

The Worker calls `queryStream()` with `QueryOptions` and a `QueryResultSink`. Row chunks are acknowledged by the UI before the driver continues delivery. Workbench encodes SQL values explicitly, preserving BIGINT, DECIMAL, binary values and SQL NULL rather than relying on JSON's native handling.

The driver bounds streaming and drain work; the application separately bounds retained results. Truncation, cancellation and failed synchronization are not converted into a reusable-session success. The detailed application budgets and retention decisions remain in [SQL editor design](../sql-editor/design.md).

## 5. Transactions and cancellation

`setAutocommit()`, `commit()` and `rollback()` return `DatabaseSessionStatus`. Stream summaries carry authoritative transaction status when known. The UI does not infer transaction completion from a request being sent.

The application supplies the separate control connection used by `DbExecutionController`. `SessionRegistry` binds cancellation to the originating statement and editor-session instance. Completed or replaced work cannot receive a queued cancellation. After dispatch, the editor session is unavailable for reuse until cancellation settles; uncertain control outcomes invalidate it and await cleanup.

These lifecycle checks do not establish live-server cancellation or session-reuse evidence.

## 6. Security and diagnostics

Passwords remain separate arguments to connection creation. Preferences contain non-secret profiles; Asset Store Kit owns credentials. TLS file permissions and URI retention belong to the app, while certificate reads and connection work stay in the Worker.

The application uses the HAR's public `Logger`, `LogLevel` and `LogSink` interface. `AppLogTag.ets` owns `Orcas.Ability`, `Orcas.App`, `Orcas.Store`, `Orcas.Rpc` and `Orcas.Worker`. ArkDB owns its `ArkDB.*` driver tags. Neither passwords, authentication material, SQL nor raw result/metrics payloads belong in logs. See [logging design](../logging/design.md).

## 7. Verification scope

Workbench's Hypium suites consume the actual HAR interface and exercise profile/form mapping, typed errors, RPC, session lifecycle, result codecs, retention and application recovery. Driver implementation tests run in ArkDB; they are not copied into Workbench.

The [connector evidence contract](evidence/README.md) and `npm run check:connector-evidence` validate evidence structure and privacy constraints, not live compatibility. C4/C5/C9/C10 still require the production dialog/RPC/Worker/HAR path on approved physical API-24 devices against operator-verified isolated synthetic servers. Existing blocked rows are not promoted by a successful HAR import.

## 8. Public API (shape)

All imports use `@arkdb/mysql`, never archive-internal paths. `DriverRegistry.ets` is the application's concrete-factory composition root. Callers use `DbDriverFactory`, `DbConnection`, `MetadataProvider`, `ServerMetricsProvider`, `DbExecutionController` and capability flags.

`DbConnection` exposes connect/ping/close, buffered and streamed queries, context changes, transaction operations, connection state, server information and session status. Metadata and execution implementations are obtained through the factory rather than deep imports. See the pinned [package interface](https://github.com/OrcaSQL-Workbench/ArkDB/blob/mysql-v1.1.0/mysql/Index.ets).

### 8.1 Streaming

`QueryResultMeta`, `QueryRowChunk`, `QueryTruncation`, `QueryResultSummary` and `QueryExecutionSummary` are driver-side models. The Worker converts them to bounded application events, retaining result/statement identity and awaiting chunk ACKs.

### 8.2 Session status

`DatabaseSessionStatus` and summary status-known fields distinguish a confirmed transaction state from an unknown outcome. The app preserves that distinction during teardown and recovery.

### 8.3 Execution control

`DbExecutionController.cancel(connectionHandle)` uses an opaque connection handle. Its interruption classifier accepts `ArkDbError`. The host owns control-session lifetime and cancellation ordering.

### 8.4 Diagnostics

`Logger`, `LogLevel`, `LogSink`, `LOG_DOMAIN` and driver `LogTag` are public. Concrete sinks remain internal to the HAR. App tags are supplied as strings through `AppLogTag`; they are not added to the driver's tag class.

## 9. Configuration model

| Driver option | Meaning |
|---|---|
| `host`, `port`, `user` | Endpoint and login |
| `defaultSchema` | Optional initial database |
| `ssl` | `SslMode`, CA/client certificate paths, client key path, TLS versions and cipher suites |
| `connectTimeoutMs` | Total connection-opening deadline |
| `autocommit` | Requested initial autocommit state |

The preserved TLS default is `PREFERRED`, which permits plaintext when TLS is unavailable; verified modes are selected explicitly. `validateIssues()` supplies typed endpoint/TLS issues, including structured rejected TLS versions. `clone()` isolates nested TLS options.

`ConnectionProfileMapper.configFromProfile()` maps only implemented driver options. `profileFromConfig()` combines those options with app-owned ID/name/driver metadata for persistence. `connectionFormIssues()` prepends app-owned name validation using `ConnectionProfileField.Name`, then retains the driver's diagnostics as `ConnectionFormIssue` values. Localization does not parse or modify error text.

### Profile recovery

Profile recovery is fail-closed. `ConnectionStore` admits full-list writes only after a successful load for the application storage directory. A missing Preferences key defaults to `[]`; an explicitly saved empty list is also valid. Access/read failures, a non-string value, invalid JSON, invalid profile fields or missing/duplicate identities fail recovery rather than yielding an empty or partial list. Legacy numeric identities and SSL modes, absent-field defaults and removal of the retired `serverVersion` field remain supported.

The shell retains displayed profiles and shows a persistent recovery error with **Retry recovery**. New/edit/delete admission and persistence remain blocked until recovery succeeds. Failure and retry neither reset nor replace the stored payload.

### Credential save safety

The dialog distinguishes **keep** (`undefined`, unchanged on edit), **replace** (nonempty string) and **remove** (an intentionally cleared password). These are transient arguments, not fields in driver options or the persisted profile. A credential read failure prevents opening an edit dialog with an invented empty password.

`CredentialPersistence.ets` supplies injectable password storage. Existing credentials use `asset.update`, not a remove/add pair. A rejected mutation is followed by a read and restoration when required; an unreadable previous credential prevents mutation.

The lifecycle coordinator serializes saves and writes the non-secret profile only after the credential operation succeeds. Profile persistence failure attempts both profile and credential restoration, even if either restoration fails. Keep-intent saves never read or rewrite credentials. `CredentialSaveError` reports failures using fixed secret-free text; the dialog remains open and does not reconnect.

This is in-process compensation, not a cross-store crash transaction. Previous credentials remain in memory only during the operation; deterministic tests do not establish platform durability across process/device failure.

### Connection deletion recovery

Deletion follows execution, pending-command and transaction authorization before teardown. The coordinator awaits credential removal and the flushed profile-list write before removing the displayed profile. Origin identity is rechecked after asynchronous steps so a stale callback cannot remove a replacement.

Deletion neither reads nor restores passwords. A failed credential removal leaves its state unconfirmed and prevents the profile write. A profile-write failure after credential removal reports that the password was removed and retains **Retry Delete**. Connect, edit and save stay blocked for that profile; unrelated profile operations remain serialized. Retry repeats removal and persistence. Retry state is memory-only and does not promise cross-store crash atomicity.

## 10. Connection lifecycle

The application carries an absolute uptime deadline through TLS-permission activation, Worker queueing and opening. Editor control/data connections share the request budget. Test Connection includes its ping and closes its temporary connection before responding. The RPC watchdog's additional cleanup/delivery allowance is not extra connection time.

Request-specific cancellation closes only that attempt's sessions and control reference, including a Worker success that arrives after the UI watchdog expires. Teardown waits for outstanding execution, commands and transaction decisions in the application's established order. A rejected or uncertain cleanup remains an error.

## 11. Error handling

The public error model is `ArkDbError` / `ArkDbErrorKind`, with network, TLS, authentication, protocol, server, timeout, cancellation and validation categories. `EngineRpcClient` reconstructs this type from explicit kind/code/SQLSTATE/message fields.

Raw server diagnostics may be displayed for the originating operation, but logs use typed metadata and `Logger.errorToken()`. Metrics responses omit raw diagnostics. Cancellation classification remains driver-owned; Workbench determines whether a completed interruption belongs to a user cancellation or statement deadline.

## 12. References

- [ArkDB package guide](https://github.com/OrcaSQL-Workbench/ArkDB/blob/mysql-v1.1.0/mysql/README.md)
- [Pinned dependency](../../release/config/arkdb-driver.json)
- [Protocol extraction provenance](protocol-test-provenance.md)
- [Remaining connector work](../roadmap.md#41-connector)
