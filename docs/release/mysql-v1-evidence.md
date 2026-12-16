# MySQL v1 evidence campaign

This document describes the consolidated API-24 release campaign. Operational data lives outside `docs/`, with one canonical campaign and no fallback copies in the documentation tree.

- [`release/evidence/mysql-v1/campaign.json`](../../release/evidence/mysql-v1/campaign.json) stores fixture declarations, procedures, functional runs, signed-HAP smoke runs, synthetic-dataset approval, and AppGallery publication records.
- [`release/schemas/mysql-v1-campaign.schema.json`](../../release/schemas/mysql-v1-campaign.schema.json) describes the committed campaign document.
- `release/evidence/mysql-v1/artifacts/` accepts sanitized UTF-8 attestations and run evidence only, when present. Evidence HAR/HAP binaries are not committed there or scanned as text. The imported driver HAR under `libs/` is a pinned build dependency, not execution evidence.
- [`release/contracts/mysql-v1-acceptance.json`](../../release/contracts/mysql-v1-acceptance.json) owns required MySQL versions and scenario coverage.
- [`release/config/artifact-storage.json`](../../release/config/artifact-storage.json) owns the persistent binary-storage contract.
- [`release/contracts/connector-required-cases.json`](../../release/contracts/connector-required-cases.json) owns immutable connector case definitions.

Generated connector and editor data lives under `release/evidence/mysql-v1/projections/connector/` and `release/evidence/mysql-v1/projections/sql-editor/`, respectively. Those directories retain `live-compatibility-matrix.json` and `matrix.json`, with copied artifacts below their own `artifacts/` roots. Their schemas live in `release/schemas/`; their human-readable instructions remain under [connector evidence](../connector/evidence/README.md) and [editor evidence](../sql-editor/device-evidence/README.md). Do not hand-edit result projections. Server-metrics and roadmap Markdown projections remain documentation.

Run `npm run check:mysql-v1-evidence` to validate the campaign. The normal command permits a fully blocked scaffold and does not require built binaries. Passing this generic evidence check does not imply that the campaign is lab-ready, frozen, functional-executed, or executed. Use the exact stage command for the transition being claimed:

| Command | Exact campaign state | Additional prerequisites enforced after normal validation |
|---|---|---|
| `npm run check:mysql-v1-lab-ready` | `blocked` | Approved and attested tablet and 2in1 devices; every server referenced by a release-blocking run approved and attested; approved and attested synthetic dataset inventory; all eight procedure purposes approved; operational artifact storage |
| `npm run check:mysql-v1-frozen` | `frozen` | Normal frozen-campaign validation, including release-mode source identity and stored binary metadata |
| `npm run check:mysql-v1-functional` | `functional-executed` | Every non-logging release-blocking run passed while logging privacy-audit rows remain blocked |
| `npm run check:mysql-v1-executed` | `executed` | Every release-blocking functional and logging row passed |

The four stage flags are mutually exclusive. `--require-signed-smoke` and `--require-appgallery-publication` remain separate later release gates and optional until their respective tasks. The gate also checks every committed connector, editor, server-metrics, and roadmap projection after canonical CRLF-to-LF normalization, rejects lone carriage returns, and verifies projected artifact copies byte-for-byte against their source digests. Write mode removes stale files from the two generated artifact roots, and check mode rejects unexpected files or repeated Markdown projection markers.

Blocked runs contain no observations, procedure results, or artifacts. Executed evidence must use approved fixtures and procedures, sanitized regular UTF-8 files below the canonical `release/evidence/mysql-v1/artifacts/` root, and matching lowercase SHA-256 digests. Binary metadata refers only to opaque persistent-storage record IDs plus committed five-line UTF-8 attestations. Canonical text artifact reads use the shared descriptor-based custody checks: a regular single-link file, stable exact identity before/after reading, link-free ancestry, and at most 4 MiB per file, matching the campaign executor. Existing artifact text decoding remains separate from the stricter private verifier-bundle framing rules.

