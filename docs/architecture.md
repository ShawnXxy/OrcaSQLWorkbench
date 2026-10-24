# OrcaSQL — Architecture & Technical Foundation

| | |
|---|---|
| **Project** | OrcaSQL — HarmonyOS database client |
| **Status** | MySQL v1 in progress — connector, object browser, SQL editor, bounded results, and MySQL 5.7/8.x/9.x server-metrics source selection are implemented; production-readiness and live compatibility evidence remain in the roadmap |
| **Last updated** | 2026-10-24 |
| **Target platform** | HarmonyOS NEXT (API 6.1.1 / API 24), Stage model, ArkTS |
| **Form factors** | `2in1` (PC) — primary, `tablet` — adaptive |
| **Scope** | System-wide architecture, ArkTS/HarmonyOS constraints, threading, security, and dependencies. Feature detail lives in the corresponding area design. |

> **Cross-cutting reference.** The frozen release scope is in [release/mysql-v1-acceptance.md](./release/mysql-v1-acceptance.md). For module detail see [connector/design.md](./connector/design.md), [ui/design.md](./ui/design.md), and [server-metrics/design.md](./server-metrics/design.md). The blocked server-metrics live matrix is in [server-metrics/evidence.md](./server-metrics/evidence.md); remaining work is in [roadmap.md](./roadmap.md).

---

## 1. Product overview

OrcaSQL is a native HarmonyOS database client — conceptually equivalent to **MySQL Workbench, DBeaver, and Navicat** — built for HarmonyOS tablets and PC/2in1 devices. It lets a DBA or developer connect to remote database servers, browse schema objects, run SQL, and inspect results.

- **Audience:** DBAs and developers who manage/maintain MySQL servers.
- **v1 product contract:** MySQL v1; MariaDB compatibility is experimental. Candidate fixtures cover MySQL 5.7, 8.0 before and after 8.0.22, 8.4 LTS, and 9.x. MariaDB does not block the MySQL release and is not offered as a separate selectable engine. MariaDB `ed25519` authentication and server metrics are unsupported. PostgreSQL would be a separate driver.

### 1.1 What we learned from existing clients

The three reference clients (Workbench / DBeaver / Navicat) converge on the same UX model, which OrcaSQL adopts:

1. **Connection management** — a list/grid of saved connections, plus a create/edit dialog with grouped tabs (*General / SSL / SSH / Advanced*) and a **Test Connection** action.
2. **Three-pane workspace** — a left object-navigator tree, a center tabbed work area (SQL editor + result grid), and a bottom output/log pane.
3. **Object browser** — hierarchical tree: *Connection → Databases → Tables / Views / Routines / Triggers / Events*.
4. **SQL editor** — syntax highlighting, autocomplete, multi-statement execution, formatting, and run / run-selection / stop.
5. **Result grid** — bounded, virtualized, sortable, filterable, exportable loaded results with honest execution statistics.
6. **Server admin/metrics** — status variables, system variables, process list, users & privileges.
7. **Transaction control** — auto/manual commit and commit/rollback.

---

## 2. Goals and non-goals

### 2.1 Goals (v1)

- Connect to MySQL over TCP, with **SSL/TLS** support and configurable connection variables.
- **Test**, **make**, and **save** connections securely.
- Browse databases, tables, and other objects like a normal DB client.
- A SQL editor with MySQL highlighting, parser hints, metadata completion, safe statement/script execution, and bounded result inspection.
- Adaptive UI that targets PC/2in1 first and degrades gracefully to tablet.

### 2.2 Non-goals (deferred)

- Data write-back / inline cell editing in the result grid.
- SSH tunneling (jump host). *(Socket stack does provide SOCKS5 proxy primitives we can leverage later.)*
- Prepared/binary protocol (`COM_STMT_*`), protocol compression, connection pooling.
- PostgreSQL driver, ER diagrams, import/export wizards, scheduled backups.
- A standalone external `orcasql` CLI binary. *(The core is kept reusable so a CLI/REPL can be added later at low cost.)*

