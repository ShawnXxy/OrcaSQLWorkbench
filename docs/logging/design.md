# Logging & Diagnostics — Design (observability)

| | |
|---|---|
| **Module** | `logging` — cross-cutting observability: one `Logger` facade + pluggable sinks used by **every** module |
| **Code** | `orcasql_core/src/main/ets/core/diagnostics/` (Logger + internal sinks, public API exported via **`@arkdb/mysql`**) · consumed across `entry/` (UI · Worker · RPC · stores · abilities) |
| **Companion docs** | [../architecture.md](../architecture.md) (threading & security) · [../connector/design.md](../connector/design.md#11-error-handling) (typed error model) · [../roadmap.md](../roadmap.md#43-logging) (remaining work) |
| **Last updated** | 2026-10-14 |

OrcaSQL's hardest bugs span a **thread boundary** (UI ↔ Worker) and a **module boundary** (`entry` ↔ `orcasql_core`): a connect can fail in TCP, in the handshake, in an auth scramble, or in result-set framing — all on a background thread, inside a headless HAR. Before this module the logging was **ad-hoc** (hand-written `console.*` with manual prefixes on one side; untouched template `hilog` on the other) and the engine logged **nothing**. It is replaced by a single **structured, privacy-aware `Logger`** that writes to two sinks — **`hilog`** (live, both threads, DevEco/`hdc`) and a **rotating file in the app sandbox designed to exclude raw sensitive values; device audit pending** (field troubleshooting without a debugger). It deliberately reuses the existing UI↔Worker RPC bridge and the typed [`OrcaSqlError`](../connector/design.md#11-error-handling) rather than inventing a new transport.

> **Status: implemented.** The “baseline / today” descriptions in §2 are the
> **pre-implementation state** that motivated this design — the unified `Logger`,
> `hilog`/rotating file sinks across both threads, typed bridge errors, silent-catch handling, and
> architecture guards are present. Known transport and ability exception paths use
> `Logger.errorToken()`, and the guard rejects raw error extraction or interpolation inside
> `Logger.*` calls. Authentication plugin diagnostics are allowlisted/masked, packet anomalies carry
> numeric sequence/length fields only, and buffered/streaming query failures include safe typed
> metadata plus elapsed duration. Handshake, Worker connect, and UI open-session diagnostics omit
> server version strings without changing the version exposed through `ServerInfo` and RPC to the UI.
> Deterministic mask values remain pseudonymous correlation tokens,
> and the on-device audit in [../roadmap.md §4.3](../roadmap.md#43-logging) is still pending.

> **Why this is its own doc.** Logging is *cross-cutting* — not a user-visible milestone — but it follows the repo's feature-area pattern ([docs/README.md](../README.md)): one `design.md` per area describing the shipped system.

---

## 1. Goals & non-goals

### 1.1 Goals

- **One Logger, everywhere** — UI, view-model/RPC, Worker, stores, abilities, **and** the engine — with consistent levels, tags, and formatting.
- **Two sinks:** `hilog` (always on) + an **opt-in rotating file** in the app sandbox.
- **Exclude raw sensitive values on disk; device audit pending** — passwords stay outside log
  messages, while host/user/schema/SQL values use pseudonymous correlation tokens.
- **Spans both threads** without a new channel — `hilog` aggregates natively; the file sink runs per-thread.
- **Keeps `orcasql_core` portable** — the engine logs through the same facade but defaults to `hilog`-only, so a CLI/ohpm consumer is unaffected.
- **Build-aware verbosity** — chatty in debug, quiet in release, overridable at runtime.
- **Better failure forensics** — preserve `OrcaSqlError.kind/code/sqlState` across the Worker boundary and close the currently-silent `catch` blocks.

### 1.2 Non-goals (deferred)

- An **in-memory ring buffer** and an **in-app output/log pane** (the bottom pane in [../architecture.md](../architecture.md)). The sink interface leaves a seam; the UI is out of scope here.
- **Telemetry / remote log upload**, crash reporting, or analytics.
- A **structured JSON** log format or a log-query UI (the file format is greppable text).
- Changing the RPC transport or the model types — we extend, not redesign.

---

## 2. Design rationale

Logging must work across the UI and Worker contexts without creating another cross-thread channel,
and persisted diagnostics must be safe before they reach any sink. A shared facade in the headless
HAR therefore performs level gating and source redaction, while each runtime context configures its
own native and file sinks.

---

## 3. Architecture overview

A thin `Logger` **facade** fans every call out to a registry of **sinks**. The facade and sinks live in `orcasql_core/src/main/ets/core/diagnostics/` and are exported from the package barrel, so both modules — and both threads — use the *same* code. Because the UI thread and Worker are separate JS contexts, each loads its own Logger instance; they converge in the shared `hilog` stream and app-sandbox log directory.

```mermaid
flowchart TB
  subgraph UIT["UI thread (entry)"]
    A1["pages / components / dialog / stores"]
    A2["infrastructure/rpc/EngineRpcClient"]
    A3["entryability (lifecycle)"]
    LU["Logger (instance A)"]
    A1 --> LU
    A2 --> LU
    A3 --> LU
  end

  subgraph WT["Worker thread (entry + @arkdb/mysql)"]
    B1["workers/engine.worker (dispatch)"]
    B2["MySqlConnection · auth · protocol · transport · command"]
    LW["Logger (instance B)"]
    B1 --> LW
    B2 --> LW
  end

  LU --> HSU["HilogSink"]
    LU --> FSU["FileSink → main.log"]
  LW --> HSW["HilogSink"]
LW --> FSW["FileSink → engine.log"]

  HSU --> HILOG[["hilog stream (DevEco / hdc) — both threads merge"]]
  HSW --> HILOG
  FSU --> DIR[["filesDir/logs/ (app sandbox, rotated, redacted by design; audit pending)"]]
  FSW --> DIR
```

**Decisions recorded by this design** (rationale in the cited sections):

| Decision | Choice | Why |
|---|---|---|
| Mechanism | **`hilog`** primary | Native levels/domains/tags, `%{private}` redaction, cross-thread merge, no new dependency (§6.1). *(User-confirmed.)* |
| Logger home | **`orcasql_core`, exported** | One implementation for both modules/threads; the engine ships with real logging yet stays portable (`hilog`-only unless a file path is supplied) (§8). |
| On-disk logs | **Rotating file sink, opt-in** | Field troubleshooting without DevEco; designed to exclude raw sensitive values, with device audit pending (§6.2, §7). |
| File coverage | **Both threads** (per-thread files) | The engine's protocol/auth traces are exactly the on-disk signal we want; per-thread files avoid cross-thread contention (§8). |
| Verbosity | **Build-aware default + runtime override** | Verbose locally, quiet in release, tunable live (§9). *(User-confirmed.)* |
| In-app capture | **Not implemented** | The current sinks are HiLog and rotating files; see [roadmap L24](../roadmap.md#l24). |

---

## 4. The `Logger` facade

A small static facade. Each call composes a **single intended-redacted message string** (no `printf`
varargs — that keeps the file and `hilog` content byte-identical and sidesteps ArkTS format-typing
friction). Sensitive values use `mask()` and exception text uses `errorToken()` at the call site
under the architecture guard (§7).

```typescript
export enum LogLevel { DEBUG = 0, INFO = 1, WARN = 2, ERROR = 3, FATAL = 4, OFF = 5 }

export class Logger {
  /**
   * Gate — messages below this are dropped before any sink. Set per thread.
   * Initialised build-aware at module load; `setLevel()` overrides it at runtime (§9).
   */
  static level: LogLevel = BuildProfile.DEBUG ? LogLevel.DEBUG : LogLevel.INFO;

  static d(tag: string, message: string): void { Logger.emit(LogLevel.DEBUG, tag, message); }
  static i(tag: string, message: string): void { Logger.emit(LogLevel.INFO,  tag, message); }
  static w(tag: string, message: string): void { Logger.emit(LogLevel.WARN,  tag, message); }
  static e(tag: string, message: string): void { Logger.emit(LogLevel.ERROR, tag, message); }
  static f(tag: string, message: string): void { Logger.emit(LogLevel.FATAL, tag, message); }

  /** Replace a sensitive value with a short deterministic correlation token (§7). */
  static mask(value: string): string { /* '#' + short FNV hash */ return '#0000'; }
  static errorToken(error: Object): string { /* masks exception text */ return '#0000'; }

  static setLevel(l: LogLevel): void { Logger.level = l; }
  static addSink(s: LogSink): void { /* register */ }
  static removeSink(s: LogSink): void { /* unregister */ }
  private static emit(l: LogLevel, tag: string, message: string): void { /* gate → fan out */ }
}
```

```typescript
/** A destination for log records. The facade fans every (gated) call to each sink. */
export interface LogSink {
  write(level: LogLevel, tag: string, message: string, timestampMs: number): void;
}
```

**Call-site example** (UI):

```typescript
Logger.i('Orcas.Rpc', `<- ${resp.op} id=${resp.id} ok=${resp.ok} dur=${ms}ms`);     // public tokens only
Logger.e('Orcas.App', `loadDatabases failed conn=${connId} host=${Logger.mask(host)} error=${Logger.errorToken(error)}`);
```

> **Why no varargs / `%{public}s` at the call site.** hilog's privacy formatting is powerful but
> only redacts inside *its* output. Persisted files still need source redaction, so call sites are
> designed to use `mask()` / `errorToken()` and hand both sinks the same intended-redacted string.
> The architecture guard enforces known raw-error forms; the on-device audit must still verify
> raw-value exclusion before release.

---

## 5. Tag taxonomy & domain

A single app-wide **domain** replaces the template `0x0000`; **tags** distinguish subsystems and all share an `Orcas.` prefix so one filter (`tag:Orcas.*`) shows everything while `tag:Orcas.Auth` narrows to auth. Tags are static members of a `LogTag` class rather than free constants — ArkTS has no ambient const namespace, and a class keeps the barrel export to a single symbol.

```typescript
export const LOG_DOMAIN = 0xF0C5;   // app-wide hilog service domain (was 0x0000 'testTag')

export class LogTag {
  static readonly Ability: string = 'Orcas.Ability';
  static readonly App: string = 'Orcas.App';
  // … one static per row of the table below
}
```

Call sites use `Logger.i(LogTag.App, …)`.

| Tag | Owner | Typical events |
|---|---|---|
| `Orcas.Ability` | `app/ability` | lifecycle, window stage, backup/restore |
| `Orcas.App` | `app/`, `features/` | user actions, tree load, connect/disconnect orchestration |
| `Orcas.Store` | `features/connections/data` | persistence load/save, keystore outcomes (never the secret) |
| `Orcas.Rpc` | `infrastructure/rpc/EngineRpcClient` | request/response correlation by `id`, timings, worker errors |
| `Orcas.Worker` | `workers/engine.worker` | op dispatch, session-map size, handler outcomes |
| `Orcas.Conn` | `MySqlConnection` | state transitions, connect/close, `useDatabase` |
| `Orcas.Auth` | `MySqlConnection` auth orchestration | allowlisted/masked plugin selection, auth-switch, caching_sha2 fast/full path |
| `Orcas.Proto` | `protocol/PacketChannel` | packet seq/length anomalies, reassembly |
| `Orcas.Net` | `transport/TcpTransport` | TCP connect/close, read timeout, socket errors |
| `Orcas.Query` | `MySqlConnection` + `command/Query` | row/result counts, failure kind/code/SQLSTATE, duration |

---

## 6. Sinks

### 6.1 Hilog sink (always on)

Wraps `hilog` from `@kit.PerformanceAnalysisKit` (bundled SDK — no dependency). Maps `LogLevel` → `hilog.debug/info/warn/error/fatal(LOG_DOMAIN, tag, '%{public}s', message)`. The message is designed to be redacted at the call site (§7), so `%{public}s` is the intended formatting; the device audit remains pending. Live logs appear in DevEco and via `hdc hilog`, **with the Worker and UI threads merged** into one filterable stream — the main reason `hilog` beats `console.*` for a multi-thread app.

### 6.2 Rotating file sink (opt-in, designed to exclude raw sensitive values)

Persists logs to the app sandbox for after-the-fact field diagnosis. **Off until activated** with a directory, so the engine stays `hilog`-only when embedded elsewhere.

```typescript
// Activated once per thread; no-op if never called.
Logger.enableFileSink(dirPath: string, baseName: string, level: LogLevel): void;
```

- **Location:** `<context.filesDir>/logs/` — the app's private sandbox ("installer path"), readable via DevEco Device File Browser or `hdc file recv`.
- **Files:** one active file per thread — `main.log` (UI) and `engine.log` (Worker) — plus rolled siblings `<base>.1.log … .N.log`.
- **Rotation (size-based):** when the active file reaches **`maxBytes` (default 1 MiB)**, roll — prune `.N.log`, shift `.i → .(i+1)`, rename active → `.1.log`, reopen fresh. Keep **`maxFiles` (default 5)** rolled siblings, so an active file plus five rolled files is ≈ **6 MiB/thread, ~12 MiB total**. Both knobs are public statics and may be changed before `enableFileSink` is called.
- **APIs:** `@kit.CoreFileKit` `fileIo` — `mkdirSync` (ensure dir), `openSync(CREATE|READ_WRITE|APPEND)`, `statSync().size` (rotation check), `renameSync`/`unlinkSync` (roll/prune), async `write` + `close`.
- **Ordering & non-blocking:** the sink appends to an in-memory queue and a single `async drain()` loop, guarded by a `writing` flag, empties it in order — checking rotation before each write so file I/O stays off the hot path. A failed write **degrades silently to `hilog`-only** — logging must never crash the app.
- **Rotation is synchronous.** `rotateIfNeeded()` uses `statSync`, up to five `renameSync` calls and one `unlinkSync`, all on the calling thread. At 1 MiB boundaries this briefly blocks the UI or Worker; acceptable at the current volume, noted as a limitation in [../roadmap.md](../roadmap.md#l23).

> **Why per-thread files, not one shared file.** The UI and Worker are separate contexts; a single file would mean cross-thread write interleaving or a lock. Two append-only files, each owned by one thread and correlated by ISO timestamp + the RPC `id`, are simpler and race-free (§11).

---

## 7. Privacy & redaction model

The file sink is designed to exclude **raw sensitive values**, and `hilog` should not leak secrets
in release. The output is not anonymous: `mask()` and `errorToken()` produce pseudonymous
correlation tokens. The on-device audit required by the release contract remains pending. The
rules:

1. **Secrets are never passed to the Logger.** Passwords (`RpcRequest.password`, `SecretStore` values), auth scrambles, RSA ciphertext, and the handshake salt **must not appear in any message**. This is absolute.
2. **Sensitive identifiers and errors use pseudonymous tokens.** Host/IP, user,
   schema/table/object names, and **SQL text** should use `Logger.mask()`; exception and RPC error
   text should use `Logger.errorToken()` when correlation is useful. For non-empty values, both
   return the first four hex characters of an unkeyed FNV-1a hash; empty values return the fixed
   `#empty` marker. The hash token is deterministic, dictionary-guessable, and
   collision-prone; it supports correlation but is not anonymization or a non-reversible privacy
   boundary.
3. **Non-sensitive identifiers stay public.** Our generated `connId` (a UUID, not user data), op names, RPC `id`, counts, durations, booleans, `OrcaSqlErrorKind`, MySQL error `code`/`sqlState`, and `ConnectionState` are logged in the clear — they carry the troubleshooting signal.
4. **Server version strings are excluded from diagnostics.** The server controls their suffixes,
   which may contain sensitive identifiers or control characters. Handshake logs retain only
   the detected family and allowlisted/masked authentication plugin; Worker connect logs retain
   the connection ID and session count, and UI open-session logs retain the outcome and connection
   ID. The parsed version remains unchanged in `ServerInfo`,
   RPC responses, UI display, and capability decisions.

| Value | File / hilog | Mechanism |
|---|---|---|
| Password, scramble, RSA, salt | **never** | excluded at source |
| Host / IP, user, schema, table, object, SQL | pseudonymous correlation token | `Logger.mask()` |
| Exception / RPC error message | pseudonymous token or excluded | `Logger.errorToken()` / typed metadata |
| connId, op, rpc id, counts, durations, error kind/code/sqlState, state | clear | public token |
| Server version and arbitrary suffixes | **never** | excluded at source; business value unchanged |

MySQL call sites apply these bounded formatters/contracts:

- The INFO handshake message is exactly `handshake family=<MySQL|MariaDB> plugin=<safe-plugin>`.
  It contains no version field or suffix. `ConnectionDiagnostics.test.ets` drives the real
  `connect()` call through socket mocks to a registered capture sink at INFO, covering ordinary
  versions, synthetic suffixes, control characters, MariaDB normalization, and plugin masking;
  it also checks the unchanged server metadata and a subsequent ping.
- `authPluginLogValue()` preserves only `mysql_native_password` and
  `caching_sha2_password`; every other plugin string becomes a `Logger.mask()` token.
- `queryFailureDiagnostic()` emits only error kind, a valid optional numeric code, a valid optional
  uppercase alphanumeric 5-character SQLSTATE, a bounded non-negative integer duration, and
  `Logger.errorToken(error)`. SQL text and server-message text are excluded.
- `PacketChannel` sequence and logical-size anomaly records contain numeric
  expected/actual or current/next/maximum fields only; payload bytes and decoded text are excluded.

> **Guarded call-site policy.** `check-architecture.mjs` inspects `Logger.d/i/w/e/f` calls and rejects
> raw `.message` / `.errorMessage` access, `asMessage(error)`, `JSON.stringify(error)`,
> `String(error)`, and direct interpolation of `error`, `err`, or `e`. It permits
> `Logger.errorToken()`, `Logger.mask()`, typed error kind/code/SQLSTATE metadata, durations, counts,
> and raw detail in surfaced `OrcaSqlError` values that are not persisted as diagnostics.

> The model is **redact-at-source**: the same intended-redacted string feeds both sinks, so the design
> does not rely on a sink's formatting flags. The zero-sensitive-log device audit must confirm that
> raw canary values are absent before release; it cannot establish that deterministic correlation
> tokens are anonymous.

---

## 8. Cross-thread & cross-module strategy

- **Home:** `orcasql_core/src/main/ets/core/diagnostics/` (`Logger.ets`, `LogSink.ets`, `HilogSink.ets`, `FileSink.ets`). [orcasql_core/Index.ets](../../orcasql_core/Index.ets) exports the facade, levels, tags, domain, and sink contract; concrete sink classes remain internal. `entry` imports the public API through `@arkdb/mysql`.
- **Portability preserved:** the engine calls `Logger.d/i/w/e` but **never** calls `enableFileSink`. With no file sink configured it is `hilog`-only — a CLI/ohpm consumer gets clean default behavior and zero app coupling. The HAR's "UI-free / independently shippable" contract ([../architecture.md](../architecture.md#44-reusability--distribution-portability-contract)) is intact: `hilog` is a diagnostic kit, not UI.
- **Per-thread instances:** each context configures its own `Logger.level` and `FileSink`. The UI enables its `main` file sink in [`Index.initializeAfterPrivacy`](../../entry/src/main/ets/app/pages/Index.ets), only after [`PrivacyGate`](../../entry/src/main/ets/app/privacy/PrivacyGate.ets) reports a ready, accepted decision: either the stored current revision was recovered or a new explicit agreement was successfully flushed. Before admission, ability and privacy-gate diagnostics use `hilog` only; neither file sink nor the Worker is initialized. The startup decision and failure recovery are described in [UI design §1.3](../ui/design.md#13-first-launch-privacy-notice).
- **Lazy Worker initialization:** privacy admission restores connection profiles and mounts the business shell; it does not start the Worker or automatically connect to a database. When later work requires `Index.engineClientInstance`, the [`EngineRpcClient`](../../entry/src/main/ets/infrastructure/rpc/EngineRpcClient.ets) constructor creates the Worker and sends `logDir` and `logLevel` in the flat `@Sendable` `init` message ([RpcMessages.ets](../../entry/src/main/ets/infrastructure/rpc/RpcMessages.ets)). [`engine.worker.handleInit`](../../entry/src/main/ets/workers/engine.worker.ets) sets the level and enables its `engine` file sink.
- **Convergence without plumbing:** `hilog` already merges both threads; the two files share a directory and are correlated by timestamp + RPC `id`. No log-forwarding channel is introduced.

Editable sequence source: [startup.mmd](startup.mmd).

```mermaid
sequenceDiagram
  participant Ab as EntryAbility (UI)
  participant Ix as Index (UI)
  participant Pg as PrivacyGate (UI)
  participant CC as EngineRpcClient (UI)
  participant W as engine.worker (Worker)
  Ab->>Ix: loadContent('app/pages/Index')
  Ix->>Pg: Mount gate and restore privacy decision
  Note over Ab,Pg: Before admission, hilog only - no file sinks or Worker
  Pg->>Pg: Recover current consent or flush explicit agreement
  alt Decision is ready and accepted
    Pg->>Ix: onAccepted()
    Ix->>Ix: initializeAfterPrivacy: enableFileSink(logDir,'main',level)
    Ix->>Ix: Recover connection profiles and mount business shell
    opt Later work requires the lazy engine client
      Ix->>CC: Construct EngineRpcClient(logDir,level)
      CC->>W: postMessage {op:'init', logDir, logLevel}
      W->>W: handleInit: setLevel + enableFileSink(logDir,'engine',level)
    end
  else Not agreed, or policy/storage recovery failed
    Note over Ix,Pg: Gate remains - no file sinks or Worker
  end
```

---

## 9. Build-aware level & runtime override

- **Default by build type:** `DEBUG` in debug builds, `INFO` (or `WARN`) in release — derived from the generated `BuildProfile` / a `buildConfigField` in [entry/build-profile.json5](../../entry/build-profile.json5), read once at startup.
- **Runtime override:** `Logger.setLevel(LogLevel.DEBUG)` re-opens verbosity live (e.g. a hidden diagnostics toggle later). The Worker receives its level via the `init` message so both threads agree.
- **Gating is cheap:** `emit()` returns immediately when `level > requested`, so disabled `DEBUG` traces in the hot protocol path cost a single comparison.

---

## 10. Error propagation & resilience improvements

Logging exposes failures, but two structural gaps make them hard to trace; this module also fixes them:

1. **Preserve typed errors across the Worker boundary.** `RpcResponse` carries `errorKind/errorCode/errorSqlState/errorMessage` ([RpcMessages.ets](../../entry/src/main/ets/infrastructure/rpc/RpcMessages.ets)); `EngineRpcClient` reconstructs the typed error so UI and logs retain classification.
2. **Worker resilience.** [engine.worker.ets](../../entry/src/main/ets/workers/engine.worker.ets) logs uncaught escapes. The locally installed API-24 SDK `6.1.1.125` declares `ThreadWorker.onexit?: (code: number) => void`, and the locally verified HAP build accepts that assignment; the installed toolchain is recorded in [release/toolchain-evidence.md](../release/toolchain-evidence.md). `EngineRpcClient` installs it through the nominal `EngineWorkerPort` adapter. Exit, error, message-deserialization failure, posting failure, and explicit termination share one idempotent cleanup path that terminates the Worker, cancels pending timers, rejects pending requests, and notifies the application once. An initialization-post failure defers that notification until construction has returned, so callers receive a rejected operation instead of a synchronous constructor escape. Diagnostics include only a static signal name, the public numeric exit code when present, and tokenized exceptions.
   Deterministic tests exercise the nominal port and lifecycle cleanup; target-device callback delivery remains the [G5](../roadmap.md#g5) evidence blocker.
3. **Close the silent catches.** The ~9 empty/return-only handlers get a deliberate level: best-effort `close()` failures → `DEBUG`; `ConnectionStore.load()` parse failures → `WARN` (data corruption was invisible); password-fetch failures → `WARN`; non-`NOT_FOUND` keystore errors → `ERROR` (**never** the secret). Silent-by-design stays silent **only** with an explicit comment.

---

## 11. Log record format (file)

One line per record, fixed leading columns then the free message — greppable and stable:

```
2026-06-27T14:32:05.123Z  I  Orcas.Rpc       <- connect id=42 ok=true dur=85ms
2026-06-27T14:32:05.130Z  I  Orcas.Conn      handshake family=MySQL plugin=mysql_native_password
2026-06-27T14:32:05.140Z  E  Orcas.Query     ERR 1142 (42000) id=43 host=#a3f9 schema=#7f3a
```

- **Timestamp** — ISO-8601 UTC, millisecond precision (sortable, locale-free).
- **Level** — single char `D/I/W/E/F`.
- **Tag** — `Orcas.*`, right-padded to 14 characters so messages align.
- **Message** — the string designed to exclude raw sensitive values; pseudonymous correlation
  tokens (`#a3f9`) replace selected identifiers. Device audit remains pending.

Correlation is carried **inside the message** (`id=42` for the RPC id, `connId=…` for a
connection) rather than as a dedicated column. That keeps the format to four columns while
still allowing a UI line and its Worker/engine lines to be stitched across the two files.

---

## 12. Lifecycle & configuration

| Phase | Where | Action |
|---|---|---|
| **Before privacy admission (UI)** | `EntryAbility.onCreate` → `Index` / `PrivacyGate` | Restore language and configure window appearance; keep lifecycle/privacy diagnostics `hilog`-only. No file sink, saved-connection recovery, business shell, or Worker is initialized. |
| **Privacy admission (UI)** | `PrivacyGate.onAccepted` → `Index.initializeAfterPrivacy` | Only a ready, accepted decision enables `enableFileSink(logDir,'main',Logger.level)`, then connection-profile recovery and the business shell. A new agreement requires successful Preferences flush; refusal or recovery failure leaves the gate in place. The level is already build-aware in `Logger.ets`. A file-sink initialization failure is tokenized in `hilog` and does not prevent the admitted shell from loading. |
| **Worker spawn (lazy, after admission)** | `Index.engineClientInstance` → `EngineRpcClient` ctor → `init` msg → `engine.worker.handleInit` | Later database work creates the Worker; admission alone does not. The `init` message supplies `logDir` and `logLevel`; the Worker sets its level and calls `enableFileSink(logDir,'engine',level)` for the supplied non-empty directory. |
| **Worker terminal signal** | `EngineRpcClient.failWorker()` | Mark the client terminated before callbacks, terminate once, clear and reject all pending requests, then invoke the failure listener once. Later RPCs reject before posting. |
| **Steady state** | every layer | call `Logger.d/i/w/e/f(tag, message)` only. |
| **Runtime tune** | programmatic callers | `Logger.setLevel(...)`; no settings UI exposes it today. |

Public surface added to the barrel: `Logger`, `LogLevel`, `LogSink`, `LogTag`, `LOG_DOMAIN`.

---

## 13. Performance considerations

- **Gate first:** disabled levels cost one integer compare — safe to sprinkle `DEBUG` in the packet/auth hot paths.
- **No string work when gated:** callers should avoid building expensive messages above a disabled level; for the rare costly case, guard with `if (Logger.level <= LogLevel.DEBUG)`.
- **File I/O off the hot path:** the FileSink's serialized async queue batches naturally under load; `hilog` itself is non-blocking.
- **Bounded disk:** size-based rotation caps total footprint at roughly 12 MiB across both threads.

---

## 14. Security considerations

- **OWASP A09 (logging failures):** we add real, structured, persisted logs for auth/connect/query outcomes — without logging credentials.
- **No secret material, ever** (§7 rule 1) — the chief risk in a DB client; enforced at the call sites the engine and worker introduce.
- **Sandbox-only files:** logs live in the app's private `filesDir`; no world-readable paths, no network egress (telemetry is a non-goal).
- **Pseudonymous identifiers:** host/user/schema/SQL tokens avoid storing the raw value but remain
  dictionary-guessable and collision-prone; they are not anonymization.
- **Injection-safe:** messages are plain text written to a private file, not interpolated into SQL or shell.

### 14.1 Offline release-capture audit

`tools/audit-mysql-v1-logs.mjs` verifies **caller-provided FileSink captures**, without opening a
device, enabling logging, copying/deleting files, contacting storage, or changing campaign rows:

```powershell
node tools\audit-mysql-v1-logs.mjs --input <absolute-private-bundle-directory> --manifest <relative-json> --expected <relative-binding-json>
```

Its import-safe API is `auditMysqlV1Logs({ inputRoot, manifestPath, expectedBinding })`. The caller
must construct `expectedBinding` independently from its approved campaign and fresh attempt, not
copy it out of an untrusted capture. The CLI reads the separately supplied expected-binding file
inside the explicit bundle instead. It returns JSON
`{ passed, violations, binding, observation, summary }`; exit code zero requires `passed: true`.
Failure diagnostics contain fixed categories and record ordinals, never offending text, paths,
marker values, or captured identifiers. `binding` is the validated caller binding (or `null`),
not a mismatched capture identity; `observation` is always `null` for this tool.

**A successful file audit cannot close `logging-pii-audit`.** Its summary has
`scope: "orcasql-filesink-v1"`, `completeWithinScope: true`, and `coverage` equal to the exported
`MYSQL_V1_LOG_AUDIT_COVERAGE`: required sources are `main-file`, `engine-file`, and `native-hilog`;
supported sources are only `main-file` and `engine-file`; `unsupportedSources` contains
`native-hilog`; and `complete` is `false`. Native HiLog's capture/parser contract remains an
engineering blocker, not merely an unsigned human certification. Campaign/gate integration must
retain that blocker and must not promote a logging row from a successful file-only audit.

The exact common binding fields are `campaignId`, `runId`, `scenarioId`, `deviceFixture`,
`sourceCommit`, `sourceFingerprint`, `productionHapSha256`, `testHapSha256` (nullable), `attemptId`,
`repetition` (one-based), `procedureId`, `procedurePurpose`, `startedAtUtc`, and `finishedAtUtc`.
The scenario is `logging-pii-audit`, the purpose is `capture-logs`, and timestamps use canonical
UTC with milliseconds. Nonzero source/artifact digests, a fresh independently chosen attempt ID,
and an interval of at most 24 hours bind the evidence to the requested attempt.

The private manifest has exactly `schemaVersion: 1`, `kind: "mysql-v1-log-capture"`, `binding`,
`capture`, `files`, and `canaries`:

- `capture` contains `format: "orcasql-filesink-v1"`, `level: "DEBUG"`, `initialFiles: []`,
  `inventoryComplete: true`, `writersQuiesced: true`, `buffersDrained: true`, zero
  `droppedRecords`, `prunedFiles`, `sourceReadErrors`, and `sinkWriteErrors`, `maxFiles` (1–16),
  and `rotationCounts: { main, engine }`. Each stream must exercise at least one rotation and
  retain every generation without pruning.
- Each `files` entry contains `stream`, `rotation` (zero is active), `recordCount`,
  `firstRecordAtUtc`, `lastRecordAtUtc`, and `file: { path, sha256, byteLength }`.
  Paths must identify `logs/main.log`, `logs/engine.log`, or their contiguous numbered siblings.
  All records, byte lengths, digests, boundary timestamps, chronological ordering, column
  formatting, and all ten subsystem tags are checked, including the oldest retained rotation.
- Each `canaries` entry contains `category`, private synthetic `value`, `exercisedAtUtc`, and
  `anchor: { stream, rotation, line }` (one-based). Exactly one distinct marker is required for
  each exported `MYSQL_V1_LOG_CANARY_CATEGORIES` entry: password, credential, auth-scramble,
  handshake-salt, rsa-ciphertext, private-key, host, ip-address, user, schema, table, object, uri,
  sql, result-value, metric-value, process-detail, and exception-message. The anchor must resolve
  to a corresponding subsystem record within ten seconds after the recorded exercise.

All files in the bundle must be referenced: missing captures, undeclared rotations, extra files
or directories, path traversal, aliases, symlinks/junctions, hard links, changed files, duplicate
JSON fields, malformed UTF-8, and binary controls fail closed. Limits are 8 MiB per file, 1 MiB
per JSON document, 32 MiB per bundle, 256 directory entries, eight path components, 16 KiB per log
record, and 400,000 records total. File and directory identity comparisons retain exact BigInt
device/inode values and nanosecond modification/change times; file sizes are bounded before
conversion to numeric read lengths. FileSink lines must end in LF; an incomplete final record is
rejected rather than silently ignored. Invalid UTF-8 percent-encoded diagnostic sequences also
fail rather than silently bypassing normalization. Oversized evidence must be recaptured in a shorter,
complete interval, never truncated to pass.

Handshake records accept only `handshake family=<MySQL|MariaDB> plugin=<safe-plugin>`, where the
plugin is one of the two allowlisted names or a valid mask token. Version fields, appended
suffixes, and other metadata fail the handshake format check. Normalized `server`/`serverVersion`
fields in every subsystem are prohibited regardless of value, including valid mask tokens such
as `#abcd` and `#empty`; case, underscore, and hyphen variants share the same rule.

Buffered and streamed query failures accept only the production kind spellings `Network`, `Tls`,
`Auth`, `Protocol`, `Server`, `Timeout`, `Cancelled`, and `Validation`, with optional decimal code
and uppercase alphanumeric five-character SQLSTATE, a non-negative integer duration, and a
four-hex error token or the exact `#empty` marker. Other casing, unknown kinds, and appended
payloads fail the format check. Masked identifier/error fields and authentication plugin tokens
share the same token rule; credentials, key material, and result/metric/process fields remain
prohibited even when their value is `#empty`.
Synthetic FileSink fixtures execute the production formatter, error model, and token functions
instead of maintaining separate query-failure strings.

The audit recognizes prohibited SQL/credential/authentication/key/identifier/value patterns and
strictly bounds the existing handshake, authentication, packet, and query diagnostic formats. Four-hex
`Logger.mask()`/`errorToken()` values remain permitted pseudonyms, not anonymization. Supplied
markers are checked across records/rotation boundaries, with Unicode compatibility/whitespace
normalization and common JSON, Unicode/hex escape, percent, hexadecimal, and base64 encodings.
Diagnostic decoding has two bounded rounds. Brace-form `\u{...}` escapes accept one to six
hexadecimal digits representing a Unicode scalar; malformed, surrogate, and above-`10FFFF`
values fail with a static diagnostic rather than being treated as clean text.
This is **not universal secret detection**: unregistered values, arbitrary encodings or
transformations, undocumented native HiLog layouts, and observations outside the capture are not
proved safe. The tool does not parse a native HiLog export or certify it through a reformatted
copy.

The producer/operator must independently establish source inventory completeness, actual
canary exercise, quiescence, drained writes, and zero lost/pruned records. The current FileSink
has no public flush receipt or authenticated loss counter; filling in a success flag does not
create that evidence. Missing or unprovable producer observations must remain failed/blocked.
Digest and binding checks establish consistency of the supplied observations, not their
authenticity or completeness outside the bundle. Keep raw captures and marker values in approved
private storage; only reviewed sanitized summaries belong in campaign evidence. No on-device
audit or release acceptance is claimed by the synthetic Node tests.

---

## 15. References

- HarmonyOS `@kit.PerformanceAnalysisKit` `hilog` — levels, domain/tag, `%{public}`/`%{private}` privacy formatting.
- HarmonyOS `@kit.CoreFileKit` `fileIo` — sandbox file open/write/stat/rename/unlink; `Context.filesDir`.
- [../connector/design.md](../connector/design.md#11-error-handling) — the `OrcaSqlError` model preserved across the bridge.
- [../architecture.md](../architecture.md#43-threading-model) — Worker threading; [§5](../architecture.md#5-security) security; [§4.4](../architecture.md#44-reusability--distribution-portability-contract) portability contract.
