# OrcaSQL Workbench — Roadmap

| | |
|---|---|
| **Status** | Living document — the single source of truth for *what is left to do* |
| **Scope** | MySQL v1; MariaDB compatibility is experimental and non-blocking |
| **Companion docs** | [`release/mysql-v1-acceptance.md`](release/mysql-v1-acceptance.md) · [`architecture.md`](architecture.md) · feature-area [`design.md`](README.md#feature-area-documentation) · [`contributing.md`](contributing.md) |
| **Last updated** | 2026-10-19 |

> **How to read this document.** Sections [§2](#2-what-is-built-today) and [§3](#3-future-plan) describe direction. Sections [§4](#4-pending-backlog) and [§5](#5-current-limitations) are the operative parts: every backlog item and every limitation carries a **code reference** so it can be re-verified against the tree rather than trusted. If a claim here disagrees with the code, the code wins — fix this file.
>
> Module design documents describe **how the shipped system works**. They are not planning documents. All remaining work lives here.

---

## 1. Module status

| Module | Design doc | State |
|---|---|---|
| Connector (external ArkDB HAR) | [`connector/design.md`](connector/design.md) | Pinned `@arkdb/mysql` interface; MariaDB compatibility is experimental, and the live matrix remains [C4](#c4) |
| Object browser | [`object-browser/design.md`](object-browser/design.md) | Shipping — schema/table/view/routine/trigger/event tree |
| SQL editor | [`sql-editor/design.md`](sql-editor/design.md) | Shipping — CodeMirror 6 host, streaming grid, cancellation; S3 physical evidence remains blocked |
| Logging | [`logging/design.md`](logging/design.md) | HiLog + rotating file sinks and bounded FileSink audit tooling exist; native HiLog verification and full device audit remain incomplete |
| UI shell | [`ui/design.md`](ui/design.md) | Shipping — 2in1 + tablet adaptive shell |
| Build & release | [`release/design.md`](release/design.md) | Local app-native checks, dormant hosted templates, guarded version/SDK-signing tools and strict code/delivery gates exist; Workbench HAR publication is retired, while activation and executed certification remain [§4.6](#46-build--release) |
| Server metrics | [`server-metrics/design.md`](server-metrics/design.md) | In progress — MySQL 5.7/8.x/9.x source selection and deterministic coverage exist; live evidence remains [M4](#m4) |

---

## 2. What is built today

### 2.1 M1 — Connect and browse

A HarmonyOS NEXT application with a production path for MySQL 5.7 / 8.0 / 8.4 / 9.x TCP connections, `mysql_native_password` or `caching_sha2_password` authentication, and schema-tree rendering.

- **External driver.** ArkDB owns the pure-ArkTS protocol implementation. Workbench consumes the HAR pinned by `release/config/arkdb-driver.json`; it contains no copied driver source.
- **Protocol regression ownership.** Driver implementation tests run in ArkDB. Workbench tests the HAR's public interface and app lifecycle. Extraction-era upstream references and fixed bytes remain in [`connector/protocol-test-provenance.md`](connector/protocol-test-provenance.md).
- **Strict TLS modes.** The connector upgrades the existing TCP socket after the MySQL SSL Request, supports system/custom CA and optional client credentials, and reports negotiated transport to the UI. Earlier API-24 validation reported successful build/unit checks; live TLS validation is [C4](#c4).
- **Off the UI thread.** All socket work runs in `entry/src/main/ets/workers/engine.worker.ets`; the UI talks to it through `EngineRpcClient` with flat `@Sendable` DTOs.
- **Credentials in Asset Store Kit.** Passwords are HUKS-backed; a saved `ConnectionConfig` never contains one.
- **Metadata provider** issues `SHOW DATABASES` and `information_schema` queries for tables, views, routines, triggers, events, and columns, behind a 60-second `MetadataCatalog` cache with in-flight de-duplication.
- **Prior live validation was manually reported** against MySQL 8.0.44, 8.4.10, and 5.7.44 with both auth plugins. Repeatable repository evidence remains pending because every required row is still blocked. See [C10](#c10) and [`connector/evidence/README.md`](connector/evidence/README.md).

### 2.2 M2 — Execute SQL and read results

- **CodeMirror 6** running in a `Web` component with a Base64 host bridge, so SQL text never enters an evaluated script string.
- **Statement planning** (splitting, cursor-statement detection) in TypeScript inside the web bundle, shared by run-current / run-selection / run-all.
- **Streaming results** with chunk-ACK backpressure — at most 200 rows or 256 KiB in flight — rendered through `LazyForEach` over a virtualised data source.
- **Graceful cancellation.** `KILL QUERY <id>` on a dedicated control connection, with error 1317 mapped to a cancelled/timed-out outcome.
- **Per-session command queue** so one connection never processes overlapping commands.
- **Transactions** — explicit begin/commit/rollback with autocommit tracking in the status bar.
- **History** (30 days / 500 entries / 5 MiB) and **preferences** (schema v8) persisted to private storage that is excluded from cloud backup.
- Multi-tab editor (10-tab retention budget), CSV/JSON export of loaded rows, and adaptive result-pane layout.
- Legacy read-only settings normalize to `false`, and bridge version 3 no longer accepts the dormant `setReadOnly` command.
- The S3 evidence schema, checker, blocked tablet/2in1 matrix, and registered device-test source are stored under [`sql-editor/device-evidence/`](sql-editor/device-evidence/README.md) and `entry/src/ohosTest/ets/test/sql-editor/`.

### 2.3 M4 — Server metrics implementation

The read-only Server Metrics page, neutral metrics contracts, MySQL provider, dedicated serialized session, bounded RPC codec, and in-memory refresh state are implemented. Strict source selection and deterministic provider mapping cover MySQL 5.7, 8.x, and 9.x, while live compatibility evidence remains pending. Deterministic source coverage is recorded separately from compatibility evidence in [`server-metrics/evidence.md`](server-metrics/evidence.md). The implementation makes no live MySQL compatibility claim, and the current adapter reports MariaDB metrics as `unsupported`. The remaining implementation and evidence closure is [M4](#m4); detail is in [`server-metrics/design.md`](server-metrics/design.md).

---

## 3. Future plan

### 3.1 M3 — Production readiness

The theme is *trust*: encrypted transport, a build that is reproducible outside DevEco Studio, and a signed artifact that can reach AppGallery.

1. **TLS live matrix** — exercise the implemented TLS path on target devices and real servers. See [C4](#c4) and [L1](#l1).
2. **CI/CD** — exercise the guarded implementations and explicitly dormant templates only after their independent prerequisites are approved. Current behavior is in [`release/design.md`](release/design.md); pending work is [§4.6](#46-build--release).
3. **MariaDB experimental compatibility** — optional observations that do not block MySQL v1. See [C5](#c5).

### 3.2 Beyond v1

| Theme | Notes |
|---|---|
| Second engine (PostgreSQL) | Ships as a separate `@arkdb/postgres` HAR. `entry` still needs a concrete factory registration, a UI driver descriptor, and a SQL dialect profile; neutral workspace and metadata contracts should not need redesign. |
| Table data editing | Insert / update / delete with generated DML and an undo buffer. Primary and secondary index metadata exists, but write-back remains deferred — see [O2](#o2) / [L13](#l13). |
| Visual EXPLAIN | The connector reports `supportsExplain = true`, but the editor has no plan visualiser. |
| Prepared statements | `COM_STMT_PREPARE` / `COM_STMT_EXECUTE` and the binary result protocol. See [L4](#l4). |
| Import / export beyond CSV-JSON | Whole-table export, `INSERT` script generation, file import. |
| Backup / restore | Release acceptance requires an approved platform backup/migration run — see [S1](#s1). |
| SSH tunnelling | SOCKS5 `ProxyOptions` exists on `TCPSocket`; SSH itself would need a pure-ArkTS implementation. |
| Publishing `@arkdb/mysql` to OHPM | Owned by the independent ArkDB project; Workbench consumes its verified release HAR without requiring registry publication. |

---

## 4. Pending backlog

Every item below was confirmed against the source tree. Items that appeared in the retired module plan documents but were already implemented have been dropped rather than carried forward.

### 4.1 Connector

<a id="c4"></a> **C4 — TLS target-device/live-server validation.** `TcpTransport.upgradeToTls()` and `MySqlConnection.connect()` implement the SSL Request, same-socket upgrade, strict modes, CA/identity checks, optional client credentials, and TLS version selection. Earlier API-24 validation reported successful build and unit checks; the current campaign status is recorded in [§2.1](#21-m1--connect-and-browse). Exercise MySQL 8 fast/full `caching_sha2_password`, system and custom CA, hostname mismatch, `REQUIRED` against a non-TLS server, native-picker URI access from the Worker after app restart, and MySQL 5.7/native auth on target hardware. `npm run check:connector-evidence` validates the repository-side matrix only; it does not satisfy this live task.

<a id="c5"></a> **C5 — MariaDB end-to-end verification.** MariaDB compatibility is experimental and does not block MySQL v1. When a verified fixture is available, record handshake, capability flags, `information_schema` shape, and `KILL QUERY` behaviour through the production `ConnectionDialog` → `EngineRpcClient` → Worker → `MySqlConnection` path. MariaDB `ed25519` authentication and server metrics remain unsupported. The repository matrix rows remain blocked until approved physical API-24 devices and operator-verified isolated synthetic fixtures are available.

<a id="c7"></a> **C7 — Promote the connection list to a dedicated page.** It currently renders as a card grid inside the home content area (`entry/src/main/ets/app/pages/Index.ets`) with Home-only in-memory search. A dedicated route would still allow richer sorting and grouping.

<a id="c8"></a> **C8 — Duplicate action on a saved connection.** Frequently requested pattern (clone then edit one field); no code path exists.

<a id="c9"></a> **C9 — Live cancellation race tests.** `MySqlDriverFactory.ets:36` advertises `supportsGracefulCancel = true` and the `KILL QUERY` path is exercised by the SQL editor, but there is no test covering the races that make cancellation hard: cancel arriving after the statement already finished, cancel during the drain of a truncated result, and reuse of the session immediately after a successful KILL. The repository check guards the stored matrix only; this item still requires live execution through the production `ConnectionDialog` → `EngineRpcClient` → Worker → `MySqlConnection` path.

<a id="c10"></a> **C10 — Capture repeatable live-server connector evidence.** The repository now stores the sanitized evidence contract, fixture inventory, and blocked case matrix under [`connector/evidence/README.md`](connector/evidence/README.md). What is still missing is executed evidence from the production `ConnectionDialog` → `EngineRpcClient` → Worker → `MySqlConnection` path on approved physical API-24 devices against operator-verified isolated synthetic fixtures. Record server/version/auth/transport cases and results without credentials or customer identifiers.

<a id="c11"></a> **C11 — Additional connection-session settings.** The pinned ArkDB `ConnectionConfig` exposes only implemented options; it has no ignored charset, SQL-mode or connection-attribute fields. Additional settings require a reusable upstream interface and driver behavior before Workbench adds controls and reconnect persistence. References: `release/config/arkdb-driver.json`, `entry/src/main/ets/features/connections/model/ConnectionProfileMapper.ets`.

### 4.2 Object browser

<a id="o1"></a> **O1 — Per-table drill-down.** The deterministic implementation is present: a table expands into lazy Columns, Indexes, and Foreign Keys groups, with table-scoped cache invalidation and stale-response guards. Remaining work is target-device validation of expand, refresh, collapse, reconnect, endpoint edit, and profile deletion while requests are in flight (`Index.ets`, `ObjectTree.ets`).

<a id="o2"></a> **O2 — Index and foreign-key metadata.** Neutral models, MySQL `STATISTICS` / `KEY_COLUMN_USAGE` queries, bounded RPC codecs, Worker dispatch, and caches are implemented. Remaining work is isolated live evidence for the MySQL v1 candidate versions and optional experimental MariaDB observations, restricted-user behavior, quoted/utf8mb4 identifiers, and both default SQL mode and `NO_BACKSLASH_ESCAPES` (`MySqlMetadataProvider.ets`, `MySqlMetadataSql.ets`). Table editing remains deferred.

### 4.3 Logging

<a id="g2"></a> **G2 — Complete: safe authentication orchestration diagnostics.** `MySqlConnection` records initial plugin selection, unsupported-plugin rejection, auth switches, and caching-SHA2 path selection. `authPluginLogValue()` preserves only supported fixed names and masks every other plugin string; `mysql/auth/` remains pure and logger-free (`MySqlConnection.ets`, `ConnectionDiagnostics.test.ets`).

<a id="g3"></a> **G3 — Complete: sequence validation, numeric anomaly logging, and 64 MiB packet bound.** `PacketChannel` validates first and continuation sequence IDs with modulo-256 wrap, rejects gaps as `Protocol` errors, and logs only numeric expected/actual values. Logical payloads are capped at the documented 64 MiB production limit and reject before continuation payload read/allocation when the configured limit would be exceeded; exact-limit and valid fragmented packets remain accepted (`PacketChannel.ets`, `PacketChannel.test.ets`, [`release/mysql-v1-acceptance.md`](release/mysql-v1-acceptance.md)). The neutral `TcpTransport.ets` additionally bounds unread data to 32 MiB with at most one 64 KiB backing-block slack. Exact-limit, TLS, close-deadline, 64 MiB logical-read, and terminal failure while awaiting a result ACK are covered by the registered transport/channel/query suites.

<a id="g4"></a> **G4 — Complete: bounded query failure diagnostics.** Buffered and streaming query failures log kind, optional numeric code, optional uppercase alphanumeric 5-character SQLSTATE, non-negative integer duration measured from command write, and a pseudonymous error token. SQL and server-message text remain excluded (`MySqlConnection.ets`, `ConnectionDiagnostics.test.ets`).

<a id="g5"></a> **G5 — Worker `onexit` target-device evidence.** `EngineRpcClient.ets` now installs the API-24 `(code: number) => void` exit callback through `EngineWorkerPort.ets` and routes every terminal signal through one cleanup path. Deterministic tests cover abrupt exit, timer cleanup, repeated terminal signals, completed-response races, post-failure requests, posting failure, protocol-version failures, late acknowledgement suppression, preflight rejection, ACK posting failure, unknown post-dispatch outcomes, incompatible/malformed message cleanup, full response/event context correlation, strict result-event identity/sequence validation, event-consumer payload failure, script-continuation policy, interruption-intent classification, accessibility message selection, and failure-listener isolation. Application wiring also keeps local/profile teardown and editor/metadata commands from creating a replacement Worker before reconnect. `CampaignRecoveryDevice.test.ets` and `CampaignWorkerPort.ets` add compiled deterministic terminal-signal/snapshot/reconnect coverage. They do not implement a real ThreadWorker-death or ArkWeb-render fault capture. Closure remains blocked on the complete reviewed physical runner ([R14](#r14)), approved fault procedures, and an API-24 run confirming one visible recovery notification, no hanging request, retained UI-owned state, and no SQL replay.

<a id="g6"></a> **G6 — On-device PII audit.** A sweep of real UI and Worker logs, including retained rotations, to confirm no server-supplied string leaks user data. `LoggerPrivacy.test.ets` now records a synthetic exception canary at the sink boundary, and the architecture guard rejects known raw-error forms at `Logger.*` call sites. `tools/evidence/audit-mysql-v1-logs.mjs` verifies bound, complete FileSink active/retained rotations and privacy canaries. **Engineering remains:** implement the reviewed native HiLog capture/parser contract; `MYSQL_V1_LOG_AUDIT_COVERAGE` reports `native-hilog` unsupported and the campaign keeps `native-hilog-contract` blocked. File-only `completeWithinScope` is not full audit completion. Closure also requires approved physical capture and its privacy evidence.

### 4.4 SQL editor

<a id="s1"></a> **S1 — Backup / restore migration spike.** Workspace drafts, query history, and document URI bindings live under `filesDir/sql-editor-private`, which `backup_config.json` explicitly excludes from cloud backup. Connection profiles and SQL editor settings use `@ohos.data.preferences` and are expected to restore, while passwords use Asset Store Kit and must be absent on a destination device. Execute the approved platform backup/migration flow and compare every outcome with [`release/contracts/mysql-v1-acceptance.json`](../release/contracts/mysql-v1-acceptance.json). `tools/evidence/verify-mysql-v1-migration.mjs` implements bounded, independently bound concrete snapshot and explicit-absence comparisons. It does not perform backup/migration or replace a physical observation; procedure execution/capture bindings remain part of [R14](#r14).

<a id="s3"></a> **S3 — Complete repeatable target-device SQL editor evidence.** The repository now stores the schema, structural/privacy checker, and blocked tablet/2in1 matrix in [`sql-editor/device-evidence/`](sql-editor/device-evidence/README.md). Registered `ohosTest` source covers retained tab state, app-sandbox workspace recovery, stale snapshot rejection, runtime failure projection, 50,000-row `IDataSource` navigation, and deterministic campaign recovery with test-only Worker/timer ports. The HDC helper supplies admitted install ports only; full default execution/capture, actual ThreadWorker/ArkWeb faults, and approved device/server/accessibility/font inputs remain missing. Every physical scenario remains blocked; compilation is not a device observation.

### 4.5 UI shell

<a id="u4"></a> **U4 — Target-device system-appearance evidence.** The [system-following resource palette and editor bridge](ui/design.md#13-system-appearance) are implemented in `shared/theme/Tokens.ets`, `shared/theme/SystemTheme.ets`, `EntryAbility`, and `CodeEditorHost`. Local resource/lifecycle/contrast and Chromium regressions do not establish HarmonyOS target-device behavior. Still capture cold starts in both modes and live light/dark switches on tablet and PC/2in1, including foreground return, an open connection/Preferences dialog, navigator, metrics, results, and a synthetic dirty SQL draft with an open search panel. Confirm native/Web colors agree while text, selections, undo, scroll, connection state, and explicit editor overrides survive. For retained v6/v7 Light/Dark settings, also select **Follow system** explicitly before checking system-following editor behavior.

<a id="u5"></a> **U5 — Verify the first-launch privacy flow on distributed target-device builds.** The application-owned gate, original offline policy, revision-bound Preferences decision, error recovery, and later read-only policy entry are implemented in `entry/src/main/ets/app/privacy/` and documented in [UI design](ui/design.md#14-first-launch-privacy-notice). Native unit and source-wiring checks are not physical observations. Verify fresh installation, offline full-policy reading, refusal/Back/window close, successful agreement and restart, policy re-reading, keyboard/screen-reader/large-font navigation, and narrow-window resizing on tablet and 2in1. Confirm the public policy still matches the packaged text and, before resubmission, manually confirm AGC uses the custom-policy route with the current working URL rather than duplicating hosted privacy prompts; see [release prerequisites](release/release-prerequisites.md#privacy-notice-before-appgallery-resubmission).

### 4.6 Build & release

[`release/design.md`](release/design.md) documents the current automation: four configured check/review workflows, preflight-gated manual unsigned `build.yml` and branch promotion, dormant `release.yml`, a setup action, guarded operations, and the independent-capability contract in `tools/release/check-release-readiness.mjs`. The checker permits the exact reviewed source/test/helper paths and rejects unknown executable tools and workflows. Its fail-closed activation lanes remain:

| Capability | Activation/configuration scope when ready |
|---|---|
| `appBuildReady` | Installed Windows SDK APP build, independent of hosted acquisition; requires approved application identity, local build contract and version mapping |
| `hostedCiReady` | Toolchain acquisition and native unsigned execution; the exact manual preflight workflow may exist while blocked |
| `harReleaseReady` | Legacy approval field retained by the conservative aggregate delivery contract; it does not activate the retired Workbench HAR publisher |
| `signingReady` | Primary signing configuration and operations; operations also require `RELEASE_SIGNING_ENABLED === 'true'` |
| `fallbackReady` | Fallback signing operations, also requiring `RELEASE_SIGNING_ENABLED === 'true'` |
| `appGalleryReady` | Approved AGC API publication operations; operations also require `RELEASE_AGC_ENABLED === 'true'`; application identity is approved separately |

Version mutation operations are separately gated by the tag/version approval used by `harReleaseReady`. Explicitly classified offline tests, import-safe guarded source, and hard-disabled workflows may be added before these capabilities are ready; dormant admission does not activate an operation. `npm run check:release-readiness` passes while the repository is consistently and safely blocked. `npm run check:mysql-v1-delivery-ready` additionally requires all five capabilities, configuration consistency, non-empty regular delivery entry points both locally and in the commit peeled from the annotated `MYSQL_V1_TAG`, and executed campaign, signed-HAP smoke, and AppGallery publication certification. Approved records alone cannot satisfy this post-execution closure gate; individual capability checks remain configuration-only preflight permissions. See [`release/design.md`](release/design.md) for the availability and certification contract. `npm run check:mysql-v1-code-complete` separately requires fresh executable behavior, called native test registration, clean local builds, strict native result records, and typed artifacts. Its implementation/source and concrete-provider obligations can remain red without demanding human certification; `--offline-only` never stamps completeness. See [the code gate contract](release/design.md#code-completeness-and-local-reproducibility). The remaining work below distinguishes implementation from external approval and executed evidence.

**External release prerequisites:** the manual APP route now has an approved app identity, preview mapping and primary-signing contract. Its local command still needs a reviewed committed candidate, the owner's annotated tag and original signing inputs, followed by actual acceptance and manual AGC processing. Automated upload separately requires a verified AGC client/API contract, credential provisioning and explicit enablement; local approval does not activate it. The exact records and remaining owner actions are in [`release/release-prerequisites.md`](release/release-prerequisites.md).

<a id="r3"></a>**R3** — Establish an approved noninteractive distribution for the verified Command Line Tools / API-24 SDK set. The official-checksum-matching Windows `6.1.1.418` candidate has an inspected layout and retains SDK `6.1.1.125`; its recorded download requires a signed URL and cookie-free local probes returned HTTP 403. Approved noninteractive acquisition and distribution/access decisions remain blocked in [`release/toolchain-evidence.md`](release/toolchain-evidence.md#inspected-windows-cli-candidate-2026-10-05). <a id="r4"></a>**R4** — Validate the implemented `.github/actions/setup-harmonyos` and `tools/release/setup-harmonyos.mjs` with the approved real archive/layout and runner. Local/public-HTTPS acquisition and bounded extraction/build composition exist, including explicit file-backed ZIP64 toolchain support. Authenticated acquisition, cache, and `GITHUB_ENV` persistence do not. Real archive and runner verification remain distinct from fixture success. <a id="r5"></a>**R5** — Toolchain spike: confirm hvigor builds headlessly on a GitHub-hosted runner. <a id="r6"></a>**R6** — Supply approved acquisition inputs and execute the implemented, master-only manual unsigned `build.yml`. It stops at readiness preflight while those inputs are missing. Native PR coverage remains separate. See [L26](#l26). <a id="r7"></a>**R7** — Create the owner-selected annotated release tag for the reviewed preview commit. The approved mapping and app manifest are now `0.1.0` / `1000001`; future releases need explicit increasing versionCode mappings. See [L27](#l27). <a id="r8"></a>**R8** — Align the residual `harReleaseReady` / `githubRelease` approval fields with upstream ArkDB distribution and the application certification contract. They remain conservative legacy requirements in `tools/release/check-release-readiness.mjs` and `tools/release/delivery-readiness.mjs`; do not reactivate the retired Workbench HAR publisher. The consumed artifact is pinned by `release/config/arkdb-driver.json`. <a id="r9"></a>**R9** — Execute the implemented local APP build/shared signer with the owner's real release key and Profile, then capture signed-artifact and device-smoke evidence. The native synthetic APP-signing probe verifies SDK compatibility, not that release candidate. <a id="r10"></a>**R10** — Exercise the independently approved SDK fallback and its rechecked pre-signing missing-tool trigger; code exists, but actual fallback signing is not certified. <a id="r11"></a>**R11** — Complete the default AppGallery transport behind `tools/release/agc-publish.mjs`. Orchestration exists; the remote acceptance/upload contract for the shared signed APP artifact, remote digest/final-status schemas, and atomic same-tag idempotency/retry semantics remain explicit engineering blockers in `tools/release/release-credentials.mjs:inspectReleaseBindings`. <a id="r12"></a>**R12** — Add the approved AppGallery workflow operation and execute real publication only after R11, signed-smoke prerequisites, and exact `RELEASE_AGC_ENABLED` enablement; current repository approval records keep the operation blocked. <a id="r13"></a>**R13** — Deterministic admission, disabled-getter/factory, rollback, and cross-lane regressions are implemented and run in the Node gate. Preserve them while validating the real enabled paths after approval; fixture success is not live workflow evidence. <a id="r14"></a>**R14** — Complete reviewed default physical campaign bindings. `tools/evidence/mysql-v1-campaign.mjs` implements assertion/receipt orchestration and `tools/evidence/mysql-v1-hdc-install.mjs` supplies admitted install ports. Default launch, scenario execution, backup/migration, and capture composition remain incomplete (`reviewed-default-runner`); supplied test ports and compiled target tests do not close this gap. Full logging also requires [G6](#g6). Also missing: `CODEOWNERS` and a pull-request template. Neither is a prerequisite for the current solo manual-delivery mode; a CODEOWNERS file alone does not enforce review, and any future mandatory review needs an eligible reviewer other than the PR author.

<a id="r15"></a>**R15** — Activate and execute the prepared branch lifecycle with enforced public-repository rulesets (`repository.private === false`), existing reviewed `stage`/`release/*` baselines, strict **Branch policy** requirements, no bypass actors, explicitly approved Actions PR creation, and a verified read-only `PROMOTION_PREFLIGHT_TOKEN`. Enable `BRANCH_PROMOTION_ENABLED` only after those controls exist. Without activation, [manual review/local delivery](contributing.md#manual-delivery-mode) remains available and does not depend on this work. Historical 2026-10-10 private-Free reads showed only unprotected `master`, HTTP 403 ruleset denials, and Actions PR approval disabled; the repository has since been made public and the promotion/version visibility preflight updated to `private === false`, but live ruleset enforcement and hosted execution still need verification. The policy checker executes from the pinned trusted `master` workflow commit, separate from ordinary PR candidate tests. First review/bootstrap it into `master` and exercise a subsequent PR, including candidate package/checker/workflow tampering and logged head/base/policy identities. Its read-only default-branch job does not establish a head-bound required status report; establish that independent binding and exercise the actual rule/check association before activation. Execute positive/negative actual workflow and automated-PR check behavior before treating this as an operational promotion lane. Include successive merge-commit promotions in both lanes, the deterministic commit-object SHA returned by GitHub, evaluated digest-bound job names/run-attempt records, changed-base rejection and full-rerun preparation. Local Git and API fixtures cover these contracts but do not establish those hosted results. See `tools/branches/promote-branch.mjs`, `.github/workflows/branch-policy.yml`, `.github/workflows/branch-promotion.yml` and [contributing §9](contributing.md#9-development-branches-and-promotion).

<a id="r16"></a>**R16** — Bind accepted preview/release candidates to native/device acceptance, explicit increasing version mappings, final signed artifacts and authorized distribution channels. The first-phase branch workflow runs only the toolchain-free gate; it does not alter existing master-only unsigned builds or restrict local signing to a release lane. The existing `release-signing` environment allowed only `master` in the 2026-10-10 read. Environment branch/tag controls, preview application/data identity, hosted/native source acceptance and final package verification need explicit owner decisions and execution, not merely new branch names. Preserve the independent guards in `tools/release/release-policy.mjs`, `tools/release/build-app.mjs`, `tools/release/materialize-signing.mjs` and `tools/release/set-app-version.mjs`; do not bypass [R3-R12](#r3).

<a id="r17"></a>**R17** — Activate and exercise the implemented version-preparation controller.
`tools/release/release-version.mjs`, `tools/release/prepare-release-version.mjs` and
`.github/workflows/version-preparation.yml` provide Conventional Commit planning, global
durable code reservations and trusted version-only PRs. `release/config/version-automation.json`
(`approved: true`) and the RC-compatible `tagPattern` in `release/config/release-prerequisites.json`
are now approved, while `RELEASE_VERSIONING_ENABLED` remains a separate activation gate.
Establish R15 first, bootstrap/protect the data-only `release-version-ledger` branch at the
existing high-water code, and execute real successful/failed/racing/retried preparations and
generated-PR policy checks. Local Git/API fixtures do not establish hosted API/permission
behavior. Bind the final reviewed version merge to annotated tagging, accepted native/device
evidence and authorized channels under R16/R8-R12; no APP publishing workflow is enabled by
this preparation implementation.
See the [owner contract](release/release-prerequisites.md#automated-version-preparation-contract).

<a id="r18"></a>**R18** — Adopt the approved [automation naming convention](automation-naming.md) across the nine repository-owned workflows in `.github/workflows/` without altering their triggers, permissions, dependencies, concurrency keys or activation guards. Add event-aware run titles and explicit labels only after checking required-status-check bindings. Preserve current workflow names, job IDs and full digest-bound proof names, and update the exact canonical workflow expectations and dormant-template naming admission in `tools/branches/branch-policy.mjs` and `tools/release/release-policy.mjs` with their regressions. Naming must not introduce PR lookup jobs or enable publication.

---

## 5. Current limitations

Behaviour that is intentional-for-now or simply absent. Each is traceable to code. The accepted MySQL v1 set is frozen in [`release/mysql-v1-acceptance.md`](release/mysql-v1-acceptance.md).

### Security and transport

<a id="l1"></a> **L1 — TLS target-device integration is not yet verified.** The strict TLS implementation previously compiled and passed unit tests on API 24. The current campaign is blocked as recorded in [§2.1](#21-m1--connect-and-browse), and repository checker success still does not close this limitation; the live matrix in [C4](#c4) is still incomplete.

<a id="l3"></a> **L3 — `ed25519` authentication is out of scope**, so MariaDB servers configured for it cannot connect.

### Protocol and data

<a id="l4"></a> **L4 — No prepared statements.** `supportsPreparedStatements` is `false`; only `COM_QUERY` with the text protocol is implemented. Application-generated SQL uses value and identifier escaping instead of parameter binding.

<a id="l5"></a> **L5 — `CLIENT_MULTI_STATEMENTS` is never negotiated.** The constant is defined (`Constants.ets:26`) but omitted from `computeClientCapabilities()`, so a single `COM_QUERY` carrying several statements is rejected by the server. The editor splits statements client-side and sends them one at a time, which is why this is not visible in normal use.

<a id="l6"></a> **L6 — No protocol compression.** `CLIENT_COMPRESS` is not negotiated.

<a id="l7"></a> **L7 — No connection pooling.** One session equals one socket; sessions are created and torn down explicitly.

<a id="l8"></a> **L8 — `BIGINT` is always returned as `bigint`.** There is no "BIGINT as string" option, so values are exact but consumers must handle the `bigint` type.

<a id="l9"></a> **L9 — MariaDB compatibility is experimental.** It does not block MySQL v1, `ed25519` authentication is unsupported, and repository matrix rows for [C5](#c5) remain blocked until live execution is available. See [`connector/evidence/README.md`](connector/evidence/README.md).

### Results

<a id="l10"></a> **L10 — Results are read-only.** There is no write-back from the grid; editing a cell is not possible.

<a id="l11"></a> **L11 — The row cap is 50,000.** The row-limit selector offers `100 / 500 / 1,000 / 5,000 / 10,000 / 50,000` (`SqlWorkspace.ets:247`) and defaults to 1,000. Larger result sets are truncated, with the truncation reason surfaced in the result state.

<a id="l12"></a> **L12 — Export covers loaded rows only, as CSV or JSON.** Rows discarded by the retention budget are not re-fetched, and no other format is offered.

### Metadata and navigation

<a id="l13"></a> **L13 — Index and foreign-key metadata lacks live compatibility evidence.** Deterministic provider, RPC, cache, and tree coverage exists; the server/version/SQL-mode matrix remains [O2](#o2).

<a id="l14"></a> **L14 — Table drill-down lacks target-device lifecycle evidence.** The lazy tree is implemented; in-flight refresh/reconnect/profile-change behavior still requires [O1](#o1) device validation.

<a id="l15"></a> **L15 — Table-detail compatibility is not yet claimed for live MySQL v1 candidate fixtures.** Columns, indexes, and foreign keys render from deterministic fixtures; MariaDB observations remain experimental. See [O1](#o1) and [O2](#o2).

<a id="l16"></a> **L16 — `SideNav` renders with `ForEach`, not `LazyForEach`.** Acceptable for typical schema sizes; a server with many thousands of visible nodes will materialise them all.

<a id="l17"></a> **L17 — Only MySQL is registered.** The `DbDrivers` descriptor list names seven engines but marks one `available: true`; the picker filters unavailable descriptors, so only MySQL is shown and selectable. `DriverRegistry` contains only the MySQL concrete factory.

### Server metrics

<a id="m4"></a> **M4 — MySQL server-metrics live compatibility evidence remains pending.** The implementation has deterministic provider, RPC, state, and navigation coverage, but no approved physical API-24 device or operator-verified isolated MySQL fixture was available for live execution. Every selected MySQL source-variant row remains blocked in [`server-metrics/evidence.md`](server-metrics/evidence.md); it records the required prerequisites and deterministic-coverage references. `MySqlServerMetricsProvider.ets`, `ServerMetricsRpcCodec.ets`, and `ServerMetricsViewModel.ets` implement the feature. MariaDB is an explicit runtime `unsupported` state for this adapter. The version selector admits strict MySQL 5.7, 8.x, and 9.x versions, reuses the fixed bounded global-status and process sources for MySQL 9, and selects `SHOW REPLICA STATUS`. M4 cannot close until live evidence satisfies the acceptance matrix. No live MySQL metrics compatibility is claimed.

### Editor

<a id="l19"></a> **L19 — No visual EXPLAIN**, despite `supportsExplain = true` on the driver.

<a id="l20"></a> **L20 — No snippets, favourites, or parameterised queries.**

<a id="l21"></a> **L21 — Dialect support is MySQL-only.** `SqlDialectRegistry.ets` builds a single MySQL profile; the neutral `SqlDialectProfile` fields default to empty strings.

<a id="l22"></a> **L22 — Statement planning lives in TypeScript inside the web bundle.** There is no ArkTS planner, so any execution path that bypasses the editor — re-running an entry from history, for example — does not get the same statement splitting.

### Diagnostics

<a id="l23"></a> **L23 — Log rotation is synchronous.** `statSync`, five `renameSync` calls, and an `unlinkSync` run on the calling thread when a sink crosses 1 MiB.

<a id="l24"></a> **L24 — Diagnostics are file- and HiLog-only.** There is no in-app log pane, no ring buffer, no per-tag level control, and no structured/JSON sink. Rotation is size-triggered only (1 MiB × 5 files per thread, so roughly 6 MiB each for the UI and worker threads).

### Build and release

<a id="l26"></a> **L26 — CI does not compile ArkTS.** The automated gate covers architecture, test layout, wrapper failure behavior, and the SQL-editor web bundle, but a change that breaks the Hvigor build is not caught until someone runs the local full gate. See [R6](#r6).

<a id="l27"></a> **L27 — Preview configuration is not a tagged release.** `AppScope/app.json5` now pins `versionName 0.1.0` / `versionCode 1000001`, with an explicit approved mapping. The reviewed candidate still needs its owner-created annotated tag and actual release execution. See [R7](#r7).

<a id="l28"></a> **L28 — Hosted toolchain distribution is unverified.** The compatible Command Line Tools `6.1.1.300` / SDK `6.1.1(24)` set is recorded, but the approved archive source, digest, exact layout, runner behavior, and pull-request access model remain unresolved. See [R3](#r3).

### Platform

<a id="l29"></a> **L29 — HarmonyOS NEXT only.** ArkTS, the Stage model, Asset Store Kit, and `@ohos.net.socket` have no non-HarmonyOS equivalent; there is no desktop or mobile port path.

<a id="l30"></a> **L30 — Form factors are `2in1` and `tablet`.** Declared in `module.json5:7-10`. Phone layouts are not designed.

<a id="l31"></a> **L31 — The app requests two permissions** (`module.json5:50-56`): `ohos.permission.INTERNET` for database sockets and `ohos.permission.FILE_ACCESS_PERSIST` for retaining access to user-selected documents and TLS files. Any additional platform access requires a permission review first.

---

## 6. Non-goals for v1

Recorded so they are not re-litigated. See [`architecture.md` §2](architecture.md#2-goals-and-non-goals).

- Server administration (user management, configuration editing, replication control).
- ER diagramming and visual schema design.
- Data modelling, migration authoring, or version-controlled schema diffing.
- Phone form factor.
- Any supported v1 engine other than MySQL. MariaDB compatibility remains experimental.

---

## 7. Suggested working order

1. **[C4](#c4) TLS live validation + [C10](#c10) evidence capture** — verify the implemented path against target hardware and keep a sanitized, repeatable server matrix.
2. **[R3](#r3)–[R6](#r6) CI foundation** — establish approved toolchain distribution and get ArkTS compiling on every pull request before the surface grows further.
3. **[M4](#m4) MySQL server-metrics live compatibility evidence** — execute the blocked selected-MySQL matrix, including MySQL 9.x, after approved device and isolated fixture prerequisites exist. MariaDB remains an explicit runtime `unsupported` state.
4. **[G5](#g5) Worker `onexit` evidence** — validate the implemented cleanup on approved API-24 target hardware with a test-only fault injection.
5. **[O2](#o2) / [O1](#o1) live table-metadata evidence** — validate the implemented provider and drill-down lifecycle before closing the compatibility limitations.
6. **[S3](#s3) SQL editor device evidence** — execute the checked tablet/2in1 matrix once the approved fixtures, accessibility settings, and Worker/Web fault injection exist.
7. **[R7](#r7)–[R13](#r13) + Phase 0 release path** — once the app is worth shipping.

<!-- mysql-v1-evidence-summary:start -->
### MySQL v1 evidence summary

- Campaign: `mysql-v1-api24-pending` (`blocked`)
- Passed requirement IDs: none
- Failed requirement IDs: none
- Blocked requirement IDs: `C10`, `C4`, `C5`, `C9`, `G5`, `G6`, `M4`, `O1`, `O2`, `R12`, `R9`, `S1`, `S3`
- MariaDB C5 rows are experimental and do not block MySQL v1.
<!-- mysql-v1-evidence-summary:end -->