`syntheticDatasetApproval.profileIds` must exactly match the acceptance contract. Frozen and executed campaigns require an approved UTF-8 dataset attestation whose five-line metadata binds the approval to the profile count and canonical inventory SHA-256. Blocked campaigns preserve the required inventory and digest with `approved: false` and `attestation: null`.

Every approved device requires a reviewed selector-and-tool attestation, not generic approval text or a runtime-supplied digest. Its digest-verified UTF-8 file contains exactly these nine ordered `key=value` lines:

| Key | Required value |
|---|---|
| `format` | `mysql-v1-hdc-install-approval-v2` |
| `status` | `approved` |
| `fixtureId` | The canonical device fixture ID |
| `deviceType` | The canonical device type |
| `apiLevel` | `24` |
| `hdcTargetSha256` | Nonzero lowercase SHA-256 of the independently reviewed private selector binding |
| `hdcToolSha256` | Nonzero lowercase SHA-256 of the independently reviewed HDC executable bytes for the execution host |
| `approvalSource` | Sanitized, non-secret approval reference |
| `approvalDate` | Valid `YYYY-MM-DD` date |

The exact selector digest is SHA-256 over UTF-8 `"orcasql-mysql-v1-hdc-selector-v1\0" + fixtureId + "\0" + connectKey`, where `\0` denotes one NUL byte. There is no trimming, case folding, address resolution, or other normalization: the selector is exactly the string passed as the single HDC `-t` argument. The pure `mysqlV1HdcSelectorSha256(fixtureId, selector)` helper computes this value without I/O or logging. The custodian must obtain the expected selector from the independently reviewed private fixture mapping, not from an untrusted runtime or receipt. Keep raw keys, addresses, and serials private; the executor never records or approves them. The attestation path and byte digest remain pinned by the canonical approved device record and campaign input snapshot.

The tool digest is SHA-256 of the exact executable file bytes, without text or pathname normalization. Its expected value must come from the custodian's independently reviewed tool distribution, not be copied from the invocation's `runtime.executableSha256`. The same approval source/date covers both the fixture selector and the tool bytes. The executable path stays private and is not part of the attestation or receipt. Windows `hdc.exe` and another host's `hdc` can have different bytes; each requires approval of the digest actually used on that host.

This contract approves a routing selector and tool bytes; it is **not physical-device attestation, vendor-signature verification, or SDK distribution certification**. It does not query HDC, establish binary provenance itself, or prove which hardware currently owns a reused selector. Digests are pseudonymous commitments, not anonymization; their evidence use and the private mapping require owner review. Unapproved blocked fixtures remain readable with `attestation: null`. Selector-only `mysql-v1-hdc-selector-approval-v1` attestations and missing/malformed tool digests no longer admit approved/lab-ready/frozen/executed paths. A new v2 approval must be reviewed; this tool does not migrate or approve canonical records.

Only C5 rows referencing a declared `MariaDB` / `mariadb-experimental` server may be non-blocking; adding C5 to a MySQL or serverless row does not reclassify it. Run IDs are unique across functional, signed-smoke, and publication records. Storage operations remain unavailable until the storage contract is approved and operational. Stored manifests are accepted only when they match the caller-requested tag, artifact role, and expected source commit.

`tools/evidence/project-mysql-v1-evidence.mjs` derives the connector, SQL editor, server-metrics, and roadmap views. Generated connector and editor artifacts are byte-for-byte regular copies beneath their canonical projection artifact roots; projections never embed artifact contents or sensitive fixture details. The path below the unified `artifacts/` root is preserved below each run directory, so same-basename files from different evidence subdirectories remain distinct. Projection roots are validated against the canonical repository before traversal, deletion, or copy. Each device fixture included in the editor projection must contain exactly one of every mapped editor scenario. JSON and Markdown projection outputs receive the same linked-ancestor, final-link, hard-link, and canonical-containment checks. Their generated text is written with canonical LF line endings and compared after CRLF-to-LF normalization; lone carriage returns remain stale. Projected evidence artifact copies are not normalized and remain byte-for-byte.

