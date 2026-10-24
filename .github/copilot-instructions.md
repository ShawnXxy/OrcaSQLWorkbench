# Copilot instructions — OrcaSQL Workbench

Repository context: [`AGENTS.md`](../AGENTS.md). Read it first.

## Code review posture

- Summarize the change, then comment on it.
- Cite `file:line`. Be specific enough that the author can act without re-reading the diff.
- **Suggest; do not mandate.** Give the reasoning and leave the decision to the author.
- If you are not sure, say so plainly rather than guessing.
- **Do not assert external behavior as fact.** How GitHub, HarmonyOS, ArkTS, or any third-party API behaves cannot be verified from this repository. Flag such claims as unverified and state what would confirm them, so the author checks before acting.
- **Do not issue verdicts.** No approvals, no change requests, no "LGTM", no merge recommendations, no blocking language. Review, summarize, suggest — the author decides.

## Do not flag

- Anything `npm run check:architecture` already enforces ([`tools/checks/check-architecture.mjs`](../tools/checks/check-architecture.mjs)): MySQL SQL leaking into UI layers, retired source directories, `backup_config.json` excludes, and driver-registry composition. It runs on every pull request.
- The generated CodeMirror bundle under `entry/src/main/resources/rawfile/editor/`.
- Internals of the vendored ArkDB HAR; driver implementation reviews belong in ArkDB.
- Dependency manifests and lockfiles.

## Scrutinize

These are the areas a static check cannot judge. Reference: [`docs/architecture.md`](../docs/architecture.md).

### Security (§5)

- Credentials go through Asset Store Kit (HUKS-backed). Never plaintext `preferences`, never embedded in a saved `ConnectionConfig`.
- Passwords, salts, and key material are never logged. The authentication phase stays redacted in protocol tracing.
- SQL text is never logged.
- `SslMode` is honored strictly: `VERIFY_CA` validates the chain, `VERIFY_IDENTITY` also checks the hostname.
- Server `LOCAL INFILE` requests are refused.
- App-generated SQL (object browser, metrics) uses parameter and identifier escaping. User-authored SQL in the editor executes by design — that is not an injection finding.

### Threading (§4.3)

- Socket and network work stays off the UI thread.
- Only flat `@Sendable` DTOs cross the Worker boundary.
- One connection never processes overlapping commands — the per-session promise queue must hold.
- Results carry their originating profile and context, so stale or detached replies are dropped rather than applied.

### ArkTS language limits (§3.1)

No `any`, structural typing, `globalThis`, `Function.call` / `.apply` / `.bind`, prototype assignment, dynamic `require`, or indexed signatures. These fail the Hvigor compiler, not merely a linter.

### Portability (§4.2, §4.4)

Workbench imports only `@arkdb/mysql` from its pinned HAR. Profiles, credentials, form validation and app tags remain app-owned. General driver-interface fixes belong in ArkDB, not a copied local driver or Workbench-specific compatibility exports.

### Bounded results

Result streaming uses chunk-ACK backpressure. Flag unbounded buffering of result sets.

### Lifecycle

- Tab and session close resolves execution, command, transaction, and dirty state **in that order** before teardown.
- Cancellation and timeout paths are carried to completion, not merely initiated.

<!-- mermaid-ai-skills:start -->
## Mermaid Diagrams

When the user asks to create, edit, or visualize a diagram, follow the instructions in `.github/instructions/mermaid.instructions.md`.
<!-- mermaid-ai-skills:end -->
