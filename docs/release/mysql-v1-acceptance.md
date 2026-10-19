# MySQL v1 Release Acceptance

| | |
|---|---|
| **Contract status** | Frozen; release evidence pending |
| **Machine-readable contract** | [`release/contracts/mysql-v1-acceptance.json`](../../release/contracts/mysql-v1-acceptance.json) |
| **Last updated** | 2026-10-13 |

This document freezes the product scope, accepted limitations, and evidence required for the MySQL v1 release. Evidence tooling added by later release tasks must consume the machine-readable contract for the coverage decisions it owns rather than infer those decisions from prose.

## Supported product

- MySQL is the supported v1 engine.
- MariaDB compatibility is experimental and does not block the MySQL v1 release.
- MariaDB `ed25519` authentication is unsupported.
- MariaDB server metrics are unsupported.

## Candidate MySQL versions

- MySQL 5.7 latest available patch fixture.
- MySQL 8.0 fixture below 8.0.22.
- MySQL 8.0 fixture at or above 8.0.22.
- MySQL 8.4 LTS fixture.
- MySQL 9.x fixture.

## Intentional, non-blocking v1 limitations

These are accepted constraints for the released product, not claims that every constraint is already enforced by the current implementation. An implementation gap remains release-blocking until the code matches this contract. The 64 MiB logical-packet cap is implemented under [roadmap G3](../roadmap.md#g3).

- no prepared statements;
- no `CLIENT_MULTI_STATEMENTS`;
- no protocol compression;
- no connection pooling;
- logical MySQL packets are capped at 64 MiB before payload concatenation;
- exact `BIGINT` values use ArkTS `bigint`;
- read-only result grid;
- 50,000-row loaded-result cap;
- CSV/JSON export covers loaded rows only;
- no visual EXPLAIN;
- no phone layout;
- visible object-browser rows use `ForEach`;
- log files remain HiLog/file based and rotate synchronously at the configured size boundary;
- the connection list remains in the retained Home page;
- duplicate connection and additional session settings remain post-v1 work.

System appearance adaptation is implemented in the [shared UI resource palette and editor bridge](../ui/design.md#13-system-appearance). Its target-device UX evidence remains [U4](../roadmap.md#u4); local palette/browser tests do not add executed physical observations to the frozen database acceptance campaign.

## Required release evidence

- connector/TLS/authentication/cancellation;
- table metadata and object-browser lifecycle;
- Worker exit and Web recovery;
- editor state, accessibility, font scaling, and large-grid behavior;
- server metrics;
- backup/migration behavior;
- zero-sensitive-log audit;
- hosted CI;
- versioned artifact publication.

For `logging-pii-audit`, zero-sensitive means that raw secrets, identifiers, SQL, result values, metric/process details, and synthetic canaries are absent from every active and rolled log. Deterministic correlation tokens are pseudonymous rather than anonymous, so this audit does not establish a general PII-free claim.

## Machine-readable coverage interpretation

Future evidence checkers must consume `supportedVersionFamilies`; they must not infer required version families from prose.

This JSON is the machine-readable device/server coverage matrix, not the complete release-state record. Hosted CI and versioned artifact publication remain mandatory release gates, but they are not device or server scenarios and are enforced separately by the machine-readable toolchain, release-prerequisite, and release-workflow contracts added or approved by later tasks.

The values in `backupMigrationExpected` are release acceptance criteria. A platform result that differs is a failed campaign row requiring either a product fix or an explicit revision to this approved contract before release. The migration contract follows current storage ownership: workspace drafts, history, and document bindings live under the explicitly excluded `filesDir/sql-editor-private` root; connection profiles and SQL editor settings use ArkData Preferences and are expected to restore; passwords use Asset Store Kit and must be absent on a destination device.

`requiredConnectorCaseSource` intentionally names `release/contracts/connector-required-cases.json`, the immutable case-definition input created by the later evidence-contract task before any checker consumes this contract. The existing `live-compatibility-matrix.json` contains device fixtures, verdicts, observations, and evidence, so it remains a result projection rather than the source of required cases.

`connectorFixtureVersionFamilies` maps only the canonical connector cases projected from that source. It is not the complete server-fixture inventory. `requiredScenariosByVersionFamily` is an additive requirement: the later evidence campaign must add separate version-qualification runs for family/scenario cells not represented by a projected source case, and those qualification runs are not projected into `live-compatibility-matrix.json`.

For connector coverage, load `requiredConnectorCaseSource` and require one projected run for every canonical case ID and `requiredConnectorDeviceTypes` pair. C5 rows are mandatory evidence-package coverage but remain experimental and non-blocking. For non-C5 cases, map `serverFixture` through `connectorFixtureVersionFamilies` and map the source case to the unified scenario as follows:

- a case whose requirements contain `C9` maps to `connector-cancellation-races`;
- `rsa-full-auth-plaintext` maps to `connector-rsa-full-auth`;
- a C4 case with `expectedOutcome: failure` maps to `connector-negative-tls`;
- every other non-C5 case maps to `connector-tls-auth`.

Copy the source `sslMode` and `expectedOutcome` into `connectorCase`. This makes negative TLS, picker restart, RSA full authentication, and every cancellation race mandatory on both form factors.

`requiredRequirementsByScenario` is the authoritative requirement attribution for release-blocking rows. A scenario contributes to version or device coverage only when its requirement IDs exactly match that mapping. Experimental MariaDB rows are the sole exception: they must include C5, point to a declared `MariaDB` / `mariadb-experimental` fixture, and remain non-blocking.

`requiredProcedurePurposesByScenario` defines the approved operator procedure purposes that every executed row must record. `allOf` purposes are mandatory; `oneOf` requires at least one listed alternative. Backup migration therefore requires backup creation plus either restore or device migration, while the logging audit requires explicit log capture.

`requiredSyntheticDatasetProfiles` is the complete sanitized dataset inventory for the physical campaign. The campaign must preserve this exact list. Before the campaign can freeze or record any executed row, `syntheticDatasetApproval` must be approved and reference a UTF-8 approval attestation; the attestation records approval without containing dataset values or privacy-marker contents. `inventorySha256` is SHA-256 over the ordered profile IDs encoded as UTF-8, joined by LF, with one final LF. The attestation contains exactly five `key=value` lines named `status`, `profileCount`, `inventorySha256`, `approvalSource`, and `approvalDate`. `status` is `approved`; the count and digest must match the campaign record; the source is a sanitized identifier; and the date is a valid `YYYY-MM-DD` calendar date.
