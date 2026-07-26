# Build & Release — Implementation Plan

| | |
|---|---|
| **Module** | `release` — cross-cutting automation: continuous build of both modules, plus a tag-driven release path for the app and the `@arkdb/mysql` HAR |
| **Design** | [design.md](./design.md) · [../architecture.md](../architecture.md#5-security) (security posture) · [../README.md](../README.md#build) (local build commands) |
| **Roadmap context** | Cross-cutting — not a product milestone. Phases are numbered **within this module** (P1…P4) with no cross-module phase dependencies ([../roadmap.md](../roadmap.md)) |
| **Last updated** | 2026-07-26 |

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development
> (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** every pull request compiles the ArkTS app on CI, and pushing a `v*` tag produces a
versioned draft GitHub Release carrying the `@arkdb/mysql` HAR, plus a signed `.app` uploaded to a
draft version in AppGallery Connect.

**Architecture:** three artifacts. A local composite action
`.github/actions/setup-harmonyos/action.yml` turns a bare ubuntu runner into a machine that can run
`hvigorw`, by restoring or downloading a Command Line Tools archive we mirror on this repo's own
Releases page. `build.yml` consumes it on every PR with no secrets. `release.yml` consumes it on tag
push with secrets, derives the version from the tag, signs, and publishes. Shared Node logic lives in
`tools/*.mjs` so it is unit-testable and runnable locally — YAML holds no logic.

**Tech Stack:** GitHub Actions (composite action + two workflows) · Node ≥22 ESM (`.mjs`, `node:`
imports, `node --test`) · HarmonyOS Command Line Tools 6.1.0.816 (`hvigorw`, `ohpm`,
`hap-sign-tool`) · `gh` CLI · AppGallery Connect Publishing REST API.

---

## Global Constraints

Every task's requirements implicitly include this section.

- **Node ≥ 22** (`package.json` `engines.node: ">=22"`). Tools are ESM `.mjs` using `node:` prefixed
  imports.
- **Test convention:** `tools/<name>.test.mjs` sits beside `tools/<name>.mjs`, imports
  `assert from 'node:assert/strict'` and `test from 'node:test'`, and uses flat top-level
  `test('sentence-case description', () => {…})` calls — no `describe` blocks.
- **Every new tool test gets its own `test:*` script in `package.json` and is appended to
  `check:sql-editor`**, which is the aggregate gate CI runs.
- **House style for tools:** pure exported functions take strings and return values; one impure
  orchestrator does the I/O; private helpers stay unexported. See
  [`tools/check-architecture.mjs:196-241`](../../tools/check-architecture.mjs).
- **Pure functions must take `platform` as an argument, never read `process.platform`, `path.sep`, or
  `path.delimiter`.** Tests for the Windows branch run on the Linux CI runner; `join` and
  `path.delimiter` are host-dependent, so use `win32.join` and derive `;` / `:` from the `platform`
  argument. Getting this wrong produces a test that passes locally and fails in CI.
- **Toolchain version is pinned exactly:** CLT `6.1.0.816`, declared once as the `clt-version` default
  in `action.yml`, feeding both the mirror URL and the cache key. Project SDK is `6.1.1(24)`
  ([`build-profile.json5:11-12`](../../build-profile.json5)) — the mismatch is a spike question.
- **`--no-daemon` on every hvigor invocation**, applied centrally in `tools/run-hvigor.mjs`.
- **Cache keys are exact, with no `restore-keys`.** A prefix hit would restore a different SDK, the
  download step would see a populated directory, and the build would silently use the wrong
  toolchain ([design §4.2](./design.md#42-caching-and-pinning)).
- **Never echo a secret and never `set -x` in a step that touches signing material.** GitHub masks
  registered secrets but not values *derived* from them ([design §6.4](./design.md#64-secret-hygiene)).
- **The `secrets` context is not available to `jobs.<id>.steps[*].if`.** A step that must skip itself
  when a credential is absent takes the secret in `env:` and guards inside the `run:` body, exiting 0
  without setting its output; downstream steps then gate on `steps.<id>.outputs.<name> != ''`, which
  *is* a valid `if:` expression. Tasks 9 and 12 both depend on this shape.
- **Version encoding:** `major×1_000_000 + minor×1_000 + patch`; minor and patch must be ≤ 999.
- **Anything sourced from web search about Huawei, AppGallery Connect, or `hap-sign-tool` behaviour is
  UNVERIFIED** and must stay marked as such in code comments and docs until a real run confirms it.

---

## P1 — Linux toolchain and an unsigned CI build

**Objective:** every pull request compiles both modules on `ubuntu-latest`, closing the gap where CI
today runs no ArkTS compile at all.

**Blocked by:** Task 3 (mirroring the CLT archive) is manual and must be done by a human with a
Huawei developer account before Tasks 5 and 6 can run.

---

### Task 1: Ignore signing material

Added before any signing material exists, so it can never be committed by accident.

**Files:**
- Modify: [`.gitignore`](../../.gitignore)

- [ ] **Step 1: Append the signing patterns**

Add to the end of `.gitignore`:

```gitignore

# Release signing material — never commit. See docs/release/design.md §6.4.
*.p12
*.p7b
*.cer
*.csr
*.keystore
```

- [ ] **Step 2: Verify the patterns bite**

Run:

```powershell
New-Item -ItemType File -Force scratch-check.p12 | Out-Null
git check-ignore -v scratch-check.p12
Remove-Item scratch-check.p12
```

Expected: a line naming `.gitignore` and the `*.p12` rule. If `git check-ignore` prints nothing and
exits 1, the pattern did not land.

- [ ] **Step 3: Commit**

```bash
git add .gitignore
git commit -m "chore: ignore release signing material"
```

**Deliverable:** a keystore dropped in the working tree is untracked by default.

**Acceptance**
- `git check-ignore -v` reports a match for each of `.p12`, `.p7b`, `.cer`, `.csr`, `.keystore`.

---

### Task 2: Extract `tools/run-hvigor.mjs` and rewire the test runner

hvigor prints `hvigor ERROR:` on some failures **while exiting 0 and printing `BUILD SUCCESSFUL`**
([`tools/run-ohos-tests.mjs:52-62`](../../tools/run-ohos-tests.mjs)). Any CI step that trusts the exit
code inherits that landmine. This task moves the detection — and the toolchain resolution — into one
module that both the test runner and the workflows use.

The key design decision: **on non-Windows we do not guess the Command Line Tools directory layout.**
The caller must supply `HVIGORW` and `DEVECO_SDK_HOME`. The composite action (Task 4) discovers the
real layout at setup time and exports them. That keeps every unverified layout assumption in exactly
one place.

**Files:**
- Create: `tools/run-hvigor.mjs`
- Create: `tools/run-hvigor.test.mjs`
- Modify: [`tools/run-ohos-tests.mjs`](../../tools/run-ohos-tests.mjs) (rewire, do not duplicate)
- Modify: [`package.json`](../../package.json)

**Produces** (later tasks rely on these exact names):
- `resolveToolchain(env, platform) → { hvigorw, sdkHome, nodeBin, isWindows }`
- `buildEnv(env, toolchain, platform) → Record<string,string>`
- `hvigorErrorLines(output) → string[]`
- `runHvigor(args, options?) → { ok, status, output, errorLines, reason? }`
- CLI: `node tools/run-hvigor.mjs <hvigor args…>`, exit 0 only when `ok`

- [ ] **Step 1: Write the failing test**

Create `tools/run-hvigor.test.mjs`:

```js
import assert from 'node:assert/strict';
import test from 'node:test';

import { buildEnv, hvigorErrorLines, resolveToolchain } from './run-hvigor.mjs';

test('resolves the DevEco Studio defaults on Windows', () => {
  const toolchain = resolveToolchain({}, 'win32');
  assert.equal(
    toolchain.hvigorw,
    'C:\\Program Files\\Huawei\\DevEco Studio\\tools\\hvigor\\bin\\hvigorw.bat'
  );
  assert.equal(toolchain.sdkHome, 'C:\\Program Files\\Huawei\\DevEco Studio\\sdk');
  assert.equal(toolchain.nodeBin, 'C:\\Program Files\\Huawei\\DevEco Studio\\tools\\node');
  assert.equal(toolchain.isWindows, true);
});

test('honours DEVECO_HOME on Windows', () => {
  const toolchain = resolveToolchain({ DEVECO_HOME: 'D:\\DevEco' }, 'win32');
  assert.equal(toolchain.hvigorw, 'D:\\DevEco\\tools\\hvigor\\bin\\hvigorw.bat');
  assert.equal(toolchain.sdkHome, 'D:\\DevEco\\sdk');
});

test('lets an explicit DEVECO_SDK_HOME win on Windows', () => {
  const toolchain = resolveToolchain({ DEVECO_SDK_HOME: 'D:\\sdk' }, 'win32');
  assert.equal(toolchain.sdkHome, 'D:\\sdk');
});

test('refuses to guess the toolchain layout off Windows', () => {
  assert.throws(
    () => resolveToolchain({}, 'linux'),
    /HVIGORW and DEVECO_SDK_HOME must be set/
  );
});

test('uses the supplied Linux toolchain paths verbatim', () => {
  const toolchain = resolveToolchain(
    { HVIGORW: '/opt/clt/bin/hvigorw', DEVECO_SDK_HOME: '/opt/clt/sdk' },
    'linux'
  );
  assert.equal(toolchain.hvigorw, '/opt/clt/bin/hvigorw');
  assert.equal(toolchain.sdkHome, '/opt/clt/sdk');
  assert.equal(toolchain.isWindows, false);
});

test('prepends the bundled node using the target platform PATH delimiter', () => {
  const windows = buildEnv({ PATH: 'C:\\bin' }, { sdkHome: 'S', nodeBin: 'N' }, 'win32');
  assert.equal(windows.PATH, 'N;C:\\bin');

  const linux = buildEnv({ PATH: '/usr/bin' }, { sdkHome: 'S', nodeBin: 'N' }, 'linux');
  assert.equal(linux.PATH, 'N:/usr/bin');
});

test('leaves PATH alone when the toolchain bundles no node', () => {
  const env = buildEnv({ PATH: '/usr/bin' }, { sdkHome: 'S', nodeBin: '' }, 'linux');
  assert.equal(env.PATH, '/usr/bin');
});

test('exports DEVECO_SDK_HOME onto the child environment', () => {
  const env = buildEnv({}, { sdkHome: '/opt/clt/sdk', nodeBin: '' }, 'linux');
  assert.equal(env.DEVECO_SDK_HOME, '/opt/clt/sdk');
});

test('reports hvigor errors even when the build claims success', () => {
  const output = 'BUILD SUCCESSFUL in 3 s\nhvigor ERROR: Failed :entry:default@Test\n';
  assert.deepEqual(hvigorErrorLines(output), ['hvigor ERROR: Failed :entry:default@Test']);
});

test('strips ANSI colour before matching errors', () => {
  assert.deepEqual(
    hvigorErrorLines('\u001B[31mhvigor ERROR: boom\u001B[0m'),
    ['hvigor ERROR: boom']
  );
});

test('finds no errors in a clean build log', () => {
  assert.deepEqual(hvigorErrorLines('BUILD SUCCESSFUL in 12 s\n'), []);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tools/run-hvigor.test.mjs`

Expected: FAIL — `Cannot find module … run-hvigor.mjs`.

- [ ] **Step 3: Write the implementation**

Create `tools/run-hvigor.mjs`:

```js
#!/usr/bin/env node
// Shared hvigor invocation for this repo's Node tooling.
//
// Two things live here because every caller needs them and getting either wrong is silent:
//
//   1. Toolchain resolution. On Windows we default to a DevEco Studio install. Everywhere
//      else the caller's environment must already point at a Command Line Tools install --
//      .github/actions/setup-harmonyos discovers the real layout and exports it. We never
//      guess a Linux directory structure here.
//   2. Error detection. hvigor prints "hvigor ERROR:" and still exits 0 in some failure
//      modes, printing "BUILD SUCCESSFUL" alongside it, so an exit code alone is not a pass.
//
// Usage as a CLI, forwarding everything to hvigorw:
//   node tools/run-hvigor.mjs --mode module -p module=entry@default -p product=default assembleHap

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { win32 } from 'node:path';
import { pathToFileURL } from 'node:url';

const ANSI = /\u001B\[[0-9;?]*[ -/]*[@-~]/g;
const ERROR_LINE = /hvigor ERROR/;
const WINDOWS_DEVECO_HOME = 'C:\\Program Files\\Huawei\\DevEco Studio';

// Every path join below uses win32.join explicitly rather than the host-dependent join,
// so these tests give the same answer on a Linux CI runner as they do on a dev box.
export function resolveToolchain(env, platform) {
  const isWindows = platform === 'win32';

  if (isWindows) {
    const devecoHome = env.DEVECO_HOME ?? WINDOWS_DEVECO_HOME;
    return {
      hvigorw: env.HVIGORW ?? win32.join(devecoHome, 'tools', 'hvigor', 'bin', 'hvigorw.bat'),
      sdkHome: env.DEVECO_SDK_HOME ?? win32.join(devecoHome, 'sdk'),
      nodeBin: env.HVIGOR_NODE_BIN ?? win32.join(devecoHome, 'tools', 'node'),
      isWindows
    };
  }

  const missing = ['HVIGORW', 'DEVECO_SDK_HOME'].filter(name => !env[name]);
  if (missing.length > 0) {
    throw new Error(
      `HVIGORW and DEVECO_SDK_HOME must be set on ${platform} (missing: ${missing.join(', ')}). ` +
      'The setup-harmonyos composite action exports these; set them by hand for a local run.'
    );
  }

  return {
    hvigorw: env.HVIGORW,
    sdkHome: env.DEVECO_SDK_HOME,
    nodeBin: env.HVIGOR_NODE_BIN ?? '',
    isWindows
  };
}

// Scoped to the child process on purpose: the runner's own Node 22 must keep owning PATH
// for the npm checks, so we never mutate process.env.
export function buildEnv(env, toolchain, platform) {
  const delimiter = platform === 'win32' ? ';' : ':';
  const inherited = env.PATH ?? '';
  return {
    ...env,
    DEVECO_SDK_HOME: toolchain.sdkHome,
    PATH: toolchain.nodeBin ? `${toolchain.nodeBin}${delimiter}${inherited}` : inherited
  };
}

export function hvigorErrorLines(output) {
  return output.replace(ANSI, '').split('\n').filter(line => ERROR_LINE.test(line));
}

export function runHvigor(args, options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const toolchain = resolveToolchain(env, platform);

  if (!existsSync(toolchain.hvigorw)) {
    return {
      ok: false,
      status: null,
      output: '',
      errorLines: [],
      reason: `hvigorw not found at ${toolchain.hvigorw}.`
    };
  }

  // shell:true is required to run the Windows .bat, and the default install path contains
  // a space, so the command has to stay quoted on that branch.
  const command = toolchain.isWindows ? `"${toolchain.hvigorw}"` : toolchain.hvigorw;
  const result = spawnSync(command, [...args, '--no-daemon'], {
    encoding: 'utf8',
    shell: toolchain.isWindows,
    env: buildEnv(env, toolchain, platform)
  });

  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.replace(ANSI, '');
  const errorLines = hvigorErrorLines(output);

  return {
    ok: result.status === 0 && errorLines.length === 0,
    status: result.status,
    output,
    errorLines
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const result = runHvigor(process.argv.slice(2));
  if (result.reason) {
    console.error(result.reason);
    process.exit(1);
  }
  process.stdout.write(result.output);
  if (!result.ok) {
    console.error(`hvigor failed (exit ${result.status}, ${result.errorLines.length} error lines)`);
    for (const line of result.errorLines.slice(0, 15)) console.error(line.trim());
    process.exit(1);
  }
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --test tools/run-hvigor.test.mjs`

Expected: PASS, 11 tests.

- [ ] **Step 5: Rewire `tools/run-ohos-tests.mjs`**

Replace the whole file with:

```js
#!/usr/bin/env node
// Runs the ArkTS (Hypium) unit tests for each module through hvigor.
//
// Why a script instead of a plain npm script: hvigor prints "hvigor ERROR:" for a failed
// test assertion while exiting 0 and printing "BUILD SUCCESSFUL", so an exit code alone is
// not a pass. That detection, and the toolchain resolution, live in ./run-hvigor.mjs and
// are shared with CI.
//
// Usage:
//   node tools/run-ohos-tests.mjs                     both modules
//   node tools/run-ohos-tests.mjs entry               one module
//
// Windows: override DEVECO_HOME if DevEco Studio is not on the default path.
// Linux/CI: HVIGORW and DEVECO_SDK_HOME must already be exported.

import { runHvigor } from './run-hvigor.mjs';

const modules = process.argv.slice(2);
if (modules.length === 0) modules.push('orcasql_core', 'entry');

let failed = false;
for (const module of modules) {
  process.stdout.write(`\n== ${module}: ArkTS unit tests ==\n`);

  const result = runHvigor([
    '--mode', 'module',
    '-p', `module=${module}@default`,
    '-p', 'product=default',
    'test'
  ]);

  if (result.reason) {
    console.error(result.reason);
    process.exit(1);
  }

  if (result.ok) {
    console.log(`PASSED ${module}`);
    continue;
  }

  failed = true;
  console.error(`FAILED ${module} (exit ${result.status}, ${result.errorLines.length} error lines)`);
  for (const line of result.errorLines.slice(0, 15)) console.error(line.trim());
  if (result.errorLines.length === 0) {
    console.error(result.output.trim().split('\n').slice(-15).join('\n'));
  }
}

if (failed) {
  console.error('\nArkTS unit tests failed.');
  process.exit(1);
}
console.log('\nAll ArkTS unit tests passed.');
```

- [ ] **Step 6: Add the test script and wire it into the gate**

In [`package.json`](../../package.json), add to `scripts`:

```json
"test:run-hvigor": "node --test tools/run-hvigor.test.mjs",
```

and extend `check:sql-editor` so the new test runs on every PR:

```json
"check:sql-editor": "npm run test:architecture && npm run test:run-hvigor && npm run check:architecture && npm --prefix tools/sql-editor-web test && npm --prefix tools/sql-editor-web run check"
```

- [ ] **Step 7: Verify the refactor against real hvigor on Windows**

This is the step that proves the extraction did not change behaviour. It needs a local DevEco
Studio install and cannot run on CI.

Run: `npm run test:ohos`

Expected: the same `PASSED orcasql_core` / `PASSED entry` output as before the refactor, ending in
`All ArkTS unit tests passed.`

- [ ] **Step 8: Verify the aggregate gate still passes**

Run: `npm run check:sql-editor`

Expected: all sub-checks pass, including the new `test:run-hvigor`.

- [ ] **Step 9: Commit**

```bash
git add tools/run-hvigor.mjs tools/run-hvigor.test.mjs tools/run-ohos-tests.mjs package.json
git commit -m "refactor(tools): extract shared hvigor runner"
```

**Touches:** `tools/run-hvigor.mjs`, `tools/run-hvigor.test.mjs`,
[`tools/run-ohos-tests.mjs`](../../tools/run-ohos-tests.mjs), [`package.json`](../../package.json).

**Deliverable:** one module owns hvigor invocation, with the exit-0 failure mode covered by tests, and
`npm run test:ohos` behaves exactly as before.

**Acceptance**
- `node --test tools/run-hvigor.test.mjs` passes, and would pass unchanged on a Linux runner.
- `npm run test:ohos` still runs the Hypium suites on Windows.
- `run-ohos-tests.mjs` contains no `spawnSync` call and no copy of the `hvigor ERROR` regex.

---

### Task 3: Mirror the Command Line Tools archive *(manual — human required)*

**This task cannot be automated and blocks Tasks 5 and 6.** The official download sits behind a
Huawei developer account login, so a human has to fetch it once and re-host it.

**Files:** none in the repo — this creates a GitHub Release on this repository.

- [ ] **Step 1: Download the archive**

Sign in at the Huawei developer site and download `commandline-tools-linux-x64-6.1.0.816.zip`.

- [ ] **Step 2: Check the licence permits re-hosting** *(UNVERIFIED)*

Read the licence bundled with the archive. If it forbids redistribution, stop and record the finding
in [design.md §9](./design.md#9-the-spike) — the fallback is a private mirror or a self-hosted
runner, and the composite action's download step changes by one URL either way.

- [ ] **Step 3: Publish it as a pre-release**

```bash
gh release create toolchain-clt-6.1.0.816 \
  --repo ShawnXxy/OrcaSQLWorkbench \
  --title "HarmonyOS Command Line Tools 6.1.0.816 (build toolchain mirror)" \
  --notes "Mirror of Huawei's Linux Command Line Tools, consumed by .github/actions/setup-harmonyos. Not a product release." \
  --prerelease \
  ./commandline-tools-linux-x64-6.1.0.816.zip
```

- [ ] **Step 4: Verify it downloads with a token**

```bash
gh release download toolchain-clt-6.1.0.816 \
  --repo ShawnXxy/OrcaSQLWorkbench \
  --pattern 'commandline-tools-linux-x64-*.zip' \
  --dir /tmp
```

Expected: the zip lands in `/tmp`.

**Deliverable:** a stable, token-authenticated download URL for the toolchain.

**Acceptance**
- The release is marked pre-release so it never shows as "Latest" beside product releases (D7).
- `gh release download` succeeds using only `GITHUB_TOKEN`-equivalent permissions.

---

### Task 4: Composite action — `setup-harmonyos`

The action **discovers** the extracted layout rather than assuming it, because the Linux CLT
directory structure is an open spike question. On failure it prints the directory tree, so the very
first CI run answers the question instead of just failing.

**Files:**
- Create: `.github/actions/setup-harmonyos/action.yml`

**Consumes:** the `toolchain-clt-6.1.0.816` release from Task 3.
**Produces:** step outputs `sdk-home` and `hvigorw`, consumed by Tasks 6, 8, 10 and 12 as the
`DEVECO_SDK_HOME` / `HVIGORW` env pair that `tools/run-hvigor.mjs` requires.

- [ ] **Step 1: Create the action**

```yaml
name: Set up HarmonyOS toolchain
description: >
  Restores or downloads the mirrored HarmonyOS Command Line Tools, discovers the extracted
  layout, and installs ohpm dependencies. Outputs the paths tools/run-hvigor.mjs needs.

inputs:
  clt-version:
    description: >
      Command Line Tools version. Must match a toolchain-clt-<version> pre-release on this
      repository. Pinned exactly -- this one constant feeds both the download and the cache key.
    required: false
    default: '6.1.0.816'
  token:
    description: Token used to download the mirrored toolchain release asset.
    required: true

outputs:
  sdk-home:
    description: Resolved DEVECO_SDK_HOME.
    value: ${{ steps.layout.outputs.sdk-home }}
  hvigorw:
    description: Resolved hvigorw executable.
    value: ${{ steps.layout.outputs.hvigorw }}

runs:
  using: composite
  steps:
    # Exact key, no restore-keys. A prefix hit would restore a different SDK, the download
    # step below would see a populated directory and skip, and the build would quietly use
    # the wrong toolchain. See docs/release/design.md §4.2.
    - name: Restore toolchain cache
      id: cache
      uses: actions/cache@v4
      with:
        path: ${{ runner.temp }}/harmonyos-clt
        key: ${{ runner.os }}-clt-${{ inputs.clt-version }}

    - name: Download toolchain
      if: steps.cache.outputs.cache-hit != 'true'
      shell: bash
      env:
        GH_TOKEN: ${{ inputs.token }}
      run: |
        set -euo pipefail
        mkdir -p "$RUNNER_TEMP/harmonyos-clt"
        gh release download "toolchain-clt-${{ inputs.clt-version }}" \
          --repo "$GITHUB_REPOSITORY" \
          --pattern 'commandline-tools-linux-x64-*.zip' \
          --dir "$RUNNER_TEMP"
        unzip -q "$RUNNER_TEMP"/commandline-tools-linux-x64-*.zip -d "$RUNNER_TEMP/harmonyos-clt"
        rm -f "$RUNNER_TEMP"/commandline-tools-linux-x64-*.zip

    # The archive's internal layout is UNVERIFIED, so we find the pieces rather than assume
    # a path. If this step fails it prints the tree, which is how the spike gets its answer.
    - name: Resolve toolchain layout
      id: layout
      shell: bash
      run: |
        set -euo pipefail
        root="$RUNNER_TEMP/harmonyos-clt"

        hvigorw="$(find "$root" -type f -name 'hvigorw' ! -name '*.bat' | head -n 1)"
        ohpm="$(find "$root" -type f -name 'ohpm' ! -name '*.bat' | head -n 1)"
        sdk="$(find "$root" -maxdepth 4 -type d -name 'sdk' | head -n 1)"

        if [ -z "$hvigorw" ] || [ -z "$ohpm" ] || [ -z "$sdk" ]; then
          echo "::error::Could not locate hvigorw, ohpm or sdk under $root"
          echo "--- directory tree (depth 4) ---"
          find "$root" -maxdepth 4 -type d
          exit 1
        fi

        # The archive does not preserve the executable bit.
        chmod -R +x "$(dirname "$hvigorw")" "$(dirname "$ohpm")"

        echo "hvigorw=$hvigorw"   >> "$GITHUB_OUTPUT"
        echo "sdk-home=$sdk"      >> "$GITHUB_OUTPUT"
        echo "$(dirname "$ohpm")" >> "$GITHUB_PATH"

        echo "hvigorw:  $hvigorw"
        echo "sdk-home: $sdk"

    # Separate cache: ohpm dependencies change on a different cadence from the toolchain.
    - name: Restore ohpm store
      uses: actions/cache@v4
      with:
        path: |
          oh_modules
          entry/oh_modules
          orcasql_core/oh_modules
        key: ${{ runner.os }}-ohpm-${{ hashFiles('oh-package-lock.json5') }}

    - name: Install ohpm dependencies
      shell: bash
      env:
        DEVECO_SDK_HOME: ${{ steps.layout.outputs.sdk-home }}
      run: |
        set -euo pipefail
        ohpm install --all
```

- [ ] **Step 2: Commit**

```bash
git add .github/actions/setup-harmonyos/action.yml
git commit -m "ci: add setup-harmonyos composite action"
```

**Touches:** `.github/actions/setup-harmonyos/action.yml`.

**Deliverable:** one place that turns a bare runner into a HarmonyOS build machine, with the
toolchain version declared once.

**Acceptance**
- The action declares exactly two inputs and two outputs.
- The cache key has no `restore-keys`.
- Layout discovery fails loudly with a printed tree rather than silently producing empty paths.

---

### Task 5: The spike *(cannot be TDD'd — a real CI run is the test)*

This is P1's real deliverable. Its output is **recorded answers**, written back into
[design.md §9](./design.md#9-the-spike). Nothing past P1 is worth building until the first three
questions are answered.

**Files:**
- Create *(throwaway, deleted in Step 5)*: `.github/workflows/spike-toolchain.yml`
- Modify: [`docs/release/design.md`](./design.md) §9

**Consumes:** Tasks 3 and 4.

- [ ] **Step 1: Write the spike workflow**

```yaml
name: Spike — HarmonyOS toolchain

on:
  workflow_dispatch:

permissions:
  contents: read

jobs:
  spike:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: 22

      - uses: ./.github/actions/setup-harmonyos
        id: toolchain
        with:
          token: ${{ secrets.GITHUB_TOKEN }}

      - name: Q1+Q2 — build the HAR (does it need signing material?)
        continue-on-error: true
        env:
          HVIGORW: ${{ steps.toolchain.outputs.hvigorw }}
          DEVECO_SDK_HOME: ${{ steps.toolchain.outputs.sdk-home }}
        run: |
          node tools/run-hvigor.mjs --mode module \
            -p module=orcasql_core@default -p product=default assembleHar

      - name: Q1 — build the HAP in debug
        continue-on-error: true
        env:
          HVIGORW: ${{ steps.toolchain.outputs.hvigorw }}
          DEVECO_SDK_HOME: ${{ steps.toolchain.outputs.sdk-home }}
        run: |
          node tools/run-hvigor.mjs --mode module \
            -p module=entry@default -p product=default -p buildMode=debug assembleHap

      - name: Q3 — can assembleApp emit release output with no signingConfig?
        continue-on-error: true
        env:
          HVIGORW: ${{ steps.toolchain.outputs.hvigorw }}
          DEVECO_SDK_HOME: ${{ steps.toolchain.outputs.sdk-home }}
        run: |
          node tools/run-hvigor.mjs --mode project \
            -p product=default -p buildMode=release assembleApp

      - name: Q5 — can hvigorw run the Hypium tests headless?
        continue-on-error: true
        env:
          HVIGORW: ${{ steps.toolchain.outputs.hvigorw }}
          DEVECO_SDK_HOME: ${{ steps.toolchain.outputs.sdk-home }}
        run: node tools/run-ohos-tests.mjs orcasql_core

      - name: Report what was produced
        if: always()
        run: |
          echo '### Spike output' >> "$GITHUB_STEP_SUMMARY"
          echo '```' >> "$GITHUB_STEP_SUMMARY"
          find . -path ./oh_modules -prune -o \
            \( -name '*.har' -o -name '*.hap' -o -name '*.app' \) -print \
            >> "$GITHUB_STEP_SUMMARY" 2>/dev/null || true
          echo '```' >> "$GITHUB_STEP_SUMMARY"

      - name: Upload build outputs
        if: always()
        uses: actions/upload-artifact@v4
        with:
          name: spike-outputs
          path: |
            **/build/**/outputs/**/*.har
            **/build/**/outputs/**/*.hap
            build/outputs/**/*.app
          if-no-files-found: warn
```

Every build step is `continue-on-error: true` on purpose: a spike is worth more when it answers all
five questions in one run than when it stops at the first failure.

- [ ] **Step 2: Commit and push the spike branch**

```bash
git add .github/workflows/spike-toolchain.yml
git commit -m "ci: add throwaway toolchain spike workflow"
git push -u origin HEAD
```

- [ ] **Step 3: Run it and read the answers**

```bash
gh workflow run spike-toolchain.yml --ref <this-branch>
gh run watch
```

Record, from the step outcomes and the artifact listing:

| Question | Answered by | Fallback if the answer is bad |
|---|---|---|
| Does CLT 6.1.0.816 build a project targeting SDK 6.1.1(24)? | any step succeeding | pin a different CLT version in `action.yml` |
| Does `assembleHar` need signing material? | the HAR step | P2 moves behind P3 |
| Does `-p module=orcasql_core@default` resolve, given that module declares no `targets` block ([`build-profile.json5:41-44`](../../build-profile.json5))? | the HAR step | add a `targets` block to that module |
| Can `assembleApp` emit release output with `"signingConfigs": []`? | the `assembleApp` step | signing mechanism A instead of B (Task 11) |
| Can `hvigorw test` run headless? | the test step | leave `test:ohos` Windows-only; blocks nothing |

- [ ] **Step 4: Write the answers into the design**

Edit [`docs/release/design.md`](./design.md) §9: replace each question with the answer and the
evidence (run URL and date), and **remove the UNVERIFIED markers that the spike resolved**. The
design is the single source of truth for what is now known.

- [ ] **Step 5: Delete the spike workflow**

```bash
git rm .github/workflows/spike-toolchain.yml
git add docs/release/design.md
git commit -m "docs(release): record toolchain spike answers"
```

**Touches:** `.github/workflows/spike-toolchain.yml` (created then deleted),
[`docs/release/design.md`](./design.md).

**Deliverable:** §9 of the design contains answers with evidence instead of questions, and the
UNVERIFIED markers it resolved are gone.

**Acceptance**
- A run URL is cited for every answer.
- If `assembleApp` refused to build unsigned, Task 11 is marked as the chosen path and Task 10 is
  marked not-applicable — before any signing work starts.

---

### Task 6: `build.yml` — compile every pull request

**Files:**
- Create: `.github/workflows/build.yml`

**Consumes:** Task 4's composite action, Task 2's `run-hvigor.mjs` CLI.

- [ ] **Step 1: Create the workflow**

```yaml
name: Build

on:
  pull_request:
    paths-ignore: ['docs/**', '**.md']
  push:
    branches: [master]
    paths-ignore: ['docs/**', '**.md']
  workflow_dispatch:

permissions:
  contents: read

# A superseded PR push should not burn minutes on a slow ArkTS compile. Deliberately not
# set on release.yml, where a cancelled run could abort mid-upload.
concurrency:
  group: build-${{ github.workflow }}-${{ github.ref }}
  cancel-in-progress: true

jobs:
  arkts:
    name: Compile ArkTS
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      # Owns the runner's Node 22. The toolchain's bundled Node stays scoped to the hvigor
      # child process inside tools/run-hvigor.mjs, so the two never collide.
      - uses: actions/setup-node@v4
        with:
          node-version: 22

      - uses: ./.github/actions/setup-harmonyos
        id: toolchain
        with:
          token: ${{ secrets.GITHUB_TOKEN }}

      - name: Build @arkdb/mysql (HAR)
        env:
          HVIGORW: ${{ steps.toolchain.outputs.hvigorw }}
          DEVECO_SDK_HOME: ${{ steps.toolchain.outputs.sdk-home }}
        run: |
          node tools/run-hvigor.mjs --mode module \
            -p module=orcasql_core@default -p product=default assembleHar

      - name: Build app (HAP, debug)
        env:
          HVIGORW: ${{ steps.toolchain.outputs.hvigorw }}
          DEVECO_SDK_HOME: ${{ steps.toolchain.outputs.sdk-home }}
        run: |
          node tools/run-hvigor.mjs --mode module \
            -p module=entry@default -p product=default -p buildMode=debug assembleHap
```

- [ ] **Step 2: Verify on a pull request**

Push the branch and open a PR. Expected: the **Compile ArkTS** job appears and succeeds. If it
fails, the cause is a real ArkTS or toolchain problem — do not weaken the workflow to make it green.

- [ ] **Step 3: Decide whether to make it a required check**

`paths-ignore` means a docs-only PR reports the job as *never run*, and GitHub blocks merges on a
required check that never reports. Either leave it non-required, or drop `paths-ignore` and let
docs-only PRs pay the compile. Record whichever you choose in the PR description.

- [ ] **Step 4: Commit**

```bash
git add .github/workflows/build.yml
git commit -m "ci: compile ArkTS on every pull request"
```

**Touches:** `.github/workflows/build.yml`.

**Deliverable:** a PR that breaks the app build now fails CI.

**Acceptance**
- The job compiles both `orcasql_core` and `entry`.
- `permissions: contents: read` is declared explicitly.
- No secret other than `GITHUB_TOKEN` is referenced.
- Deliberately breaking an `.ets` file on a scratch branch turns the job red.

---

## P2 — Tag-driven draft GitHub Release carrying the HAR

**Objective:** pushing `v1.2.3` produces a draft GitHub Release with generated notes and the
`@arkdb/mysql` HAR attached.

**Why this phase stands alone:** a HAR is consumed by other builds rather than installed on a
device, so it is expected to need no release signing. That makes P2 **the phase that satisfies the
original "download a release" ask for the library**, with zero dependency on Huawei paperwork
([design §3.2](./design.md#32-four-phase-rollout)). If the Task 5 spike showed `assembleHar` does
need signing material, P2 moves behind P3.

---

### Task 7: `tools/set-app-version.mjs`

Derives the app version from the tag and patches `AppScope/app.json5`.

**Targeted field replacement, not parse-and-rewrite.** These are JSON5 files: trailing commas and
comments are legal, and [`build-profile.json5:21-22`](../../build-profile.json5) has a trailing comma
today. `JSON.parse` → `JSON.stringify` would silently reformat the file and drop comments. We replace
the two known fields and then read back to prove the replacement landed — a regex that matched
nothing would otherwise ship `1.0.0` under a `v1.2.3` tag with a green build.

**Files:**
- Create: `tools/set-app-version.mjs`
- Create: `tools/set-app-version.test.mjs`
- Modify: [`package.json`](../../package.json)

**Consumes:** nothing.
**Produces:**
- `deriveVersion(tag) → { versionName: string, versionCode: number }` (throws on a bad tag)
- `patchAppVersion(source, version) → string` (throws if either field failed to land)
- `readPackageVersion(source) → string` — the release job needs `@arkdb/mysql`'s own version,
  which per D9 the tag does **not** set
- `setAppVersion(tag, target?) → Promise<{ versionName, versionCode }>` — the I/O orchestrator
- CLI: `node tools/set-app-version.mjs v1.2.3`, printing `versionName` and `versionCode` as
  `KEY=VALUE` lines suitable for `>> "$GITHUB_OUTPUT"`

- [ ] **Step 1: Write the failing test**

Create `tools/set-app-version.test.mjs`:

```js
import assert from 'node:assert/strict';
import test from 'node:test';

import { deriveVersion, patchAppVersion, readPackageVersion } from './set-app-version.mjs';

const APP_JSON5 = `{
  "app": {
    "bundleName": "dev.orcas.orcasql",
    "vendor": "example",
    "versionCode": 1000000,
    "versionName": "1.0.0",
    "buildVersion": "1",
    "icon": "$media:layered_image",
    "label": "$string:app_name"
  }
}
`;

test('derives versionName and versionCode from a tag', () => {
  assert.deepEqual(deriveVersion('v1.2.3'), { versionName: '1.2.3', versionCode: 1002003 });
});

test('encodes the committed baseline identically', () => {
  assert.deepEqual(deriveVersion('v1.0.0'), { versionName: '1.0.0', versionCode: 1000000 });
});

test('encodes the widest permitted minor and patch', () => {
  assert.deepEqual(deriveVersion('v9.999.999'), { versionName: '9.999.999', versionCode: 9999999 });
});

test('rejects a tag without a v prefix', () => {
  assert.throws(() => deriveVersion('1.2.3'), /not of the form/);
});

test('rejects a two-part tag', () => {
  assert.throws(() => deriveVersion('v1.2'), /not of the form/);
});

test('rejects a pre-release suffix', () => {
  assert.throws(() => deriveVersion('v1.2.3-rc1'), /not of the form/);
});

test('rejects a minor that would carry into the major field', () => {
  assert.throws(() => deriveVersion('v1.1000.0'), /must be <= 999/);
});

test('rejects a patch that would carry into the minor field', () => {
  assert.throws(() => deriveVersion('v1.0.1000'), /must be <= 999/);
});

test('patches both version fields and nothing else', () => {
  const patched = patchAppVersion(APP_JSON5, { versionName: '1.2.3', versionCode: 1002003 });
  assert.match(patched, /"versionCode": 1002003,/);
  assert.match(patched, /"versionName": "1\.2\.3",/);
  assert.match(patched, /"buildVersion": "1",/);
  assert.match(patched, /"vendor": "example",/);
});

test('preserves the file byte-for-byte apart from the two fields', () => {
  const patched = patchAppVersion(APP_JSON5, { versionName: '1.2.3', versionCode: 1002003 });
  const restored = patched
    .replace('"versionCode": 1002003', '"versionCode": 1000000')
    .replace('"versionName": "1.2.3"', '"versionName": "1.0.0"');
  assert.equal(restored, APP_JSON5);
});

test('fails loudly when the versionCode field is absent', () => {
  const source = '{ "app": { "versionName": "1.0.0" } }';
  assert.throws(
    () => patchAppVersion(source, { versionName: '1.2.3', versionCode: 1002003 }),
    /versionCode missing/
  );
});

test('fails loudly when the versionName field is absent', () => {
  const source = '{ "app": { "versionCode": 1000000 } }';
  assert.throws(
    () => patchAppVersion(source, { versionName: '1.2.3', versionCode: 1002003 }),
    /versionName missing/
  );
});

test('reads a version out of an oh-package.json5', () => {
  const source = `{
  "name": "@arkdb/mysql",
  "version": "1.0.0",
  "main": "Index.ets"
}
`;
  assert.equal(readPackageVersion(source), '1.0.0');
});

test('fails loudly when an oh-package.json5 has no version', () => {
  assert.throws(() => readPackageVersion('{ "name": "@arkdb/mysql" }'), /no "version" field/);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tools/set-app-version.test.mjs`

Expected: FAIL — `Cannot find module … set-app-version.mjs`.

- [ ] **Step 3: Write the implementation**

Create `tools/set-app-version.mjs`:

```js
#!/usr/bin/env node
// Derives the app version from a release tag and patches AppScope/app.json5.
//
//   node tools/set-app-version.mjs v1.2.3
//
// app.json5 is JSON5: trailing commas and comments are legal (build-profile.json5:21-22 has
// one today), so parse-and-rewrite would silently reformat the file. We replace the two known
// fields and read the result back, because a regex that matched nothing would otherwise ship
// 1.0.0 under a v1.2.3 tag with a green build.
//
// Per D9 the tag versions the app only. @arkdb/mysql's version is hand-maintained, which is
// why readPackageVersion exists: the release job reports it rather than setting it.

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TAG = /^v(\d+)\.(\d+)\.(\d+)$/;
const PACKAGE_VERSION = /"version"\s*:\s*"([^"]+)"/;
const FIELD_LIMIT = 999;

const APP_JSON5 = new URL('../AppScope/app.json5', import.meta.url);

export function deriveVersion(tag) {
  const match = TAG.exec(tag);
  if (!match) throw new Error(`Tag "${tag}" is not of the form vMAJOR.MINOR.PATCH.`);

  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);

  // versionCode packs three fields into one integer, so a field wider than three digits
  // carries into its neighbour: v1.1000.0 and v2.0.0 would both encode as 2000000.
  if (minor > FIELD_LIMIT || patch > FIELD_LIMIT) {
    throw new Error(
      `Tag "${tag}" does not fit the versionCode encoding: minor and patch must be <= ${FIELD_LIMIT}.`
    );
  }

  return {
    versionName: `${major}.${minor}.${patch}`,
    versionCode: major * 1_000_000 + minor * 1_000 + patch
  };
}

export function patchAppVersion(source, version) {
  const patched = source
    .replace(/("versionCode"\s*:\s*)\d+/, `$1${version.versionCode}`)
    .replace(/("versionName"\s*:\s*)"[^"]*"/, `$1"${version.versionName}"`);

  const escapedName = version.versionName.replace(/\./g, '\\.');
  const codeLanded = new RegExp(`"versionCode"\\s*:\\s*${version.versionCode}(\\D|$)`).test(patched);
  const nameLanded = new RegExp(`"versionName"\\s*:\\s*"${escapedName}"`).test(patched);

  if (!codeLanded || !nameLanded) {
    const problems = [
      codeLanded ? null : 'versionCode missing',
      nameLanded ? null : 'versionName missing'
    ].filter(Boolean);
    throw new Error(`Could not patch app.json5 (${problems.join(', ')}).`);
  }

  return patched;
}

export function readPackageVersion(source) {
  const match = PACKAGE_VERSION.exec(source);
  if (!match) throw new Error('Package manifest has no "version" field.');
  return match[1];
}

export async function setAppVersion(tag, target = APP_JSON5) {
  const version = deriveVersion(tag);
  const path = target instanceof URL ? fileURLToPath(target) : target;
  await writeFile(path, patchAppVersion(await readFile(path, 'utf8'), version), 'utf8');
  return version;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const tag = process.argv[2];
  if (!tag) {
    console.error('Usage: node tools/set-app-version.mjs <vMAJOR.MINOR.PATCH>');
    process.exit(1);
  }
  try {
    const version = await setAppVersion(tag);
    console.log(`versionName=${version.versionName}`);
    console.log(`versionCode=${version.versionCode}`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --test tools/set-app-version.test.mjs`

Expected: PASS, 14 tests.

- [ ] **Step 5: Verify the CLI against the real file, then restore it**

```powershell
node tools/set-app-version.mjs v1.2.3
git --no-pager diff AppScope/app.json5
git checkout -- AppScope/app.json5
```

Expected: `versionName=1.2.3` / `versionCode=1002003` on stdout, and a diff touching **exactly two
lines** — `versionCode` and `versionName`. Any third changed line means the replacement is not
targeted enough; fix it before continuing.

- [ ] **Step 6: Add the test script and wire it into the gate**

In [`package.json`](../../package.json) add to `scripts`:

```json
"test:set-app-version": "node --test tools/set-app-version.test.mjs",
```

and extend the gate:

```json
"check:sql-editor": "npm run test:architecture && npm run test:run-hvigor && npm run test:set-app-version && npm run check:architecture && npm --prefix tools/sql-editor-web test && npm --prefix tools/sql-editor-web run check"
```

- [ ] **Step 7: Commit**

```bash
git add tools/set-app-version.mjs tools/set-app-version.test.mjs package.json
git commit -m "feat(tools): derive app version from release tag"
```

**Touches:** `tools/set-app-version.mjs`, `tools/set-app-version.test.mjs`,
[`package.json`](../../package.json), reads [`AppScope/app.json5`](../../AppScope/app.json5).

**Deliverable:** a tested, locally runnable version derivation with no way to silently no-op.

**Acceptance**
- A malformed tag fails in milliseconds, before any build.
- Patching changes exactly two lines of `AppScope/app.json5`.
- A manifest missing either field raises rather than returning unchanged text.

---

### Task 8: `release.yml` — draft release with the HAR

**Files:**
- Create: `.github/workflows/release.yml`

**Consumes:** Task 4's composite action, Task 7's CLI and `readPackageVersion`.
**Produces:** a job structure that Tasks 10/11 and 12 extend rather than replace.

- [ ] **Step 1: Create the workflow**

```yaml
name: Release

on:
  push:
    tags: ['v*']
  # Re-run a release whose upload failed, without cutting a new tag (D5).
  workflow_dispatch:
    inputs:
      tag:
        description: Existing tag to release, e.g. v1.2.3
        required: true

# Never triggers on pull_request, so a fork never sees the secrets added in P3/P4.
permissions:
  contents: write

jobs:
  release:
    name: Build and publish
    runs-on: ubuntu-latest
    steps:
      - name: Resolve the tag
        id: tag
        run: |
          set -euo pipefail
          tag="${{ inputs.tag || github.ref_name }}"
          echo "tag=$tag" >> "$GITHUB_OUTPUT"
          echo "Releasing $tag"

      - uses: actions/checkout@v4
        with:
          ref: ${{ steps.tag.outputs.tag }}
          # Full history: the @arkdb/mysql drift check below diffs against the previous tag.
          fetch-depth: 0

      - uses: actions/setup-node@v4
        with:
          node-version: 22

      # Fails in seconds on a malformed tag rather than after a ten-minute compile.
      - name: Derive and apply the version
        id: version
        run: node tools/set-app-version.mjs "${{ steps.tag.outputs.tag }}" >> "$GITHUB_OUTPUT"

      # Catches a tag placed on a commit that never passed CI. About a minute.
      - name: Re-run the repository checks
        run: |
          set -euo pipefail
          npm ci --prefix tools/sql-editor-web
          npm run check:sql-editor

      - uses: ./.github/actions/setup-harmonyos
        id: toolchain
        with:
          token: ${{ secrets.GITHUB_TOKEN }}

      - name: Build @arkdb/mysql (HAR)
        env:
          HVIGORW: ${{ steps.toolchain.outputs.hvigorw }}
          DEVECO_SDK_HOME: ${{ steps.toolchain.outputs.sdk-home }}
        run: |
          node tools/run-hvigor.mjs --mode module \
            -p module=orcasql_core@default -p product=default assembleHar

      # Per D9 the tag does not version the library, so the HAR is named for its own version:
      # a v1.2.3 release can legitimately carry arkdb-mysql-1.0.0.har.
      - name: Stage the HAR asset
        id: har
        run: |
          set -euo pipefail
          version="$(node -e '
            import("./tools/set-app-version.mjs").then(async m => {
              const { readFile } = await import("node:fs/promises");
              process.stdout.write(m.readPackageVersion(
                await readFile("orcasql_core/oh-package.json5", "utf8")
              ));
            })
          ')"
          built="$(find orcasql_core -path '*/outputs/*' -name '*.har' | head -n 1)"
          if [ -z "$built" ]; then
            echo "::error::assembleHar produced no .har under orcasql_core/"
            find orcasql_core -type d -name outputs
            exit 1
          fi
          mkdir -p dist
          cp "$built" "dist/arkdb-mysql-${version}.har"
          echo "version=$version" >> "$GITHUB_OUTPUT"
          echo "asset=dist/arkdb-mysql-${version}.har" >> "$GITHUB_OUTPUT"

      # A warning, never a failure: internal-only library changes legitimately need no bump.
      - name: Warn if @arkdb/mysql changed without a version bump
        continue-on-error: true
        run: |
          set -euo pipefail
          previous="$(git describe --tags --abbrev=0 --match 'v*' \
            "${{ steps.tag.outputs.tag }}^" 2>/dev/null || true)"
          [ -n "$previous" ] || exit 0

          if git diff --quiet "$previous" HEAD -- orcasql_core/; then exit 0; fi
          if git diff --quiet "$previous" HEAD -- orcasql_core/oh-package.json5; then
            echo "::warning::orcasql_core changed since $previous but its version is still \
              ${{ steps.har.outputs.version }}. Bump orcasql_core/oh-package.json5 if the API moved."
          fi

      # gh release create fails on an existing tag, so re-runs (D5) must update instead.
      - name: Create or update the draft release
        env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          TAG: ${{ steps.tag.outputs.tag }}
          HAR_VERSION: ${{ steps.har.outputs.version }}
          ASSET: ${{ steps.har.outputs.asset }}
        run: |
          set -euo pipefail
          if ! gh release view "$TAG" >/dev/null 2>&1; then
            gh release create "$TAG" --draft --generate-notes --title "$TAG"
          fi

          body="$(gh release view "$TAG" --json body --jq .body)"
          footer="$(printf '\n\n---\n\n**\`@arkdb/mysql\` in this release:** %s\n\nThe app itself installs from AppGallery; a signed package cannot be sideloaded.\n' "$HAR_VERSION")"
          gh release edit "$TAG" --notes "${body}${footer}"
          gh release upload "$TAG" "$ASSET" --clobber

      # Partial success is the dangerous state, so say plainly what happened.
      - name: Job summary
        if: always()
        run: |
          {
            echo "### Release ${{ steps.tag.outputs.tag }}"
            echo ""
            echo "| | |"
            echo "|---|---|"
            echo "| App versionName | ${{ steps.version.outputs.versionName }} |"
            echo "| App versionCode | ${{ steps.version.outputs.versionCode }} |"
            echo "| \`@arkdb/mysql\` | ${{ steps.har.outputs.version }} |"
            echo "| GitHub Release | draft — publish it when you submit to AppGallery |"
          } >> "$GITHUB_STEP_SUMMARY"
```

- [ ] **Step 2: Verify with a throwaway tag**

```bash
git tag v0.0.1 && git push origin v0.0.1
gh run watch
```

Expected: a **draft** release `v0.0.1` exists, carrying `arkdb-mysql-1.0.0.har`, with generated notes
plus the appended HAR line. Confirm:

```bash
gh release view v0.0.1 --json isDraft,assets,body
```

- [ ] **Step 3: Verify the re-run path**

```bash
gh workflow run release.yml -f tag=v0.0.1
gh run watch
```

Expected: the run succeeds, the asset is replaced rather than duplicated, and the notes footer
appears once — not twice. **If the footer doubles, that is a real bug**: change the footer append to
strip any existing `---` footer before adding the new one.

- [ ] **Step 4: Clean up the throwaway tag**

```bash
gh release delete v0.0.1 --yes --cleanup-tag
```

- [ ] **Step 5: Commit**

```bash
git add .github/workflows/release.yml
git commit -m "ci: publish draft release with @arkdb/mysql HAR on tag"
```

**Touches:** `.github/workflows/release.yml`.

**Deliverable:** a tag produces a versioned draft release carrying the library, with no Huawei
dependency.

**Acceptance**
- The release is a **draft** (D10) — nothing is announced before AppGallery has it.
- The `.app` is not attached, and the notes say why.
- Running the workflow twice for the same tag leaves one asset and one footer.
- A malformed tag fails before `setup-harmonyos` runs.

---

## P3 — Signing a release `.app`

**Objective:** `release.yml` additionally produces a signed `.app` ready for AppGallery.

**Blocked by [Phase 0](#phase-0--manual-prerequisites-human-only) items 1–3 and 6.** Nothing in this
phase can be verified until a real keystore, certificate and provision profile exist. Write the code,
merge it behind the `if:` guard in Task 9 Step 6, and let it stay dormant until the secrets land.

> **Two mechanisms, one decision point.** [Design §6.3](./design.md#63-mechanism-design-for-b-fall-back-to-a)
> chose **B — post-hoc `hap-sign-tool`** because it keeps secrets out of a tracked file. It rests on
> one unverified assumption: that `assembleApp` will emit *unsigned* release output. **Task 5 Step 4
> recorded the answer.** If `assembleApp` refused, skip Task 9's build step and do Task 10 instead;
> the signing-material plumbing in Task 9 Steps 1–3 is needed either way.

---

### Task 9: Sign the `.app` with `hap-sign-tool` (mechanism B)

**Files:**
- Modify: `.github/workflows/release.yml`

**Consumes:** Task 8's job, Task 4's `sdk-home` output.
**Produces:** a `signed-app` step output holding the path to the signed `.app`, consumed by Task 12.

**Secrets this task expects** (added by a human in Phase 0 item 6 — CI cannot create them):

| Secret | Contents |
|---|---|
| `SIGNING_KEYSTORE_P12` | base64 of the `.p12` keystore |
| `SIGNING_KEYSTORE_PASSWORD` | keystore password, plain text |
| `SIGNING_KEY_PASSWORD` | key password, plain text |
| `SIGNING_KEY_ALIAS` | key alias, plain text |
| `SIGNING_CERTIFICATE_CER` | base64 of the release `.cer` |
| `SIGNING_PROFILE_P7B` | base64 of the release `.p7b` |

GitHub secrets are strings, not files, which is why the three binaries are base64-encoded. The `.csr`
is only used to *obtain* the certificate and is not a signing input.

- [ ] **Step 1: Locate `hap-sign-tool` and capture its real flags**

The command shape below is **UNVERIFIED** — it comes from web sources, not Huawei documentation, and
the tool may ship as a jar rather than a native binary. Before writing the signing step, add a
temporary step after `setup-harmonyos` and run the workflow once:

```yaml
      - name: Probe hap-sign-tool
        continue-on-error: true
        run: |
          find "${{ steps.toolchain.outputs.sdk-home }}" -iname '*hap-sign-tool*' -o -iname '*hap_sign_tool*'
```

Record what it finds. If it is a `.jar`, every invocation below becomes
`java -jar <path> sign-app …`. Delete this step once the path is known and hard-coded.

- [ ] **Step 2: Add the secret-decode step**

Insert into `release.yml` immediately after the `setup-harmonyos` step:

```yaml
      # Decoded into RUNNER_TEMP, never the workspace: nothing here can be swept up by an
      # artifact upload or a stray git add. No set -x — this step must never echo its inputs.
      - name: Materialise signing assets
        id: signing
        env:
          KEYSTORE: ${{ secrets.SIGNING_KEYSTORE_P12 }}
          CERTIFICATE: ${{ secrets.SIGNING_CERTIFICATE_CER }}
          PROFILE: ${{ secrets.SIGNING_PROFILE_P7B }}
        run: |
          set -euo pipefail

          # The guard lives here rather than in `if:` because the `secrets` context is not
          # available to `jobs.<id>.steps[*].if`. Leaving the `dir` output unset is what makes
          # every downstream signing step skip itself.
          if [ -z "${KEYSTORE:-}" ]; then
            echo "No signing secrets configured — skipping the signed build."
            exit 0
          fi

          dir="$RUNNER_TEMP/signing"
          mkdir -p "$dir"
          chmod 700 "$dir"

          printf '%s' "$KEYSTORE"    | base64 -d > "$dir/keystore.p12"
          printf '%s' "$CERTIFICATE" | base64 -d > "$dir/release.cer"
          printf '%s' "$PROFILE"     | base64 -d > "$dir/release.p7b"
          chmod 600 "$dir"/*

          for f in keystore.p12 release.cer release.p7b; do
            if [ ! -s "$dir/$f" ]; then
              echo "::error::$f decoded to an empty file — check the base64 secret"
              exit 1
            fi
          done

          echo "dir=$dir" >> "$GITHUB_OUTPUT"
```

The size check catches the most common failure — a secret pasted with a line break or copied from a
truncated terminal — without printing any content.

- [ ] **Step 3: Add a cleanup step that always runs**

Append at the end of the job's `steps:`, after the summary:

```yaml
      - name: Shred signing assets
        if: always()
        run: rm -rf "$RUNNER_TEMP/signing"
```

GitHub-hosted runners are destroyed after the job, so this is defence in depth rather than the only
barrier. It costs one line and removes the window in which a later step could read the material.

- [ ] **Step 4: Build the unsigned `.app`**

Insert after the HAR build:

```yaml
      - name: Build the release app (unsigned)
        if: ${{ steps.signing.outputs.dir != '' }}
        env:
          HVIGORW: ${{ steps.toolchain.outputs.hvigorw }}
          DEVECO_SDK_HOME: ${{ steps.toolchain.outputs.sdk-home }}
        run: |
          node tools/run-hvigor.mjs --mode project \
            -p product=default -p buildMode=release assembleApp
```

- [ ] **Step 5: Sign it**

```yaml
      - name: Sign the app
        id: sign
        if: ${{ steps.signing.outputs.dir != '' }}
        env:
          SIGN_DIR: ${{ steps.signing.outputs.dir }}
          SDK_HOME: ${{ steps.toolchain.outputs.sdk-home }}
          KEY_ALIAS: ${{ secrets.SIGNING_KEY_ALIAS }}
          KEY_PWD: ${{ secrets.SIGNING_KEY_PASSWORD }}
          KEYSTORE_PWD: ${{ secrets.SIGNING_KEYSTORE_PASSWORD }}
        run: |
          set -euo pipefail    # deliberately no -x: this step handles passwords

          unsigned="$(find build/outputs -name '*.app' | head -n 1)"
          if [ -z "$unsigned" ]; then
            echo "::error::assembleApp produced no .app"
            find build -type d -name outputs || true
            exit 1
          fi

          signed="$RUNNER_TEMP/orcasql-${{ steps.version.outputs.versionName }}-signed.app"

          # Flags per design §6.3 — UNVERIFIED until Step 1's probe confirms the tool's CLI.
          "$SDK_HOME/toolchains/lib/hap-sign-tool" sign-app \
            -mode localSign \
            -signAlg SHA256withECDSA \
            -keyAlias "$KEY_ALIAS" \
            -keystoreFile "$SIGN_DIR/keystore.p12" \
            -keystorePwd "$KEYSTORE_PWD" \
            -keyPwd "$KEY_PWD" \
            -appCertFile "$SIGN_DIR/release.cer" \
            -profileFile "$SIGN_DIR/release.p7b" \
            -inFile "$unsigned" \
            -outFile "$signed" \
            -signCode 1

          [ -s "$signed" ] || { echo "::error::signing produced an empty file"; exit 1; }
          echo "signed-app=$signed" >> "$GITHUB_OUTPUT"
```

The signed `.app` is **not** attached to the GitHub Release (D7) — it goes to AppGallery in P4 and
nobody can install it from a download.

- [ ] **Step 6: Extend the job summary**

Replace the summary step's table body with:

```bash
            echo "| \`@arkdb/mysql\` | ${{ steps.har.outputs.version }} |"
            echo "| Signed app | ${{ steps.sign.outputs.signed-app && 'built' || 'skipped — no signing secrets' }} |"
            echo "| GitHub Release | draft — publish it when you submit to AppGallery |"
```

The `if:` guards mean a repository without signing secrets still gets a clean P2 release rather than
a red job. That is what makes this task mergeable before Phase 0 completes.

- [ ] **Step 7: Verify once the secrets exist**

```bash
git tag v0.0.2 && git push origin v0.0.2
gh run watch
```

Expected: the sign step reports a non-empty output file, the summary reads `Signed app | built`, and
**no log line contains a password**. Read the raw log and search it:

```bash
gh run view --log | grep -ci 'keystorePwd\|keyPwd' || echo "clean"
```

Then `gh release delete v0.0.2 --yes --cleanup-tag`.

- [ ] **Step 8: Commit**

```bash
git add .github/workflows/release.yml
git commit -m "ci: sign the release app with hap-sign-tool"
```

**Touches:** `.github/workflows/release.yml`.

**Deliverable:** a signed `.app` in `$RUNNER_TEMP`, produced without secrets touching the workspace.

**Acceptance**
- Signing material lives only under `$RUNNER_TEMP/signing`, mode 600, shredded on `always()`.
- No step enables `set -x` while a password is in scope.
- A repository with no signing secrets still completes P2 successfully.
- An empty decode or an empty signed file fails the job.

---

### Task 10: Mechanism A fallback — sign during the build *(only if Task 5 said `assembleApp` refuses unsigned output)*

**Do this task only if the spike answered "no" to "can `assembleApp` emit unsigned release output?".**
If it answered "yes", Task 9 stands and this task is dead code — delete this section rather than
implementing it.

**The cost you are accepting.** This writes secrets into a tracked file
([`build-profile.json5`](../../build-profile.json5)) for the duration of the build. Any later step
that dumps that file on failure leaks them. There is also an **UNVERIFIED risk**: DevEco normally
stores an *encrypted* password in `signingConfigs`, not plain text. If hvigor rejects plaintext, this
mechanism cannot work at all and the only remaining option is to check whether hvigor reads signing
material from environment variables instead.

**Files:**
- Modify: `tools/set-app-version.mjs` *(add `patchSigningConfig`)*
- Modify: `tools/set-app-version.test.mjs`
- Modify: `.github/workflows/release.yml`

**Consumes:** Task 9 Steps 2–3 (the decoded material and the shredder).
**Produces:** `patchSigningConfig(source, material) → string`, where `material` is
`{ certpath, storeFile, profile, storePassword, keyAlias, keyPassword, signAlg }`.

- [ ] **Step 1: Write the failing test**

Append to `tools/set-app-version.test.mjs`:

```js
import { patchSigningConfig } from './set-app-version.mjs';

const MATERIAL = {
  certpath: '/tmp/signing/release.cer',
  storeFile: '/tmp/signing/keystore.p12',
  profile: '/tmp/signing/release.p7b',
  storePassword: 'store-pw',
  keyAlias: 'orcasql',
  keyPassword: 'key-pw',
  signAlg: 'SHA256withECDSA'
};

test('writes a signing config into an empty signingConfigs array', () => {
  const source = '{\n  "app": {\n    "signingConfigs": [],\n    "products": []\n  }\n}\n';
  const patched = patchSigningConfig(source, MATERIAL);
  assert.match(patched, /"name": "default"/);
  assert.match(patched, /"storeFile": "\/tmp\/signing\/keystore\.p12"/);
  assert.match(patched, /"profile": "\/tmp\/signing\/release\.p7b"/);
  assert.doesNotMatch(patched, /"signingConfigs": \[\]/);
});

test('leaves the rest of the file untouched', () => {
  const source = '{\n  "app": {\n    "signingConfigs": [],\n    "products": []\n  }\n}\n';
  const patched = patchSigningConfig(source, MATERIAL);
  assert.match(patched, /"products": \[\]/);
});

test('refuses to overwrite a signingConfigs array that is already populated', () => {
  const source = '{ "app": { "signingConfigs": [{ "name": "default" }] } }';
  assert.throws(() => patchSigningConfig(source, MATERIAL), /already populated/);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tools/set-app-version.test.mjs`

Expected: FAIL — `patchSigningConfig is not a function`.

- [ ] **Step 3: Implement it**

Append to `tools/set-app-version.mjs`:

```js
// Mechanism A (design §6.3 fallback): hvigor signs during the build, so signing material has to
// be present in build-profile.json5. Only used if assembleApp refuses to emit unsigned output.
// The refusal-to-overwrite guard exists so a future committed signingConfigs entry is never
// silently replaced by CI.
export function patchSigningConfig(source, material) {
  if (!/"signingConfigs"\s*:\s*\[\s*\]/.test(source)) {
    throw new Error('build-profile.json5 signingConfigs is already populated — refusing to overwrite.');
  }

  const entry = JSON.stringify(
    [
      {
        name: 'default',
        type: 'HarmonyOS',
        material: {
          certpath: material.certpath,
          storePassword: material.storePassword,
          keyAlias: material.keyAlias,
          keyPassword: material.keyPassword,
          profile: material.profile,
          signAlg: material.signAlg,
          storeFile: material.storeFile
        }
      }
    ],
    null,
    2
  ).replace(/\n/g, '\n    ');

  return source.replace(/"signingConfigs"\s*:\s*\[\s*\]/, `"signingConfigs": ${entry}`);
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --test tools/set-app-version.test.mjs`

Expected: PASS, 17 tests.

- [ ] **Step 5: Swap the workflow over**

Replace Task 9's Steps 4–5 (`Build the release app (unsigned)` and `Sign the app`) with:

```yaml
      - name: Build and sign the release app
        id: sign
        if: ${{ steps.signing.outputs.dir != '' }}
        env:
          HVIGORW: ${{ steps.toolchain.outputs.hvigorw }}
          DEVECO_SDK_HOME: ${{ steps.toolchain.outputs.sdk-home }}
          SIGN_DIR: ${{ steps.signing.outputs.dir }}
          KEY_ALIAS: ${{ secrets.SIGNING_KEY_ALIAS }}
          KEY_PWD: ${{ secrets.SIGNING_KEY_PASSWORD }}
          KEYSTORE_PWD: ${{ secrets.SIGNING_KEYSTORE_PASSWORD }}
        run: |
          set -euo pipefail    # deliberately no -x

          node -e '
            import("./tools/set-app-version.mjs").then(async m => {
              const { readFile, writeFile } = await import("node:fs/promises");
              const dir = process.env.SIGN_DIR;
              const patched = m.patchSigningConfig(await readFile("build-profile.json5", "utf8"), {
                certpath: `${dir}/release.cer`,
                storeFile: `${dir}/keystore.p12`,
                profile: `${dir}/release.p7b`,
                storePassword: process.env.KEYSTORE_PWD,
                keyAlias: process.env.KEY_ALIAS,
                keyPassword: process.env.KEY_PWD,
                signAlg: "SHA256withECDSA"
              });
              await writeFile("build-profile.json5", patched, "utf8");
            })
          '

          node tools/run-hvigor.mjs --mode project \
            -p product=default -p buildMode=release assembleApp

          # Restore immediately, so no later step — including a failure handler — can read it.
          git checkout -- build-profile.json5

          signed="$(find build/outputs -name '*.app' | head -n 1)"
          [ -n "$signed" ] || { echo "::error::assembleApp produced no .app"; exit 1; }
          echo "signed-app=$signed" >> "$GITHUB_OUTPUT"
```

The `git checkout --` must run **before** anything that could fail afterwards. If the hvigor call
fails, `set -e` exits first and the file stays patched — acceptable only because the runner is
destroyed, and a further reason to prefer mechanism B.

- [ ] **Step 6: Commit**

```bash
git add tools/set-app-version.mjs tools/set-app-version.test.mjs .github/workflows/release.yml
git commit -m "ci: sign during the build (mechanism A fallback)"
```

**Touches:** `tools/set-app-version.mjs`, `tools/set-app-version.test.mjs`,
`.github/workflows/release.yml`.

**Deliverable:** the same signed `.app` as Task 9, via hvigor.

**Acceptance**
- `patchSigningConfig` refuses to overwrite a populated array.
- `build-profile.json5` is restored before the job ends on the success path.
- `git status` at the end of a successful run shows no modification to `build-profile.json5`.

---

## P4 — Upload to AppGallery Connect

**Objective:** the signed `.app` reaches AGC and is attached to a draft version. A human writes the
store copy and clicks submit.

**Blocked by [Phase 0](#phase-0--manual-prerequisites-human-only) items 1, 4 and 5.**

> **Everything in this phase is UNVERIFIED.** Endpoint paths, request shapes and response field names
> come from web sources, not Huawei documentation
> ([design §7.2](./design.md#72-appgallery-connect-p4)). Task 11 Step 1 is a manual probe against a
> real account; **run it before writing any of this code** and correct the constants from what you
> observe. The plan's job is to give you the shape and the error handling, not to guess field names
> correctly.

---

### Task 11: `tools/agc-publish.mjs`

**Files:**
- Create: `tools/agc-publish.mjs`
- Create: `tools/agc-publish.test.mjs`
- Modify: [`package.json`](../../package.json)

**Consumes:** nothing at build time; a signed `.app` path at run time.
**Produces:**
- `assertAgcOk(body, context) → body`
- `uploadTargetFrom(body) → { uploadUrl, authCode }`
- `agcPublish(options) → Promise<{ fileName: string }>` where `options` is
  `{ appId, clientId, clientSecret, file, fetchImpl?, readFileImpl? }`
- CLI: `node tools/agc-publish.mjs <path-to.app>`, reading credentials from the environment

**The one thing this module exists to defend against.** AGC signals failure in the *body*, not the
status line: a rejected request can arrive as HTTP 200 with `{"ret":{"code":204144647,"msg":"..."}}`.
Code that trusts `response.ok` reports a successful upload that never happened — the same class of
bug as hvigor's exit-0-on-failure ([design §8](./design.md#8-failure-handling)). `assertAgcOk` is the
guard, and it is why this is a tested Node module rather than three `curl` calls in YAML.

- [ ] **Step 1: Probe the real API before writing code**

With the Phase 0 credentials to hand, run this locally and **write the observed response shapes into
the constants below**:

```bash
export AGC_CLIENT_ID=...  AGC_CLIENT_SECRET=...  AGC_APP_ID=...

curl -s -X POST https://connect-api.cloud.huawei.com/api/oauth2/v1/token \
  -H 'Content-Type: application/json' \
  -d "{\"grant_type\":\"client_credentials\",\"client_id\":\"$AGC_CLIENT_ID\",\"client_secret\":\"$AGC_CLIENT_SECRET\"}"
```

Expected: JSON containing an access token. **Note the exact key name** — `access_token` and
`accessToken` both appear in third-party write-ups, and only one is real.

Then, with that token:

```bash
curl -s -G https://connect-api.cloud.huawei.com/api/publish/v2/upload-url \
  -H "Authorization: Bearer $TOKEN" -H "client_id: $AGC_CLIENT_ID" \
  --data-urlencode "appId=$AGC_APP_ID" --data-urlencode 'suffix=app' \
  --data-urlencode 'releaseType=1'
```

Record the response verbatim. **If either call 404s, the path is wrong** — find the current one in
AGC's own API console before continuing.

- [ ] **Step 2: Write the failing test**

Create `tools/agc-publish.test.mjs`:

```js
import assert from 'node:assert/strict';
import test from 'node:test';

import { agcPublish, assertAgcOk, uploadTargetFrom } from './agc-publish.mjs';

test('accepts a success body unchanged', () => {
  const body = { ret: { code: 0, msg: 'success' }, urlInfo: {} };
  assert.equal(assertAgcOk(body, 'token'), body);
});

test('accepts a body with no ret envelope', () => {
  const body = { access_token: 'abc' };
  assert.equal(assertAgcOk(body, 'token'), body);
});

test('throws on a non-zero ret code even though HTTP said 200', () => {
  const body = { ret: { code: 204144647, msg: 'app not found' } };
  assert.throws(() => assertAgcOk(body, 'upload-url'), /upload-url.*204144647.*app not found/s);
});

test('extracts the upload target', () => {
  const body = { ret: { code: 0 }, urlInfo: { url: 'https://obs/put', objectId: 'o-1' }, authCode: 'auth-1' };
  assert.deepEqual(uploadTargetFrom(body), { uploadUrl: 'https://obs/put', authCode: 'auth-1' });
});

test('fails loudly when the upload target is missing', () => {
  assert.throws(() => uploadTargetFrom({ ret: { code: 0 } }), /no upload URL/);
});

test('runs the four calls in order and returns the uploaded file name', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), method: init?.method ?? 'GET' });
    if (String(url).includes('/oauth2/')) {
      return jsonResponse({ access_token: 'tok' });
    }
    if (String(url).includes('upload-url')) {
      return jsonResponse({ ret: { code: 0 }, urlInfo: { url: 'https://obs/put' }, authCode: 'auth' });
    }
    if (String(url) === 'https://obs/put') {
      return jsonResponse({ result: { UploadFileRsp: { ifSuccess: 1 } } });
    }
    return jsonResponse({ ret: { code: 0 } });
  };

  const result = await agcPublish({
    appId: 'app-1',
    clientId: 'client-1',
    clientSecret: 'secret-1',
    file: '/tmp/orcasql-1.2.3-signed.app',
    fetchImpl,
    readFileImpl: async () => Buffer.from('fake app bytes')
  });

  assert.equal(result.fileName, 'orcasql-1.2.3-signed.app');
  assert.deepEqual(
    calls.map((c) => `${c.method} ${c.url.split('?')[0]}`),
    [
      'POST https://connect-api.cloud.huawei.com/api/oauth2/v1/token',
      'GET https://connect-api.cloud.huawei.com/api/publish/v2/upload-url',
      'POST https://obs/put',
      'POST https://connect-api.cloud.huawei.com/api/publish/v2/app-file-info'
    ]
  );
});

test('stops at the failing call rather than continuing', async () => {
  const fetchImpl = async (url) =>
    String(url).includes('/oauth2/')
      ? jsonResponse({ access_token: 'tok' })
      : jsonResponse({ ret: { code: 204144647, msg: 'no permission' } });

  await assert.rejects(
    agcPublish({
      appId: 'app-1',
      clientId: 'c',
      clientSecret: 's',
      file: '/tmp/x.app',
      fetchImpl,
      readFileImpl: async () => Buffer.alloc(1)
    }),
    /204144647/
  );
});

test('surfaces a genuine HTTP failure', async () => {
  const fetchImpl = async () =>
    new Response('gateway timeout', { status: 504, statusText: 'Gateway Timeout' });

  await assert.rejects(
    agcPublish({
      appId: 'app-1',
      clientId: 'c',
      clientSecret: 's',
      file: '/tmp/x.app',
      fetchImpl,
      readFileImpl: async () => Buffer.alloc(1)
    }),
    /504/
  );
});

function jsonResponse(body) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' }
  });
}
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `node --test tools/agc-publish.test.mjs`

Expected: FAIL — `Cannot find module … agc-publish.mjs`.

- [ ] **Step 4: Write the implementation**

Create `tools/agc-publish.mjs`:

```js
#!/usr/bin/env node
// Uploads a signed .app to AppGallery Connect and attaches it to a draft version.
//
//   AGC_APP_ID=... AGC_CLIENT_ID=... AGC_CLIENT_SECRET=... \
//     node tools/agc-publish.mjs path/to/orcasql-1.2.3-signed.app
//
// Deliberately stops before POST /publish/v2/app-submit (D4): submitting for review consumes a
// Huawei review cycle and is the one irreversible step, so a human does it.
//
// UNVERIFIED: every endpoint path and response field name below is web-sourced, not taken from
// Huawei documentation. Correct them from the probe in the plan's Task 11 Step 1.

import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';

const BASE = 'https://connect-api.cloud.huawei.com/api';
const TOKEN_URL = `${BASE}/oauth2/v1/token`;
const UPLOAD_URL = `${BASE}/publish/v2/upload-url`;
const FILE_INFO_URL = `${BASE}/publish/v2/app-file-info`;

// AGC reports failure in the body, not the status line: a rejected request arrives as HTTP 200
// carrying a non-zero ret.code. Trusting response.ok would report an upload that never happened.
export function assertAgcOk(body, context) {
  const code = body?.ret?.code;
  if (code !== undefined && code !== 0) {
    throw new Error(`AGC ${context} failed: code ${code} — ${body?.ret?.msg ?? 'no message'}`);
  }
  return body;
}

export function uploadTargetFrom(body) {
  const uploadUrl = body?.urlInfo?.url ?? body?.uploadUrl;
  if (!uploadUrl) throw new Error('AGC returned no upload URL.');
  return { uploadUrl, authCode: body?.authCode ?? body?.urlInfo?.authCode };
}

export async function agcPublish(options) {
  const {
    appId,
    clientId,
    clientSecret,
    file,
    fetchImpl = globalThis.fetch,
    readFileImpl = readFile
  } = options;

  const token = assertAgcOk(
    await requestJson(fetchImpl, TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'client_credentials',
        client_id: clientId,
        client_secret: clientSecret
      })
    }),
    'token'
  );

  const accessToken = token.access_token ?? token.accessToken;
  if (!accessToken) throw new Error('AGC token response contained no access token.');

  const headers = { Authorization: `Bearer ${accessToken}`, client_id: clientId };
  const fileName = basename(file);

  const query = new URLSearchParams({ appId, suffix: 'app', releaseType: '1' });
  const target = uploadTargetFrom(
    assertAgcOk(await requestJson(fetchImpl, `${UPLOAD_URL}?${query}`, { headers }), 'upload-url')
  );

  const form = new FormData();
  form.append('file', new Blob([await readFileImpl(file)]), fileName);
  if (target.authCode) form.append('authCode', target.authCode);
  form.append('fileCount', '1');
  form.append('parseType', '1');

  assertAgcOk(
    await requestJson(fetchImpl, target.uploadUrl, { method: 'POST', body: form }),
    'obs upload'
  );

  assertAgcOk(
    await requestJson(fetchImpl, `${FILE_INFO_URL}?appId=${encodeURIComponent(appId)}`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileType: 5, files: [{ fileName, fileDestUrl: target.uploadUrl }] })
    }),
    'app-file-info'
  );

  return { fileName };
}

async function requestJson(fetchImpl, url, init) {
  const response = await fetchImpl(url, init);
  const text = await response.text();

  if (!response.ok) {
    throw new Error(`AGC request to ${redact(url)} returned HTTP ${response.status}: ${text.slice(0, 300)}`);
  }

  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`AGC request to ${redact(url)} returned non-JSON: ${text.slice(0, 300)}`);
  }
}

// Pre-signed OBS URLs carry credentials in the query string, so never log one whole.
function redact(url) {
  return String(url).split('?')[0];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const file = process.argv[2];
  const { AGC_APP_ID, AGC_CLIENT_ID, AGC_CLIENT_SECRET } = process.env;

  if (!file || !AGC_APP_ID || !AGC_CLIENT_ID || !AGC_CLIENT_SECRET) {
    console.error(
      'Usage: AGC_APP_ID=... AGC_CLIENT_ID=... AGC_CLIENT_SECRET=... node tools/agc-publish.mjs <file.app>'
    );
    process.exit(1);
  }

  try {
    const { fileName } = await agcPublish({
      appId: AGC_APP_ID,
      clientId: AGC_CLIENT_ID,
      clientSecret: AGC_CLIENT_SECRET,
      file
    });
    console.log(`Uploaded ${fileName} to AppGallery Connect. Submit it for review by hand.`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `node --test tools/agc-publish.test.mjs`

Expected: PASS, 8 tests.

- [ ] **Step 6: Add the test script and wire it into the gate**

In [`package.json`](../../package.json) add:

```json
"test:agc-publish": "node --test tools/agc-publish.test.mjs",
```

and extend the gate:

```json
"check:sql-editor": "npm run test:architecture && npm run test:run-hvigor && npm run test:set-app-version && npm run test:agc-publish && npm run check:architecture && npm --prefix tools/sql-editor-web test && npm --prefix tools/sql-editor-web run check"
```

- [ ] **Step 7: Commit**

```bash
git add tools/agc-publish.mjs tools/agc-publish.test.mjs package.json
git commit -m "feat(tools): upload a signed app to AppGallery Connect"
```

**Touches:** `tools/agc-publish.mjs`, `tools/agc-publish.test.mjs`, [`package.json`](../../package.json).

**Deliverable:** a tested uploader whose failure paths are exercised without a network.

**Acceptance**
- A non-zero `ret.code` in an HTTP 200 body raises.
- A 504 raises with the status in the message.
- No log line contains a pre-signed URL's query string.
- The four calls fire in order, and a failure stops the sequence.

---

### Task 12: Wire AGC into `release.yml`

**Files:**
- Modify: `.github/workflows/release.yml`

**Consumes:** Task 9's `steps.sign.outputs.signed-app`, Task 11's CLI.

**Secrets this task expects** (Phase 0 items 4–6): `AGC_APP_ID`, `AGC_CLIENT_ID`, `AGC_CLIENT_SECRET`.

- [ ] **Step 1: Add the upload step**

Insert **after** the `Create or update the draft release` step. Ordering is deliberate
([design §7.3](./design.md#73-ordering)): the GitHub Release has no external dependency and cannot
fail for Huawei reasons, so it lands first. An AGC failure then leaves the HAR release intact and is
retried with `workflow_dispatch`.

```yaml
      - name: Upload to AppGallery Connect
        id: agc
        if: ${{ steps.sign.outputs.signed-app != '' }}
        env:
          AGC_APP_ID: ${{ secrets.AGC_APP_ID }}
          AGC_CLIENT_ID: ${{ secrets.AGC_CLIENT_ID }}
          AGC_CLIENT_SECRET: ${{ secrets.AGC_CLIENT_SECRET }}
          SIGNED_APP: ${{ steps.sign.outputs.signed-app }}
        run: |
          set -euo pipefail

          # As in Task 9: the credential guard cannot live in `if:`, because the `secrets`
          # context is not available there. A repo with no AGC client still finishes green.
          if [ -z "${AGC_APP_ID:-}" ]; then
            echo "No AppGallery credentials configured — skipping the upload."
            exit 0
          fi

          node tools/agc-publish.mjs "$SIGNED_APP"
          echo "uploaded=true" >> "$GITHUB_OUTPUT"
```

- [ ] **Step 2: Extend the job summary**

Add a row and a closing instruction, so a partially-successful run says so plainly:

```bash
            echo "| AppGallery | ${{ steps.agc.outputs.uploaded && 'uploaded — draft version awaiting submission' || 'not uploaded' }} |"
            echo ""
            echo "**Next, by hand:** write the store copy in AGC, submit for review, then publish the draft GitHub Release."
```

- [ ] **Step 3: Verify once the credentials exist**

```bash
git tag v0.0.3 && git push origin v0.0.3
gh run watch
```

Expected: the summary reads `uploaded — draft version awaiting submission`, and the package appears
against a draft version in the AGC console. **It must not be submitted for review** — if AGC shows it
as submitted, the endpoint list in Task 11 is wrong and includes `app-submit`; fix it before using
this for a real release.

Then `gh release delete v0.0.3 --yes --cleanup-tag` and discard the AGC draft.

- [ ] **Step 4: Record what a re-upload does**

Re-run `gh workflow run release.yml -f tag=v0.0.3` and observe whether AGC replaces the package or
creates a second draft. Write the answer into
[design §7.2](./design.md#72-appgallery-connect-p4). D5's `workflow_dispatch` exists precisely for
this retry, so the answer decides whether a retry is safe or needs a guard.

- [ ] **Step 5: Commit**

```bash
git add .github/workflows/release.yml
git commit -m "ci: attach the signed app to an AppGallery draft version"
```

**Touches:** `.github/workflows/release.yml`.

**Deliverable:** a tag push takes the app all the way to a draft version in AGC.

**Acceptance**
- The pipeline stops at "draft" — it never submits for review (D4).
- An AGC failure does not retract the GitHub Release.
- The job summary names every artifact and states what a human still has to do.

---

## Phase 0 — manual prerequisites (human only)

None of this can be automated; all of it is Huawei-side account work. Items 1–6 block P3 and P4.
Item 7 blocks store submission. Item 8 blocks P1 and is Task 3.

1. Register the app in AppGallery Connect under bundle name `dev.orcas.orcasql`.
2. Generate a `.p12` keystore and a `.csr`, then issue the release certificate (`.cer`).
3. Create a release provision profile (`.p7b`) bound to that certificate and bundle name.
4. Create a **Team-level** Connect API client with the **App Admin** role → Client ID + Secret.
   *(Project-scoped clients reportedly return 403 on publish — UNVERIFIED.)*
5. Note the numeric App ID.
6. Add nine repository secrets: `SIGNING_KEYSTORE_P12`, `SIGNING_KEYSTORE_PASSWORD`,
   `SIGNING_KEY_PASSWORD`, `SIGNING_KEY_ALIAS`, `SIGNING_CERTIFICATE_CER`, `SIGNING_PROFILE_P7B`,
   `AGC_APP_ID`, `AGC_CLIENT_ID`, `AGC_CLIENT_SECRET`.
   Base64 the three binaries: `base64 -w0 keystore.p12 | pbcopy` (or `certutil -encode` on Windows —
   strip its header and footer lines).
7. Replace `"vendor": "example"` in [`AppScope/app.json5:4`](../../AppScope/app.json5) with a real value.
8. Mirror the CLT archive to a `toolchain-clt-<version>` pre-release (Task 3).

---

## Open questions and UNVERIFIED claims

Everything below is web-sourced. **Never state any of it as fact in a commit message, a comment, or a
review** — [`.github/copilot-instructions.md`](../../.github/copilot-instructions.md) requires
third-party platform behaviour to be flagged as unverified.

| Claim | Settled by | Blocks |
|---|---|---|
| CLT 6.1.0.816 builds a project targeting SDK 6.1.1(24) | Task 5 | all of P1 |
| The CLT's Linux directory layout | Task 4's `find` discovery + Task 5 | P1 |
| `assembleHar` needs no signing material | Task 5 | whether P2 can precede P3 |
| `assembleApp` can emit unsigned release output | Task 5 | Task 9 vs Task 10 |
| `orcasql_core` builds without a `targets` block in `build-profile.json5:41-44` | Task 5 | P2 |
| Huawei's CLT licence permits mirroring | Task 3 Step 1 | P1 |
| `hap-sign-tool`'s path, packaging and flag names | Task 9 Step 1 | P3 |
| hvigor accepts a **plaintext** password in `signingConfigs` | only if Task 10 is needed | mechanism A |
| AGC endpoint paths and response field names | Task 11 Step 1 | P4 |
| A Team-level Connect API client is required | Task 12 Step 3 | P4 |
| What AGC does with a re-upload of the same version | Task 12 Step 4 | retry safety |
| A pre-release still appears on the Releases page | observation after Task 3 | cosmetic only |

**Deliberately out of scope.** Obfuscation is disabled in release mode
([`entry/build-profile.json5`](../../entry/build-profile.json5)). Enabling it can break reflection and
dynamic loading, so it needs its own testing and its own decision — see
[`docs/architecture.md`](../architecture.md) §5. Running `hvigorw test` headless on Linux is likewise
unresolved and out of scope; `check:sql-editor` is the release gate instead
([design §8](./design.md#8-failure-handling)).
