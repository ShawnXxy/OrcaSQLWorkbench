# Release Prerequisites

| | |
|---|---|
| **Scope** | Non-secret decisions and external evidence required before release automation is added |
| **Machine-readable record** | [`release-prerequisites.json`](release-prerequisites.json) |
| **Last reviewed** | 2026-08-26 |
| **Status** | Blocked; no release, signing, or AppGallery path is approved |

This record contains no credentials or signing material. Empty and `null` fields in the
machine-readable record are unresolved inputs, not defaults.

## Current repository evidence

| Area | Verified state |
|---|---|
| Hosted HarmonyOS toolchain | `hostedConfigurationReady` is `false`; the unresolved archive, runner, access, and fork inputs are recorded in [`toolchain-evidence.md`](toolchain-evidence.md). |
| Application version | `AppScope/app.json5` contains `versionName: "1.0.0"` and `versionCode: 1000000`. One manifest value does not define a tag grammar or numeric mapping. |
| Driver package version | `orcasql_core/oh-package.json5` contains `version: "1.0.0"`. The repository does not define whether it follows application tags. |
| Application owner | `AppScope/app.json5` still contains the placeholder `vendor: "example"`. |
| Signing | `build-profile.json5` contains an empty `signingConfigs` array. |
| Release automation | `.github/workflows/release.yml`, `tools/set-app-version.mjs`, signing materialization tooling, and `tools/agc-publish.mjs` are absent. |

## Required decisions and evidence

### Tag and version policy

- accepted tag regular expression;
- exact tag-to-`versionName` mapping;
- deterministic tag-to-`versionCode` mapping and maximum supported code;
- pre-release policy;
- whether `orcasql_core/oh-package.json5` follows the application tag;
- official or owner-approved reference for each decision.

### Draft GitHub Release

- resolution of R3-R6, including the approved hosted toolchain source, digest, layout, runner, and
  access model;
- approved same-tag idempotency rule;
- authoritative GitHub API or action references and retrieval dates.

### Application signing

- official `signingConfigs` fields for the verified toolchain;
- certificate and profile file types and encoding;
- approved repository secret names;
- secure materialization and cleanup procedure;
- signature verification command;
- primary and fallback mechanisms;
- the observable condition that permits fallback;
- official references and retrieval dates.

### AppGallery Connect

- registered application ID and approved replacement for `vendor: "example"`;
- destination track or environment and accepted signed artifact type;
- approved repository secret names, API client identity, and authentication procedure;
- documented endpoints, artifact size limit, retryable statuses, retry bound, and idempotency rule;
- exact successful result status and its verification procedure;
- official references and retrieval dates.

## Dormant behavior

`RELEASE_SIGNING_ENABLED` and `RELEASE_AGC_ENABLED` are the only approved enablement variables.
Only the exact string `true` enables the corresponding path. Until the required records are
approved, the repository contains no tag-triggered release workflow, version mutation tool,
signing configuration or materializer, fallback signer, or AppGallery client. Therefore absent,
false, or malformed variables cannot request credentials or perform external writes.

`npm run check:release-readiness` enforces this blocked state. It must be updated from authoritative
evidence before any guarded path is introduced.
