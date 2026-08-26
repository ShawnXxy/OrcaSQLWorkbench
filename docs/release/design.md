# Build & Release — Current Design

| | |
|---|---|
| **Area** | Repository checks, local ArkTS verification, and current distribution state |
| **Code** | `.github/workflows/` · `package.json` · `tools/` · HarmonyOS build profiles |
| **Companion docs** | [../contributing.md](../contributing.md) (commands) · [../roadmap.md](../roadmap.md#46-build--release) (all pending CI/release work) |
| **Last updated** | 2026-08-26 |
| **Status** | Node checks, local ArkTS build/test commands, and automated Copilot review requests exist; hosted ArkTS jobs, signing, and release publishing are not automated |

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
  -> check:ohos-tests
  -> tools/sql-editor-web tests
  -> generated CodeMirror bundle consistency check
```

It does not invoke Hvigor. Its path filter includes `orcasql_core/**`, so core-only changes run the
same fast Node gate.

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

The implementation order, external prerequisites, and unresolved platform questions are maintained
only in [roadmap §4.6](../roadmap.md#46-build--release) and
[§5 Build and release](../roadmap.md#build-and-release).

---

## 4. Ownership

- Workflow YAML should remain orchestration-only; reusable local behavior belongs in `tools/*.mjs`.
- Build and test commands are documented once in `docs/contributing.md`.
- Current automation behavior belongs here.
- Every unbuilt step, limitation, and sequencing decision belongs in `docs/roadmap.md`.
