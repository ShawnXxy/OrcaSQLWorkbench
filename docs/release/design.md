# Build & Release — Current Design

| | |
|---|---|
| **Area** | Repository checks, local ArkTS verification, and current distribution state |
| **Code and records** | `.github/workflows/` · `package.json` · `tools/` · `release/` · HarmonyOS build profiles |
| **Companion docs** | [../contributing.md](../contributing.md) (commands) · [../roadmap.md](../roadmap.md#46-build--release) (all pending CI/release work) |
| **Last updated** | 2026-10-11 |
| **Status** | Local source-bound APP build and shared HAP/APP signing with manual AGC handoff are implemented; hosted acquisition/execution, real release signing, physical certification and publication remain unestablished |

This document describes the implemented automation and its current guards. Remaining engineering
bindings, external inputs, activation, and executed certification belong in
[roadmap §4.6](../roadmap.md#46-build--release).

Operational release configuration, machine contracts, schemas, and sanitized campaign data live
under `release/`; see the [repository layout](../README.md#documentation-structure) and
[campaign guide](mysql-v1-evidence.md). This directory contains design notes, developer/operator
documentation, and their supporting diagram assets, not a second copy of those machine records.

The [interactive development-to-delivery guide](development-release.html) illustrates these
boundaries in Chinese. Download/open the HTML locally in a browser; it embeds its viewer and
fonts and does not activate workflows or contact a database. Its
[editable workflow source](development-release.workflow.json) owns the diagram labels and
topology; update that source and regenerate the HTML together, without hand-editing the viewer.
The generated HTML retains renderer formatting and LF line endings through `.gitattributes`;
renderer-only blank-line whitespace is excluded from Git's whitespace check for that file.
The HTML uses Archify's MIT-licensed viewer; retain its
[license notice](development-release.LICENSE.txt) when redistributing it. The embedded font's
SIL Open Font License is included in the HTML. Local delivery/browser receipts are verification
artifacts, not repository documentation or proof of release execution.

---

## 1. Pull-request automation

Four check/review workflows have configured events. The unsigned build and branch-promotion
workflows have independent manual preflights; the HAR publication template remains dormant:

| Workflow | Trigger | Behavior |
|---|---|---|
| `.github/workflows/sql-editor-checks.yml` | Pull requests and `master`/`stage`/`release/*` pushes that match its path filter | Executes candidate code/dependencies and `npm run check:sql-editor` with explicit `contents: read`; test evidence, not independent policy approval |
| `.github/workflows/signing-secrets.yml` | All pull requests and pushes | Runs synthetic signing-guard tests and checks tracked signing material without accessing release secrets |
| `.github/workflows/copilot-pr-review.yml` | Non-draft, same-repository pull requests when opened, marked ready, or reopened | Requests `copilot-pull-request-reviewer[bot]` through the GitHub API |
| `.github/workflows/branch-policy.yml` | Configured `pull_request_target` activity, without a path filter | Runs only the pinned trusted `master` checker; inspects candidate routing, receipts and Git objects without executing candidate files; logs candidate/base/policy SHAs |
| `.github/workflows/branch-promotion.yml` | Manual dispatch; explicit activation and branch-control preflight | Separates read-only plan preparation and candidate checks from guarded immutable-commit/snapshot-branch/PR creation; never merges a target, signs or publishes |
| `.github/workflows/build.yml` | Manual dispatch from `master` only | Uses `windows-2022`, checks hosted readiness before acquisition, provisions Java separately, and builds/uploads only unsigned HAR/HAP artifacts plus their manifest; unapproved acquisition stops execution |
| `.github/workflows/release.yml` | Manual dispatch only; every job has literal `if: false` | Describes approved version mapping, HAR build, and draft HAR reconciliation; no tag trigger or publication runs |

`check:sql-editor` is the current repository gate:

```text
test:signing-secrets
  -> check:signing-secrets
  -> branch routing and guarded promotion regressions
  -> test:architecture
  -> check:architecture
  -> Hvigor wrapper and strict Hypium runner tests
  -> release workflow, provider, and readiness tests
  -> campaign/HDC and offline evidence-verifier tests
  -> canonical MySQL evidence, projection, and fingerprint suites plus current evidence checks
  -> code-completeness gate fixture tests
  -> check:release-readiness
  -> check:ohos-tests
  -> tools/sql-editor-web tests
  -> generated CodeMirror bundle consistency check
```

It does not invoke Hvigor. Its path filter includes `orcasql_core/**`, `release/**`,
`docs/release/**`, all
workflow files, the setup action, target-test sources, `AppScope/app.json5`, and
`build-profile.json5`, so those changes run the same Node gate on PRs and lifecycle-branch
pushes. Ordinary feature pushes retain only the lightweight unfiltered signing check until a PR
exists. Test files run sequentially where they share repository inspection surfaces; temporary
fixtures are not exempted from the registry.

Read-only trigger scope, concurrency identity, job deadlines and dependency-cache inputs are
defined in [contributor scheduling guidance](../contributing.md#ci-scheduling-and-superseded-checks).
These controls do not change test commands or the trusted policy/release authority boundaries.
The side-effectful review-request and build/release workflows retain their existing scheduling.

The review-request workflow has `pull-requests: write` permission only. It skips drafts and fork
pull requests, where the repository token is read-only.

### Trusted policy and candidate-test boundary

`branch-policy.yml` pins checkout to `github.workflow_sha`, keeps credentials unpersisted,
and directly invokes `node tools/check-branch-policy.mjs`. The checker accepts only
`pull_request_target` in this repository with `master` as default branch and workflow ref.
It verifies the clean worktree and checked-out commit match `GITHUB_WORKFLOW_SHA` before
promotion proof inspection. Full-history checkout supplies candidate objects; verification
does not switch the worktree, install dependencies, run candidate tests or import candidate
policy files. The only token permissions are Contents/Actions read; there is no release
environment, signing credential, cache, status-report write or remote mutation.

The ordinary SQL workflow keeps `pull_request`/`push` and the branch regression suite in the
fast gate. It executes candidate-controlled scripts/tests, which the maintainer must review
alongside the change. Changing candidate `package.json`, policy modules, tests or workflow
files cannot change the already-selected default-branch policy execution, but accepted
changes to `master` establish the next trusted baseline.

This separation follows the documented
[event source](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#pull_request_target),
[workflow identity variables](https://docs.github.com/en/actions/reference/workflows-and-actions/variables)
and [trusted-event precautions](https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target).
It does not enforce merging rules on private Free. The current
[solo manual mode](../contributing.md#private-free-manual-mode) adds neither a second reviewer
nor CODEOWNERS approval to local delivery. The owner inspects the logged `Head`/`Base`/`Policy`
identities and actual candidate results before merging. A new policy workflow must first be
reviewed into `master`, then exercised by a later PR; its own candidate tests are not proof of
trusted hosted execution.

The read-only policy job uses the default-branch workflow commit as its execution SHA. A
head-bound independent status report and the real required-check association remain
[R15](../roadmap.md#r15); job success alone is not that evidence. Guarded branch promotion
therefore stays disabled in the current mode, with its protection preflight unchanged.

### Branch lifecycle and promotion boundary

The contributor-facing branch roles, bootstrap, fix backports and dispatch commands are defined
once in [contributing §9](../contributing.md#9-development-branches-and-promotion). `master`
remains development/integration; `stage` and `release/<version>` isolate frozen candidates.

| Step | File and function | Output or allowed effect |
|---|---|---|
| Prepare the plan | `branch-promotion.yml` (`prepare`) -> `promote-branch.mjs` `promoteBranch(..., '--check', ...)`; `branch-policy.mjs` `promotionPlan()`, `preparePromotionHead()`; `writePromotionOutputs()` | Fixed source/base/head/lane/version/run/attempt plan and `promotionDigest()` exported through `GITHUB_OUTPUT`; no remote write |
| Validate the candidate | `branch-promotion.yml` (`validate`) -> `promoteBranch(..., '--check', ...)`, `verifyPromotionHead()` and `npm run check:sql-editor` | Rechecked original plan and successful digest-bound job; no native/device/signing/publication claim |
| Create the promotion PR | `branch-promotion.yml` (`create`) -> `promoteBranch(..., '--create', ...)`, `validatePromotionRun()` | Only an immutable commit object, a new frozen head ref, and a PR; no target update or merge |
| Check and merge the PR | Trusted `master` `branch-policy.yml` -> `check-branch-policy.mjs` `checkBranchPolicy()`; `pullRequestRoute()`, `validatePromotionRun()` and `verifyPromotionHead()` | Inspects completed producer success, routing, receipt and exact Git content without executing the candidate; a human reviews the recorded candidate identity and applicable results |

`branch-policy.mjs` owns deterministic routing, promotion commit construction, canonical
plan digests and receipt/workflow-shape contracts.
`check-branch-policy.mjs` validates the GitHub event, Git merge content and actual workflow
execution rather than trusting a head-branch name or PR body alone. An intact receipt binds
the source SHA, target base, separate promotion head, lane/version, run ID and run attempt.
The head's first parent is the fixed target base, its second is the selected source, and its
tree is exactly the source tree. Strict up-to-date rules can therefore coexist with repeated
merge-commit promotions without changing the source selection. Retargeting, head updates or
changed base identity cannot retain a passing receipt.

`promote-branch.mjs` admits only a manually dispatched, clean exact checkout with explicit
`BRANCH_PROMOTION_ENABLED === 'true'`. It requires existing protected branches and active
rulesets, checks source ancestry and the proposed merge tree, and exports a version-2 plan
and canonical SHA-256 as preparation-job outputs. The validation job receives the same plan,
rechecks its base/head and runs the toolchain-free gate. Its evaluated name incorporates the
plan digest. Creation and PR checking require a successful preparation job and exactly one
successful candidate job with that digest in the matching run-attempt inventory. Run identity
is checked again after reading jobs; source-only success cannot certify a changed version/base.

Creation does not choose a new base. It reproduces the validated head locally, compares the
returned Git commit-object SHA/tree/parents, and creates a new attempt-scoped head and manual
PR. The read-only creation preflight uses `PROMOTION_PREFLIGHT_TOKEN`; the three possible write
operations (immutable commit object, new ref, PR) use the job's ordinary token. Missing activation,
plan evidence, controls, credentials or Actions/job permissions fail without remote writes.
Observed controls, target/source identities and plan evidence are rechecked at each write boundary.
A failure after an object/head/PR has been created preserves it for inspection, not automatic deletion.
Within-attempt retries reuse identical open work; fresh dispatches/full reruns have distinct frozen
heads and cannot overwrite prior receipts. Creation-only reruns cannot substitute an earlier
attempt's outputs or successful job.

The release-readiness scanner admits both new workflow names only with their exact canonical
JSON topology, pinned actions, fixed commands, bounded jobs and narrow permission/credential
bindings. The policy contract requires the trusted event and pinned checkout/direct command,
with no candidate-test execution. Removing preparation/digest/output bindings or validation
dependencies from promotion, adding skip conditions or signing environments, or inserting
merge/publication commands violates admission. The tools/tests are explicitly registered,
including fresh-execution suites in the code-completeness gate. Candidate-side scanner and
test success do not replace owner review of changes to those contracts.

The branch gate is independent of release capability approval. Its fixtures do not prove live
GitHub protection, native compilation, device acceptance or publication. No branch-promotion
execution or remote branch/configuration writes are established by this change. Activation
and actual private-repository runner/permission behavior remain [R15](../roadmap.md#r15);
native/signing/channel bindings remain [R16](../roadmap.md#r16). Existing APP/signing/version
guards and the dormant HAR workflow are unchanged.

The signing-material workflow has `contents: read` permission and no deployment environment.
Its checker rejects tracked signing files, private build-profile backups, and signing fields in
build profiles. The optional local pre-commit hook checks index blobs, so replacing a working
file after staging cannot hide staged credentials. Neither check scans Git history or replaces
general secret scanning. See [private signing configuration](../contributing.md#private-signing-configuration).

---

## 2. ArkTS build and tests

ArkTS compilation and Hypium tests run locally through the DevEco Studio toolchain. The canonical
commands and prerequisites are in [contributing.md](../contributing.md#3-build).

`tools/run-hvigor.mjs` owns executable resolution, environment setup, argument-array forwarding,
output normalization, and child exit propagation. `build:core`, `build:entry`, and
`run-ohos-tests.mjs` all use this wrapper. The executable can come from an explicit `--hvigorw`
path, `HARMONYOS_HVIGORW`, or `DEVECO_HOME`.

`tools/run-ohos-tests.mjs` runs both unit-test modules by default and fails on either a non-zero process exit
or an `hvigor ERROR:` line, because Hvigor can print assertion failures while still returning a
successful exit code. `tools/run-ohos-tests.test.mjs` preserves both failure cases with executable
fixtures that do not require DevEco Studio, and verifies invocation errors use the same failure
summary without an uncaught stack.

The repository exposes independent `test:ohos:core` and `test:ohos:entry` commands, and
`check:ohos-tests` verifies static suite registration without DevEco Studio. `build:ohos-test`
compiles and packages the registered target-test HAP without installing or running it. `npm run
check` is the full local gate: the fast Node gate, editor evidence validation, HAR/HAP/test-HAP
builds, then both unit-test module suites.

The verified version set, local command results, and unresolved hosted inputs are recorded in
[`toolchain-evidence.md`](toolchain-evidence.md). The setup action and guarded unsigned workflow are
implemented; approved acquisition and actual hosted execution remain
[R3–R6](../roadmap.md#r3).

`tools/check-release-readiness.mjs` and `tools/release-workflow.test.mjs` are toolchain-free. They
validate [`release/config/release-prerequisites.json`](../../release/config/release-prerequisites.json) and derive independent
`appBuildReady`, `hostedCiReady`, `harReleaseReady`, `signingReady`, `fallbackReady`, and `appGalleryReady`
capabilities. These describe approval/configuration, not whether implementation files may exist.
Unsigned acquisition/build execution depends on hosted CI readiness; its exact preflight-only
workflow shape may exist while readiness is false. An active `release.yml` depends on hosted
CI plus the approved tag/version and GitHub Release contracts. Primary signing configuration and
operation activation depend on `signingReady`, fallback activation depends on `fallbackReady`,
and AppGallery activation depends on `appGalleryReady`. The independent `applicationIdentity`
record binds the application bundle/vendor and APP artifact type without enabling upload.
`appBuildReady` additionally requires the approved local Windows SDK contract and version policy.
It also requires an empty public `signingConfigs` array even when primary signing is approved;
primary-signing permission does not authorize credentials in the APP build profile.
When an AGC contract is approved, its vendor/artifact type must agree with that identity.
Legacy records without the new local identity retain their existing HAP/vendor rules. A wholly
unconfigured primary or fallback signing lane stays blocked without invalidating its complete
sibling. Shared signing references are required by either ready lane without activating the other;
a partially configured lane remains a consistency violation.

### Local APP packaging and shared signing

`build-app.mjs` is the guarded `appBuildReady` operation. It uses explicit installed-tool paths,
the existing Hvigor wrapper, a fixed `default`/`release` clean APP build, and an allowlisted child
environment without signing secrets. Installed tools must be canonical regular files; multiple
hard links are permitted because the operation does not modify those files. Symbolic links,
redirected paths and non-file tools remain rejected. SDK/application metadata, native APP output
and signing inputs retain their separate single-link custody checks.
It requires a clean checkout at the requested annotated
tag, verifies SDK metadata and policy/profile snapshots, rejects stale or ambiguous native output,
and validates the actual APP before returning its manifest.
The immutable commit fingerprint is computed once per invocation. Live HEAD/tag references,
working-tree contents and policy/profile snapshots are still rechecked at each guarded step.
The shared wrapper supplies `OS=Windows_NT` only in Windows child environments, so the installed
OHPM batch launcher enables delayed expansion even when callers pass the constrained allowlist.
Both fingerprint helpers accept a caller-bound Git runner. APP building uses the same selected
executable and filtered process environment for those queries as for its other Git checks;
the SDK fingerprint subprocess also receives the selected executable explicitly.

`app-release-artifact.mjs` checks the APP's `pack.info`, package inventory and embedded
module descriptors against bundle/vendor/version, API 24, release mode and tablet/2in1 scope.
The outer archive and nested modules share bounded entry/expanded-byte budgets. Duplicate JSON
keys, undeclared packages and inconsistent module metadata are errors.
Source fingerprints exclude version/vendor/signing configuration; those fields are independently
bound and rechecked rather than inferred from a matching fingerprint.

`materialize-signing` reuses the existing SDK provider and private credential lifecycle for
explicit HAP and APP artifact roles. HAP receipts retain their prior shape. APP input additionally
requires the unsigned build manifest; signed APP delivery includes a matching `manifest.json`.
The SDK verifies the signature and exports the certificate/Profile. APP verification also invokes
`verify-profile`, requires a currently valid `release` / `app_gallery` Profile for the approved
bundle, and checks its distribution certificate identity. The verified Profile's
`app-distribution-type` field supplies the channel, as defined by the
[HarmonyAppProvision schema](https://github.com/openharmony/docs/blob/master/en/application-dev/security/app-provision-structure.md);
`distribution-type` is not an accepted alias. This check runs both before signing-command
preparation and when inspecting the signed APP. Generic successful process exits or matching
file extensions are not enough.

APP inspection also collects the actual nested module permission declarations. For the current
retained-file capability, the shared provider requires `ohos.permission.FILE_ACCESS_PERSIST`
in the native-verified Profile's `acls.allowed-acls`, both before signing and during signed-APP
verification. Missing, non-array or nonmatching ACL lists fail with
`RELEASE_PROFILE_PERMISSION_MISSING`; the CLI and local launcher expose only a fixed,
non-secret diagnostic naming the required permission. Ordinary `INTERNET` declaration does not
require this ACL. This is a scoped check for the current application, not a complete AGC
permission-policy implementation or proof of upload acceptance.
The [official restricted-permission guidance](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/restricted-permissions)
distinguishes API 12+ local debugging from marketplace ACL application for persistent file access.
Reissued Profile and rejected-package handling are in
[contributing](../contributing.md#local-app-release-with-manual-agc-upload).

`invoke-local-app-release.ps1` is a PowerShell 7.2+ input adapter, not another signing implementation.
It builds first, checks signing readiness, then reads original passwords through masked terminal
input. Only the signing child receives the existing five `HARMONYOS_*` values and the exact
process-local enablement flag. It does not load the private IDE backup, mutate the parent's
environment, install tools, or upload anything. Per-file local inputs are capped at 22,500 bytes
for the Windows environment transport; the shared provider's own bounds still apply.
Original signing inputs stay outside the repository. The adapter admits documented Cloud Files
reparse tags for those inputs, so OneDrive paths do not require a manual copy; links, junctions
and other reparse tags remain rejected. It verifies that `.release-output/signing-temp/` is
Git-ignored and has no tracked files before reading signing bytes or prompting for passwords.
The existing shared provider materializes byte-preserving private copies and SDK verification
files in exclusive owner-only workspaces under that project directory, then removes each
workspace after success or handled failure. Original inputs remain unchanged; forced termination
or failed cleanup requires operator inspection of the same project directory.
Private APP filenames are derived from the final delivery name: `OrcaSQL-0.1.0.app` uses
`OrcaSQL-0.1.0.temp.app` for the temporary unsigned input and `OrcaSQL-0.1.0.app` for the
temporary signed output. SDK inspection binds the staged path to its actual basename,
without changing expected package bytes, digest or source identity. HAP staging and receipts
retain their existing names and shape.
The resulting Base64 values are capped at 30,000 characters each. The launcher uses
`ProcessStartInfo` with `UseShellExecute=false` and a Unicode environment block, as in the
[.NET 6 process implementation](https://github.com/dotnet/runtime/blob/v6.0.0/src/libraries/System.Diagnostics.Process/src/System/Diagnostics/Process.Windows.cs).
The documented 32,767-character aggregate limit applies to the
[ANSI CreateProcessA path](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-createprocessw),
not this supported Unicode handoff; Microsoft documents
[no fixed aggregate block limit on modern Windows](https://learn.microsoft.com/en-us/windows/win32/procthread/environment-variables).
A launcher regression passes all three maximum-sized file values and both 4,096-character
passwords together, checking the received lengths and a total block exceeding 98,192 characters
including variable names, separators and terminators. It uses synthetic material only.
Owned input byte buffers are registered for wiping before the first stream read, so partial
reads, I/O exceptions and final-length failures follow the same outer cleanup path.
Non-secret request files use create-new, delete-on-close handles; the reusable request parent
contains no persisted credentials.
The CLI emits a fixed `ORCASQL_RELEASE_CLEANUP_REQUIRED` failure marker for private-cleanup
errors, including aggregated errors. The launcher turns that marker into an operator-inspection
warning without echoing raw child diagnostics.
Launcher output is drained concurrently in fixed-size chunks, with a 1,048,576-UTF-16-code-unit
limit on each channel before appending to its buffer. Overflow terminates the owned child tree,
confirms its exit, and warns that private signing files may remain. Newline-free output cannot
bypass the limit; ordinary bounded failures retain their sanitized cleanup signal.

Manual packages live under ignored `.release-output/`, outside the project `build` directory
removed by Hvigor clean. A destination must be new; owned APP/manifest staging reuses the existing
identity-bound extractor and rollback behavior. Changed or foreign content is preserved with
an explicit failure. The manifest carries source/tag identities, app version, file bytes/digest
and verified signer/Profile identities, never private material or machine paths.
Unsigned and signed stages remain distinct, and `published` stays false.
Both APP building and direct APP signing enforce the retained-output prefix; the signer validates
the exact output path captured for the operation rather than relying on the launcher's choice.
Existing HAP signing keeps its separate destination contract.

The installed SDK produced an unsigned preview APP on 2026-10-05. A separate disposable
certificate-chain/Profile probe exercised native APP signing, APP/Profile verification and the
production SDK inspection adapter. Those results establish the tested SDK behavior with synthetic
material, not successful signing with the owner's release key, AGC acceptance or device certification.
The operational command and prerequisites are in
[contributing](../contributing.md#local-app-release-with-manual-agc-upload).

### Code completeness and local reproducibility

`npm run check:mysql-v1-code-complete` is a separate, fresh-execution gate implemented by
`tools/check-mysql-v1-code-complete.mjs`. Neither a consistent blocked evidence scaffold nor
approval records can satisfy it. Its fixture tests run in the fast Node gate; the full command
also launches native builds and unit tests and is not part of hosted toolchain-free CI.

The gate requires a clean Git checkout and committed implementations and tests. It binds each run
to the commit, tree, complete tracked-input digest, and production-source fingerprint; source
changes, hidden Git index flags, and ignored untracked replacements invalidate the assessment.
It runs the exact registered Node suites sequentially without instrumentation, rejecting empty,
failed, skipped, cancelled, or todo results. A separate fresh pass captures executable coverage for
the new tooling. Both passes must succeed: instrumented success cannot substitute for ordinary
execution. Coverage supports the behavioral checks; it is not implementation certification.
Each required Node suite must execute at least two passing tests. The supporting per-source
regression floors are 80% lines, 60% branches, and at least one executed function. They are a
coarse regression tripwire, not a definition of completeness, and do not replace positive/negative
behavior, default operation wiring, or scenario obligations. An unexercised default adapter is
not excused by a high aggregate percentage.
The shared `release-policy.mjs` guard is a required implementation and has a separate coverage
pass mapped to `release-workflow.test.mjs`; passing ordinary tests cannot replace missing or
below-floor policy coverage.

Registered Node suites have a 300,000 ms process deadline, except
`mysql-v1-hdc-install.test.mjs`, which has 600,000 ms for each ordinary and coverage pass.
The suite-specific budget applies to both executions without changing their commands or assertions.
A timeout, nonzero exit, incomplete TAP report, or insufficient coverage still fails the check
and stops later execution. There is no command-line deadline override.

On Windows with Node.js `v22.19.0`, the unchanged HDC suite measured 310,949.3102 ms ordinarily
and 289,005.379 ms with coverage on 2026-09-23; both executed all 121 tests without failures,
skips, cancellations, or todos. The earlier assessment stopped this suite after 300,012 ms;
a separate run of that unchanged suite completed in 370,156.5612 ms. The 600,000 ms budget
leaves headroom above these observations; it is not a timing guarantee on other machines.
The adjacent campaign suite measured 164,383.2614 ms ordinarily and 167,092.1059 ms with coverage,
so its 300,000 ms budget is unchanged. A separate HDC profile recorded 85 isolated Git fixture
setups and repeated production-source validation. Fixture setup and validation remain uncached;
the HDC operation's 120-second deadline and 5-second termination grace are unchanged.

Independent checks preserve repository architecture and evidence consistency, compare campaign
scenario/assertion coverage with the acceptance contract, follow actual unconditional native
registry calls, and require the named recovery cases. They also test disabled release operations
before any adapter or factory access. Concrete default-provider and capture-scope inspections can
report implementation blockers even when injected-adapter tests pass. Missing physical campaign
runners, native HiLog verification, or release provider bindings are engineering gaps, not approvals.

Native checks use the existing strict runners for clean HAR, production HAP, and target-test HAP
builds and both Hypium unit modules. Only the known generated artifacts and named Hypium
`test_result.txt` files are invalidated before execution. Fresh reports must contain the registered
class/case identities and consistent nonzero success counts with no failures, errors, or ignored
tests. Capture reads one bounded single-link descriptor snapshot, requiring stable exact identity,
metadata and successful close before parsing or copying. Counts, captured bytes and report hashes
therefore share one verified read; foreign aliases or replaced reports are not invalidated or accepted.
`hvigor ERROR` remains a failure even with exit zero. Bounded archive inspection checks the
captured artifact hashes, formats, and required package members. Compiling the target-test HAP is
not execution on physical hardware.

Every invocation writes a new report and command logs under
`.test/mysql-v1-code-complete/<run-id>/`, or beneath an explicit `--output DIRECTORY`.
`--expected-commit SHA` pins the requested checkout. `--offline-only` performs only the available
offline assessment and always exits nonzero with code completeness unproven. There is no
report-ingestion, cache-acceptance, or skip-required-checks option.

`codeComplete`, `cleanCheckoutReproduced`, individual check results, and external requirements are
reported separately. Read-only implementation blockers do not stop independent safe local
validation, but cannot yield a passing aggregate. Human lab approval, frozen/executed physical
evidence, signed smoke, hosted execution, and publication remain separate requirements. This gate
does not activate a workflow, install a device package, sign, publish, approve a record, or change
the delivery certification contract below.

### Delivery closure

Approval, implementation availability, and executed certification are separate states.
`releaseReadiness()` preserves its `capabilities`, `tagVersionReady`, and `violations` fields and
adds `delivery`. Activation uses the separate `releaseConfigurationReadiness()` check, which does
not run delivery certification or copy the ambient process environment:

| Delivery field | Meaning |
|---|---|
| `configurationReady` | All five approval capabilities are true and configuration has no consistency violations |
| `implementationAvailable` | The declared delivery workflows, setup action, release operations, and required runtime/checker helpers exist locally and as non-empty regular Git blobs in the commit peeled from the annotated `MYSQL_V1_TAG` |
| `certificationComplete` | The existing MySQL v1 evidence CLI passes with `--require-executed --require-signed-smoke --require-appgallery-publication`, with repository identity unchanged throughout verification |
| `deliveryReady` | All three conditions above hold |
| `implementationBlockers`, `certificationBlockers` | Missing delivery sources and authoritative certification failure diagnostics, separate from configuration violations |

Configuration preflight reads repository records and inspected source through the bounded,
link-free, single-link reader with fatal UTF-8 decoding. A linked or oversized approval document
cannot authorize even a generic guarded callback before its adapter is constructed.
POSIX input snapshots compare pre-open and opened change times as well as the later descriptor/path
checks. The observed Windows read-open change-time allowance remains platform-specific; it does not
disable detection of changes after opening.
Strict JSON readers share decoded-key validation with the evidence readers: duplicate keys,
including escaped aliases, are rejected at every object depth. The existing 24-level/20,000-node
structural limits apply, with static parse diagnostics; JSON5 manifest parsing remains separate.
The same rule covers operation-time contracts, nested JSON version mappings, campaign inputs,
receipts and projection input so a later reader cannot restore ambiguous authorization.
Canonical evidence and projection CLIs use the existing bounded single-link readers before
parsing repository inputs. Campaign/acceptance/storage inputs keep the 4 MiB campaign bound;
release approval inputs keep 1 MiB. Unsafe campaign input is rejected before projection writes.

`tools/delivery-readiness.mjs` checks its explicit source inventory without importing or executing
delivery tools. The helper inventory includes the policy guard, bounded IO, credential and SDK
providers, Hvigor wrapper, release/evidence checkers, delivery checker, and source fingerprinting.
It also includes `mysql-v1-evidence-input.mjs`, a runtime dependency of the canonical certification
checker; the dependency must be present both locally and in the pinned tagged inventory.
`branch-policy.mjs`, imported by release-readiness workflow admission, has the same local/tagged
runtime-dependency requirement.
On-disk availability also requires real directories from the repository root through every source
ancestor. A regular leaf reached through a symbolic link or junction cannot count as available,
even when the certified Git tree contains the expected blob at that path.
Each local source must also be nonempty and single-link; the certified blob cannot replace that
on-disk custody requirement.
The selected repository root must also be canonical, including ancestors above it. Its exact
device/inode identity is rechecked before tagged-source and certification work and after
certification; an initially invalid root returns explicit blockers without running certification.
Root replacement during certification adds a certification blocker as well as an availability
blocker, so `certificationComplete` cannot stay true for a mixed-identity check.
Required local source snapshots retain parent/leaf identities, mode and bytes, and are rechecked
before and after certification. Changed custody blocks availability and certification; it does not
turn the availability inventory into a local-versus-tagged byte-equivalence certificate.
These checks detect observed replacement and aliasing, not an atomic filesystem snapshot.
Availability alone is **not** a code-complete or behavioral-correctness claim: empty/comment
placeholders and approvals cannot replace certification. Certification uses the trusted checker
next to the helper, not an executable under a caller-supplied `--root`, and retains the checker's
`MYSQL_V1_TAG`, annotated-tag, source-fingerprint, artifact-digest, and acceptance-coverage checks.
Availability passes its resolved immutable tag object to certification through
`--expected-release-tag-object`; the checker verifies the named annotated tag against that object
and peels only the immutable object, never a second lookup of the mutable ref. Both use the
explicit `refs/tags/` namespace. A final tag-name comparison additionally rejects a tag that stays
moved after certification. Moving and restoring the ref cannot substitute a different certified
commit. Untracked additions or working-tree replacements cannot repair missing, empty, or symlink
delivery sources in a previously tagged release. Each inventory path is checked independently in
both locations; a complete tag cannot repair a missing local source either.
Checker invocation failures and timeouts are certification blockers.

`check:mysql-v1-delivery-ready` requires this aggregate and reports its blockers. It is a
post-execution closure check, **not** a publishing preflight; individual capability requirements
still permit their approved lane without requiring publication to have already succeeded. The
generic command succeeds for consistent blocked configuration and never labels approvals alone
as delivery-ready. It does not independently certify hosted runner execution or GitHub Release
uploads. The available operational code below does not replace either those observations or the
strict signed/device/publication evidence.

### Dormant implementation and operation activation

The exact tool registry distinguishes baseline checks, reviewed import-inert helpers/read-only
entry points, offline tests, and capability-guarded operations. Campaign, HDC, verifier, archive,
credential, SDK-provider, and release-CLI paths are individually listed. Setup, versioning, HAR
release, signing, fallback, and AppGallery sources retain their assigned capability guards. Neither
helpers nor `*.test.mjs` names receive a wildcard exemption. Offline tests use synthetic records
and system-boundary adapters, not real credentials, devices, or publication endpoints.
Discovery rejects symbolic links at source paths, including the tools root and nested source
directories, and requires discovered files to be regular single-link files before applying any
registry classification. Outside hard-link aliases cannot supply reviewed tool bytes. The explicit
generated `build`, `coverage`, `dist`, and `node_modules` directory
exclusions remain unchanged.
Workflow discovery separately requires a canonical directory with unlinked ancestors and checks
every entry as a regular single-link file before applying baseline or dormant-workflow rules.
Linked entries and nested directories are errors, not silently omitted candidates.

Each corresponding source file may contain only inert comments, or this import-safe declaration
with its assigned capability (the example is the AppGallery lane):

```javascript
import { defineReleaseOperation } from './release-policy.mjs';

export const run = defineReleaseOperation('appGalleryReady', async (adapter) => {
  return adapter.perform();
});
```

`tools/release-policy.mjs` inspects the exact declaration shape and uses bounded Node
`--check --input-type=module` parses of both the complete candidate and its independently wrapped
async-function body, without evaluating either. The complete-module parse enforces the actual
ESM async-arrow grammar; the independent declaration rejects escapes from the guarded callback.
Both parses use an empty environment, so environment preloads cannot execute candidate code.
Top-level effects, extra imports, a different lane, and guard tokens placed in comments or strings
do not satisfy admission. The checker never imports the prospective implementation. CRLF is
accepted; the declaration otherwise uses the shown format.
The callback can contain implementation code and deferred imports; module import itself neither
reads credentials nor runs the callback. Directly running the module only defines the operation.

`defineReleaseOperation(capability, execute)` returns `run({ root, environment }, adapter)`.
Each invocation checks its exact enablement flag, reloads non-secret repository readiness, rejects
consistency violations or an unapproved capability, and only then admits the adapter. Its absolute
`root` must resolve to the same repository whose policy was checked, for both direct objects and
lazy factory results; a mismatch fails with `RELEASE_ROOT_MISMATCH` before operation input is read.
The canonical directory's exact device/inode identity is captured before readiness and rechecked
after readiness, across lazy construction, and before reporting success. The callback receives a
descriptor-preserving snapshot with an immutable normalized root and non-enumerable `verifyRoot`
checkpoint, without eagerly evaluating other adapter getters or mutating the caller's object.
Factory evaluation stays inside the guarded callback. Version transactions and extraction retain
that checkpoint through their filesystem ownership checks; remote operations recheck before
effects. This binding is shared by the CLI and direct operation entry points, not an atomic
filesystem snapshot or a sandbox for injected code.
Readiness also retains the original parent custody and bytes of the release-prerequisites and
toolchain approval records. A non-enumerable verifier is composed into the same effect checkpoint,
so adapter construction cannot substitute another approved policy tree or change its contents.
`RELEASE_POLICY_CHANGED` rejects that drift without exposing private diagnostics. Legitimate
version-manifest mutations remain separate from these immutable authority documents.
Application and build profiles are captured during readiness too. The build profile remains
immutable, and every lane rejects app-profile replacement or vendor drift during adapter admission.
Only the version capability receives guard-owned profile-read and replacement operations. They use
the originally admitted app snapshot and advance its checkpoint only to the transaction's verified
owned post-image, so an authorized version edit is not mistaken for policy drift.
Reviewed production tool sources and workflow bytes consulted by readiness join that same immutable
admission snapshot. Their original parent, file identity and contents are revalidated before later
effects rather than trusting a fresh replacement directory. Content snapshots exclude standalone
`*.test.mjs` suites, but directory inventories still cover their entries.
The scanned directory inventories are also retained, including absence, names, types and entry
identities. Added workflows or executable files cannot enter an admitted operation later. Keep mutable
outputs outside reviewed code trees or under the existing generated-directory exclusions; those
explicit exclusions are preserved rather than replaced with a wildcard.
`environment` defaults to an empty object, not the process environment; only the lane's enablement
variable is read, never an enumeration of environment values. The signing and fallback lanes require
`RELEASE_SIGNING_ENABLED === 'true'`; AppGallery requires `RELEASE_AGC_ENABLED === 'true'`.
Adapters contain lazy operations: credential reads, network calls, configuration mutation, and
external writes belong inside the guarded callback, not in adapter construction or import-time code.
Blocked attempts throw without accessing the adapter; operation failures propagate unchanged.

Version mutation uses the separately returned `tagVersionReady` predicate from `releaseReadiness`,
not a new delivery capability or a signing flag. Hosted CI and HAR operations retain their own
approval predicates. An unconfigured sibling lane does not prevent an otherwise approved operation.
The policy helper is infrastructure, not a publisher, signer, version mutator, or delivery proof.

The check/review workflows remain baseline-allowed. Only the classified `build.yml` and
`release.yml` names have a dormant-workflow exception: their contents must be canonical JSON
(`JSON.stringify(document, null, 2)`, with LF or CRLF) in the YAML file, with only `name`, `on`,
`permissions`, and `jobs` at the top level. The trigger is only `workflow_dispatch` with a `null` or
empty object value, workflow permissions are `{}`, and every job has literal boolean `if: false`.
Expressions, job secret bindings, environments, and nonempty job permissions are rejected.
This deliberately narrow representation avoids guessing about YAML aliases, duplicate keys, or
conditional expressions. Making a job active restores the existing per-workflow readiness
requirement; the dormant exception is not operational approval.

There is one additional exact-shape exception for `build.yml`:
`isGuardedUnsignedWorkflow` admits only the canonical, master-only manual Windows workflow.
The readiness step precedes dependency installation, toolchain acquisition, and native execution.
It permits no environment bindings, secrets, changed checkout ref, skipped preflight, or arbitrary
upload path. This exception does not change `hostedConfigurationReady`; the CLI operation is also
guarded by `hostedCiReady`.

Unknown workflows and executable `.mjs` tools are rejected even after all capabilities become ready.
The two branch workflow names have a separate exact-shape admission contract; it does not
add a signing, native-acquisition or publication capability.
Adding classified dormant files never changes any readiness capability. The generic readiness
command checks consistency while safely blocked; `check:mysql-v1-delivery-ready` additionally
requires the delivery closure contract above. The fast CI workflow runs the generic contract for
every guarded path.

No hosted execution of the manual native workflow is recorded. PR CI does not:

- compile the `entry` HAP or `orcasql_core` HAR;
- run either module's ArkTS/Hypium tests;
- validate a target-device package.

Those gaps are tracked by [roadmap R3–R6](../roadmap.md#r3) and
[L26](../roadmap.md#l26).

---

## 3. Versioning and distribution

`tools/release-cli.mjs` composes the guarded operations without constructing their adapters before
admission. Its read-only `--inspect-code` reports concrete provider IDs and engineering blockers,
separately from configuration approval.

### Candidate-to-artifact handoff

Guarded branch promotion ends at a manually merged candidate. The existing local APP operation
also supports the independent manual path from a reviewed `master` commit: it requires a clean
checkout at an approved annotated tag, not GitHub Pro, CODEOWNERS or promotion activation.
It does not decide which preview/release lane is accepted. Its existing source/version/signing
guards are unchanged; native/device/channel bindings remain [R16](../roadmap.md#r16).

| Order | Entry point and implementation | Responsibility and result |
|---|---|---|
| Inspect independent capabilities | `npm run check:release-readiness`; `check-release-readiness.mjs` `releaseReadiness()` / `releaseConfigurationReadiness()`; `release-policy.mjs` `defineReleaseOperation()` | Configuration approval, exact operation enablement where required, and observed delivery evidence are different states. A ready local build/signing capability does not authorize hosted acquisition or publication. |
| Prepare the version before tagging | `npm run release:set-version -- --input <operator-input.json>`; `set-app-version.mjs` `run()` | Apply an explicitly approved mapping, or check it with `checkOnly:true`. Review/commit any version preparation before choosing the final annotated tag; this command does not create a tag. The promotion `version` parameter changes no manifest or version policy. |
| Pin the reviewed final source | Owner-created annotated tag and clean checkout; applicable source/native/device checks | The tag identifies the selected committed source. Final acceptance is separate from the promotion-head validation; do not modify version files after tagging and expect the APP build to accept the dirty checkout. |
| Build and inspect the unsigned APP | `npm run release:app:build -- --input <operator-input.json>`; `release-cli.mjs` `runReleaseCli()` -> `build-app.mjs` `run()` -> `runHvigor()` and `app-release-artifact.mjs` `inspectAppArchive()` / `createAppManifest()` | New unsigned APP plus source/tag/version-bound `manifest.json` under `.release-output/`; no signature or upload. The public build profile stays unsigned. |
| Sign and verify the same artifact | `npm run release:sign -- --input <operator-input.json>`; `materialize-signing.mjs` `run()` -> `release-credentials.mjs` `signVerifiedArtifact()` and the SDK signing provider | Independently admitted credentials, artifact bytes, certificate/Profile and APP manifest checks. `release:app:local` / `invoke-local-app-release.ps1` composes build and shared signing with masked password input, but never uploads. |
| Complete final package acceptance and channel handoff | Verified signed APP/manifest and separately authorized manual AGC procedure; `agc-publish.mjs` `run()` remains guarded by its independent capability | A signature or upload response is not device acceptance, review approval or publication. Automated AGC publication has no complete default wire binding; the dormant `release.yml` describes HAR delivery, not this APP route. |

Operator input files are non-secret, explicit requests, not assumed pre-existing examples.
The approved tag grammar/mappings, input contracts and local invocation are documented in
[release prerequisites](release-prerequisites.md) and
[contributing: local APP release](../contributing.md#local-app-release-with-manual-agc-upload).
The diagram summarizes this boundary; it does not turn unestablished execution into success.

The available operation implementations are:

| Operation | Implemented behavior and bound |
|---|---|
| `setup-harmonyos.mjs` | Approved local archive or exact public HTTPS acquisition, digest/layout/platform checks, bounded ZIP/TAR/gzip extraction, and optional build in the same resolved child environment; no authenticated acquisition, cache, or `GITHUB_ENV` persistence |
| `build-unsigned.mjs` | Guarded setup followed by fixed ohpm/Hvigor commands, isolated child environment, unchanged source identity, unsigned HAP layout checks, and a HAR/HAP digest manifest; no signing, `.app` publication package, or AGC upload |
| `build-app.mjs` | Installed Windows SDK, clean annotated source, fixed unsigned release APP build, package/metadata checks and a source-bound manifest; no hosted acquisition or credentials |
| `set-app-version.mjs` | Approved explicit capture/literal mappings for the supplied tag name; no tag creation or guessed version arithmetic; per-file atomic replacement, lock, and error rollback |
| `release-har.mjs` | Concrete public GitHub REST draft-HAR reconciliation with immutable tag/source and returned digest checks; conflicts, moved tags, and incompatible existing assets fail |
| `materialize-signing.mjs` / `run-fallback-signing.mjs` | Shared HAP/APP SDK signing with pinned API-24/JBR identities, private credential files, certificate/Profile verification, APP manifests and independently guarded fallback |
| `agc-publish.mjs` | Guarded publication orchestration, digest/status verification, bounded retry/polling, deduplication, and conflict handling through a provider; no complete default AppGallery wire binding |

Ordinary release-artifact processing retains its 512 MiB/non-ZIP64 limits.
Toolchain contracts may explicitly select `storage: "file-backed-zip-v1"` to use the locked
`yauzl` reader in `toolchain-zip.mjs`. This path hashes an on-disk archive, validates ZIP64
metadata before extraction, streams each member with size/CRC32 checks, and retains bounded
metadata rather than whole archive/member buffers. Its maximum ceilings are 4 GiB archive,
12 GiB expanded, 150,000 entries, and 512 MiB per member; the current candidate contract is
tighter. Public downloads use bounded chunks, a timeout, and an exclusive staging file.
Both paths reject links and unsafe names; toolchain members may contain ordinary spaces.
Cleanup refuses modified or unidentifiable output rather than deleting unrelated data.

The required `hvigorw`, `node`, and `ohpm` roles must name distinct archive-relative file
paths, ignoring case under the portable archive rules; duplicates fail before archive acquisition
or extraction. Linux/macOS runner contracts also require executable tool entries before extraction,
even when no build is requested; Windows runners are exempt from this POSIX-bit check.
This supported-input contract does not establish compatibility with an unverified real
distribution. The setup action calls the same CLI; workflows name explicit
owner-provided non-secret input files. The exact input schemas, owner responsibilities, and
operation sequence are documented in [`release-prerequisites.md`](release-prerequisites.md) and
[`toolchain-evidence.md`](toolchain-evidence.md). Version updates are not a multi-file
power-failure-atomic transaction.
The version transaction retains the exact opened lock identity and does not remove a replacement
owner's lock when the operation finishes. A changed lock is an explicit cleanup failure, not a
successful release of transaction ownership.
Before staging any file, it captures the parent directory chains for every requested change.
Each chain is revalidated for staging, replacement, rollback and cleanup. An unchanged target can
still be rolled back when another target's parent is replaced, but foreign replacement trees and
their copied staging files are preserved; the independently owned root lock can still be released.
Version manifests additionally retain an opaque parent-custody checkpoint with their initial
bounded read, before other manifests are read. Replacement carries that checkpoint forward rather
than admitting a new same-content parent as its baseline. Ordinary reader result fields stay unchanged.
The original file's exact identity is retained too: same-byte replacement inodes are not adopted.
Staging captures identity from the creation descriptor; commit verifies the original and staged
files, rollback verifies the owned committed inode, and cleanup removes only a matching staged inode.
Unknown creation/close outcomes and foreign copies remain explicit failures rather than unsafe deletion.
Completed transactions return identity-bound post-image snapshots after cleanup. An equal-content
replacement during cleanup cannot become the next app-profile baseline. Immutable admission inputs
remain checked during version changes; per-target custody still governs rollback, allowing an
independently owned root lock to be released when an app directory is displaced.

Nested extraction destinations create and revalidate missing parents one component at a time.
Both the buffered extractor and file-backed ZIP path share the same exclusive-directory ownership
mechanism; existing parents are preserved, and replaced ancestors stop use or cleanup.
Setup retains the extraction helper's identity-bound cleanup handle for later validation or build
failures, including the extracted entries' identities and file digests. Setup checks the extracted
tree before executing the optional build; cleanup refuses changed ownership or unrelated entries
instead of recursively deleting foreign data. Only newly created empty parents are removed during
rollback. The bounded manifest counts files and explicit/implicit directories against the
selected extractor's entry limit, and validation streams directory membership. File-backed ZIP
preflight includes implicit ancestors in this budget and rejects inconsistent path casing before
creating the destination. These checks detect observed filesystem changes, not an atomic OS
execution lock.
If downloaded-archive cleanup fails after extraction, setup cleans the owned extraction before
rejecting and preserves each failure if cleanup also fails. ZIP descriptor closure completes before
the extraction result is returned or a staging archive is removed.
Download ownership comes from the exclusive creation handle, not a later pathname lookup.
The downloader returns identity-bound validation/cleanup, and extraction checks that same identity
before opening the archive. A replaced staging path is preserved, even if its bytes are identical.
`build-unsigned` retains the setup cleanup handle and removes the unchanged toolchain before
returning a successful artifact report. Failed builds clean the unchanged toolchain and owned
staging output. Toolchain cleanup is attempted at most once; its failure rejects the build and
rolls back unchanged output. Modified or foreign entries are preserved with an explicit cleanup
error. Artifact staging reuses the buffered
extractor's ownership checks and total 512-MiB output budget, including the manifest.
Launch exceptions and nonzero build exits use controlled diagnostics before cleanup.
HTTPS acquisition rejects trailing-dot hostnames, `localhost`, and its subdomains without
rewriting the approved URL.
These hostname checks are not DNS-resolution or public-reachability certification.
Archive and HAR fetch results project required status/body fields inside their fixed-diagnostic
error guards before consumption. Unused error bodies are not read; successful native response
streams retain their receiver and existing byte/time bounds.
Stream chunks must be native `Uint8Array`/`Buffer` bytes. Intrinsic byte length is compared with the
remaining budget before allocating an owned copy; caller-supplied length and conversion hooks
cannot bypass accounting.

Draft HAR reuse is bound to the independently verified annotated tag and its immutable commit,
not the existing draft's `target_commitish` metadata. A matching metadata string cannot override
a moved remote tag or disambiguate multiple drafts. Identical existing assets are reused without
another upload. The app-owned identical-draft policy also requires the returned release title to
equal the requested tag, matching creation; a conflicting title is rejected rather than renamed.
Repository app/package manifests and the packaged HAR manifest all use fatal UTF-8 decoding before
JSON5 parsing and identity checks; malformed bytes are not silently repaired before credential access.

Every fallback provider must implement `confirmFallbackTrigger`. The operation awaits a matching
positive confirmation before signing or credential staging; a caller-supplied primary outcome
alone cannot authorize fallback.
The concrete SDK fallback additionally requires the existing complete signing
credential/materialization contract and five distinct approved credential-file mappings before
provider effects. This is specific to `harmonyos-sdk-hap-sign-tool-v1`; generic fallback providers
retain their independent lane and no new approval fields are inferred.

Credential and SDK provider exceptions become fresh `ReleaseOperationError` instances with an
explicitly controlled code and canonical static message. An exported error class is not a trust
signal: private messages, stacks, causes, and metadata are not propagated. Unknown or unreadable
codes fail safely, while established signature, fallback, timeout, and admitted-root codes remain
available to callers. Error-code inspection does not invoke provider accessors.
Operation-time approval reads use the same bounded repository custody checks as preflight
(1 MiB); the default publication campaign reader keeps the executor's 4 MiB bound and strict
UTF-8/JSON decoding. Explicit injected campaign-reader and validator interfaces remain supported.
Signed/published artifacts must remain single-link files at every hash identity snapshot. Owned
no-clobber hard-link promotion briefly has two owned names; the public receipt is returned only
after verified private cleanup and a fresh single-link hash of the published artifact. Uncertain
outputs or foreign aliases are not deleted to manufacture success.
Signing applies a fixed 512 MiB local engineering ceiling before input opens or provider work and
again to staged, signed and final output snapshots. Private staging copies use bounded small chunks
and the pinned extent/digest rather than an unbounded bulk copy. Publication-only hashing retains
its independent approved limits; this signing ceiling is neither a Huawei platform limit nor an OS
quota on a running native process.
Signing also pins the full absolute output-parent chain, including permitted destinations outside
the repository, and revalidates it around preparation, link promotion, cleanup and final hashing.
An observed namespace change rejects the receipt without deleting uncertain output; this does not
make path-based promotion atomic.
Structured provider results are also read and validated inside the guarded exception seam.
Signing, fallback confirmation, and publication consume plain validated copies, not provider-owned
getters or proxies that could throw private diagnostics during later field access.
`providerCall(label, operation, validate)` awaits the operation-specific validator inside that
guard. By default it accepts primitive/void values and genuine `Buffer` results; other
object/function results require an explicit validator. Credential and authentication byte transfers
use bounded native copies and cleanup rather than calling methods supplied by the returned object.
Publication polling and retry delays race the remaining operation deadline and dispose the timer
on settlement. Expiry rejects and clears owned credentials/tokens without issuing subsequent
requests; it does not claim to cancel an uncooperative injected sleep promise.
Automatic retries are limited to the local readback operations `lookup`, `status` and
`verifyPublication`. The caller may select a subset, including none; the validated selection is
captured once. Authentication, upload negotiation, upload and publication cannot be opted into
automatic replay. Approved retry statuses and counts still apply, and this local policy does not
establish a remote service's idempotence.
Elapsed publication deadlines use `performance.now()` or an explicitly injected `monotonicNow`;
wall-clock `now` remains reserved for token expiry. Invalid or decreasing elapsed-clock readings
fail closed. Each request captures a deadline clipped to the overall budget, installs its timer
before invoking the provider, and rechecks elapsed time after response validation. A completion at
or beyond that deadline is rejected before accepting its status, retry or success, even if an
overdue timer has not run. Timeout cleanup includes already-projected authentication tokens.
This rejects late completion; it cannot preempt synchronous provider code or undo remote effects.
Upload-origin admission captures a normalized HTTPS origin set, and response checks
use that same set, so host casing/default-port forms work without permitting unapproved authorities
or configuration paths, credentials, queries or fragments.

The SDK binding is implemented and tested without real signing. Actual credentials, profiles,
owner approvals, signed artifacts, and physical observations remain separate. AppGallery inspection
reports three concrete unresolved contracts: HarmonyOS HAP/package support, remote digest and
final-publication read-back schemas, and atomic same-tag idempotency/retry semantics. Review
submission is not treated as publication.

There is no active tag-driven release workflow or checked-in proof of completed publication.

- `AppScope/app.json5` is fixed at `versionName: "1.0.0"` and
  `versionCode: 1000000`.
- `orcasql_core/oh-package.json5` is fixed at package version `1.0.0`.
- `entry/oh-package.json5` consumes `@arkdb/mysql` through
  `file:../orcasql_core`.
- Root `build-profile.json5` has no signing configuration.
- No active workflow creates a GitHub Release, signs an application package, or uploads to AppGallery.

[`release-prerequisites.md`](release-prerequisites.md) records the unresolved non-secret Phase 0
inputs. The readiness guard preserves each lane's safe blocked state independently. Local entry
points now exist, but the aggregate still requires approved configuration, immutable tagged
availability, executed campaign/signed-smoke evidence, and publication certification. Offline
success does not complete those remaining parts of R7-R13 or prove an operational hosted release.

The implementation order, external prerequisites, and unresolved platform questions are maintained
only in [roadmap §4.6](../roadmap.md#46-build--release) and
[§5 Build and release](../roadmap.md#build-and-release).

### Campaign and offline evidence tools

`mysql-v1-campaign.mjs` exposes a 20-scenario inventory with concrete assertion IDs and called native
support. CLI preflight is read-only. The execution API validates current frozen identities,
purpose-bound procedures, nonce/digest-bound receipts, cancellation, and candidate evidence.
`mysql-v1-hdc-install.mjs` supplies independently admitted, pinned fixed-argument HDC installation
ports only. It does not implement launch, scenario execution, or capture; every scenario still
reports the `reviewed-default-runner` engineering blocker.
After its first stop request, the direct HDC process port allows five seconds for a terminal event,
then rejects with termination uncertainty and disposes only its owned resources. The outer executor
already had its own bounded drain; both paths preserve the uncertainty lock and never claim the
device operation or child actually stopped merely because the local await settled.
Campaign snapshots retain exact directory-chain identities as well as file digests. Original
custody is carried through the local runner context into default HDC admission and rechecked at
lock, receipt and candidate effects and cleanup. Same-byte replacement directories do not regain
custody through a fresh admission; uncertain or displaced files are preserved rather than blindly
removed. This is a local identity checkpoint, not an atomic filesystem snapshot.
The private HDC selector and actual executable bytes must match the independently reviewed
[install-approval v2 attestation](mysql-v1-evidence.md) before installation. Requests and
receipts bind the approved fixture and attestation/selector/tool digests without recording the raw
selector or tool path. Approval and executable identity are rechecked across installation;
caller-supplied tool hashes are not authority. Selector-only approved records need renewed review,
not automatic migration. `physicalDeviceIdentityVerified` remains `false`: these checks do not
verify current hardware, vendor signatures or SDK distribution trust, or replace native
observations. Digests are pseudonymous commitments, not anonymization.
Default HDC installation detaches a validated immutable request at admission and uses it for
post-execution readmission and receipt creation. Mutating the caller's request does not change the
recorded attempt, procedure or artifact identity, and the caller's object is not frozen. Changes to
canonical approval or directory custody still reject the original snapshot.
The direct port captures required private runtime scalars once inside a controlled error seam and
normalizes unexpected private HAP filesystem failures to static diagnostics. Explicit identity and
termination classifications are preserved; this complements the outer executor's existing error guard.

The compiled `CampaignRecoveryDevice.test.ets` exercises public RPC/workspace recovery through
test-only Worker/timer ports. Those deterministic tests do not establish actual ThreadWorker death,
ArkWeb render recovery, accessibility, or physical device execution.

`audit-mysql-v1-logs.mjs` and `verify-mysql-v1-migration.mjs` read explicitly supplied, bounded,
source/attempt-bound local bundles. The migration verifier compares concrete source/destination
snapshots and explicit absence probes. The log verifier checks active and retained FileSink
rotations and required privacy canaries, but reports `completeWithinScope` only for
`orcasql-filesink-v1`: native HiLog remains unsupported. File-only success cannot close full
logging acceptance. None of these tools supplies approvals or fabricates a passed campaign row;
the campaign's default-runner and `native-hilog-contract` blockers remain explicit.

---

## 4. Ownership

- Workflow YAML should remain orchestration-only; reusable local behavior belongs in `tools/*.mjs`.
- Non-secret release inputs and approval state belong in `release/config/release-prerequisites.json`; the companion
  Markdown file explains the missing decisions.
- Build and test commands are documented once in `docs/contributing.md`.
- Current automation behavior belongs here.
- Every unbuilt step, limitation, and sequencing decision belongs in `docs/roadmap.md`.
