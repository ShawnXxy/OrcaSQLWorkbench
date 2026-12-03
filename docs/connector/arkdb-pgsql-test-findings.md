# ArkDB `@arkdb/postgres` Integration Test Findings (Workbench)

| | |
|---|---|
| **Branch** | `feat/test-pgsql-driver` (based on `origin/master` @ `222a860`) |
| **ArkDB branch / candidate** | `driver/pgsql` — `libs/arkdb-postgres-1.0.0-local.har` (`1.0.0`, 282,454 bytes, SHA-256 `57ba4639d31c1b1e2d8da21a7f2aebeddb4befc9fcc2f6dfce5f0a8b0f3be2ff`) |
| **ArkDB checkout head** | `d61d35fd0f3ff5fb38d60c8dd4af3ec6eb3f0a3f` (`sourceClean: true`, includes merged `OrcaSQL-Workbench/ArkDB#107`–`#109`; live API-24 E2E in §3 originally ran against earlier `fa07bb8` build `0b25323f...`) |
| **Date** | 2026-12-02 |

This document records the defects, contract mismatches, ergonomic friction, and remaining live-test gaps found while integrating ArkDB's unreleased `@arkdb/postgres` HAR into OrcaSQL Workbench alongside `@arkdb/mysql@1.1.0`. Use this list as input for upstream ArkDB improvements.

---

## 1. Multi-HAR & Shared Contract Friction

### 1.1 Package-local embedded `@arkdb/core` constructors break cross-HAR `instanceof`
- **Where:** `ArkDB` self-contained HAR packaging (`examples/dual-har-client/README.md`, `pgsql/src/main/ets/pgsql/PostgresConnection.ets:122`, `pgsql/src/main/ets/pgsql/features/metadata/PostgresMetadataSql.ets:96`).
- **Symptom:** Both `@arkdb/mysql` and `@arkdb/postgres` bundle their own copy of `@arkdb/core`. Constructors such as `ArkDbError`, `DatabaseContext`, `QueryOptions`, `ColumnDef`, `QueryResult*`, and metadata classes are package-local. Passing a `DatabaseContext` constructed from `@arkdb/mysql` into `PostgresConnection.changeContext()` or `PostgresMetadataProvider` fails `!(context instanceof DatabaseContext)` and throws a validation error; catching `err instanceof MySqlArkDbError` misses `@arkdb/postgres` errors.
- **Workbench workaround:** Added a ~650-line translation adapter (`entry/src/main/ets/infrastructure/driver/PostgresDriverAdapter.ets`) converting every request, sink event, metadata DTO, and error across the HAR boundary.
- **Suggested upstream fix:** Provide a multi-driver distribution option where `@arkdb/core` is a single shared HAR dependency (or a multi-driver bundle) so multi-engine HarmonyOS apps share one runtime identity for core contracts and errors.

### 1.2 `driverId` naming split (`'pgsql'` vs `'postgresql'`)
- **Where:** `pgsql/src/main/ets/pgsql/driver/PostgresDriverFactory.ets:8` (`driverId = 'pgsql'`), `pgsql/src/main/ets/pgsql/connection/PostgresConnectionLifecycle.ets:815` (`info.driverId = 'pgsql'`), vs package name `@arkdb/postgres` and Workbench's pre-existing `'postgresql'` ID.
- **Suggested upstream fix:** Align canonical driver IDs and document them in `docs/driver-contracts.md` so consumers do not need to remap `'pgsql'` ↔ `'postgresql'`.

### 1.3 `PostgresConnectionConfig` lacks structured field validation (`validateIssues()`)
- **Where:** `pgsql/src/main/ets/pgsql/model/PostgresConnectionConfig.ets:43-77` vs MySQL's `ConnectionConfig.validateIssues()` + `ConnectionConfigField`.
- **Symptom:** MySQL returns `ConnectionValidationIssue[]` with typed `field` enums and `invalidValue`, allowing Workbench to highlight individual form inputs and localize validation messages. `PostgresConnectionConfig` only returns flat `ArkDbError[]` with English strings (including PostgreSQL-specific UTF-16/NUL checks on `user`, `database`, `applicationName`) and no field identifiers.
- **Suggested upstream fix:** Expose a parallel `PostgresConnectionConfigField` + `validateIssues()` API (or a shared core validation issue model) matching MySQL's ergonomics.

