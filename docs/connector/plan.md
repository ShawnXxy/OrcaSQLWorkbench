# Connector — Implementation Plan (engine + connection GUI)

| | |
|---|---|
| **Module** | `connector` → `orcasql_core/` (HAR, headless engine) + the connection-management GUI in `entry/` (HAP) |
| **Design** | [design.md](./design.md) · [../ui/design.md](../ui/design.md) (GUI surface) · [../ui/mockup.html](../ui/mockup.html) (visual reference) |
| **Roadmap context** | [../roadmap.md](../roadmap.md) — Milestone 1 |
| **Last updated** | 2026-06-22 |

This is the **standalone plan for Milestone 1**: the MySQL connector engine plus the connection-management GUI that surfaces it. Phases are numbered **within this module** (P1, P2, …) and carry **no dependency on any other module's plan**. The engine (P1–P3) is **headless and UI-free**; the user-facing work is folded into **P4**. Check items off as you go.

> **Current status (2026-06-22).**
> - **P1 — Foundations: ✅ complete.** HAR module, universal model, UI reconciliation, and network permission are all in place. Worker-boundary representation **decided** (see P1 note below).
> - **P2 — Headless connect (plain TCP + native auth): ✅ complete** except the **unit-test suite** (codec/framing/auth vectors still to write).
> - **P3 — TLS + MySQL 8 auth: 🟡 partial.** `caching_sha2_password` (fast path + RSA full path) and `AuthSwitch` are implemented and pass code review. **TLS is paused** — the TLS-upgrade spike, `TlsTransport.ets`, and in-handshake SSL negotiation are deferred to a device spike. Until then the SSL pane is **greyed out** in the UI and every connection runs over **plain TCP**.
> - **P4 — Connection-management GUI: 🟡 mostly complete.** Worker + RPC bridge, app shell, connection dialog (General / SSL / Advanced), **Test Connection** state machine, secure persistence (Preferences + Asset Store), **Save / Save & Connect**, and **edit / delete** all work. Open: full input validation, a live SQL session/query surface, and the connection list living in a dedicated page (today it is inlined in `Index.ets`).
> - **Runtime-verified (2026-06-27): ✅ the wire protocol works against a real server.** Through the object browser, a full **connect → `caching_sha2_password` auth → `COM_QUERY` → text result-set parse** round-trip succeeded against **MySQL 8.0.44 (Azure)** over **plain TCP** (`SHOW DATABASES` + `information_schema` metadata queries returning real rows). Still unverified: **TLS** (paused), the RSA **full-auth** path (fast-auth sufficed here), `mysql_native_password` / 5.7, and large / edge-case result sets.

> **Decoupling.** The only contract other modules depend on is the connector's **public API + model types** (see [design.md](./design.md#9-configuration-model)). Everything else here is private to the module.

---

## P1 — Foundations

**Objective:** create the module and its core types so the engine and GUI can build on them.

