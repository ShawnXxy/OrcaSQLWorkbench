# OrcaSQL — Architecture & Technical Foundation

| | |
|---|---|
| **Project** | OrcaSQL — HarmonyOS database client |
| **Status** | v1 in progress — authoring, streaming, virtual results, transactions, graceful cancellation/timeout, and recovery are API-24/Azure MySQL verified; broader device gates remain; TLS paused |
| **Last updated** | 2026-07-23 |
| **Target platform** | HarmonyOS NEXT (API 6.1.1 / API 24), Stage model, ArkTS |
| **Form factors** | `2in1` (PC) — primary, `tablet` — adaptive |
| **Scope** | System-wide architecture, the ArkTS/HarmonyOS analysis, threading, security, dependencies, and risks. Module-specific design lives under each module folder. |

> **Cross-cutting reference.** For module detail see [connector/design.md](./connector/design.md) and [ui/design.md](./ui/design.md); for the build order see [roadmap.md](./roadmap.md).

---

## 1. Product overview

OrcaSQL is a native HarmonyOS database client — conceptually equivalent to **MySQL Workbench, DBeaver, and Navicat** — built for HarmonyOS tablets and PC/2in1 devices. It lets a DBA or developer connect to remote database servers, browse schema objects, run SQL, inspect results, and review server health.

- **Audience:** DBAs and developers who manage/maintain MySQL servers.
- **v1 engine:** MySQL (8.x/9.x, 5.7). MariaDB and PostgreSQL are later drivers that reuse the same architecture (the engine already speaks the MariaDB-compatible wire protocol, but MariaDB is not offered as a selectable engine yet).
- **Current next milestone:** implement the [SQL editor + bounded result workspace](./sql-editor/design.md) on the working connection/object-browser foundation. Server metrics follow it.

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

There is **no off-the-shelf network MySQL client** in the OpenHarmony package registry (ohpm only has local-`relationalStore`/SQLite ORMs). So we build the connector ourselves.

### 3.3 Chosen approach — Pure ArkTS connector (port, don't rewrite)

We implement the **MySQL wire protocol in pure ArkTS**, on top of HarmonyOS sockets + crypto. Crucially, we **do not write the protocol from scratch off the raw spec** — we **port the protocol layer of an MIT-licensed JS driver** (`mysql2` / `mysqljs`), because:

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
  end

  subgraph BR["Worker RPC Bridge"]
    RPC[EngineRpcClient]
    Registry[DriverRegistry]
  end

  subgraph CORE["@arkdb/mysql HAR — Worker thread"]
    Contracts[DbConnection / DbDriverFactory / MetadataProvider]
    Factory[MySqlDriverFactory]
    Conn[MySqlConnection]
    Metadata[MySqlMetadataProvider]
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
  RPC <--> Registry
  Registry --> Factory --> Contracts
  Factory --> Conn
  Factory --> Metadata
  Metadata --> Conn
  Conn --> Proto --> Tx
  Conn --> Auth
  Conn --> Cmd --> Types
  Tx <--> DB
  ConnMgr -. save/load secrets .-> Secure
```

### 4.2 Module layout

Two HarmonyOS modules, aligned 1:1 with the doc folders ([docs/connector/](./connector/design.md) ↔ `orcasql_core`, [docs/ui/](./ui/design.md) ↔ `entry`).

| Module | Type | Responsibility |
|---|---|---|
| `entry` | `entry` HAP | ArkUI app: shell, connection manager, browser, editor, grid, metrics. |
| `orcasql_core` | `har` (shared library) | Database-neutral contracts/services under `core/` plus the MySQL/MariaDB implementation under `mysql/`. **No UI imports**; published today as **`@arkdb/mysql`**. |

> Keeping `orcasql_core` UI-free is what makes a future CLI/REPL or an ohpm-published library essentially free. It ships as the package **`@arkdb/mysql`** (build module/folder `orcasql_core`); see [§4.4](#44-reusability--distribution-portability-contract) for the portability contract that guarantees zero-change extraction.

**Source layout** (current; `*` marks planned items, built out across the phases in [roadmap.md](./roadmap.md)):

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
│     │  │  └─ sql-editor/*      # documents, workspace, result/history UI, private stores
│     │  ├─ infrastructure/
│     │  │  ├─ driver/          # concrete factory composition root
│     │  │  ├─ rpc/             # EngineRpcClient + @Sendable messages
│     │  │  └─ metadata/*        # shared cross-feature metadata catalog (planned)
│     │  ├─ shared/             # cross-feature theme/primitives
│     │  └─ workers/            # engine.worker.ets + SessionRegistry* (planned)
│     ├─ resources/rawfile/editor/   # generated local CodeMirror bundle
│     └─ module.json5           # + ohos.permission.INTERNET
└─ orcasql_core/                # shared library (HAR) — headless engine  ── docs/connector/
   └─ src/main/ets/
      ├─ core/                  # database-neutral, extractable boundary
      │  ├─ connection/         # DbConnection
      │  ├─ driver/             # DbDriverFactory + capabilities
      │  ├─ metadata/           # neutral metadata provider/models
      │  ├─ model/              # config, context, results, server info, errors
      │  ├─ diagnostics/        # Logger + sinks
      │  └─ transport/          # reusable TCP byte stream
      └─ mysql/                 # MySQL/MariaDB implementation
        ├─ MySqlConnection.ets
        ├─ driver/             # MySqlDriverFactory
        ├─ metadata/           # MySQL metadata SQL
        ├─ auth/               # native + caching_sha2 + auth-switch
        ├─ command/            # COM_* + result-set parser
        ├─ protocol/           # MySQL packet framing/codecs/constants
        └─ value/              # native type → SqlValue mapping
```

