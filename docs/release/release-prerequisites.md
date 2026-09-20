# Release Prerequisites

| | |
|---|---|
| **Scope** | Non-secret decisions and external evidence required before release automation is added |
| **Machine-readable record** | [`release-prerequisites.json`](release-prerequisites.json) |
| **Last reviewed** | 2026-08-31 |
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

`tools/check-release-readiness.mjs` derives five capabilities independently:

| Capability | Approved record | Files enabled by that capability |
|---|---|---|
| `hostedCiReady` | `toolchain-evidence.json` has `hostedConfigurationReady: true` | `.github/workflows/build.yml` |
| `harReleaseReady` | Hosted CI, tag/version policy, and GitHub Release contract are all ready | `.github/workflows/release.yml` |
| `signingReady` | The approved signing record has complete primary signing fields through `primaryMechanism` | `build-profile.json5` signing configuration and `tools/materialize-signing*.mjs` |
| `fallbackReady` | The approved signing record separately defines `fallbackMechanism` and `fallbackTrigger` | `tools/run-fallback-signing*.mjs` |
| `appGalleryReady` | The approved AppGallery application and publication contract is complete | `tools/agc-publish*.mjs` and the approved `AppScope/app.json5` vendor |

Within the shared signing record, a wholly absent primary or fallback section remains blocked without
invalidating a complete sibling lane. Shared reference evidence is required for either ready lane
but does not activate the other lane. Once any lane-specific field is supplied, that lane must be
complete or the consistency check fails.

`tools/set-app-version*.mjs` remains gated by the approved tag/version policy used by
`harReleaseReady`. The two existing baseline workflows are always allowed. Any other YAML workflow
or unlisted executable release tool is rejected until it is explicitly classified.

`npm run check:release-readiness` validates record and repository consistency even while one or more
capabilities are safely blocked. These capabilities authorize configuration/activation; they are not
claims that the implementations exist or that a release has executed.

`npm run check:mysql-v1-delivery-ready` requires all five capabilities, available build/release
workflows and versioning/signing/fallback/publishing entry points, and the existing strict executed,
signed-smoke, and AppGallery-publication evidence gates. Set `MYSQL_V1_TAG` to the annotated release
tag being certified; required entry points must also be non-empty regular blobs in that tag's
peeled commit, not merely present in the working tree. The evidence checker binds the signed
artifact and publication to that tag, its peeled commit, and the campaign's production-source
fingerprint. This is final delivery
closure, not a prerequisite for invoking a publisher: individual lane requirements remain
configuration-only.

The additive `delivery` diagnostics are described in [design.md](design.md). Source availability
does not prove behavior, and a synthetic approval record or comment-only source cannot substitute
for validated campaign/artifact evidence. The current repository remains blocked on unapproved
records, missing delivery entry points, and an unexecuted campaign; none are promoted by the
generic consistency check.
