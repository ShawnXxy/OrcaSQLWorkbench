# Connector evidence contract

This directory documents the repository-side evidence contract for roadmap cases C4, C5, C9,
and C10. Its machine records live under `release/`, not alongside this documentation.

- [`connector-evidence.schema.json`](../../../release/schemas/connector-evidence.schema.json)
  defines the JSON document shape.
- [`connector-required-cases.json`](../../../release/contracts/connector-required-cases.json)
  is the immutable source of canonical non-observation case definitions.
- [`live-compatibility-matrix.json`](../../../release/evidence/mysql-v1/projections/connector/live-compatibility-matrix.json)
  is the generated per-device result projection from the unified
  [MySQL v1 evidence campaign](../../release/mysql-v1-evidence.md).
- [`fixtures.md`](fixtures.md) records the sanitized fixture inventory and operator-owned inputs.
- `release/evidence/mysql-v1/projections/connector/artifacts/` holds generated sanitized copies
  referenced by executed `pass` and `fail` rows, when present.

Run `npm run check:connector-evidence` to validate the stored evidence package. A passing check confirms the document shape, blocked-row scaffolding rules, verdict semantics, executed-row artifact path and SHA-256 rules, and the bounded privacy checks below. It does **not** prove connector compatibility.

Do not add verdicts, device fixtures, observations, blockers, or evidence references to
`connector-required-cases.json`. Change a canonical case definition only through an explicit acceptance
contract revision; never derive requirements from the generated live matrix. Regenerate result
views with `node tools/project-mysql-v1-evidence.mjs` after the unified campaign changes.

Blocked rows are the only allowed scaffold until approved physical API-24 devices and operator-verified isolated synthetic fixtures are available. Blocked rows must not record observations or artifacts. An executed `pass` means the observed result equals the expected outcome; an executed `fail` means it differs. Expected rejection cases therefore pass when the expected and observed results are both `failure`.

Executed rows must use non-empty device and server fixture IDs. After normalizing separators, every raw artifact path must start with `artifacts/`; this rejects absolute, rooted, UNC, and prefix-altering forms such as `other/../artifacts/result.txt`. The checker also rejects escaping, missing, non-file, symbolic-link, and junction paths, then confirms that the canonical file remains below the canonical artifacts root.

Artifacts must be UTF-8 text without binary control characters. Before accepting a digest, the checker scans matrix strings and artifact text for PEM headers, embedded scheme URI tokens, and the forbidden names `host`, `hostname`, `ip`, `endpoint`, `username`, `user`, `password`, `schema`, `uri`, `salt`, `privateKey`, `certificatePem`, and `customer` when they appear as JSON fields or structured `label:` / `label=` text. These checks detect only the prohibited structured markers and patterns they enforce; operators remain responsible for excluding unlabeled secrets and identifiers. Accepted artifacts must have a matching lowercase SHA-256 digest.

Live verdicts require the production `ConnectionDialog` → `EngineRpcClient` → Worker → `MySqlConnection` path on approved physical API-24 devices against operator-verified isolated synthetic fixtures. Repository checker success is structural and bounded privacy-marker validation only; the live C4/C5/C9/C10 campaign remains a separate requirement.

The matrix and artifacts must stay free of hostnames, IPs, usernames, passwords, schema names, URIs, PEM material, and other sensitive data.