### 4.3 Threading model

- HarmonyOS docs explicitly warn that socket/network work must run **off the UI thread**.
- `orcasql_core` runs inside an **ArkTS `Worker`** (long-lived, stateful — better than `TaskPool`, which is for stateless short tasks). One Worker manages N connections.
- **Implemented now:** the UI talks to the Worker through a Promise-based request/response layer. `EngineRpcClient` posts flat `@Sendable` DTOs; `SessionRegistry` owns queued browser connections and matching `MetadataProvider` instances selected through `DriverRegistry`.
- **SQL-authoring foundation:** the workspace mounts one generated local CodeMirror bundle through `CodeEditorHost`; native activation revisions swap retained per-tab `EditorState`s without recreating `Web`, and tab-addressed snapshots prevent delayed-timer cross-talk. `Index` owns `WorkspaceViewModel` for global mixed-profile tab metadata and `WorkspaceExecutionRegistry` for immutable profile-bound per-tab coordinators, results, RPC handles, ACKs, and status. Every RPC and stream callback captures its originating profile/context, allowing independent cross-profile concurrency while active-tab connection/schema changes safely close and replace only that tab's idle session. Each tab's schema is threaded into editor-session creation, completion context, and history. Catalog invalidation emits a scoped profile-generation signal that refreshes mounted completion metadata, invalidates older native completion promises, and marks loaded navigator nodes stale without collapsing them; per-node metadata and connection versions suppress obsolete/detached browser results without conflating authentication with cache invalidation, and accepted DDL conservatively invalidates the full profile cache. System Open/Save/Save As uses bounded UTF-8 URI I/O; Save writes only a fresh addressed Web snapshot and falls back to Save As when prior URI access expires. History Run submits one exact recorded statement through native execution without Web replanning; Preferences persist capture, retention, keyword case, pane mode/height, and narrow primary choice while SQL remains in the backup-excluded private history file. Maximized and narrow one-pane results retain the Web host at zero size rather than recreating it; normal-mode pan resizing clamps against measured body height. Tab close resolves execution/command/transaction/dirty state before session, registry, manifest, and Web cleanup; target-device mixed-profile/remount validation remains.
- **Engine foundation:** neutral `DbConnection` exposes streaming and transaction methods, and MySQL streams bounded acknowledged chunks, consumes multiple results, and normalizes transaction status. UI stream events, ACK backpressure, transaction commands, timeout intent, and guarded force disconnect are wired through the Worker RPC layer.

```mermaid
sequenceDiagram
  participant UI as UI thread (ArkUI)
  participant W as Worker (orcasql_core)
  participant DB as MySQL
  UI->>W: postMessage {id, op:"connect", cfg}
  W->>DB: TCP connect + handshake + auth
  DB-->>W: OK
  W-->>UI: {id, result:"connected"}
  UI->>W: postMessage {id2, op:"listObjects", session, context}
  W->>DB: provider-owned metadata query
  DB-->>W: result set
  W-->>UI: {id2, dataJson, typed error fields}
```

#### SQL-editor runtime extension (planned)

The SQL editor extends rather than bypasses this boundary:

1. Neutral `DbConnection` gains bounded `queryStream`, transaction operations, and normalized session status. Buffered `query()` remains as a collector for metadata callers.
2. `SessionRegistry` owns browser/editor/control sessions and a strict promise queue per session. Different sessions may progress concurrently; one connection never processes overlapping commands.
3. Versioned RPC events carry result start/chunks/end/progress. Chunk ACKs propagate backpressure into the parser.
4. A neutral `DbExecutionController` accepts an opaque `ServerInfo.connectionHandle`. `MySqlExecutionController` alone validates the numeric handle and emits fixed `KILL QUERY`; Worker/features contain no MySQL control SQL.
5. A capability snapshot from `DriverCapabilities` enables transaction, streaming, multiple-result, graceful-cancel, and explain controls. UI code never infers runtime support from `driverId`.
6. `infrastructure/metadata/MetadataCatalog` exposes the existing neutral provider operations, including columns, to object browser and editor completion without a feature-to-feature dependency.

