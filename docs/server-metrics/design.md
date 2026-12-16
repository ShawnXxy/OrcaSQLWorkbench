# Server Metrics — Design

| | |
|---|---|
| **Area** | Read-only server monitoring |
| **Code boundary** | External ArkDB HAR for MySQL statements and mapping; `entry/` for Worker RPC, state, and ArkUI |
| **Status** | In progress for MySQL v1: MySQL 5.7/8.x/9.x source selection is implemented; live compatibility evidence remains pending; MariaDB metrics are unsupported |
| **Scope** | MySQL v1 connections and processes, InnoDB, query activity, and replication status |
| **Last updated** | 2026-08-31 |

Server metrics read server state without changing server state. The feature opens one dedicated metrics session for an active profile, holds at most the current and preceding samples in memory, and neither logs nor persists metric values, process data, source rows, or metric SQL.

The [MySQL v1 acceptance contract](../release/mysql-v1-acceptance.md) requires live metrics evidence for every candidate MySQL version family. MariaDB compatibility is experimental at the product level, but MariaDB server metrics are explicitly unsupported.

The MySQL adapter uses only fixed read-only statements. No profile field, UI value, or server value selects a statement fragment. Implementation SQL is owned by ArkDB; no Workbench Worker, RPC, state, or UI file contains MySQL SQL. Driver-internal `core/` and `mysql/` paths in this document refer to ArkDB's `mysql` module, not local application sources.

## 1. Product contract

### 1.1 Operations and category results

`ServerMetricsProvider` exposes these operations:

| Operation | Category | Result |
|---|---|---|
| `readOverview()` | Connections and threads | `ServerMetricsCategory<ServerOverviewSnapshot>` |
| `listProcesses(limit)` | Processes | `ServerMetricsCategory<ServerProcessSnapshot>` |
| `readInnoDb()` | InnoDB | `ServerMetricsCategory<InnoDbSnapshot>` |
| `readQueryActivity()` | Query activity | `ServerMetricsCategory<QueryActivitySnapshot>` |
| `readReplication()` | Replication | `ServerMetricsCategory<ReplicationSnapshot>` |

Each provider category result and successful category RPC payload has this exact contract:

| Field | Type | Nullability and rule |
|---|---|---|
| `availability` | `available \| unsupported \| disabled \| permission-denied \| empty` | Non-null |
| `sampledAtUptimeMs` | `number \| null` | A non-negative safe integer when a source response maps successfully; otherwise `null` |
| `data` | Category snapshot `\| null` | Non-null only for `available` and `empty` |
| `errorKind` | `string \| null` | Typed local error kind; no server error message |
| `errorCode` | `number \| null` | Safe integer server error code when present |
| `errorSqlState` | `string \| null` | Five-character SQLSTATE when present |

`errorKind`, `errorCode`, and `errorSqlState` are all `null` for `available` and `empty`. No category result carries raw server errors, statement text, source host names, user names, database names, process identifiers, or replication configuration values.

`ServerMetricsCategoryPresentation` is an application-only view-model type. It repeats the five provider availability values and adds `unexpected-failure` for a rejected metrics RPC. It is not a provider result and is never encoded in `dataJson`. Its data is `null`; it retains only the rejected error kind, code, and SQLSTATE, never an error message.

`sampledAtUptimeMs` comes from the Worker monotonic uptime clock after the source response has mapped. It is not wall-clock time. The UI records a separate local completion time for its “Last refreshed” label.

### 1.2 Numeric values and rates

`MetricGauge` and `MetricCounter` are core/provider/RPC snapshot types. Each contains one required field, `value: bigint`. They contain no rate field.

`MetricCounterPresentation` is an application/view-model type derived after decoding two compatible `MetricCounter` samples:

| Field | Type | Rule |
|---|---|---|
| `value` | `bigint` | Exact current source value |
| `ratePerSecond` | `number \| null` | Finite, non-negative display rate |
| `rateState` | `initial \| available \| counter-decreased \| invalid-interval \| non-finite` | Explains the rate nullability |

Gauges have no presentation rate. Counter totals remain exact; rates are display calculations and do not represent exact integer totals.

The view model compares the same counter from two successful samples for the same profile and category. It uses `sampledAtUptimeMs`, not wall-clock time. When the later timestamp is greater and the later total is at least the earlier total, `ratePerSecond` is `Number(later - earlier) / ((laterTime - earlierTime) / 1000)` and `rateState` is `available`. The first usable sample has `rateState: initial` and `ratePerSecond: null`. A non-increasing timestamp has `invalid-interval`; a decreased counter has `counter-decreased`; and a non-finite or negative calculated rate has `non-finite`. Those states have `ratePerSecond: null`. A decreased counter can result from reset or wrap, but the presentation type does not identify either cause. The next compatible increasing pair establishes a rate again. MySQL documents that status-variable values can reset through server lifecycle and status-reset operations: <https://docs.oracle.com/cd/E17952_01/mysql-8.4-en/performance-schema-status-variable-tables.html>.

