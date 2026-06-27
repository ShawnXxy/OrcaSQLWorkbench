# Logging & Diagnostics — Implementation Plan

| | |
|---|---|
| **Module** | `logging` — cross-cutting `Logger` + sinks in `orcasql_core/diag/` (exported via `@arkdb/mysql`), wired across `entry/` |
| **Design** | [design.md](./design.md) · [../architecture.md](../architecture.md#43-threading-model) (threading/security) · [../connector/design.md](../connector/design.md#10-error-handling) (error model) |
| **Roadmap context** | Cross-cutting — supports every milestone; not a user-visible feature ([../roadmap.md](../roadmap.md)) |
| **Last updated** | 2026-06-27 |

This is the **standalone plan** for the logging system designed in [design.md](./design.md). Phases are numbered **within this module** (P1, P2, …) with **no cross-module phase dependencies**: the engine work (P1, P5) is part of the `@arkdb/mysql` HAR; the app wiring (P3, P4) lives in `entry`. Check items off as you go.

> **Current status (2026-06-27).** ✅ **Implemented — builds green** (`assembleHar` + `assembleHap` BUILD SUCCESSFUL). All phases **P1–P6** are done: the unified `Logger` (hilog + rotating PII-free file sink) lives in `orcasql_core/diag/` and is used across both modules and both threads; every ad-hoc `console.*` and IDE-template `hilog` call is migrated; typed `OrcaSqlError` now survives the RPC bridge; the Worker gained `onerror`/`onmessageerror`; the previously-silent `catch` blocks now log; and a PII audit confirmed no secret/password is ever logged. The build-aware default level lives in the **core** `Logger` (the entry module has no root `BuildProfile.ets`). See [design.md §2](./design.md#2-current-state--what-we-replace) for the original (pre-implementation) evaluation.

> **Decoupling.** The only contract other code depends on is the exported logging API — `Logger`, `LogLevel`, `LogSink`, `LOG_DOMAIN`, and the `Orcas.*` tags. The engine uses the facade but **never** activates the file sink, so `orcasql_core` stays `hilog`-only and portable ([design.md §8](./design.md#8-cross-thread--cross-module-strategy)).

---

## P1 — Logger core (facade + hilog sink)

**Objective:** a single structured `Logger` routing to `hilog`, exported from the package — usable immediately by both modules.

**Tasks**
- [ ] `orcasql_core/src/main/ets/diag/LogSink.ets`: `enum LogLevel`, `interface LogSink { write(level, tag, message, timestampMs) }`, and `const LOG_DOMAIN = 0xF0C5`.
- [ ] `orcasql_core/src/main/ets/diag/HilogSink.ets`: `class HilogSink implements LogSink` mapping levels → `hilog.debug/info/warn/error/fatal(LOG_DOMAIN, tag, '%{public}s', message)` (`hilog` from `@kit.PerformanceAnalysisKit`).
- [ ] `orcasql_core/src/main/ets/diag/Logger.ets`: static facade — `level`, `d/i/w/e/f(tag, message)`, `emit()` (gate → fan out to sinks), `setLevel()`, `addSink()`, and `mask(value)` (stable non-reversible `'#'+FNV-1a` token). Registers a `HilogSink` by default.
- [ ] Define the `Orcas.*` tag constants ([design.md §5](./design.md#5-tag-taxonomy--domain)) — exported string consts (or a `LogTag` namespace).
- [ ] Export `Logger`, `LogLevel`, `LogSink`, `LOG_DOMAIN` (+ tags) from [orcasql_core/Index.ets](../../orcasql_core/Index.ets).
- [ ] *(optional)* `entry/src/main/ets/common/log/Logger.ets` — re-export from `@arkdb/mysql` for ergonomic app imports.

**Touches:** new `orcasql_core/src/main/ets/diag/**`, [orcasql_core/Index.ets](../../orcasql_core/Index.ets).

**Deliverable:** `Logger.i('Orcas.App', 'hello')` compiles in both modules and shows in `hilog` under domain `0xF0C5`, tag `Orcas.App`.

**Acceptance**
- HAR builds (`assembleHar`) — catches ArkTS-only lints the LSP misses.
- `import { Logger, LogLevel } from '@arkdb/mysql'` resolves from `entry`.
- Level gate works: `setLevel(WARN)` suppresses `d/i`.
- No secrets/PII helpers leak — `mask()` returns a non-reversible token.

---

## P2 — Rotating file sink (PII-free, opt-in)

**Objective:** persist logs to the app sandbox with size-based rotation, off until a directory is supplied.

**Tasks**
- [ ] `orcasql_core/src/main/ets/diag/FileSink.ets`: `class FileSink implements LogSink` using `@kit.CoreFileKit` `fileIo` — `mkdirSync` (ensure `logs/`), `openSync(CREATE|READ_WRITE|APPEND)`, `statSync().size`, `renameSync`/`unlinkSync`.
- [ ] Rotation: roll at **`maxBytes` (default 1 MiB)**, keep **`maxFiles` (default 5)** — prune `.N.log`, shift `.i → .(i+1)`, rename active → `.1.log`, reopen.
- [ ] Serialized **async write queue** (Promise chain) for ordered, non-blocking appends; **degrade to `hilog`-only on any file error** (never throw).
- [ ] Line format per [design.md §11](./design.md#11-log-record-format-file): `ISO-8601Z  <L>  <tag>  #<id>  <message>`.
- [ ] `Logger.enableFileSink(dirPath, baseName, level)` — registers a `FileSink`; idempotent; no-op if never called.

**Touches:** new `orcasql_core/src/main/ets/diag/FileSink.ets`, [orcasql_core/Index.ets](../../orcasql_core/Index.ets) (export `enableFileSink`).

**Deliverable:** after `enableFileSink`, records append to `<dir>/orcas-<base>.log` and roll at the size cap.

**Acceptance**
- HAR builds; writing 1 MiB+ produces `orcas-<base>.1.log … .5.log` and prunes the oldest.
- A forced file error falls back to `hilog`-only without crashing.
- Lines are PII-free (only masked tokens / public values) and timestamp-ordered.

---

## P3 — Bootstrap & build-aware level (wire both threads)

**Objective:** initialize the Logger on the UI thread and the Worker, with verbosity tied to build type.

**Tasks**
- [ ] Build-aware default: read debug/release from the generated `BuildProfile` / a `buildConfigField` in [entry/build-profile.json5](../../entry/build-profile.json5); map to `DEBUG` (debug) / `INFO` (release).
- [ ] [entryability/EntryAbility.ets](../../entry/src/main/ets/entryability/EntryAbility.ets) `onCreate`: `Logger.setLevel(default)` then `Logger.enableFileSink(this.context.filesDir + '/logs', 'main', level)`; migrate the 9 template `hilog` calls to `Logger` (tag `Orcas.Ability`, real domain).
- [ ] [entrybackupability/EntryBackupAbility.ets](../../entry/src/main/ets/entrybackupability/EntryBackupAbility.ets): migrate the 2 template `hilog` calls to `Logger`.
- [ ] Add an `init` op to the RPC envelope: extend [viewmodel/RpcMessages.ets](../../entry/src/main/ets/viewmodel/RpcMessages.ets) (`logDir: string`, `logLevel: number`); [viewmodel/CoreClient.ets](../../entry/src/main/ets/viewmodel/CoreClient.ets) sends it once at construction.
- [ ] [workers/core.worker.ets](../../entry/src/main/ets/workers/core.worker.ets): handle `init` → `Logger.setLevel(level)` + `Logger.enableFileSink(logDir, 'engine', level)`.

**Touches:** [EntryAbility.ets](../../entry/src/main/ets/entryability/EntryAbility.ets), [EntryBackupAbility.ets](../../entry/src/main/ets/entrybackupability/EntryBackupAbility.ets), [RpcMessages.ets](../../entry/src/main/ets/viewmodel/RpcMessages.ets), [CoreClient.ets](../../entry/src/main/ets/viewmodel/CoreClient.ets), [core.worker.ets](../../entry/src/main/ets/workers/core.worker.ets), [entry/build-profile.json5](../../entry/build-profile.json5).

**Deliverable:** both threads log to `hilog` + their own rotating file; a release build defaults to `INFO`.

**Acceptance**
- HAP builds (`assembleHap`).
- On launch, `filesDir/logs/orcas-main.log` and `orcas-engine.log` both appear after a connect.
- No `'testTag'` / domain `0x0000` remains; ability logs show under `Orcas.Ability` / `0xF0C5`.
- Debug build emits `DEBUG`; release build suppresses it.

---

## P4 — Migrate app/worker/RPC logs + harden error & resilience paths

**Objective:** remove every ad-hoc `console.*`, preserve typed errors across the bridge, and close the silent failures.

**Tasks**
- [ ] [pages/Index.ets](../../entry/src/main/ets/pages/Index.ets): replace 7 `console.*` with `Logger` (tag `Orcas.App`); log the silent password-fetch catch and the two `closeSession().catch(()=>{})`.
- [ ] [viewmodel/CoreClient.ets](../../entry/src/main/ets/viewmodel/CoreClient.ets): replace 3 `console.*` (tag `Orcas.Rpc`); add per-op timing (`dur=…ms`); **reconstruct a typed/structured error** from `RpcResponse.errorKind/errorCode/errorSqlState` instead of `new Error(message)`; **log in `onerror` before** `rejectAll`.
- [ ] [workers/core.worker.ets](../../entry/src/main/ets/workers/core.worker.ets): replace 6 `console.*` (tag `Orcas.Worker`); add `workerPort.onerror` + `onmessageerror`; give the ~4 best-effort `close()` catches a `DEBUG` line.
- [ ] [store/ConnectionStore.ets](../../entry/src/main/ets/store/ConnectionStore.ets): log `load()` parse/read failure at `WARN` (tag `Orcas.Store`) instead of a silent `[]`.
- [ ] [store/SecretStore.ets](../../entry/src/main/ets/store/SecretStore.ets): log non-`NOT_FOUND` keystore errors at `ERROR` — **never the secret**.
- [ ] Apply the privacy rules ([design.md §7](./design.md#7-privacy--redaction-model)): `mask()` host/user/schema/SQL; keep connId/op/id/counts public; assert no password is ever logged.

**Touches:** [Index.ets](../../entry/src/main/ets/pages/Index.ets), [CoreClient.ets](../../entry/src/main/ets/viewmodel/CoreClient.ets), [core.worker.ets](../../entry/src/main/ets/workers/core.worker.ets), [ConnectionStore.ets](../../entry/src/main/ets/store/ConnectionStore.ets), [SecretStore.ets](../../entry/src/main/ets/store/SecretStore.ets).

**Deliverable:** zero ad-hoc `console.*` in the app; failures carry `kind/code/sqlState` to the UI and the logs.

**Acceptance**
- `grep` finds no `console.` in `entry/src/main/ets/**` (except inside the Logger, if any).
- A server error (e.g. denied `SHOW`) surfaces `kind=server code=1142 sqlState=42000` in the log and UI, not a bare message.
- Forcing a Worker throw produces a logged `Orcas.Worker` error and a rejected (not hung) UI promise.
- Inspected log files contain **no** password and only masked host/schema.

---

## P5 — Instrument the engine (PII-safe traces)

**Objective:** make the connect/auth/query path observable end to end at `DEBUG`, without secrets.

**Tasks**
- [ ] [MySqlConnection.ets](../../orcasql_core/src/main/ets/MySqlConnection.ets): log `ConnectionState` transitions, handshake plugin chosen, auth path taken, `query()` start/rowCount/`dur=…ms`, `useDatabase`, `close` (tags `Orcas.Conn`/`Orcas.Auth`/`Orcas.Query`).
- [ ] [transport/TcpTransport.ets](../../orcasql_core/src/main/ets/transport/TcpTransport.ets): TCP connect/close, read timeout, socket errors (tag `Orcas.Net`; host via `mask()`).
- [ ] `orcasql_core/src/main/ets/auth/*`: plugin selection, `AuthSwitchRequest`, caching_sha2 fast vs full path — **no password/scramble/RSA/salt** (tag `Orcas.Auth`).
- [ ] [protocol/PacketChannel.ets](../../orcasql_core/src/main/ets/protocol/PacketChannel.ets): sequence-id / length anomalies, 0xFFFFFF reassembly, framing errors (tag `Orcas.Proto`).
- [ ] [command/Query.ets](../../orcasql_core/src/main/ets/command/Query.ets): column count, row count, ERR `code`/`sqlState`, OK affectedRows/warnings (tag `Orcas.Query`).
- [ ] Keep verbose per-packet traces at `DEBUG` (off in release); guard any costly message build with a level check.

**Touches:** [MySqlConnection.ets](../../orcasql_core/src/main/ets/MySqlConnection.ets), [transport/TcpTransport.ets](../../orcasql_core/src/main/ets/transport/TcpTransport.ets), `auth/**`, [protocol/PacketChannel.ets](../../orcasql_core/src/main/ets/protocol/PacketChannel.ets), [command/Query.ets](../../orcasql_core/src/main/ets/command/Query.ets).

**Deliverable:** a failed connect/auth/query leaves a readable `Orcas.Net→Conn→Auth→Proto→Query` trail in `hilog` and `orcas-engine.log`.

**Acceptance**
- HAR builds; a normal connect emits an ordered trace at `DEBUG`.
- An auth failure shows the plugin + path + `OrcaSqlErrorKind` with **no** secret bytes.
- Release level (`INFO`) suppresses the per-packet `DEBUG` noise.
- A scoped search confirms no password/scramble/salt is ever passed to `Logger`.

---

## P6 — Validate (build, device, PII audit, docs)

**Objective:** prove the system end to end and lock in the conventions.

**Tasks**
- [ ] Build the HAR: `assembleHar` (per [repo build notes](../../orcasql_core/README.md)) — must be `BUILD SUCCESSFUL` (ArkTS-only lints).
- [ ] Build the HAP: `assembleHap` (`entry@default`) — `BUILD SUCCESSFUL`.
- [ ] Device/emulator: connect to MySQL; in DevEco filter `hilog` by domain `0xF0C5` / tag `Orcas.*`; confirm structured, leveled, merged UI+Worker logs.
- [ ] **PII audit:** pull `filesDir/logs/*` (DevEco Device File Browser / `hdc file recv`); confirm rotation, ordering, **no password**, and masked host/schema/SQL.
- [ ] Confirm a **release** build defaults to `INFO`/`WARN` and suppresses `DEBUG`.
- [ ] Update [../roadmap.md](../roadmap.md) + [../README.md](../README.md) (add the `logging` feature-area row) and add a short logging note to [orcasql_core/README.md](../../orcasql_core/README.md); record build/PII facts in repo memory.

**Touches:** docs (`roadmap.md`, `docs/README.md`, `orcasql_core/README.md`), repo memory.

**Deliverable:** verified dual-sink logging across both threads/modules, with a PII-free on-disk trail and updated docs.

**Acceptance**
- HAR + HAP both build green.
- `hilog` shows tagged, leveled logs from UI **and** Worker under one domain.
- Rotated log files exist, stay within budget (~10 MiB), and pass the PII audit.
- Release verbosity is reduced; docs/indexes reference the logging module.

---

## Validation commands (reference)

From the repo build notes — the HAR must be built after any engine change (the VS Code LSP misses ArkTS-only lints):

```powershell
$env:DEVECO_SDK_HOME = "C:\Program Files\Huawei\DevEco Studio\sdk"
$env:PATH = "C:\Program Files\Huawei\DevEco Studio\tools\node;" + $env:PATH
& "C:\Program Files\Huawei\DevEco Studio\tools\hvigor\bin\hvigorw.bat" `
    --mode module -p module=orcasql_core@default -p product=default `
    assembleHar --no-daemon          # → BUILD SUCCESSFUL

& "C:\Program Files\Huawei\DevEco Studio\tools\hvigor\bin\hvigorw.bat" `
    --mode module -p module=entry@default -p product=default `
    assembleHap --no-daemon          # → BUILD SUCCESSFUL (unsigned; signing-skip WARN is normal)
```