`tools/shared/source-fingerprint.mjs` hashes only tracked production files from the paths frozen by the release plan. For each ordinally sorted normalized path it hashes an unsigned 64-bit big-endian path length, the UTF-8 path bytes, an unsigned 64-bit big-endian mode length, the tracked Git mode as ASCII bytes, an unsigned 64-bit big-endian file length, and the file bytes. Text inputs use LF-normalized bytes so a clean commit has the same fingerprint across checkout line-ending settings; binary resources remain byte-exact. Production symlink and gitlink entries are rejected. Root `AppScope/app.json5` and `build-profile.json5` are included as canonicalized JSON5: only `versionCode`, `versionName`, `vendor`, and `signingConfigs` are removed, so behavioral identity, resource, SDK, product, and module changes still alter the fingerprint. `AppScope/resources/` and `orcasql_core/src/main/module.json5` are also hashed as production inputs. `orcasql_core/oh-package.json5` is canonicalized with only its planned `version` mutation removed, so its entry point and runtime dependencies remain fingerprinted. Root/module `hvigorfile.ts` definitions, `hvigor/hvigor-config.json5`, and referenced obfuscation/consumer rule files are included as build inputs. Working-tree reads reject linked ancestors and canonical repository escapes, and untracked files below production input roots fail the fingerprint. JSON5 canonicalization decodes Unicode and hexadecimal escapes before sorting and hashing. It rejects `NaN`, infinities, and negative zero because JSON serialization would otherwise collapse distinct values, and all fingerprinted text uses fatal UTF-8 decoding. Git tree and untracked path output must also be valid UTF-8, and literal backslashes in repository paths are rejected rather than rewritten into path separators.

The current inventory also includes the byte-exact `libs/` dependency and `release/config/arkdb-driver.json`. Upgrading the HAR therefore changes source identity and requires new matching campaign evidence. Former `orcasql_core` paths and their version normalization remain in the checker for historical-commit comparison; no local driver module is restored.

`campaign.gitCommit` identifies the unsigned binaries used by the physical functional campaign. Later signed records identify the peeled release-tag commit, which may differ because version and release-only files are intentionally excluded from `sourceFingerprint`. Final release closure must compare the tagged release tree fingerprint with the campaign fingerprint before accepting signed smoke evidence; `--require-signed-smoke` performs that comparison. Commit equality would incorrectly reject the planned versioning step.

## Executor and read-only preflight

[`mysql-v1-campaign.mjs`](../../tools/evidence/mysql-v1-campaign.mjs) consumes the immutable acceptance and connector case definitions above. It does not create fixtures, approve procedures, freeze binaries, execute signing or publication, or automatically advance a campaign stage.

```powershell
node tools\evidence\mysql-v1-campaign.mjs --list-scenarios
node tools\evidence\mysql-v1-campaign.mjs --preflight
node tools\evidence\mysql-v1-campaign.mjs --preflight --phase functional --run-id tls-system-ca-fast-auth-tablet
node tools\evidence\mysql-v1-campaign.mjs --preflight --phase logging
node --test tools\evidence\mysql-v1-campaign.test.mjs tools\evidence\mysql-v1-hdc-install.test.mjs
```

No arguments means read-only preflight. `--root` selects another repository root; `--run-id` may repeat but duplicate IDs are rejected. Standard output is JSON; preflight exits nonzero unless the requested operation is ready. There is no executable-loading, arbitrary-command, shell-script, or activation flag. Importing the module does not access devices, networks, credentials, or evidence outputs.

`campaignScenarioInventory()` returns all 20 functional scenario IDs with exact required assertion IDs, minimum repetitions, observation kinds, called native test registrations/cases, and the distinction between deterministic support and physical-only assertions. Its `defaultRunnerAvailable: false` and `implementationBlockers` are negative implementation evidence, not lab approval state. `supportedDefaultProcedurePurposes` identifies the narrower HDC install adapters; it does not claim a complete physical scenario runner.

`assessMysqlV1Campaign({ root, runIds, phase, ports, migrationDestinations })` separates `contractReady` from `ready`. Even an approved, frozen campaign is not runnable through the default CLI without its complete reviewed bindings. The public execution API accepts explicit, reviewed purpose-bound ports:

```text
executeMysqlV1Campaign({
  root, runIds, phase, ports, signal,
  stepTimeoutMs, shutdownTimeoutMs, totalTimeoutMs,
  migrationDestinations, persist
})
```

Functional execution requires the exact `frozen` stage; logging requires `functional-executed`. Admission reuses the lab gate, canonical evidence checks, source fingerprint at the exact campaign commit, matching working-tree production fingerprint, artifact attestations/digests, and current projections. Every selected device/server must itself be approved and attested, including an explicitly selected experimental MariaDB row. Defaults select only blocked release-required rows in the requested phase. Already executed rows are not overwritten.

## Purpose-bound operations and receipts

Each member of `ports` is `{ procedureId, commandSha256, invoke }`. Its ID, purpose, and SHA-256 of the exact UTF-8 approved command must match the campaign. Commands in the campaign are approval identities, never strings that this executor evaluates as shell code.

| Approved purpose | Port |
|---|---|
| `install-production-hap` | `installProductionHap` |
| `install-test-hap` | `installTestHap` |
| `launch-application` | `launchApplication` |
| `run-device-tests` | `runDeviceTests` |
| `capture-logs` | `captureLogs` |
| `create-backup` | `createBackup` |
| `restore-backup` | `restoreBackup` |
| `migrate-device` | `migrateDevice` |

The acceptance contract supplies the ordered `allOf` procedures and permitted `oneOf` alternatives. Exactly one migration alternative must be selected. A preselected row's `procedureIds` must match that sequence. `migrationDestinations` maps run IDs to distinct approved, attested destination device fixture IDs before any operation begins. Every repetition executes the complete procedure sequence; Worker/Web recovery requires at least three, not one receipt with a repetition count.

`invoke(request, { signal, revalidateCustody })` receives an immutable request and a local directory-custody check. Reviewed ports call this check before their effects and cleanup; it carries the executor's original directory identities rather than admitting a replacement tree. The default HDC port combines it with its own admission check. The callback and filesystem identities are not serialized into requests, receipts, or campaign records. The response must be `{ receipt: { path, sha256 } }`; only a capture/migration verification step may additionally return `privateBundle: { inputRoot, manifestPath }`. A command exit code alone, an empty callback result, a skipped assertion, or a deterministic test report cannot establish a scenario pass.

The receipt is bounded UTF-8 JSON below this campaign's `artifacts/` directory with exactly:

| Field | Meaning |
|---|---|
| `schemaVersion` | `1` |
| `binding` | The invocation binding below, plus `finishedAtUtc` |
| `procedureWindow` | Exact current operation `startedAtUtc` and `finishedAtUtc` |
| `sourceCaseId`, `serverFixture` | The immutable selected row's identities, including null where appropriate |
| `inputSha256` | Executor-provided digest of the pinned contracts and original referenced evidence |
| `procedureCommandSha256` | Exact approved command digest |
| `deviceApproval` | Independently admitted selector/tool binding: `kind`, `fixtureId`, `attestationSha256`, `targetSha256`, `toolSha256`, and `physicalDeviceIdentityVerified: false` |
| `artifactIdentity` | `harSha256`, `productionHapSha256`, and `testHapSha256` |
| `evidenceKind` | `procedure` for setup operations; `physical-scenario` for the measurement |
| `observedExitCode` | Observed code, equal to the approved procedure's expected code |
| `assertions` | Exactly the measurement's declared `{ id, passed: true }` entries; empty for setup |
| `connectorObservation` | Canonical connector observation for a connector measurement; otherwise null |