All non-negative server integer values parse as `bigint` in the core. The Worker JSON codec represents every `bigint` as a canonical unsigned decimal string in the inclusive range `0` through `18446744073709551615`; it rejects leading zeroes except for `0`, signs, fractions, exponents, values longer than 20 digits, and values above that maximum. JSON never carries a counter as a JavaScript `number`.

## 2. Snapshot fields and source inventory

### 2.1 Connections and threads

`ServerOverviewSnapshot` contains these required fields:

| Field | Source variable | Kind | Unit | Meaning |
|---|---|---|---|---|
| `threadsConnected` | `Threads_connected` | Gauge | connections | Current connected client threads |
| `threadsRunning` | `Threads_running` | Gauge | threads | Current non-sleeping threads |
| `connectionAttempts` | `Connections` | Counter | attempts | Successful and unsuccessful connection attempts |
| `abortedConnectionAttempts` | `Aborted_connects` | Counter | attempts | Failed connection attempts |
| `maxUsedConnections` | `Max_used_connections` | Gauge | connections | High-water connected-client count since the current status epoch |

The fixed source statement is:

```sql
SELECT VARIABLE_NAME, VARIABLE_VALUE
FROM performance_schema.global_status
WHERE VARIABLE_NAME IN (
  'Aborted_connects',
  'Connections',
  'Max_used_connections',
  'Threads_connected',
  'Threads_running'
)
```

`VARIABLE_NAME` and `VARIABLE_VALUE` are required for every requested row. A missing row or `NULL` value is `unsupported`, not zero. A non-decimal or negative value is an `ArkDbErrorKind.Protocol` rejection. `Threads_connected`, `Threads_running`, and `Max_used_connections` are gauges; no rate is calculated for them.

The documented global status table is available in the MySQL 5.7 and 8.4 manuals: <https://docs.oracle.com/cd/E17952_01/mysql-5.7-en/performance-schema-status-variable-tables.html> and <https://docs.oracle.com/cd/E17952_01/mysql-8.4-en/performance-schema-status-variable-tables.html>. The status-variable definitions are source-level evidence for the listed units and meanings: <https://docs.oracle.com/cd/E17952_01/mysql-5.7-en/server-status-variables.html> and <https://docs.oracle.com/cd/E17952_01/mysql-8.4-en/server-status-variables.html>.

The source requires access to `performance_schema.global_status`. A server access denial maps to `permission-denied`. `SHOW STATUS` is documented as requiring only a server connection, but it is not a fallback statement in this adapter: <https://docs.oracle.com/cd/E17952_01/mysql-8.4-en/show-status.html>.

### 2.2 Process activity

`ServerProcessInfo` contains only:

| Field | Type | Nullability | Unit |
|---|---|---|---|
| `command` | `string` | Non-null, 1–64 UTF-8 bytes | — |
| `state` | `string \| null` | `null` stays `null`; non-null values are 0–512 UTF-8 bytes | — |
| `durationSeconds` | `number` | Non-negative safe integer | seconds |

The fixed source statement is:

```sql
SELECT COMMAND, STATE, TIME
FROM INFORMATION_SCHEMA.PROCESSLIST
ORDER BY TIME DESC, COMMAND ASC, STATE ASC
LIMIT 101
```

`ServerProcessSnapshot` contains `rows: ServerProcessInfo[]` and `truncated: boolean`. `listProcesses(limit)` accepts only a safe integer from `1` through `100`; the initial UI choice is `100`. The statement always fetches at most `101` ordered source rows. The mapper emits exactly the first `limit` rows and sets `truncated` exactly when the source contains more than `limit` rows. For example, a source result of `101` rows is truncated for every accepted limit, while a source result of `limit` rows is not. A zero-row result is `empty` with `rows: []` and `truncated: false`.

The statement selects no SQL text, users, hosts, database names, or server process identifiers. Those fields do not exist in `ServerProcessInfo`, the core snapshot, the RPC payload, the view model, or the UI. There is no process filter, process action, process drill-down, or SQL-text display. The table order is source order: descending duration, then ascending command and state.

The MySQL process-list reference defines `Command`, `State`, and `Time`, including `Time` in seconds: <https://docs.oracle.com/cd/E17952_01/mysql-5.7-en/show-processlist.html> and <https://docs.oracle.com/cd/E17952_01/mysql-8.4-en/show-processlist.html>. `PROCESS` permits visibility of all threads; without it, MySQL limits visibility to the connected account’s threads. A successful account-scoped result remains `available`; the adapter does not infer a system-wide view or label the unknown omitted rows as zero.

### 2.3 InnoDB

`InnoDbSnapshot` contains the following required fields:

