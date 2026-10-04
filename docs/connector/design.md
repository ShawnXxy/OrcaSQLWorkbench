# Connector — Design (`orcasql_core`)

| | |
|---|---|
| **Module** | `connector` — neutral database contracts + the headless MySQL driver with experimental MariaDB compatibility |
| **Code** | `orcasql_core/` (HAR, UI-free), package name `@arkdb/mysql` |
| **Companion docs** | [../architecture.md](../architecture.md) (system context) · [../ui/design.md](../ui/design.md) (consumer) · [../object-browser/design.md](../object-browser/design.md) (metadata consumer) · [../sql-editor/design.md](../sql-editor/design.md) (execution consumer) · [../roadmap.md](../roadmap.md#41-connector) (remaining work) |
| **Status** | Plain TCP + strict in-handshake TLS, both auth plugins, text results, streaming, transactions, cancellation, and deterministic packet/auth regression suites are implemented. Upstream test provenance is pinned in [protocol-test-provenance.md](./protocol-test-provenance.md). The repository-side evidence contract and checker are documented in [evidence/README.md](./evidence/README.md); repeatable live-server evidence remains [C10](../roadmap.md#c10), and target-device TLS validation remains [C4](../roadmap.md#c4). |
| **Last updated** | 2026-09-22 |

The connector implements the **MySQL wire protocol in pure ArkTS** over HarmonyOS sockets + crypto, by porting the protocol layer of the MIT-licensed `mysql2`/`mysqljs`. For *why* this approach (vs Node drivers or native C), see [../architecture.md](../architecture.md#3-connecting-to-mysql-from-harmonyos). This module is **headless** — no UI imports — so it stays independently testable and reusable outside the application.

> **TLS implementation status.** `TcpTransport.upgradeToTls()` wraps the connected
> `TCPSocket` only after the MySQL SSL Request. All `SslMode` values are enforced and the
> driver advertises `supportsSsl = true`. Earlier API-24 validation reported successful
> compilation and unit checks. Repeatable target-device/live-server evidence remains
> [roadmap C4](../roadmap.md#c4) and [C10](../roadmap.md#c10).
>
> **Evidence boundary.** [`evidence/README.md`](./evidence/README.md) and
> `npm run check:connector-evidence` validate the repository evidence package only — document shape,
> blocked-row scaffolding, artifact path/SHA-256 rules, and bounded privacy marker checks. Live
> C4/C5/C9/C10 verdicts still require the production `ConnectionDialog` → `EngineRpcClient` →
> Worker → `MySqlConnection` path on approved physical API-24 devices against
> operator-verified isolated synthetic fixtures.

---

## 1. Layered design

```
core/ contracts                          mysql/ implementation
DbConnection          <───────────────   MySqlConnection
DbDriverFactory       <───────────────   MySqlDriverFactory
MetadataProvider      <───────────────   MySqlMetadataProvider
DbExecutionController <───────────────   MySqlExecutionController
model/ · metadata/ · execution/          auth · command · protocol · value · execution
transport/ · diagnostics/                MySQL packet/auth/query behaviour
```

`core/` is engine-neutral: contracts, the connection/query/error model, the streaming
protocol, the metadata shapes, the execution-controller interface, the TCP transport, and the
logger. `mysql/` is the only place that knows MySQL exists. A second engine would add a
sibling `postgres/` tree and its own factory — nothing under `core/` would change.

## 2. Transport layer

- `TcpTransport` wraps `socket.constructTCPSocketInstance()` and `connect({ address, port })`.
  TCP and TLS share a **32 MiB unread receive-byte limit**, checked before retaining each
  socket delivery, including deliveries made while no read is pending. Exactly the limit is
  accepted; exceeding it fails the transport with `Protocol` /
  `Transport receive buffer exceeds client limit` and starts socket cleanup. A single delivery
  that would exceed the remaining budget also fails; data is never silently dropped and the
  session is not reusable after failure. The internal constructor permits a smaller test limit.
- Receive bytes are copied into owned **64 KiB blocks**, not one retained object per socket
  fragment. This bounds queue metadata and avoids retaining a large delivery's backing buffer
  through a tiny unread slice. Partially consumed head/tail blocks add at most **64 KiB** to
  the default limit's allocated backing storage. Completed reads allocate their own output.
  This is a receive-queue bound, **not** a total process/device peak-memory claim: SDK/kernel
  buffers, the currently delivered callback buffer, returned reads, logical-packet reassembly,
  and decoded results have separate lifetimes.
- TCP delivers a **byte stream**, not packets — reassembling MySQL packets from arbitrary
  chunk boundaries is the framing layer's job (§3), not the transport's. The receive budget
  does not change the **64 MiB logical-packet limit**: the channel consumes full-size frames
  incrementally. Impossible exact reads larger than the receive limit fail validation instead
  of waiting for an amount of data that cannot be buffered.
- `PacketByteTransport` is the neutral exact-read/write seam consumed by `PacketChannel`.
  `TcpTransport` is the production adapter; the HAR test target supplies an in-memory adapter for
  fragmented reads and captured writes without introducing a reverse dependency from `core/` to
  `mysql/`. Its optional `runWhileOpen()` guard propagates terminal failure to an outstanding
  asynchronous consumer; each subscription is removed on normal completion, rejection, or
  terminal failure rather than accumulating handlers on a shared unresolved promise.
- `TcpByteSender` is the lower-level send seam used by the sender adapter inside `TcpTransport`.
- **Fail-and-close policy.** The API-24 socket declarations used by this repository expose no
  receive pause/resume contract. Neither removing a `message` listener nor setting
  `receiveBufferSize` is treated as end-to-end flow control. Awaited consumers stop protocol
  reads, but socket callbacks may continue; the bounded failure policy is therefore deliberate.
- Overflow, socket error/close, read/write deadline expiry, failed send/connect, and explicit
  close preserve the first terminal error, release receive storage, reject outstanding reads
  and guarded operations, and detach the active socket. Already queued callbacks cannot revive
  the transport. Explicit `close()` joins the single cleanup attempt; native close failure or
  a **1-second cleanup deadline** is logged without payloads and reported as a `Network` error
  rather than successful cleanup. A deadline cannot prove that the platform released its native
  resources; late completion remains ignored.
- **TLS upgrade.** MySQL SSL behaves like STARTTLS — connect plain, read the server handshake,
  write the SSL Request, then call `socket.constructTLSSocketInstance(tcpSocket)` and complete
  TLS before sending credentials. The same chunk queue/framing layer continues over the TLS
  socket, avoiding a second buffering stack. Late callbacks from the transferred plaintext
  socket are ignored; only the TLS socket owns cleanup after transfer. Certificate files are
  read only inside the Worker; target-device validation remains [roadmap C4](../roadmap.md#c4).

The real Hypium transport, query-stream, and packet-channel suites use a test-only NetworkKit
socket-event fixture. They cover exact/over-budget delivery, absent readers and withheld ACKs,
fragmentation/coalescing, tiny deliveries, terminal cleanup, late callbacks, TLS transfer, deadlines,
consumer cancellation, and an exact 64 MiB logical packet through the production transport.
These deterministic tests and ArkTS compilation do not substitute for device memory or live
TCP/TLS performance measurements.
The test socket's remote-certificate response uses the SDK's encoded-certificate type and can
resolve, reject or remain pending. A separate test-only certificate-kit fixture supplies explicitly
configured decoded SAN/CN/IP identities, so `VERIFY_IDENTITY` runs through the transport upgrade
path, including mismatch, retrieval/decode failure and late completion after terminal failure.
The synthetic certificate marker is not a valid certificate; these fixtures do not parse real
certificates, verify a chain or prove native TLS behavior. Production SDK declarations remain the
type source rather than being duplicated in the socket mock.

## 3. Packet framing

Every MySQL packet = `[3-byte little-endian payload length][1-byte sequence id][payload]`.

**`mysql/protocol/PacketChannel.ets` owns framing.** It drains the transport's chunk queue,
parses the 4-byte header, tracks the sequence id, and — critically — reassembles **split
packets**: a payload of exactly `0xFFFFFF` bytes means "more follows", so the channel keeps
reading and concatenating until a short packet terminates the logical message. It exposes
`MysqlPacket` and the `MysqlPacketSource` interface that command parsers read from. Because
`MysqlPacketSource` is an interface, tests can feed pre-assembled fixtures without a socket.
Every received frame must match the channel's expected sequence id, including continuation frames
and the `255 → 0` wrap; a mismatch logs only numeric expected/actual values and fails with a
`Protocol` error before that frame's payload is read. Logical payloads default to a **64 MiB**
client cap. The internal constructor seam accepts a smaller test limit of at least one full protocol
frame, and the channel checks safe-integer `current + next` length before reading or allocating a
continuation. A payload exactly at the configured limit remains valid.

`PacketReader` / `PacketWriter` are **pure payload codecs** — they never see the header:

- `readLenEncInt()` / `writeLenEncInt()` — length-encoded integers (1/3/4/9-byte forms).
- `readLenEncString()` / `writeLenEncString()` — length-encoded strings.
- Fixed-width little-endian 8/16/24/32/64-bit integers, length-encoded byte arrays,
  NUL-terminated and EOF-terminated strings, and the `0xfb` NULL sentinel.

The HAR unit suite covers fixed-width and length-encoded boundaries, NULL versus empty values,
ASCII/utf8mb4 strings, every split point in a small frame, first/continuation sequence rejection,
sequence reset/wrap, payload writes from zero bytes through 16 MiB, fragmented `0xFFFFFF`
continuation reassembly, constructor-limit validation, exact-limit acceptance, and pre-read
over-limit rejection. The retained framing behavior follows the pinned `mysqljs`/`mysql2`
provenance; strict sequence enforcement follows the pinned `mysqljs` parser, while the 64 MiB cap
is OrcaSQL's release-specific client bound.

`Charsets.ets` supplies `utf8Encode()` / `utf8Decode()` over `@kit.ArkTS` `buffer`;
`Constants.ets` holds `Capabilities`, `Command`,
`PacketType`, `StatusFlags`, `ColumnType`, `FieldFlag`, and `Collation`.

## 4. Handshake & capability negotiation

1. Read the **Initial Handshake Packet (protocol v10)** — server version, connection id,
   **auth-plugin-data (salt, ~20 bytes)**, server capability flags, default charset, status
   flags, **auth plugin name**. `Handshake.ets` parses it into a `HandshakePacket`.
2. Compute the **client capability flags** with `computeClientCapabilities(serverCaps, withDb, withSsl)`
   (`HandshakeResponse.ets:16-34`). Seven flags are **always** asserted:

   | Flag | Why |
   |---|---|
   | `CLIENT_PROTOCOL_41` | 4.1+ packet layout |
   | `CLIENT_SECURE_CONNECTION` | 1-byte-length auth-response encoding |
   | `CLIENT_PLUGIN_AUTH` | pluggable authentication |
   | `CLIENT_LONG_PASSWORD` | legacy compatibility bit |
   | `CLIENT_LONG_FLAG` | full column-definition flags |
   | `CLIENT_TRANSACTIONS` | status flags carry `SERVER_STATUS_IN_TRANS` |
   | `CLIENT_MULTI_RESULTS` | stored procedures may return several result sets |

   Three more are **conditional**: `CLIENT_DEPRECATE_EOF` when the server offers it,
   `CLIENT_CONNECT_WITH_DB` when a default schema is configured, and `CLIENT_SSL` when
   `withSsl` is true.

   > **`CLIENT_MULTI_STATEMENTS` is deliberately *not* asserted.** The constant exists
   > (`Constants.ets:26`) but is omitted, so a single `COM_QUERY` containing `SELECT 1; SELECT 2`
   > is rejected by the server. Multi-**result** handling still works because
   > `CLIENT_MULTI_RESULTS` *is* asserted. Client-side statement splitting in the SQL editor is
   > what makes multi-statement scripts run. See [roadmap L5](../roadmap.md#l5).

3. `buildHandshakeResponse()` writes the HandshakeResponse41 payload.
   `buildSslRequest()` writes packet sequence 1 before the socket upgrade; the full response
   follows inside TLS at sequence 2.
4. **MariaDB detection:** the version string is prefixed `5.5.5-` (e.g. `5.5.5-10.11.x-MariaDB`).
   `Handshake.ets:71` strips that prefix and falls back to a `MariaDB` substring match when
   deriving the server family.

## 5. Authentication

```mermaid
sequenceDiagram
  participant C as OrcaSQL
  participant S as MySQL/MariaDB
  C->>S: TCP connect
  S-->>C: Handshake v10 (salt, caps, default plugin)
  opt SSL mode requires/prefers TLS and CLIENT_SSL supported
    C->>S: SSL Request (caps only)
    C->>S: TLS handshake (upgrade same socket)
  end
  C->>S: Handshake Response (caps, user, auth-response, db, plugin)
  alt mysql_native_password
    S-->>C: OK / ERR
  else caching_sha2_password
    S-->>C: AuthMoreData(fast-auth ok) OR full-auth request
    opt full auth
      alt over TLS
        C->>S: cleartext password
      else plaintext channel
        C->>S: request RSA public key
        S-->>C: public key (PEM)
        C->>S: RSA-OAEP( password XOR salt )
      end
    end
    S-->>C: OK / ERR
  else AuthSwitchRequest
    S-->>C: switch to plugin + new salt
    C->>S: re-computed auth-response
    S-->>C: OK / ERR
  end
```

- **`mysql_native_password`** (5.7, MariaDB, legacy) — `NativePassword.ets`:
  `SHA1(pwd) XOR SHA1(salt ‖ SHA1(SHA1(pwd)))`.
- **`caching_sha2_password`** (MySQL 8.x/9.x default) — `CachingSha2.ets`:
  - *fast path:* `SHA256(pwd) XOR SHA256(SHA256(SHA256(pwd)) ‖ salt)`; the server may answer
    fast-auth-success and the exchange ends.
  - *full path over TLS:* send the cleartext password inside the encrypted channel.
  - *full path over a plaintext channel:* request the server RSA public key, then send
    `rsaOaepEncrypt(obfuscatePassword(pwd, nonce))`. `obfuscatePassword()`
    (`CachingSha2.ets:24-36`) appends a NUL terminator and XORs the result with the nonce
    **cyclically** (`(password ‖ 0x00) XOR nonce_repeated`) — it is *not* a single-pass
    `pwd XOR salt`. `rsaOaepEncrypt()` (`Crypto.ets:47-54`) uses 2048-bit RSA with
    PKCS1_OAEP, SHA-1, MGF1_SHA1 via `cryptoFramework`.
- **`auth-switch-request`** — a `0xfe` response is handled inline by
  `MySqlConnection.readAuthResult()`, which recursively re-enters `computeAuth()` with the new
  plugin name and salt.
- **MariaDB `ed25519`** is out of scope for v1. A server requiring it fails with
  "Unsupported authentication plugin".

Authentication orchestration diagnostics stay in `MySqlConnection`; the helpers under
`mysql/auth/` remain pure and logger-free. `authPluginLogValue()` emits only the two supported fixed
plugin names. Initial-handshake, unsupported-plugin, and auth-switch logs mask every other plugin
string, and no password, salt, scramble, PEM/key data, or authentication payload reaches a logger.

`Crypto.ets` is the shared primitive layer: `sha1()`, `sha256()`, `rsaOaepEncrypt()`,
`xorBytes()`, `concatBytes()`.

Authentication tests compare empty, ASCII, and non-ASCII passwords with fixed independent native
and caching-SHA2 vectors, including cyclic password obfuscation. Local Hypium replaces platform
CryptoKit calls with pinned digest-stage fixtures and variable 256-byte RSA outputs, so these tests
protect algorithm composition and avoid a deterministic OAEP assertion. Actual CryptoKit RSA and
live authentication remain within the target-device evidence boundary.

## 6. Command & result-set parsing

- **`COM_QUERY`** sends text SQL (`command/Query.ets` → `buildComQuery()`). The first response
  packet is one of:
  - `0x00` **OK packet** → `{ affectedRows, lastInsertId, statusFlags, warnings }`.
  - `0xFF` **ERR packet** → `{ code, sqlState, message }` (surfaced as a typed error).
  - `0xFB` **LOCAL INFILE** → **rejected**. The client never reads a local file on the server's
    request; this is a deliberate security stance, not an unimplemented feature.
  - otherwise a **column count** (length-encoded int), followed by:
    - N **column-definition packets** (`parseColumnDef()` — name, table, type, charset, length,
      flags, decimals),
    - row packets (**text protocol** — each field is a length-encoded string, `0xfb` = NULL),
    - terminated by an **OK/EOF** packet whose status flags signal further result sets.
- `command/ResultPackets.ets` parses `OkPacket` / `ErrPacket` / `EofPacket` and handles both the
  classic EOF layout and the `CLIENT_DEPRECATE_EOF` layout.
- `parseQueryStream()` is the streaming entry point (§8.1); `parseResultSet()` is the buffered
  one. `validateQueryOptions()` guards the caller-supplied limits.
- **`COM_QUIT`, `COM_PING`, and `COM_INIT_DB` (USE) are written inline** in
  `MySqlConnection.ets` (`:170`, `:180`, `:215`) rather than as separate command modules —
  each is a single opcode byte with no result parsing worth a file. `command/` holds only
  `Query.ets`, `ColumnDefinition.ets`, and `ResultPackets.ets`.

## 7. Type mapping (text protocol → ArkTS)

`mysql/value/TypeMapper.ets` — `mapTextValue()` and `mapDecodedTextValue()`. Text protocol only;
there is no binary-protocol mapper because there are no prepared statements
([roadmap L4](../roadmap.md#l4)).

| MySQL type | ArkTS value | Notes |
|---|---|---|
| TINYINT, SMALLINT, MEDIUMINT, INT, YEAR | `number` | |
| BIGINT | `bigint` | **always** — including unsigned values above 2^63−1. There is no "BIGINT as string" option ([roadmap L8](../roadmap.md#l8)). |
| DECIMAL / NEWDECIMAL | `string` | preserve precision |
| FLOAT, DOUBLE | `number` | |
| BIT | `Uint8Array` | |
| DATE, DATETIME, TIMESTAMP, TIME | `string` | ISO text; no implicit `Date` conversion, which keeps the value time-zone-safe |
| CHAR, VARCHAR, TEXT, ENUM, SET, JSON | `string` | decoded per column charset (utf8mb4 default) |
| BINARY, VARBINARY, BLOB, GEOMETRY | `Uint8Array` | |
| NULL | `null` | |

## 8. Public API (shape)

```typescript
export interface DbConnection {
  connect(): Promise<void>;
  ping(): Promise<void>;
  query(sql: string): Promise<QueryResult>;
  queryStream(sql: string, options: QueryOptions, sink: QueryResultSink): Promise<QueryExecutionSummary>;
  changeContext(context: DatabaseContext): Promise<void>;
  setAutocommit(enabled: boolean): Promise<DatabaseSessionStatus>;
  commit(): Promise<DatabaseSessionStatus>;
  rollback(): Promise<DatabaseSessionStatus>;
  close(): Promise<void>;
  readonly state: ConnectionState;
  readonly serverInfo: ServerInfo;
  readonly sessionStatus: DatabaseSessionStatus;
}

export interface DbDriverFactory {
  readonly driverId: string;
  readonly capabilities: DriverCapabilities;
  createConnection(config: ConnectionConfig, password: string): DbConnection;
  createMetadataProvider(connection: DbConnection): MetadataProvider;
  createExecutionController(controlConnection: DbConnection): DbExecutionController;
}

export interface DbExecutionController {
  cancel(connectionHandle: string): Promise<void>;
  isInterruptionError(error: OrcaSqlError): boolean;
}
```

`MySqlConnection` and `MySqlDriverFactory` are the exported concrete implementations
(`Index.ets:27-28`). `MySqlMetadataProvider` and `MySqlExecutionController` are **internal** —
they are reached only through `createMetadataProvider()` / `createExecutionController()`, which
keeps the barrel small and prevents consumers from binding to MySQL types.

Application/Worker code uses the neutral interfaces; only `DriverRegistry` selects a concrete
factory. Metadata SQL and identifier escaping live in the concrete provider, not in the Worker.

`MetadataProvider` also exposes `listIndexes(context, objectName)` and
`listForeignKeys(context, objectName)`. The public barrel exports only the neutral `IndexInfo`,
`IndexColumnInfo`, `ForeignKeyInfo`, and `ForeignKeyColumnInfo` models; `MySqlMetadataProvider`
remains internal. MySQL table-detail queries preserve server ordinal order and reject nullable or
malformed required fields as protocol errors.

All scoped metadata queries use `mysqlMetadataLiteral()`, which emits a bounded
`CONVERT(X'<uppercase UTF-8 hex>' USING utf8mb4)` expression. This removes dependence on backslash
escape interpretation and keeps raw schema/table names out of generated SQL. Deterministic tests
cover special characters; live default-mode and `NO_BACKSLASH_ESCAPES` evidence remains
[roadmap O2](../roadmap.md#o2).

This public barrel (`orcasql_core/Index.ets`) **is the package's entire contract** — consumers
(the app today, any other HarmonyOS project later) import only from the package name
(`@arkdb/mysql`), never internal paths, so the driver swaps from in-repo source
(`file:../orcasql_core`) to an ohpm/GitHub package with **no change to connection code**. See the
portability contract in
[../architecture.md](../architecture.md#44-reusability--distribution-portability-contract).

### 8.1 Streaming results

`query()` buffers the whole result. `queryStream()` is what the SQL editor actually uses: it
pushes the result set through a **sink** so rows can be rendered and released incrementally
instead of materializing a 50,000-row grid in one allocation.

```typescript
export interface QueryResultSink {
  onResultStart(meta: QueryResultMeta): Promise<void>;
  onRows(chunk: QueryRowChunk): Promise<void>;
  onTruncation?(truncation: QueryTruncation): Promise<boolean>;
  onResultEnd(summary: QueryResultSummary): Promise<void>;
}
```

Every sink method returns a `Promise`, and `parseQueryStream()` **awaits it** before reading the
next chunk. This provides **parser/consumer backpressure**, not socket-level flow control. The RPC
layer builds on it with chunk-ACK backpressure across the Worker boundary (see
[../sql-editor/design.md](../sql-editor/design.md)); the transport independently enforces the
[receive budget](#2-transport-layer). `PacketChannel` forwards the neutral terminal guard to every
awaited sink callback, so overflow or disconnection rejects a query even while an ACK is withheld.
A late ACK cannot resume that failed parser and emit a successful `resultEnd`. The existing
connection command-failure path closes the unusable session.
Truncation-control callback failures select bounded draining inside the transport guard. A terminal
rejection from the guard is not converted to that fallback: it propagates unchanged without another
packet read. The boundary, not the error kind, distinguishes them; a control callback may itself fail
with a network or protocol error while the data transport remains usable.

`QueryOptions` (`core/model/QueryStream.ets:18-40`) carries the caller's budget. Defaults:

| Option | Default | Meaning |
|---|---|---|
| `statementTimeoutMs` | `0` (off) | per-statement timeout; hard ceiling `MAX_STATEMENT_TIMEOUT_MS` = 24 h |
| `maxRows` | `0` (unlimited) | row cap; the UI sets this from the row-limit selector |
| `maxChunkRows` | `200` | rows per `onRows` delivery |
| `maxChunkBytes` | `256 KiB` | estimated bytes per `onRows` delivery |
| `maxResultBytes` | `32 MiB` | per-result retention budget |
| `maxResultSets` | `64` | guard against runaway multi-result procedures |
| `maxDrainBytes` | `32 MiB` | how much of an abandoned result to discard before giving up |
| `maxDrainTimeMs` | `5 s` | time budget for that drain; ceiling `MAX_QUERY_DRAIN_TIME_MS` = 60 s |

Draining matters because a MySQL connection cannot be reused until the current result set is
fully consumed. When the caller stops early (row cap hit, user cancelled), the connector reads
and discards the remainder within the drain budget; if the budget is exceeded it reports
`truncationInterrupted` and the session is treated as unusable rather than silently desynchronized.

The other payload types are plain classes so they cross the Worker boundary predictably:
`QueryResultMeta` (`resultIndex`, `columns`, `hasRows`), `QueryRowChunk` (`resultIndex`,
`rowOffset`, `encodedBytes`, `rows`), `QueryTruncation` (`resultIndex`, `loadedRowCount`,
`loadedBytes`, `reason`), `QueryResultSummary` (per-result totals + `affectedRows`,
`lastInsertId`, `warningCount`, `truncated`, `status`), and `QueryExecutionSummary`
(whole-statement totals + `executionTimeMs`, `truncationInterrupted`,
`synchronizationDeadlineMs`, `status`). `estimateSqlValueBytes()` / `estimateSqlRowBytes()` /
`estimateSqlRowsBytes()` supply the byte accounting the budgets are measured against.

### 8.2 Transactions and session status

`setAutocommit()`, `commit()`, and `rollback()` each return a `DatabaseSessionStatus`
(`autocommit`, `inTransaction`). The connector does not guess this state: it reads
`SERVER_STATUS_AUTOCOMMIT` and `SERVER_STATUS_IN_TRANS` from the status flags of **every** OK
packet, so `connection.sessionStatus` also tracks transactions started by SQL the user typed
(`BEGIN`, `START TRANSACTION`) — not just those started through the API. `QueryResultSummary`
and `QueryExecutionSummary` carry `statusKnown` so a consumer can tell "not in a transaction"
apart from "the server did not tell us".

### 8.3 Execution control and cancellation

MySQL has no in-band cancel. `MySqlExecutionController` therefore opens a **second, separate
connection** (the *control connection*) and issues `KILL QUERY <connectionId>` against the
session id of the connection being cancelled — the same mechanism MySQL Workbench uses.

- `cancel(connectionHandle)` resolves the handle to a connection id and sends the KILL.
- `isInterruptionError(error)` classifies **MySQL error 1317** (`ER_QUERY_INTERRUPTED`) so the
  caller can present a cancelled/timed-out statement as such instead of as a server failure.
- `MySqlDriverFactory.ets:36` advertises `supportsGracefulCancel = true`. The path is
  implemented and exercised by the SQL editor, but the live cancel/reuse race tests are still
  outstanding — tracked as [roadmap C9](../roadmap.md#c9).

The Worker's `SessionRegistry` binds each cancellation to its statement and editor-session
instance. Completed or replaced work cannot receive a queued cancellation. After dispatch, that
editor session remains unavailable for reuse until cancellation settles; an uncertain control
failure invalidates it and waits for cleanup. These lifecycle checks do not change the driver's
handle-based contract or establish live-server cancellation evidence.

### 8.4 Diagnostics

`core/diagnostics/` is part of the HAR, not the app. `Index.ets:31-33` exports `Logger`,
`LogLevel`, `LogSink`, `LOG_DOMAIN`, and `LogTag`; `HilogSink` and `FileSink` remain internal
implementations. The connector logs through this façade so an embedding application gets protocol
tracing without pulling in app code. Redaction rules (passwords, salts, key material, and SQL text
are never logged) live in [../logging/design.md](../logging/design.md).

---

## 9. Configuration model

Consumed by the UI's connection manager ([../ui/design.md](../ui/design.md#2-connection-manager--dialog)). The connector owns the canonical shape.

**One common envelope, driver-owned options.** `ConnectionConfig` and the UI `ConnectionProfile` hold common identity/endpoint/context fields. `driverId` selects a factory; `driverOptionsJson` carries versioned driver-owned settings without expanding the common class for every PostgreSQL/MySQL/SQLite-specific option. Existing MySQL compatibility fields remain while callers migrate. Capability flags control which UI operations are available.

> **Worker boundary (decided).** The model types (`ConnectionConfig`, `SslConfig`, `QueryResult`, …) are **plain classes** — they keep their defaults/`validate()`/`clone()` and are **not** `@Sendable`, so they never have to satisfy ArkTS's `@Sendable` field restrictions (e.g. `collections.Map`). Instead, only small **flat `@Sendable` DTOs of primitives** cross the UI↔Worker bridge: a `TestRequest` (config fields + password) in, and an `RpcResponse` (ok / server version / family / TLS flag / typed error) out. The Worker re-creates the model classes from the DTO on its side. This keeps the canonical model ergonomic while satisfying `postMessage` structured-clone rules.

```typescript
export enum SslMode {
  DISABLED = 'disabled',
  PREFERRED = 'preferred',       // default — use TLS if the server supports it
  REQUIRED = 'required',         // fail if TLS unavailable
  VERIFY_CA = 'verify_ca',       // require + verify server cert against CA
  VERIFY_IDENTITY = 'verify_identity', // verify_ca + hostname match
}

export enum ConnectionConfigField {
  Name = 'name',
  Host = 'host',
  Port = 'port',
  User = 'user',
  ConnectTimeoutMs = 'connectTimeoutMs',
  ClientCredentials = 'clientCredentials',
  TlsVersions = 'tlsVersions'
}

export class ConnectionValidationIssue {
  field: ConnectionConfigField;
  error: OrcaSqlError;
  invalidValue?: string;
}

export class SslConfig {
  mode: SslMode = SslMode.PREFERRED;
  caCertPath?: string;
  clientCertPath?: string;
  clientKeyPath?: string;
  tlsVersions?: string[];        // e.g. ['TLSv1.2', 'TLSv1.3']
  cipherSuites?: string;
}

/**
 * Common connection envelope for every engine.
 */
export class ConnectionConfig {
  id: string = '';               // uuid
  name: string = '';             // display name
  group?: string;                // optional folder grouping
  driverId: string = 'mysql';    // engine tag → selects driver, protocol, auth, glyph

  // network core (server engines)
  host: string = '';
  port: number = 3306;           // seeded from the driver's default port
  user: string = '';
  // password is NOT stored here — only referenced; the secret lives in Asset Store Kit
  defaultSchema?: string;
  ssl: SslConfig = new SslConfig();

  // common knobs (sensible defaults)
  connectTimeoutMs: number = 10000;
  charset: string = 'utf8mb4';
  autocommit: boolean = true;
  compression: boolean = false;  // reserved; the driver does not negotiate compression

  // engine-specific (optional; only where the driver supports them)
  sqlMode?: string;                            // MySQL / MariaDB
  connectionAttributes?: Map<string, string>;  // MySQL / MariaDB
  filePath?: string;                           // file engines (e.g. SQLite, usesFile)
  driverOptionsJson: string = '{}';            // versioned driver-owned options

  /** Universal invariants; capability-gated fields
   *  (e.g. filePath for file engines) are layered by the caller using the driver flags. */
  validateIssues(): ConnectionValidationIssue[];
  validate(): OrcaSqlError[];    // issue errors in the same stable order
  clone(): ConnectionConfig;
}
```

`validateIssues()` returns every failed invariant in stable form order, pairing the neutral field
identifier with its `OrcaSqlError`. `validate()` remains backward-compatible by returning those same
errors in the same order. The connection dialog uses the field identifiers for inline warning
borders and messages without adding UI concepts to the HAR. Unsupported TLS-version issues also
carry the normalized rejected version in optional `invalidValue`, allowing callers to localize
that feedback without parsing or modifying the original diagnostic.

> **`SslMode` is enforced before credentials.** `PREFERRED` uses TLS only when the server offers
> it; `REQUIRED` and both verification modes fail if `CLIENT_SSL` is absent. `VERIFY_CA` uses the
> supplied PEM CA or the system trust store. `VERIFY_IDENTITY` additionally matches DNS SAN/CN
> or IP SAN against the configured host.

Connection metadata (everything except the password) is persisted with `@ohos.data.preferences`. The **password/key material is stored separately in the Asset Store Kit**, referenced by `ConnectionConfig.id`. See [../architecture.md](../architecture.md#5-security).

Profile recovery is fail-closed. `ConnectionStore` admits full-list writes only after a
successful load for the application storage directory. A missing Preferences key defaults to
`[]`; an explicitly saved empty list is also valid. Access/read failures, a non-string value,
invalid JSON, invalid profile fields (including unknown `DbKind` values), or missing/duplicate
identities fail recovery rather than yielding an empty or partial list. Legacy numeric identities
and SSL modes, absent-field defaults,
and removal of the retired `serverVersion` field remain supported.

The shell retains any previously displayed profiles and shows a persistent recovery error with
**Retry recovery**. New/edit/delete admission and persistence are blocked until retry successfully
loads the saved list; neither failure nor retry clears or replaces the stored payload. There is
no automatic reset. `RecoverableConnectionStore` uses an injectable storage port for deterministic
read-failure, malformed-payload, retry, and first-run tests; its production adapter owns the
Preferences access. This guard is separate from credential persistence and session teardown.

### Credential save safety

The dialog's save boundary distinguishes **keep** (`undefined`, unchanged on edit),
**replace** (nonempty string), and **remove** (an intentionally cleared password).
These are transient arguments, not fields in `ConnectionConfig` or the persisted profile.
`SecretStore.readPassword()` returns `null` only for an absent asset and rejects on read
errors or malformed secret data. Editing does not open the settings dialog after a read
failure; it displays a retry message instead of inventing an empty password.

`CredentialPersistence.ets` supplies the small injectable `PasswordStorage` boundary.
An existing secret is replaced with `asset.update`, never a remove/add pair.
The installed API-24 SDK declaration
`openharmony/ets/api/@ohos.security.asset.d.ts` documents
`update(query, attributesToUpdate)` as accepting asset plaintext in the new attributes,
with alias in the query. It also documents IPC and database errors, but does **not**
promise that a rejected operation leaves storage unchanged. Accordingly, a rejected
add/update/remove is followed by a read and restoration of the previous value if needed.
An unreadable previous credential prevents any mutation.

The lifecycle coordinator serializes saves, reads the previous credential before changing
it, and writes the non-secret profile only after the credential operation succeeds.
On profile persistence rejection it attempts **both** profile and credential restoration,
even if one restoration fails. The profile snapshot is captured when the queued persistence
operation actually begins, so it includes earlier completed saves/deletes. Restoration uses
the same awaited `ConnectionStore.saveAll` boundary as a normal write, including its flush.
Keep-intent saves never read or rewrite the credential.

`CredentialSaveError` reports credential/profile restoration failures explicitly with
fixed, secret-free text; the dialog remains open and no reconnect follows a failed save.
Previous credentials exist only in memory during the operation, never in Preferences,
profile JSON, or diagnostics. This is in-process compensation, not a cross-store crash
transaction: process termination between writes or an unavailable recovery store cannot
be represented as a successful rollback. Fake-store unit tests inject rejection before
and after secret mutation, partial profile writes, and failed compensation. Platform
durability across process/device failure is not claimed by those tests.

### Connection deletion recovery

`ConnectionProfileLifecycleCoordinator` serializes deletion with saves. Deletion follows the
existing execution, pending-command, and transaction authorization before profile teardown.
It then awaits `SecretStore.deletePassword()` and the non-secret profile-list write, including
its flush, before removing the displayed profile. The pending guard covers queued work and
both storage operations. The originating profile is checked again after asynchronous steps;
a stale callback cannot remove a replacement from the displayed list or start the next
storage operation. Context-change errors are not treated as profile-write failures. If the
originating profile was replaced or removed, its pending attempt discards its retry state
rather than offering deletion of the replacement. A live-context change with the original
profile still present retains recovery for any credential removal already completed.

Deletion does not read or restore passwords. An absent credential is deletable. If credential
removal rejects, the profile list is not written, and the fixed error text leaves the credential
state unconfirmed: the removal may already have taken effect. If the profile write rejects
after credential removal, the error reports that the password was removed, even when the
profile write took effect before rejecting. The displayed profile and **Retry Delete** remain
available, while connect, edit, and save for that profile stay blocked. A retry repeats removal
and persistence; unrelated profile saves remain serialized and retain the retry profile.
No backend error text or password is included in deletion diagnostics or retry state.

The retry state is in memory. After restart, recovery uses the stored profile list; a retained
profile may have no saved password. Deletion does not promise cross-store crash atomicity,
recreate a removed credential, or persist a password recovery journal. Registered native tests
use local credential/profile ports, including rejection before and after mutation. They do not
establish Asset Store or Preferences durability across process/device failure.

The UI's **`ConnectionProfile`** is the matching single display projection for all engines — derived from a `ConnectionConfig` plus its `DbDriver` (glyph / engine name) and runtime `ServerInfo` (server version), not stored per engine. See [../ui/design.md](../ui/design.md#2-connection-manager--dialog).

## 10. Connection lifecycle

`MySqlConnection` (`mysql/MySqlConnection.ets`, created via `createMySqlConnection()`) moves
through `Idle → Connecting → Authenticating → Ready → Querying → Closed | Error`.

`connectTimeoutMs` bounds the complete opening attempt, not each packet or protocol stage.
The deadline uses startup uptime rather than wall-clock time and includes TCP, the initial
handshake, TLS and identity verification, authentication exchanges, and initial autocommit setup.
The connection becomes `Ready` only after setup finishes within that budget. A timeout rejects
pending waits with `Timeout`, detaches the transport, and joins socket cleanup; late platform or
protocol results cannot complete the opening. Native close rejection or its 1-second deadline
is reported as a cleanup failure while preserving the opening error kind. Cleanup timeout does
not establish that the platform released its native resources.

The application carries the same absolute uptime deadline through TLS-permission activation,
Worker queueing, and opening. An editor's control and editor connections share that request
budget. Test Connection also includes its `COM_PING`; its temporary connection is closed before
the response. The RPC watchdog allows a further 5 seconds for cleanup and delivery, not additional
connection work. Request-specific cancellation removes only that attempt's sessions and control
reference, including when a successful Worker response arrives too late for the UI.

Deterministic Hypium tests drive the production connection and registry through stalled
handshake/auth/TLS/setup stages, delayed success, queued openings, shared-control ownership, and
rejected or non-settling cleanup. These tests do not establish live-server or device behavior.

The important rule is how failures are classified. A **`Server`-kind error** (an `ERR` packet —
bad SQL, missing table, permission denied) leaves the connection in **`Ready`**: the protocol is
still synchronized, so the session stays usable and the editor can just run the next statement.
Only faults that desynchronize or drop the stream (`Network`, `Protocol`, `Auth`) transition to
`Error`. Getting this wrong in either direction is expensive — treating a syntax error as fatal
would tear down the user's transaction; treating a framing error as recoverable would corrupt
every later result.

Buffered/streaming queries, `COM_PING`, and `COM_INIT_DB` all route post-write failures through the
same classifier. Fatal errors close the transport and clear the packet channel before propagating,
so a sequence or logical-packet rejection cannot leave unread bytes attached to a reusable session.

## 11. Error handling

- All protocol/transport failures map to a typed
  `OrcaSqlError { kind, code?, sqlState?, message }` (`core/model/OrcaSqlError.ets`) where
  `kind ∈ { Network, Tls, Auth, Protocol, Server, Timeout, Cancelled, Validation }`.
- Server `ERR` packets carry the MySQL error code + 5-char SQLSTATE + message, surfaced verbatim
  to the user.
- Buffered and streaming query failures log the typed error kind, optional numeric code, optional
  uppercase alphanumeric 5-char SQLSTATE, non-negative integer duration measured from immediately
  before command write, and a pseudonymous error token. They do not log SQL text or the server
  message.
- Error **1317** is special-cased by `DbExecutionController.isInterruptionError()` so a killed
  statement is reported as cancelled or timed out rather than as a server fault (§8.3).
- Connection state transitions to `Error` only on fatal faults, per §10; the UI offers reconnect.

## 12. References

- MySQL Client/Server Protocol (handshake, auth plugins, COM_QUERY, result sets).
- `mysql2` / `mysqljs` (MIT) — the protocol reference implementations this module ports.
- [Protocol test provenance](./protocol-test-provenance.md) — immutable upstream revisions and
  independent authentication vectors.
- HarmonyOS `@ohos.net.socket` (TCP/TLS) and Crypto Architecture Kit (`cryptoFramework`:
  SHA-1/256, RSA).
- [../roadmap.md](../roadmap.md#41-connector) — remaining connector work and known limitations.
