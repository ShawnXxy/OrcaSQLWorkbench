# Build and release

A source change is not a released package. Version preparation, building, signing, device checks, and publication are separate steps.

This guide explains the main paths. The [implementation reference](implementation-reference.md) contains the detailed contracts and failure handling.

## Current state

| Part | What exists | Current limit |
|---|---|---|
| Pull-request checks | Node regressions, signing-material checks, and trusted branch-policy checks | These checks do not compile ArkTS or prove device behavior. |
| Local APP release | Build, package inspection, shared signing, and signature verification | The owner supplies approved inputs and completes the manual AGC handoff. |
| Branch promotion | Fixed-source promotion PRs | Guarded by `BRANCH_PROMOTION_ENABLED`, public-repository identity, and active rulesets; disabled until activated. |
| Version preparation | Version planning, shared code allocation, and version-only PRs | `release/config/version-automation.json` and the RC-compatible `tagPattern` are approved; activation via `RELEASE_VERSIONING_ENABLED` and live verification are separate. |
| Hosted builds | A guarded manual unsigned HAP build that verifies and copies the pinned ArkDB HAR | Approved acquisition and hosted execution remain unestablished. |
| Publication | Retired Workbench HAR publication and guarded AppGallery orchestration | Driver publication belongs to ArkDB; there is no active APP publishing workflow or complete default AppGallery provider. |