**Tasks**
- [x] Create the `orcasql_core` HAR module; register it in the root `build-profile.json5` `modules` array and add it as a dependency in `entry/oh-package.json5`.
- [x] Define the **universal model classes** in `orcasql_core/.../model/`: one `ConnectionConfig` for **all** engines (common core + `driverId` tag + optional engine-specific fields + defaults / `validate()` / `clone()`), plus `SslConfig`, `SslMode`, `QueryResult`, `ColumnDef`, `ServerInfo`, `OrcaSqlError`, `ConnectionState` (shapes in [design.md](./design.md#9-configuration-model)). **No per-engine config types.**
- [x] Resolve the **worker-boundary** representation for types crossing the RPC bridge — `@Sendable` classes vs plain DTO + static `from()` — with a quick spike; record the result. **Decided:** model types (`ConnectionConfig`, `SslConfig`, …) stay **plain classes**; the only things crossing the Worker boundary are dedicated flat **`@Sendable` DTOs** (`TestRequest` / `RpcResponse` of primitives), keeping the model free of `@Sendable` constraints.
- [x] **Reconcile the UI to the canonical types:** delete the duplicate `SslMode` in `entry/.../model/ConnectionProfile.ets` (import it from `orcasql_core`, add a `sslModeLabel()` display map); make the UI `ConnectionProfile` a single display projection derived from `ConnectionConfig` + the `DbDriver` registry + `ServerInfo`.
- [x] Add `ohos.permission.INTERNET` to `requestPermissions` in `entry/src/main/module.json5` (so the engine can reach the network from P2 onward).

**Touches:** `build-profile.json5`, `entry/oh-package.json5`, `entry/src/main/module.json5`, `entry/src/main/ets/features/connections/model/ConnectionProfile.ets` (+ `features/connections/data/MockData.ets`), new `orcasql_core/**`.

**Deliverable:** `orcasql_core` builds as a HAR exposing the universal model; its types import cleanly from `entry` with **no per-engine config duplication**; the app has network permission.

**Acceptance**
- `orcasql_core` is registered and resolves as a dependency from `entry`.
- The universal model compiles with **no UI imports** in the module; one `ConnectionConfig` serves all engines (no per-engine config types).
- The worker-boundary representation (`@Sendable` vs DTO) is decided and recorded.
- The UI imports `SslMode` from the core (no duplicate enum), and `ConnectionProfile` is derived from config + driver registry, not engine-forked.

---

## P2 — Headless connect (plain TCP + native auth)

**Objective:** connect to MySQL over **plain TCP**, authenticate with `mysql_native_password`, run a `COM_QUERY`, and parse a text result set — **no UI required**.

**Tasks**
- [x] `transport/TcpTransport.ets`: connect, send `ArrayBuffer`, buffered receive via `on('message')`, close, timeout, error propagation.
- [x] `protocol/PacketReader.ets` / `PacketWriter.ets`: 3-byte length + 1-byte sequence framing; length-encoded int/string codecs; fixed LE ints; null-terminated strings; `0xfb` NULL.
- [x] Packet **reassembler**: turn the TCP byte stream into discrete packets across chunk boundaries.
- [x] `auth/handshake.ets`: parse Handshake v10 (salt, capabilities, default plugin, charset); detect MySQL vs MariaDB (`5.5.5-` prefix).
- [x] `auth/nativePassword.ets`: SHA-1 scramble via `cryptoFramework`.
- [x] Build & send the Handshake Response; handle the OK/ERR result.
- [x] `command/Query.ets`: send `COM_QUERY`; parse OK / ERR / column-count → column defs → text rows → EOF/OK.
- [x] `command/` also: `COM_PING`, `COM_QUIT`, `COM_INIT_DB`.
- [x] `types/TypeMapper.ets`: map column type codes to `SqlValue` (utf8mb4 decoding).
- [x] `MySqlConnection.ets`: orchestrate `connect()/ping()/query()/useDatabase()/close()`, expose `state` + `serverInfo` (class + `createMySqlConnection()` factory).
- [ ] Unit tests: codec round-trips, framing splits, native-auth known vectors.

**Touches:** `orcasql_core/**`, tests.

**Deliverable:** headless `connect → SELECT 1, NOW(), 'héllo' → rows` against MySQL 5.7 / MariaDB over plain TCP.

**Acceptance**
- `SELECT`-style queries return correct columns/rows incl. NULLs and utf8mb4.
- ERR packets surface `{ code, sqlState, message }`.
- Network/auth failures produce typed `OrcaSqlError`.
- All P2 unit tests pass.

---

## P3 — TLS + MySQL 8 authentication

**Objective:** support SSL/TLS connections and the MySQL 8.x/9.x default `caching_sha2_password`.

**Tasks**
- [ ] **Spike (do first):** verify `socket.constructTLSSocketInstance(tcpSocket)` upgrades a connected `TCPSocket` to TLS mid-stream. Record the result; if unsupported, switch to the fallback in [../architecture.md](../architecture.md#8-risks--open-questions). *(Paused — deferred to a device spike.)*
- [ ] `core/transport/TlsTransport.ets`: wrap/upgrade to TLS; apply `SslConfig` (CA, client cert/key, TLS versions, cipher); implement verify modes (`VERIFY_CA`, `VERIFY_IDENTITY`). *(Paused with the TLS spike.)*
- [ ] SSL negotiation in the handshake: send the SSL Request packet, upgrade, then send credentials over TLS, per `SslMode`. *(Paused with the TLS spike.)*
- [x] `mysql/auth/CachingSha2.ets`: fast path (SHA-256 scramble); full path — cleartext over TLS, or request RSA public key + `RSA-OAEP(pwd XOR salt)` over plaintext.
- [x] MySQL auth-switch handling: recompute with the new plugin + salt in `mysql/MySqlConnection.ets`.
- [ ] Verify MariaDB native auth + version-string handling end to end. *(Runtime verification — pending a test device. The engine already detects the MariaDB family via the `5.5.5-` prefix.)*

**Touches:** `orcasql_core/src/main/ets/core/transport/**`, `orcasql_core/src/main/ets/mysql/auth/**`, `mysql/MySqlConnection.ets`.

**Deliverable:** successful authenticated connection to MySQL 8 over TLS (caching_sha2 fast + full) and on a plaintext channel (RSA path).

**Acceptance**
- Connects to MySQL 8 with `Required` / `Verify CA` SSL modes.
- caching_sha2 fast-auth and full-auth both succeed.
- 5.7 (native), MariaDB (native), and 8.x (caching_sha2) all connect.

---

## P4 — Connection-management GUI ⭐ (surface the engine)

**Objective:** the visible feature set that completes Milestone 1 — create/edit, **Test Connection**, save securely, list, and connect. This is the UI grown for the connector; it mirrors [../ui/mockup.html](../ui/mockup.html) and follows [../ui/design.md](../ui/design.md). Later modules grow the same UI further.

**Tasks**
- [x] **App shell & threading (shared infra, built once here):** stand up the **Worker + RPC bridge** (`entry/.../workers/engine.worker.ets` + `infrastructure/rpc/EngineRpcClient.ets`, message-correlated by `id`); replace the `Index.ets` template with the app shell (`SideBarContainer` + toolbar + content + status bar, per [../ui/design.md](../ui/design.md#1-layout-pc2in1-first)); add a secure-storage helper over the Asset Store Kit (`SecretStore` — save/get/delete). *Reused by every later module.*
- [x] Saved-connection list (name, host, user, last-used) + **New Connection**; row actions Connect / Edit / Delete. *(Implemented inline in `Index.ets` rather than a separate `pages/ConnectionList.ets`; Duplicate not yet added.)*
- [x] `dialog/ConnectionDialog.ets`: `CustomDialog` with `Tabs` — **General / SSL / Advanced** (fields per [../ui/design.md](../ui/design.md#2-connection-manager--dialog)), bound to a `ConnectionConfig` view-model. *(SSL tab greyed out while TLS is paused.)*
- [x] **Test Connection** button → `EngineRpcClient.testConnection(cfg)` → state machine: idle → testing → success (server version + TLS badge) | failure (typed error message).
- [x] Persist connection metadata via `@ohos.data.preferences` (`ConnectionStore`); store the password via the Asset Store Kit helper (`SecretStore`). **Never** write the password into the saved config.
- [x] **Save** / **Save & Connect**; on connect, select the connection in the shell. *(A full SQL session/navigator surface is a later module.)*
- [ ] Input validation (host required, port range, etc.) and inline error display. *(Partial — `ConnectionConfig.validate()` exists; full inline UI validation pending.)*

**Touches:** `entry/.../workers/`, `entry/.../infrastructure/`, `entry/.../app/`, `entry/.../features/connections/`, `entry/src/main/ets/app/pages/Index.ets`.

**Deliverable:** end-to-end GUI flow — **fill form → Test → Save → Connect** — against a real MySQL server.

**Acceptance**
- A test message UI → Worker → UI resolves a Promise (bridge works).
- Test Connection shows success with server version and whether TLS is active.
- Saved connections reload after app restart; the password is retrieved from secure storage, **not** preferences.
- Failure cases show distinct, readable messages (DNS, refused, timeout, auth failed, TLS error).
- Shell stays responsive while a connection/test runs (work is on the Worker).
- ✅ **Milestone 1 complete:** a successful MySQL connection is achievable entirely from the GUI.

---

## Definition of done (module)

- P1–P4 acceptance criteria met.
- `orcasql_core` stays **UI-free** and unit-tested; the GUI talks to it only through the Worker RPC bridge.
- **Portability:** the app imports the driver only via its package name (`@arkdb/mysql`), never internal paths, so it can be extracted/published as a standalone HAR with no consumer code change — see [../architecture.md](../architecture.md#44-reusability--distribution-portability-contract).
- Add a short `orcasql_core/README.md` (purpose, public API, how to run tests) and `entry/README.md` (app structure, RPC ops, how to run), each linking back to its design doc, per the module convention in [../roadmap.md](../roadmap.md).
