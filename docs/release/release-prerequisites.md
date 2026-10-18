# Release Prerequisites

| | |
|---|---|
| **Scope** | Human/external decisions, their existing record fields, and the evidence needed to activate and certify each release lane |
| **Machine-readable record** | [`release/config/release-prerequisites.json`](../../release/config/release-prerequisites.json) |
| **Last reviewed** | 2026-10-05 |
| **Status** | Local APP identity/build, preview version mapping and primary-signing configuration are approved; hosted acquisition, fallback, AGC API publication and executed certification remain blocked |

This record contains no credentials or signing material. Empty and `null` fields in the
machine-readable records are unresolved inputs, not defaults. Assign the accountable roles below
to real owners before collecting their decisions; a role in this document is not an approval.
Keep the current false/null/empty records until the responsible owner has actually supplied and
reviewed the evidence. Do not create synthetic approvals to make a gate green.

This is the owner handoff for the existing [acceptance contract](mysql-v1-acceptance.md),
[campaign/schema](mysql-v1-evidence.md), [toolchain record](toolchain-evidence.md), and
[artifact store](artifact-storage.md), not a second campaign or implementation backlog.
Implementation status belongs in [current release design](design.md); unfinished engineering
belongs in [the roadmap](../roadmap.md#46-build--release).

## Manual preview configuration

The owner-approved local route uses the installed Windows API-24 toolchain and manual AGC upload.
`applicationIdentity` records `dev.orcas.orcasql` / `Orcas` / APP independently of the still-disabled
AGC API contract. `localAppBuild` records SDK `6.1.1.125`, product `default`, and release mode.
The preview mapping is `v0.1.0` -> `0.1.0` / versionCode `1000001`; later releases need explicit
increasing mappings up to `2147483647`, and the core package version remains independent.

Primary signing is approved for the existing SDK provider, using the five recorded secret names
and private temporary-file/verification procedures. This authorizes the guarded local operation;
it does not record a real release-key signature or enable fallback, hosted downloads, GitHub Release
or AGC publication. Public `build-profile.json5` remains unsigned. The local command prompts for
original passwords only in the operator's terminal, never in tracked files or chat.

The operator must select a clean reviewed commit, create its matching annotated tag and provide
the existing release keystore/certificate/Profile. No tag or real release signature has been
created by this configuration change. APP and Profile checks, output/secret handling and manual
upload steps are in [contributing](../contributing.md#local-app-release-with-manual-agc-upload).
All physical acceptance and marketplace requirements below remain independent.

### Privacy notice before AppGallery resubmission

The application now uses its own first-launch privacy gate and the published Chinese policy at
**https://orcasql-workbench.github.io/privacy/**. The offline text and its effective date come from
the generated website snapshot recorded in
[`privacy-policy-source.json`](../../release/config/privacy-policy-source.json), with a revision-specific
online source. No applicable app version is added when the policy is version-neutral; no English
legal text has been verified.
Controls are localized, while the English reader explicitly identifies the original Chinese text.
Implementation and failure behavior are described in [UI design](../ui/design.md#14-first-launch-privacy-notice).

The release operator must confirm **custom privacy policy** is the intended AGC configuration
and fill/check that same working URL before submitting the new package. Repository code does not
inspect, select, save, or disable AGC privacy hosting. If a previous submission contains
`https://shawnxxy.github.io/orcasql-workbench-site/privacy/`, check and update it rather than assuming
the former site redirects to the current URL. No saved AGC value has been verified by this change.

Huawei's [duplicate-privacy-dialog FAQ](https://developer.huawei.com/consumer/cn/doc/harmonyos-faqs/faqs-appgallery-84)
explains that application-owned prompts can duplicate enabled platform privacy hosting.
Its [consent-before-information-access FAQ](https://developer.huawei.com/consumer/cn/doc/harmonyos-faqs/faqs-appgallery-33)
also describes initialization/permission ordering. The review feedback references
[review guideline 7.5](https://developer.huawei.com/consumer/cn/doc/app/50104-07#h3-1683701612940-1)
and the [personal-information FAQ](https://developer.huawei.com/consumer/cn/doc/app/FAQ-faq-01#h3-1683538186544-0);
the operator should check the current applicable text and actual distribution configuration.

Before resubmission, confirm the packaged body matches the owner-approved published policy and
the application's actual behavior. Run `npm run check:privacy-policy -- --require-published` to
reject a local unpublished preview. The [synchronization workflow](../contributing.md#privacy-policy-synchronization)
updates the bundled text, `PRIVACY_POLICY_REVISION` fingerprint and test vectors together, so an
older decision cannot silently authorize new wording; do not maintain those copies manually.
Complete the [physical first-launch checks](../roadmap.md#u5) in the distributed build.
Source checks, injected persistence tests, unsigned HAP/test-HAP compilation, and an accessible
policy webpage do not establish legal compliance or review approval.

## Current evidence and its limits

The read-only 2026-09-20 check at the integration starting revision
`f212afdb63ad58ea0b9448a4c47a2e81ed2a5465` found:

| Area | Verified state |
|---|---|
| Campaign | `status: "blocked"`, 112 planned rows, all 112 blocked; 100 are release-blocking. The 12 experimental C5 rows remain non-blocking, not passed. |
| Lab inputs | 0 of 2 device fixtures, 0 of 14 server fixtures, and 0 of 8 procedures approved; synthetic dataset approval is false. |
| Binaries and later evidence | `artifacts: null`, zero `signedRuns`, zero `publicationRuns`; storage approval is false. |
| Release decisions | `hostedConfigurationReady` and all four `release-prerequisites.json` section approvals are false. |
| Versions and identity | `AppScope\app.json5`: `versionName: "1.0.0"`, `versionCode: 1000000`, `vendor: "example"`; `orcasql_core\oh-package.json5`: `version: "1.0.0"`. These values establish neither a tag policy nor application ownership. |
| Signing | `build-profile.json5` contains `signingConfigs: []`. |
| Gates | Generic release/evidence consistency and projection checks pass; strict lab-ready and delivery-ready checks fail on the unresolved inputs. Passing the generic checks means the blocked records are consistent. |

The integration coordinator reports a passing full local gate and release-mode builds with
**unsigned** artifacts. The persisted historical local results are distinguished from current
external verification in [toolchain evidence](toolchain-evidence.md#local-verification). Neither
report is a new physical observation. Compiling `entry/src/ohosTest/` packages a test HAP; it does
not install or execute it. `npm run test:ohos` runs local unit suites, not the physical UI,
DB/TLS/authentication, accessibility, migration, signature, or marketplace acceptance campaign.

Offline source, injected-adapter tests, dormant workflows, and a code-completeness result are
engineering evidence, not human approval or certification. A compiled test HAP, a file's existence,
or an exit-zero process without the required observations cannot replace executed evidence.

### Engineering is not an owner attestation

Keep these responsibilities separate when assigning blockers; unreadable public documentation
does not turn implementable code into a human-only task:

| Work class | Accountable owner and completion evidence |
|---|---|
| **Engineering** | Coding owners implement and test SDK command builders, response parsing, bounded retries, private staging/Windows ACL handling, cleanup, artifact-store bindings and typed native procedure/receipt adapters. Verify the exact installed SDK/read-only help or a primary-source contract where available. Do not call an unbound generic adapter an operational client, and do not ask a human to attest missing code into existence. The implemented/residual inventory belongs in [release design](design.md) and the [roadmap](../roadmap.md). |
| **Human/external decisions** | Authorized owners approve licensing, source/digest/runner/access policy, lab/data/procedures/storage, tag/version/app identity and signing/publication contracts. Only those owners provision or operate private accounts/credentials through their own approved process. This handoff records no credential values and performs none of those actions. |
| **Physical/provider certification** | Operators execute the reviewed code/procedures on approved fixtures/services; reviewers accept the actual source-bound receipts and observations. Tests of an injected fake provider establish software behavior only. Human approval, offline passing tests and live certification are three different outputs. |

The log verifier's confirmed FileSink-only scope is one concrete engineering boundary:
`orcasql-filesink-v1` covers main and engine files, not native HiLog. The full logging acceptance
also requires native HiLog. Until its verified capture contract/parser is implemented, the
`native-hilog-contract` blocker prevents full logging-phase admission. A FileSink result may be
complete within its own scope while `summary.coverage.complete` is false; it cannot close
`logging-pii-audit` or the executed campaign. Owner approval of a log capture does not remove that
parser gap. See the verifier contract in [logging design](../logging/design.md).
Producer assertions about drained buffers, lost records, complete inventory and canary exercise
also need real observations or instrumentation. Where the producer exposes no way to establish
them, that missing instrumentation is engineering work; an operator must not fill success
booleans to conceal it.

Likewise, campaign `contractReady` is not runnable `ready`: the implemented injected
procedure-purpose ports still need concrete native procedure/receipt adapters. The scenario
inventory reports `defaultRunnerAvailable: false` and `reviewed-default-runner`; owner-approved
procedure text does not supply that missing engineering. Compiled test-only fault helpers do not
establish physical fault injection or recovery.

The signing follow-up at `efd7beba` supersedes the helper-only `b84de6f` milestone.
`inspectReleaseBindings()` now advertises the concrete `harmonyos-sdk-hap-sign-tool-v1` provider
for `materialize-signing` and `run-fallback-signing`: pinned SDK composition, unsigned/signature
result parsing, private staging and the supported missing-tool fallback observer are implemented.
This is engineering availability, not approval or successful signing of a release candidate.
The owner reported real read-only rejection/classification of synthetic unsigned and corrupt
fixtures; no real signed-HAP validation or physical smoke certification follows from that result.

`agc-publish` still has no concrete provider. Its **engineering** blockers are HAP-specific
upload/packaging support, remote artifact-digest plus terminal publication/read-back schemas, and
atomic same-tag idempotency/safe-retry semantics. Review submission is not publication. These
must not be reassigned to the human approval queue or hidden by enabling flags. Inspect the
integrated source inventory with the read-only command below; current implementation detail stays
in [release design](design.md).

## Non-secret owner inputs

Field paths in the next two tables are relative to
[`release/evidence/mysql-v1/campaign.json`](../../release/evidence/mysql-v1/campaign.json). Its
[`schema`](../../release/schemas/mysql-v1-campaign.schema.json) is authoritative: do not invent owner, approval-date,
or observation fields. Put owner/date/provenance in the sanitized attestation or referenced
procedure document where the existing contract permits it. Attestation/evidence references contain
exactly `path` and lowercase `sha256`; files are regular sanitized UTF-8 beneath the unified
`artifacts/` root. A digest binds bytes, not the truth of an owner's assertion.
Campaign strings, including `procedures[].references`, are subject to the bounded privacy scanner:
use sanitized approval IDs or repository-relative document references, not URLs/hostnames.
Keep public primary-source URLs in the companion documentation instead of making the campaign
fail its no-URI rule.

### Lab and capture ownership

| Accountable role and unresolved input | Existing record fields | Lane enabled and evidence to collect | Verification after owner review |
|---|---|---|---|
| Device lab owner: physical tablet and 2in1 inventory | `devices[].fixtureId`, `deviceType`, `model`, `osVersion`, `osBuild`, `apiLevel`, `approved`, `attestation` | Lab admission. Attest the actual model/build and API 24 on each physical form factor; use sanitized fixture IDs, not serials or account identifiers. | `npm run check:mysql-v1-evidence`, then the aggregate `npm run check:mysql-v1-lab-ready` while status is still `blocked`. |
| Database fixture owner: isolated servers and actual configurations | `servers[].fixtureId`, `product`, `version`, `versionFamily`, `authProfile`, `tlsProfile`, `sqlModeProfile`, `roleProfile`, `approved`, `attestation` | DB/TLS/auth/cancellation/metadata/metrics. Attest actual versions and each labelled auth/TLS/role configuration, including the approved full-auth forcing method. All 13 MySQL fixtures referenced by release-blocking rows need approval; the declared MariaDB fixture is experimental. | Same evidence/lab gates; cover the five exact `supportedVersionFamilies` in `mysql-v1-acceptance.json`, not just the projected connector cases. |
| Synthetic-data owner and privacy reviewer: inventory authorization | `syntheticDatasetApproval.profileIds`, `inventorySha256`, `approved`, `attestation` | Lab/freeze admission. Preserve all 12 ordered acceptance profiles, including multi-profile, 10,000/50,000-row, backup, and privacy-canary profiles. Supply the five-line approval attestation defined in [acceptance](mysql-v1-acceptance.md). | Same evidence/lab gates; inventory SHA-256 covers IDs joined by LF plus a final LF, not dataset values. |
| Lab procedure owner, with accessibility and privacy reviewers | `procedures[].procedureId`, `purpose`, `approved`, `command`, `expectedExitCode`, `references` | Approve all eight purposes below with exact, toolchain/device-specific procedures and a dated owner or primary-source reference. Commands use `$env:MYSQL_V1_...` inputs, never embedded fixture values. Approve screen-reader settings, font scales, and test-only fault injection in the relevant procedure/preconditions. | Same evidence/lab gates. A syntactically valid command and `expectedExitCode: 0` do not demonstrate that it ran or that the intended suite ran. |
| Storage/service owner and security reviewer | `artifact-storage.json`: all fields mapped in [the storage handoff](artifact-storage.md#owner-decisions-and-record-fields) | Durable binary/attestation retention and independent retrieval before freeze; later signed promotion reuses the approved store. | `npm run check:mysql-v1-lab-ready` checks the contract, not remote permissions or durability; retain a separately reviewed real storage round-trip receipt. |
| Release-candidate build owner | `gitCommit`, `buildMode`, `sdkVersion`, `apiLevel`, `sourceFingerprint`, `artifacts.har`, `artifacts.hap`, `artifacts.testHap`, `status` | Freeze a clean source identity and all three actual release-mode binaries. Each artifact records `role`, `fileName`, `byteLength`, `sha256`, `storageRecordId`, `attestation`; see [storage](artifact-storage.md#evidence-capture-and-promotion-order). | `npm run check:mysql-v1-frozen` after an explicit owner-reviewed freeze; local/native build commands are in [contributing](../contributing.md). |
| Campaign operator and independent evidence reviewer | `runs[].procedureIds`, `procedureResults`, `preconditions`, `steps`, `expected`, `observed`, `verdict`, `blockedReason`, `evidence`; scenario-specific `connectorCase.observation` / `backupMigrationCase.observation` | Actual functional/privacy observations, not expected values copied into results. Each procedure result binds `procedureId`, `observedExitCode`, `startedAtUtc`, `finishedAtUtc`. Retain failed results as failures; only unexecuted rows stay blocked. | `npm run check:mysql-v1-functional`, then `npm run check:mysql-v1-executed` at their exact respective states, plus scenario-specific verification below. |

Private endpoints, credentials, account identities, CA/client files, raw SQL, dataset contents,
privacy-marker values, and raw captures are not handoff inputs to commit or send to an agent.
The fixture owner retains `local.connector-fixtures.json` under the existing
[private fixture contract](../connector/evidence/fixtures.md#local-file-contract); it is never an
evidence artifact. Evidence needs sanitized identifiers, approved names of secret variables, and
provenance, not secret values.

The dataset attestation records exactly `status`, `profileCount`, `inventorySha256`,
`approvalSource`, and `approvalDate`, in that order. Only a real approval can supply its approved
status and valid calendar date; the attestation contains no dataset or canary values.

### Procedure purposes and observation boundaries

| `procedures[].purpose` | Owner and required real-world evidence |
|---|---|
| `install-production-hap` | Device/build owner: install the identified candidate or signed HAP on the named physical fixture; bind the installed bytes to their digest. Packaging an unsigned HAP does not prove installability. Any device signing/provisioning need must be resolved and recorded by the owner without silently changing the candidate. |
| `install-test-hap` | Device/test owner: install the exact test HAP; keep test-only fault injection out of the production artifact. |
| `launch-application` | Device/UI owner: capture actual application launch, revision, fixture and lifecycle observations through the production path. |
| `run-device-tests` | Test operator: identify the suite/scenario, actual invocation, repetitions, start/end times and outcome. Native suite execution alone does not cover all manual screen-reader, font-scale, live-server or UI checks. |
| `capture-logs` | Privacy/logging owner: capture the complete declared logging scope including active and rolled logs, coverage and no-loss/flush boundaries; preserve original captures privately for the offline audit. Do not redact a leak away before scanning. |
| `create-backup` | Backup owner: record source fixture, source/candidate identity and the real backup invocation/result without copying backup contents into evidence. |
| `restore-backup` | Backup/device owner: record the actual destination observation after restoration, paired with the source backup receipt. |
| `migrate-device` | Backup/device owner: identify a separately approved destination fixture and real source-to-destination operation; observe destination Asset Store state as well as app storage. |

All eight purposes are required by the lab-ready gate even when a particular migration row uses
only one alternative. For each executed row, follow
`mysql-v1-acceptance.json.requiredProcedurePurposesByScenario`: backup/migration needs
`create-backup` and at least one of `restore-backup` or `migrate-device`; logging needs
`capture-logs`. Production connector cases must traverse `ConnectionDialog` -> `EngineRpcClient`
-> Worker -> `MySqlConnection`. Expected TLS rejection is a pass only when the actual rejection
matches the case; it is not a successful connection.

`backupMigrationCase.observation` must record all nine existing acceptance fields. A passing row
requires `connectionProfiles: "restored-without-passwords"`, `sqlEditorSettings: "restored"`, and
`"absent"` for `workspaceDrafts`, `queryHistory`, `documentUriBindings`, `results`, `sessions`,
`transactions`, and `assetStorePasswordsOnDestinationDevice`. These are repository acceptance
criteria, **not verified promises about Huawei backup behavior**. A different physical result is a
failed row requiring a product fix or explicit acceptance revision, not an edited observation.

The zero-sensitive-log acceptance covers raw secrets, identifiers, SQL, result values,
metric/process details, and synthetic canaries in every active and rolled log. Offline scanners
validate a supplied capture and their implemented patterns; they cannot authenticate the producer,
prove omitted logs do not exist, or establish universal PII absence. Deterministic correlation
tokens remain pseudonymous. The campaign README owns the executor/receipt and verifier input
interfaces; approved native producers and truthful human capture are separate prerequisites.

### Release and provider ownership

Except for the first row, field paths below are relative to
[`release/config/release-prerequisites.json`](../../release/config/release-prerequisites.json). `references` must identify the actual
owner/primary-source decision and retrieval or approval date; they are not a place for credentials.
Do not mark a partially decided section approved.

| Accountable role and unresolved input | Exact record fields | Independent lane and required evidence |
|---|---|---|
| Toolchain/distribution owner, legal reviewer, CI administrator | `toolchain-evidence.json.unresolvedHostedInputs[]`, `officialCompatibility`, `localVerification`, `hostedConfigurationReady`; [full field/owner map](toolchain-evidence.md#hosted-owner-handoff) | Hosted CI only. Resolve redistribution permission, immutable source/digest/layout, runner and access/fork decisions and record a real hosted spike. Local builds do not resolve these inputs. |
| Release/version owner | `tagVersionPolicy.approved`, `tagPattern`, `versionNameMapping`, `versionCodeMapping`, `maximumVersionCode`, `preReleasePolicy`, `updateCorePackageVersion`, `references` | `tagVersionReady`, independently of signing/AGC. Approve a grammar, deterministic mappings/bounds, prerelease treatment and whether the HAR version follows the app. Neither current `1.0.0` nor a guessed numeric formula is policy. |
| GitHub Release owner | `githubRelease.approved`, `idempotencyRule`, `references` | `harReleaseReady` additionally requires hosted CI and tag/version readiness. Approve same-tag/draft/asset conflict behavior. Retain actual workflow identity, immutable tag/commit, release/asset identifiers, byte counts and digests; a draft is not AppGallery publication. |
| Signing/security owner | `signing.approved`, `configurationFields`, `fileTypes`, `secretNames`, `encoding`, `materializationProcedure`, `cleanupProcedure`, `verificationCommand`, `primaryMechanism`, `references` | Primary `signingReady`. Verify the exact SDK's signing fields, permitted key/certificate/profile formats, private materialization and failure/cancellation cleanup, and signature verification result. Secret **names** only belong here; no key material or secret values. |
| Signing/security owner for fallback | `signing.approved`, `fallbackMechanism`, `fallbackTrigger`, `references` | Independent `fallbackReady`. Approve both the alternative and the precise observable condition permitting it. An arbitrary signing failure, absent primary configuration or a retry count is not authorization to fall back. Retain evidence of the trigger and alternative signature verification. |
| Registered app owner / AppGallery release operator | `appGallery.approved`, `applicationId`, `vendor`, `destination`, `acceptedArtifactType`, `references` | `appGalleryReady` requires this and the next row. Supply the registered non-secret app identity, approved replacement for `vendor: "example"`, destination/track, and accepted signed-artifact type. Repository HAP assumptions are not proof of marketplace acceptance. |
| AppGallery API/security owner | `appGallery.secretNames`, `clientIdentity`, `authenticationProcedure`, `endpoints`, `artifactSizeLimitBytes`, `retryableStatuses`, `maximumRetries`, `idempotencyRule`, `successStatus`, `successVerification`, `references` | Establish the actual service contract and bounded retry/idempotency behavior. Capture independently verified terminal success, not just an upload response. `clientIdentity` is a non-secret identity/reference; credential values remain in owner-controlled storage. |

The record's `status` and `reviewedAt` describe the actual review, not a future promise. The fixed
`enablement.signingVariable`, `enablement.appGalleryVariable`, and `enablement.enabledValue`
remain `RELEASE_SIGNING_ENABLED`, `RELEASE_AGC_ENABLED`, and the exact string `true`. A flag alone
never authorizes an unapproved contract. A wholly absent primary or fallback section can stay
blocked while its complete sibling is configured; shared `signing.references` does not activate
both lanes. Configuration inconsistency still fails closed.

### SDK signing consumer contract

After integrating `efd7beba` and its exact-filesystem-identity predecessor `ef1696d`, the CLI can
compose the SDK provider lazily from the owner-controlled `--input` JSON. The consumed fields
below are operation inputs, **not new approval fields** in `release-prerequisites.json`.
Keep private paths, key aliases and credential descriptors in the operator's controlled input;
no credential value, key, certificate or profile is supplied by this handoff.

| Accountable role | Fields relative to the operation input | Required decision / evidence |
|---|---|---|
| Signing/security owner | `schemaVersion`, `binding.providerId`, `binding.reference`, `binding.mechanism`, `binding.expectedSignerSha256`, `binding.expectedProfileSha256` | Version `1`; provider `harmonyos-sdk-hap-sign-tool-v1`. Reference must occur in approved `signing.references`; mechanism must equal the selected primary or fallback mechanism. Independently pin the approved **non-CA leaf certificate's DER** SHA-256, not the PEM text/whole chain hash, and the exact profile-byte SHA-256. |
| Release identity owner | `identity.releaseTag`, `identity.tagObject`, `identity.sourceCommit`, `identity.sourceFingerprint`, `gitPath` | Bind the real annotated tag, tag object, peeled commit and production fingerprint; use an explicitly selected absolute Git executable path. Commit/tag-object values are nonzero 40-character lowercase hex; digests are nonzero 64-character lowercase hex. The provider resolves these identities through real Git/fingerprint commands rather than trusting their input shape alone. |
| Artifact/build owner | `artifact.role`, `artifact.path`, `artifact.fileName`, `artifact.byteLength`, `artifact.sha256`, `outputPath` | Role is `hap`; input is an absolute regular-file path matching its basename, positive byte count and SHA-256. Choose a distinct absolute `.hap` output that does not exist. An existing/uncertain signed output must not be overwritten or signed twice. |
| Toolchain/supply-chain owner | `sdk.toolchainVersion`, `sdk.apiLevel`, `sdk.javaPath`, `sdk.javaSha256`, `sdk.javaByteLength`, `sdk.signToolPath`, `sdk.signToolSha256`, `sdk.signToolByteLength`, `sdk.compatibleVersion` | Supported binding is SDK `6.1.1.125`, API 24 and JBR `21.0.8`, with the inspected signing-JAR digest and explicit absolute Java/JAR paths and byte identities. HAP compatibility is an explicit integer 1-24, not inferred from the filename. See [local byte identities](toolchain-evidence.md#read-only-installed-signing-reference-2026-09-20); they are not a CLT redistribution approval. |
| Credential custodian | `sdk.keyAlias`, `sdk.credentialNames.storeFile`, `.storePassword`, `.keyPassword`, `.certpath`, `.profile`; `credentials[].secretName`, `fileName`, `encoding`, `maximumBytes` | Map the five SDK material roles to distinct approved secret names. Each descriptor uses a unique safe private filename, `base64` or `utf8`, and a positive bound up to 1 MiB; raw material is not JSON input. Provision actual values only through the owner's approved secret process. Base64 must be canonical/unwrapped and is not encryption. |
| Execution/security owner | `temporaryDirectory`, `limits.processTimeoutMs`, `limits.maximumOutputBytes` | Select an existing absolute, non-linked temporary parent and an output parent on the same filesystem for no-clobber promotion. The code creates/restricts its private staging directory and checks identity during cleanup. Process timeout is 1-900000 ms; captured output limit is 1 byte-1 MiB. Neither path selection nor a cleanup test proves a real signing run occurred. |
| Fallback operator | `binding.primaryToolPath`, `primaryOutcome` | Supply the actual primary outcome and missing-tool identity described below; they are not an editable assertion that any signing error permits fallback. |

The repository root is selected by the CLI (optionally `--root`), not an `input.root` field.
`sdk.keyAlias` is a 1-128-character `[A-Za-z0-9._-]` identifier. At most 32 credential descriptors are supported;
private filenames are simple ASCII names up to 128 characters, excluding Windows device names,
trailing dots and traversal. SDK password files have the narrower limit of 4096 bytes of printable
ASCII; Java argument paths/values reject ASCII controls and DEL. Unsupported material remains a
binding constraint, not permission to alter credentials or silently normalize their values.
The SDK binding uses ephemeral private staging and does not edit `build-profile.json5` or populate
`signingConfigs`.

For the SDK provider, the supported fallback trigger is exactly
`sdk-tool-missing-before-signing`. The real primary result must have `status: "not-started"`,
`signingAttempted: false`, that approved `trigger`, matching `mechanism`, `identity` and
`artifactSha256`, and `observation: { kind: "missing-file", path }`. The absolute observed path
must match `binding.primaryToolPath` and still be missing when the fallback provider rechecks it.
A timeout, damaged artifact, invalid signature, permission error, attempted signing or a file
that has reappeared is not this trigger. The fallback's own SDK tools must independently satisfy
the same pinning/verification contract.

Use `node tools\release-cli.mjs --inspect-code` for implementation inventory, and the separate
`--require-signing-ready` / `--require-fallback-ready` configuration gates below. The guarded
operations are `node tools\release-cli.mjs materialize-signing --input "$RelativeSigningInput"`
and `node tools\release-cli.mjs run-fallback-signing --input "$RelativeFallbackInput"`.
**Those operations are not read-only checks**: after the relevant approval and exact
`RELEASE_SIGNING_ENABLED` flag, they can read approved credentials and create signed output.
Neither is invoked by this documentation handoff.

The SDK binding recognizes unsigned input only with the expected diagnostic set and the required
unsigned ZIP layout; an arbitrary verifier exit 1 is not proof of an unsigned HAP. Signed-result
acceptance requires SDK verification success, exactly one matching currently valid non-CA signer
in the returned PEM chain, matching profile bytes, and unchanged artifact/tag identities.
These checks do not supply application entitlement, a real signed-candidate receipt or device
acceptance. The actual success result has `status`, `mechanism`, `identity`, `artifact` and
`signature`; private paths and primary-outcome observations must be sanitized before any
repository evidence import. Store the genuine signature evidence and perform the signed-device
smoke steps below rather than copying an operation result directly into `signedRuns`.

### GitHub Environment signing material

The selected storage approach is GitHub Environment Secrets, with no automatic local
release-signing input. Keep the shared `build-profile.json5` credential-free; the SDK provider
reads explicitly mapped environment values and creates private temporary files without changing
that build profile.

The proposed environment is `release-signing`. The names below are configuration targets, not
claims that an environment or secrets have been created:

| Proposed secret | SDK material role | Encoding |
|---|---|---|
| `HARMONYOS_KEYSTORE_BASE64` | `storeFile` | Base64 of the `.p12` bytes |
| `HARMONYOS_STORE_PASSWORD` | `storePassword` | Original password, UTF-8 |
| `HARMONYOS_KEY_PASSWORD` | `keyPassword` | Original password, UTF-8 |
| `HARMONYOS_CERT_BASE64` | `certpath` | Base64 of the release `.cer` bytes |
| `HARMONYOS_PROFILE_BASE64` | `profile` | Base64 of the release `.p7b` bytes |

Map each name through `sdk.credentialNames` and a matching `credentials[]` descriptor in the
SDK consumer contract above. Keep the CSR and a protected original-key backup independently.
Base64 is encoding, not encryption. An IDE-stored password representation is not a substitute for
the original password unless its compatibility with the signing tool has been established.
Check storage-size and SDK input limits before provisioning material; do not truncate or split
it into unreviewed inputs.

An environment and its access rules must be configured before release activation. Restrict it to
the intended release refs and use approval protection where the repository's plan supports it.
Do not supply release secrets to ordinary PR builds or execute untrusted PR code in the signing
job. Supply secrets only to the intended operation, avoid credential-bearing logs/caches/artifacts,
and keep AGC upload credentials separate. Environment Secrets are not interpolated inside JSON5.
See [GitHub environment protection](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)
and [Actions secret handling](https://docs.github.com/en/actions/reference/security/secure-use).

Environment provisioning, secret upload, approved signer/profile/tool identities, the `.app`
packaging path, and an enabled release workflow remain separate work. Neither the signing-material
checker nor the local pre-commit hook grants a release approval or performs signing.

### Version and HAR consumer contracts

The hosted/version/HAR owner confirmed these implemented interfaces at `8e01d92`. They refine
what the owner must supply; they do not populate or approve the real records. The source must
first be integrated, and the relevant configuration-only capability must pass.

For `set-app-version`, the `--input` JSON has `schemaVersion: 1`, `tag`, and optional
`checkOnly`. Set `checkOnly: true` for the independent, non-mutating mapping check:

```powershell
node tools\release-cli.mjs set-app-version --input "$RelativeVersionCheckInput"
```

Both `tagVersionPolicy.versionNameMapping` and `versionCodeMapping` are **JSON-encoded strings**:
each describes either `capture` (a named regex group) or `values` (an object keyed by literal
tags). Natural-language descriptions and arithmetic formulas are not supported mapping inputs.
The owner supplies an anchored `tagPattern`; evaluation is bounded to one second, a 512-character
pattern and a 128-character tag. Version names use `x.y.z` with optional prerelease, not `+metadata`;
codes are positive canonical decimal/safe integers within `maximumVersionCode`.
`preReleasePolicy` must be `allow` or `reject`; `updateCorePackageVersion` is a boolean.
The mutating form is a separate authorized action after the preview. Its lock, per-file atomic
replacement and rollback are not a power-loss-atomic transaction across all manifests.

For the draft HAR client, these additional consumed fields are currently **absent** from the
unapproved `githubRelease` record, not defaulted or approved by the presence of source:

| Accountable role | Exact fields relative to `githubRelease` | Required decision / implementation boundary |
|---|---|---|
| GitHub Release owner | `idempotencyRule` | The implemented rule is exactly `reuse-identical-draft-v1`. Decide whether that behavior is acceptable and record dated `references`; other policies require engineering support, not a prose substitution. |
| Repository security/API owner | `provider.id`, `provider.apiVersion`, `provider.repository`, `provider.tokenVariable` | The implemented binding uses `github-rest-v1` and API version `2026-03-10`; approve the actual repository and credential variable **name**, never its value. The inventory's provider ID `github-rest-draft-har-v1` is not the record's `provider.id`. |
| GitHub API owner | `provider.maximumPages`, `maximumRequests`, `maximumRetries`, `retryDelayMs`, `requestTimeoutMs`, `maximumResponseBytes` | Explicit supported bounds: 1-20 pages, 1-100 requests, 0-3 retries, 0-5000 ms retry delay, 1-60000 ms request timeout, 1 byte-4 MiB response size. Retries are for GET only; ambiguous writes reconcile by listing rather than blindly repeating POST. |
| HAR build/package owner | `har.format`, `manifestPath`, `entryPointPath`, `maximumBytes`, `maximumEntries`, `maximumExpandedBytes`, `maximumEntryBytes` | Attest the actual packaged format, manifest and public entry point, with acquisition/extraction bounds. Do not infer HAR layout from source filenames or claim the archive was inspected merely because the module compiled. |

The authorized `release-har --input` JSON has `schemaVersion: 1`, `tag`, `tagObject`, `commit`,
`sourceFingerprint`, `artifactPath`, `artifactSha256`. `tagObject` and `commit` are 40 lowercase
hexadecimal characters; the two SHA-256 values are 64 lowercase characters. `artifactPath` is a
repository-relative portable `.har` path. The release owner supplies the actual local annotated
tag object and peeled commit and separately arranges the matching **preexisting remote tag**;
the client does not create or push tags. HEAD, working/tag production fingerprints and the
already-versioned manifests must agree before release/asset writes.

The client may create or reuse an identical draft and upload the matching HAR; it does not
publish, overwrite or delete releases/assets. It rechecks tag/commit identity and verifies actual
asset state, size and SHA-256. A missing/null provider digest or a conflicting draft fails closed.
The `reuse-identical-draft-v1` contract fixes the release title (`name`) to the requested tag,
alongside the draft/prerelease flags and source marker. A renamed or missing title is a conflict,
not permission to rename the draft or upload into it.
Retain the real `releaseId`, `assetId`, `draft`, `reusedRelease`, `uploaded`, and `identity` result
only after owner-authorized execution. This receipt is neither a storage approval nor an R12
AppGallery publication record.

## Integrated diagnostic and capture interfaces

The engineering owners confirmed the interfaces below. They are integration dependencies, not
scripts supplied by this documentation change: use them only after their source/tests are in the
reviewed checkout. A missing entry point or provider is an engineering blocker, not permission to
invent a shell runner. The [campaign guide](mysql-v1-evidence.md) and
[logging design](../logging/design.md) own the detailed execution/receipt/private-capture schemas.
The exact migration manifest/snapshot/backup key sets are declared in
`tools\verify-mysql-v1-migration.mjs`; examples in `tools\mysql-v1-verifier-test-fixtures.mjs`
are synthetic test builders, never substitute attestations or observed platform results.

| Entry point | Boundary and interpretation |
|---|---|
| `node tools\release-cli.mjs --inspect-code` | Read-only implementation inventory, not approval preflight. Returns `schemaVersion` and `operations[]` with `operation`, `module`, `capability`, `providerIds`, `implementationBlockers`; missing peer source/helper is itself a blocker. Does not read credentials/approval records or start an operation. |
| `node tools\mysql-v1-campaign.mjs --list-scenarios` | Read-only scenario inventory; not execution or proof that a default native runner exists. |
| `node tools\mysql-v1-campaign.mjs --preflight --phase functional` | Read-only admission diagnostic, with optional repeated `--run-id ID` selectors and `--root PATH`. `--phase logging` reports the additional native-HiLog blocker. No arguments also selects read-only preflight; blocked readiness exits nonzero. |
| `node tools\audit-mysql-v1-logs.mjs --input "$bundle" --manifest "$manifest" --expected "$expected"` | Offline audit of an explicitly supplied private FileSink bundle. Zero exit means `passed: true` within that supported scope, not full logging acceptance or authentic producer evidence. |
| `node tools\verify-mysql-v1-migration.mjs --input "$bundle" --manifest "$manifest" --expected "$expected"` | Offline validation of independently bound migration observations. The result does not execute a backup/restore/migration or verify the original binary backup bytes. |
| `node tools\check-mysql-v1-code-complete.mjs --offline-only --expected-commit "$commit" --output "$reportDir"` | Writes a separate fresh source-bound diagnostic report; `--offline-only` is always incomplete/nonzero, even when its offline checks pass. The full `npm run check:mysql-v1-code-complete` also needs native build/unit evidence and is not a documentation-only check, physical campaign or approval action. |

The install-only binding confirmed at `ba8f042` is
`createMysqlV1HdcInstallPorts({ root, procedureIds, runtime }, runProcess?)` in
`tools\mysql-v1-hdc-install.mjs`. The coordinator supplies non-secret `procedureIds` keys
`installProductionHap` and `installTestHap`, referencing the corresponding approved campaign
procedures. The device operator keeps the runtime values private: `executable`,
`executableSha256`, `deviceFixture`, `connectKey`, and `artifacts.hap` / `artifacts.testHap`
(absolute local binary paths). Do not commit or send a connect key or those private files.
Use only the fixed `MYSQL_V1_HDC_INSTALL_COMMANDS` templates with `MYSQL_V1_HDC`,
`MYSQL_V1_DEVICE_CONNECT_KEY`, `MYSQL_V1_PRODUCTION_HAP` / `MYSQL_V1_TEST_HAP`; no supplied shell
or extra arguments. The binding reads runtime after admission, checks the pinned executable and
HAP identities around invocation, and emits only a procedure receipt with `assertions: []`.
HDC help/exit status and an install receipt do not establish launch, Hypium execution or scenario
success. This partial binding does not remove `reviewed-default-runner` or `native-hilog-contract`.

For both private-bundle commands, the operator supplies an **absolute** `$bundle` directory and
relative `$manifest` / `$expected` JSON filenames within it. No fixture discovery, hardware access,
network call or canonical campaign mutation is implied. Do not send those private files to an
agent or commit them merely to run a verifier.

The capture coordinator independently constructs the common expected binding fields
`campaignId`, `runId`, `scenarioId`, `deviceFixture`, `sourceCommit`, `sourceFingerprint`,
`productionHapSha256`, `testHapSha256`, `attemptId`, `repetition`, `procedureId`,
`procedurePurpose`, `startedAtUtc`, `finishedAtUtc`; migration additionally binds
`destinationDeviceFixture` and `backupProcedureId`. Use the frozen campaign, approved procedures
and fresh attempt identity, not a copy of the manifest's assertions. The producer captures the
matching actual identities and UTC interval in its receipts.

The log producer owns the private manifest groups `binding`, `capture`, `files`, `canaries`:
complete main/engine active and rolled FileSink inventory, byte counts/digests, real no-loss and
quiescence observations, and actual synthetic-marker exercise anchors. Marker values stay private.
Native HiLog is not certified through an exported or reformatted FileSink copy.

The migration producer owns `binding`, `backupArtifact`, `sourceBefore`, `destinationBefore`,
`backup`, `destinationAfter` in its private manifest. Capture the seeded source, explicitly clean
destination, complete backup inventory and post-restore destination with independently observed
procedure times and artifact identity. Raw decoded profiles/settings and Asset Store alias/probe
inventories stay private. Missing/unavailable/error probes never mean `"absent"`. The successful
result's `observation` has the canonical nine-field acceptance shape; its summary explicitly has
`platformExecuted: false` and `archiveBytesVerified: false`. The actual platform operation,
backup bytes, capture authenticity and source/destination ownership need independent evidence.

Both verifiers return `{ passed, violations, binding, observation, summary }` and exit zero only
for `passed: true`; the log tool's `observation` is null. Only reviewed sanitized result fields
that also pass the canonical artifact checks may be committed. Private manifests/captures never
become campaign evidence automatically. The executor's candidate output likewise needs explicit
operator review/import and a matching stage gate.

The code-completeness report binds a fresh run/interval to the source commit, tree, tracked-input
digest and production fingerprint. Integrate final source **and documentation** before obtaining
the report for that checkout; later tracked-input changes invalidate it even when the production
fingerprint is unchanged. Full code completeness still does not resolve the human/external
certification states above.

## Non-mutating checks and execution order

The following commands run from the repository root and do not perform the owner actions above.
They are not approval writers, installers, signers, or publishers:

```powershell
npm run check:release-readiness
npm run check:mysql-v1-evidence
node tools\project-mysql-v1-evidence.mjs --check
```

For one release lane, add only its requirement to the release checker:

| Configuration-only gate | What it admits; what it does not prove |
|---|---|
| `node tools\check-release-readiness.mjs --require-hosted-ci-ready` | Hosted configuration; not a hosted run or permission to redistribute an archive. |
| `node tools\check-release-readiness.mjs --require-har-release-ready` | Hosted + tag/version + GitHub Release configuration; not signed-HAP or AGC readiness. |
| `node tools\check-release-readiness.mjs --require-signing-ready` | Primary signing configuration only; the operation also needs its exact enablement flag. |
| `node tools\check-release-readiness.mjs --require-fallback-ready` | Fallback configuration only; the observed approved trigger and signing flag are still necessary. |
| `node tools\check-release-readiness.mjs --require-appgallery-ready` | AppGallery configuration only; no previous publication receipt is required to admit the first publication. |

`tagVersionReady` is exposed separately by `releaseConfigurationReadiness()` for version
operations; it is not a sixth `--require-*` CLI flag. The generic check validates the policy
record without requiring unrelated signing/AGC approval; the operation's consumer also validates
its supported mapping/provider/input contract. A capability preflight does not validate future
archive bytes or demonstrate that all operation inputs have been supplied. Invoke only integrated, reviewed operation
entry points documented in [current design](design.md#dormant-implementation-and-operation-activation);
an import-safe declaration or a provider-required diagnostic is not an operational provider.

1. **Prepare independently.** Engineering owners finish and verify their offline code. In parallel,
   the human owners resolve toolchain/distribution, lab/dataset/procedure/storage, version/GitHub,
   primary/fallback signing, and AppGallery decisions. Do not postpone one lane's decisions until
   another lane publishes, or manufacture approvals to test offline code.
2. **Admit the lab before freezing.** While `campaign.status` is still `blocked`, collect genuine
   attestations and all eight procedures and run `npm run check:mysql-v1-lab-ready`. It is an exact
   pre-freeze gate, not a command to keep requiring after the status changes. The storage owner
   separately demonstrates real upload/resolve/download behavior.
3. **Freeze the candidate, then exercise hardware.** Record actual clean committed source,
   production fingerprint, release mode, SDK/API, all three stored binaries and attestations;
   explicitly transition to `frozen` and run `npm run check:mysql-v1-frozen`. Follow the campaign
   README's preflight and approved native procedures. No candidate output automatically approves
   fixtures or promotes the canonical campaign.
4. **Close functional behavior, then privacy.** Capture/review all non-logging release-blocking
   runs, including backup/migration and manual UI/accessibility checks. At `functional-executed`,
   `npm run check:mysql-v1-functional` requires those passes and still-blocked logging rows.
   Only after full logging-source support exists, audit actual complete private captures, review
   sanitized evidence, then at `executed` run `npm run check:mysql-v1-executed`. A FileSink-only
   pass must not advance this stage while native HiLog remains unsupported. Rebuild canonical
   projections only after reviewed campaign changes;
   `node tools\project-mysql-v1-evidence.mjs --check` is the non-mutating confirmation.
5. **Bind the release identity and sign.** The hosted/GitHub lane can collect its own approved
   spike/draft/HAR evidence independently. The version owner commits the approved mapping result
   and identifies an annotated release tag. Set `MYSQL_V1_TAG` only to that real tag. The signed
   source commit is its peeled commit and may differ from the unsigned campaign commit, but the
   production-source fingerprint must match. Run the applicable signing preflight, then the
   owner-authorized guarded operation with the exact flag. Use fallback only after its separately
   approved trigger is observed. Capture real signature verification and secure cleanup.
6. **Run signed smoke before publication.** Store the signed HAP and signature evidence, then
   install/launch/test the same signed bytes on every approved device, including tablet and 2in1.
   Populate `signedRuns` only with actual receipts. Run
   `node tools\check-mysql-v1-evidence.mjs --require-executed --require-signed-smoke` with the
   annotated `MYSQL_V1_TAG`. Approval or a signature check cannot substitute for this physical run.
7. **Publish once authorized; certify afterward.** Use the AppGallery configuration preflight,
   the passed executed/signed-smoke evidence, the reviewed provider binding and exact AGC flag.
   The owner observes `appGallery.successVerification`, then records the actual publication.
   Only afterward run the final commands below. Never require delivery-ready or an existing
   publication result as the first publisher's preflight.

The final record fields are not interchangeable with provider logs:

| Evidence owner | Existing campaign fields to populate after the action |
|---|---|
| Signing verifier and signed-device operator | Each `signedRuns[]` uses the existing run fields, `scenarioId: "signed-hap-smoke"`, `requirements: ["R9"]`, and `signedArtifact`: base binary metadata plus `releaseTag`, `sourceCommit`, `signatureVerification`. The latter records `mechanism`, `verifier`, `verdict`, `releaseTag`, `sourceCommit`, `observedAtUtc`, `evidenceStorageRecordId`, `evidence`. All passing smoke rows must reference identical signed HAP metadata. |
| AppGallery operator and independent publication reviewer | The one actual `publicationRuns[]` entry has `runId`, `scenarioId: "appgallery-publication"`, `requirements: ["R12"]`, `releaseBlocking: true`, `releaseTag`, `sourceCommit`, `signedArtifactSha256`, `destination`, `resultIdentifier`, `resultStatus`, `observedAtUtc`, `verdict`, `evidence`. Tag/commit/hash must match signed smoke; destination/status must match the approved contract. Do not create a placeholder pass. |

```powershell
# MYSQL_V1_TAG must already identify the real annotated release tag being certified.
node tools\check-mysql-v1-evidence.mjs --require-executed --require-signed-smoke --require-appgallery-publication
node tools\project-mysql-v1-evidence.mjs --check
npm run check:mysql-v1-delivery-ready
```

Final delivery requires all five configuration capabilities, delivery entry points both locally
and as non-empty regular blobs in the immutable annotated-tag commit, and strict executed,
signed-smoke and publication evidence. Independent primary/fallback admission does not exempt
either capability from this existing aggregate contract. These checks do not themselves operate a
hosted runner, authenticate raw capture provenance, or prove a GitHub asset upload occurred;
retain the relevant real owner/provider receipts too. Preparing this document completes none of
those actions.

## Provider facts: verified versus still unresolved

Read-only primary-source review on **2026-09-20** established only the following:

| Source | Verified scope | Not established |
|---|---|---|
| [GitHub Actions secrets](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets) | Except for `GITHUB_TOKEN`, secrets are not passed to a runner for a fork-triggered workflow. Base64 is encoding, not encryption. | This repository's access model, any secret value/name decision, or archive redistribution permission. |
| [GitHub releases API](https://docs.github.com/en/rest/releases/releases?apiVersion=2022-11-28) and [asset API](https://docs.github.com/en/rest/releases/assets?apiVersion=2022-11-28) | Draft listings depend on caller access; asset upload uses the returned `upload_url` and binary data. Duplicate-name upload is documented as 422, and the asset `digest` schema permits null. | Owner-approved same-tag/idempotency behavior, selected API-version binding, repository token permissions, or any actual release/asset. Missing remote digest is not a verified match. |
| [OpenHarmony hapsigner source README](https://raw.githubusercontent.com/openharmony/developtools_hapsigner/master/README.md) | Upstream describes `sign-app`, local/remote signing, JKS/P12 keystores, certificate chains and a signed profile. | This upstream source alone does not establish the exact Huawei SDK command/configuration or device entitlement. Do not copy example credentials or treat it as approval. |
| [Installed API-24 SDK schema and help](toolchain-evidence.md#read-only-installed-signing-reference-2026-09-20) | Local package metadata, signing material field names and the exact `verify-app -outCertChain` spelling were inspected read-only; local help also requires `-compatibleVersion` for HAP signing. The tool's hash is recorded separately from any CLT archive digest. | No real signing, certificate validity, app entitlement, device install, target-archive equivalence or provider approval. These facts support engineering a verified binding; they do not supply private material. |
| Huawei compatibility/acquisition guides in [toolchain evidence](toolchain-evidence.md#public-source-review) | The historical record and its original URLs are preserved. Current fetches did not expose usable document bodies; local installed-SDK evidence is separately identified above. | Fresh public confirmation of the historical version matrix, redistribution or archive/digest/layout. External terms need owner/provider verification; missing command/parser implementations remain engineering work. |
| [AppGallery Connect PublishAPI demo index](https://github.com/AppGalleryConnect/agc-restfulapi-demos/tree/master/publishapi) | The retrieved index identifies its code as partial API examples requiring application-specific parameters. | A complete HarmonyOS HAP publication contract, exact final publication status, remote digest/idempotency behavior and the registered application's authorization are not established by that index. API samples are not an approved operational HAP publisher. |

Repository requirements such as the annotated tag, exact campaign states, backup exclusions,
signed-HAP role and final publication fields are repository contracts. They are not statements
that Huawei or GitHub mandates those particular choices.