---

## 3. Connecting to MySQL from HarmonyOS

This is the central technical question that shaped the whole architecture. The connector's internal design is in [connector/design.md](./connector/design.md); this section captures *why* it is built the way it is.

### 3.1 Why we cannot reuse a Node.js MySQL driver as-is

ArkTS uses TypeScript **syntax**, but it is **not** Node.js:

- HarmonyOS runs ArkTS on the **ArkCompiler runtime (AOT-compiled)** — there is **no Node.js/V8 runtime** on the device, and **no npm runtime module resolution**.
- Node drivers such as `mysql2`/`mysql` depend on Node core modules — `net`, `tls`, `crypto`, `stream`, `Buffer`, `process`, `zlib` — **none of which exist** on HarmonyOS. HarmonyOS provides differently-shaped Kits instead.
- ArkTS additionally **forbids at compile time** several dynamic JS features those drivers rely on: prototype assignment, `Function.call/apply/bind`, `globalThis`, dynamic `require`, structural typing, indexed signatures, and "restricted standard libraries" (per Huawei's *TypeScript to ArkTS Cookbook*).

> **Conclusion:** a Node MySQL driver will not even compile, let alone find a TCP/TLS stack, on HarmonyOS.

### 3.2 What HarmonyOS *does* give us (verified)

| Need | HarmonyOS capability | Module |
|---|---|---|
| Raw TCP | `TCPSocket` (since API 7), `ArrayBuffer` send/receive | `@ohos.net.socket` (`@kit.NetworkKit`) |
| TLS / SSL | `TLSSocket`, incl. upgrading an existing `TCPSocket` to TLS (API 11+) | `@ohos.net.socket` |
| Hashing (auth) | SHA-1, SHA-256 message digests | `@kit.CryptoArchitectureKit` (`cryptoFramework`) |
| Public-key crypto (auth) | RSA encrypt (OAEP/PKCS1) | `@kit.CryptoArchitectureKit` |
| Binary buffers | `buffer`, `Uint8Array`, `DataView` | `@kit.ArkTS` (`buffer`) |
| Compression (future) | zlib | `@ohos.zlib` |
| Secure secret storage | credential vault (HUKS-backed) | Asset Store Kit (`@ohos.security.asset`) |
| Background work | Worker / TaskPool | `@ohos.worker` / `@kit.ArkTS` taskpool |
| Proxy (future) | SOCKS5 proxy options on sockets | `@ohos.net.socket` `ProxyOptions` |

Workbench consumes the independent ArkDB MySQL HAR, which maps these HarmonyOS Kits to the driver's public interface.

### 3.3 Chosen approach — Pure ArkTS connector (port, don't rewrite)

ArkDB implements the **MySQL wire protocol in pure ArkTS**, on top of HarmonyOS sockets + crypto. Its protocol implementation originated as a **port of the MIT-licensed JS drivers** (`mysql2` / `mysqljs`), rather than a rewrite from the raw specification:

- Packet layouts, the auth scramble algorithms, and type decoders are **portable pure computation** — they carry over directly.
- Only the **I/O + crypto + buffer glue** is rewritten against HarmonyOS Kits (`net`→`TCPSocket`/`TLSSocket`, `crypto`→`cryptoFramework`, `Buffer`→`buffer`/`Uint8Array`).
- `mysql2`/`mysqljs` are **MIT-licensed**, so adaptation is license-safe (unlike GPL `libmysqlclient`).

**Alternatives considered and rejected:**

| Approach | Verdict | Reason |
|---|---|---|
| **Pure ArkTS (port MIT driver)** | **Chosen** | Portable, sandbox-clean, no native build, license-safe, maintainable. |
| Native C/C++ (MariaDB Connector/C) via NDK + NAPI | Rejected for v1 | Heavy cross-compilation/ABI burden; LGPL/GPL licensing care; performance not yet needed. |
| Proxy / HTTP gateway translating HTTP↔MySQL | Rejected | Requires hosting infra; not a true standalone client. |

---

## 4. System architecture

### 4.1 Component view

```mermaid
flowchart TB
  subgraph UI["entry — ArkUI (UI thread)"]
    Shell[App Shell / Navigation]
    ConnMgr[Connection Manager UI]
    Browser[Object Browser]
    Editor[SQL Editor - CodeMirror in Web]
    Grid[Result Grid]
    Metrics[Server Metrics]
  end

  subgraph BR["Worker RPC Bridge"]
    RPC[EngineRpcClient]
    Registry[DriverRegistry]
  end

  subgraph CORE["@arkdb/mysql HAR — Worker thread"]
    Contracts[DbConnection / DbDriverFactory / MetadataProvider / ServerMetricsProvider]
    Factory[MySqlDriverFactory]
    Conn[MySqlConnection]
    Metadata[MySqlMetadataProvider]
    MetricProvider[MySqlServerMetricsProvider]
    Proto[Protocol: framing + packet codec]
    Auth[Auth: native / caching_sha2]
    Cmd[Command + Result-set parser]
    Types[Type mapping]
    Tx[Transport: TCPSocket / TLSSocket]
  end

  Secure[[Asset Store Kit / HUKS]]
  DB[(MySQL / MariaDB)]

  ConnMgr --> RPC
  Editor --> RPC
  Browser --> RPC
  Metrics --> RPC
  RPC <--> Registry
  Registry --> Factory --> Contracts
  Factory --> Conn
  Factory --> Metadata
  Factory --> MetricProvider
  Metadata --> Conn
  MetricProvider --> Conn
  Conn --> Proto --> Tx
  Conn --> Auth
  Conn --> Cmd --> Types
  Tx <--> DB
  ConnMgr -. save/load secrets .-> Secure
```

### 4.2 Module layout

One local HarmonyOS module consumes an independently distributed HAR. Documentation is organized by feature area; `entry/README.md` provides the application file map.

| Module | Type | Responsibility |
|---|---|---|
| `entry` | `entry` HAP | ArkUI app: shell, connection manager, browser, editor, result grid, and Server Metrics page. |
| `libs/arkdb-mysql-1.0.2.har` | External bytecode HAR | ArkDB's headless `@arkdb/mysql` interface and implementation, including metadata, metrics and diagnostics. Not a local build module. |

> Driver implementation and tests live in [ArkDB](https://github.com/OrcaSQL-Workbench/ArkDB), serving HarmonyOS consumers independently of Workbench. The app imports only **`@arkdb/mysql`**; see [§4.4](#44-reusability--distribution-portability-contract).

**Source layout** (current):

```
OrcaSQL/
├─ docs/                        # this documentation (mirrors the modules below)
├─ entry/                       # ArkUI app (HAP)  ── docs/ui/
│  └─ src/main/
│     ├─ ets/
│     │  ├─ app/                # abilities, Index composition, shell chrome
│     │  ├─ features/
│     │  │  ├─ connections/     # connection UI, models, persistence, driver descriptors
│     │  │  ├─ object-browser/  # SideNav + tree model
│     │  │  ├─ sql-editor/*      # documents, workspace, result/history UI, private stores
│     │  │  └─ server-metrics/*  # metrics page, state, and controller
│     │  ├─ infrastructure/
│     │  │  ├─ driver/          # concrete factory composition root
│     │  │  ├─ rpc/             # EngineRpcClient + @Sendable messages
│     │  │  ├─ metadata/*        # shared cross-feature metadata catalog
│     │  │  └─ metrics/*         # bounded metrics RPC DTOs and codec
│     │  ├─ shared/             # cross-feature theme/primitives
│     │  └─ workers/            # engine.worker.ets + queued session/stream registries
│     ├─ resources/rawfile/editor/   # generated local CodeMirror bundle
│     └─ module.json5           # + ohos.permission.INTERNET
└─ libs/                       # immutable external dependencies
   └─ arkdb-mysql-1.0.2.har     # checksum/source pin: release/config/arkdb-driver.json
```

### 4.3 Threading model

- HarmonyOS docs explicitly warn that socket/network work must run **off the UI thread**.
- The ArkDB driver runs inside an app-owned **ArkTS `Worker`** (long-lived, stateful — better than `TaskPool`, which is for stateless short tasks). One Worker manages N connections.
- The UI talks to the Worker through `EngineRpcClient`, using flat `@Sendable` request, response, and event DTOs. Live connector classes never cross the boundary.
- `SessionRegistry` owns browser, editor, control, and dedicated metrics sessions. A per-session promise queue prevents overlapping commands on one connection while independent sessions can progress concurrently. Each profile has at most one `metrics:<profileId>` session; it has its own `DbConnection` and `ServerMetricsProvider`.
- Stream events carry their profile, session, run, and statement identity. The UI drops stale or detached callbacks and acknowledges each bounded row chunk before the Worker continues.
- Metrics use versioned flat `@Sendable` request and response envelopes, not stream events. The Worker and UI strictly bound and decode every payload before it reaches metrics state; a response must match its profile, session, and request identity. The feature detail is in [server-metrics/design.md](./server-metrics/design.md).
- The SQL editor's detailed lifecycle, persistence, cancellation, and result ownership belong in [sql-editor/design.md](./sql-editor/design.md); metadata cache behavior belongs in [object-browser/design.md](./object-browser/design.md).

The repository-only connector evidence check lives in [connector/evidence/README.md](./connector/evidence/README.md) and runs via `npm run check:connector-evidence`. A passing check confirms the stored document shape, blocked-row scaffolding, artifact path/SHA-256 rules, and privacy constraints. It does **not** validate live compatibility. C4, C5, C9, and C10 verdicts require exercising the production `ConnectionDialog` → `EngineRpcClient` → Worker → `MySqlConnection` path on approved physical API-24 devices against operator-verified isolated synthetic fixtures.

### 4.4 Reusability & distribution (portability contract)

The connector is developed in **ArkDB**, independently of this application. Workbench consumes the published **`@arkdb/mysql@1.0.2` engineering-preview HAR** from `libs/`, with an explicit source commit and SHA-256 in `release/config/arkdb-driver.json`. The archive includes its Apache-2.0 license and upstream MIT notices. It embeds ArkDB's shared core in one self-contained HAR; Workbench does not install a separate `@arkdb/core` package or other database drivers.

The public interface is the seam: `DbConnection`, `DbDriverFactory`, `MetadataProvider`, `ServerMetricsProvider`, execution control, capabilities and driver models. Only `entry/.../infrastructure/driver/DriverRegistry.ets` selects a concrete factory. Deep imports and copied protocol code are not consumer contracts.

Saved profile metadata, credentials, names, localized validation, driver selection and Worker orchestration remain app-owned. They are not restored as fields or compatibility aliases in ArkDB. The public error model is `ArkDbError` / `ArkDbErrorKind`; profile-name validation is combined with driver issues in `ConnectionFormValidation.ets`, and application log tags live in `AppLogTag.ets`.

`npm run check:arkdb-driver` verifies the immutable dependency and the single app build module before native builds. The production-source fingerprint includes the HAR and pin. Upgrades require the matching archive, pin, dependency and workflow artifact paths, followed by OHPM restore and application validation. Driver implementation changes and tests belong upstream; Workbench consumes a new verified artifact instead of falling back to local source. See [connector integration](connector/design.md).

---

## 5. Security

- **Permissions:** `entry/src/main/module.json5` requests `ohos.permission.INTERNET` for database sockets and `ohos.permission.FILE_ACCESS_PERSIST` so user-selected document/certificate URI access can be retained.
- **Credential storage:** passwords use the **Asset Store Kit (HUKS-backed)** — never plaintext preferences, persisted profiles or driver `ConnectionConfig`.
- **TLS verification:** honor `SslMode` strictly — `VERIFY_CA` validates the server certificate chain against the supplied CA; `VERIFY_IDENTITY` additionally checks the hostname. `DISABLED`/`PREFERRED`/`REQUIRED` follow MySQL semantics.
- **No `LOCAL INFILE`:** the client refuses server `LOCAL INFILE` requests (prevents a malicious/compromised server from reading local files).
- **SQL injection scope:** the SQL editor runs user-authored SQL by design. For *app-generated* statements (object browser, metrics), use parameter/identifier escaping (sqlstring-style), and prepared statements once the binary protocol lands.
- **Local SQL privacy:** recoverable drafts and capped per-statement history live only under `filesDir/sql-editor-private`, which is explicitly excluded from backup/restore. Their schemas cannot represent credentials, result rows/parameter values, runtime sessions, or resumable transaction state; SQL text is never logged.
- **Metrics privacy:** metric values, derived rates, raw metrics payloads, metric SQL, raw server errors, process data, replication-source fields, users, hosts, database names, and process identifiers are neither logged nor persisted. Metrics state retains only current and preceding successful samples in memory.
- **Secrets in logs:** passwords, salts, and key material must never be logged. Protocol tracing (debug) redacts the auth phase.

---

## 6. Dependencies

| Dependency | Use | Notes |
|---|---|---|
| `@arkdb/mysql` | Headless database driver | Pinned external bytecode HAR; Apache-2.0 with retained MIT notices |
| `@kit.NetworkKit` (`@ohos.net.socket`) | TCP/TLS transport | system |
| `@kit.CryptoArchitectureKit` (`cryptoFramework`) | SHA-1/256, RSA for auth | system |
| `@kit.ArkTS` (`buffer`, `worker`, taskpool) | buffers + threading | system |
| `@kit.CoreFileKit` (`fileIo`) | atomic private draft recovery and rotating logs | system |
| Asset Store Kit (`@ohos.security.asset`) | secure credential storage | system |
| `@ohos.data.preferences` | connection metadata persistence | system |
| CodeMirror 6 (+ `@codemirror/lang-sql`) | SQL editor (bundled assets) | MIT, vendored into `rawfile` |
| `sql-formatter` | MySQL-aware editor formatting (bundled with CodeMirror assets) | MIT; stored programs/custom delimiters are explicitly unsupported |
| Ported `mysql2`/`mysqljs` protocol logic | basis of the ArkTS connector | MIT — adapted, not run as-is |

The HAR has no third-party runtime package dependencies; Workbench consumes it as an application dependency.

---

## 7. Verification boundaries

- Node-based architecture and SQL-editor web checks run in CI.
- Workbench's ArkTS/Hypium suites consume the HAR interface and run locally through `npm run test:ohos`. Driver implementation tests run in ArkDB.
- Live server, target-device, TLS, cancellation-race, supported-MySQL-version, experimental MariaDB, and server-metrics compatibility evidence is not reproducible from CI today. The authoritative pending checks and limitations are in [roadmap §4](./roadmap.md#4-pending-backlog) and [§5](./roadmap.md#5-current-limitations).
- Commands and contributor expectations belong in [contributing.md](./contributing.md#4-checks-and-tests).

---

## 8. References

- HarmonyOS `@ohos.net.socket` (TCP/TLS, SOCKS5 proxy) — Network Kit.
- HarmonyOS Crypto Architecture Kit (`cryptoFramework`) — SHA-256 MD, RSA.
- Huawei *Introduction to ArkTS* and *TypeScript to ArkTS Cookbook* (language constraints).
- MySQL Client/Server Protocol (handshake, auth plugins, COM_QUERY, result sets).
- `mysql2` / `mysqljs` (MIT) — protocol reference implementations to port.
