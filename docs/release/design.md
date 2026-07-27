# Build & Release — Design (CI/CD and distribution)

| | |
|---|---|
| **Module** | `release` — cross-cutting automation: continuous build of both modules, plus a tag-driven release path for the app and the `@arkdb/mysql` HAR |
| **Code (when built)** | `.github/actions/setup-harmonyos/` · `.github/workflows/build.yml` · `.github/workflows/release.yml` · `tools/run-hvigor.mjs` · `tools/set-app-version.mjs` · `tools/agc-publish.mjs` |
| **Companion docs** | [../roadmap.md](../roadmap.md#46-build--release) *(remaining work, phase order, current limits)* · [../architecture.md](../architecture.md#5-security) (security posture) · [../contributing.md](../contributing.md#3-build) (local build commands) |
| **Last updated** | 2026-07-27 |

Nothing in CI compiles ArkTS today. [`sql-editor-checks.yml`](../../.github/workflows/sql-editor-checks.yml) runs Node-based checks on `ubuntu-latest`; [`copilot-pr-review.yml`](../../.github/workflows/copilot-pr-review.yml) requests a reviewer. Neither invokes hvigor, so a pull request can break the app build while CI stays green — the compiler only runs on a developer's Windows machine, through DevEco Studio, by hand. There is also no release path at all: no tags, no published artifacts, and no way for anyone outside this repository to obtain either the app or the driver.

This design closes both gaps with one toolchain: a **composite action** that turns a bare Linux runner into a machine that can build this project, a **`build.yml`** that exercises it on every pull request, and a **`release.yml`** that turns a `v*` tag into a signed app package in AppGallery Connect and a GitHub Release carrying the HAR.

> **Nothing in this document is built yet.** It describes the target design, not the current
> repository. The only CI that exists is the two workflows named above. The remaining work —
> phase order, dependencies, and what Huawei-side registration blocks what — is tracked in
> [roadmap §4.6](../roadmap.md#46-build--release); the resulting gaps are listed under
> [roadmap §5](../roadmap.md#5-current-limitations) as **L26**–**L29**.

> **⚠️ Verification status.** Everything in this document about **HarmonyOS Command Line Tools**, **HarmonyOS distribution rules**, and the **AppGallery Connect Publishing API** is drawn from web sources and community precedent, **not** from Huawei primary documentation or a live AppGallery account. Claims that depend on it are marked **UNVERIFIED**. [§9](#9-the-spike) defines the spike that settles them, and it is the first thing to build.

---

## 1. Goals & non-goals

### 1.1 Goals

- **Every pull request compiles both modules** — `entry` (HAP) and `orcasql_core` (HAR) — on a GitHub-hosted runner, so a broken ArkTS build fails in CI rather than on someone's desk.
- **A `v*` tag produces a release** without further manual build steps: version derived, artifacts built, signed, and uploaded.
- **The `@arkdb/mysql` HAR becomes obtainable** from a GitHub Release, delivering what [`orcasql_core/README.md`](../../orcasql_core/README.md) already anticipates — consumers moving off `file:../orcasql_core` "with no consumer change".
- **Signing material never touches the repository or a developer's machine.** It lives in GitHub secrets and is decoded into a temp directory at build time.
- **Every failure is legible, and every step is safe to re-run.** A pipeline that fails halfway must say what state it left behind.
- **Build logic lives in `tools/*.mjs`, runnable locally** — matching the existing `npm run test:ohos` convention rather than accumulating logic in YAML.

### 1.2 Non-goals (deferred)

- **Automatic submission to Huawei review.** The pipeline stops at a *draft* version in AppGallery Connect ([§7.2](#72-appgallery-connect-p4)). Submission consumes a review cycle and rejections are recorded against the app, so it stays a human decision.
- **Sideloadable app artifacts.** See [§2](#2-the-constraint-that-shapes-everything) — there is no open install path, so shipping a `.hap`/`.app` on GitHub would only generate "why won't this install?" reports.
- **Enabling release obfuscation.** It is disabled today in [`entry/build-profile.json5`](../../entry/build-profile.json5); turning it on can break reflection and dynamic loading and needs its own testing. Separate decision.
- **Running `test:ohos` in CI.** [`tools/run-ohos-tests.mjs`](../../tools/run-ohos-tests.mjs) shells out to a Windows DevEco path. Whether the Linux CLT can run `hvigorw test` headless is a [spike](#9-the-spike) question, out of scope for P1–P4.
- **Publishing the HAR to an ohpm registry.** A GitHub Release attachment first; a registry is a later, separable step.
- **Nightly or scheduled builds.** Pull request, push, and tag triggers only.

---

## 2. The constraint that shapes everything

The original request was "auto build and release so a user can download a release and install it." For the *app*, that is not achievable on this platform.

**UNVERIFIED.** HarmonyOS NEXT distribution is closed. Public delivery goes through **AppGallery**. Sideloading a `.hap` reportedly requires developer mode on the device, `hdc`, a Huawei account, and a debug/test provision profile bound to **whitelisted device UDIDs** (cap reported around 100). A `.hap` signed with an AppGallery *release* profile is meant for store delivery, not sideload.

So the design splits the ask in two:

| Product | How a user gets it | Automatable end-to-end? |
|---|---|---|
| **OrcaSQL Workbench** (the app) | AppGallery | No — CI reaches a draft version; a human submits, Huawei reviews |
| **`@arkdb/mysql`** (the HAR) | GitHub Release attachment | **Yes** — no Huawei dependency whatsoever |

This asymmetry drives the phase ordering in [§3.2](#32-four-phase-rollout). A HAR is consumed by other builds rather than installed on a device, so it is *expected* not to require release signing — which is why the library half of the ask can ship before any AppGallery paperwork exists. That expectation is load-bearing and is a [spike](#9-the-spike) question.

---

## 3. Shape and sequencing

### 3.1 Three artifacts

`build.yml` and `release.yml` share roughly thirty lines of toolchain setup, so that lives in a local composite action from day one — two consumers immediately, and the toolchain spike then iterates in exactly one file.

| Artifact | Trigger | Secrets | Purpose |
|---|---|---|---|
| `.github/actions/setup-harmonyos/action.yml` | *(called)* | none | Cache/download the Linux Command Line Tools, export `DEVECO_SDK_HOME`, run `ohpm install` |
| `.github/workflows/build.yml` | `pull_request`, `push` | **none** | Compile both modules unsigned. Proves the toolchain works with zero secrets. |
| `.github/workflows/release.yml` | `push` tag `v*`, `workflow_dispatch` | signing + AGC | Version → build → sign → GitHub Release → AGC draft |

The composite action's interface is two inputs — `clt-version` and a `token` used to fetch the mirrored archive — and two outputs: `sdk-home` (the resolved SDK path) and `hvigorw` (the resolved wrapper path). Its side effect is a working `hvigorw` on `PATH`. Steps, in order: restore cache → on miss, download the mirrored archive and unzip → `chmod +x` the binaries → append **ohpm's** directory to `$GITHUB_PATH` → `ohpm install`. `DEVECO_SDK_HOME` is deliberately *not* exported by the action; it is surfaced as the `sdk-home` output and wired by each caller through `env:`, so a workflow that needs a different SDK root is not fighting a global export.

> The `chmod +x` step is not incidental. The `Okysu` precedent ([§11](#11-references)) does it, which indicates the archive does not preserve the executable bit.

**Command Line Tools mirror.** The official download is *believed* to sit behind a Huawei developer login, so CI cannot fetch it directly (**unverified** — web-sourced, not confirmed against Huawei). The archive is mirrored to a GitHub Release on *this* repository, tagged `toolchain-clt-<version>` and marked pre-release, fetched with `GITHUB_TOKEN`. No new infrastructure and no new credential.

Mirroring it requires only the free Huawei developer account that already exists — **not** the AppGallery registration, certificates, or API client that P3 and P4 wait on. That distinction matters for sequencing: it is the reason P1 and P2 are unblocked today.

**Size risk.** The pinned `6.1.0.816` Linux archive is **2,120,842,666 bytes** — roughly **26 MB under GitHub's 2 GiB per-asset limit**. Today's mirror fits; a future CLT version plausibly will not. When that happens, the fallbacks are a split archive, a separate mirror repository, or cloud object storage — each a URL change in the composite action.

**Why not reuse someone else's mirror.** A public copy of this exact build exists at [`Okysu/harmony-auto-build`](https://github.com/Okysu/harmony-auto-build) and was verified to download anonymously (HTTP 200, no auth header sent). It is deliberately **not** used. Consuming a ~2 GB binary from a third-party account — one whose repository contains only a README and a demo workflow, so it is a demonstration rather than a maintained distribution — makes every build depend on an artifact nobody here controls or can audit. We learn from its workflow; we host our own copy.

Acknowledged friction: [§7.1](#71-github-release-p2) makes this repository's Releases page user-facing, and a pre-release is *believed* to still appear in the list (never as "Latest") — mild clutter. If that becomes annoying, the alternatives are a separate mirror repository or cloud object storage; either is a one-line URL change in the composite action. **Whether Huawei's CLT license permits mirroring is unverified** and is a [spike](#9-the-spike) question.

### 3.2 Four-phase rollout

| Phase | Delivers | Needs from Phase 0 | Gated by |
|---|---|---|---|
| **P0** | *(manual — see [§10](#10-phase-0-prerequisites))* register the app in AGC, issue cert/profile/keystore, create a Connect API client | — | — |
| **P1** | composite action + `build.yml` — every pull request compiles both modules | mirrored CLT archive (item 8) | always on |
| **P2** | `release.yml`: tag → version derivation → build HAR → GitHub Release with changelog + HAR | nothing further | always on |
| **P3** | signed `.app` build added to `release.yml` | cert, profile, keystore | `RELEASE_SIGNING_ENABLED` |
| **P4** | AGC upload → draft version | Connect API client | `RELEASE_AGC_ENABLED` |

Of the [§10](#10-phase-0-prerequisites) prerequisites, only item 8 (mirroring the CLT archive) blocks P1, and it needs nothing more than the free developer account that already exists; the AppGallery paperwork blocks P3 and P4 alone. **P2 satisfies the original ask for the library**, with zero Huawei dependency — which is why the phases are ordered this way rather than by apparent importance.

P3 and P4 are written, reviewed, and merged **before** their prerequisites arrive, held inert by the two repository variables in the last column. [§6.4](#64-secret-hygiene) defines that switch. Nothing about the pipeline changes on the day the certificates land — the variables are set to `true` and the dormant steps begin running.

---

## 4. Toolchain acquisition

A GitHub runner is a bare Linux box. This section answers: how does it become a machine that can compile this project?

### 4.1 `tools/run-hvigor.mjs`

**hvigor prints `hvigor ERROR:` on a failed assertion while exiting 0 and printing `BUILD SUCCESSFUL`.** [`tools/run-ohos-tests.mjs`](../../tools/run-ohos-tests.mjs) already discovered this and compensates for it. Any CI step that trusts hvigor's exit code inherits that landmine silently — and in a release workflow, it would ship a broken build.

So the env resolution (Windows DevEco locally, Linux CLT in CI) and the `hvigor ERROR` detection are extracted into `tools/run-hvigor.mjs`, and **both** callers are wired to it. Extracting without rewiring `run-ohos-tests.mjs` would leave a duplicate of exactly the check that matters — the worst of both.

This also matches repo convention: `sql-editor-checks.yml` inlines no logic, and `test:ohos` is `node tools/run-ohos-tests.mjs`. Workflow steps become, for example:

```
node tools/run-hvigor.mjs assembleHar --mode module -p module=orcasql_core@default -p product=default
```

**De-risking:** land the extraction as its own commit, verified by `npm run test:ohos` locally on Windows, before CI depends on it.

### 4.2 Caching and pinning

- **Exact cache key, no `restore-keys`.** Prefix fallback serves partial reuse (`node_modules`-style). For a version-pinned toolchain a near-miss is *worse* than a miss: it restores a different SDK's directory, the download step sees the path populated and skips, and the build silently uses the wrong SDK. Key on `${{ runner.os }}-clt-${{ inputs.clt-version }}`; guard the download on `cache-hit != 'true'`; cache the **extracted directory**, not the zip.
- **Cache the ohpm store separately**, keyed on a hash of `oh-package-lock.json5` — different change cadence from the toolchain.
- **Pin the CLT version exactly**, with the default living in `action.yml` so one constant feeds both the mirror URL and the cache key. Re-running an old tag should reproduce the artifact.

### 4.3 Two Node runtimes

The CLT ships its own Node. It stays scoped to the hvigor child process — prepended to `PATH` for that spawn only, exactly as [`tools/run-ohos-tests.mjs`](../../tools/run-ohos-tests.mjs) already does. `actions/setup-node` owns the runner's Node 22 for the npm checks (`package.json` declares `engines: node >=22`). Mutating the global environment is what would create a conflict; scoping avoids it.

### 4.4 Workflow hygiene

- **`permissions: contents: read`** declared explicitly on `build.yml`; `contents: write` and nothing more on `release.yml`. `copilot-pr-review.yml` already sets permissions explicitly.
- **`concurrency` with `cancel-in-progress: true` on `build.yml` only.** A superseded pull-request push should not burn minutes on a slow ArkTS compile; a release must never be cancelled mid-upload.
- **`--no-daemon` unconditionally**, matching the existing test script.
- **`build.yml` skips documentation-only changes** via `paths-ignore` (`docs/**`, `**.md`). Note this is the *inverse* of `sql-editor-checks.yml`, which uses an inclusion `paths:` allow-list — that workflow only cares about a narrow slice of the tree, whereas an ArkTS compile cares about everything *except* prose. An ArkTS compile is the most expensive job in this repository and a `README` edit should not trigger it. One caveat to confirm before making this job a required status check: on GitHub, a `pull_request` job skipped by a path filter is *reported as never having run* rather than as passing, which can block merges on filtered pull requests. `release.yml` is never path-filtered — a tag must always build.

---

## 5. Versioning

### 5.1 Derivation

A tag `v1.2.3` yields:

| Field | Value | Rule |
|---|---|---|
| `versionName` | `"1.2.3"` | tag minus the `v` |
| `versionCode` | `1002003` | `major × 1_000_000 + minor × 1_000 + patch` |

The committed values in [`AppScope/app.json5`](../../AppScope/app.json5) — `versionCode: 1000000`, `versionName: "1.0.0"` — already fit this encoding exactly, so nothing is being retrofitted. Ceiling: 999 minors, 999 patches.

**Validation runs before the build.** Reject any tag not matching `^v\d+\.\d+\.\d+$`; reject a minor or patch above 999, past which the encoding collides. Fail in seconds rather than after a ten-minute compile.

### 5.2 Patching `app.json5`

`tools/set-app-version.mjs` performs **targeted field replacement, not parse-and-rewrite.** These are JSON5 files — comments and unquoted keys are legal, so `JSON.parse` → `JSON.stringify` would strip comments and reformat the file. The script replaces only the two known fields, **then reads the file back and asserts the values landed**, so a pattern that matched nothing fails loudly instead of shipping `1.0.0` under a `v1.2.3` tag.

CI does not commit the patched file back; the edit exists only for the duration of the build.

`buildVersion: "1"` is left untouched — its role in HarmonyOS is unverified. Revisit if the spike shows it matters.

### 5.3 What the tag does *not* version

| File | Patched by CI? | Why |
|---|---|---|
| [`AppScope/app.json5`](../../AppScope/app.json5) | **yes** | what AppGallery reads |
| [`entry/oh-package.json5`](../../entry/oh-package.json5) | no | `entry` is never published; still carries the untouched DevEco template description |
| [`orcasql_core/oh-package.json5`](../../orcasql_core/oh-package.json5) | **no** | `@arkdb/mysql` is a library — its semver promises "major = breaking API change". Coupling it to the app's version would announce breaking changes that never happened. |

The HAR's version is **hand-maintained**: one line, edited in the pull request that changes the library's API, the same way an npm or cargo library works. It is **not** a per-commit counter and **not** a release-time chore — most pull requests never touch it.

Two safety nets replace memory:

1. The release job prints the HAR version in the release notes and the job summary, so it is visible at release time.
2. CI **warns** (does not fail) when files under `orcasql_core/**` changed since the previous release tag but the version field did not — internal-only changes legitimately need no bump.

Consequence, accepted deliberately: a `v1.2.3` release may attach a HAR reading `1.0.0`. That is *correct* when the library genuinely did not change. The reason to accept the extra hand-edited line is that P2 starts publishing the HAR, at which point a wrong published version number is hard to walk back.

> Today `@arkdb/mysql` has no external consumers — [`entry/oh-package.json5`](../../entry/oh-package.json5) consumes it as `file:../orcasql_core`. The cost of getting this wrong is currently theoretical. It stops being theoretical at P2.

---

## 6. Signing

**UNVERIFIED** in its central mechanism; see the crux in [§6.3](#63-mechanism-design-for-b-fall-back-to-a).

### 6.1 Why this is a phase of its own

[`build-profile.json5`](../../build-profile.json5) has `"signingConfigs": []` while the `default` product declares `"signingConfig": "default"` — a config absent from the file. DevEco injects it locally from the developer's keystore; a runner has nothing. Until this is solved, CI can only produce debug builds, which AppGallery will not accept. That is the whole of P3.

### 6.2 Inputs

All issued through AppGallery Connect in [Phase 0](#10-phase-0-prerequisites):

| Input | Form | Secret |
|---|---|---|
| Keystore | `.p12` | base64 |
| Keystore password | string | plain |
| Key password | string | plain |
| Key alias | string | plain |
| Certificate | `.cer` | base64 |
| Provision profile | `.p7b` | base64 |

The `.csr` is used only to *obtain* the certificate and is not a signing input.

**Transport.** GitHub secrets are strings, not files, so each binary is base64-encoded into a secret and decoded at build time.

### 6.3 Mechanism: design for B, fall back to A

| | Mechanism | Cost |
|---|---|---|
| **A** | hvigor signs during the build: write a `signingConfigs` entry into `build-profile.json5` at CI time from secrets, build, discard | CI mutates a tracked file and the secrets land *inside* it, so any step that dumps that file on failure leaks them |
| **B** | Post-hoc `hap-sign-tool`: build unsigned, then sign with the CLT's tool | An extra step, plus an unverified assumption |

Mechanism B, sketched — **the flags below are web-sourced and unverified**, to be confirmed against the CLT's own `hap-sign-tool` help output during the [spike](#9-the-spike):

```
java -jar hap-sign-tool.jar sign-app \
  -keyAlias "<alias>" -signAlg "SHA256withECDSA" -mode "localSign" \
  -appCertFile app.cer -profileFile app.p7b \
  -inFile unsigned.app -keystoreFile key.p12 -outFile signed.app \
  -keyPwd "<...>" -keystorePwd "<...>"
```

**The crux is unverified: whether `assembleApp` in release mode produces output at all without a `signingConfig` present.** The `Okysu` README states that release mode "requires signing certificates configured," which reads like A but does not settle it.

**Decision:** build for **B**, because it keeps secrets out of tracked files. If the spike shows `assembleApp` refuses to build unsigned, fall back to **A** and compensate by never dumping `build-profile.json5` on failure. Documented contingency, clear trigger.

### 6.4 Secret hygiene

This extends the repository's existing posture — [architecture.md §5](../architecture.md#5-security) already requires that "passwords, salts, and key material must never be logged." The same rule applies to CI.

- **`.gitignore` must gain `*.p12`, `*.p7b`, `*.cer`, `*.csr`, `*.keystore`** — *before* any material exists, so it can never be committed by accident. **This is not yet done**: `.gitignore` currently contains none of these patterns ([roadmap R1](../roadmap.md#r1)).
- **Decode into `$RUNNER_TEMP`, never the workspace**, so nothing is swept up by an artifact upload or a stray `git add`.
- **Never echo a secret, and no `set -x` in the signing step.** GitHub masks registered secrets but **not values derived from them** — a password read out of a decoded file is unmasked.
- **`release.yml` never triggers on `pull_request`** — tag push and `workflow_dispatch` only — so forks never see the secrets.

### 6.5 The release feature switch

P3 and P4 depend on Huawei material that does not exist yet. Rather than hold that work on a long-lived branch — where it rots, drifts, and gets reviewed all at once under pressure — it merges to `master` **dormant**, gated by two repository variables (Settings → Secrets and variables → Actions → *Variables*), both unset by default:

| Variable | Gates | Unblocked by Phase 0 items |
|---|---|---|
| `RELEASE_SIGNING_ENABLED` | P3 — signing the `.app` | 1–3 and 6 (certificate, profile, keystore, secrets) |
| `RELEASE_AGC_ENABLED` | P4 — AppGallery upload | 4–6 (Connect API client, App ID, secrets) |

Two variables rather than one because their prerequisites arrive separately; signing can go live while AGC is still pending.

Each has three states, and the third is the point:

| Variable | Secrets | Result |
|---|---|---|
| unset *(today)* | absent | step reports **Skipped** · job green · summary says `signing: disabled` |
| `true` | present | runs |
| `true` | absent or empty | **hard failure**, naming the missing secrets |

Without that third row, "deliberately off" and "misconfigured" look identical — a silently skipped signing step on a release you believed was signed is exactly the failure this design cannot afford.

The mechanism relies on a GitHub Actions rule: a step-level `if:` may read `vars`, but **not `secrets`**. So the variable is the condition GitHub evaluates (which is what greys the step out in the UI), and the secret check lives in the step body:

```yaml
- name: Decode signing material
  id: signing
  if: vars.RELEASE_SIGNING_ENABLED == 'true'
  env:
    KEYSTORE_P12: ${{ secrets.SIGNING_KEYSTORE_P12 }}
    KEYSTORE_PASSWORD: ${{ secrets.SIGNING_KEYSTORE_PASSWORD }}
  run: |
    set -euo pipefail
    missing=""
    [ -n "${KEYSTORE_P12:-}" ]      || missing="$missing SIGNING_KEYSTORE_P12"
    [ -n "${KEYSTORE_PASSWORD:-}" ] || missing="$missing SIGNING_KEYSTORE_PASSWORD"
    if [ -n "$missing" ]; then
      echo "::error::RELEASE_SIGNING_ENABLED=true but these secrets are empty:$missing"
      exit 1
    fi
```

Explicit `[ -n … ]` lines rather than indirect expansion (`${!name:-}`) — this is read far more often than it is written.

Downstream steps keep gating on `steps.signing.outputs.dir != ''`. A skipped step produces no outputs, so that condition already reads correctly with no special casing.

**Testability ceiling.** A `.p12` keystore can be self-generated, but the `.p7b` provision profile must be **Huawei-issued** and cannot be self-signed. There is no rehearsal for the real `hap-sign-tool` invocation. Everything around it — decode, placement, permissions, the shredder, log scrubbing, skip behaviour — is testable now. Acceptance criteria for the signing and AppGallery phases must be split along exactly that line so nobody is asked to verify something they cannot.

---

## 7. Delivery

### 7.1 GitHub Release (P2)

Carries the changelog and the `@arkdb/mysql` HAR, and links out to AppGallery for the app itself. Per [§5.3](#53-what-the-tag-does-not-version) the HAR is named for **its own** version, not the tag: `arkdb-mysql-1.0.0.har` on a `v1.2.3` release.

The signed `.app` is deliberately **not** attached. Nobody can install it ([§2](#2-the-constraint-that-shapes-everything)), so attaching it invites confusion.

**Changelog:** `gh release create --generate-notes`, built from commits and pull requests since the previous tag. No `CHANGELOG.md` to maintain and no format to design.

**Created as a draft.** [§7.2](#72-appgallery-connect-p4) already leaves a draft in AGC for a human to submit; auto-publishing the GitHub Release at that moment would announce a version that is not in the store and might be rejected in review. A draft keeps the two in step — publish it when you submit to AppGallery.

### 7.2 AppGallery Connect (P4)

**UNVERIFIED — every endpoint below is web-sourced.**

Credentials come from AGC → Users and Access → API Keys → Connect API. The client must be **Team-level** with the **App Admin** role; project-scoped clients reportedly return 403 on publish. Secrets: `AGC_APP_ID`, `AGC_CLIENT_ID`, `AGC_CLIENT_SECRET`, gated by `RELEASE_AGC_ENABLED` per [§6.5](#65-the-release-feature-switch).

| # | Call | Purpose |
|---|---|---|
| 1 | `POST https://connect-api.cloud.huawei.com/api/oauth2/v1/token` | `client_credentials` → bearer token |
| 2 | `GET /publish/v2/openapi/app-file/upload-url` | pre-signed OBS upload URL + chunking info |
| 3 | `PUT` to the OBS URL | upload the `.app` (chunked) |
| 4 | `POST /publish/v2/openapi/app-file/submit` | register the uploaded package against the version |
| — | ~~`POST /publish/v2/openapi/app-submit`~~ | **out of scope** — submission stays human |

This lives in `tools/agc-publish.mjs`, not inline `curl`: it is a stateful multi-step sequence with token handling, chunked upload, and real error paths, which is what YAML handles worst.

Review is human and reportedly takes 1–3 business days. Individual developer accounts are permitted (real-name verification required); an enterprise or mainland-China entity is reportedly not required for non-China distribution, though mainland-China release may additionally require ICP filing and software copyright registration.

### 7.3 Ordering

The two deliveries are **independent** — the HAR is a separate product from the app, which is [§5.3](#53-what-the-tag-does-not-version)'s whole argument. The GitHub Release runs **first**: it has no external dependency and cannot fail for Huawei reasons. AGC follows. Either failing fails the job, but an AGC failure does not retract the HAR release.

---

## 8. Failure handling

A release pipeline that fails halfway is worse than none at all, because the resulting state is unknown.

| Failure | Caught by | Notes |
|---|---|---|
| Malformed tag | [§5.1](#51-derivation) validation, pre-build | seconds |
| CLT mirror gone | composite action download step | clear symptom; self-mirroring ([§3.1](#31-three-artifacts)) is the mitigation |
| Build fails honestly | non-zero exit | normal |
| **Build fails while exiting 0** | [§4.1](#41-toolsrun-hvigormjs) `hvigor ERROR:` check | would otherwise ship a broken release silently |
| Version patch matched nothing | [§5.2](#52-patching-appjson5) read-back assertion | would otherwise ship `1.0.0` under `v1.2.3` |
| Signing fails | non-zero exit | must fail *without* dumping the decoded temp directory |
| AGC upload fails | non-zero exit | re-run via `workflow_dispatch`; the draft release already exists, which is fine |

The exit-0 case is the single highest-value defensive item in this design, and it exists only because [`tools/run-ohos-tests.mjs`](../../tools/run-ohos-tests.mjs) already found it the hard way.

**Partial success is the dangerous state.** The job writes a summary stating plainly what happened — version built, HAR attached, AGC uploaded or not — so a human knows whether to re-run or move on.

**Gating.** The release run re-executes `check:sql-editor` before building. It costs about a minute and catches a tag placed on a commit that never passed CI — easy to do by tagging locally and pushing the tag before the branch.

**Re-runnability.** Version derivation is a pure function of the tag. `gh release create` fails on an existing tag, so the release step checks first and updates rather than assuming a clean slate. AGC re-upload behaviour is a [spike](#9-the-spike) question.

---

## 9. The spike

**P1's real deliverable, and the first thing to build.** A throwaway branch that runs the composite action plus `assembleHar` and `assembleHap` on `ubuntu-latest`, answering:

| Question | Blocks | Fallback if the answer is bad |
|---|---|---|
| Does CLT **6.1.0.816** build a project targeting SDK **6.1.1(24)**? | everything | find or mirror a matching CLT version |
| Does building the HAR require signing material? | the P2-before-P3 ordering | P2 moves behind P3 |
| Can `assembleApp` emit unsigned output in release mode? | [§6.3](#63-mechanism-design-for-b-fall-back-to-a) | mechanism A |
| Does Huawei's CLT license permit mirroring the archive? | [§3.1](#31-three-artifacts) | private mirror, or a self-hosted runner |
| Can the Linux CLT run `hvigorw test` headless? | nothing (out of scope) | remains manual |
| What does AGC do with a re-upload of the same version? | P4 retry story | manual cleanup between retries |
| Do the AGC Publishing endpoints behave as [§7.2](#72-appgallery-connect-p4) describes? | P4 | rewrite `agc-publish.mjs` against the real API |

Nothing past P1 is worth designing further until the first three are answered.

---

## 10. Phase 0 prerequisites

Manual work only the repository owner can do. Item 8 blocks P1 and needs **only the free developer account that already exists**; items 1–6 block P3 and P4 and are the ones genuinely pending; item 7 blocks store submission rather than any CI phase; item 9 is the switch that turns the dormant work on.

1. Register the app in AppGallery Connect under bundle `dev.orcas.orcasql`.
2. Generate a `.p12` keystore and a `.csr`, then issue the release certificate (`.cer`).
3. Create a release provision profile (`.p7b`) bound to that certificate and bundle name.
4. Create a **Team-level** Connect API client with the **App Admin** role → Client ID + Client Secret.
5. Note the numeric App ID.
6. Add the nine secrets to the repository — six signing inputs ([§6.2](#62-inputs)) and three AGC credentials ([§7.2](#72-appgallery-connect-p4)).
7. Replace `vendor: "example"` in [`AppScope/app.json5`](../../AppScope/app.json5) with a real value — a placeholder that likely needs fixing before store submission.
8. Mirror the CLT archive to a `toolchain-clt-<version>` pre-release on this repository.
9. **Turn it on.** Once 1–3 and 6 are done, set `RELEASE_SIGNING_ENABLED=true`; once 4–6 are done, set `RELEASE_AGC_ENABLED=true` ([§6.5](#65-the-release-feature-switch)). No code change — the steps are already merged and tested.

---

## 11. References

| Source | Use | Status |
|---|---|---|
| [`Okysu/harmony-auto-build`](https://github.com/Okysu/harmony-auto-build) (MIT) | Headless HarmonyOS GitHub Actions precedent — confirmed the `hvigorw` command set, cache-key pattern, `chmod +x` step, and the "self-host the CLT" recommendation. Also publishes the exact pinned `6.1.0.816` archive as a public release asset (verified anonymously downloadable); **deliberately not consumed** — see [§3.1](#31-three-artifacts) | README read directly; `demo.yml` not yet read |
| [`AngChow/harmony-agc-publish`](https://github.com/AngChow/harmony-agc-publish) | AGC publish automation precedent | **not yet inspected** |
| [AGC Connect API introduction](https://developer.huawei.com/consumer/en/doc/app/agc-help-connect-api-introduction-0000002270974725) | Official publishing API reference | **not yet fetched** |
| [architecture.md §5](../architecture.md#5-security) | Repository security posture that [§6.4](#64-secret-hygiene) extends | in-repo |
| [docs/contributing.md § Build](../contributing.md#3-build) | The local build commands CI must reproduce | in-repo |
