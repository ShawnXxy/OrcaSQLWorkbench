# OrcaSQL Workbench — Roadmap

| | |
|---|---|
| **Status** | Living document — the single source of truth for *what is left to do* |
| **Scope** | v1 (MySQL / MariaDB engine) and the near-term path beyond it |
| **Companion docs** | [`architecture.md`](architecture.md) · per-module [`design.md`](README.md#module-documentation) · [`contributing.md`](contributing.md) |
| **Last updated** | 2026-07-27 |

> **How to read this document.** Sections [§2](#2-what-is-built-today) and [§3](#3-future-plan)
> describe direction. Sections [§4](#4-pending-backlog) and [§5](#5-current-limitations) are the
> operative parts: every backlog item and every limitation carries a **code reference** so it can
> be re-verified against the tree rather than trusted. If a claim here disagrees with the code,
> the code wins — fix this file.
>
> Module design documents describe **how the shipped system works**. They are not planning
> documents. All remaining work lives here.

---

## 1. Module status

| Module | Design doc | State |
|---|---|---|
| Connector (`orcasql_core`) | [`connector/design.md`](connector/design.md) | Shipping — plaintext MySQL only, see [L1](#l1) |
| Object browser | [`object-browser/design.md`](object-browser/design.md) | Shipping — schema/table/view/routine/trigger/event tree |
| SQL editor | [`sql-editor/design.md`](sql-editor/design.md) | Shipping — CodeMirror 6 host, streaming grid, cancellation |
| Logging | [`logging/design.md`](logging/design.md) | Shipping — HiLog + rotating file sink, privacy-safe |
| UI shell | [`ui/design.md`](ui/design.md) | Shipping — 2in1 + tablet adaptive shell |
| Build & release | [`release/design.md`](release/design.md) | **Designed, not built** — see [§4.6](#46-build--release) |
| Server metrics | — | Not started — see [§3.2](#32-m4--server-metrics) |

---

## 2. What is built today

### 2.1 M1 — Connect and browse

A HarmonyOS NEXT application that opens a real TCP connection to MySQL 5.7 / 8.0 / 8.4 / 9.x,
completes the handshake with `mysql_native_password` or `caching_sha2_password`, and renders the
server's schema tree.

- **Wire protocol in pure ArkTS.** Packet framing, capability negotiation, authentication,
  `COM_QUERY` / `COM_PING` / `COM_INIT_DB` / `COM_QUIT`, text result sets, `OK` / `ERR` / `EOF`
  parsing, and the MySQL type map are implemented under `orcasql_core/src/main/ets/mysql/`.
- **Off the UI thread.** All socket work runs in `entry/src/main/ets/workers/engine.worker.ets`;
  the UI talks to it through `EngineRpcClient` with flat `@Sendable` DTOs.
- **Credentials in Asset Store Kit.** Passwords are HUKS-backed; a saved `ConnectionConfig`
  never contains one.
- **Metadata provider** issues `SHOW DATABASES` and `information_schema` queries for tables,
  views, routines, triggers, events, and columns, behind a 60-second `MetadataCatalog` cache
  with in-flight de-duplication.
- **Live-verified** on API 24 against MySQL 8.0.44, 8.4.10, and 5.7.44 with both auth plugins.

### 2.2 M2 — Execute SQL and read results

- **CodeMirror 6** running in a `Web` component with a Base64 host bridge, so SQL text never
  enters an evaluated script string.
- **Statement planning** (splitting, cursor-statement detection) in TypeScript inside the web
  bundle, shared by run-current / run-selection / run-all.
- **Streaming results** with chunk-ACK backpressure — at most 200 rows or 256 KiB in flight —
  rendered through `LazyForEach` over a virtualised data source.
- **Graceful cancellation.** `KILL QUERY <id>` on a dedicated control connection, with error
  1317 mapped to a cancelled/timed-out outcome.
- **Per-session command queue** so one connection never processes overlapping commands.
- **Transactions** — explicit begin/commit/rollback with autocommit tracking in the status bar.
- **History** (30 days / 500 entries / 5 MiB) and **preferences** (schema v7) persisted to
  private storage that is excluded from cloud backup.
- Multi-tab editor (10-tab retention budget), CSV/JSON export of loaded rows, and adaptive
  result-pane layout.

---

## 3. Future plan

### 3.1 M3 — Production readiness

The theme is *trust*: encrypted transport, a build that is reproducible outside DevEco Studio,
and a signed artifact that can reach AppGallery.

1. **TLS** — the single largest functional gap. See [C4](#c4) and [L1](#l1).
2. **CI/CD** — the pipeline is fully designed in [`release/design.md`](release/design.md) but
   nothing beyond two PR checks exists. See [§4.6](#46-build--release).
3. **Protocol test coverage** — round-trip and boundary tests for the reader/writer and framing
   layers, plus known-vector tests for the auth plugins. See [C1](#c1)–[C3](#c3).
4. **MariaDB verification** — claimed as supported, never exercised. See [C5](#c5).

### 3.2 M4 — Server metrics

A read-only monitoring surface built on `performance_schema` / `information_schema`:

- Connections, threads, and process list.
- InnoDB buffer-pool and row-operation counters.
- Query-throughput and slow-query summaries.
- Replication status where available.

Design doc to be written under `docs/server-metrics/` when the milestone starts. Nothing in
`orcasql_core` currently reads any of these tables.

### 3.3 Beyond v1

| Theme | Notes |
|---|---|
| Second engine (PostgreSQL) | Ships as a separate `@arkdb/postgres` HAR. The neutrality contract in [`architecture.md` §4.4](architecture.md#44-reusability--distribution-portability-contract) exists so this needs **no** change to `entry` beyond one registry line. |
| Table data editing | Insert / update / delete with generated DML and an undo buffer. Requires primary-key metadata that is not collected today — see [L12](#l12). |
| Visual EXPLAIN | The connector reports `supportsExplain = true`, but the editor has no plan visualiser. |
| Prepared statements | `COM_STMT_PREPARE` / `COM_STMT_EXECUTE` and the binary result protocol. See [L4](#l4). |
| Import / export beyond CSV-JSON | Whole-table export, `INSERT` script generation, file import. |
| Backup / restore | Blocked on a HarmonyOS file-access spike — see [S1](#s1). |
| SSH tunnelling | SOCKS5 `ProxyOptions` exists on `TCPSocket`; SSH itself would need a pure-ArkTS implementation. |
| Publishing `@arkdb/mysql` to ohpm | The HAR already builds and imports no UI code; only release plumbing is missing. |

---

## 4. Pending backlog

Every item below was confirmed against the source tree. Items that appeared in the retired
module plan documents but were already implemented have been dropped rather than carried
forward.

### 4.1 Connector

<a id="c1"></a>
**C1 — `PacketReader` / `PacketWriter` round-trip tests.**
Length-encoded integers and strings, NUL-terminated strings, and fixed-width reads have no unit
coverage. `orcasql_core/src/main/ets/mysql/protocol/`.

<a id="c2"></a>
**C2 — Framing split-boundary tests.**
`PacketChannel.ets:32-126` reassembles payloads across chunk boundaries and handles the 16 MiB
multi-packet split. Neither path is covered by a test that feeds deliberately fragmented input.

<a id="c3"></a>
**C3 — Authentication known-vector tests.**
`mysql/auth/` implements `mysql_native_password` (SHA-1 XOR chain) and `caching_sha2_password`
(SHA-256 XOR chain, fast-auth, RSA-OAEP password obfuscation). Verify each against fixed
scramble/password vectors so a crypto-framework change cannot silently break login.

<a id="c4"></a>
**C4 — TLS transport.**
Requires a spike on `@ohos.net.socket` `TLSSocket` upgrade semantics, then a `TlsTransport.ets`
alongside the existing TCP transport, `CLIENT_SSL` capability negotiation, the SSL request
packet, and honouring every `SslMode` value. Today `MySqlConnection.ets:80` passes
`withSsl = false` unconditionally. Blocks [L1](#l1) and [L2](#l2).

<a id="c5"></a>
**C5 — MariaDB end-to-end verification.**
MariaDB is listed as a supported engine but has never been connected to. Confirm handshake,
capability flags, `information_schema` shape, and `KILL QUERY` behaviour.

<a id="c6"></a>
**C6 — Inline validation in the connection form.**
`ConnectionConfig.validate()` performs four checks (non-empty host, port range, non-empty user,
non-empty name). The dialog surfaces failures only on submit; per-field inline feedback is not
wired.

<a id="c7"></a>
**C7 — Promote the connection list to a dedicated page.**
It currently renders as a card grid inside the home content area
(`entry/src/main/ets/pages/Index.ets`). A dedicated route would allow search, sort, and grouping.

<a id="c8"></a>
**C8 — Duplicate action on a saved connection.**
Frequently requested pattern (clone then edit one field); no code path exists.

<a id="c9"></a>
**C9 — Live cancellation race tests.**
`MySqlDriverFactory.ets:36` advertises `supportsGracefulCancel = true` and the `KILL QUERY` path
is exercised by the SQL editor, but there is no test covering the races that make cancellation
hard: cancel arriving after the statement already finished, cancel during the drain of a
truncated result, and reuse of the session immediately after a successful KILL.

### 4.2 Object browser

<a id="o1"></a>
**O1 — Per-table drill-down.**
The tree stops at the object leaf. Expanding a table to show its columns, indexes, and foreign
keys is not implemented in `SideNav.ets` or the metadata provider.

<a id="o2"></a>
**O2 — Index and foreign-key metadata.**
`MySqlMetadataProvider.ets` never queries `information_schema.STATISTICS` or
`KEY_COLUMN_USAGE`. No layer — provider, RPC, or tree — carries this data. Prerequisite for
[O1](#o1) and for table editing.

<a id="o3"></a>
**O3 — `escapeIdent` helper.**
Only `escapeString` exists (`MySqlMetadataProvider.ets:104`). Identifiers are currently
interpolated into generated SQL without backtick escaping. Adding the helper — and routing all
app-generated SQL through it — closes the gap for identifiers containing backticks.

<a id="o4"></a>
**O4 — Disconnect action.**
The connection context menu offers only *Refresh*. There is no way to release a connection from
the tree without closing the app.

### 4.3 Logging

<a id="g1"></a>
**G1 — `Logger` re-export inside `entry`.**
The design describes `entry/src/main/ets/shared/logging/Logger.ets` as a thin re-export of the
core logger. The file does not exist; `entry` imports the core logger directly.

<a id="g2"></a>
**G2 — Instrument `mysql/auth/`.**
The authentication modules contain zero `Logger` calls. Handshake failures currently surface
only as a thrown error with no trace context. Any logging added here must respect the
redaction rules in [`logging/design.md`](logging/design.md).

<a id="g3"></a>
**G3 — `PacketChannel` anomaly logging.**
Sequence-number gaps and implausible payload lengths are handled but not logged, which makes
protocol desynchronisation hard to diagnose from a device log.

<a id="g4"></a>
**G4 — Query outcome logging.**
`Query.ets` does not log the SQL state or elapsed duration on an `ERR` packet. Both are safe to
log; the SQL text is not.

<a id="g5"></a>
**G5 — Worker `onexit` handler.**
`EngineRpcClient.ets:66-106` installs `onerror` and `onmessageerror` only. If the worker exits
abruptly, in-flight RPC promises never settle and the UI hangs on that operation.

<a id="g6"></a>
**G6 — On-device PII audit.**
A sweep of a real captured log to confirm no server-supplied string leaks user data. The unit
test `LoggerPrivacy.test.ets` covers the API surface, not the call sites.

### 4.4 SQL editor

<a id="s1"></a>
**S1 — Backup / restore migration spike.**
The one remaining item from the editor's integration gate: determine how history and preference
files under `filesDir/sql-editor-private` behave across device migration, given that
`backup_config.json` excludes them from cloud backup.

<a id="s2"></a>
**S2 — Read-only mode: finish or remove.**
A `readOnlyCommand` exists in `EditorBridgeMessages.ets:218` with zero call sites, the web
bundle's `readOnlyCompartment` (`main.ts:48`) is never reconfigured, and
`SqlEditorSettings.ets:39-43` holds a `readOnly` field that is always `false` and never applied.
Either wire it end-to-end or delete the dead surface. See [L18](#l18).

### 4.5 UI shell

<a id="u1"></a>
**U1 — Enable the SSL/TLS pane.**
`ConnectionDialog.ets:197-200` renders the pane with `.enabled(false)` and a banner explaining
it is unavailable. Unblocked by [C4](#c4).

<a id="u2"></a>
**U2 — Complete the menu bar.**
Nine of thirteen `MenuBar` items are bound to `(): void => {}`.

<a id="u3"></a>
**U3 — Wire toolbar search.**
The `Search` control renders but has no change or submit handler.

<a id="u4"></a>
**U4 — Application dark mode.**
`Tokens.ets` defines a single light palette. There is no dark variant and no system-appearance
listener. (The *editor* has its own theme setting; that is separate.)

<a id="u5"></a>
**U5 — Replace the hardcoded account chip.**
`Text('shawn ▾')` is a mockup remnant in the title bar.

### 4.6 Build & release

The pipeline is designed end to end in [`release/design.md`](release/design.md). What exists
today is two GitHub Actions workflows — `sql-editor-checks.yml` and `copilot-pr-review.yml`.
Everything below is unbuilt.

**Phase 0 — external prerequisites (blocking, cannot be done from the repository):**
register the AppGallery Connect app, obtain the signing certificate and profile, create an AGC
API client, add the corresponding repository secrets, replace the placeholder
`"vendor": "example"` in `AppScope/app.json5:3`, and set the `RELEASE_SIGNING_ENABLED` /
`RELEASE_AGC_ENABLED` repository variables.

<a id="r1"></a>**R1** — Add signing-material patterns (`*.p12`, `*.p7b`, `*.cer`, `*.csr`) to `.gitignore`.
<a id="r2"></a>**R2** — `tools/run-hvigor.mjs`, so the hvigor invocation is defined once instead of duplicated between local scripts and CI.
<a id="r3"></a>**R3** — Mirror the HarmonyOS command-line tools so CI does not depend on an interactive Huawei download. Note the version mismatch in [L25](#l25).
<a id="r4"></a>**R4** — `.github/actions/setup-harmonyos` composite action (inputs: CLT version, token; outputs: SDK home, `hvigorw` path).
<a id="r5"></a>**R5** — Toolchain spike: confirm hvigor builds headlessly on a GitHub-hosted runner.
<a id="r6"></a>**R6** — `build.yml` — compile the HAR and HAP on every pull request. This is the gap behind [L23](#l23).
<a id="r7"></a>**R7** — `tools/set-app-version.mjs` to derive `versionName` / `versionCode` from the release tag. See [L24](#l24).
<a id="r8"></a>**R8** — `release.yml` — on tag, build and attach the `@arkdb/mysql` HAR to a draft GitHub Release.
<a id="r9"></a>**R9** — Signing step, dormant behind `RELEASE_SIGNING_ENABLED`.
<a id="r10"></a>**R10** — Fallback signing mechanism for when the primary path is unavailable.
<a id="r11"></a>**R11** — `tools/agc-publish.mjs` — AppGallery Connect upload client.
<a id="r12"></a>**R12** — AGC upload step, dormant behind `RELEASE_AGC_ENABLED`.
<a id="r13"></a>**R13** — A regression test proving both gated paths stay dormant when their variables are unset.

Also missing: `CODEOWNERS` and a pull-request template.

### 4.7 Cross-cutting

<a id="x1"></a>
**X1 — Make `test:ohos` portable and part of the standard check.**
`tools/run-ohos-tests.mjs:17` hardcodes `C:\Program Files\Huawei\DevEco Studio`, so the Hypium
suite runs on Windows only and is excluded from `npm run check:sql-editor`.

<a id="x2"></a>
**X2 — Server-metrics design document.**
To be written when [§3.2](#32-m4--server-metrics) starts.

---

## 5. Current limitations

Behaviour that is intentional-for-now or simply absent. Each is traceable to code.

### Security and transport

<a id="l1"></a>
**L1 — TLS is not implemented.** `MySqlConnection.ets:80` connects with `withSsl = false`
unconditionally. **Consequently `SslMode.REQUIRED` silently establishes a plaintext
connection rather than failing.** Do not use this client against a server reachable over an
untrusted network. Tracked by [C4](#c4); the UI surface is disabled by [U1](#u1).

<a id="l2"></a>
**L2 — `caching_sha2_password` cannot use the cleartext-over-TLS path.**
`MySqlConnection.ets:292-298` implements it, but the branch is unreachable while [L1](#l1)
holds. Full authentication therefore always uses the RSA public-key exchange.

<a id="l3"></a>
**L3 — `ed25519` authentication is out of scope**, so MariaDB servers configured for it
cannot connect.

### Protocol and data

<a id="l4"></a>
**L4 — No prepared statements.** `supportsPreparedStatements` is `false`; only `COM_QUERY`
with the text protocol is implemented. Application-generated SQL uses value and identifier
escaping instead of parameter binding.

<a id="l5"></a>
**L5 — `CLIENT_MULTI_STATEMENTS` is never negotiated.** The constant is defined
(`Constants.ets:26`) but omitted from `computeClientCapabilities()`, so a single `COM_QUERY`
carrying several statements is rejected by the server. The editor splits statements client-side
and sends them one at a time, which is why this is not visible in normal use.

<a id="l6"></a>
**L6 — No protocol compression.** `CLIENT_COMPRESS` is not negotiated.

<a id="l7"></a>
**L7 — No connection pooling.** One session equals one socket; sessions are created and torn
down explicitly.

<a id="l8"></a>
**L8 — `BIGINT` is always returned as `bigint`.** There is no "BIGINT as string" option, so
values are exact but consumers must handle the `bigint` type.

<a id="l9"></a>
**L9 — MariaDB is unverified.** See [C5](#c5).

### Results

<a id="l10"></a>
**L10 — Results are read-only.** There is no write-back from the grid; editing a cell is not
possible.

<a id="l11"></a>
**L11 — The row cap is 50,000.** The row-limit selector offers
`100 / 500 / 1,000 / 5,000 / 10,000 / 50,000` (`SqlWorkspace.ets:247`) and defaults to 1,000.
Larger result sets are truncated, with the truncation reason surfaced in the result state.

<a id="l12"></a>
**L12 — Export covers loaded rows only, as CSV or JSON.** Rows discarded by the retention
budget are not re-fetched, and no other format is offered.

### Metadata and navigation

<a id="l13"></a>
**L13 — No index or foreign-key metadata at any layer.** See [O2](#o2).

<a id="l14"></a>
**L14 — The tree stops at the object leaf.** See [O1](#o1).

<a id="l15"></a>
**L15 — `listColumns` feeds autocomplete only.** Column metadata is fetched and cached but is
not rendered anywhere in the UI.

<a id="l16"></a>
**L16 — `SideNav` renders with `ForEach`, not `LazyForEach`.** Acceptable for typical schema
sizes; a server with many thousands of visible nodes will materialise them all.

<a id="l17"></a>
**L17 — Only MySQL is registered.** `DriverRegistry` lists seven engines in the picker but marks
one `available: true`. This is deliberate: the registry is the single composition point that a
second driver plugs into.

### Editor

<a id="l18"></a>
**L18 — Read-only mode is half-wired and inert.** See [S2](#s2).

<a id="l19"></a>
**L19 — No visual EXPLAIN**, despite `supportsExplain = true` on the driver.

<a id="l20"></a>
**L20 — No snippets, favourites, or parameterised queries.**

<a id="l21"></a>
**L21 — Dialect support is MySQL-only.** `SqlDialectRegistry.ets` builds a single MySQL profile;
the neutral `SqlDialectProfile` fields default to empty strings.

<a id="l22"></a>
**L22 — Statement planning lives in TypeScript inside the web bundle.** There is no ArkTS
planner, so any execution path that bypasses the editor — re-running an entry from history, for
example — does not get the same statement splitting.

### Diagnostics

<a id="l23"></a>
**L23 — Log rotation is synchronous.** `statSync`, five `renameSync` calls, and an `unlinkSync`
run on the calling thread when a sink crosses 1 MiB.

<a id="l24"></a>
**L24 — Diagnostics are file- and HiLog-only.** There is no in-app log pane, no ring buffer, no
per-tag level control, and no structured/JSON sink. Rotation is size-triggered only
(1 MiB × 5 files per thread, so roughly 6 MiB each for the UI and worker threads).

<a id="l25"></a>
**L25 — Raw OS error strings reach the log in the transport layer.** `TcpTransport.ets` logs the
message text directly rather than routing it through `Logger.errorToken()`. Test coverage for
logging is close to zero outside `LoggerPrivacy.test.ets`.

### Build and release

<a id="l26"></a>
**L26 — CI does not compile ArkTS.** The only automated checks are the architecture guard and
the SQL-editor web-bundle tests. A change that breaks the Hvigor build is not caught until
someone builds locally. See [R6](#r6).

<a id="l27"></a>
**L27 — The app version is frozen.** `AppScope/app.json5:5` pins `versionName 1.0.0` /
`versionCode 1000000`, and nothing derives them from a tag. See [R7](#r7).

<a id="l28"></a>
**L28 — Command-line tools and SDK versions diverge.** The release design targets CLT
`6.1.0.816` while the project builds against SDK `6.1.1(24)`. Reconcile during [R3](#r3).

### Platform

<a id="l29"></a>
**L29 — HarmonyOS NEXT only.** ArkTS, the Stage model, Asset Store Kit, and `@ohos.net.socket`
have no non-HarmonyOS equivalent; there is no desktop or mobile port path.

<a id="l30"></a>
**L30 — Form factors are `2in1` and `tablet`.** Declared in `module.json5:7-10`. Phone layouts
are not designed.

<a id="l31"></a>
**L31 — The only requested permission is `ohos.permission.INTERNET`** (`module.json5:50-53`).
Any feature needing file-system access beyond the app sandbox — import, export to an arbitrary
path, backup/restore — requires a permission review first.

---

## 6. Non-goals for v1

Recorded so they are not re-litigated. See [`architecture.md` §2](architecture.md#2-goals-and-non-goals).

- Server administration (user management, configuration editing, replication control).
- ER diagramming and visual schema design.
- Data modelling, migration authoring, or version-controlled schema diffing.
- Phone form factor.
- Any engine other than MySQL / MariaDB.

---

## 7. Suggested working order

1. **[C4](#c4) TLS** — the largest correctness and security gap, and it unblocks [U1](#u1),
   [L1](#l1), and [L2](#l2).
2. **[R1](#r1)–[R6](#r6) CI foundation** — get ArkTS compiling on every pull request before the
   surface grows further.
3. **[C1](#c1)–[C3](#c3) protocol tests** — cheap, and they protect the port from silent
   regressions when the crypto framework or SDK moves.
4. **[G5](#g5) worker `onexit`** — small change, removes a class of UI hangs.
5. **[O2](#o2) index / FK metadata** — prerequisite for both [O1](#o1) and table editing.
6. **[S2](#s2) read-only decision** — remove the dead surface or finish it; do not leave it.
7. **[R7](#r7)–[R13](#r13) + Phase 0 release path** — once the app is worth shipping.
8. **M4 server metrics** — after M3 closes.
