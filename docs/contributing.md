# Contributing to OrcaSQL Workbench

| | |
|---|---|
| **Audience** | Anyone changing code or documentation in this repository |
| **Companion docs** | [`architecture.md`](architecture.md) · [`roadmap.md`](roadmap.md) · [`README.md`](README.md) |
| **Last updated** | 2026-12-17 |

---

## 1. Prerequisites

| Tool | Version | Why |
|---|---|---|
| **DevEco Studio** | **6.1.1.300** with HarmonyOS SDK **API 24 / 6.1.1** | Supplies the locally verified Hvigor, ArkTS compiler, and SDK. Hosted toolchain distribution remains [roadmap R3](roadmap.md#r3). |
| **Node.js** | **≥ 22.19.0** | Runs repository tooling, including the native incremental CRC32 used for streamed toolchain extraction. |
| **Chromium** | Installed by the locked Playwright development dependency | Runs the SQL editor browser regressions in the standard local and CI gate. |

The repository tooling runs on Node; the SQL editor browser tests also launch Chromium. Everything that compiles ArkTS needs DevEco Studio or an equivalent Command Line Tools installation. The historical verified local set in `localVerification` is DevEco Studio `6.1.1.300`, SDK `6.1.1(24)`, Hvigor `6.24.4`, ohpm `6.1.2.285`, and bundled Node.js `18.20.1`; the current local APP release and signing pin uses installed DevEco Studio `26.0.0.851` (SDK `26.0.0.105` / API 26, JBR `25.0.2`) while keeping `build-profile.json5` compatible/target SDK at `6.1.1(24)`. See [`release/toolchain-evidence.md`](release/toolchain-evidence.md).

`tools/harmonyos/run-hvigor.mjs` resolves the executable from an explicit `--hvigorw` argument, then `HARMONYOS_HVIGORW`, then `DEVECO_HOME`. On Windows, `DEVECO_HOME` defaults to `C:\Program Files\Huawei\DevEco Studio`. Set `DEVECO_SDK_HOME` when the SDK is outside that installation.

Before running the local gate, restore the locked root tooling, editor dependencies, and browser:

```powershell
npm ci --ignore-scripts
npm ci --prefix tools\sql-editor-web
npm --prefix tools\sql-editor-web run install:browser
```

Linux CI also passes `-- --with-deps` to `install:browser` to install Chromium's system dependencies. Browser installation is an explicit setup step; tests fail rather than skip when the browser is unavailable. Playwright is a development dependency and is not bundled into the HAP.

---

## 2. Repository layout

| Path | What it is |
|---|---|
| `entry/` | The ArkUI application (HAP) — shell, connections, object browser, SQL editor |
| `libs/` | Immutable external ArkDB driver HAR |
| `tools/` | Node and PowerShell tooling, grouped by responsibility below |
| `docs/` | Architecture, roadmap, and feature-area design documents |
| `release/` | Operational configuration, machine contracts, schemas, and sanitized release evidence |

Driver implementation and tests live in [ArkDB](https://github.com/OrcaSQL-Workbench/ArkDB). Workbench consumes only its pinned public `@arkdb/mysql` interface. See [`architecture.md` §4.4](architecture.md#44-reusability--distribution-portability-contract).

Keep design notes and developer documentation in `docs/`, including their supporting illustrations. Use the [release data layout](README.md#documentation-structure) for machine records, not companion JSON copies under `docs/`. The [campaign guide](release/mysql-v1-evidence.md) identifies the single canonical campaign, generated machine projections, and prose projections.

### Tooling responsibilities

| Directory | Owns |
|---|---|
| `tools/branches/` | Trusted branch policy, fixed-candidate promotion, and their GitHub workflow adapters |
| `tools/checks/` | Architecture, localization, theme, signing-material, and native test-registration checks |
| `tools/evidence/` | MySQL v1 campaign execution, evidence validation/projection, offline verifiers, and the code-completeness gate |
| `tools/harmonyos/` | Shared Hvigor process wrapper and strict Hypium test runner |
| `tools/release/` | Version preparation, toolchain acquisition, package builds, signing, publication, and release-readiness policy |
| `tools/resources/` | Privacy-policy synchronization/generation and store-icon export |
| `tools/shared/` | Shared filesystem, JSON/archive handling, and production-source fingerprints |
| `tools/test-fixtures/` | Synthetic records and artifacts for Node regression suites; these are not release approvals or executed device evidence |
| `tools/sql-editor-web/` | Independent npm package for the CodeMirror bundle and its unit/browser tests |

Keep each `.test.mjs` beside its implementation; standalone check suites stay with the responsibility they check. Share synthetic fixture builders through `test-fixtures/`, not through production entry points.

The root `package.json` commands remain the interface for development and CI. Direct script paths, relative imports, and exact release-tool inventories follow the directories above. Moving a tool does not activate its guarded operation or supply missing release evidence.

### Generated and vendored — never hand-edit

- `entry/src/main/resources/rawfile/editor/` — the CodeMirror 6 bundle, generated by `npm --prefix tools/sql-editor-web run build` from `tools/sql-editor-web/src/`
- `build/`, `oh_modules/`, `.preview/`, `**/BuildProfile.ets`, `oh-package-lock.json5`

If you need to change the editor, change the TypeScript source and rebuild the bundle; `npm run check:sql-editor` fails if the committed bundle does not match its source.

---

## 3. Build

```powershell
# Restore native dependencies, including the pinned driver HAR
& "C:\Program Files\Huawei\DevEco Studio\tools\ohpm\bin\ohpm.bat" install --all

# Verify the distributed driver; do not rebuild it
npm run check:arkdb-driver

# Full application HAP
npm run build:entry
```

The archive is `libs/arkdb-mysql-1.1.0.har`; `release/config/arkdb-driver.json` records its official download URL, upstream source commit, size and SHA-256. Native build commands verify the pin and package identity before compiling. There is no source-driver fallback.

For a driver upgrade, download the HAR, checksum and manifest from the same ArkDB release, verify their identities, and update the archive, pin and `entry/oh-package.json5` together. Update the exact HAR artifact path in the unsigned workflow and its policy guard, then restore with OHPM and run `npm run check`. Keep driver implementation fixes and reusable interface changes upstream. The source fingerprint includes the HAR and pin; new files must be staged for that check. Device/live-server acceptance remains separate.

### Application and store icons

Keep the AppScope and entry foreground/background PNG pairs synchronized. After changing those resources, regenerate the flattened store artwork and run its toolchain-free check:

```powershell
npm run export:appgallery-icon
npm run check:appgallery-icon
```

The export is `docs/ui/assets/orcasql-workbench-appgallery.png`, a 1024 × 1024 RGB PNG on the solid `#103A5C` application background. Upload that file manually when replacing the AGC submission icon; do not upload the intentionally transparent `foreground.png`. The export command neither modifies the app's layered/startup resources nor contacts AGC. See [application identity](ui/design.md#11-application-identity) for resource roles, reference checks, and the distinction between local verification and marketplace review.

### Privacy policy synchronization

Edit policy wording only in `privacy/policy-zh-Hans.json` in `OrcaSQL-Workbench/orcasql-workbench.github.io`, not the bundled TXT, generated `PrivacyPolicy.ets` metadata region or `PrivacyPolicyFixture.ets`. The website produces `site/privacy/manifest.json`, `site/privacy/policy-zh-Hans.txt` and immutable revision archives. The app records the exact imported source commit and manifest in `release/config/privacy-policy-source.json`.

```powershell
# Import and verify the published website revision; no Git commits, pushes or PRs
npm run sync:privacy-policy

# Check the bundled snapshot and derived metadata/fixtures without network access
npm run check:privacy-policy

# Repair generated metadata/fixtures from the already imported snapshot
npm run generate:privacy-policy

# Require a real published source pin before distributing a package
npm run check:privacy-policy -- --require-published
```

`sync:privacy-policy` resolves website `main` to one immutable commit, downloads both exports at that commit and compares them with the published archived revision before replacing any app file. Missing/unpublished exports, invalid UTF-8, unsupported manifests, oversized responses and digest mismatches fail visibly. It does not scrape HTML or execute code from the website repository. Exports allow up to 65,536 UTF-8 text bytes, 2–64 headings of at most 200 UTF-16 code units each, and a 32,768-byte wire manifest. The stored source snapshot has a separate 65,536-byte bound to accommodate its provenance fields and nested JSON indentation without widening the wire limit. Unrelated website changes do not move an existing policy pin or generate a needless update. Both the resource and generated native test vectors use the complete LF-normalized text without trimming. A changed text fingerprint keeps the existing explicit re-consent behavior.

`.github/workflows/privacy-policy-sync.yml` checks daily at 02:41 UTC and supports manual dispatch from `master`. It checks policy/consent behavior and runs the PR action targeting `master`, limited to the four generated snapshot files on `automation/privacy-policy-sync`. The action runs even on unchanged imports so obsolete sync PRs can close instead of retaining superseded wording. Reserve that branch for automation; edit wording upstream and use separate branches for code changes. It never merges, signs, builds or publishes a package.

One-time operator setup: publish the website's generated exports and configure the repository secret `PRIVACY_POLICY_SYNC_TOKEN` with contents/pull-requests write access limited to `ShawnXxy/OrcaSQLWorkbench`. Use a dedicated fine-grained PAT and rotate it before its configured expiry; this workflow does not mint GitHub App installation tokens. No credential or permission is created by the tooling. A missing writer token fails with a setup error instead of pretending PR synchronization succeeded. The dedicated credential is needed for the existing `pull_request_target` branch-policy workflow to receive the automation's PR events; GitHub documents [token-trigger behavior](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow). Review/merge remains a human decision.

For coordinated unpublished website changes, preview its generated exports locally:

```powershell
node tools\resources\sync-privacy-policy.mjs --local-site C:\path\to\website
```

This explicitly records `sourceCommit: null`. Offline development checks accept the content-pinned preview, but `--require-published` rejects it. After the website changes are committed, pushed and successfully deployed by an authorized operator, the normal sync command replaces the preview with an actual source pin. Installed apps remain offline: this workflow updates future packages only. Legal compliance, marketplace configuration and target-device acceptance remain separate checks.

### Manual unsigned CI

`.github/workflows/build.yml` accepts only manual dispatch from `master` on `windows-2022`. It checks hosted-toolchain readiness before acquisition and does not reference a GitHub Environment, signing Secrets, or AGC credentials. While acquisition is unapproved, the workflow stops at that preflight rather than creating an unsigned-success artifact.

Once the toolchain contract is approved, `npm run build:unsigned-ci` uses `release/config/hosted-build-input.json` to restore OHPM dependencies and clean-build an unsigned release HAP. It verifies and copies the pinned ArkDB HAR without rebuilding it, then checks the source commit/fingerprint and package structures before writing `build/ci-unsigned/manifest.json`. Only the imported HAR, unsigned HAP and manifest are selected for artifact upload. This does not create a signed `.app`, run device tests, or publish an application. Failed restore/build/artifact steps remove the unchanged toolchain and owned output. Existing output directories and modified toolchain files are preserved rather than deleted.

The workflow separately provisions Temurin `21.0.8+9`; the CLI archive contains no Java runtime. This unsigned Java choice does not change the existing SDK signing provider's runtime contract. See [toolchain evidence](release/toolchain-evidence.md#inspected-windows-cli-candidate-2026-10-05) for the inspected archive and the unresolved automatic-download requirement.

The setup composite separately names `release/config/hosted-setup-input.json`, an operator-supplied setup input that is not committed. It is not an alias for the tracked unsigned-build input above. Workbench HAR publication is retired; the old dormant template is not an ArkDB release route.

> **Use the real compiler, not just the editor.** The VS Code / DevEco language service misses several ArkTS restrictions that Hvigor rejects. A change that looks clean in the editor can still fail the build.

### Private signing configuration

Keep `build-profile.json5` tracked with an empty `signingConfigs` array. Normal builds and unit tests do not need release credentials. Device/emulator installation uses its appropriate signing configuration separately; an unsigned build is not an installable or publishable release.

Before removing an IDE-generated signing entry, copy the complete local configuration to `build-profile.private.json5` outside the repository and verify the copy. Keep that backup and the keystore under restricted local access. The ignored filename is a safeguard against accidental copies, not an automatic Hvigor configuration input. Do not restore it over the tracked file for routine builds.

Run `npm run setup:signing-hook` once per clone to install the local pre-commit check. The installer explicitly sets executable permissions rather than relying on the process umask. The installer preserves existing hooks and refuses a configured `core.hooksPath`; in those cases, add `npm run check:signing-secrets -- --staged` to the existing hook instead. The hook examines Git's index, not a newer unstaged replacement. It can be bypassed like other local hooks.

After a tooling-directory migration, update any previously installed direct-path hook to that npm command; the installer does not overwrite an existing hook.

`npm run check:signing-secrets` inspects tracked and non-ignored working files. It rejects signing material files, private build-profile backups, and signing entries or credential fields in build profiles without printing their values. Build-profile inspection rejects duplicate JSON5 keys and checks decoded property names, including escaped names and line continuations. Invalid UTF-8 in Git path output stops the check instead of replacing bytes and skipping a file. The separate `signing-secrets.yml` workflow runs on every push and pull request, including changes outside the editor workflow's path filters. These checks cover signing configuration, not arbitrary secrets or Git history; a CI failure cannot undo a secret that was already pushed.

Release signing uses the existing guarded SDK provider with secrets supplied only to the signing operation. The planned GitHub Environment secret names and remaining setup are documented in [release prerequisites](release/release-prerequisites.md#github-environment-signing-material). No private signing configuration is automatically read during local builds.

### Local APP release with manual AGC upload

This route uses the installed Windows DevEco Studio `26.0.0.851` with SDK `26.0.0.105` / API 26 and JBR `25.0.2`, while keeping `build-profile.json5` compatible/target SDK at `6.1.1(24)` (API 24). It does not download the hosted CLI, use the unsigned CI workflow, or upload to AGC. Node `>=22.19.0` and PowerShell `>=7.2` (`pwsh`) must be available.

The shared policy now records `dev.orcas.orcasql`, vendor `Orcas`, and the first preview `0.1.0` / versionCode `1000001`. The `vendor` field does not change the AGC account's developer display name. `@arkdb/mysql` is independently versioned upstream and currently pinned at `1.1.0`; application version preparation does not upgrade the driver. Each new release needs an explicit increasing versionCode mapping; stable versions do not reset the counter. Hosted acquisition, GitHub Release and AGC publication remain unapproved.

Before running the release command, select a reviewed, clean, committed checkout. The owner must create the corresponding **annotated** tag (`v0.1.0` for this preview) at that commit. The command does not commit, tag, switch branches, or guess a release identity. Uncommitted work, a lightweight/moved tag, or a manifest version that differs from the approved mapping stops the build.

Inspect the non-secret prerequisites:

```powershell
npm run check:signing-secrets
npm run check:release-readiness -- --require-app-build-ready --require-signing-ready
npm run release:set-version -- --input .release-output/version-check.json
```

The last command is optional; its operator-created, non-secret input is `{"schemaVersion":1,"tag":"v0.1.0","checkOnly":true}`. It checks the mapping without changing files or creating the tag.

Keep the existing release `.p12`, `.cer` certificate chain, and `.p7b` Profile outside the repository. Containment uses relative paths, including filesystem-root and UNC-root checkouts; adding a trailing separator does not make a repository-contained signing file external. Supply their actual paths and key alias in your own terminal; the paths below are examples, not directories created by the command:

```powershell
npm run release:app:local -- `
  -Tag v0.1.0 `
  -KeyStorePath 'C:\PrivateSigning\orcasql-release.p12' `
  -CertificatePath 'C:\PrivateSigning\orcasql-release.cer' `
  -ProfilePath 'C:\PrivateSigning\orcasql-release.p7b' `
  -KeyAlias 'your-existing-key-alias'
```

`-DevEcoHome` defaults to `C:\Program Files\Huawei\DevEco Studio`; override it for another installation. `-NodePath` and `-GitPath` can explicitly select the host executables. The selected Git executable is also used for working-tree and commit fingerprints, so `-GitPath` does not depend on finding another Git installation on `PATH`. Canonical installed build tools may have multiple hard links, as observed for a local Git installation; no manual copy or replacement is needed. Symbolic links, redirected tool paths and non-file tools remain rejected. This does not relax the single-link checks on release metadata, APP artifacts or private signing workspaces. The shared Windows batch runner supplies `OS=Windows_NT` in its child environment so the installed OHPM launcher enables its required delayed expansion, even with a constrained release environment. The caller's environment is not changed. The launcher builds before prompting for the two original passwords with masked input. Do not pass passwords as arguments or paste them into chat. The IDE backup's encrypted password representation is not an original password. The release Profile must have `type: release` and `app-distribution-type: app_gallery`, a currently valid lifetime, and matching bundle and distribution certificate. The SDK's verified `content` is checked before signing and again in the signed APP; an alternate or missing distribution channel is not accepted.

The current APP also declares `ohos.permission.FILE_ACCESS_PERSIST` for retained access to user-selected TLS files. Its release Profile must include that exact permission in `acls.allowed-acls`; the signer checks the actual packaged declarations before signing and again against the embedded Profile. Missing grants stop the operation with an explicit Profile-permission diagnostic, without displaying credentials. Huawei's [restricted-permission guidance](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/restricted-permissions) states that API 12+ local debugging can declare this normal-level permission directly, but marketplace distribution still requires the [ACL application procedure](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/declare-permissions-in-acl). `ohos.permission.INTERNET` is an ordinary system-granted declaration, not this ACL check.

If AGC reports package/Profile permission mismatch (7014), request the required permission when creating the application's release Profile, download the newly issued `.p7b`, and sign a new APP using that Profile and the matching existing certificate/keystore. Changing the AGC application alone does not update a Profile already embedded in an APP. Preserve the rejected package and manifest; use a new output directory or move the prior local attempt aside explicitly before rerunning the launcher. Do not edit the signed Profile or remove the application's required permission to make the check pass. This local check covers the current retained-file ACL, not every possible marketplace permission or AGC acceptance.

The local adapter supports signing files up to 22,500 bytes each, so their Base64 values fit its Windows environment handoff bound. The existing SDK argument-file binding accepts printable-ASCII passwords up to 4,096 characters. Unsupported inputs fail; the command does not truncate them or change the keystore. The five existing `HARMONYOS_*` names are used only in the signing child. The parent environment and tracked build profile stay unchanged.

Outputs are under `.release-output\v0.1.0\`:

| Directory | Contents |
|---|---|
| `unsigned` | `OrcaSQL-0.1.0-unsigned.app` plus a source/version-bound `manifest.json` with `signature: null` |
| `signed` | `OrcaSQL-0.1.0.app` plus its digest, source identity, version and verified certificate/Profile manifest |
| `..\requests` | Non-secret per-invocation JSON inputs; their open handles remove them on disposal |
| `..\signing-temp` | Per-operation `orcasql-signing-*` private workspaces; original signing bytes, password files and SDK inputs are materialized here only during signing/verification, then removed |

Within each private APP workspace, the temporary unsigned copy uses the delivery filename with `.temp` before `.app`, for example `OrcaSQL-0.1.0.temp.app`. The temporary signed output uses the exact delivery filename, `OrcaSQL-0.1.0.app`; it is verified before being retained under `signed`. The original file under `unsigned` is unchanged. Staged inspection uses the temporary file's actual basename while retaining the original byte-length and SHA-256 checks. HAP staging retains its existing `input.hap` / `signed.hap` names.

Developers keep supplying the original external file paths, including OneDrive Cloud Files placeholders; no manual copy or path migration is needed. Only documented Cloud Files reparse tags are permitted for these source inputs. Symbolic links, junctions, other reparse points and repository-contained source signing files remain rejected. The launcher checks that `.release-output/signing-temp/` is ignored by Git and contains no tracked files before reading signing bytes or asking for passwords. Linked output or temporary parents are rejected before child directories are created. Each temporary workspace is created exclusively with verified owner-only access; the shared signer writes ordinary private files from the original bytes rather than preserving cloud-file attributes. Original files are not changed. Temporary workspaces are removed after successful signing or handled failures; password cancellation creates no credential workspace. The empty `signing-temp` parent may remain. Never force-add this ignored directory to Git.

This ignored output root is outside Hvigor's `build` tree so a subsequent `clean` does not remove retained release packages. Existing output directories are never overwritten. Direct APP signing requests must also use a new subdirectory beneath `.release-output/`; the shared signing operation enforces this requirement, not just the local launcher. After a failed or interrupted attempt, inspect and move any previous attempt's output aside before repeating the command; do not delete uncertain signing material to manufacture a clean run. Private signing workspaces use the existing restricted-ACL cleanup path. Forced OS termination can leave material requiring operator inspection. If the launcher reports that private signing files may remain, inspect the `orcasql-signing-*` workspaces under `.release-output\signing-temp\` before retrying; an ordinary build failure and an unconfirmed credential cleanup are different outcomes. The launcher drains stdout and stderr in bounded chunks, retaining at most 1,048,576 UTF-16 code units per channel. Exceeding either limit stops the owned child process tree and reports that private cleanup may require inspection; it does not echo the oversized child output.

For a no-secret development package only, `npm run build:app:release` invokes Hvigor directly. Its unsigned `.app` is **not** the verified signed delivery above. `release:app:build` is the guarded, non-interactive build operation used by the local launcher and reusable by CI with a non-secret `--input` record.

Upload only the verified signed `.app` manually in AGC and complete the chosen test/release track's requirements. A local signature or upload response does not establish device acceptance, review approval or marketplace publication. The shared manifest deliberately keeps `published: false`; no automated upload is called.

---

## 4. Checks and tests

| Command | What it does | Needs HarmonyOS toolchain? |
|---|---|---|
| `npm run check` | **The full local gate.** Runs the Node gate, HAR/production-HAP/test-HAP builds, and both Hypium suites. | Yes |
| `npm run check:sql-editor` | **The fast CI gate.** Runs the toolchain-free checks below. | No |
| `npm run test:localization` | Resource/locale parity, preserved native presentation, offline privacy-policy fingerprint, and first-launch admission wiring regressions | No |
| `npm run check:privacy-policy` | Offline generated policy/manifest/fixture consistency and synchronization regressions; included in the fast gate; add `-- --require-published` to reject unpublished previews | No |
| `npm run sync:privacy-policy` | Downloads an immutable website revision, verifies the deployed archive and updates the local snapshot; no Git or publication writes | No |
| `npm run test:branch-workflow` | Offline routing, fixed-candidate, workflow-shape, and guarded promotion regressions; no remote writes | No |
| `npm run test:release-versioning` | Conventional Commit planning, shared version rendering, durable cross-lane codes, trusted version-only PRs and retry/recursion fixtures; included in the fast gate | No |
| `npm run check:branch-policy` | Workflow-only read-only policy check from the pinned `master` workflow commit; accepts only trusted `pull_request_target` context and a clean checkout; promotion PRs also require Git objects and workflow-run proof | No |
| `npm run promote:branch -- --check` / `--create` | Guarded manual-workflow entry point; checks inputs or creates only a frozen branch and PR after activation and candidate validation; see §9 | No |
| `npm run check:mysql-v1-evidence` | Runs the canonical evidence/projection/fingerprint suites, validates the current campaign, and checks generated projections; included in the fast CI gate | No |
| `npm run check:connector-evidence` | Validates the repository evidence package for C4/C5/C9/C10 — document shape, blocked-row scaffolding, artifact path/SHA-256 rules, and privacy constraints | No |
| `npm run check:editor-evidence` | Validates the S3 device matrix — required scenarios, blocked-row shape, repetitions, artifact path/SHA-256 rules, and privacy constraints | No |
| `npm run test:release-tools` | Serial policy/delivery, setup/archive, version/HAR, SDK-signing/fallback, and publication-orchestration fixtures; no real signing or publication | No |
| `npm run test:toolchain-zip` | File-backed ZIP64, path, size, CRC32, download, timeout, and cleanup fixtures; no downloaded executable runs | No |
| `npm run release:app:build -- --input PATH` | Guarded local unsigned APP build, annotated source identity and manifest; no signing secrets | Yes |
| `npm run release:app:local -- -Tag TAG ...` | PowerShell local build, masked credential input and shared APP signing; manual AGC upload remains separate | Yes |
| `npm run build:app:release` | Development-only unsigned release APP through the installed Hvigor wrapper; no release tag or signature receipt | Yes |
| `npm run build:unsigned-ci` | Approved toolchain setup, dependency restore, unsigned HAR/HAP build, and artifact manifest; fails while hosted prerequisites remain unapproved | Yes |
| `npm run test:mysql-v1-campaign` | Campaign receipt/source/timeout tests and independently admitted HDC-install boundary tests | No |
| `npm run test:mysql-v1-verifiers` | Bounded local evidence-input, FileSink audit, and concrete migration-comparison tests | No |
| `npm run mysql:v1:campaign -- --list-scenarios` | Lists the 20 implemented assertion/dispatch contracts and their native support and default-runner blockers | No |
| `npm run mysql:v1:campaign -- --preflight` | Read-only campaign admission; a blocked campaign or missing complete physical runner exits nonzero | No |
| `npm run audit:mysql-v1-logs -- --input ROOT --manifest FILE --expected FILE` | Verifies an explicitly bound local FileSink bundle; scope-limited success does not establish native HiLog coverage | No |
| `npm run verify:mysql-v1-migration -- --input ROOT --manifest FILE --expected FILE` | Checks concrete source/destination snapshots and absence probes against migration acceptance | No |
| `npm run release:inspect-code` | Read-only default-provider and engineering-blocker inspection; not approval or certification | No |
| `npm run check:release-readiness` | Validates the current non-secret release prerequisite record against the repository state | No |
| `npm run test:mysql-v1-code-complete` | Exercises the code gate with isolated Git, process, registry, provider, and native-evidence fixtures; never runs the real toolchain | No |
| `npm run check:mysql-v1-code-complete` | Runs fresh implementation/behavior checks, clean unsigned native builds, strict Hypium reports, and artifact-shape checks for a clean committed checkout; reports engineering and external blockers separately | Yes |
| `npm run check:mysql-v1-delivery-ready` | Requires approved configuration, delivery entry-point availability, and strict executed/signed/publication evidence for `MYSQL_V1_TAG`; not a publishing preflight or a code-completeness proof | No |
| `npm run check:architecture` | Static architecture guard — see §5 | No |
| `npm run test:architecture` | Unit tests for the guard itself | No |
| `npm run test:localization` | Checks Chinese/English resource parity, formatting placeholders, resource references, and language-selector wiring | No |
| `npm run test:app-theme` | Executes native appearance/lifecycle/bridge methods in a Node VM harness; checks paired resources, light/dark text and action contrast, preference migration, and selector wiring | No |
| `npm run test:signing-secrets` | Tests signing-material detection, staged/worktree isolation, redacted failures, and hook installation with synthetic fixtures | No |
| `npm run check:signing-secrets` | Rejects signing material in tracked/non-ignored working files; `-- --staged` checks the Git index instead | No |
| `npm run setup:signing-hook` | Installs the optional local pre-commit check without replacing existing hooks | No |
| `npm run test:hvigor-runner` | Tests executable resolution, argument forwarding, output normalization, and exit propagation | No |
| `npm run test:ohos-runner` | Proves invocation errors, non-zero exits, and `hvigor ERROR:` output fail the strict Hypium runner | No |
| `npm --prefix tools/sql-editor-web test` | Statement-planner, bridge, and real-browser editor regressions | No |
| `npm --prefix tools/sql-editor-web run test:unit` | Runs only the deterministic editor unit tests | No |
| `npm --prefix tools/sql-editor-web run test:browser` | Runs the real-Chromium editor regressions through the public bridge and browser UI | No |
| `npm --prefix tools/sql-editor-web run check` | Asserts the committed bundle matches its source | No |
| `npm run test:arkdb-driver` | Tests checksum, package identity and source-fallback rejection for the imported HAR | No |
| `npm run check:arkdb-driver` | Verifies the actual pinned HAR and its consumer configuration | No |
| `npm run build:entry` | Builds the `entry` HAP through the shared Hvigor wrapper | Yes |
| `npm run build:ohos-test` | Compiles and packages the registered `entry/src/ohosTest/` target-test HAP without installing or running it | Yes |
| `npm run test:ohos` | Runs the application's ArkTS (Hypium) unit tests against the HAR interface | Yes |

The browser suite builds editor assets in memory and serves only those assets on loopback. It opens search/replace, switches language and theme through `OrcaSqlEditor.receive`, and checks visible labels, query and replacement values/options, focus, selection, viewport, undo, and retained tabs. It also covers dark cold-start media preferences, dark syntax contrast, explicit light overrides, theme propagation to retained/new tabs, unchanged/rejected language requests, and tab activation before a pending viewport restore. `test:app-theme` is included in `check:sql-editor`; it uses the actual native resource catalogs and transformed native methods, not a HarmonyOS UI renderer. Browser contexts and the local server are closed after the suite. This is not HarmonyOS-device or native screen-reader evidence.

### CI scheduling and superseded checks

| Check | Automatic triggers | Job timeout |
|---|---|---|
| SQL editor full Node gate | Pull requests with the existing path filter; matching pushes only to `master`, `stage`, and `release/*` | 30 minutes |
| Signing material checks | All pull requests and pushes, without path or branch filters | 10 minutes |
| Trusted branch policy | Its configured `pull_request_target` activities, without path filters | 10 minutes |

Ordinary feature pushes no longer run the full Node gate as well as their PR. Open a PR for candidate CI, and run `npm run check` locally before pushing, including before a PR exists. Post-merge lifecycle-branch checks remain: the integrated commit is not the PR's test identity. The lightweight signing check still covers feature pushes and changes outside the full gate's path filter. No test command or existing path filter is removed. The npm cache key includes both root and editor lockfiles; locked dependency installation and browser setup still run.

Each read-only workflow groups runs by workflow name, event, and PR number (falling back to the Git ref for pushes), with `cancel-in-progress: true`. A newly queued run replaces pending work and requests cancellation of running work in the same group. Different PRs, push refs, event types and workflows have distinct keys; GitHub treats group names as case-insensitive, so case-only branch-name differences do not isolate runs. Using the PR number is particularly important for `pull_request_target`, whose execution ref is the shared default branch.

Cancellation or timeout is not success and does not certify the newer candidate. Inspect results for the current PR/source identity before merging; manually rerunning an older commit can also supersede a run in the same group. GitHub does not guarantee commit-order scheduling. The [concurrency contract](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency) describes these semantics. No cancellation is added to review requests, builds, signing or publication, and branch promotion keeps `cancel-in-progress: false`. Version preparation also keeps `cancel-in-progress: false`, with one global allocation group shared by preview and stable candidates and `queue: max` to retain multiple pending runs. The documented queue capacity is 100 pending runs; see [overflow recovery](release/release-prerequisites.md#queued-preparation-recovery) for canceled work.

### Test source sets

| Source set | Scope | Standard command |
|---|---|---|
| `entry/src/test/` | Deterministic application, RPC, Worker, editor, and persistence unit tests | `npm run test:ohos:entry` |
| ArkDB driver source tests | Connector, transport, protocol and value tests owned upstream | Run in ArkDB, not this app |
| `entry/src/ohosTest/` | Target-device application and platform integration tests | `npm run build:ohos-test` compiles only |
| Live-server matrix | MySQL/MariaDB, TLS, cancellation races, and session reuse | C4, C5, C9, and C10 evidence workflow |

Unit suites use static `List.test.ets` registries. `npm run check:ohos-tests` fails when a suite is outside its owning area or cannot be reached from the module root registry. Test source is compiled only by test targets and is not part of the production HAP or HAR.

The [code-completeness gate](release/implementation-reference.md#code-completeness-and-local-reproducibility) additionally follows unconditional registry calls, binds evidence to the unchanged source, and rejects missing or skipped required execution. Use `npm run check:mysql-v1-code-complete -- --offline-only` for an explicitly incomplete, toolchain-free assessment; it always exits nonzero, even when its offline checks pass. `--output DIRECTORY` selects the report parent and `--expected-commit SHA` pins the checkout. The full gate uses unsigned profiles and neither restores dependencies nor supplies approvals. When sharing a toolchain, serialize this command with all other Hvigor/Hypium work. Its [Node suite deadlines](release/implementation-reference.md#code-completeness-and-local-reproducibility) allow 600,000 ms for HDC and 900,000 ms for version-preparation fixtures in each ordinary and coverage pass; other registered Node suites retain 300,000 ms. These are process limits, not expected completion times.

### Guarded operation commands

`setup:hosted`, `release:set-version`, `release:sign`, `release:sign-fallback`, and `release:appgallery` dispatch through `tools/release/release-cli.mjs`. With npm, place operation flags after `--`, optionally adding `--root PATH`. Only setup accepts bounded Hvigor arguments after the CLI's own separator, for example `npm run setup:hosted -- --input RELATIVE_JSON -- --mode module`. These are **operations**, not evidence checks. They require the independent approved capability and exact enablement flag where applicable, before input/credential materialization or adapter construction. Do not activate them merely because their fixture suites passed. The legacy `release-har` operation explicitly rejects use: driver builds and publication belong to ArkDB.

The implemented SDK signing/fallback provider does not supply credentials or permission to sign. AppGallery has guarded orchestration but still reports an unavailable complete default wire binding. Use the exact non-secret input contracts and sequence in [`release/release-prerequisites.md`](release/release-prerequisites.md); the code gate does not invoke these operations. Verifier input roots are absolute local bundle directories, while their manifest/expected-binding paths are relative to that root.

### Physical versus deterministic tests

The `entry/src/ohosTest/ets/test/sql-editor/` registry contains target-device source for retained tab state, app-sandbox workspace recovery through a fresh store, stale snapshot rejection and runtime failure projection, 50,000-row navigation through the ArkUI `IDataSource`, and the four-case campaign recovery suite using test-only Worker/timer ports. The test HAP compiles with `npm run build:ohos-test`; compilation is not physical execution. The reviewed HDC adapter installs pinned packages only after independent admission; it does not provide the missing default launch, scenario execution, or capture workflow. No approved complete physical run is recorded. Do not substitute `npm run test:ohos:entry`; that command runs `entry/src/test/`, not `entry/src/ohosTest/`.

Physical SQL-editor evidence requires the approved device, OS build, production HAP revision, isolated synthetic fixtures, accessibility configuration, font scale values, and test-only Worker/Web fault injection recorded in [`sql-editor/device-evidence/README.md`](sql-editor/device-evidence/README.md). Until those inputs exist, keep the matrix rows blocked and do not record device observations.

`check:connector-evidence` is the repository-side guard for [`docs/connector/evidence/README.md`](connector/evidence/README.md). It verifies the stored document shape, blocked-row scaffolding, artifact path/SHA-256 rules, and privacy constraints. It does **not** replace live compatibility validation. C4, C5, C9, and C10 still require the production `ConnectionDialog` → `EngineRpcClient` → Worker → `MySqlConnection` path on approved physical API-24 devices against operator-verified isolated synthetic fixtures.

`check:sql-editor` is what CI runs ([`.github/workflows/sql-editor-checks.yml`](../.github/workflows/sql-editor-checks.yml)). It includes the imported-driver, release, campaign/HDC, verifier, and code-gate fixture suites plus `check:release-readiness`, so changes to driver bytes, dependencies, release evidence, workflows, the setup action, target-test sources, `AppScope/app.json5`, or `build-profile.json5` preserve the distinction between dormant admission and activation. Explicitly classified offline tests, import-safe guarded source, and hard-disabled workflows may be added before external approval. Activating an operation still requires its approved capability and exact enablement flag where applicable; unknown executable paths remain rejected. See [release design](release/design.md#dormant-implementation-and-operation-activation). **PR CI does not compile ArkTS or run Hypium.** The manual unsigned workflow exists but cannot acquire tools while its hosted prerequisites are unapproved; no hosted-native result is implied. Those remaining inputs and execution evidence are [roadmap R3–R6](roadmap.md#r3). Run `npm run check` locally before pushing.

> `hvigorw test` exits 0 and prints `BUILD SUCCESSFUL` even when assertions fail. That is why `test:ohos` goes through [`tools/harmonyos/run-ohos-tests.mjs`](../tools/harmonyos/run-ohos-tests.mjs) and the shared [`tools/harmonyos/run-hvigor.mjs`](../tools/harmonyos/run-hvigor.mjs) process wrapper. The strict runner fails on a non-zero exit or any `hvigor ERROR:` line. Do not call `hvigorw test` directly and trust the exit code.

---

## 5. Rules the architecture guard enforces

[`tools/checks/check-architecture.mjs`](../tools/checks/check-architecture.mjs) fails the build on:

- **Driver-registry isolation** — `DriverRegistry.ets` is the only file allowed to import a concrete `*DriverFactory`. No `driverId === 'mysql'` branching anywhere.
- **No MySQL SQL in neutral layers** — `KILL QUERY`, `SHOW …`, `information_schema`, `performance_schema`, and `mysql.` are banned from `workers/` and `features/`. Engine-specific SQL belongs in the driver.
- **Retired source directories** — the old `pages/`, `dialog/`, `viewmodel/` layout must not come back.
- **Private-storage wiring** — `filesDir/sql-editor-private` must be the root for the workspace and history stores, and must be excluded by `backup_config.json`.
- **Logger safety** — no unredacted values in `Logger.*` calls.
- **Specific UI structure** in `ResultPane.ets`, `SqlWorkspace.ets`, `CodeEditorHost.ets`, and `engine.worker.ets` (retention buttons, row-limit values, prop order, cancellation calls).
- **No leftover DevEco template placeholders** in manifests.

If the guard rejects your change, the fix is almost always to move code rather than to relax the rule. If you genuinely need to change a rule, change it in the guard **and** in its test.

---

## 6. ArkTS language constraints

ArkTS uses TypeScript syntax but is not TypeScript and is not Node. These are **compiler errors**, not lint warnings:

| Forbidden | Instead |
|---|---|
| `any`, `unknown` as an escape hatch | Declare the real type or a union |
| Structural typing | Explicit `interface` / `class` with `implements` |
| Indexed signatures (`[k: string]: T`) | `Map`, or an explicit field set |
| `Function.call` / `.apply` / `.bind` | Direct calls, arrow functions |
| Prototype assignment, `globalThis` | Module-scope values |
| Dynamic `require`, runtime npm resolution | Static `import` |

There is also no Node.js `net`, `tls`, `crypto`, `stream`, or `Buffer`. Use `@ohos.net.socket`, `@kit.CryptoArchitectureKit`, and `buffer` from `@kit.ArkTS`. See [`architecture.md` §3.1](architecture.md#3-connecting-to-mysql-from-harmonyos).

### Threading

Socket and protocol work runs on the Worker. Only flat `@Sendable` DTOs cross the boundary — no class instances with methods, no nested object graphs. See [`architecture.md` §4.3](architecture.md#43-threading-model).

### Protocol code is a port

The protocol implementation is maintained in ArkDB and originated as a port of the MIT-licensed `mysql2` / `mysqljs` protocol layer. Workbench changes consume a verified HAR rather than editing or copying its internals.

---

## 7. Security rules

These are non-negotiable; see [`architecture.md` §5](architecture.md#5-security).

- **Credentials go through Asset Store Kit** (HUKS-backed). Never plaintext `preferences`, never embedded in a saved `ConnectionConfig`.
- **Never log** passwords, salts, key material, or SQL text. The authentication phase stays redacted in protocol tracing. `Logger` masks identifiers via FNV-1a rather than printing them.
- **Refuse server `LOCAL INFILE` requests.**
- **App-generated SQL** (object browser, metrics) uses parameter and identifier escaping. SQL the user types into the editor executes by design — that is not an injection bug.
- **Honour `SslMode` strictly:** `VERIFY_CA` validates the chain, `VERIFY_IDENTITY` also checks the hostname.

---

## 8. Documentation conventions

### Where things live

| Document | Contains |
|---|---|
| Root [`README.md`](../README.md) | Project introduction — **Chinese**, brief, links out |
| [`docs/README.md`](README.md) | English navigation index |
| [`docs/architecture.md`](architecture.md) | System architecture and the rationale behind it |
| [`docs/roadmap.md`](roadmap.md) | **All** remaining work: future plan, backlog, limitations |
| `docs/<area>/design.md` | How the shipped feature area actually works |
| `entry/README.md` | Day-to-day application reference and production file map |

Three rules keep this from rotting:

1. **Design docs describe the present, not the plan.** If a `design.md` says "will", "planned", or "P3", it is wrong. Move the item to the roadmap and describe what exists.
2. **All pending work lives in `roadmap.md`, nowhere else.** There are deliberately no feature-specific plan files. Every backlog entry and every limitation carries a code reference so a reader can re-verify it instead of trusting it.
3. **No duplication.** State a fact in one document and link to it from the others.

### Translation policy

Only the entry point (root `README.md`) is translated into Chinese. Everything under `docs/` is **English only**. Bilingual deep design documents drift apart, and a stale translation is worse than none — and the content is mostly identifiers, ArkTS/HarmonyOS API names, and MySQL protocol terms, which are English regardless.

### When you change code

Update the owning feature area's `design.md` in the same change. If your change closes a roadmap item, delete the item; if it introduces a known gap, add one with a code reference.

When adding, deleting, renaming, or materially repurposing an application production `.ets` file, update the **Production file map** in `entry/README.md`. Driver file maps belong upstream.

---

## 9. Development branches and promotion

Open the [interactive lifecycle guide](release/development-release.html) in a local browser for the development, testing, preview and formal-delivery path (Chinese). The diagram is a navigation aid, not an execution certificate; the operational steps below and [release implementation map](release/design.md#branch-lifecycle-and-promotion-boundary) explain its file/function boundaries.

`master` is the development/integration branch and the base and PR target for ordinary features. There is no separate `test` branch. It can contain unreleased work; the latest `master` commit is not an installed production-version identity.

| Work | Branch and target |
|---|---|
| Features, documentation, ordinary fixes | Start from current `master`; PR back to `master`. `feat/*`, `fix/*`, and app-generated session names are supported. |
| Public-preview batch | A fixed `master` commit is promoted by PR to long-lived `stage`. New master commits do not enter the frozen batch automatically. |
| Preview fixes | Start from `stage` on `fix/stage/<description>`; PR to `stage`, then backport the fix to `master` on a dedicated development/fix branch. |
| Release freeze | A fixed, validated `stage` commit is promoted by PR to an existing `release/<major.minor.patch>` branch. No new features enter this branch. |
| Release fixes/version preparation | Use `fix/release/<version>/<description>` and PR to that release branch; backport applicable fixes to `master`. |
| Automated version metadata | After activation, successful candidate push checks prepare `version/<code>` PRs into `stage` or `release/<version>`; these PRs contain only generated APP version/mapping changes. |
| Production hotfix | Start from the actual deployed annotated tag, prepare a patch release, and backport applicable fixes. Do not merge all of next-version master into a hotfix. |

Use the existing feature branch in an app-managed workspace; do not switch or edit the main checkout to create another one. The policy checker reports an error for direct `stage`/`release/*` PRs back into `master`: backport the specific fix, not the whole frozen lane. Without enforced repository protection, a failing check does not prevent the owner from merging.

### Walkthrough and entry points

Tests decide whether a change is acceptable; a branch isolates a selected code batch. An annotated tag and verified artifact record identify a version; an authorized distribution channel completes delivery. Merging into `stage` does not distribute a preview, and merging into `release/<version>` does not sign or publish a formal version.

| Step | Human responsibility | Command or automation | Result and next boundary |
|---|---|---|---|
| Develop and test a change | Work on the development branch and review the PR | `npm run check` for the full local gate; `sql-editor-checks.yml` runs `check:sql-editor` for matching PR/push paths | The fast gate has no native compilation. The full gate adds HAR/HAP/test-HAP builds and both Hypium suites; neither is physical-device acceptance. See [§4](#4-checks-and-tests). |
| Integrate into `master` | Confirm applicable checks actually ran against the reviewed candidate and manually merge | `branch-policy.yml` checks routing from trusted `master` without a path filter; `signing-secrets.yml` checks signing material; `copilot-pr-review.yml` requests review | Integrated code may remain unreleased. Candidate tests and review requests are not independent approval or enforced branch protection. |
| Freeze a preview batch | Select the explicit source SHA and, after activation, dispatch from `master`; review and manually merge the generated PR | `branch-promotion.yml`: `prepare` -> `validate` -> `create` | A frozen `stage` candidate, not a distributed installation. The [job contracts](#automatic-checks-and-manual-promotion) bind source/base/head and the exact validation attempt. |
| Accept a preview | Arrange candidate-bound native/device acceptance and separately authorized distribution | Existing native and [local APP/manual AGC](#local-app-release-with-manual-agc-upload) paths remain independent | Branch automation does not establish public testing. Missing candidate, application/data identity and channel bindings are [R16](roadmap.md#r16). |
| Freeze a formal candidate | Select the accepted `stage` SHA, dispatch from `stage`, and manually merge into the existing protected release branch | The same `branch-promotion.yml`, with `channel=release` and the matching version | No new feature admission; scoped fixes/version preparation remain subject to review and applicable checks. |
| Prepare and deliver the package | Review version preparation and the final source, create the annotated tag, verify the signed package, and authorize the chosen channel | [Candidate-to-artifact handoff](release/design.md#candidate-to-artifact-handoff) maps policy, version, APP and signing entry points | Neither branch name nor signature proves publication; final package/device/channel evidence remains a separate requirement. |

The exact workflow events and permissions are in [release design §1](release/design.md#1-pull-request-automation). The hosted unsigned build is still a master-only manual HAR/HAP route; `release.yml` remains a disabled HAR template, not a tag-triggered APP publishing pipeline.

### Automated version preparation

The inactive-by-default `version-preparation.yml` removes manual version-file editing from
the guarded lane after its separate activation. A successful `master` push check proposes
the next stable version without changing the branch. A successful frozen-candidate push
check prepares a version-only PR: `stage` receives numbered RC metadata, and a release lane
receives its matching stable version. Review and merge this PR as the version-finalization
decision; final native/device acceptance and distribution remain separate.

`fix`/`perf`/`revert`, `feat`, and breaking Conventional Commit messages determine patch,
minor, and major respectively. Before 1.0, breaking changes still advance major.
Header type casing does not change the bump; breaking-footer tokens remain uppercase.
Unclassified commits are visible patch inputs; maintenance-only conventional history does
not allocate a package version. Codes come from one protected allocation ledger, not a
per-branch counter or Actions run number. A different candidate skips already sealed stable
versions and receives the next available patch identity, even if the earlier preparation was
never tagged. Use that proposed version for the new patch lane; do not delete the old
reservation. Retrying the original candidate preserves its original tag and code.

No local workflow invocation or repository-variable change is part of ordinary development.
The [owner input contract](release/release-prerequisites.md#automated-version-preparation-contract)
defines one-time policy/ledger/control setup; the
[implementation map](release/design.md#guarded-version-preparation) describes source binding,
retry behavior, and the trusted policy checks. Actual activation is [R17](roadmap.md#r17),
not implied by a successful fixture suite.

<a id="private-free-manual-mode"></a>
### Manual delivery mode

When guarded branch promotion and version automation are not activated, one trusted maintainer can still operate in manual delivery mode. Use PRs and CI as evidence for that maintainer's decision rather than relying on automated promotion or version PRs. Do not add a mandatory second-person or CODEOWNERS approval as a prerequisite for local delivery. A CODEOWNERS file alone would not enforce review.

1. Establish the trusted policy workflow and its tools in `master` through manual review. Inspect changes to workflow definitions, `package.json`, policy tools and their imports/tests before merging them, including this initial bootstrap. A new `pull_request_target` workflow is not established by its own candidate checkout: exercise it on a subsequent PR after it exists in the default branch. It assumes writes to `master` are made or reviewed by the trusted maintainer; it does not protect against compromised owner credentials or arbitrary collaborators with write access.
2. Continue ordinary development PRs into `master`. Run the full local gate and inspect the applicable candidate-test results. The trusted policy log records `Head`, `Base` and `Policy` SHAs; confirm the logged candidate still matches the PR before merging. The SQL editor tests intentionally execute PR-controlled scripts and dependencies, so their success is not independent approval of changes to the tests or CI themselves.
3. Leave `BRANCH_PROMOTION_ENABLED` and `RELEASE_VERSIONING_ENABLED` unset or `false`, and do not provision `PROMOTION_PREFLIGHT_TOKEN` while operating in manual mode. The guarded `stage`/`release/*` promotion rows above remain conditional on [R15](roadmap.md#r15). Do not remove protection preflight or rename a feature as a scoped fix to imitate an approved promotion.
4. Select and review the final committed source manually, approve its version mapping and native/device acceptance, then use the existing annotated-tag, [local APP build/signing and manual AGC handoff](#local-app-release-with-manual-agc-upload). This path does not require branch-promotion activation or CODEOWNERS approval. Its existing source/version/artifact/signing guards remain mandatory; neither a green check nor this operating mode establishes device acceptance or successful publication.

Without enforced repository rulesets, manual mode cannot prevent direct pushes, force pushes, deletion or merges over failing checks. The current read-only policy job also runs at the default-branch workflow SHA, not the candidate's execution SHA. Treat its logged candidate decision as advisory evidence until the required-check association is established and exercised on the public repository.

### Automatic checks and manual promotion

`.github/workflows/branch-policy.yml` configures the uniquely named **Branch policy** check on `pull_request_target` activity, including retargeting edits, without a path filter. Its workflow and executable code come from the trusted default branch, `master`; checkout is pinned to `github.workflow_sha` with full history and no persisted credentials. It invokes `node tools/branches/check-branch-policy.mjs` directly, without npm scripts, dependency installation, candidate tests, caching, or candidate checkout. The runtime requires the configured repository, default branch and workflow ref, matching checkout SHA, and an unchanged worktree.

Candidate commits are inspected only as Git objects already fetched by the trusted checkout; their files are never loaded as policy modules or executed. Promotion verification still checks the complete receipt, deterministic head, source/base trees and ancestry, and the exact successful producer attempt using a read-only Actions token. Missing objects or provenance fail explicitly. Feature PRs into frozen lanes, mismatched versions/SHAs, fork promotions, altered receipts and stale target bases report failure. Scoped fix names express intent; the maintainer still decides whether a change is genuinely a fix.

Branch regressions remain in `check:sql-editor`, run by the ordinary `pull_request`/`push` SQL editor workflow with explicit `contents: read` permission. These candidate tests are separate from trusted routing; they must not be moved into `pull_request_target`. The [GitHub event documentation](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#pull_request_target) and [security guidance](https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target) describe why executing a candidate's build/test scripts under that trusted event is unsafe. The checkout identity uses the documented [workflow variables](https://docs.github.com/en/actions/reference/workflows-and-actions/variables).

The manual `.github/workflows/branch-promotion.yml` separates preparation, validation and PR creation. The read-only preparation job admits the explicit source, checks visible branch rules and Git ancestry/merge content, and fixes a version-2 plan containing `sourceSha`, `baseSha`, `headSha`, channel/version, run ID and run attempt. It exports the canonical plan and its SHA-256 through the runner's bounded, single-link `GITHUB_OUTPUT` file.

The read-only validation job receives that exact plan through `needs.prepare.outputs`, rejects base/head drift, and runs the existing toolchain-free `check:sql-editor` gate. Its evaluated name is `Validate promotion candidate (<plan-sha256>)`. Creation and PR checks compare the complete plan's digest with that successful job's name in the exact run-attempt API inventory; a passing job for the same source but another version, base, head or attempt is not evidence for this plan. The creation job also rechecks full active rulesets, absence of bypass actors, repository identity, Actions PR permission and job write permission. Controls, target/source identity and successful plan evidence are rechecked before each remote write. This is observed preflight, not an atomic transaction with GitHub's mutable settings.

The selected source commit remains immutable. The promotion head is a separate deterministic two-parent Git commit: target base first, selected source second, with exactly the source tree. It contains the current target history for strict up-to-date checks without merging the frozen lane back into `master` or adding target-only changes to the selected content. Its machine author and committer are `OrcaSQL Promotion <promotion@orcasql.invalid>`; the UTC timestamp is the later parent timestamp. The commit is unsigned and its message binds the lane/version, source, base and run attempt. Additional repository rules must be compatible with this shape; the tools do not provision Git signing keys.

Creation verifies the commit object's returned SHA, tree and parents before creating `promote/<stage|release>/<version>/<full-source-sha>/<run-id>-<attempt>` and opening a PR. These immutable-object, new-ref and PR creations are its only remote writes; it never updates/merges the target branch, enables auto-merge, signs or publishes packages. The PR contains one machine-checked version-2 receipt with the complete plan. Its producer run must have completed successfully; if it is still running, rerun the PR check after completion. Never edit/rebase/update a frozen promotion head. A changed target base requires a fresh plan and full validation, not substituting the new base in the creation job.

Retries within one run attempt reuse an identical open PR; conflicting heads, edited or closed PRs are preserved with an error. A new dispatch or full workflow rerun prepares a distinct head without overwriting an earlier attempt's branch or receipt. Rerunning only failed creation jobs cannot reuse outputs from a prior attempt: rerun all jobs to obtain a new plan and validation proof. If creation stops after writing an immutable object or its owned head, inspect the retained object/branch/PR; no automatic rollback deletes remote work.

### Activation prerequisites

Promotion is disabled unless the repository variable `BRANCH_PROMOTION_ENABLED` is exactly `true`. These prerequisites apply to guarded automation, not the fallback [manual delivery mode](#manual-delivery-mode). Provisioning is an explicit owner operation, not performed by these tools:

1. Keep the repository public (`repository.private === false`) with enforced GitHub rulesets. Create the initial `stage` and per-version release branches from an explicitly reviewed baseline before protecting them. A previous released commit is suitable when it contains the branch tooling; otherwise use a reviewed tooling-bootstrap commit. Initializing at the candidate itself produces no promotion diff and is rejected, not disguised as an empty PR.
2. Protect `master`, `stage` and `release/*` with active PR, no-force-push, no-deletion and strict required-status-check rules, including **Branch policy**, with no bypass actors. Before activation, establish a trusted policy result bound to the exact PR head and exercise the real rule/check association; a successful default-branch job alone does not establish it. Keep normal development checks enabled. The path-filtered SQL editor workflow alone is not an always-running required check for documentation-only PRs.
3. Explicitly allow Actions to create PRs. The creation job requests contents/PR write permission; the ordinary check and candidate-test jobs remain read-only.
4. Only after branch controls are established, provision `PROMOTION_PREFLIGHT_TOKEN` for the creation step. It is a repository-scoped read-only credential for ruleset/Actions-policy, branch, PR and run/attempt/job inspection; it needs the corresponding Administration, Contents, Pull requests and Actions read access. It is not a signing credential or the writer token. The ordinary job token is the writer. Missing or denied inspection fails before remote writes; actual credential permissions and live execution still need owner verification.
5. Enable `BRANCH_PROMOTION_ENABLED` last. Enabling it starts no workflow by itself.

The owner remains responsible for approving workflow runs and manually merging each PR. GitHub's documented `GITHUB_TOKEN` event behavior, including approval-required automated PR runs, is described in [Triggering a workflow](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow). Do not assume a created PR has executed its checks. Policy read endpoints are documented in [Actions permissions](https://docs.github.com/en/rest/actions/permissions). The plan binding uses the documented `needs` availability for job names in [Contexts](https://docs.github.com/en/actions/reference/workflows-and-actions/contexts#context-availability) and the [workflow run-attempt job API](https://docs.github.com/en/rest/actions/workflow-jobs#list-jobs-for-a-workflow-run-attempt). Object creation uses [Git commits](https://docs.github.com/en/rest/git/commits#create-a-commit); actual returned-SHA and evaluated-job-name behavior still require live activation evidence.

After activation, dispatch from `master` for a preview or from `stage` for a release, supplying that dispatch's full SHA. These examples assume refreshed remote refs and existing protected targets; they are not setup or publication commands:

```powershell
$sha = git rev-parse refs/remotes/origin/master
gh workflow run branch-promotion.yml --repo ShawnXxy/OrcaSQLWorkbench --ref master `
  -f channel=stage -f version=1.2.0 -f source_sha=$sha

$sha = git rev-parse refs/remotes/origin/stage
gh workflow run branch-promotion.yml --repo ShawnXxy/OrcaSQLWorkbench --ref stage `
  -f channel=release -f version=1.2.0 -f source_sha=$sha
```

If the branch moved before dispatch, the SHA mismatch fails rather than selecting a different candidate. Master may advance after admission without altering the frozen source; a changed stage HEAD invalidates release preparation. Promotion requires Git's `merge-tree --write-tree`; merge conflicts or target-only changes require reconciliation/backports before retrying. Prefer merge commits for lane promotions to preserve ancestry. The actual merge/tag commit still needs its own applicable checks. The prepared head already contains its pinned target base, so subsequent promotions do not require updating the selected source SHA to satisfy strict checks.

The `version` input names a lane; it does not update `versionName`/`versionCode`, approve a tag, or change `preReleasePolicy` for native `versionName` values. Public-preview distribution, physical-device acceptance, final package verification and signed publication remain the separate [release contracts](release/design.md). Native builds still use the existing guarded/manual paths. This first phase does not restrict the local signer exclusively to a release branch or establish a hosted native/device gate. Outstanding activation and channel bindings are in [roadmap R15-R16](roadmap.md#r15).

## 10. Where to start

Pick from [`roadmap.md` §4](roadmap.md#4-pending-backlog). Each entry names the file it concerns, so you can confirm it is still true before starting. [§7 Suggested working order](roadmap.md#7-suggested-working-order) gives a dependency-aware sequence if you want one.

Before opening a pull request:

```powershell
npm run check
```
