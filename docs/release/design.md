# Build & Release — Current Design

| | |
|---|---|
| **Area** | Repository checks, local ArkTS verification, and current distribution state |
| **Code** | `.github/workflows/` · `package.json` · `tools/` · HarmonyOS build profiles |
| **Companion docs** | [../contributing.md](../contributing.md) (commands) · [../roadmap.md](../roadmap.md#46-build--release) (all pending CI/release work) |
| **Last updated** | 2026-09-20 |
| **Status** | Node checks, local ArkTS build/test commands, automated Copilot review requests, and a fail-closed release readiness guard exist; hosted ArkTS jobs, signing, and release publishing are not automated |

This document describes only the automation that exists in the repository. The proposed build,
signing, versioning, GitHub Release, and AppGallery work belongs in
[roadmap §4.6](../roadmap.md#46-build--release).

---

## 1. Pull-request automation

Two workflows exist:

| Workflow | Trigger | Behavior |
|---|---|---|
| `.github/workflows/sql-editor-checks.yml` | Pull requests and pushes that match its path filter | Sets up Node 22, installs the SQL-editor web dependencies, and runs `npm run check:sql-editor` |
| `.github/workflows/copilot-pr-review.yml` | Non-draft, same-repository pull requests when opened, marked ready, or reopened | Requests `copilot-pull-request-reviewer[bot]` through the GitHub API |

`check:sql-editor` is the current repository gate:

```text
test:architecture
  -> check:architecture
  -> Hvigor wrapper and strict Hypium runner tests
  -> release workflow/readiness tests
  -> check:ohos-tests
  -> tools/sql-editor-web tests
  -> generated CodeMirror bundle consistency check
```

It does not invoke Hvigor. Its path filter includes `orcasql_core/**`, `docs/release/**`, all
workflow files, `AppScope/app.json5`, and `build-profile.json5`, so release-sensitive changes run
the same fast Node gate.

The review-request workflow has `pull-requests: write` permission only. It skips drafts and fork
pull requests, where the repository token is read-only.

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
[`toolchain-evidence.md`](toolchain-evidence.md). The setup action and hosted workflow remain
[R3–R6](../roadmap.md#r3).

`tools/check-release-readiness.mjs` and `tools/release-workflow.test.mjs` are toolchain-free. They
validate [`release-prerequisites.json`](release-prerequisites.json) and derive independent
`hostedCiReady`, `harReleaseReady`, `signingReady`, `fallbackReady`, and `appGalleryReady`
capabilities. These describe approval/configuration, not whether implementation files may exist.
An active `build.yml` depends only on hosted CI readiness; an active `release.yml` depends on hosted
CI plus the approved tag/version and GitHub Release contracts. Primary signing configuration and
operation activation depend on `signingReady`, fallback activation depends on `fallbackReady`,
and AppGallery activation plus the application vendor depend on `appGalleryReady`. A wholly
unconfigured primary or fallback signing lane stays blocked without invalidating its complete
sibling. Shared signing references are required by either ready lane without activating the other;
a partially configured lane remains a consistency violation.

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
tests. `hvigor ERROR` remains a failure even with exit zero. Bounded archive inspection checks the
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
| `implementationAvailable` | `build.yml`, `release.yml`, versioning, primary signing, fallback signing, and AppGallery entry points exist locally and as non-empty regular Git blobs in the commit peeled from the annotated `MYSQL_V1_TAG` |
| `certificationComplete` | The existing MySQL v1 evidence CLI passes with `--require-executed --require-signed-smoke --require-appgallery-publication` |
| `deliveryReady` | All three conditions above hold |
| `implementationBlockers`, `certificationBlockers` | Missing entry points and authoritative certification failure diagnostics, separate from configuration violations |

`tools/delivery-readiness.mjs` checks availability without importing or executing delivery tools.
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
entry points in a previously tagged release.
Checker invocation failures and timeouts are certification blockers.

`check:mysql-v1-delivery-ready` requires this aggregate and reports its blockers. It is a
post-execution closure check, **not** a publishing preflight; individual capability requirements
still permit their approved lane without requiring publication to have already succeeded. The
generic command succeeds for consistent blocked configuration and never labels approvals alone
as delivery-ready. This guard does not implement delivery tooling or independently certify hosted
runner execution or GitHub Release uploads; those implementation and evidence contracts remain
outstanding.

### Dormant implementation and operation activation

The explicit tool registry distinguishes baseline tooling, offline release tests, and guarded
release source. The exact `agc-publish.test.mjs`, `materialize-signing.test.mjs`,
`run-fallback-signing.test.mjs`, and `set-app-version.test.mjs` names may contain offline tests before
external approval. This is not a wildcard exemption for arbitrary `*.test.mjs` files. Offline tests
use synthetic records and injected adapters, not real credentials or live endpoints.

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
consistency violations or an unapproved capability, and only then calls `execute(adapter)`.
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

The two existing workflows remain baseline-allowed. Only the classified `build.yml` and
`release.yml` names have a dormant-workflow exception: their contents must be canonical JSON
(`JSON.stringify(document, null, 2)`, with LF or CRLF) in the YAML file, with only `name`, `on`,
`permissions`, and `jobs` at the top level. The trigger is only `workflow_dispatch` with a `null` or
empty object value, workflow permissions are `{}`, and every job has literal boolean `if: false`.
Expressions, job secret bindings, environments, and nonempty job permissions are rejected.
This deliberately narrow representation avoids guessing about YAML aliases, duplicate keys, or
conditional expressions. Making a job active restores the existing per-workflow readiness
requirement; the dormant exception is not operational approval.

Unknown workflows and executable `.mjs` tools are rejected even after all capabilities become ready.
Adding classified dormant files never changes any readiness capability. The generic readiness
command checks consistency while safely blocked; `check:mysql-v1-delivery-ready` additionally
requires the delivery closure contract above. The fast CI workflow runs the generic contract for
every guarded path.

CI does not currently:

- compile the `entry` HAP or `orcasql_core` HAR;
- run either module's ArkTS/Hypium tests;
- validate a target-device package.

Those gaps are tracked by [roadmap R3–R6](../roadmap.md#r3) and
[L26](../roadmap.md#l26).

---

## 3. Versioning and distribution

There is no tag-driven release workflow and no published artifact.

- `AppScope/app.json5` is fixed at `versionName: "1.0.0"` and
  `versionCode: 1000000`.
- `orcasql_core/oh-package.json5` is fixed at package version `1.0.0`.
- `entry/oh-package.json5` consumes `@arkdb/mysql` through
  `file:../orcasql_core`.
- Root `build-profile.json5` has no signing configuration.
- No workflow creates a GitHub Release, signs an application package, or uploads to AppGallery.

[`release-prerequisites.md`](release-prerequisites.md) records the unresolved non-secret Phase 0
inputs. The readiness guard preserves each lane's safe blocked state independently; the aggregate
delivery-ready command remains red because entry points and executed evidence are also absent.
Neither command completes R7-R13 or proves an operational hosted release.

The implementation order, external prerequisites, and unresolved platform questions are maintained
only in [roadmap §4.6](../roadmap.md#46-build--release) and
[§5 Build and release](../roadmap.md#build-and-release).

---

## 4. Ownership

- Workflow YAML should remain orchestration-only; reusable local behavior belongs in `tools/*.mjs`.
- Non-secret release inputs and approval state belong in `release-prerequisites.json`; the companion
  Markdown file explains the missing decisions.
- Build and test commands are documented once in `docs/contributing.md`.
- Current automation behavior belongs here.
- Every unbuilt step, limitation, and sequencing decision belongs in `docs/roadmap.md`.
