# HarmonyOS CI Toolchain Evidence

| | |
|---|---|
| **Scope** | Evidence required before hosted HarmonyOS builds and Hypium tests are enabled |
| **Machine-readable record** | [`release/config/toolchain-evidence.json`](../../release/config/toolchain-evidence.json) |
| **Historical local evidence** | 2026-08-23; preserved without re-dating the record |
| **Handoff / public-source review** | 2026-09-20 |
| **Status** | Blocked on the archive distribution and hosted-runner inputs listed below |

## Recorded compatibility

The existing `officialCompatibility` record reports Command Line Tools `6.1.1.300`, HarmonyOS 6.1.1 Release SDK, compile SDK `6.1.1(24)`, Hvigor `6.24.4`, ohpm `6.1.2.285`, and bundled Node.js `18.20.1`, citing the following Huawei sources. It distinguishes the earlier `6.1.0.816` / API-23 set from the intended API-24 target. These are preserved **historical reported facts**, not a new verification of the selected archive or current provider policy. The repository tools now require a separate Node.js version of at least 22.19.0.

Original source references:

- [DevEco Studio 6.1.1 compatibility matrix](https://developer.huawei.com/consumer/cn/doc/harmonyos-releases/deveco-studio-new-features-611.md)
- [DevEco Studio 6.1.0 compatibility matrix](https://developer.huawei.com/consumer/cn/doc/harmonyos-releases/deveco-studio-new-features-610.md)
- [Command-line CI guide](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/ide-command-line-building-app.md)
- [Command Line Tools acquisition guide](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/ide-commandline-get.md)

The historical review attributed the download source and an integrity-check requirement to the acquisition guide. It did not establish an exact archive URL, SHA-256 or redistribution permission. The fresh read-only review below could not independently re-establish that Huawei guidance.

## Local verification

`localVerification` records a Windows installation with DevEco Studio `6.1.1.300`, SDK package `6.1.1.125` for API 24, Hvigor `6.24.4`, ohpm `6.1.2.285`, bundled Node.js `18.20.1`, and repository Node.js `22.19.0`. Its source revision is `d1849b3c800fa1bbf42d2b99c0c80e79024c1554` with the recorded working-tree qualification `uncommitted HarmonyOS CI foundation changes`. Do not relabel it as a clean build of today's checkout or of a release tag.

| Historical command | Recorded result |
|---|---|
| `ohpm install --all` in a clean archive of `d1849b3c800fa1bbf42d2b99c0c80e79024c1554` | Exit 0; root and `entry` dependencies installed |
| `npm run test:hvigor-runner` | Exit 0; 10 tests passed |
| `npm run test:ohos-runner` | Exit 0; 3 tests passed |
| `npm run build:core` | Exit 0; `orcasql_core\build\default\outputs\default\orcasql_core.har` created |
| `npm run build:entry` | Exit 0; `entry\build\default\outputs\default\entry-default-unsigned.hap` created |
| `npm run test:ohos` | Exit 0; `orcasql_core` and `entry` passed |
| `npm run check` | Exit 0; Node gate, HAR/HAP builds, and both module suites passed |

These results concern the local wrapper/installation, not extraction of the target Command Line Tools archive or a hosted run. The integration coordinator's later passing local full gate and unsigned release builds are also not hosted evidence; this documentation handoff does not rerun native builds or replace the historical machine record with that report.

In particular, `build:ohos-test` / `build:ohos-test:release` package a test HAP but do not run it on a device. `test:ohos` executes local unit suites, not physical UI, live DB/TLS, migration or marketplace behavior. An unsigned HAP is not signature-verification or device-install evidence.

### Read-only installed signing reference (2026-09-20)

This handoff independently read the installed SDK's metadata/schema, hashed its signer, and ran only `java --version` and `java -jar <installed-hap-sign-tool.jar> -h` (exit 0). No build, key generation, signing, account access or publication was performed.

All paths below are under the observed local `C:\Program Files\Huawei\DevEco Studio` installation, not paths verified inside a redistributable Command Line Tools archive:

| Local primary source | Observed fact and limit |
|---|---|
| `sdk\default\openharmony\toolchains\oh-uni-package.json` | `apiVersion: "24"`, package `version: "6.1.1.125"`. This identifies the local package only. |
| `tools\hvigor\hvigor-ohos-plugin\res\schemas\ohos-project-build-profile-schema.json`, lines 985-1063 | `signingConfigs[]` requires `name` and `material`; `type` allows `HarmonyOS` or `OpenHarmony`. Material requires `storeFile`, `storePassword`, `keyAlias`, `keyPassword`, `signAlg`, `profile`, `certpath`; the algorithm enum is `SHA256withECDSA`. These are field **names**, not permission to commit their secret values. |
| `sdk\default\openharmony\toolchains\lib\hap-sign-tool.jar`, read-only help | Documents `sign-app` and `verify-app`. HAP signing requires `-compatibleVersion`; verification spells the output option `-outCertChain` with capital `C`, plus `-inFile` and `-outProfile`. Upstream examples with a different spelling are not a substitute for this installed contract. |
| Same JAR, byte identity | 12,639,504 bytes; SHA-256 `2b35f5ae7c64ec24ef7a3deb129c22fe7c3acc265a3a9e0003bfecf9429776d7`. These local file pins are **not** `archiveSha256` for a CLT distribution. |
| `jbr\bin\java.exe --version` | OpenJDK `21.0.8`, JBR build `21.0.8+1-b1038.71`. No native build or signature was verified by this version query. |
| Same Java executable, byte identity | 35,192 bytes; SHA-256 `18b30ac290b754f8e9922eab965c1d86a539f6e795f993f1d3d0f7eaa86a22cb`, inspected without executing the file. This does not pin the complete JBR installation or establish a valid signature. |

These local facts inform the engineering command builders and private staging/cleanup. The committed SDK provider at `efd7beba` now composes the inspected tools, strict unsigned/signature classification, private staging and the supported missing-tool fallback check. Its non-secret input fields are mapped in the [SDK signing consumer contract](release-prerequisites.md#sdk-signing-consumer-contract). The source owner reported read-only checks of synthetic unsigned/corrupt inputs with the actual JBR/SDK, not a real signing run or successful verification of an actual signed release HAP. This handoff independently checked only the local metadata/schema/help and binary identities listed above; it did not invoke that provider.

The [implementation inventory](release-prerequisites.md#engineering-is-not-an-owner-attestation) keeps the remaining AGC binding work separate. The signing owner still approves the material/access policy and supplies genuine signature/device evidence through the existing [release prerequisite fields](release-prerequisites.md#release-and-provider-ownership). Neither an implementation inventory nor this read-only reference replaces that certification.

### Read-only installed signing reference (2026-12-17)

Local installed-toolchain observation on this Windows machine after upgrading DevEco Studio to `26.0.0.851` (build `261.23567.138.36.2600851`) at `C:\Program Files\Huawei\DevEco Studio`, while keeping `build-profile.json5` at `targetSdkVersion: "6.1.1(24)"` and `compatibleSdkVersion: "6.1.1(24)"`:

| Local primary source | Observed fact and limit |
|---|---|
| `sdk\default\openharmony\toolchains\oh-uni-package.json` | `apiVersion: "26"`, `platformVersion: "26.0.0"`, `releaseType: "Release"`, package `version: "26.0.0.105"`. This identifies the local package only. |
| `sdk\default\openharmony\toolchains\lib\hap-sign-tool.jar` | 12,660,750 bytes; SHA-256 `a434b6747e6c5d0b14e73837a46b39f4816ab25b42d1833d6f767bf867cf616d`. CLI flags (`sign-app`, `verify-app`, `verify-profile`) remain unchanged and still accept `-compatibleVersion 24`. These local file pins are **not** `archiveSha256` for a CLT distribution. |
| `jbr\bin\java.exe --version` | OpenJDK `25.0.2` (`2026-01-20`, `JBR-25.0.2+1-329.117-nomod`); 34,144 bytes; SHA-256 `6eb3d4bbd1cc7d292aafb8067889dd87195f19c9ab46da07c4bc83756177041b`. |
| Unsigned release APP (`npm run build:app:release`) | Embedded `module.json` reports `app.compileSdkVersion: "26.0.0.105"`, `app.minAPIVersion: 60101024`, `app.targetAPIVersion: 60101024`; `pack.info` reports `summary.modules[0].apiVersion: { compatible: 24, target: 24, releaseType: "Release" }`. |
| JBR `25.0.2` `@argfile` + `--disable-@files` probe | Executed `java.exe @<args>` with `--disable-@files -jar <hap-sign-tool.jar> -h` (exit 0). |
| Unsigned/corrupt classification via real `inspectSdkSignature()` | Verified against both synthetic unsigned APP and a `%TEMP%` copy of the real Hvigor-compiled unsigned Release APP (`build\outputs\default\OrcaSQL-default-unsigned.app`): `verify-app` exits 1 with `INFO` lines on `stdout` and `WARN`/`ERROR` lines on `stderr` matching the expected unsigned diagnostics (`state: "unsigned"`). Corrupt non-ZIP input failed with `RELEASE_SIGNATURE_INVALID`; tampered ZIP with a 32-byte gap before Central Directory failed with `RELEASE_UNSIGNED_LAYOUT_INVALID`. |
| Synthetic APP sign/verify round trip (`%TEMP%`, throwaway keys) | Signed a `%TEMP%` copy of the real Hvigor-compiled unsigned Release APP via `withCredentialFiles()` (verified Windows ACL) + `buildSdkSigningCommand()` (`-compatibleVersion 24`) using throwaway ephemeral ECDSA keystore/CA/leaf certificate and signed `release` / `app_gallery` `.p7b` Profile (`ohos.permission.FILE_ACCESS_PERSIST`): `sign-app` exited 0; `inspectAppArchive()` confirmed `compileSdkVersion: "26.0.0.105"`, `minAPIVersion`/`targetAPIVersion: 60101024`, and `apiVersion: { compatible: 24, target: 24 }`; `inspectSdkSignature()` returned `state: "signed"`, `verifier: "harmonyos-hap-sign-tool-26.0.0.105"`. This synthetic probe validates the pinned binaries and provider integration only; real release-key signing, AGC acceptance, and physical device installation remain separate. |

The active local APP build and signing pin (`release-prerequisites.json`, `build-app.mjs`, `app-release-artifact.mjs`, `check-release-readiness.mjs`, `invoke-local-app-release.ps1`, `release-credentials.mjs`, `sdk-signing-provider.mjs`) now targets this SDK `26.0.0.105` / API 26 and JBR `25.0.2` set while preserving API-24 target/compatible metadata (`60101024` / `24`). The historical `localVerification` record in `toolchain-evidence.json` and the 2026-09-20 / 2026-10-05 sections above are preserved without overwriting.

## Inspected Windows CLI candidate (2026-10-05)

The local `commandline-tools-windows-x64-6.1.1.418.zip` matches the SHA-256 copied from its row on the [official download page](https://developer.huawei.com/consumer/cn/download/command-line-tools-for-hmos). Reading the archive is not a hosted build or an approval to mirror the toolchain.

| Observed property | Value |
|---|---|
| Archive SHA-256 | `13338f9d313db76831a51be6ccbe4ba8c3340ea311431b3ca7fa4328d038c62f` |
| Archive / expanded bytes | `2600751070` / `7568546222` |
| ZIP entries | `102224`; ZIP64 end record and locator are present |
| CLI / Hvigor / ohpm | `6.1.1.418` / `6.24.5` / `6.1.2.285` |
| SDK | `6.1.1.125`, API 24 |
| HAP signing JAR | Matches the historical API-24 (`2026-09-20`) `2b35f5ae7c64ec24ef7a3deb129c22fe7c3acc265a3a9e0003bfecf9429776d7` pin |
| Java runtime | No `java.exe` or `java` executable was found in the archive |

The recorded browser download origin is Huawei's content CDN with a signed query string. Two local cookie-free GET probes returned HTTP 403, including a request with a browser-style User-Agent and the official site's Referer. This does not establish what a GitHub-hosted runner will observe. The signed query is not committed, and no browser cookies or account credentials are reused. An approved noninteractive acquisition route remains unresolved.

`hostedSetup` now records the inspected layout and conservative file-backed bounds for this candidate. `archive.downloadUrl` and `access.approvalReference` remain null, `access.redistributionApproved` remains false, and `hostedConfigurationReady` remains false. The manual `windows-2022` workflow can run its preflight, but it cannot download or execute this unapproved toolchain. It separately selects Temurin `21.0.8+9` for unsigned builds; that selection does not certify the separate signing provider or overwrite the earlier local Studio evidence.

### Local candidate build observation

On 2026-10-05, the checksum-matching archive was extracted to an isolated local directory and used for clean `assembleHar` and `assembleHap` release-mode builds. Both commands completed successfully; the HAP passed the unsigned-layout check and `build-profile.json5` retained an empty `signingConfigs` array. The run used the existing local JBR `21.0.8` and already-restored project dependencies, not a fresh hosted machine or the workflow's Temurin runtime.

Archive extraction and its first integrity pass took approximately 24 minutes on this Windows machine, with peak Node RSS below 400 MiB. Subsequent integrity checks reuse verified digests only while file identity, size, mode, link count, and modification/change times remain unchanged; changed metadata causes a new content hash. The archive and installed DevEco Studio were not modified. These observations establish local CLI compatibility, not hosted-download availability or publication readiness.

## Hosted owner handoff

The seven names below are the existing entries of `toolchain-evidence.json.unresolvedHostedInputs[]`. They are unresolved-input identifiers, **not seven value properties already present in that JSON document**. Record non-secret source/date and owner decisions in this existing evidence document and the implemented setup configuration described in [release design](design.md); do not invent approval-schema fields. Preserve `hostedConfigurationReady: false` until the actual approval and evidence exist.

| Unresolved input / accountable role | Decision and evidence required | Existing record relationship and lane |
|---|---|---|
| `redistributionPermission` / toolchain licensing or legal owner | Written, scoped permission for the chosen original-download or mirror route, including access/retention limits. Availability of a download page is not permission to mirror. Record a sanitized approval reference/date, not account details. | `unresolvedHostedInputs[]`; provenance in `officialCompatibility.sources` does not resolve licensing. Enables only the lawful hosted acquisition lane. |
| `archiveDownloadUrl` / toolchain distribution owner | Exact noninteractive, immutable HTTPS archive source and access method for the selected CLT/SDK set. Exclude signed/token-bearing URLs and private query parameters from committed records. Retain source provenance and acquisition date. | Same unresolved entry; compare versions with `officialCompatibility`. Source setup may be developed dormant, but must not guess an archive. |
| `archiveSha256` / build supply-chain owner | Independently obtained trusted digest for those exact archive bytes, not just a hash computed from an untrusted download. Compare `(Get-FileHash -Algorithm SHA256 -LiteralPath $ApprovedArchivePath).Hash.ToLowerInvariant()` with that trusted digest; retain source and comparison result. | Same unresolved entry; enables integrity validation before extraction/execution. Does not itself prove licensing or compatibility. |
| `hvigorwRelativePath` / toolchain/build owner | Inspect the selected archive safely and attest exact wrapper, Node, ohpm and SDK locations and their versions. Use the real archive layout, not local Studio paths or a guessed Linux/Windows suffix. | Same unresolved entry; `officialCompatibility.documentedArchiveDirectories` is historical guidance, not proof of this archive's layout. |
| `runnerOs` / CI administrator | Select the concrete hosted image/OS and approved isolation/network/access policy for the first bounded spike. After admission, retain the actual workflow/run identity, commit, image/tool versions, command exits, strict Hypium results and artifact digests. | Same unresolved entry; `localVerification.platform` is local-only. Configuration selection and demonstrated hosted behavior are separate results, neither being physical device execution. |
| `repositorySecretOrPublicAccess` / repository security administrator | Choose approved public access or named secret-based access and least-privilege scope. Supply only secret variable names/access policy, never values or a secret-bearing URL. Verify acquisition without leaking material to logs. | Same unresolved entry; unlocks only the chosen acquisition path, not signing or AppGallery credentials. |
| `forkPullRequestAccessModel` / CI and repository security owners | Define an explicit fork policy consistent with archive access: an authorized public path, or a documented skip/separate trusted validation path. Do not expose acquisition secrets to untrusted fork code. Retain actual workflow behavior for fork and trusted triggers. | Same unresolved entry and `forkPullRequestConstraint`; GitHub's general rule is verified below, but this repository's selected model and run evidence remain unresolved. |

The compatibility owner also rechecks `officialCompatibility.commandLineToolsVersion`, `sdkVersion`, `compileSdkVersion`, `hvigorVersion`, `ohpmVersion`, `bundledNodeVersion`, `supportedCommandLineOperatingSystems`, `documentedArchiveDirectories`, and `sources` against the actual approved distribution. The schema's historical `observedAt` and `localVerification` must not be overwritten with a future result. Capture a real hosted result with source/date and owner provenance, rather than reusing a local observation.

### Confirmed setup-consumer inputs

The hosted implementation owner confirmed the following setup contract. These are integration dependencies: the reviewed source/tests must be present before using the commands. The current `hostedSetup` object contains inspected candidate metadata, not a completed acquisition approval. The implemented consumer reads this named contract, not arbitrary top-level properties named after `unresolvedHostedInputs[]`.

After owner review, the consumer's non-secret configuration is under `toolchain-evidence.json.hostedSetup`:

| Accountable role | Exact fields relative to `hostedSetup` | Decision and proof |
|---|---|---|
| Distribution/legal and repository security owners | `schemaVersion`, `access.mode`, `access.redistributionApproved`, `access.approvalReference`, `access.forkPolicy` | Schema version `1`; select `preprovisioned-local` or `approved-public-url`. The permission flag and references must reflect actual scoped approval. Approve a concrete fork policy, not an assumption that secrets are available. |
| CI administrator | `runner.platform`, `runner.arch`, `runner.label`, `runner.approvalReference` | Supported platform values are `win32`, `linux`, `darwin`; architectures are `x64`, `arm64`. Select the real approved runner and retain its execution evidence separately. |
| Build/toolchain owner | `layout.hvigorw`, `layout.node`, `layout.ohpm`, `layout.sdk` | Exact safe archive-relative paths observed in the approved archive. The three tool paths must be distinct even without case, and Linux/macOS archives must preserve their executable bits. A successful local Studio lookup is not this layout evidence. |
| Supply-chain and build owners | `archive.sha256`, `archive.format`, optional `archive.storage`, `archive.maximumBytes`, `archive.maximumEntries`, `archive.maximumExpandedBytes`, `archive.maximumEntryBytes` | Trusted archive digest and explicit limits. `storage: "file-backed-zip-v1"` selects streamed ZIP/ZIP64 processing; omitting it retains the existing bounded in-memory ZIP/TAR/gzip path. |
| Public-distribution/network owner, public mode only | `archive.downloadUrl`, `archive.requestTimeoutMs` | Approved exact public HTTPS URL and bounded timeout. The implemented route does not accept authentication, redirects, query strings or signed URLs. An inaccessible or unsupported source is not fixed by marking it approved. |

The invocation input is a separate non-secret, repository-relative JSON file named by `--input`. Its exact fields are `schemaVersion: 1`, `archivePath` (repository-relative staged file for local mode only), `downloadPath` (exclusive repository-relative staging file for public file-backed downloads), `destination` (repository-relative, exclusive new directory), optional `hvigorArgs`, and `commandTimeoutMs` / `maximumOutputBytes` required when running Hvigor arguments. The owner selects those paths; do not commit a private absolute staging path or an archive-access secret.

```powershell
# Read-only inventory, after the source integration; no acquisition or build.
node tools\release\release-cli.mjs --inspect-code

# Owner-authorized setup entry point only; NOT a documentation verification command.
node tools\release\release-cli.mjs setup-harmonyos --input "$RelativeInput"
```

Optional `--` arguments forward the approved Hvigor argument array. A build runs in the same guarded operation with the resolved toolchain environment; this does not claim persistent `GITHUB_ENV` wiring or a toolchain cache. Do not supply arguments in both `input.hvigorArgs` and after `--`; the CLI rejects that ambiguity. `--require-hosted-ci-ready` checks configuration admission and `--inspect-code` inventories source bindings; neither checks a future archive or certifies an actual setup. The setup operation validates its own consumed input contract.

The inspector identifies `local-approved-archive-v1` and `approved-public-https-archive-v1` as implemented setup providers. Local mode starts with already staged bytes: acquisition and authorized staging are still a separate responsibility. Public mode performs a bounded exact HTTPS GET and verifies SHA-256 before extraction. Neither provider ID certifies the chosen Huawei archive, compatibility or a hosted run. The original in-memory path retains its 512-MiB/non-ZIP64 limits. File-backed ZIP contracts permit up to 4 GiB compressed, 12 GiB expanded, 150,000 entries and 512 MiB per member, with stricter per-archive settings. This path uses bounded download chunks and streams members to disk, checks CRC32 and file identities, and rejects links, traversal and case-colliding names. A private/redirecting download route remains unsupported; larger bounds do not grant acquisition permission.

### Verification and ordering

Owner decisions about archive access/layout and runner isolation can proceed in parallel with the lab, version, signing and AppGallery decisions in [release prerequisites](release-prerequisites.md). No physical campaign or post-publication receipt is necessary to **prepare** hosted source.

1. The distribution/security owners resolve the source, permission and access choices; the supply-chain owner verifies the exact digest before the build owner inspects or runs the archive. No downloaded software is executed by this documentation handoff.
2. The owners review the actual non-secret source/digest/layout/runner/access inputs and approve the complete configuration for the **first** bounded spike. `hostedConfigurationReady` is configuration-only admission, not a field asserting that the spike has already succeeded. It must not be set because a dormant workflow, local pass or synthetic setup test exists.
3. After that admission, the build/CI owner executes and records a real clean-checkout hosted spike: dependency restore, both unit suites, HAR/HAP/test-HAP compilation, and artifact identity capture. Use the integrated setup/build interfaces in [release design](design.md) and [contributing](../contributing.md), not invented installation commands. A setup using an already staged local archive does not demonstrate its acquisition/provisioning path on a hosted runner. The historical `ohpm install --all` is not a hosted restore result.
4. Retain the actual sanitized run/evidence reference. Configuration permission and runtime success stay distinct: failure or missing results must not be represented as hosted execution evidence even if the configuration preflight passed. No previous successful hosted run or publication receipt is required to admit the first approved spike.
5. Use the non-mutating configuration checks below to verify admission. Their success does not independently observe a runner, establish redistribution rights, or approve a different source/digest/OS.

```powershell
npm run check:release-readiness
node tools\release\check-release-readiness.mjs --require-hosted-ci-ready
```

The first command may succeed while safely blocked. The second remains nonzero until the hosted lane is approved. Signing, fallback and AppGallery approvals are independent and must not be required for this hosted-only preflight. Final delivery closure is a later check, not a prerequisite for the first hosted build.

Dormant, fail-closed setup/action/workflow source and offline fixtures may exist before these external approvals. Their exact implemented interfaces and remaining provider bindings belong in [current release design](design.md); source admission does not certify the archive or runner.

## Public-source review

The following are results of read-only retrieval on **2026-09-20**, not owner approvals:

| Primary source | Retrieval result and permissible conclusion |
|---|---|
| Original Huawei 6.1.1 matrix and acquisition `.md` links above | HTTP 404. This reread cannot freshly confirm the historical matrix or acquisition terms. |
| [Huawei 6.1.1 matrix](https://developer.huawei.com/consumer/cn/doc/harmonyos-releases/deveco-studio-new-features-611), [acquisition guide](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/ide-commandline-get), and [CI guide](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/ide-command-line-building-app) without `.md` | Only the document-centre shell was readable, not the guide body. An authorized owner must verify current text and exact distribution terms; absence of readable text is not permission or incompatibility evidence. |
| [GitHub: using secrets in Actions](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets) | Readable primary documentation confirms that, except for `GITHUB_TOKEN`, secrets are not passed to the runner for a fork-triggered workflow. It does not choose this repository's fork/access policy or establish permissions for a specific token. |

No current Huawei redistribution license, archive URL/digest/layout, hosted image choice or hosted run has been supplied by this review. Keep them unresolved until independently evidenced.
