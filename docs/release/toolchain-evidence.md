# HarmonyOS CI Toolchain Evidence

| | |
|---|---|
| **Scope** | Evidence required before hosted HarmonyOS builds and Hypium tests are enabled |
| **Machine-readable record** | [`toolchain-evidence.json`](toolchain-evidence.json) |
| **Last verified** | 2026-08-23 |
| **Status** | Blocked on the archive distribution and hosted-runner inputs listed below |

## Verified compatibility

Huawei's compatibility matrix pairs Command Line Tools `6.1.1.300` with the HarmonyOS 6.1.1
Release SDK, compile SDK `6.1.1(24)`, Hvigor `6.24.4`, ohpm `6.1.2.285`, and Node.js
`18.20.1`. The earlier Command Line Tools `6.1.0.816` belongs to the separate
HarmonyOS 6.1.0/API 23 toolchain and is not the CI target.

Sources:

- [DevEco Studio 6.1.1 compatibility matrix](https://developer.huawei.com/consumer/cn/doc/harmonyos-releases/deveco-studio-new-features-611.md)
- [DevEco Studio 6.1.0 compatibility matrix](https://developer.huawei.com/consumer/cn/doc/harmonyos-releases/deveco-studio-new-features-610.md)
- [Command-line CI guide](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/ide-command-line-building-app.md)
- [Command Line Tools acquisition guide](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/ide-commandline-get.md)

The acquisition guide identifies Huawei's download center as the source and requires an integrity
check. The accessible documentation does not supply an exact archive URL, an archive SHA-256, or
redistribution permission.

## Local verification

The local Windows installation reports DevEco Studio `6.1.1.300`, SDK package `6.1.1.125`
for API 24, Hvigor `6.24.4`, ohpm `6.1.2.285`, and bundled Node.js `18.20.1`. These values
match the official `6.1.1.300` compatibility set.

| Command | Result |
|---|---|
| `ohpm install --all` in a clean archive of `d1849b3c800fa1bbf42d2b99c0c80e79024c1554` | Exit 0; root and `entry` dependencies installed |
| `npm run test:hvigor-runner` | Exit 0; 10 tests passed |
| `npm run test:ohos-runner` | Exit 0; 2 tests passed |
| `npm run build:core` | Exit 0; `orcasql_core/build/default/outputs/default/orcasql_core.har` created |
| `npm run build:entry` | Exit 0; `entry/build/default/outputs/default/entry-default-unsigned.hap` created |
| `npm run test:ohos` | Exit 0; `orcasql_core` and `entry` passed |
| `npm run check` | Exit 0; Node gate, HAR/HAP builds, and both module suites passed |

This verifies the wrapper and current local installation. It does not verify an extracted
Command Line Tools archive or a GitHub-hosted runner.

## Hosted CI blockers

| Required input | State |
|---|---|
| Source owner | Huawei download center verified |
| Redistribution or mirror permission | Not verified |
| Exact noninteractive archive URL and access method | Not verified |
| Exact archive SHA-256 | Not verified |
| CLT and SDK compatibility | Verified for `6.1.1.300` and `6.1.1(24)` |
| Exact archive-relative `hvigorw` path | Not verified against the target archive |
| Clean-checkout dependency restore | `ohpm install --all` verified locally |
| GitHub-hosted runner OS and behavior | Not verified by a hosted spike |
| Repository secret name or public access | Not defined |
| Fork pull-request access model | Unresolved; [GitHub does not pass repository secrets to fork-triggered workflows](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets) |

`tools/harmonyos-toolchain.json`, `.github/actions/setup-harmonyos`, and the hosted build
workflow remain absent until every required hosted input is verified.
