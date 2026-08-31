# MySQL v1 artifact storage contract

The release-candidate artifact store is not approved. Until this contract is populated and
`approved` is `true`, the evidence campaign must remain blocked and must not contain HAR, HAP, or
test-HAP metadata.

The approved store must provide durable, access-controlled retention from certification through
release. Its owner is responsible for upload authorization, read authorization, retention,
deletion, recovery, and auditability. Credentials and token-bearing storage URLs must never be
committed.

The generic upload command receives these environment variables:

- `MYSQL_V1_ARTIFACT_PATH`;
- `MYSQL_V1_ARTIFACT_KIND`, with one of `binary`, `attestation`, `signature-evidence`, or `manifest`;
- `MYSQL_V1_ARTIFACT_ROLE`, with one of `har`, `hap`, or `test-hap`;
- `MYSQL_V1_RELEASE_TAG`;
- only the approved secret environment names from `secretNames`.

It writes one UTF-8 JSON object containing only `storageRecordId`. The download command receives
`MYSQL_V1_STORAGE_RECORD_ID` and `MYSQL_V1_DESTINATION_PATH`, creates exactly one regular file, and
does not print credential or binary content. The manifest resolver receives
`MYSQL_V1_RELEASE_TAG` and `MYSQL_V1_ARTIFACT_ROLE` and writes one UTF-8 JSON object containing only
`manifestStorageRecordId`.

The canonical manifest locator is `release-tag/artifact-role/manifest.json`. Promotion resolves and
verifies the manifest before downloading any binary. Signed HAP manifests include one passing
signature-verification record and its separate evidence storage record; HAR and test-HAP manifests
do not.
