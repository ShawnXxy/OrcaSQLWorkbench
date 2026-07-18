# Logging & Diagnostics — Implementation Plan

| | |
|---|---|
| **Module** | `logging` — cross-cutting `Logger` + sinks in `orcasql_core/core/diagnostics/` (exported via `@arkdb/mysql`), wired across `entry/` |
| **Design** | [design.md](./design.md) · [../architecture.md](../architecture.md#43-threading-model) (threading/security) · [../connector/design.md](../connector/design.md#10-error-handling) (error model) |
| **Roadmap context** | Cross-cutting — supports every milestone; not a user-visible feature ([../roadmap.md](../roadmap.md)) |
| **Last updated** | 2026-06-27 |

This is the **standalone plan** for the logging system designed in [design.md](./design.md). Phases are numbered **within this module** (P1, P2, …) with **no cross-module phase dependencies**: the engine work (P1, P5) is part of the `@arkdb/mysql` HAR; the app wiring (P3, P4) lives in `entry`. Check items off as you go.

> **Current status (2026-06-27).** ✅ **Implemented — builds green** (`assembleHar` + `assembleHap` BUILD SUCCESSFUL). All phases **P1–P6** are done: the unified Logger now lives in `orcasql_core/core/diagnostics/` and is used across both modules and threads; typed errors survive the RPC bridge; Worker resilience and PII-safe sinks are wired.

> **Decoupling.** The only contract other code depends on is the exported logging API — `Logger`, `LogLevel`, `LogSink`, `LOG_DOMAIN`, and the `Orcas.*` tags. The engine uses the facade but **never** activates the file sink, so `orcasql_core` stays `hilog`-only and portable ([design.md §8](./design.md#8-cross-thread--cross-module-strategy)).

---

## P1 — Logger core (facade + hilog sink)

**Objective:** a single structured `Logger` routing to `hilog`, exported from the package — usable immediately by both modules.

**Tasks**
- [ ] `orcasql_core/src/main/ets/core/diagnostics/LogSink.ets`: `enum LogLevel`, `interface LogSink { write(level, tag, message, timestampMs) }`, and `const LOG_DOMAIN = 0xF0C5`.
- [ ] `orcasql_core/src/main/ets/core/diagnostics/HilogSink.ets`: `class HilogSink implements LogSink` mapping levels to `hilog`.
- [ ] `orcasql_core/src/main/ets/core/diagnostics/Logger.ets`: static facade, level gate, sinks, and privacy masking.
- [ ] Define the `Orcas.*` tag constants ([design.md §5](./design.md#5-tag-taxonomy--domain)) — exported string consts (or a `LogTag` namespace).
- [ ] Export `Logger`, `LogLevel`, `LogSink`, `LOG_DOMAIN` (+ tags) from [orcasql_core/Index.ets](../../orcasql_core/Index.ets).
- [ ] *(optional)* `entry/src/main/ets/shared/logging/Logger.ets` — re-export from `@arkdb/mysql` for ergonomic app imports.

**Touches:** `orcasql_core/src/main/ets/core/diagnostics/**`, [orcasql_core/Index.ets](../../orcasql_core/Index.ets).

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
- [ ] `orcasql_core/src/main/ets/core/diagnostics/FileSink.ets`: rotating `LogSink` over `@kit.CoreFileKit`.
- [ ] Rotation: roll at **`maxBytes` (default 1 MiB)**, keep **`maxFiles` (default 5)** — prune `.N.log`, shift `.i → .(i+1)`, rename active → `.1.log`, reopen.
- [ ] Serialized **async write queue** (Promise chain) for ordered, non-blocking appends; **degrade to `hilog`-only on any file error** (never throw).
- [ ] Line format per [design.md §11](./design.md#11-log-record-format-file): `ISO-8601Z  <L>  <tag>  #<id>  <message>`.
- [ ] `Logger.enableFileSink(dirPath, baseName, level)` — registers a `FileSink`; idempotent; no-op if never called.

**Touches:** `orcasql_core/src/main/ets/core/diagnostics/FileSink.ets`, [orcasql_core/Index.ets](../../orcasql_core/Index.ets).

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
- [ ] [EntryAbility.ets](../../entry/src/main/ets/app/ability/EntryAbility.ets) initializes UI-thread logging.
- [ ] [EntryBackupAbility.ets](../../entry/src/main/ets/app/ability/EntryBackupAbility.ets) uses the same Logger.
- [ ] Add logging fields to [RpcMessages.ets](../../entry/src/main/ets/infrastructure/rpc/RpcMessages.ets); [EngineRpcClient.ets](../../entry/src/main/ets/infrastructure/rpc/EngineRpcClient.ets) sends `init`.
- [ ] [engine.worker.ets](../../entry/src/main/ets/workers/engine.worker.ets) handles `init` and enables the Worker file sink.

**Touches:** [EntryAbility.ets](../../entry/src/main/ets/app/ability/EntryAbility.ets), [EntryBackupAbility.ets](../../entry/src/main/ets/app/ability/EntryBackupAbility.ets), [RpcMessages.ets](../../entry/src/main/ets/infrastructure/rpc/RpcMessages.ets), [EngineRpcClient.ets](../../entry/src/main/ets/infrastructure/rpc/EngineRpcClient.ets), [engine.worker.ets](../../entry/src/main/ets/workers/engine.worker.ets), [entry/build-profile.json5](../../entry/build-profile.json5).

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
- [ ] [Index.ets](../../entry/src/main/ets/app/pages/Index.ets): use `Logger` for app orchestration and formerly silent catches.
- [ ] [EngineRpcClient.ets](../../entry/src/main/ets/infrastructure/rpc/EngineRpcClient.ets): log RPC timing/errors and reconstruct typed errors.
- [ ] [engine.worker.ets](../../entry/src/main/ets/workers/engine.worker.ets): log dispatch/outcomes and Worker errors.
- [ ] [ConnectionStore.ets](../../entry/src/main/ets/features/connections/data/ConnectionStore.ets): log load/save failures.
- [ ] [SecretStore.ets](../../entry/src/main/ets/features/connections/data/SecretStore.ets): log non-`NOT_FOUND` errors without secrets.
- [ ] Apply the privacy rules ([design.md §7](./design.md#7-privacy--redaction-model)): `mask()` host/user/schema/SQL; keep connId/op/id/counts public; assert no password is ever logged.

**Touches:** [Index.ets](../../entry/src/main/ets/app/pages/Index.ets), [EngineRpcClient.ets](../../entry/src/main/ets/infrastructure/rpc/EngineRpcClient.ets), [engine.worker.ets](../../entry/src/main/ets/workers/engine.worker.ets), [ConnectionStore.ets](../../entry/src/main/ets/features/connections/data/ConnectionStore.ets), [SecretStore.ets](../../entry/src/main/ets/features/connections/data/SecretStore.ets).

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
- [ ] [MySqlConnection.ets](../../orcasql_core/src/main/ets/mysql/MySqlConnection.ets): connection/auth/query lifecycle.
- [ ] [TcpTransport.ets](../../orcasql_core/src/main/ets/core/transport/TcpTransport.ets): TCP connect/close/errors with masked host.
- [ ] `orcasql_core/src/main/ets/mysql/auth/*`: plugin selection and auth paths without secret material.
- [ ] [PacketChannel.ets](../../orcasql_core/src/main/ets/mysql/protocol/PacketChannel.ets): sequence/length/reassembly anomalies.
- [ ] [Query.ets](../../orcasql_core/src/main/ets/mysql/command/Query.ets): result counts, ERR details, and duration.
- [ ] Keep verbose per-packet traces at `DEBUG` (off in release); guard any costly message build with a level check.

**Touches:** [MySqlConnection.ets](../../orcasql_core/src/main/ets/mysql/MySqlConnection.ets), [TcpTransport.ets](../../orcasql_core/src/main/ets/core/transport/TcpTransport.ets), `mysql/auth/**`, [PacketChannel.ets](../../orcasql_core/src/main/ets/mysql/protocol/PacketChannel.ets), [Query.ets](../../orcasql_core/src/main/ets/mysql/command/Query.ets).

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
