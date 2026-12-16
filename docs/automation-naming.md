# Workbench automation naming rules

**Status:** Approved naming convention; workflow adoption is tracked in [R18](roadmap.md#r18).

**Scope:** Repository-owned GitHub Actions workflows in `ShawnXxy/OrcaSQLWorkbench`. Website and upstream ArkDB automation are outside this convention's scope.

## Intent and approach

An Actions entry should reveal its source, intended action, and target without making a validation run look like publication.

The selected approach adds contextual run titles and meaningful, stable job labels. It preserves existing workflow names, job IDs, and provenance-sensitive job names. The alternative considered was website-style merged-PR lookup; that would add API calls and job dependencies and still could not provide lookup results to the top-level `run-name`. It is not part of this design.

This is a naming change, not a new automation pipeline. No PR lookup jobs, publication routes, activation changes, or cross-repository changes are included.

## Naming layers

| Surface | Rule |
|---|---|
| Workflow file | Keep existing filenames and paths. They identify workflows to tooling. |
| Workflow `name` | Stable catalog label. Keep all existing values; do not add PR numbers, refs, versions, or run IDs. |
| Workflow `run-name` | Contextual execution title: `<source> \| <action> \| <target>[ \| <context>]`. |
| Job ID, `jobs.<id>` | Stable code identifier used by dependencies and outputs. Preserve existing IDs; use lowercase kebab-case for new IDs. |
| Job `name` | Stable, specific action-and-target label. Names intended as required checks must be unique across workflows and must not contain PR numbers, refs, SHAs, or attempt numbers. Preserve the existing digest-bearing proof-name exceptions below. |

Use English sentence case, established product/acronym spelling (`Workbench`, `ArkDB`, `SQL`, `PR`, `HAP`, `APP`), and ASCII ` | ` separators in run titles. Do not add an extra `CI` or `automation` prefix.

## Run sources and identity

| Event | Source field | Identity and optional context |
|---|---|---|
| `pull_request` / `pull_request_target` | `PR #<number>` | Read the event's PR number. If showing the candidate SHA, use the PR's head SHA; do not confuse it with the workflow execution SHA. |
| `push` | `Push` | Show the pushed ref and SHA from the event context. Distinguish branch refs from tag refs. A push is not automatically a PR merge. |
| `workflow_dispatch` | `Manual` | Show the selected execution ref. For promotion, also show the explicit lane, version, and `source_sha` input; the execution ref is not the selected candidate. |
| `schedule` | `Scheduled` | Show the execution ref. A policy revision discovered during execution belongs in the result, not a speculative title. |
| `workflow_run` | `After checks <run-id>` | Use the triggering run's ID, `head_branch`, and `head_sha`, not the orchestration workflow's default-branch ref/SHA. |

Handle each configured event explicitly; do not use `Manual` as a catch-all. Do not infer PR identity from commit messages, branch names, or a previous run. A PR created by version, promotion, or policy automation is an output, not the run's source PR.

Use only event/input data available when the title is evaluated. GitHub's [context-availability reference](https://docs.github.com/en/actions/reference/workflows-and-actions/contexts#context-availability) permits `github`, `inputs`, and `vars` for `run-name`, but not `needs` or step outputs. This design needs no new variables or metadata-fetching steps. SHA placeholders below represent full SHAs; no runtime abbreviation helper is required.

## Workbench action and job vocabulary

The workflow `name` values remain unchanged. The following are the target run-title fields and job labels, not already-applied changes.

| Workflow file | Action / target in `run-name` | Job labels |
|---|---|---|
| `sql-editor-checks.yml` | `Validate` / `Workbench checks` | `verify`: **new explicit label** `Validate Workbench checks` |
| `signing-secrets.yml` | `Validate` / `Signing material` | `verify`: **new explicit label** `Validate signing material` |
| `branch-policy.yml` | `Validate` / `Branch policy` | Preserve `Branch policy`. |
| `copilot-pr-review.yml` | `Request review` / `Workbench` | `request-review`: **new explicit label** `Request Copilot review` |
| `privacy-policy-sync.yml` | `Sync` / `Workbench privacy policy` | `sync`: **new explicit label** `Sync bundled privacy policy` |
| `build.yml` | `Build unsigned` / `Workbench HAP` | `unsigned-build`: **new explicit label** `Build unsigned Workbench HAP` |
| `branch-promotion.yml` | `Prepare promotion` / `Workbench branches` | Preserve `Prepare promotion plan`, `Validate promotion candidate (<plan-sha256>)`, and `Open frozen promotion PR`. |
| `version-preparation.yml` | `Prepare version` / `Workbench` | Preserve `Prepare release version plan` and `Create release version PR (<plan-sha256>)`. |
| `release.yml` | `Disabled` / `Retired HAR template` | `draft-har`: **new explicit label** `Retired HAR release (disabled)`; retain its hard-disabled state. |

`Disabled` is reserved for the existing hard-disabled template, not a new execution stage. The template is not an ArkDB publication route.

Names describe intended operations, not successful outcomes. `Request review` does not mean review completed; `Prepare version` does not mean a PR was created; `Build unsigned` does not mean an installable or signed package exists. Skipped, disabled, failed, canceled, and successful outcomes remain execution results.

Workbench's toolchain-free checks must not be labeled as native compilation or device acceptance. Checking signing material is not signing. Policy sync proposes bundled-policy changes; it does not deploy the website or update installed apps. Promotion creates a PR, not a target-branch merge. No current active Workbench workflow should be labeled `Publish APP` or `Publish ArkDB`.

## Example execution titles

These examples are schematic; `PR #100` is hypothetical, and placeholders are replaced with event/input values.

```text
PR #100 | Validate | Workbench checks
PR #100 | Validate | Signing material
PR #100 | Validate | Branch policy
PR #100 | Request review | Workbench
Push | Validate | Workbench checks | branch master @ <sha>
After checks <run-id> | Prepare version | Workbench | stage @ <source-sha>
Scheduled | Sync | Workbench privacy policy | branch master
Manual | Sync | Workbench privacy policy | branch master
Manual | Build unsigned | Workbench HAP | branch master @ <sha>
Manual | Prepare promotion | Workbench branches | branch <execution-ref>; lane stage; version <version>; source <source-sha>
Manual | Disabled | Retired HAR template | branch master
```

Both direct pushes and PR merges use `Push` unless the event itself establishes a more specific source. This deliberately does not promise post-merge PR-number correlation.

## Compatibility and adoption boundary

Keep `SQL editor checks` exactly: version preparation names it in `workflow_run.workflows` and validates the triggering run's name (`.github\workflows\version-preparation.yml:5-8`, `tools\release\prepare-release-version.mjs:425-432`).

Keep `Branch policy` and all existing promotion/version job names exactly. In particular, retain the complete plan SHA-256 in proof-job names; do not prepend PR context, restyle the prefix, or shorten the digest (`tools\branches\branch-policy.mjs:7-10,58-60,304-428`; `tools\release\release-version.mjs:8-11,167-169`).

Adding display fields is not automatically compatible with local guards. The canonical branch-workflow validator compares the complete reviewed workflow, and the unsigned-build guard currently rejects extra top-level `run-name` and job `name` fields (`tools\branches\branch-policy.mjs:304-428`; `tools\release\release-policy.mjs:231-246`). Adoption must update their exact reviewed expectations and corresponding regressions together, without accepting arbitrary names or weakening operation restrictions.

`release.yml` has an additional dormant-template restriction: `isDormantReleaseWorkflow` rejects any top-level `run-name`, including literal titles, and every `${{ ... }}` occurrence (`tools\release\release-policy.mjs:203-229`). For this retired template only, adoption must admit the exact top-level title `Manual | Disabled | Retired HAR template | ${{ github.ref_type }} ${{ github.ref_name }}` while retaining expression rejection everywhere outside that exact field value. The fixed `draft-har.name` label above remains literal. Preserve canonical JSON, the manual-only `workflow_dispatch` trigger, empty workflow permissions, absent-or-empty job permissions, every job's literal `if: false`, and the bans on job `secrets` and `environment`.

Extend the dormant-workflow regressions in `tools\release\release-workflow.test.mjs:1346-1402` to accept the unchanged template and this exact display-only addition with its literal job label while proving that release capabilities remain blocked. Reject other title values or expressions, expressions in other fields, extra top-level keys or trigger events, non-empty permissions, jobs without literal `if: false`, credential bindings, and ambiguous syntax. The naming exception must not become general expression admission.

New explicit labels require a one-time check of external bindings, particularly required-status-check bindings for the two `verify` jobs. Live repository bindings were not inspected for this design. If an existing binding depends on the old label, retain that label until an owner coordinates the binding change; do not silently remove or replace it. GitHub recommends [unique job names across workflows](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches) to avoid ambiguous required checks.

Keep events, path filters, conditions, dependencies, checkout identities, permissions, concurrency keys, enablement flags, and receipt validation unchanged. A clearer title grants no permission, proves no execution, and activates no guarded operation.

## Reference

The display/source distinction follows [OrcaSQL-Workbench/orcasql-workbench.github.io#11](https://github.com/OrcaSQL-Workbench/orcasql-workbench.github.io/pull/11), without importing its source-resolution jobs or publication vocabulary into Workbench.