### 1.4 Legacy MySQL vs Core 1.1.0 interface divergence
- **Where:** `@arkdb/mysql` `DbDriverFactory` / `DbConnection` / `MySqlValue` vs `@arkdb/postgres` Core 1.1.0 `create(options)` / `connection.features` / `CoreSqlValue`.
- **Impact found during integration:**
  - `MySqlQueryRowChunk` types `rows` as `MySqlValue[][]` (excluding `boolean`), whereas PostgreSQL returns native JS `boolean` for OID `16` (`bool`) via `CoreSqlValue`. Workbench had to migrate its result codec (`ResultCodec`), grid (`ResultGridModel`), export (`ResultExportModel`), and Worker sink (`WorkerCoreQuerySink`) to `CoreSqlValue`.
  - Core `QueryResultSummary` leaves `lastInsertId` and `warningCount` optional (`undefined` in PostgreSQL), whereas MySQL defaults them to `0n` / `0`.
  - MySQL cancellation still uses a legacy separate control connection (`createExecutionController(controlConn)`), while PostgreSQL uses connection-bound `connection.features.cancellation.cancel()` returning `QueryCancellationResult` (`outcome`, `connectionReuse`).
- **Suggested upstream fix:** Keep migrating `@arkdb/mysql` examples/docs toward the unified Core 1.1.0 `connection.features` surface (especially connection-bound cancellation and `CoreQueryResultSink`) so multi-driver apps can drop legacy adapter shims.

