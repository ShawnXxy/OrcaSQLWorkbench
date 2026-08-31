# MySQL v1 evidence campaign

This directory is the source of truth for the consolidated API-24 release campaign.

- `schema.json` describes the committed campaign document.
- `campaign.json` stores fixture declarations, procedures, functional runs, signed-HAP smoke runs,
  synthetic-dataset approval, and AppGallery publication records.
- `artifacts/` accepts sanitized UTF-8 attestations and run evidence only. HAR and HAP binaries are
  never committed or scanned as text.
- `../mysql-v1-acceptance.json` owns required MySQL versions and scenario coverage.
- `../artifact-storage.json` owns the persistent binary-storage contract.
- `../../connector/evidence/required-cases.json` owns immutable connector case definitions.

Run `npm run check:mysql-v1-evidence` to validate the campaign. The normal command permits a fully
blocked scaffold and does not require built binaries. Passing this generic evidence check does not
imply that the campaign is lab-ready, frozen, functional-executed, or executed. Use the exact stage
command for the transition being claimed:

| Command | Exact campaign state | Additional prerequisites enforced after normal validation |
|---|---|---|
| `npm run check:mysql-v1-lab-ready` | `blocked` | Approved and attested tablet and 2in1 devices; every server referenced by a release-blocking run approved and attested; approved and attested synthetic dataset inventory; all eight procedure purposes approved; operational artifact storage |
| `npm run check:mysql-v1-frozen` | `frozen` | Normal frozen-campaign validation, including release-mode source identity and stored binary metadata |
| `npm run check:mysql-v1-functional` | `functional-executed` | Every non-logging release-blocking run passed while logging privacy-audit rows remain blocked |
| `npm run check:mysql-v1-executed` | `executed` | Every release-blocking functional and logging row passed |

The four stage flags are mutually exclusive. `--require-signed-smoke` and
`--require-appgallery-publication` remain separate later release gates and optional until their
respective tasks. The gate also checks every committed connector, editor, server-metrics, and
roadmap projection after canonical CRLF-to-LF normalization, rejects lone carriage returns, and
verifies projected artifact copies byte-for-byte against their source digests. Write mode removes
stale files from the two generated artifact roots, and check mode rejects unexpected files or
repeated Markdown projection markers.

Blocked runs contain no observations, procedure results, or artifacts. Executed evidence must use
approved fixtures and procedures, sanitized regular UTF-8 files below this directory's
`artifacts/` root, and matching lowercase SHA-256 digests. Binary metadata refers only to opaque
persistent-storage record IDs plus committed five-line UTF-8 attestations.

`syntheticDatasetApproval.profileIds` must exactly match the acceptance contract. Frozen and
executed campaigns require an approved UTF-8 dataset attestation whose five-line metadata binds the
approval to the profile count and canonical inventory SHA-256. Blocked campaigns preserve the
required inventory and digest with `approved: false` and `attestation: null`.

Only C5 rows referencing a declared `MariaDB` / `mariadb-experimental` server may be non-blocking;
adding C5 to a MySQL or serverless row does not reclassify it. Run IDs are unique across functional,
signed-smoke, and publication records. Storage operations remain unavailable until the storage
contract is approved and operational. Stored manifests are accepted only when they match the
caller-requested tag, artifact role, and expected source commit.

`tools/project-mysql-v1-evidence.mjs` derives the connector, SQL editor, server-metrics, and roadmap
views. Generated connector and editor artifacts are byte-for-byte regular copies beneath their
existing canonical artifact roots; projections never embed artifact contents or sensitive fixture
details. The path below the unified `artifacts/` root is preserved below each run directory, so
same-basename files from different evidence subdirectories remain distinct. Projection roots are
validated against the canonical repository before traversal, deletion, or copy. Each device fixture
included in the editor projection must contain exactly one of every mapped editor scenario.
JSON and Markdown projection outputs receive the same linked-ancestor, final-link, hard-link, and
canonical-containment checks. Their generated text is written with canonical LF line endings and
compared after CRLF-to-LF normalization; lone carriage returns remain stale. Projected evidence
artifact copies are not normalized and remain byte-for-byte.

`tools/source-fingerprint.mjs` hashes only tracked production files from the paths frozen by the
release plan. For each ordinally sorted normalized path it hashes an unsigned 64-bit big-endian path
length, the UTF-8 path bytes, an unsigned 64-bit big-endian mode length, the tracked Git mode as
ASCII bytes, an unsigned 64-bit big-endian file length, and the file bytes. Text inputs use
LF-normalized bytes so a clean commit has the same fingerprint
across checkout line-ending settings; binary resources remain byte-exact. Production symlink and
gitlink entries are rejected.
Root `AppScope/app.json5` and `build-profile.json5` are included as canonicalized JSON5: only
`versionCode`, `versionName`, `vendor`, and `signingConfigs` are removed, so behavioral identity,
resource, SDK, product, and module changes still alter the fingerprint. `AppScope/resources/` and
`orcasql_core/src/main/module.json5` are also hashed as production inputs.
`orcasql_core/oh-package.json5` is canonicalized with only its planned `version` mutation removed,
so its entry point and runtime dependencies remain fingerprinted. Root/module `hvigorfile.ts`
definitions, `hvigor/hvigor-config.json5`, and referenced obfuscation/consumer rule files are
included as build inputs. Working-tree reads reject linked ancestors and canonical repository
escapes, and untracked files below production input roots fail the fingerprint. JSON5
canonicalization decodes Unicode and hexadecimal escapes before sorting and hashing. It rejects
`NaN`, infinities, and negative zero because JSON serialization would otherwise collapse distinct
values, and all fingerprinted text uses fatal UTF-8 decoding. Git tree and untracked path output
must also be valid UTF-8, and literal backslashes in repository paths are rejected rather than
rewritten into path separators.

`campaign.gitCommit` identifies the unsigned binaries used by the physical functional campaign.
Later signed records identify the peeled release-tag commit, which may differ because version and
release-only files are intentionally excluded from `sourceFingerprint`. Final release closure must
compare the tagged release tree fingerprint with the campaign fingerprint before accepting signed
smoke evidence; `--require-signed-smoke` performs that comparison. Commit equality would incorrectly
reject the planned versioning step.