Open work and activation requirements belong in [roadmap §4.6](../roadmap.md#46-build--release).

## Terms

| Term | Meaning |
|---|---|
| Candidate | The exact source commit selected for the next package. |
| Baseline | The annotated stable tag and exact commit used to calculate a new version. |
| Version PR | A PR that proposes version metadata for review, not publication. |
| `versionName` | The readable APP version, such as `0.1.2`. |
| `versionCode` | The increasing APP number shared by preview and stable preparations. |
| Annotated tag | A release label saved as a Git tag object for the final reviewed commit. |
| Ledger | The saved record of assigned source, baseline, tag, version, and code identities. |
| Manifest | A record that links a package and its hash to the tagged source. |
| Receipt | A record that binds an operation to its source, inputs, and run attempt. |

The package types have different uses:

| Type | Use |
|---|---|
| APP | Application package for the approved AGC handoff. |
| HAP | Application module used by development and target-device checks. |
| HAR | Reusable library package, including `@arkdb/mysql`. |

AGC means AppGallery Connect. ArkDB keeps its own upstream version; application version preparation does not change the imported HAR.

<a id="local-app-packaging-and-shared-signing"></a>
<a id="candidate-to-artifact-handoff"></a>

## Manual APP release

This path uses the installed Windows DevEco toolchain. It does not require branch-promotion activation.

```mermaid
flowchart TD
    accTitle: Manual APP release
    accDescr: Prepare versioned source, build and sign the APP, complete approved HAP device checks, then complete the manual AGC handoff.
    Review["Review the code"] --> Version["Prepare and commit the version"]
    Version --> Tag["Tag the final reviewed commit"]
    Tag --> Build["Build and inspect the unsigned APP"]
    Build --> Sign["Sign and verify the APP"]
    Sign --> Device["Complete the approved HAP device checks"]
    Device --> Handoff["Complete the manual AGC handoff"]
```

The final tag must include the committed version change. The build requires a clean checkout at that tag.

The local launcher builds and signs the APP. It does not upload the package.

Device checks use separately approved HAP inputs. The APP file remains the package for manual AGC upload.

Keep the submission and publication records. A successful upload is not proof of publication.

For commands and private signing inputs, use [Local APP release with manual AGC upload](../contributing.md#local-app-release-with-manual-agc-upload).

<a id="branch-lifecycle-and-promotion-boundary"></a>
<a id="3-versioning-and-distribution"></a>

## Guarded version preparation

This workflow is disabled by default. A successful push check does not enable it.

| Branch | Role | Version workflow result |
|---|---|---|
| `master` | Develop and integrate changes | Propose the next version. Do not reserve a code or open a version PR. |
| `stage` | Hold a selected preview candidate | Prepare an RC tag and code through a version-only PR. |
| `release/<version>` | Hold the matching stable candidate | Prepare the stable version through a version-only PR. |

Promotion selects a fixed commit. New commits on `master` do not enter the selected preview automatically.

Changes to app labels or release configuration can be promoted without other code changes. Generated version changes alone do not create a promotion.

```mermaid
flowchart TD
    accTitle: Guarded version preparation
    accDescr: After successful push checks, verify activation, source, and controls. Propose a version or open a version-only PR for review.
    Trigger["Eligible push checks pass"] --> Enabled{"Version automation enabled?"}
    Enabled -->|No|Stop["Stop without remote writes"]
    Enabled -->|Yes|Controls{"Source and controls pass?"}
    Controls -->|No|Stop
    Controls -->|Yes|Plan["Read the candidate and version ledger"]
    Plan --> Branch{"Branch"}
    Branch -->|master|Proposal["Propose a version only"]
    Branch -->|stage|Preview["Select a preview tag and code"]
    Branch -->|release|Stable["Select a stable tag and code"]
    Preview -->Reserve["Save the allocation"]
    Stable -->Reserve
    Reserve -->PR["Open a version-only PR"]
    PR -->Owner["Owner reviews and merges"]
    Owner -->Versioned["Versioned source, not a publication"]
```

The diagram shows the main paths. Every failed check stops its operation.

An existing matching PR is reused. A candidate that already contains its assigned metadata needs no new version PR.

### Version rules

| Commit message | Minimum change |
|---|---|
| `fix`, `perf`, or `revert` | Patch |
| `feat` | Minor |
| `!`, `BREAKING CHANGE:`, or `BREAKING-CHANGE:` | Major, including before `1.0` |

Header types ignore case. Breaking-footer tokens remain uppercase.

Maintenance-only conventional commits do not cause a release. An unclassified commit causes a patch proposal and a visible warning.

Preview identity belongs in the Git tag. For example, `v0.1.2-rc.1` uses native APP `versionName` `0.1.2`.

The ledger assigns codes across both release types. Stable preparation does not reset the code counter.

RC numbers also account for existing annotated tags and explicit mappings. A new ledger does not reset assigned RC names.

Existing stable mappings reserve their version names, even before tag publication.

### Failed preparations

Keep existing ledger entries. Do not delete them to recover a code.

Creation stops if the next ledger exceeds its reader's limits. Existing assignments remain available for recovery.

A retry keeps the same source, tag, and code. A new candidate cannot reuse an assigned stable version.

The ledger records the original baseline. Reruns keep that baseline after another lane publishes.

A new validated attempt can update the existing PR's receipt. Its source, version metadata, and commit stay unchanged.

The planner skips assigned stable versions. It advances the calculated version by patch steps when needed.

For example, an assigned `v0.1.1` makes the next fix candidate propose `0.1.2`, even before `v0.1.1` is tagged.

This workflow does not create release tags, build packages, sign files, or publish anything.

Use the [owner input contract](release-prerequisites.md#automated-version-preparation-contract) before activation. Use [queue recovery](release-prerequisites.md#queued-preparation-recovery) for canceled runs.

<a id="1-pull-request-automation"></a>
<a id="2-arkts-build-and-tests"></a>
<a id="trusted-policy-and-candidate-test-boundary"></a>
<a id="code-completeness-and-local-reproducibility"></a>
<a id="delivery-closure"></a>
<a id="campaign-and-offline-evidence-tools"></a>

## What the checks prove

| Command | Meaning |
|---|---|
| `npm run check:sql-editor` | Run toolchain-free regressions. No ArkTS compilation or physical-device proof. |
| `npm run check` | Add local application/test-HAP builds and the app Hypium suite against the pinned HAR. |
| `npm run check:release-readiness` | Check configuration consistency. It can pass while release operations remain blocked. |
| `npm run check:mysql-v1-code-complete` | Check implemented behavior, required coverage, native builds, and strict reports from clean committed source. |
| `npm run check:mysql-v1-delivery-ready` | Require approved configuration, tagged delivery sources, and executed device/signing/publication evidence. |

Configuration approval is permission to run a step. It is not proof that the step ran.

Version-PR policy checks can wait for the producer to finish. An unfinished run is never successful proof.

A signature does not prove device behavior. A review submission does not prove publication.

Code completeness and delivery readiness are separate results. See the [code gate](implementation-reference.md#code-completeness-and-local-reproducibility) and [delivery contract](implementation-reference.md#delivery-closure).

<a id="dormant-implementation-and-operation-activation"></a>

## Safety rules

- Keep signing credentials outside Git. Supply them only to the signing step.
- Keep the public build profile unsigned.
- Bind every package to its reviewed source, tag, and version.
- Use the trusted policy checker for source and run proof. Do not execute candidate scripts in that check.
- Stop if a selected source, input file, permission, or required approval changes.
- Preserve uncertain files and remote results for inspection. Do not overwrite them to report success.
- Inspect private temporary files if signing cleanup fails.

Each release step has separate approval and input checks. No branch name or successful test bypasses them.

The [implementation reference](implementation-reference.md#dormant-implementation-and-operation-activation) lists the exact guard, flag, and file-identity rules.

<a id="4-ownership"></a>

## Detailed references

| Need | Read |
|---|---|
| Workflow events, permissions, source proof, and code entry points | [Implementation reference](implementation-reference.md) |
| Branch selection, promotion, fixes, and commands | [Contributor guide](../contributing.md#9-development-branches-and-promotion) |
| Owner approvals, input formats, and recovery | [Release prerequisites](release-prerequisites.md) |
| SDK evidence and hosted acquisition inputs | [Toolchain evidence](toolchain-evidence.md) |
| Device campaign and acceptance records | [MySQL v1 evidence](mysql-v1-evidence.md) |
| Remaining engineering and activation work | [Roadmap](../roadmap.md#46-build--release) |

The existing [Chinese interactive guide](development-release.html) remains available. Its [editable source](development-release.workflow.json) and [license notice](development-release.LICENSE.txt) remain unchanged.