The exact common binding fields are `campaignId`, `runId`, `scenarioId`, `deviceFixture`, `sourceCommit`, `sourceFingerprint`, `productionHapSha256`, `testHapSha256`, `attemptId`, `repetition`, `procedureId`, `procedurePurpose`, `startedAtUtc`, and `finishedAtUtc`. Migration measurement bindings additionally contain `destinationDeviceFixture` and `backupProcedureId`. The executor generates the attempt identity; adapters must not replace it. `startedAtUtc` bounds the whole repetition, including source/destination baseline observations and backup creation. `procedureWindow` records each actual step separately. Timestamps use canonical UTC milliseconds. A connector's `observedAtUtc` must be inside its current procedure window. Direct install admission applies the same finite, four-digit-year canonical UTC format to both the repetition and operation starts before comparing them. The repetition start may equal or precede the operation start; an invalid date cannot bypass that ordering through `NaN`. `deviceApproval.kind` is `hdc-selector-tool-sha256-v2`. The executor constructs this separate request/ receipt field from the reviewed attestation, not runtime-supplied expected values. Its fixture ID, attestation digest, target digest, tool digest, and non-physical-verification marker must match exactly. Renewed approvals invalidate stale requests and receipts; an in-flight request cannot be rewritten to substitute a different reviewed target or tool. Common log/migration verifier binding keys are unchanged.

The producer is responsible for executing and measuring the real approved scenario. Required assertion IDs are obligations, not instructions to manufacture successful assertions. The executor rejects missing, unknown, duplicate, false, or skipped assertions; wrong case/device/server/source/ binary/procedure/repetition identities; replayed attempts; and observations outside the invocation. Negative TLS rows pass only when the observed outcome matches their required rejection.

## Concrete HDC installation boundary

[`mysql-v1-hdc-install.mjs`](../../tools/evidence/mysql-v1-hdc-install.mjs) exports `createMysqlV1HdcInstallPorts({ root, procedureIds, runtime }, runProcess?)`. `procedureIds` has the non-secret keys `installProductionHap` and `installTestHap`. The optional process port is an offline system-boundary test seam; the default implementation starts HDC with a fixed argument array and `shell: false`.

Private, operator-maintained `runtime` fields are `executable`, `executableSha256`, `deviceFixture`, `connectKey`, and `artifacts: { hap, testHap }`. Do not commit their values. The factory does not read those fields until independent canonical admission succeeds. The port reads each required runtime scalar and only the selected HAP path once, without enumerating or serializing caller objects. Throwing getters or Proxy traps are reported as a static `install-runtime` error. Unexpected private HAP filesystem failures before or after the process are reported as `binary-identity`, without the original diagnostic, path, or cause. Existing explicit input/identity rejection codes are retained. This also protects direct port callers; the outer executor separately sanitizes ordinary procedure failures and preserves `termination-unconfirmed` handling. Admission constructs an independent immutable request from the canonical row and validated primitive invocation fields. The default port uses that snapshot for execution, readmission, receipt contents, and output naming. A direct caller may still mutate its own request, but those changes cannot rewrite the admitted attempt, procedure, window, artifact, or approval identity. The port neither freezes nor modifies the caller's object, and does not serialize it through `toJSON` to make a copy. Unreadable request fields fail with a bounded `install-binding` error. If canonical evidence or approvals change during execution, the original snapshot must still pass readmission; rewriting the caller's request cannot authorize the change. `runtime.executableSha256` is a redundant caller declaration: it must equal the independently approved `hdcToolSha256` and cannot authorize a different executable. The path and declaration are captured once. The executable's actual bytes and exact filesystem identity are checked against the admitted tool digest before any spawn and again after the process exits. Install readmission derives its functional or logging phase from the canonical row identified by the bound run ID, not from a caller-provided phase. The bound scenario and all other request fields must still match that row. This admits only the individual install contract; it does not remove the whole-campaign default-runner or native HiLog blockers. The single connect key is captured once, hashed with the independently admitted fixture ID, and compared with the approved attestation's target digest before installation. A matching caller label or runtime-provided expected digest is insufficient. Wildcard/all-device targets are rejected. The attestation identity is pinned across installation, and receipts use that admitted identity, not a caller echo. Tool and target approval changes invalidate readmission. Raw selector values and HDC paths are excluded from receipts and bounded tool/target validation errors. Local regular executable/HAP files are hash-checked before and after the process; HAP length and digest must match the campaign's stored binary metadata. Inputs cannot use linked paths or hard links. Executables are bounded to 64 MiB and HAPs to 512 MiB.