| Field | Source variable | Kind | Unit |
|---|---|---|---|
| `bufferPoolPagesTotal` | `Innodb_buffer_pool_pages_total` | Gauge | pages |
| `bufferPoolPagesFree` | `Innodb_buffer_pool_pages_free` | Gauge | pages |
| `bufferPoolPagesData` | `Innodb_buffer_pool_pages_data` | Gauge | pages |
| `bufferPoolPagesDirty` | `Innodb_buffer_pool_pages_dirty` | Gauge | pages |
| `bufferPoolReadRequests` | `Innodb_buffer_pool_read_requests` | Counter | read requests |
| `bufferPoolReads` | `Innodb_buffer_pool_reads` | Counter | reads |
| `bufferPoolWriteRequests` | `Innodb_buffer_pool_write_requests` | Counter | write requests |
| `bufferPoolPagesFlushed` | `Innodb_buffer_pool_pages_flushed` | Counter | pages |
| `rowsRead` | `Innodb_rows_read` | Counter | rows |
| `rowsInserted` | `Innodb_rows_inserted` | Counter | rows |
| `rowsUpdated` | `Innodb_rows_updated` | Counter | rows |
| `rowsDeleted` | `Innodb_rows_deleted` | Counter | rows |

The fixed source statement is:

```sql
SELECT VARIABLE_NAME, VARIABLE_VALUE
FROM performance_schema.global_status
WHERE VARIABLE_NAME IN (
  'Innodb_buffer_pool_pages_data',
  'Innodb_buffer_pool_pages_dirty',
  'Innodb_buffer_pool_pages_flushed',
  'Innodb_buffer_pool_pages_free',
  'Innodb_buffer_pool_pages_total',
  'Innodb_buffer_pool_read_requests',
  'Innodb_buffer_pool_reads',
  'Innodb_buffer_pool_write_requests',
  'Innodb_rows_deleted',
  'Innodb_rows_inserted',
  'Innodb_rows_read',
  'Innodb_rows_updated'
)
```

Every listed status row and value is required. Missing or `NULL` values are `unsupported`; malformed values reject with `ArkDbErrorKind.Protocol`. Page values remain pages. The feature does not convert them to bytes because this contract contains no buffer-pool page-size source. The four `Innodb_rows_*` values are operation counters; the buffer-pool request, read, write, and flushed values are counters with the units shown above. The MySQL status-variable and global-status references are: <https://docs.oracle.com/cd/E17952_01/mysql-5.7-en/server-status-variables.html>, <https://docs.oracle.com/cd/E17952_01/mysql-8.4-en/server-status-variables.html>, and <https://docs.oracle.com/cd/E17952_01/mysql-8.4-en/performance-schema-status-variable-tables.html>.

The privilege and availability rules are the same as the connections category.

### 2.4 Query activity

`QueryActivitySnapshot` contains these required counters:

| Field | Source variable | Unit | Meaning |
|---|---|---|---|
| `questions` | `Questions` | statements | Client statements executed by the server |
| `queries` | `Queries` | statements | Statements executed by the server, including stored-program statements |
| `slowQueries` | `Slow_queries` | queries | Queries exceeding the server slow-query threshold |

The fixed source statement is:

```sql
SELECT VARIABLE_NAME, VARIABLE_VALUE
FROM performance_schema.global_status
WHERE VARIABLE_NAME IN ('Queries', 'Questions', 'Slow_queries')
```

All three values are required, non-null, non-negative counters. A missing or `NULL` row is `unsupported`; a malformed value rejects with `ArkDbErrorKind.Protocol`. `slowQueries` is a count, not a duration, percentage, or log record. The feature does not display query text, query digests, or individual slow-query records.

The source-level definitions are in the MySQL status-variable manuals: <https://docs.oracle.com/cd/E17952_01/mysql-5.7-en/server-status-variables.html> and <https://docs.oracle.com/cd/E17952_01/mysql-8.4-en/server-status-variables.html>. The global-status table reference states that `Com_*` statement counters are not collected there; this design does not use `Com_*` variables: <https://docs.oracle.com/cd/E17952_01/mysql-8.4-en/performance-schema-status-variable-tables.html>.

The privilege and availability rules are the same as the connections category.

### 2.5 Replication

`ReplicationChannelInfo` contains only:

| Field | Type | Nullability | Unit |
|---|---|---|---|
| `channelName` | `string` | Non-null, 0–128 UTF-8 bytes; empty denotes the default channel | — |
| `ioRunning` | `yes \| no \| connecting \| unknown` | Non-null | — |
| `sqlRunning` | `yes \| no \| unknown` | Non-null | — |
| `secondsBehindSource` | `bigint \| null` | `null` remains unknown or undefined | seconds |

`ReplicationSnapshot` contains `channels: ReplicationChannelInfo[]` and `truncated: boolean`. It contains no source host, source user, source port, log file, replication filter, error text, position, GTID, or server identifier.