### 1.5 SSL mode naming divergence (`VERIFY_FULL` vs `VERIFY_IDENTITY`)
- **Where:** `PostgresSslMode` (`disabled | required | verify_ca | verify_full`, no `preferred`) vs MySQL `SslMode` (`disabled | preferred | required | verify_ca | verify_identity`).
- **Impact:** Workbench maps `VERIFY_IDENTITY` ↔ `VERIFY_FULL` and explicitly blocks `PREFERRED` for PostgreSQL (honoring ArkDB's no-silent-downgrade rule). Documenting the canonical cross-driver SSL mode mapping in `docs/driver-contracts.md` would prevent consumer mistakes.

---

## 2. `@arkdb/postgres` Behavior & API Gaps to Address Upstream

### 2.1 Uncommitted TLS native-error-code patch in local HAR — **Fixed (`OrcaSQL-Workbench/ArkDB#107`)**
- **Where:** `pgsql/src/main/ets/pgsql/transport/PostgresTcpTransport.ets`, `pgsql/src/test/pgsql/transport/PostgresTcpTransport.test.ets`.
- **Detail:** Initial `arkdb-postgres-1.0.0-local.har` (`fa07bb8`) was built with `sourceClean: false` containing uncommitted TLS `connect()` native-error-code deferral changes.
- **Resolution:** Hardened, tested, and merged in `OrcaSQL-Workbench/ArkDB#107` (`da75f9b`), and packaged in the refreshed clean HAR (`d61d35f`, `sourceClean: true`).

### 2.2 `PostgresMetadataProvider.listSchemas('')` rejects empty catalog — **Fixed (`OrcaSQL-Workbench/ArkDB#109`)**
- **Where:** `pgsql/src/main/ets/pgsql/features/metadata/PostgresMetadataProvider.ets:74-80` vs lines `98-100` (`listObjects`) and `135-137` (`listColumns` / `listIndexes` / `listForeignKeys`).
- **Symptom:** `listObjects`, `listColumns`, `listIndexes`, and `listForeignKeys` all allow `context.catalog === ''` and resolve it to the connected database. `listSchemas('')`, however, called `validatePostgresMetadataIdentifier(catalog, ...)` and threw `ArkDbError.validation('PostgreSQL metadata catalog must be a non-empty string.')`.
- **Resolution:** Fixed in `OrcaSQL-Workbench/ArkDB#109` (`d61d35f`) via `validateOptionalPostgresMetadataCatalog(catalog)`, defaulting empty catalog to `connectedCatalog`, and packaged in the refreshed HAR.

### 2.3 `PostgresDriverCapabilities.supportsExplain` is `false`
- **Where:** `pgsql/src/main/ets/pgsql/api/PostgresContracts.ets:9-19`.
- **Detail:** `PostgresDriverCapabilities` does not override `supportsExplain`, leaving it `false` even though PostgreSQL supports `EXPLAIN`.
- **Suggested upstream fix:** Set `supportsExplain = true` (or clarify what contract `supportsExplain` requires).

### 2.4 `ServerMetricsProvider` is not implemented for PostgreSQL
- **Where:** `pgsql/README.md`, `PostgresConnection.ets` (`features.metrics` is `undefined`, `capabilities.supportsServerMetrics = false`).
- **Impact:** Workbench disables the Server Status / Metrics page for PostgreSQL connections.
- **Suggested upstream fix:** If PostgreSQL server metrics are planned for Workbench, design a portable/PostgreSQL metrics provider (`pg_stat_activity`, `pg_stat_database`, `pg_stat_replication`, checkpoints/bgwriter).

### 2.5 `PostgresMetadataProvider.listIndexes` can emit zero-column `IndexInfo`
- **Where:** `pgsql/src/main/ets/pgsql/features/metadata/PostgresMetadataProvider.ets:213`.
- **Detail:** When `ord IS NULL AND key_name IS NULL`, `decodeIndexRows` produces an `IndexInfo` with `columns: []`. Workbench's `MetadataRpcCodec` previously rejected `columns.length === 0` (relaxed during this integration).
- **Suggested upstream fix:** Document explicitly in `core/src/main/ets/metadata/Metadata.ets` / `docs/driver-contracts.md` that `IndexInfo.columns` may be empty for expression/include-only edge cases.

### 2.6 Aborted transaction (`FailedTransaction`) state not surfaced in portable `DatabaseSessionStatus`
- **Where:** `pgsql/src/main/ets/pgsql/command/PostgresTransactionCommand.ets:34-43`, `pgsql/src/main/ets/pgsql/model/PostgresModels.ets:52-63`.
- **Symptom:** After a statement error inside a PostgreSQL `BEGIN` block, the connection enters `PostgresTransactionState.FailedTransaction`, but portable `DatabaseSessionStatus` only exposes `inTransaction: boolean`. If the user clicks **Commit**, `PostgresConnection.commit()` runs `ROLLBACK` on the server (leaving `inTransaction = false`) and then throws `PostgresError(..., '25P02')`. Consumers that only update UI transaction state on resolved `commit()` calls become stuck showing `TX` open.
- **Workbench workaround:** Workbench now reconciles `inTransaction = false` on `25P02` across toolbar commit, tab-close, schema-change, connection-change, and `ProfileContextCoordinator`.
- **Suggested upstream fix:** Consider adding a portable `transactionAborted?: boolean` (or `transactionState`) field to Core `DatabaseSessionStatus` so UIs can clearly show "Transaction aborted (Rollback required)" before the user clicks Commit.

### 2.7 Missing `sourceMapsPath` metadata warning in HAR
- **Where:** Hvigor build output: `WARN: ArkTS:WARN Property 'sourceMapsPath' not found in '@arkdb/postgres'` (also observed on `@arkdb/mysql`).
- **Impact:** Non-blocking compiler warning during consumer HAP builds.

### 2.8 `PostgresConnectionLifecycle.close()` wipes `serverInfo` (breaks post-close `Test Connection` inspection)
- **Where:** `pgsql/src/main/ets/pgsql/connection/PostgresConnectionLifecycle.ets:726-731` (`clearSecretsAndChannel()` calls `commitServerInfo(defaultPostgresServerInfo(), this.serverInfo)`).
- **Symptom (found live on HarmonyOS API 24 emulator):** Unlike `@arkdb/mysql` (which preserves `serverInfo.version`, `tlsActive`, `family`, etc. after `close()`), closing a `PostgresConnection` resets `serverInfo.version = ''`, `serverInfo.tlsActive = false`, `serverInfo.connectionHandle = ''`, and `serverInfo.defaultEncoding = ''`. Any consumer that runs a transient `connect() -> ping() -> close()` probe and reads `connection.serverInfo` afterwards sees an empty server version and `tlsActive = false` even on a TLS 1.3 PostgreSQL 16.16 connection.
- **Workbench fix:** Updated `SessionRegistry.testConnectionRequest()` and `engine.worker.ets` (`handleTest`) to snapshot `serverInfo` and `sessionStatus` immediately after `ping()` before closing the transient connection.
- **Suggested upstream fix:** Clarify `serverInfo` post-close semantics in `docs/driver-contracts.md` and keep non-secret negotiated server identity (`version`, `tlsActive`, `family`, `productName`) consistent with `@arkdb/mysql`, while still zeroing/deleting secrets (`postgresLifecyclePasswords`, `postgresBackendSecrets`).

### 2.9 `SCRAM-SHA-256` PBKDF2 takes ~5.2 seconds per connection on HarmonyOS API 24 emulator — **Fixed (`OrcaSQL-Workbench/ArkDB#108`)**
- **Where:** `pgsql/src/main/ets/pgsql/auth/PostgresAuthCrypto.ets:57-64` (`HarmonyPostgresAuthPlatform.hmacSha256`) and `178-216` (`pbkdf2HmacSha256`).
- **Symptom (measured live on HarmonyOS API 24 `MateBook Pro` emulator against PostgreSQL 16.16 with default `scram_iterations = 4096`):**
  - `21:44:04.567 scram.pbkdf start` → `21:44:09.767 scram.pbkdf complete` (**5.20 s**)
  - `21:44:10.645 scram.pbkdf start` → `21:44:15.866 scram.pbkdf complete` (**5.22 s**)
  - `21:44:16.869 scram.pbkdf start` → `21:44:21.961 scram.pbkdf complete` (**5.09 s**)
- **Root cause:** `pbkdf2HmacSha256` looped `iterations` (4,096) times calling `await invokeHmac(...)`, and each `HarmonyPostgresAuthPlatform.hmacSha256()` call allocated a new `SymKeyGenerator`, `await convertKey()`, `createMac('SHA256')`, `await init()`, `await update()`, and `await doFinal()` — **16,384 async CryptoKit calls per login**.
- **Resolution:** Fixed in `OrcaSQL-Workbench/ArkDB#108` (`7259b20`) via native `cryptoFramework.createKdf('PBKDF2|SHA256')` on `HarmonyPostgresAuthPlatform` (with RFC 6070/7677 KAT tests) and packaged in the refreshed `d61d35f` HAR (`PBKDF2|SHA256` confirmed in `modules.abc`). On-device latency measurement on API 24 remains to be re-run.

### 2.10 Stale `build/pgsql-v1.0.0/arkdb-postgres-1.0.0-local.har` shipped leftover `P30TLS` per-packet `hilog` debug instrumentation — **Fixed (`d61d35f` clean repack)**
- **Where:** Earlier prebuilt `libs/arkdb-postgres-1.0.0-local.har` (`0b25323f...`, `fa07bb8`).
- **Symptom (observed live in `hilog` on HarmonyOS API 24):** Every startup frame, SCRAM step, and TLS send/receive/close logged `hilog.info` under tag `P30TLS`.
- **Resolution:** Replaced with clean-source `d61d35f` repack (`57ba4639...`, `sourceClean: true`); verified `P30TLS` is absent from `package/ets/modules.abc`.

---

## 3. Verification Status & Live-Environment Matrix

### Verified on `feat/test-pgsql-driver`
- Dual-HAR OHPM installation (`@arkdb/mysql@1.1.0` + `@arkdb/postgres@1.0.0-local`) and `check:arkdb-driver` verification.
- Unsigned `entry` HAP (`npm run build:entry`) and `entry@ohosTest` HAP (`npm run build:ohos-test`) compile cleanly with Hvigor.
- All ArkTS Hypium unit tests pass (`npm run test:ohos`), including new PostgreSQL adapter, error-translation, SSL validation, `boolean` codec/grid/export, portable `ColumnDef`, zero-key index, PostgreSQL Object Browser tree, connection-bound cancellation (`Requested` / `NotRunning` / `RequiresSynchronization`), `testConnectionRequest` pre-close snapshot, and `25P02` aborted-commit tests.
- All 44 `tools/sql-editor-web` unit + Playwright tests pass (including `PostgresStatementPlanner` dollar-quoting, nested block comments, identifier `$`, PostgreSQL formatting, and double-quoted completion).
- Architecture, localization (`base`/`zh_Hans`/`en`), theme, signing-secrets, privacy-policy, appgallery-icon, and test-layout checks all pass.
- **Live HarmonyOS API 24 emulator E2E against Docker PostgreSQL 16.16 (`postgres:16.16-alpine`, `scram-sha-256`, TLS enabled with custom CA + SAN `IP:127.0.0.1, DNS:localhost`):**
  - Executed through the real `EngineRpcClient` → `engine.worker.ets` → `PostgresDriverAdapter` → `@arkdb/postgres` HAR stack over `hdc rport tcp:5432 tcp:5432` on `MateBook Pro` (API 24 2in1):
    1. **Connection, TLS & Auth:** `DISABLED`, `REQUIRED`, `VERIFY_CA` (custom CA PEM), `VERIFY_IDENTITY` / `VERIFY_FULL` (both IP `127.0.0.1` and DNS `localhost`), untrusted CA rejection (`tlsv1 alert unknown ca`), `PREFERRED` client rejection, bad password (`scram-sha-256` failure), and missing database (`3D000`) — all passed, with `serverProduct = 'PostgreSQL'`, `serverVersion = '16.16'`, and accurate `tlsActive` after the §2.8 Workbench snapshot fix.
    2. **Object Browser Metadata:** `listDatabases` (schemas: `public`, `sales`, `empty_schema`, `pg_catalog`, `information_schema`), `listObjects` (`tables`, `views` + `MATERIALIZED VIEW`, `routines` `FUNCTION`/`PROCEDURE`, `triggers`, and `events` returning `Unsupported`), `listColumns`, `listIndexes` (primary, composite unique, and expression index), and `listForeignKeys` — all passed.
    3. **SQL Streaming, Types, Schema Switch & Export:** Initial `search_path = 'sales'` on open, `bool` (`true`/`false`/`NULL`) + `int8` (`BigInt`) + `numeric` + `bytea` (`0xdeadbeef`) + `uuid`, CSV/JSON export, `changeSchema('public')`, `setAutocommit` returning `Unsupported` without damaging session, bounded `maxRows = 5` truncation, and dollar-quoted `DO $$ ... $$;` — all passed.
    4. **Transactions, `25P02`, Cancellation, Timeout & Metrics:** `BEGIN` / `INSERT` / `ROLLBACK` / `COMMIT`, aborted-transaction `COMMIT` returning `25P02` and clearing `inTransaction`, live `CancelRequest` canceling `SELECT pg_sleep(30)` on PostgreSQL 16.16 (`ERROR: canceling statement due to user request`) with reusable session afterward, `statementTimeoutMs` canceling `SELECT pg_sleep(30)`, and `ServerMetrics` rejection (`Unsupported`) — all passed.
  - Existing on-device regression suites (`SqlEditorWorkspaceDevice` 5/5, `SqlEditorLargeGridDevice` 1/1) also passed on `MateBook Pro` (API 24).

### Remaining Manual / Upstream Checks Before Production Promotion
1. **Live API-24 re-verification of refreshed `d61d35f` HAR:** Re-run on-device PostgreSQL E2E to confirm real HarmonyOS API-24 `cryptoFramework.createKdf('PBKDF2|SHA256')` execution and sub-second SCRAM login (`OrcaSQL-Workbench/ArkDB#108`) plus TLS native error-code preservation (`OrcaSQL-Workbench/ArkDB#107`).
2. **Interactive UI visual walkthrough:** Verify `ConnectionDialog`, Object Browser tree icons, CodeMirror PostgreSQL syntax highlighting/formatting/completion, and toolbar Commit/Rollback UX visually inside an unlocked interactive emulator/device session.
3. **Legacy `MD5` auth & hostname mismatch negative test:** Confirm `MD5` auth compatibility (if needed) and `VERIFY_FULL` hostname-mismatch rejection against a mismatched CN/SAN cert.
4. **Official ArkDB release HAR pin:** Replace the `local` channel HAR pin with an official published `@arkdb/postgres` release HAR before merging to `master`.