### 4.4 Reusability & distribution (portability contract)

The connector is developed **in-repo, alongside the app** (as designated), but it is a self-contained, **publishable HAR** — a standalone MySQL/MariaDB driver any other HarmonyOS project can reuse. It ships under the package name **`@arkdb/mysql`** (the build module/folder stays `orcasql_core` — folder name ≠ package name).

**A driver family.** New data sources follow the same pattern under the `@arkdb` scope, so consumer code looks the same regardless of engine:

| Package | Role |
|---|---|
| **`@arkdb/mysql`** | this driver (MySQL / MariaDB) |
| `@arkdb/core` | future extracted package for the proven contents of today's `orcasql_core/src/main/ets/core/` |
| `@arkdb/postgres`, `@arkdb/redis`, … | future drivers, same pattern |

Every engine exposes `DbConnection`, `DbDriverFactory`, `MetadataProvider`, and capability flags over the universal models. Application features and the Worker depend on those contracts; only `entry/.../infrastructure/driver/DriverRegistry.ets` selects concrete factories. MySQL wire/auth/metadata/value behavior stays under `mysql/`; a future PostgreSQL implementation lives in its own package and never shares protocol code with MySQL.

**Portability contract.** The driver must be swappable from in-repo source to a published package **with zero changes to consumer code**. Four rules guarantee it:

1. **Import only via the package name** — `import { MySqlConnection } from '@arkdb/mysql'` — and **never** deep-import internal paths (`.../src/main/ets/...`). Internals (`transport/`, `protocol/`, `auth/`, `command/`) are not exported.
2. **The public API is the only contract:** neutral interfaces (`DbConnection`, `DbDriverFactory`, `MetadataProvider`, capabilities), canonical models (`ConnectionConfig`, `DatabaseContext`, result/server/error models), plus concrete driver factories/classes for composition roots. Everything else is private and may change.
3. **No reverse dependency:** the driver has **no UI imports** and no dependency on `entry`, so it lifts out untouched.
4. **Stable package name.** The import specifier is the `name` field in the driver's `oh-package.json5`. Only the dependency *value* changes across channels; the `import` lines do not:

   | Stage | `entry/oh-package.json5` dependency | App import |
   |---|---|---|
   | In-repo (now) | `"@arkdb/mysql": "file:../orcasql_core"` | `from '@arkdb/mysql'` |
   | GitHub release | `"@arkdb/mysql": "<git or .har url>"` | `from '@arkdb/mysql'` (unchanged) |
   | ohpm registry | `"@arkdb/mysql": "^1.0.0"` | `from '@arkdb/mysql'` (unchanged) |

**Extraction path (when the second driver lands).** Move `src/main/ets/core/` to an `@arkdb/core` HAR; make `@arkdb/mysql` and `@arkdb/postgres` depend on it; register both factories in the app composition root. Because application code already targets the neutral interfaces, extraction is primarily package/path movement rather than another architecture redesign. Ship MIT attribution for adapted `mysql2`/`mysqljs` protocol logic when distributing the MySQL package.

---

## 5. Security

- **Network permission:** `ohos.permission.INTERNET` is declared under `requestPermissions` in `entry/src/main/module.json5`.
- **Credential storage:** passwords and key files are stored via the **Asset Store Kit (HUKS-backed)** — never in plaintext preferences and never embedded in the saved `ConnectionConfig`.
- **TLS verification:** honor `SslMode` strictly — `VERIFY_CA` validates the server certificate chain against the supplied CA; `VERIFY_IDENTITY` additionally checks the hostname. `DISABLED`/`PREFERRED`/`REQUIRED` follow MySQL semantics.
- **No `LOCAL INFILE`:** the client refuses server `LOCAL INFILE` requests (prevents a malicious/compromised server from reading local files).
- **SQL injection scope:** the SQL editor runs user-authored SQL by design. For *app-generated* statements (object browser, metrics), use parameter/identifier escaping (sqlstring-style), and prepared statements once the binary protocol lands.
- **Local SQL privacy:** recoverable drafts and capped per-statement history live only under `filesDir/sql-editor-private`, which is explicitly excluded from backup/restore. Their schemas cannot represent credentials, result rows/parameter values, runtime sessions, or resumable transaction state; SQL text is never logged.
- **Secrets in logs:** passwords, salts, and key material must never be logged. Protocol tracing (debug) redacts the auth phase.

---

## 6. Dependencies