`MYSQL_V1_HDC_INSTALL_COMMANDS` exports the exact approval templates using `MYSQL_V1_HDC`, `MYSQL_V1_DEVICE_CONNECT_KEY`, and either `MYSQL_V1_PRODUCTION_HAP` or `MYSQL_V1_TEST_HAP`. The resulting argument vector is exactly `["-t", connectKey, "install", hapPath]`, with no supplied shell or extra arguments. This grammar was inspected with local HDC `3.2.0d` read-only help; no installation was performed to establish it. The child has bounded output and time; raw stdout/stderr and private arguments are not copied to evidence. Its receipt records a **procedure exit only**, with no scenario assertions. It does not prove application readiness, a Hypium pass, or installed application behavior. After the first deadline, abort, or output-limit stop request, the default process adapter waits at most five seconds for a terminal event. This fixed local grace matches the campaign's default shutdown grace and also bounds direct install-port calls without an outer executor. A missing terminal event rejects with `termination-unconfirmed`; an earlier error, close, or kill exception settles once through the same cleanup path. A kill request or late exit zero never confirms remote device cancellation.

Unconfirmed settlement clears the adapter's timers, removes only its abort/data listeners, destroys its owned stdout/stderr streams, and releases its child-process event-loop reference. It keeps bounded terminal handlers until `close` to absorb late errors, then removes those handlers without touching other listeners. This does not establish that the child or device operation terminated. The outer campaign already has its own shutdown bound and retains the uncertainty lock; no receipt or automatic overlapping retry is admitted after unconfirmed settlement. The canonical `artifacts/` root must already contain the mandatory attestations used by admission; the installer never recreates missing attestation custody. It creates only the missing attempt directory, revalidates concurrent creation, and pins directory/file identities through receipt persistence. Failed writes or synchronization remove only the newly created file when its exact identity and parents still match. Existing receipts, replaced paths, and other steps' data are preserved; directory trees are never recursively created or deleted by this writer.

The generated test HAP contains `entry_test`, `TestAbility`, and the SDK's `OpenHarmonyTestRunner`. Generated runner metadata identifies the SDK bootstrap, not the campaign's scenario selection/observation protocol. The host-unit `tools/harmonyos/run-ohos-tests.mjs` is not a physical test runner. Complete native launch/readiness, scenario capture, and backup/provider bindings remain engineering boundaries; procedure approval does not implement those bindings.

## Verification, interruption, and candidate persistence

Migration invokes `verifyMysqlV1Migration({ inputRoot, manifestPath, expectedBinding })` from the independent verifier; logging uses the corresponding `auditMysqlV1Logs` boundary. No audit/migration parsers are duplicated here. Expected bindings are constructed from the current invocation, not accepted from the private manifest. Named injected verifier functions are supported for offline boundary tests. Private bundle roots must be local and outside the repository.

The migration verifier's successful observation must exactly equal `backupMigrationExpected`. Its observation validation alone does not prove platform execution or hash the actual backup archive: those remain the native producer's responsibilities. The operator/private input schema and custody requirements are documented in the [release handoff](release-prerequisites.md). The independent verifier CLIs use `--input`, `--manifest`, and `--expected`; they do not mutate campaign records.

The existing log auditor supports `main-file` and `engine-file`, not native HiLog. The logging inventory explicitly reports `requiredSources`, `supportedSources`, `unsupportedSources`, and `complete: false`, with the `native-hilog-contract` implementation blocker. Therefore even a passing file-only audit **cannot admit or pass a logging campaign row**. There is no file-only bypass. This applies to both complete and partial logging selections, even with all supported injected procedure/verifier ports: execution stops before dispatch, locks, callbacks, or row mutation. No logging candidate output is currently supported. The reachable partial-progress interface is a `frozen` functional candidate, where successful selected rows do not promote the campaign or change unselected required rows.

