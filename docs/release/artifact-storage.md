# MySQL v1 artifact storage contract

| | |
|---|---|
| **Record** | [`release/config/artifact-storage.json`](../../release/config/artifact-storage.json) |
| **Owner handoff reviewed** | 2026-09-20 |
| **Status** | Unapproved; no provider, access, retention or command decision is supplied here |

The release-candidate artifact store is not approved. Until the contract is genuinely approved
and operational, the evidence campaign must remain blocked and must not contain HAR, HAP or
test-HAP metadata. A successful generic evidence check accepts that safe blocked state; it does
not prove that a store exists.

The approved store must provide durable, access-controlled retention from certification through
release. Its owner is responsible for upload authorization, read authorization, retention,
deletion, recovery, and auditability. Credentials and token-bearing storage URLs must never be
committed. These are repository acceptance requirements, not a claim that a particular provider
already offers or has approved them.

## Owner decisions and record fields

The storage/service owner and security reviewer must supply the following non-secret decisions.
The release operator consumes the approved result; tooling or a documentation author must not
select a provider, create access, upload data or set `approved` on their behalf.
Implementing/testing the corresponding provider upload, retrieval and resolver bindings is
engineering work. Approving command text or passing a validator does not supply a missing client.

| Input and accountable role | Exact existing fields | Evidence / lane enabled |
|---|---|---|
| Provider and provenance / service owner | `provider`, `references`, `approved` | Identify the chosen service and sanitized dated approval/primary-source references. Enables this store only, not release signing or publication. |
| Access model / security administrator | `authenticationMode`, `secretNames` | Choose `none`, `github-token` or `repository-secrets`. Only the last declares nonempty secret variable names; the others require `secretNames: []`. Names match `^[A-Z][A-Z0-9_]*$`. Record scope/authorization policy in the references, not credential values. Do not assume a GitHub token has access to the selected store. |
| Opaque identity and namespace / storage owner | `recordIdPattern`, `manifestLocatorPattern`, `references` | Define safe opaque storage record IDs, not download URLs. Keep the fixed manifest locator pattern already in the record. Document candidate/final naming, immutability, collision and recovery behavior; do not silently overwrite a certified artifact. |
| Durable lifetime / service owner and release manager | `retentionDays`, `references` | Positive safe integer covering certification through release and the approved follow-up period. Supply actual retention/read/delete/recovery/access policy evidence; a configured number alone does not prove durability. |
| Upload behavior / storage adapter owner | `uploadCommand` | Approve the reviewed command with the exact environment/output contract below. Capture a real authorized upload receipt and verify the stored object's bytes independently. |
| Retrieval behavior / storage adapter owner | `downloadCommand` | Approve download by record ID to one regular destination file; verify byte count and SHA-256 after download. |
| Discovery behavior / storage adapter owner | `resolveManifestCommand` | Resolve a requested tag/role to its exact canonical manifest record, not to a mutable "latest" binary or a guess. Verify manifest and caller expectations before retrieving a promoted binary. |

`schemaVersion` stays `1`. While `approved` is false, provider/authentication/record-pattern/commands/
retention stay `null`, and `secretNames` and `references` stay empty. Collect pending decisions in
this existing handoff or owner-controlled review evidence; do not partially populate an unapproved
machine record or fabricate a round-trip result. Approval requires all three operations, not just
upload.

## Exact command and manifest contracts

Command strings are owner-reviewed contracts, not authorization to execute arbitrary text.
The checker requires literal PowerShell `$env:...` references to the variables below. No concrete
provider command is approved yet.

| Operation / record field | Required non-secret environment inputs | Required output |
|---|---|---|
| Upload / `uploadCommand` | `MYSQL_V1_ARTIFACT_PATH`, `MYSQL_V1_ARTIFACT_KIND`, `MYSQL_V1_ARTIFACT_ROLE`, `MYSQL_V1_RELEASE_TAG` | One UTF-8 JSON object containing **only** `storageRecordId`. |
| Download / `downloadCommand` | `MYSQL_V1_STORAGE_RECORD_ID`, `MYSQL_V1_DESTINATION_PATH` | Exactly one regular file at the destination; no credential or binary content printed to logs. |
| Resolve / `resolveManifestCommand` | `MYSQL_V1_RELEASE_TAG`, `MYSQL_V1_ARTIFACT_ROLE` | One UTF-8 JSON object containing **only** `manifestStorageRecordId`, equal to the requested canonical locator. |

Upload kind is exactly one of `binary`, `attestation`, `signature-evidence`, `manifest`. Artifact
role is exactly one of `har`, `hap`, `test-hap`. Repository-secret access may supply only the
approved secret variable names from `secretNames`; never persist their values in a command,
manifest, receipt or attestation.

The canonical logical locator is `release-tag/artifact-role/manifest.json`, with
`manifestLocatorPattern` fixed to `^[A-Za-z0-9._-]+/(har|hap|test-hap)/manifest\.json$`.
This is a storage-record namespace, not a local Windows path or a token-bearing download URL.