| Dependency | Use | Notes |
|---|---|---|
| `@kit.NetworkKit` (`@ohos.net.socket`) | TCP/TLS transport | system |
| `@kit.CryptoArchitectureKit` (`cryptoFramework`) | SHA-1/256, RSA for auth | system |
| `@kit.ArkTS` (`buffer`, `worker`, taskpool) | buffers + threading | system |
| `@kit.CoreFileKit` (`fileIo`) | atomic private draft recovery and rotating logs | system |
| Asset Store Kit (`@ohos.security.asset`) | secure credential storage | system |
| `@ohos.data.preferences` | connection metadata persistence | system |
| CodeMirror 6 (+ `@codemirror/lang-sql`) | SQL editor (bundled assets) | MIT, vendored into `rawfile` |
| `sql-formatter` | MySQL-aware editor formatting (bundled with CodeMirror assets) | MIT; stored programs/custom delimiters are explicitly unsupported |
| Ported `mysql2`/`mysqljs` protocol logic | basis of the ArkTS connector | MIT — adapted, not run as-is |

No third-party **runtime** ArkTS packages are required for the connector itself.

---

## 7. Testing strategy (system-level)

Detailed, per-module test checklists live with each module's design document; remaining coverage gaps are tracked in [roadmap.md](./roadmap.md#4-pending-backlog). System-level coverage:

- **Unit (headless `orcasql_core`):**
  - length-encoded int/string codec round-trips;
  - packet framing across arbitrary chunk splits/coalescing;
  - auth scramble against **known test vectors** for `mysql_native_password` and `caching_sha2_password`.
- **Integration (real servers):** MySQL 8 over TLS (caching_sha2 fast + full), MySQL 8 plaintext (RSA path), MySQL 5.7 (native). *(MariaDB native is deferred with the MariaDB engine; the wire protocol is already compatible.)* Exercise: `SELECT` with NULLs, utf8mb4, large TEXT/BLOB, 64-bit ints/decimals, multi-statement, ERR packet, `USE db`, and 10k+ row result sets.
- **UI:** Test Connection state machine; tree population; editor highlight/lint/run-selection; grid paging/sort; verify **no plaintext credentials** persist in preferences.
- **Threading:** confirm the UI stays responsive during a large query (Worker offload).

---

## 8. Risks & open questions

| # | Risk / question | Status | Where it stands |
|---|---|---|---|
| 1 | **TLS upgrade of an existing `TCPSocket`** must work for MySQL SSL. | **Open** | Every connection runs over plain TCP. `MySqlDriverFactory` reports `supportsSsl = false`, and the connection form disables the SSL controls. The spike is [roadmap C4](./roadmap.md#c4); the user-visible consequence is [L1](./roadmap.md#l1). If `constructTLSSocketInstance(tcpSocket)` cannot upgrade mid-stream, the fallbacks are connecting a `TLSSocket` from the start where the server permits it, or a native transport. |
| 2 | `caching_sha2_password` full-auth RSA path correctness. | **Implemented, runtime-unverified** | Fast-auth sufficed against MySQL 8.0.44, so the RSA branch has never executed against a real server. OAEP parameters are asserted only by unit tests. Verification is [roadmap C3](./roadmap.md#c3). |
| 3 | `Web`-component ↔ ArkTS bridge correctness and latency for the editor. | **Resolved** | Bridge v2 ships: Web→ArkTS through `javaScriptProxy` (`orcasqlHost.postMessage`), ArkTS→Web through a single base64 `runJavaScript` entry point, so SQL never appears in executable script text. One `Web` instance holds a per-tab `EditorState`. See [sql-editor/design.md](./sql-editor/design.md). |
| 4 | A virtualized grid still exhausts memory if the engine/Worker buffers every row. | **Resolved** | End-to-end chunk-ACK backpressure: the Worker emits at most 200 rows / 256 KiB per chunk and blocks until the UI acknowledges. There is no unbounded *All* option; the hard cap is 50,000 rows ([L11](./roadmap.md#l11)). |
| 5 | Character-set decoding beyond utf8mb4 (latin1, gbk…). | **Open** | utf8mb4 only. A decoding table is added when a real server needs it. |
| 6 | CI does not compile ArkTS or run the on-device tests. | **Open** | Only the Node-side checks run in CI; ArkTS compilation and Hypium tests are local-only, so a change can pass CI and still fail to build. Tracked as [roadmap R2](./roadmap.md#r2) / [L26](./roadmap.md#l26). |

---

## 9. References

- HarmonyOS `@ohos.net.socket` (TCP/TLS, SOCKS5 proxy) — Network Kit.
- HarmonyOS Crypto Architecture Kit (`cryptoFramework`) — SHA-256 MD, RSA.
- Huawei *Introduction to ArkTS* and *TypeScript to ArkTS Cookbook* (language constraints).
- MySQL Client/Server Protocol (handshake, auth plugins, COM_QUERY, result sets).
- `mysql2` / `mysqljs` (MIT) — protocol reference implementations to port.
