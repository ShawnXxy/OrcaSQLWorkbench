# Release Prerequisites

| | |
|---|---|
| **Scope** | Non-secret decisions and external evidence required before release automation is activated |
| **Machine-readable record** | [`release-prerequisites.json`](release-prerequisites.json) |
| **Last reviewed** | 2026-09-20 |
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
| Release automation | `.github/workflows/release.yml`, `tools/set-app-version.mjs`, signing materialization tooling, and `tools/agc-publish.mjs` are absent. `tools/release-policy.mjs` provides guarded operation admission and activation, not an operational client. |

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
Only the exact string `true`, together with the corresponding approved contract, enables an
operation. Explicitly classified dormant source and offline tests can be developed before external
approval; admitting a file does not approve or activate it. The records remain false/null, signing
configuration remains empty, and the application vendor remains the placeholder.

`defineReleaseOperation` in `tools/release-policy.mjs` gates each invocation before accessing its
injected side-effect adapter. Absent, false, malformed, or cross-lane flags, unapproved records,
and invalid approved records cannot read credentials, call the network, mutate configuration, or
perform external writes. The guard reads only the specific enablement flag from the supplied
environment object; it does not read ambient environment secrets. The exact source declaration and
dormant workflow format are documented in
[current design](design.md#dormant-implementation-and-operation-activation).

`tools/check-release-readiness.mjs` derives five capabilities independently:

| Capability | Approved record | Activation/configuration scope |
|---|---|---|
| `hostedCiReady` | `toolchain-evidence.json` has `hostedConfigurationReady: true` | Active `.github/workflows/build.yml` and hosted CI operations |
| `harReleaseReady` | Hosted CI, tag/version policy, and GitHub Release contract are all ready | Active `.github/workflows/release.yml` and HAR release operations |
| `signingReady` | The approved signing record has complete primary signing fields through `primaryMechanism` | `build-profile.json5` signing configuration; primary operations also require `RELEASE_SIGNING_ENABLED === 'true'` |
| `fallbackReady` | The approved signing record separately defines `fallbackMechanism` and `fallbackTrigger` | Fallback operations also require `RELEASE_SIGNING_ENABLED === 'true'` |
| `appGalleryReady` | The approved AppGallery application and publication contract is complete | Approved `AppScope/app.json5` vendor; publication operations also require `RELEASE_AGC_ENABLED === 'true'` |

Within the shared signing record, a wholly absent primary or fallback section remains blocked without
invalidating a complete sibling lane. Shared reference evidence is required for either ready lane
but does not activate the other lane. Once any lane-specific field is supplied, that lane must be
complete or the consistency check fails.

`tools/set-app-version.mjs` operations use the separately exposed `tagVersionReady` predicate from
the approved tag/version policy; the presence of version source or tests is not gated by external
approval. The two baseline workflows are always allowed. The classified `build.yml` and `release.yml`
may also exist with manual-only triggers, no credential bindings or expressions, empty permissions,
and every job explicitly disabled, in the canonical JSON form validated by the policy helper.
Unknown YAML workflows and unclassified executable tools are still rejected, even after approval.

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