A stored promotion manifest has the exact keys `schemaVersion`, `releaseTag`, `sourceCommit`,
`role`, `binary`, `attestation`, `signatureVerification`, `createdAtUtc`. `binary` contains
`fileName`, `byteLength`, `sha256`, `storageRecordId`; `attestation` contains `fileName`, `sha256`,
`storageRecordId`. Callers independently supply `expectedReleaseTag`, `expectedRole`,
`expectedSourceCommit`; accepting a manifest's own self-declared values as the expected values
does not verify identity.

**The current promotion-manifest validator treats every `role: "hap"` manifest as signed.**
This is enforced by `storedArtifactManifestViolations()` in
[`tools/check-mysql-v1-evidence.mjs`](../../tools/check-mysql-v1-evidence.mjs); unsigned campaign
metadata is checked separately by `validateCampaignArtifacts()` / `validateBinaryArtifact()`.
It requires one passing signature-verification record with a separate
`evidenceStorageRecordId`; HAR and test-HAP manifests require `signatureVerification: null`.
An unsigned functional-campaign HAP instead uses `campaign.artifacts.hap` and its binary
attestation. Do not invent a signature to pass a signed-HAP promotion manifest, conflate a
test HAP with a signed production HAP, or require a publication receipt just to freeze unsigned
candidate metadata.

## Evidence capture and promotion order

1. **Approve the store before campaign freeze.** The owner verifies the real access, retention
   and command behavior on authorized data, retains a sanitized round-trip/provenance record,
   and reviews the complete contract. `npm run check:mysql-v1-lab-ready` checks this contract
   together with fixtures/datasets/procedures while the campaign remains `blocked`; it does not
   contact the store or prove authorization, retention or successful download.
2. **Store the actual candidate binaries and attestations.** The build owner identifies the clean
   source commit, production fingerprint and release-mode HAR, production HAP and test HAP.
   For each actual binary, compute byte length and SHA-256, use the authorized store, and
   independently verify downloaded bytes. Keep binaries out of Git and out of text scanners.
   Populate `campaign.artifacts.har`, `.hap`, `.testHap` with the exact schema fields after
   review, not from expected paths or names.
3. **Bind the committed sanitized attestations.** Each binary's five-line UTF-8 attestation is,
   in order, `role=...`, `fileName=...`, `byteLength=...`, `sha256=...`,
   `storageRecordId=...`, matching the real metadata exactly. Its reference is `attestation.path`
   below the unified `artifacts/` root plus `attestation.sha256`. Separately store the attestation
   when promotion requires its own storage record. Retain the producer/approval provenance;
   hashing an invented attestation would not establish an artifact.
4. **Freeze and execute using those identities.** Run `npm run check:mysql-v1-frozen` only after
   the explicit owner-reviewed freeze. The functional campaign's unsigned source identity and
   the later annotated release-tag identity may differ only within the production-fingerprint
   rules in the [campaign contract](mysql-v1-evidence.md). Keep raw private logs, backups,
   dataset values and credential-bearing material out of committed evidence.
5. **Promote signed output only after real verification.** The signing owner records the
   independently verified signed HAP, signature result and separate signature-evidence object.
   Publish the correct tag/role manifest through the approved store. The consumer first resolves
   and downloads that manifest, validates it against independently supplied tag/role/commit,
   then retrieves and checks the binary/attestation/signature evidence. A resolvable ID without
   matching bytes is not a passing artifact.
6. **Retain through closure.** Signed-device smoke and actual AppGallery publication bind the
   same signed-HAP digest, tag and peeled commit. Do not substitute a later rebuild, overwrite
   an earlier object or delete evidence during a retry. Final delivery and retention ownership
   follow [release prerequisites](release-prerequisites.md#non-mutating-checks-and-execution-order).

## Verification surface and limits

The existing `tools\check-mysql-v1-evidence.mjs` exports the storage validators
`artifactUploadKindViolations`, `artifactUploadResultViolations`,
`artifactDownloadRequestViolations`, `manifestResolutionResultViolations`, and
`storedArtifactManifestViolations`. They validate contracts and supplied results; they are not
upload/download clients and do not certify any remote provider.

```powershell
# Non-mutating repository/fixture checks; no remote storage operations.
npm run test:mysql-v1-evidence
npm run check:mysql-v1-evidence
node tools\project-mysql-v1-evidence.mjs --check

# Exact pre-freeze admission, expected to fail until genuine owner inputs exist.
npm run check:mysql-v1-lab-ready
```

Runtime storage evidence is captured by the owner's separately approved `uploadCommand`,
`resolveManifestCommand` and `downloadCommand`, in the order appropriate to the object and
promotion above. No provider-specific CLI, retention guarantee, credential name, or actual
successful storage operation is inferred from these offline checks.