The selected fixed statement depends only on the detected MySQL version:

| MySQL version | Statement | Source fields |
|---|---|---|
| `5.7.x` and `8.0.0`–`8.0.21` | `SHOW SLAVE STATUS` | `Channel_Name`, `Slave_IO_Running`, `Slave_SQL_Running`, `Seconds_Behind_Master` |
| `8.0.22` and later `8.x`, and `9.x` | `SHOW REPLICA STATUS` | `Channel_Name`, `Replica_IO_Running`, `Replica_SQL_Running`, `Seconds_Behind_Source` |

The mapper resolves fields by ASCII-case-insensitive source column name, never result-column position. It requires the canonical `channel_name` label for the selected `Channel_Name` field and rejects an absent or different label. This recognizes the `Channel_name` spelling used in the MySQL 5.7 manual. It streams at most 17 source rows, emits at most 16 channels, and sets `truncated: true` when a 17th row exists. A valid zero-row result is `empty` with `channels: []` and `truncated: false`.

`Yes`, `No`, and `Connecting` map to the stated I/O values. `Yes` and `No` map to the stated SQL values. Any other non-null source value maps to `unknown`; a missing required source column is `unsupported`. `Seconds_Behind_Master` and `Seconds_Behind_Source` remain `null` when the server returns `NULL`; null never becomes zero.

`SHOW SLAVE STATUS` and `SHOW REPLICA STATUS` require `REPLICATION CLIENT`. An authorization failure maps to `permission-denied`. The MySQL 5.7 and 8.4 references describe the source fields, I/O-state values, and nullable lag value: <https://docs.oracle.com/cd/E17952_01/mysql-5.7-en/show-slave-status.html> and <https://docs.oracle.com/cd/E17952_01/mysql-8.4-en/show-replica-status.html>.

### 2.6 Product and version selection

Source selection is fail-closed. It accepts a server only when `ServerInfo.family` is exactly `ServerFamily.MySQL` and `ServerInfo.version` matches this ASCII grammar:

```text
^(?:5\.7|[89]\.(?:0|[1-9][0-9]*))\.(?:0|[1-9][0-9]*)(?:-[0-9A-Za-z]+(?:[._+~-][0-9A-Za-z]+)*)?$
```

The optional suffix starts with `-`, contains one or more ASCII alphanumeric segments, and permits only `.`, `_`, `+`, `~`, and `-` between segments. Whitespace, missing patch numbers, extra components, and every other suffix are unsupported. The parser reads numeric components only after the grammar accepts the complete version string.

`5.7.<patch>` and `8.0.<patch>` through `8.0.21` select `SHOW SLAVE STATUS`. `8.0.<patch>` from `8.0.22` and every accepted `8.<minor>.<patch>` with `minor >= 1` select `SHOW REPLICA STATUS`; every accepted `9.<minor>.<patch>` also selects `SHOW REPLICA STATUS`. No other major/minor combination selects a source. MySQL documents the `SHOW SLAVE STATUS` deprecation from 8.0.22: <https://docs.oracle.com/cd/E17952_01/mysql-8.0-en/show-slave-status.html>.

