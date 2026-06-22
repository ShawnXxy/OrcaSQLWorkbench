# Connector — Design (`orcasql_core`)

| | |
|---|---|
| **Module** | `connector` — the headless MySQL/MariaDB engine |
| **Code (when built)** | `orcasql_core/` (HAR, UI-free) |
| **Companion docs** | [plan.md](./plan.md) (build phases) · [../architecture.md](../architecture.md) (system context) · [../ui/design.md](../ui/design.md) (consumer) |
| **Last updated** | 2026-06-22 |

The connector implements the **MySQL wire protocol in pure ArkTS** over HarmonyOS sockets + crypto, by porting the protocol layer of the MIT-licensed `mysql2`/`mysqljs`. For *why* this approach (vs Node drivers or native C), see [../architecture.md](../architecture.md#3-connecting-to-mysql-from-harmonyos). This module is **headless** — no UI imports — so it stays independently testable and reusable (future CLI/REPL, ohpm release).

---

## 1. Layered design

```
MySqlConnection (public API)
  └─ Command layer      COM_QUERY / COM_QUIT / COM_PING / COM_INIT_DB, result-set parser
       └─ Auth layer    handshake parse, capability negotiation, native / caching_sha2, auth-switch
            └─ Protocol  packet framing (3-byte length + 1-byte sequence), length-encoded codecs
                 └─ Transport  TCPSocket / TLSSocket wrapper, receive buffering
```

## 2. Transport layer

- Wrap `socket.constructTCPSocketInstance()`; `connect({ address, port })`; `on('message')` accumulates `ArrayBuffer` chunks into a rolling receive buffer.
- TCP delivers a **byte stream**, not packets — the protocol layer is responsible for reassembling MySQL packets from arbitrary chunk boundaries.
- **TLS upgrade (load-bearing):** MySQL SSL behaves like STARTTLS — connect plain, read the server handshake, then upgrade the *same* connection to TLS before sending credentials. HarmonyOS supports this via `socket.constructTLSSocketInstance(tcpSocket)` (API 11+), which wraps an existing connected `TCPSocket`. **⚠ This must be validated by a focused spike in connector P3** (see [risks in architecture.md](../architecture.md#8-risks--open-questions)); if the binding overload behaves differently than documented, the SSL feature depends on it.

## 3. Packet framing

Every MySQL packet = `[3-byte little-endian payload length][1-byte sequence id][payload]`. The codec provides:

- `readLenEncInt()` / `writeLenEncInt()` — length-encoded integers (1/3/4/9-byte forms).
- `readLenEncStr()` / `writeLenEncStr()` — length-encoded strings.
- Fixed-width LE integer read/write, null-terminated strings, and `0xfb` = NULL sentinel.

## 4. Handshake & capability negotiation

1. Read **Initial Handshake Packet (protocol v10):** server version, connection id, **auth-plugin-data (salt, ~20 bytes)**, server capability flags, default charset, status flags, **auth plugin name**.
2. Compute the **client capability flags** we assert: `CLIENT_PROTOCOL_41`, `CLIENT_SECURE_CONNECTION`, `CLIENT_PLUGIN_AUTH`, `CLIENT_DEPRECATE_EOF`, `CLIENT_CONNECT_WITH_DB` (when a default schema is set), `CLIENT_SSL` (when TLS is negotiated), and `CLIENT_LONG_PASSWORD`.
3. **MariaDB note:** version string is prefixed `5.5.5-` (e.g. `5.5.5-10.11.x-MariaDB`); strip the prefix when detecting server family/version.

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

- **`mysql_native_password`** (5.7, MariaDB, legacy): `SHA1(pwd) XOR SHA1(salt · SHA1(SHA1(pwd)))`.
- **`caching_sha2_password`** (MySQL 8.x/9.x default):
  - *fast path:* `SHA256(pwd) XOR SHA256(SHA256(SHA256(pwd)) · salt)`; server may answer fast-auth-success.
  - *full path:* over TLS, send the cleartext password; over a plaintext channel, request the server RSA public key and send `RSA-OAEP(pwd XOR salt)` via `cryptoFramework`.
- **`auth-switch-request`:** recompute the auth response with the new plugin + salt.
- **MariaDB `ed25519`:** out of scope for v1 (deferred).

## 6. Command & result-set parsing

- **`COM_QUERY`** sends text SQL. The first response packet is one of:
  - `0x00` **OK packet** → `{ affectedRows, lastInsertId, statusFlags, warnings }`.
  - `0xFF` **ERR packet** → `{ code, sqlState, message }` (surfaced as a typed error).
  - `0xFB` **LOCAL INFILE** → rejected in v1 (security; not supported).
  - otherwise a **column count** (length-encoded int), followed by:
    - N **column-definition packets** (name, table, type, charset, length, flags, decimals),
    - row packets (**text protocol** — each field is a length-encoded string, `0xfb` = NULL),
    - terminated by an **OK/EOF** packet (status flags signal more result sets, etc.).
- Also implemented: `COM_QUIT`, `COM_PING`, `COM_INIT_DB` (USE).

## 7. Type mapping (text protocol → ArkTS)

| MySQL type | ArkTS value | Notes |
|---|---|---|
| TINYINT, SMALLINT, MEDIUMINT, INT, YEAR | `number` | |
| BIGINT | `bigint` | string if unsigned > 2^63−1 |
| DECIMAL / NEWDECIMAL | `string` | preserve precision |
| FLOAT, DOUBLE | `number` | |
| BIT | `Uint8Array` | |
| DATE, DATETIME, TIMESTAMP, TIME | `string` | ISO text; Date conversion is opt-in (TZ-safe default) |
| CHAR, VARCHAR, TEXT, ENUM, SET, JSON | `string` | decoded per column charset (utf8mb4 default) |
| BINARY, VARBINARY, BLOB, GEOMETRY | `Uint8Array` | |
| NULL | `null` | |

## 8. Public API (shape)

```typescript
export interface MySqlConnection {
  connect(): Promise<void>;
  ping(): Promise<void>;
  query(sql: string): Promise<QueryResult>;
  useDatabase(name: string): Promise<void>;
  close(): Promise<void>;
  readonly state: ConnectionState;          // Idle | Connecting | Authenticating | Ready | Querying | Closed | Error
  readonly serverInfo: ServerInfo;          // version, family (MySQL|MariaDB), capabilities, charset
}

export interface QueryResult {
  columns: ColumnDef[];
  rows: SqlValue[][];
  affectedRows?: number;
  lastInsertId?: bigint;
  warningCount?: number;
  executionTimeMs: number;
}

export type SqlValue = string | number | bigint | Uint8Array | null;
```

> **Shape vs implementation.** The interface above is the *contract*; `MySqlConnection` ships as a **concrete class** instantiated through a `createMySqlConnection(config): MySqlConnection` **factory** (so construction stays internal and swappable). Consumers depend on the shape, not the constructor.

This public barrel **is the package's entire contract** — consumers (the app today, any other HarmonyOS project later) import only from the package name (`@arkdb/mysql`), never internal paths, so the driver swaps from in-repo source (`file:../orcasql_core`) to an ohpm/GitHub package with **no change to connection code**. See the portability contract in [../architecture.md](../architecture.md#44-reusability--distribution-portability-contract).

---

## 9. Configuration model

Consumed by the UI's connection manager ([../ui/design.md](../ui/design.md#2-connection-manager--dialog)). The connector owns the canonical shape.

**One universal type for every engine.** A single `ConnectionConfig` (and a single UI `ConnectionProfile`) holds the *superset* of fields any engine could need; each engine uses only the fields relevant to it, gated by the driver's capability flags (`DbDriver` — `supportsSsl` / `supportsSchema` / `usesFile` / …). Adding an engine therefore needs **no new config/profile type** — at most one extra optional field for a genuinely new knob. These are **classes** (not interfaces) so defaults, validation, and `clone()` live in one reusable place.

> **Worker boundary (decided).** The model types (`ConnectionConfig`, `SslConfig`, `QueryResult`, …) are **plain classes** — they keep their defaults/`validate()`/`clone()` and are **not** `@Sendable`, so they never have to satisfy ArkTS's `@Sendable` field restrictions (e.g. `collections.Map`). Instead, only small **flat `@Sendable` DTOs of primitives** cross the UI↔Worker bridge: a `TestRequest` (config fields + password) in, and an `RpcResponse` (ok / server version / family / TLS flag / typed error) out. The Worker re-creates the model classes from the DTO on its side. This keeps the canonical model ergonomic while satisfying `postMessage` structured-clone rules.

```typescript
export enum SslMode {
  DISABLED = 'disabled',
  PREFERRED = 'preferred',       // default — use TLS if the server supports it
  REQUIRED = 'required',         // fail if TLS unavailable
  VERIFY_CA = 'verify_ca',       // require + verify server cert against CA
  VERIFY_IDENTITY = 'verify_identity', // verify_ca + hostname match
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
 * The single universal connection definition for ALL engines.
 * Common core = used by every engine; the optional blocks are used only by
 * engines whose DbDriver capability flags enable them. No per-engine subtypes.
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
  compression: boolean = false;  // future

  // engine-specific (optional; only where the driver supports them)
  sqlMode?: string;                            // MySQL / MariaDB
  connectionAttributes?: Map<string, string>;  // MySQL / MariaDB
  filePath?: string;                           // file engines (e.g. SQLite, usesFile)
  // …future: authSource/replicaSet (Mongo), searchPath (PostgreSQL), …

  /** Universal invariants (name/host/port/user); capability-gated fields
   *  (e.g. filePath for file engines) are checked against the driver flags. */
  validate(): OrcaSqlError[] { /* … */ return []; }
  clone(): ConnectionConfig { /* … */ return this; }
}
```

Connection metadata (everything except the password) is persisted with `@ohos.data.preferences`. The **password/key material is stored separately in the Asset Store Kit**, referenced by `ConnectionConfig.id`. See [../architecture.md](../architecture.md#5-security).

The UI's **`ConnectionProfile`** is the matching single display projection for all engines — derived from a `ConnectionConfig` plus its `DbDriver` (glyph / engine name) and runtime `ServerInfo` (server version), not stored per engine. See [../ui/design.md](../ui/design.md#2-connection-manager--dialog).

## 10. Error handling

- All protocol/transport failures map to a typed `OrcaSqlError { kind, code?, sqlState?, message }` where `kind ∈ { Network, Tls, Auth, Protocol, Server, Timeout, Cancelled, Validation }`.
- Server `ERR` packets carry the MySQL error code + 5-char SQLSTATE + message, surfaced verbatim to the user.
- Connection state transitions to `Error` on fatal faults; the UI offers reconnect.

## 11. References

- MySQL Client/Server Protocol (handshake, auth plugins, COM_QUERY, result sets).
- `mysql2` / `mysqljs` (MIT) — protocol reference implementations to port.
- HarmonyOS `@ohos.net.socket` (TCP/TLS) and Crypto Architecture Kit (`cryptoFramework`: SHA-1/256, RSA).
