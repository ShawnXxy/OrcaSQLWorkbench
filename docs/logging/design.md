# Logging & Diagnostics — Design (observability)

| | |
|---|---|
| **Module** | `logging` — cross-cutting observability: one `Logger` facade + pluggable sinks used by **every** module |
| **Code (when built)** | `orcasql_core/src/main/ets/diag/` (Logger + sinks, exported via **`@arkdb/mysql`**) · consumed across `entry/` (UI · Worker · RPC · stores · abilities) |
| **Companion docs** | [plan.md](./plan.md) (build phases) · [../architecture.md](../architecture.md) (threading & security) · [../connector/design.md](../connector/design.md#10-error-handling) (typed error model) |
| **Last updated** | 2026-06-30 |

OrcaSQL's hardest bugs span a **thread boundary** (UI ↔ Worker) and a **module boundary** (`entry` ↔ `orcasql_core`): a connect can fail in TCP, in the handshake, in an auth scramble, or in result-set framing — all on a background thread, inside a headless HAR. Today the logging is **ad-hoc** (hand-written `console.*` with manual prefixes on one side; untouched template `hilog` on the other) and the engine logs **nothing**. This module replaces that with a single **structured, privacy-aware `Logger`** that writes to two sinks — **`hilog`** (live, both threads, DevEco/`hdc`) and a **rotating, PII-free file** in the app sandbox (field troubleshooting without a debugger). It deliberately reuses the existing UI↔Worker RPC bridge and the typed [`OrcaSqlError`](../connector/design.md#10-error-handling) rather than inventing a new transport.

> **Status (2026-06-30): ✅ implemented.** The “current state / today” descriptions below are the **pre-implementation baseline** that motivated this design — all of it is now remediated (unified `Logger` + `hilog`/rotating file sinks across both threads, typed errors preserved over the bridge, silent `catch` blocks closed). See [plan.md](./plan.md) for the build status.

> **Why this is its own doc.** Logging is *cross-cutting* — not a user-visible milestone — but it follows the repo's feature-area pattern ([docs/README.md](../README.md)): a `design.md` (this file) plus a standalone [plan.md](./plan.md) numbered from **P1**.

---

## 1. Goals & non-goals

### 1.1 Goals

- **One Logger, everywhere** — UI, view-model/RPC, Worker, stores, abilities, **and** the engine — with consistent levels, tags, and formatting.
- **Two sinks:** `hilog` (always on) + an **opt-in rotating file** in the app sandbox.
- **PII-free on disk by construction** — no passwords, and host/user/schema/SQL **masked** in persisted logs.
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

## 2. Baseline we replaced *(historical — pre-implementation state; now remediated, see [plan.md](./plan.md))*

Two disjoint mechanisms, split by layer, plus silent swallowing. No abstraction exists.

| Concern | Today |
|---|---|
| App / Worker / RPC | **16 `console.*`** calls — [pages/Index.ets](../../entry/src/main/ets/pages/Index.ets) (7), [workers/core.worker.ets](../../entry/src/main/ets/workers/core.worker.ets) (6), [viewmodel/CoreClient.ets](../../entry/src/main/ets/viewmodel/CoreClient.ets) (3); free-form string concatenation with three ad-hoc prefixes (`[OrcaSQL]`, `[OrcaSQL][worker]`, `[OrcaSQL][rpc]`) and two with none. |
| Ability lifecycle | **12 `hilog`** calls — all IDE-template, on domain `0x0000`, tag `'testTag'` ([entryability/EntryAbility.ets](../../entry/src/main/ets/entryability/EntryAbility.ets), [entrybackupability/EntryBackupAbility.ets](../../entry/src/main/ets/entrybackupability/EntryBackupAbility.ets)). |
| Engine (`orcasql_core`) | **Zero logging** — pure by design; communicates only by throwing `OrcaSqlError`. The trickiest layers (handshake/auth/framing/TCP) are dark. |
| Abstraction | **None** — no `Logger` class anywhere. |
| Privacy | Only `hilog` uses `%{public}s`; the hand-written `console.*` concatenates raw values (host, connId, db names, server versions). |
| Typed errors | `OrcaSqlError{kind,code,sqlState}` is **flattened to `new Error(message)`** at the `CoreClient` boundary — classification is lost before the UI sees it. |
| Silent failures | **~9 empty / return-only `catch`** blocks (best-effort `close()`, `ConnectionStore.load()` → `[]`, password fetch → `''`, `closeSession().catch(()=>{})`). |
| Worker resilience | **No `onerror`/`onmessageerror`/`onexit`** in the Worker; the only net is `CoreClient.onerror`, which rejects **without logging**. |

> **Evaluation takeaway.** The signal is fragmented and lossy: no levels, no domains, no privacy discipline, no engine visibility, and failures that vanish. Every item above is addressed by §3–§10.

---

## 3. Architecture overview

A thin `Logger` **facade** fans every call out to a registry of **sinks**. The facade and sinks live in `orcasql_core/diag/` and are exported from the package barrel, so both modules — and both threads — use the *same* code. Because the UI thread and the Worker are **separate JS contexts**, each loads its **own** Logger instance (its own level + its own file handle); they converge in two places that need no plumbing: the shared `hilog` stream, and the app-sandbox log directory.

```mermaid
flowchart TB
  subgraph UIT["UI thread (entry)"]
    A1["pages / components / dialog / stores"]
    A2["viewmodel/CoreClient (RPC)"]
    A3["entryability (lifecycle)"]
    LU["Logger (instance A)"]
    A1 --> LU
    A2 --> LU
    A3 --> LU
  end

  subgraph WT["Worker thread (entry + @arkdb/mysql)"]
    B1["workers/core.worker (dispatch)"]
    B2["MySqlConnection · auth · protocol · transport · command"]
    LW["Logger (instance B)"]
    B1 --> LW
    B2 --> LW
  end

  LU --> HSU["HilogSink"]
    LU --> FSU["FileSink → orcas-main.log"]
  LW --> HSW["HilogSink"]
LW --> FSW["FileSink → orcas-engine.log"]

  HSU --> HILOG[["hilog stream (DevEco / hdc) — both threads merge"]]
  HSW --> HILOG
  FSU --> DIR[["filesDir/logs/ (app sandbox, rotated, PII-free)"]]
  FSW --> DIR
```

**Decisions recorded by this design** (rationale in the cited sections):

| Decision | Choice | Why |
|---|---|---|
| Mechanism | **`hilog`** primary | Native levels/domains/tags, `%{private}` redaction, cross-thread merge, no new dependency (§6.1). *(User-confirmed.)* |
| Logger home | **`orcasql_core`, exported** | One implementation for both modules/threads; the engine ships with real logging yet stays portable (`hilog`-only unless a file path is supplied) (§8). |
| On-disk logs | **Rotating file sink, opt-in** | Field troubleshooting without DevEco; PII-free by construction (§6.2, §7). |
| File coverage | **Both threads** (per-thread files) | The engine's protocol/auth traces are exactly the on-disk signal we want; per-thread files avoid cross-thread contention (§8). |
| Verbosity | **Build-aware default + runtime override** | Verbose locally, quiet in release, tunable live (§9). *(User-confirmed.)* |
| In-app capture | **Deferred** | Avoid over-engineering; sink interface leaves the seam (§15). |

---

## 4. The `Logger` facade

A small static facade. Each call composes a **single, already-safe message string** (no `printf` varargs — that keeps the file and `hilog` content byte-identical and sidesteps ArkTS format-typing friction). Sensitive values are wrapped with `mask()` at the call site (§7).

```typescript
export enum LogLevel { DEBUG = 0, INFO = 1, WARN = 2, ERROR = 3, FATAL = 4, OFF = 5 }

export class Logger {
  /** Gate — messages below this are dropped before any sink. Set per thread. */
  static level: LogLevel = LogLevel.DEBUG;

  static d(tag: string, message: string): void { Logger.emit(LogLevel.DEBUG, tag, message); }
  static i(tag: string, message: string): void { Logger.emit(LogLevel.INFO,  tag, message); }
  static w(tag: string, message: string): void { Logger.emit(LogLevel.WARN,  tag, message); }
  static e(tag: string, message: string): void { Logger.emit(LogLevel.ERROR, tag, message); }
  static f(tag: string, message: string): void { Logger.emit(LogLevel.FATAL, tag, message); }

  /** Mask a sensitive value into a stable, non-reversible correlation token (§7). */
  static mask(value: string): string { /* '#' + short FNV hash */ return '#0000'; }

  static setLevel(l: LogLevel): void { Logger.level = l; }
  static addSink(s: LogSink): void { /* register */ }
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
Logger.e('Orcas.App', `loadDatabases failed conn=${connId} host=${Logger.mask(host)}: ${msg}`);
```

> **Why no varargs / `%{public}s` at the call site.** hilog's privacy formatting is powerful but only redacts inside *its* output. Persisted files would still need redaction, so we **redact at the source** with `mask()` and hand both sinks the identical safe string. Simpler, consistent, and "no PII on disk" holds by construction. `%{private}` remains available as a future opt-in for richer local-only hilog detail (§15).

---

## 5. Tag taxonomy & domain

A single app-wide **domain** replaces the template `0x0000`; **tags** distinguish subsystems and all share an `Orcas.` prefix so one filter (`tag:Orcas.*`) shows everything while `tag:Orcas.Auth` narrows to auth.

```typescript
export const LOG_DOMAIN = 0xF0C5;   // app-wide hilog service domain (was 0x0000 'testTag')
```

| Tag | Owner | Typical events |
|---|---|---|
| `Orcas.Ability` | `entryability`, `entrybackupability` | lifecycle, window stage, backup/restore |
| `Orcas.App` | `pages/`, `components/`, `dialog/` | user actions, tree load, connect/disconnect orchestration |
| `Orcas.Store` | `store/ConnectionStore`, `SecretStore` | persistence load/save, keystore outcomes (never the secret) |
| `Orcas.Rpc` | `viewmodel/CoreClient` | request/response correlation by `id`, timings, worker errors |
| `Orcas.Worker` | `workers/core.worker` | op dispatch, session-map size, handler outcomes |
| `Orcas.Conn` | `MySqlConnection` | state transitions, connect/close, `useDatabase` |
| `Orcas.Auth` | `auth/*` | plugin selection, auth-switch, caching_sha2 fast/full path |
| `Orcas.Proto` | `protocol/PacketChannel` | packet seq/length anomalies, reassembly |
| `Orcas.Net` | `transport/TcpTransport` | TCP connect/close, read timeout, socket errors |
| `Orcas.Query` | `command/Query` | column count, row count, ERR packets, duration |

---

## 6. Sinks

### 6.1 Hilog sink (always on)

Wraps `hilog` from `@kit.PerformanceAnalysisKit` (bundled SDK — no dependency). Maps `LogLevel` → `hilog.debug/info/warn/error/fatal(LOG_DOMAIN, tag, '%{public}s', message)`. The message is already PII-free (§7), so `%{public}s` is correct and complete. Live logs appear in DevEco and via `hdc hilog`, **with the Worker and UI threads merged** into one filterable stream — the main reason `hilog` beats `console.*` for a multi-thread app.

### 6.2 Rotating file sink (opt-in, PII-free)

Persists logs to the app sandbox for after-the-fact field diagnosis. **Off until activated** with a directory, so the engine stays `hilog`-only when embedded elsewhere.

```typescript
// Activated once per thread; no-op if never called.
Logger.enableFileSink(dirPath: string, baseName: string, level: LogLevel): void;
```

- **Location:** `<context.filesDir>/logs/` — the app's private sandbox ("installer path"), readable via DevEco Device File Browser or `hdc file recv`.
- **Files:** one active file per thread — `orcas-main.log` (UI) and `orcas-engine.log` (Worker) — plus rolled siblings `orcas-<base>.1.log … .N.log`.
- **Rotation (size-based):** when the active file reaches **`maxBytes` (default 1 MiB)**, roll — prune `.N.log`, shift `.i → .(i+1)`, rename active → `.1.log`, reopen fresh. Keep **`maxFiles` (default 5)** ⇒ ~5 MiB/thread, ~10 MiB total. Both knobs are configurable.
- **APIs:** `@kit.CoreFileKit` `fileIo` — `mkdirSync` (ensure dir), `openSync(CREATE|READ_WRITE|APPEND)`, `statSync().size` (rotation check), `renameSync`/`unlinkSync` (roll/prune), async `write` + `close`.
- **Ordering & non-blocking:** a per-sink **serialized async write queue** (a `Promise` chain) appends lines in order and checks rotation before each write, keeping file I/O off the hot path. A failed write **degrades silently to `hilog`-only** — logging must never crash the app.

> **Why per-thread files, not one shared file.** The UI and Worker are separate contexts; a single file would mean cross-thread write interleaving or a lock. Two append-only files, each owned by one thread and correlated by ISO timestamp + the RPC `id`, are simpler and race-free (§11).

---

## 7. Privacy & redaction model

The file sink must be **PII-free by construction**, and `hilog` should not leak secrets in release. The rules:

1. **Secrets are never passed to the Logger.** Passwords (`RpcRequest.password`, `SecretStore` values), auth scrambles, RSA ciphertext, and the handshake salt **must not appear in any message** — enforced by review and by the call sites in P4/P5. This is absolute.
2. **Sensitive identifiers are masked.** Host/IP, user, schema/table/object names, and **SQL text** are wrapped with `Logger.mask()`, which returns a **stable, non-reversible token** (`'#' + short FNV-1a hash`). Stability is a feature: two lines about the same host share `#a3f9` so you can *correlate without disclosing*.
3. **Non-sensitive identifiers stay public.** Our generated `connId` (a UUID, not user data), op names, RPC `id`, counts, durations, booleans, `OrcaSqlErrorKind`, MySQL error `code`/`sqlState`, and `ConnectionState` are logged in the clear — they carry the troubleshooting signal.
4. **Server version** is treated as public (useful, low-risk); switch to `mask()` if a deployment considers it sensitive.

| Value | File / hilog | Mechanism |
|---|---|---|
| Password, scramble, RSA, salt | **never** | excluded at source |
| Host / IP, user, schema, table, object, SQL | masked token | `Logger.mask()` |
| connId, op, rpc id, counts, durations, error kind/code/sqlState, state | clear | public token |
| Server version | clear (configurable) | public token |

> The model is **redact-at-source**: because the same safe string feeds both sinks, "no PII on disk" and "no secrets in release `hilog`" are guaranteed by the *message*, not by a sink's formatting flags.

---

## 8. Cross-thread & cross-module strategy

- **Home:** `orcasql_core/src/main/ets/diag/` (`Logger.ets`, `LogSink.ets` + `HilogSink`, `FileSink.ets`), re-exported from [orcasql_core/Index.ets](../../orcasql_core/Index.ets). `entry` already imports engine types from `@arkdb/mysql`, so `import { Logger, LogLevel } from '@arkdb/mysql'` resolves the same way. An optional thin `entry/src/main/ets/common/log/Logger.ets` re-export keeps app imports ergonomic.
- **Portability preserved:** the engine calls `Logger.d/i/w/e` but **never** calls `enableFileSink`. With no file sink configured it is `hilog`-only — a CLI/ohpm consumer gets clean default behavior and zero app coupling. The HAR's "UI-free / independently shippable" contract ([../architecture.md](../architecture.md#44-reusability--distribution-portability-contract)) is intact: `hilog` is a diagnostic kit, not UI.
- **Per-thread instances:** each context configures its own `Logger.level` and its own `FileSink`. The UI thread initializes early in `EntryAbility.onCreate` (it has `this.context.filesDir`); the Worker can't easily obtain a `Context`, so the UI thread **passes the logs directory path + level to the Worker as a flat `@Sendable` `init` message** ([viewmodel/RpcMessages.ets](../../entry/src/main/ets/viewmodel/RpcMessages.ets)) — a string crosses cleanly, a callback would not. The Worker then enables its own `orcas-engine.log` sink.
- **Convergence without plumbing:** `hilog` already merges both threads; the two files share a directory and are correlated by timestamp + RPC `id`. No log-forwarding channel is introduced.

```mermaid
sequenceDiagram
  participant Ab as EntryAbility (UI)
  participant CC as CoreClient (UI)
  participant W as core.worker (Worker)
  Ab->>Ab: Logger.setLevel(build) + enableFileSink(filesDir/logs,'main')
  CC->>W: postMessage {op:'init', logDir, level}
  W->>W: Logger.setLevel(level) + enableFileSink(logDir,'engine')
  Note over Ab,W: thereafter every layer just calls Logger.*; hilog merges, files are per-thread
```

---

## 9. Build-aware level & runtime override

- **Default by build type:** `DEBUG` in debug builds, `INFO` (or `WARN`) in release — derived from the generated `BuildProfile` / a `buildConfigField` in [entry/build-profile.json5](../../entry/build-profile.json5), read once at startup.
- **Runtime override:** `Logger.setLevel(LogLevel.DEBUG)` re-opens verbosity live (e.g. a hidden diagnostics toggle later). The Worker receives its level via the `init` message so both threads agree.
- **Gating is cheap:** `emit()` returns immediately when `level > requested`, so disabled `DEBUG` traces in the hot protocol path cost a single comparison.

---

## 10. Error propagation & resilience improvements

Logging exposes failures, but two structural gaps make them hard to trace; this module also fixes them:

1. **Preserve typed errors across the Worker boundary.** `RpcResponse` already carries `errorKind/errorCode/errorSqlState/errorMessage` ([RpcMessages.ets](../../entry/src/main/ets/viewmodel/RpcMessages.ets)), but `CoreClient` discards them with `new Error(message)`. We reconstruct a typed/structured error (kind + code + sqlState + message) on the client so both the **log line** and the **UI** see the classification — turning "Failed to list objects" into "Server 1142 (42000) on conn …".
2. **Worker resilience.** Add `workerPort.onerror` and `onmessageerror` in [core.worker.ets](../../entry/src/main/ets/workers/core.worker.ets) (currently absent) to log uncaught escapes; have `CoreClient.onerror` **log before** `rejectAll`.
3. **Close the silent catches.** The ~9 empty/return-only handlers get a deliberate level: best-effort `close()` failures → `DEBUG`; `ConnectionStore.load()` parse failures → `WARN` (data corruption was invisible); password-fetch failures → `WARN`; non-`NOT_FOUND` keystore errors → `ERROR` (**never** the secret). Silent-by-design stays silent **only** with an explicit comment.

---

## 11. Log record format (file)

One line per record, fixed leading columns then the free message — greppable and stable:

```
2026-06-27T14:32:05.123Z  I  Orcas.Rpc    #42  <- connect ok=true dur=85ms server=8.0.44
2026-06-27T14:32:05.140Z  E  Orcas.Query  #43  ERR 1142 (42000) host=#a3f9 schema=#7f3a
```

- **Timestamp** — ISO-8601 UTC, millisecond precision (sortable, locale-free).
- **Level** — single char `D/I/W/E/F`.
- **Tag** — `Orcas.*`, left-padded to align.
- **Correlation** — the RPC `#id` (and/or `connId`) to stitch a UI line to its Worker/engine lines across the two files.
- **Message** — the PII-free string; masked tokens (`#a3f9`) for sensitive identifiers.

---

## 12. Lifecycle & configuration

| Phase | Where | Action |
|---|---|---|
| **Startup (UI)** | `EntryAbility.onCreate` | set build-aware `Logger.level`; `enableFileSink(filesDir+'/logs','main',level)` (earliest point with `Context`). |
| **Worker spawn** | `CoreClient` ctor → `init` msg → `core.worker` | Worker sets its level and `enableFileSink(logDir,'engine',level)`. |
| **Steady state** | every layer | call `Logger.d/i/w/e/f(tag, message)` only. |
| **Runtime tune** | anywhere | `Logger.setLevel(...)` (future diagnostics toggle). |

Public surface added to the barrel: `Logger`, `LogLevel`, `LogSink`, `LOG_DOMAIN` (and the `Orcas.*` tag constants).

---

## 13. Performance considerations

- **Gate first:** disabled levels cost one integer compare — safe to sprinkle `DEBUG` in the packet/auth hot paths.
- **No string work when gated:** callers should avoid building expensive messages above a disabled level; for the rare costly case, guard with `if (Logger.level <= LogLevel.DEBUG)`.
- **File I/O off the hot path:** the FileSink's serialized async queue batches naturally under load; `hilog` itself is non-blocking.
- **Bounded disk:** size-based rotation caps total footprint (~10 MiB) — important on tablets.

---

## 14. Security considerations

- **OWASP A09 (logging failures):** we add real, structured, persisted logs for auth/connect/query outcomes — without logging credentials.
- **No secret material, ever** (§7 rule 1) — the chief risk in a DB client; enforced at the call sites the engine and worker introduce.
- **Sandbox-only files:** logs live in the app's private `filesDir`; no world-readable paths, no network egress (telemetry is a non-goal).
- **Masked identifiers:** host/user/schema/SQL are non-reversible tokens on disk, so a shared log file can't leak topology or data.
- **Injection-safe:** messages are plain text written to a private file, not interpolated into SQL or shell.

---

## 15. Future extensions (seams left in place)

- **In-memory ring buffer sink** → backs an **in-app output/log pane** ([../architecture.md](../architecture.md) bottom pane) and a "copy diagnostics" action — just another `LogSink`.
- **Selective `%{private}` hilog detail** — a debug-only mode that hands raw identifiers to `hilog` (never the file) for deep local sessions.
- **Structured/JSON sink** for machine parsing or eventual export.
- **Per-tag levels** (e.g. `Orcas.Proto=DEBUG`, rest `INFO`) if one subsystem needs isolation.

---

## 16. References

- HarmonyOS `@kit.PerformanceAnalysisKit` `hilog` — levels, domain/tag, `%{public}`/`%{private}` privacy formatting.
- HarmonyOS `@kit.CoreFileKit` `fileIo` — sandbox file open/write/stat/rename/unlink; `Context.filesDir`.
- [../connector/design.md](../connector/design.md#10-error-handling) — the `OrcaSqlError` model preserved across the bridge.
- [../architecture.md](../architecture.md#43-threading-model) — Worker threading; [§5](../architecture.md#5-security) security; [§4.4](../architecture.md#44-reusability--distribution-portability-contract) portability contract.