The grammar accepts the MySQL 5.7, 8.0, 8.4, and 9.x candidate families required by the release acceptance matrix. Deterministic tests establish strict source selection and mapping only; live compatibility remains blocked and is tracked by [roadmap M4](../roadmap.md#m4).

### 2.7 MariaDB documentation and adapter state

MariaDB documents status variables through `SHOW STATUS` and `INFORMATION_SCHEMA.GLOBAL_STATUS` / `SESSION_STATUS`: <https://mariadb.com/docs/server/server-management/variables-and-modes/server-status-variables>. It documents `PROCESS`-scoped process visibility: <https://mariadb.com/docs/server/reference/sql-statements/administrative-sql-statements/show/show-processlist>, and its replication status documentation identifies distinct privilege and column-order behavior: <https://mariadb.com/docs/server/reference/sql-statements/administrative-sql-statements/show/show-replica-status>.

Those sources are source-level evidence only. MariaDB is an explicit `unsupported` runtime state for every category in this adapter. The adapter issues no MariaDB metrics statement. This design does not claim MariaDB compatibility.

## 3. Availability, freshness, and sampling

### 3.1 Provider source classification

| State | Meaning |
|---|---|
| `available` | A fixed selected source returned and mapped valid data. |
| `unsupported` | The detected family/version has no selected source, a required source table, column, or status variable is absent, or the detected product is MariaDB. |
| `disabled` | `SHOW VARIABLES LIKE 'performance_schema'` reports `OFF` before a `performance_schema.global_status` read. It applies only to the three global-status categories. |
| `permission-denied` | The source returns an authorization failure. |
| `empty` | A valid process or replication source returns zero rows. |

The provider returns `unsupported` with `errorKind: unsupported-product` for a rejected family or version and `errorKind: unsupported-source` for a missing source row, column, or variable. Both have `errorCode: null` and `errorSqlState: null`. A `disabled` result has `errorKind: performance-schema-disabled` and null code and SQLSTATE. These are the only local non-null category error kinds.

The performance-schema probe is a fixed read-only statement:

```sql
SHOW VARIABLES LIKE 'performance_schema'
```

A zero-row probe returns `unsupported` with `errorKind: unsupported-source`; a malformed probe rejects with `ArkDbErrorKind.Protocol`. Neither condition is assumed to mean `OFF`. Process and replication reads remain independent of an unavailable or disabled `performance_schema`.

The following server errors are the complete mappings for source classifications:

| Server error | SQLSTATE | Provider result |
|---|---|---|
| `ER_TABLEACCESS_DENIED_ERROR` (`1142`) | `42000` | `permission-denied`, `errorKind: server` |
| `ER_COLUMNACCESS_DENIED_ERROR` (`1143`) | `42000` | `permission-denied`, `errorKind: server` |
| `ER_SPECIFIC_ACCESS_DENIED_ERROR` (`1227`) | `42000` | `permission-denied`, `errorKind: server` |
| `ER_NO_SUCH_TABLE` (`1146`) | `42S02` | `unsupported`, `errorKind: server` |
| `ER_BAD_FIELD_ERROR` (`1054`) | `42S22` | `unsupported`, `errorKind: server` |

The mapped server code and SQLSTATE are retained in the category result. MySQL lists these codes and SQLSTATEs in its server-error references: <https://docs.oracle.com/cd/E17952_01/mysql-errors-5.7-en/server-error-reference.html> and <https://docs.oracle.com/cd/E17952_01/mysql-errors-8.4-en/server-error-reference.html>.

Malformed source values, an oversized source field or result, an invalid provider result, every unmapped server error, and every network, TLS, authentication, protocol, timeout, cancellation, or validation error reject the provider operation. The Worker sends a metrics response with `ok: false`; `EngineRpcClient` rejects its typed promise after decoding that response. The Worker retains the original `ArkDbErrorKind`, server code, and SQLSTATE when available. Metrics responses never carry the raw error message.

`ServerMetricsCategoryPresentation` converts a rejected read into its local `unexpected-failure` state. It preserves the classified kind, code, and SQLSTATE. A read rejection of kind `network`, `tls`, `auth`, `protocol`, `timeout`, or `cancelled` is fatal: it starts the non-queued close in §5 and immediately transitions the page to `disconnected`. An unmapped `server` error becomes `unexpected-failure` and leaves the page connected only while the metrics connection reports `Ready`; any other connection state transitions it to `disconnected`. `validation` errors reject before a provider operation and do not alter an already-ready metrics session.

No missing, `NULL`, malformed, inaccessible, stale, truncated, or failed metric becomes zero. The UI renders the category state and keeps the last successful value labelled stale when applicable.

### 3.2 Aggregate state

The view model has `idle`, `loading`, `ready`, `partial`, `error`, and `disconnected` states. It also has `fresh` and `stale` freshness.

| View state | Condition |
|---|---|
| `idle` | No refresh has started for the current profile and metrics session. |
| `loading` | A current refresh is active and no compatible snapshot exists. |
| `ready` | A refresh completed without an unexpected category failure or truncation. Categories may each show `available`, `empty`, `unsupported`, `disabled`, or `permission-denied`. |
| `partial` | At least one category result is usable and another category has `unexpected-failure`, or a process or replication result is truncated. |
| `error` | No usable category result exists and at least one category has `unexpected-failure`. |
| `disconnected` | The metrics session is absent, closed, or has a fatal read rejection. |

A successful snapshot is `fresh` through 15,000 ms after its UI completion time. It is `stale` after that cutoff. `stale` is visible beside each retained value and its completion time; it does not erase the value or alter its category availability.

Each refresh has a monotonically increasing generation. A response applies only when its generation, profile ID, metrics session ID, and live view-model instance match the current request. A response arriving after the 10,000-ms RPC deadline, after `dispose()`, or for a superseded generation is discarded. It neither updates the UI nor replaces the preceding sample.

### 3.3 Refresh dispatch and polling

The page starts in manual-refresh mode. **Refresh** starts one refresh. **Refresh every 5 seconds** starts an immediate refresh and then polls every 5,000 ms. The control changes to **Pause** while polling is active; **Pause** cancels the timer and preserves the current in-memory snapshot. Manual refresh remains available while polling is paused.

`MIN_METRICS_POLL_INTERVAL_MS` and `MAX_METRICS_POLL_INTERVAL_MS` are both `5,000`. No custom polling interval exists. A refresh dispatches and awaits category RPCs in this exact order: `readServerOverview`, `listServerProcesses`, `readInnoDbMetrics`, `readQueryActivity`, and `readReplicationStatus`. A mapped category result records its state and the next operation starts. A rejected non-fatal operation records `unexpected-failure` and the next operation starts. A fatal operation starts the non-queued close and ends the refresh; no later category operation is dispatched. A polling tick during an active refresh is skipped. A manual refresh during an active refresh creates one replacement generation; repeated manual actions replace that one pending generation. The replacement begins only after the active refresh has settled or its non-queued close has been requested, so it never adds a data operation to the active metrics queue.

The view model retains only the latest and immediately preceding successful sample per category for rate calculation. It retains no history after disposal, profile change, session close, app shutdown, or Worker failure. It writes no metric state to Preferences, private files, logs, or any other store.

## 4. Bounds and RPC

| Constant | Value | Enforcement |
|---|---:|---|
| `MAX_METRICS_PROCESS_ROWS` | 100 | Process payload and UI rows |
| Process source row limit | 101 | Fixed SQL `LIMIT`; detects truncation |
| `MAX_METRICS_REPLICATION_CHANNELS` | 16 | Replication payload and UI rows |
| Replication source row limit | 17 | Stream limit; detects truncation |
| `MAX_METRICS_JSON_BYTES` | 131,072 (128 KiB) | UTF-8 `dataJson` bytes before Worker send and before UI decode |
| `MAX_METRICS_RPC_REQUEST_BYTES` | 32,768 (32 KiB) | UTF-8 bytes of the complete serialized request envelope before Worker dispatch |
| `MAX_METRICS_RPC_RESPONSE_BYTES` | 139,264 (136 KiB) | UTF-8 bytes of the complete serialized response envelope before Worker send and before UI decode |
| `MAX_METRICS_PROFILE_ID_UTF8_BYTES` | 120 | Profile ID; derived session ID remains within 128 UTF-8 bytes |
| `MAX_METRICS_SESSION_ID_UTF8_BYTES` | 128 | `metrics:<profileId>` identity |
| `MAX_PROCESS_COMMAND_UTF8_BYTES` | 64 | Provider and codec |
| `MAX_PROCESS_STATE_UTF8_BYTES` | 512 | Provider and codec |
| `MAX_REPLICATION_CHANNEL_NAME_UTF8_BYTES` | 128 | Provider and codec |
| Global-status source rows | 13 | Provider stream limit; the largest selected list has 12 rows |
| Global-status source bytes | 16,384 (16 KiB) | Provider stream limit |
| Process and replication source bytes | 131,072 (128 KiB) | Provider stream limit |
| `METRICS_RPC_DEADLINE_MS` | 10,000 | Every metrics open, close, and read RPC, including queue wait for data operations |
| `STALE_SNAPSHOT_AGE_MS` | 15,000 | UI freshness |

Every metrics message is rejected when its complete serialized UTF-8 envelope exceeds its operation limit; the `dataJson` limit does not replace the response-envelope limit. Request and response decoders validate their complete envelope before reading or creating any metric object.

All metrics operations require `messageType: request`, protocol `version: 1`, an ID in the positive safe-integer range, `profileId` from 1 through 120 UTF-8 bytes, `sessionId` exactly equal to `metrics:<profileId>`, and `sessionKind: metrics`. `connId` equals `sessionId`. The response echoes the request ID, operation, profile ID, session ID, and session kind exactly. A response with a mismatched identity is a protocol rejection and is not delivered to state.

`openMetricsSession` alone carries the existing flat connection fields: `host`, `port`, `user`, `password`, `database`, `sslMode`, `sslCaCertPath`, `sslClientCertPath`, `sslClientKeyPath`, `sslTlsVersions`, `sslCipherSuites`, `connectTimeoutMs`, `charset`, `autocommit`, and `driverId`. The password is retrieved from Asset Store immediately before this request, is not part of `ConnectionConfig`, and is not sent in any subsequent metrics request or response. The Worker reconstructs the existing `ConnectionConfig` and applies `ConnectionConfig.validate()` unchanged before connecting, including its host, port, user, timeout, client-certificate/key, and TLS-version checks. Metrics envelope validation adds limits; it does not replace or relax connection validation. The open response may contain `serverProduct` and `serverVersion`, each 1–128 UTF-8 bytes, and `serverFamily` only as `MySQL`, `MariaDB`, `PostgreSQL`, or `Unknown`. It contains no `dataJson`.

`closeMetricsSession` carries only identity fields. Every read carries only identity fields; the process read also carries `metricsLimit` as a safe integer from `1` through `100`. `metricsLimit` is `0` for all other metrics operations. The request contains no SQL, filter, identifier, process ID, server-derived value, or `dataJson`. Every unrelated request field retains its generalized envelope default and a non-default unrelated field is rejected as a validation error.

The exact operation names are:

```text
openMetricsSession
closeMetricsSession
readServerOverview
listServerProcesses
readInnoDbMetrics
readQueryActivity
readReplicationStatus
```

The initial process request carries `metricsLimit: 100`. The Worker rejects values outside `1` through `100` before it creates query options. The value controls only the mapper row budget; it never interpolates into SQL.

Every category `dataJson` is UTF-8 JSON with this base shape:

| Field | Type |
|---|---|
| `version` | Number, exactly `1` |
| `profileId` | String, 1–120 UTF-8 bytes |
| `sessionId` | String, 1–128 UTF-8 bytes |
| `category` | `overview \| processes \| innodb \| query-activity \| replication` |
| `availability` | `available \| unsupported \| disabled \| permission-denied \| empty` |
| `sampledAtUptimeMs` | Non-negative safe integer or `null` |
| `errorKind` | `unsupported-product \| unsupported-source \| performance-schema-disabled \| server \| null` |
| `errorCode` | Safe integer or `null` |
| `errorSqlState` | Five-character string or `null` |
| `data` | Category object or `null` |

Category objects use the field names in §2. Every gauge and counter `value` is a canonical decimal string. No RPC category object carries `ratePerSecond` or `rateState`. Process rows contain only `command`, `state`, and `durationSeconds`; replication rows contain only the four fields in §2.5.

For a successful read, `ok` is true, `dataJson` has the shape above, and every error response field is its empty or default value. For a rejected read or open, `ok` is false, `dataJson` is empty, `errorKind` is one of `network`, `tls`, `auth`, `protocol`, `server`, `timeout`, `cancelled`, or `validation`, `errorCode` is a safe integer or `0` when absent, `errorSqlState` is a five-character string or empty when absent, and `errorMessage` is empty. A successful close has empty `dataJson` and default server, capability, session-status, and error fields. No metrics response contains connection configuration, a password, SQL, or raw error text.

The codec rejects unknown versions, operations, categories, availability states, error kinds, extra process or channel rows, oversized fields or envelopes, missing or mismatched identity fields, non-canonical decimals, negative timestamps, and negative durations. It checks that payload `profileId` and `sessionId` equal the response envelope before state receives the result.

Metrics use one response per operation. They do not use result events, chunk acknowledgements, or unbounded buffers. The provider streams bounded source rows and drains or closes a source result within the existing query synchronization rules.

## 5. Dedicated metrics-session lifecycle

`SessionRegistry` adds the `metrics` session kind and derives its stable ID as `metrics:<profileId>`. One profile has at most one metrics session. It has a separate `SessionQueue`, `DbConnection`, and `ServerMetricsProvider`; it never borrows the browser, editor, or control connection. The metrics queue serializes open and data operations on that socket, while browser, editor, and control sessions remain independently queued.

An open registers its record in an `opening` state before its `DbConnection.connect()` is attached to the metrics queue. It changes to `ready` only when the connection succeeds and the same record remains registered. If a direct close removed it while opening, the open closes its candidate connection and rejects as cancelled. This makes a direct close effective even when an open or a data operation has not yet reached the queue head.

`closeMetricsSession` is a non-queued, idempotent operation. It resolves the record by the exact profile and derived metrics session ID, removes that record before closing, and calls `DbConnection.close()` directly rather than through `SessionQueue`. Repeated close requests for the same identity succeed after the first request removes the record. A data operation already holding the connection completes by resolving or rejecting; a close during a query closes the active socket so that the in-flight operation rejects. A queued operation that has not started then rejects because its record is absent. The queue tail always settles before a later open for the same derived ID can connect.

| Event | Required behavior |
|---|---|
| Open Server Status | Retrieve the profile password through Asset Store, activate existing TLS grants, open `metrics:<profileId>`, and show `idle`. No automatic data read occurs. |
| Manual refresh or polling | Use the existing metrics session. The queue permits one socket command at a time. |
| Open failure | Show `disconnected`; do not recreate the session or replay reads automatically. |
| Read timeout | The client removes and immediately rejects the timed-out pending read, marks its presentation `unexpected-failure`, discards its generation, and starts `closeMetricsSession` as separately observed cleanup. Cleanup failure records a fixed diagnostic and does not delay the typed timeout. The non-queued close closes the active socket, settles the in-flight and queued work, and immediately changes the page to `disconnected`. No automatic reconnect or replay occurs. |
| Leave the metrics page | Pause polling, increment the generation, discard snapshots, then dispatch the non-queued metrics close. |
| Profile disconnect | Dispose metrics state and close the metrics session before the browser/editor profile teardown. |
| Endpoint identity edit | When `endpointIdentityChanged()` is true, dispose metrics state and close the metrics session before the existing browser/editor teardown. |
| Display-only, schema, or autocommit edit | Keep the metrics session only when the existing profile lifecycle keeps the connected profile; increment the view generation so no in-flight response can overwrite the refreshed profile context. |
| Reconnect | A reconnect does not recreate metrics state. Opening Server Status opens a new metrics session. |
| Worker failure or application shutdown | Dispose every metrics view model, cancel timers, discard snapshots and pending generations, then dispatch non-queued metrics close before Worker termination. A forced Worker termination leaves the page `disconnected`; it never applies a late response. |

Metrics issue only `SELECT`, `SHOW VARIABLES`, and approved `SHOW ... STATUS` statements. They do not use transaction commands, DDL, DML, user-management commands, replication-control commands, or process-termination commands.

Operational logs may record fixed operation names, RPC IDs, result length, duration, availability, and typed error classification. They do not record metric values, rate values, raw `dataJson`, metric SQL, raw server errors, process data, replication source fields, users, hosts, database names, or process identifiers.

Browser, editor, and control opens capture the profile-open generation before multi-step work. Their opening records are registered before `connect()` runs. `closeProfile()` invalidates that generation, closes registered sessions through their queues, and waits for registered opening records. An open from an older generation closes its candidate and cannot register after teardown. Later opens capture the new generation. Metrics retain their independent lifecycle and queue.

## 6. Navigation, layout, and accessibility

The existing **Tools → Server Status** entry is the sole navigation entry. It has an explicit action and enabled state; it is not a dormant no-op. It is enabled only when the active profile is connected, its profile ID is 1–120 UTF-8 bytes, and its connection capability snapshot has `supportsServerMetrics: true`. Its disabled accessible label states whether a connected metrics-capable profile or a supported metrics profile identity is required. It opens a retained Server Metrics page for that profile.

`supportsServerMetrics` states that the registered driver factory exposes the metrics contract. It does not assert source availability, privileges, or live product compatibility. A detected MariaDB server can open the page through the registered MySQL driver and displays explicit `unsupported` category cards.

The page header contains the profile display name, live server product/version, freshness, and last-refresh time. It contains **Refresh** and the visible polling control. It contains no host, user, password, database name, process identifier, or server SQL text.

The desktop/2in1 page uses two columns for the Connections, InnoDB, Query activity, and Replication cards. The Processes table spans the content width below Connections. At `navigatorUsesDrawer(width, height)`, the existing predicate `width <= 970 || height > width`, the page keeps the existing navigator drawer and stacks all metric cards in one column. The three-column process table remains horizontally scrollable rather than wrapping values. All controls retain at least 44 vp hit areas.

The focus and screen-reader order is:

1. Page heading, live server identity, freshness, and last-refresh time.
2. Refresh, then the polling or Pause control.
3. Connections card: each gauge label, value, and unit; then each counter label, total, rate or derived-rate state, and unit.
4. Processes heading, truncation or availability notice, table header, then each row as command, state, and duration in seconds.
5. InnoDB card: each gauge label, value, and unit; then each counter label, total, rate or derived-rate state, and unit.
6. Query activity card: each counter label, total, rate or derived-rate state, and unit.
7. Replication card, availability or truncation notice, then each channel as channel name, I/O state, SQL state, and lag in seconds or “unknown”.

Every card renders its own availability and freshness. `permission-denied`, `disabled`, `unsupported`, `empty`, `unexpected-failure`, `stale`, `partial`, and `disconnected` remain textual states; none is represented by a blank value or `0`.

Every counter presentation in Connections, InnoDB, and Query activity exposes its exact total, unit, and either a finite per-second rate or its textual derived-rate state. Gauges, process duration, and replication lag expose their documented values and units without a derived rate. Derived-rate states use labels in the selected application language. The internal state values, exact counter totals, and rate calculations remain unchanged; changing language does not resample or reset metrics.

## 7. Compatibility boundary

| Detected product and version | Selected source set | Runtime adapter state | Compatibility statement |
|---|---|---|---|
| MySQL `5.7.x` | Global-status, process, and `SHOW SLAVE STATUS` variants in §2 | Source-level variant selected | Documentation-only; no live compatibility claim |
| MySQL `8.0.0`–`8.0.21` | Global-status, process, and `SHOW SLAVE STATUS` variants in §2 | Source-level variant selected | Documentation-only; no live compatibility claim |
| MySQL `8.0.22` and later `8.x` | Global-status, process, and `SHOW REPLICA STATUS` variants in §2 | Source-level variant selected | Documentation-only; no live compatibility claim |
| MySQL `9.x` | Global-status, process, and `SHOW REPLICA STATUS` variants in §2 | Source-level variant selected | Documentation-only; live evidence pending |
| MySQL with an unparseable or unlisted version | None | `unsupported` for every category | No compatibility claim |
| MariaDB, every version | None | `unsupported` for every category | Explicitly unsupported |
| Any other server family | None | `unsupported` for every category | No compatibility claim |

Official documentation establishes source shapes and documented privilege behavior. It does not establish live compatibility. Without approved live evidence, this document makes no live MySQL compatibility claim; MariaDB metrics remain explicitly unsupported.
