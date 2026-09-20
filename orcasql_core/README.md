# `@arkdb/mysql` — OrcaSQL MySQL Connector (`orcasql_core`)

A **pure-ArkTS MySQL driver for HarmonyOS**, packaged as a **headless, UI-free HAR**.
It implements the MySQL client/server wire protocol directly on HarmonyOS sockets and
crypto — no Node.js, no native C — so any HarmonyOS project can open a MySQL connection,
authenticate, run SQL, and read typed result sets.

| | |
|---|---|
| **Package** | `@arkdb/mysql` (part of the `@arkdb/*` driver family) |
| **Build module / folder** | `orcasql_core` *(folder name ≠ package name)* |
| **Kind** | HAR (Harmony Archive), headless — **no UI imports** |
| **Status** | Plain TCP, in-handshake TLS, and the MySQL server-metrics adapter are implemented. Live TLS/MariaDB/cancellation verdicts and server-metrics compatibility remain unverified. See [status](#current-status). |
| **Design docs** | [../docs/connector/design.md](../docs/connector/design.md) · [../docs/server-metrics/design.md](../docs/server-metrics/design.md) · [server-metrics live evidence](../docs/server-metrics/evidence.md) · [../docs/roadmap.md](../docs/roadmap.md#41-connector) · [../docs/architecture.md](../docs/architecture.md) |

The source separates database-neutral contracts under `src/main/ets/core/` from the
MySQL/MariaDB implementation under `src/main/ets/mysql/`. The package remains `@arkdb/mysql`;
the neutral folder can be extracted to `@arkdb/core` once a second driver proves the boundary.

> **Why pure ArkTS?** HarmonyOS isn't Node.js and ships no network MySQL driver, but it
> exposes raw TCP/TLS sockets (`@ohos.net.socket`) and a crypto framework
> (`@kit.CryptoArchitectureKit`). This module ports the protocol layer of the MIT-licensed
> `mysql2`/`mysqljs` onto those Kits. Full rationale in
> [../docs/architecture.md](../docs/architecture.md#3-connecting-to-mysql-from-harmonyos).
>
> **Evidence boundary.** `npm run check:connector-evidence` validates the repository evidence
> package only — document shape, blocked-row scaffolding, artifact path/SHA-256 rules, and privacy constraints. Live C4/C5/C9/C10
> verdicts still require the production `ConnectionDialog` → `EngineRpcClient` → Worker →
> `MySqlConnection` path on approved physical API-24 devices against operator-verified isolated
> synthetic fixtures.

---

## Public API

Everything is re-exported from the package barrel ([`Index.ets`](./Index.ets)). Consumers
import **only** from the package name — never internal paths — so the driver can later move
from in-repo source (`file:../orcasql_core`) to an ohpm/GitHub release with no consumer change.

```typescript
import {
  DbConnection, DbDriverFactory, DbExecutionController, DriverCapabilities,
  MetadataProvider, DatabaseContext, DbObjectKind,
  IndexInfo, IndexColumnInfo, ForeignKeyInfo, ForeignKeyColumnInfo,
  createMySqlConnection, MySqlConnection,
  ConnectionConfig, SslConfig, SslMode,
  ServerInfo, ServerFamily, ConnectionState,
  QueryResult, ColumnDef, SqlValue, QueryOptions,
  QueryResultSink, QueryExecutionSummary, DatabaseSessionStatus,
  ServerMetricsProvider, ServerMetricsCategory, ServerMetricsAvailability,
  MetricGauge, MetricCounter, ServerOverviewSnapshot, ServerProcessSnapshot,
  InnoDbSnapshot, QueryActivitySnapshot, ReplicationSnapshot,
  OrcaSqlError, OrcaSqlErrorKind,
} from '@arkdb/mysql';
```

Application infrastructure should prefer `DbConnection` and `DbDriverFactory`. Concrete
`MySqlConnection` imports belong only in a driver composition root.

### Connection

`MySqlConnection` is the exported concrete implementation and can be created directly or through
`createMySqlConnection()` / `MySqlDriverFactory`. Application infrastructure should prefer the
factory and neutral `DbConnection` contract. A connection is **not thread-safe** — run one instance
per Worker session and keep requests serialized.

```typescript
function createMySqlConnection(config: ConnectionConfig, password: string): MySqlConnection;

class MySqlConnection {
  connect(): Promise<void>;             // TCP connect → handshake → authenticate
  ping(): Promise<void>;                // COM_PING
  query(sql: string): Promise<QueryResult>;   // COM_QUERY → text result set
  queryStream(sql: string, options: QueryOptions, sink: QueryResultSink): Promise<QueryExecutionSummary>;
  useDatabase(name: string): Promise<void>;   // COM_INIT_DB
  changeContext(context: DatabaseContext): Promise<void>;
  setAutocommit(enabled: boolean): Promise<DatabaseSessionStatus>;
  commit(): Promise<DatabaseSessionStatus>;
  rollback(): Promise<DatabaseSessionStatus>;
  close(): Promise<void>;               // COM_QUIT + socket close
  readonly state: ConnectionState;      // Idle | Connecting | Authenticating | Ready | Querying | Closed | Error
  readonly serverInfo: ServerInfo;      // version, family (MySQL|MariaDB), capabilities, charset
}
```

The **password is never part of `ConnectionConfig`** — it is passed separately to the factory.
The host app stores it in the Asset Store Kit, keyed by `ConnectionConfig.id`.

`query()` is the buffered compatibility API used by metadata callers. It now collects the bounded
`queryStream()` events, preserves additional protocol result sets under `additionalResults`, and
returns normalized autocommit/transaction status. Streaming sinks are awaited to provide engine-level
backpressure; row, decoded-byte, result-count, and synchronization-drain budgets are configurable.
Awaiting a sink does not pause socket delivery. The neutral transport has a separate bounded
receive queue and fails closed on overflow, including while a sink is awaiting an ACK; see
[transport policy](../docs/connector/design.md#2-transport-layer).

### Driver factory and metadata

`MySqlDriverFactory` implements the neutral `DbDriverFactory` contract. It creates connections,
publishes capability flags, and creates metadata/execution-control adapters. The metadata provider owns
metadata SQL, including ordered table indexes and foreign keys. Scoped names use bounded UTF-8 hex
literals instead of SQL-mode-dependent backslash escaping. `MySqlExecutionController` alone owns fixed
`KILL QUERY` construction, so the application Worker contains no MySQL SQL. `supportsGracefulCancel` is
`true`, so the UI offers cancellation; the
live cancel/reuse/race test matrix that would confirm the control-connection path under load is still
outstanding — see [roadmap C9](../docs/roadmap.md#c9).

### Server metrics

`DbDriverFactory.createServerMetricsProvider(connection)` returns the neutral
`ServerMetricsProvider` contract when `capabilities.supportsServerMetrics` is `true`. Its category
snapshots use exact `bigint` gauges and counters, bounded process and replication rows, and typed
availability without raw server errors. Application code uses this neutral seam and must not import
an internal MySQL provider. The fixed MySQL statements, product selection, fields, units, session
ownership, RPC contract, and privacy boundary are documented in
[../docs/server-metrics/design.md](../docs/server-metrics/design.md). The blocked live compatibility
matrix is [../docs/server-metrics/evidence.md](../docs/server-metrics/evidence.md).

### Configuration model

`ConnectionConfig` is **one universal type for every engine** (common core + `driverId` tag +
optional engine-specific fields), with defaults, `validate()`, and `clone()`. It is a **plain
class** (not `@Sendable`) — only small flat `@Sendable` DTOs cross the UI↔Worker bridge. Field
shapes are documented in [../docs/connector/design.md](../docs/connector/design.md#9-configuration-model).

### Errors

All failures surface as a typed `OrcaSqlError { kind, code?, sqlState?, message }`, where
`kind ∈ { Network, Tls, Auth, Protocol, Server, Timeout, Cancelled, Validation }`. Server
`ERR` packets carry the MySQL error code + 5-char SQLSTATE + message verbatim.

---

## Architecture

The engine has one strict dependency rule: **MySQL implementation may depend on core; core never
depends on MySQL**. The package barrel composes both surfaces.

```
core/                              database-neutral, extractable contracts
├─ connection/ DbConnection
├─ driver/     DbDriverFactory · DriverCapabilities
├─ metrics/    ServerMetricsProvider · metrics snapshots
├─ execution/  DbExecutionController
├─ metadata/   MetadataProvider · catalog/schema/object/column/index/foreign-key models
├─ model/      ConnectionConfig · DatabaseContext · ServerInfo · QueryResult · errors
├─ diagnostics/ Logger + sinks
└─ transport/  TcpTransport

mysql/                             MySQL/MariaDB-only implementation
├─ MySqlConnection.ets
├─ driver/      MySqlDriverFactory
├─ metadata/    MySqlMetadataProvider · MySqlMetadataSql
├─ metrics/     MySqlServerMetricsProvider · MySqlMetricsSql
├─ execution/   MySqlExecutionController
├─ auth/        handshake + native/caching_sha2 authentication
├─ command/     COM_QUERY + result packets
├─ protocol/    MySQL framing, packet codecs, constants, charsets
└─ value/       MySQL native type → SqlValue mapping
```

| Layer | Folder | Responsibility |
|---|---|---|
| **Core contracts** | `core/connection`, `core/driver`, `core/metadata`, `core/metrics`, `core/model` | Stable database-neutral interfaces and models consumed by the application. |
| **Shared services** | `core/diagnostics`, `core/transport` | Reusable logging and TCP byte-stream services. |
| **MySQL protocol** | `mysql/protocol` | Packet framing, length-encoded codecs, capabilities, commands, and charsets. |
| **MySQL auth** | `mysql/auth` | Handshake v10, native/caching-SHA2 auth, auth-switch, and crypto. |
| **MySQL query/value** | `mysql/command`, `mysql/value` | `COM_QUERY`, result packets/columns, and native value decoding. |
| **MySQL adapters** | `mysql/driver`, `mysql/metadata`, `mysql/metrics` | Neutral factory, metadata, and metrics contracts implemented with MySQL behavior. |

## Production file map

Paths below are relative to `orcasql_core/`. Tests, manifests, and generated build files are
intentionally excluded.

### Package boundary and neutral core

| File | Purpose |
|---|---|
| `Index.ets` | Public `@arkdb/mysql` barrel for supported contracts, models, logging, MySQL entry points, and neutral server-metrics contracts. |
| `src/main/ets/core/connection/DbConnection.ets` | Neutral connection contract for lifecycle, buffered/streamed queries, context, and transactions. |
| `src/main/ets/core/diagnostics/FileSink.ets` | Internal rotating app-sandbox log sink enabled explicitly by a host application. |
| `src/main/ets/core/diagnostics/HilogSink.ets` | Internal native HiLog sink used by the logging facade. |
| `src/main/ets/core/diagnostics/LogSink.ets` | Logging levels, domain, tags, and the public sink contract. |
| `src/main/ets/core/diagnostics/Logger.ets` | Privacy-aware logging facade that gates messages and fans them out to configured sinks. |
| `src/main/ets/core/driver/DbDriverFactory.ets` | Neutral factory contract for connections, metadata providers, execution controllers, and server-metrics providers. |
| `src/main/ets/core/driver/DriverCapabilities.ets` | Driver capability snapshot consumed by the Worker and UI, including server-metrics support. |
| `src/main/ets/core/execution/DbExecutionController.ets` | Neutral graceful-cancellation contract over opaque connection handles. |
| `src/main/ets/core/metadata/Metadata.ets` | Database-neutral catalog, schema, object, column, index, and foreign-key models. |
| `src/main/ets/core/metadata/MetadataProvider.ets` | Neutral metadata-query contract, including table columns, indexes, and foreign keys. |
| `src/main/ets/core/metrics/ServerMetrics.ets` | Neutral metrics availability, exact `bigint` snapshot, process, replication, validation, and bounds models. |
| `src/main/ets/core/metrics/ServerMetricsProvider.ets` | Neutral read-only provider contract for overview, processes, InnoDB, query activity, and replication categories. |
| `src/main/ets/core/model/ConnectionConfig.ets` | Universal connection and TLS configuration with validation and cloning. |
| `src/main/ets/core/model/DatabaseContext.ets` | Catalog/schema context value passed to a connection. |
| `src/main/ets/core/model/OrcaSqlError.ets` | Typed error categories and construction helpers shared across layers. |
| `src/main/ets/core/model/QueryResult.ets` | Buffered query result, column, and SQL value models. |
| `src/main/ets/core/model/QueryStream.ets` | Streaming budgets, chunks, summaries, sink contract, and byte estimators. |
| `src/main/ets/core/model/ServerInfo.ets` | Connection state, server family, version, capabilities, and connection handle. |
| `src/main/ets/core/time/MonotonicClock.ets` | Monotonic time source used by deadlines and execution timing. |
| `src/main/ets/core/transport/TcpTransport.ets` | Neutral bounded TCP/TLS byte transport, exact reads/writes, disposable terminal-operation guards, and fail-closed socket lifecycle. |

### MySQL implementation

| File | Purpose |
|---|---|
| `src/main/ets/mysql/MySqlConnection.ets` | MySQL connection state machine for handshake, commands, streaming, transactions, and lifecycle. |
| `src/main/ets/mysql/auth/CachingSha2.ets` | `caching_sha2_password` fast and full authentication helpers. |
| `src/main/ets/mysql/auth/Crypto.ets` | SHA, XOR, concatenation, and RSA-OAEP primitives used during authentication. |
| `src/main/ets/mysql/auth/Handshake.ets` | Parses the initial handshake and detects server family and authentication plugin. |
| `src/main/ets/mysql/auth/HandshakeResponse.ets` | Computes client capabilities and builds SSL Request and HandshakeResponse41 payloads. |
| `src/main/ets/mysql/auth/NativePassword.ets` | Implements the `mysql_native_password` scramble. |
| `src/main/ets/mysql/command/ColumnDefinition.ets` | Decodes `ColumnDefinition41` packets into neutral column models. |
| `src/main/ets/mysql/command/Query.ets` | Builds `COM_QUERY`, parses buffered/streamed results, and guards awaited sinks against terminal transport failure. |
| `src/main/ets/mysql/command/ResultPackets.ets` | Parses MySQL OK, ERR, and EOF packet variants. |
| `src/main/ets/mysql/driver/MySqlDriverFactory.ets` | Wires the MySQL connection, metadata, cancellation, server-metrics provider, and capability implementations. |
| `src/main/ets/mysql/execution/MySqlExecutionController.ets` | Validates connection handles and performs dedicated `KILL QUERY` cancellation. |
| `src/main/ets/mysql/metadata/MySqlMetadataProvider.ets` | Owns MySQL metadata SQL and maps rows to neutral metadata models. |
| `src/main/ets/mysql/metadata/MySqlMetadataSql.ets` | Encodes bounded scoped metadata values as uppercase UTF-8 hex literals. |
| `src/main/ets/mysql/metrics/MySqlMetricsSql.ets` | Holds the fixed read-only MySQL statements and fail-closed product/version source selection. |
| `src/main/ets/mysql/metrics/MySqlServerMetricsProvider.ets` | Maps bounded MySQL metric source rows into neutral category snapshots; it remains internal to the package. |
| `src/main/ets/mysql/protocol/Charsets.ets` | UTF-8 encoding and decoding helpers for protocol text. |
| `src/main/ets/mysql/protocol/Constants.ets` | MySQL capability, command, packet, status, type, flag, and collation constants. |
| `src/main/ets/mysql/protocol/PacketChannel.ets` | Frames/reassembles MySQL packets within the logical-payload limit and forwards the neutral transport-operation guard. |
| `src/main/ets/mysql/protocol/PacketReader.ets` | Reads fixed-width and length-encoded values from packet payloads. |
| `src/main/ets/mysql/protocol/PacketWriter.ets` | Writes fixed-width and length-encoded values into packet payloads. |
| `src/main/ets/mysql/value/TypeMapper.ets` | Converts text-protocol fields into exact neutral SQL values. |

---

## How it works (current state)

A `connect()` call runs this sequence:

1. **TCP connect** to `host:port` with `connectTimeoutMs` (`TcpTransport`).
2. **Read Handshake v10** — salt, capability flags, default auth plugin, charset. The server
   **family** (MySQL vs MariaDB) is detected from the version string (`5.5.5-` prefix → MariaDB,
   prefix stripped).
3. **Apply `SslMode`.** When selected and offered by the server, send `CLIENT_SSL`, write the
   SSL Request, and upgrade the same `TCPSocket` to `TLSSocket` before credentials.
4. **Compute the auth response** for the server's plugin:
   - `mysql_native_password` — SHA-1 scramble.
   - `caching_sha2_password` — fast path (SHA-256 scramble); full path requests the server's
     RSA public key and sends `RSA-OAEP(pwd ⊕ salt)` on plaintext, or sends the password inside TLS.
   - `AuthSwitchRequest` is handled by recomputing with the new plugin + salt.
5. **Send the Handshake Response** and read OK / ERR.

After authentication, `query(sql)` sends `COM_QUERY` and parses the text protocol result set into
a `QueryResult` (`columns`, `rows`, `executionTimeMs`, …). `ping()`, `useDatabase()`, and `close()`
map to `COM_PING` / `COM_INIT_DB` / `COM_QUIT`.

### Current status

- ✅ **Plain-TCP connect**, `mysql_native_password`, `caching_sha2_password` (fast + RSA full),
  `COM_QUERY` text result sets, `PING`/`INIT_DB`/`QUIT`, utf8mb4 typed values.
- ✅ **Editor-safe query foundation:** bounded awaited chunks, classic/deprecated EOF status,
  multiple protocol result sets, normalized transaction status, row/byte/result/drain safety caps,
  and recoverable ordinary server errors.
- ✅ **Protocol regression coverage:** fixed-width and length-encoded codecs, NULL/string boundaries,
  fragmented and 16 MiB packet framing, sequence reset/wrap, native/caching-SHA2 vectors, cyclic
  password obfuscation, and randomized OAEP expectations run in the HAR test target. Immutable
  upstream references and fixed bytes are recorded in
  [protocol-test-provenance.md](../docs/connector/protocol-test-provenance.md).
- ✅ **TLS implementation:** strict `SslMode` negotiation, in-place TCP→TLS upgrade, system/custom
  CA validation, optional client certificate/key, TLS 1.2/1.3 selection, and explicit hostname
  verification. `MySqlDriverFactory` reports `supportsSsl = true`.
- ✅ **Runtime-verified** against MySQL 8.0.44 (Azure) over plain TCP through the object browser
  (`caching_sha2_password` fast auth, `SHOW DATABASES`, and `information_schema` results).
- ✅ **Repository evidence contract/checker** stored under
  [../docs/connector/evidence/README.md](../docs/connector/evidence/README.md) for C4/C5/C9/C10.
- ✅ **Server metrics implementation:** neutral provider contracts and capability, fixed MySQL-only
  queries, exact counters, and explicit MariaDB `unsupported` category results. Deterministic
  coverage is recorded in [../docs/server-metrics/evidence.md](../docs/server-metrics/evidence.md);
  it does not establish MySQL or MariaDB live compatibility.
- ⚠️ Still unverified on a target device/live server: TLS and caching-SHA2 full auth over TLS;
  caching-SHA2 RSA full auth, MariaDB, cancellation races/session reuse, and large edge
  results.

Remaining connector work is tracked in [../docs/roadmap.md § 4.1](../docs/roadmap.md#41-connector).

---

## Usage

```typescript
import { createMySqlConnection, ConnectionConfig, QueryResult } from '@arkdb/mysql';

const cfg = new ConnectionConfig();
cfg.host = '10.0.0.5';
cfg.port = 3306;
cfg.user = 'app';
cfg.defaultSchema = 'shop';

const conn = createMySqlConnection(cfg, password);   // password kept out of the config
try {
  await conn.connect();
  const r: QueryResult = await conn.query("SELECT id, name FROM users WHERE id = 1");
  // r.columns, r.rows, r.executionTimeMs …
} finally {
  await conn.close();
}
```

> **Threading.** In OrcaSQL the connection lives on a Worker thread; the UI talks to it through a
> Promise-based RPC bridge (`EngineRpcClient` ↔ `engine.worker.ets`). The driver itself is transport-agnostic
> about that — it just needs `ohos.permission.INTERNET` declared by the host app.

---

## Build

This module has no project-local wrappers; use the DevEco-bundled toolchain:

```powershell
$env:DEVECO_SDK_HOME = "C:\Program Files\Huawei\DevEco Studio\sdk"
$env:PATH = "C:\Program Files\Huawei\DevEco Studio\tools\node;" + $env:PATH
& "C:\Program Files\Huawei\DevEco Studio\tools\hvigor\bin\hvigorw.bat" `
  --mode module -p module=orcasql_core@default -p product=default assembleHar --no-daemon
```

To consume it from the app, `entry/oh-package.json5` references it by path and imports by package name:

```json5
"dependencies": { "@arkdb/mysql": "file:../orcasql_core" }
```

---

## Conventions

- **Headless:** no UI / ArkUI imports in this module — keeps it independently testable and reusable.
- **Import by package name only** (`@arkdb/mysql`), never internal paths — preserves the portability
  contract ([../docs/architecture.md](../docs/architecture.md#44-reusability--distribution-portability-contract)).
- **One universal `ConnectionConfig`** for all engines; no per-engine config subtypes.
- **Neutral dependency rule:** application/Worker code uses `DbConnection`, `DbDriverFactory`,
  `MetadataProvider`, `ServerMetricsProvider`, and capability flags. Only a composition root selects
  `MySqlDriverFactory`; the internal `MySqlServerMetricsProvider` is not part of the public API.
- The wire protocol is shared between MySQL and MariaDB; the engine detects the server family, but
  MariaDB is **not offered as a separate UI engine** in the current build.