Execution is serial, bounded to 256 campaign rows, 32 repetitions per row, and 4,096 selected procedure steps. Defaults are 120 seconds per operation, 5 seconds to settle cancellation, and one hour overall; maximum accepted values are 10 minutes, 30 seconds, and two hours respectively. Receipts are limited to 256 KiB; other input/evidence/candidate files are limited to 4 MiB. Contained regular-file, link, hard-link, UTF-8, digest, and privacy checks apply before acceptance. Inputs and production source are rechecked between operations and before candidate output. Filesystem identity comparisons use BigInt device/inode values and exact nanosecond metadata, including binary identity across an install and ownership checks before cleanup. A file-size conversion to Number occurs only after checking the bounded size; filesystem identities are never rounded into Number or added to the JSON API. Input snapshots pin the exact filesystem device/inode identities of the repository's ancestor chain, contract/evidence directories, and an existing candidate-output directory. Those identities remain bound through preflight, callbacks, default-port readmission, publication, and cleanup. Newly created output directories are checked before use. Directory timestamps are not used as identity: writing an ordinary child file must not invalidate its unchanged parent.

An ordinary directory replacement is rejected even when every copied file has identical bytes. Missing, linked, non-directory, or unverifiable previously admitted parents fail with a bounded `directory-custody` error. Cleanup does not follow a replacement chain to delete matching files. If custody is lost after a file has been created, owned files, temporary candidates, or execution locks may remain in the displaced tree for operator inspection; copied foreign files are preserved. The existing termination-uncertainty rule still takes precedence over automatic lock cleanup.

Cancellation, a failed step, stale input, invalid evidence, or an incomplete repetition produces no accepted candidate and never advances the canonical campaign. Confirmed settlement releases the exclusive execution lock. If a port does not settle, or HDC only confirms local client termination without a remote device acknowledgement, the lock stays in place and the error is `termination-unconfirmed`. An operator must verify that the prior operation has really stopped before resolving that exact lock; this tool never clears another attempt's lock automatically. An initial lock-write failure, before any runner starts, closes the descriptor and removes only a regular file whose exact BigInt identity still matches the inode this attempt created. A missing file preserves the original initialization error; replacement or cleanup refusal is reported without deleting another owner's lock. This startup cleanup does not change uncertainty retention once execution has started. Producer-owned unreferenced receipts may remain after a failed attempt; they are not an accepted run.

A successful API call returns `{ status: "candidate", attemptId, campaign, candidatePath }`. The candidate has the **same campaign status** as its input. With `persist: false` (default) it is in memory only; `persist: true` creates an exclusive, complete regular file under `candidates/<attemptId>.json`. Publication uses a flushed temporary file and an exclusive atomic link, then removes the temporary name, so the completed file has one link. Existing attempts are never overwritten or cleaned up by another attempt.

The executor never overwrites `campaign.json` or writes projections. Review a candidate and its sanitized evidence before an explicit import; then regenerate with the existing projector and run the exact stage gate. This review/import boundary prevents a partial multi-file projection update from masquerading as a successful campaign transition.

## Test-only recovery coverage

The registered `MysqlV1CampaignRecoveryDevice` suite lives entirely under `entry/src/ohosTest/ets/test/sql-editor/`, together with `CampaignWorkerPort.ets`. It exercises the real `EngineRpcClient`, workspace model, and editor command interfaces using deterministic Worker/timer ports:

| Case | Deterministic boundary exercised |
|---|---|
| `settlesPendingWorkAcrossTerminalFaults` | Exit, error, and message-error settle pending requests/execution once, clear timers, and disconnect both profile runtimes |
| `rejectsLateChunksAndRequiresFreshClient` | Late chunks/ACKs are dropped and a fresh client is required; terminated requests are not replayed |
| `restoresLatestDraftWithoutRestoringRuntime` | Latest text, selection, scroll, dirty state, and independent profiles survive; sessions/transactions do not restore |
| `repeatsSnapshotReactivationWithoutAutomaticExecution` | Three snapshot/reactivation cycles reject stale versions and retain explicit, non-execution command identities |

`WorkspaceDevice` and `LargeGridDevice` provide the existing sandbox-state and bounded-row component coverage listed by the scenario inventory. The new fault ports are not imported by production source. Building the test HAP compiles these registrations; it does **not** execute their assertions on hardware. Deterministic Worker callbacks are not an actual ThreadWorker death, and command/model reactivation is not an ArkWeb render crash or recovery. Physical accessibility, font scale, renderer behavior, live-server compatibility, and the remaining scenario assertions still require their approved producers and genuine observations.
