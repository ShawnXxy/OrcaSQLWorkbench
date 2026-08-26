# SQL editor target-device evidence

This directory stores the repository contract for roadmap S3.

- `schema.json` defines one row per device fixture and scenario.
- `matrix.json` contains all required tablet and 2in1 rows.
- `artifacts/` is reserved for sanitized UTF-8 evidence referenced by executed rows.

Run `npm run check:editor-evidence` to validate completeness, blocked-row shape, repetition counts, artifact paths and SHA-256 digests, and bounded privacy rules. A passing check validates the stored package only. It does not establish target-device behavior.

Each device fixture must contain these scenarios: retained Web state, mixed-profile activation, large-grid interaction, screen-reader order, font scaling, and Worker/Web recovery. Worker/Web recovery requires at least three repetitions. Duplicate scenarios for one device fixture are rejected.

Blocked rows require a precise reason, use no evidence artifacts, and state that execution did not occur. Executed `pass` and `fail` rows require a non-zero commit and at least one regular UTF-8 text artifact under `artifacts/` with a matching lowercase SHA-256 digest.

The matrix and artifacts must not contain SQL statements, result values, credentials, hostnames, IP addresses, connection strings, schema or database names, customer identifiers, URIs, PEM material, or private key material. The checker enforces bounded structured markers and patterns; the operator remains responsible for sanitizing every artifact.

Physical execution remains blocked until all of these inputs are evidenced:

- approved tablet and 2in1 fixtures;
- exact HarmonyOS build and API level for each fixture;
- an installable production HAP built from the recorded commit and mode;
- an approved target-device install/run command;
- operator-verified isolated synthetic multi-profile and large-result fixtures;
- approved screen-reader configuration and system font scale values;
- approved test-only Worker and Web fault injection.
