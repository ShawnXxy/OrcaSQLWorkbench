# OrcaSQL Workbench — Documentation

Navigation index. Written references are English; the [root README](../README.md) and [development-to-delivery flowchart](release/development-release.html) are Chinese.

**OrcaSQL Workbench** is a native **HarmonyOS NEXT** database client (ArkTS, Stage model) in the MySQL Workbench / DBeaver / Navicat category. It targets **PC / 2in1** first and adapts to tablet. The product contract is **MySQL v1; MariaDB compatibility is experimental** and does not block the MySQL release. MariaDB `ed25519` authentication and server metrics are unsupported.

---

## Start here

| If you want to… | Read |
|---|---|
| Understand what the project is and why it exists | [root README](../README.md) *(中文)* |
| Understand how the system is put together and why | [`architecture.md`](architecture.md) |
| Check the frozen MySQL v1 scope and release acceptance criteria | [`release/mysql-v1-acceptance.md`](release/mysql-v1-acceptance.md) |
| Know what is left to do, or what does not work yet | [`roadmap.md`](roadmap.md) |
| Build, test, or contribute | [`contributing.md`](contributing.md) |
| Name automation runs and jobs without changing workflow contracts | [`automation-naming.md`](automation-naming.md) |
| Create feature PRs or prepare preview/release promotion | [`contributing.md` §9](contributing.md#9-development-branches-and-promotion) |
| Follow development, testing, preview and formal-delivery boundaries visually | [Interactive lifecycle guide](release/development-release.html) *(中文; open the local HTML in a browser)* · [step-by-step operations](contributing.md#walkthrough-and-entry-points) |
| Understand one feature area in depth | [Feature-area documentation](#feature-area-documentation) |
| Find the purpose of a production source file | [`entry/README.md`](../entry/README.md#production-file-map) |

---

## Feature-area documentation

Each design document describes **how the shipped module actually works** — it is a maintenance reference, not a plan. Remaining work for every module lives in [`roadmap.md`](roadmap.md).

| Module | Design doc | Code |
|---|---|---|
| **Connector** — external driver integration and connection GUI | [`connector/design.md`](connector/design.md) | Pinned `@arkdb/mysql` HAR · `entry/.../features/connections/` |
| **Object browser** — schema navigator tree | [`object-browser/design.md`](object-browser/design.md) | `entry/.../features/object-browser/` |
| **SQL editor** — CodeMirror host, execution, result grid | [`sql-editor/design.md`](sql-editor/design.md) | `entry/.../features/sql-editor/` + `resources/rawfile/editor/` |
| **Logging** — HiLog + rotating file sink; raw-value redaction and device audit remain incomplete | [`logging/design.md`](logging/design.md) | ArkDB public logging interface · `entry/.../infrastructure/logging/` |
| **UI shell** — app shell and adaptive layout | [`ui/design.md`](ui/design.md) · [mockup](ui/mockup.html) | `entry/` · [README](../entry/README.md) |
| **Build & release** — workflows, terms, and current limits | [Guide](release/design.md) · [Implementation reference](release/implementation-reference.md) | `.github/` · `tools/` · `release/` |
| **Server metrics** — read-only server monitoring | [`server-metrics/design.md`](server-metrics/design.md) · [live compatibility evidence](server-metrics/evidence.md) | ArkDB metrics interface · `entry/.../infrastructure/metrics/` · `entry/.../features/server-metrics/` |

> **Preview the UI without building.** Open [`ui/mockup.html`](ui/mockup.html) in any browser. The top switcher shows Connections, the interactive SQL Workspace, Connection Detail, Choose Engine, and New Connection. Its state selector demonstrates running/cancellation, truncation, error/disconnect, memory pressure, transactions, and recovery. Nothing contacts a database.

---

## Documentation structure

```
README.md                     Project introduction (中文) — brief, links out
docs/README.md                This index
docs/architecture.md          System architecture and rationale
docs/roadmap.md               Future plan + pending backlog + current limitations
docs/contributing.md          Environment, build, tests, conventions
docs/automation-naming.md     Workflow run titles, job labels, and naming compatibility
docs/release/design.md        Short release guide, terms, and inline Mermaid workflows
docs/release/implementation-reference.md  Detailed release contracts and safety rules
docs/release/mysql-v1-acceptance.md    Frozen MySQL v1 product and evidence contract
docs/release/mysql-v1-evidence.md      Campaign contract and operator guidance
docs/release/development-release.html  Interactive development-to-delivery guide (中文)
docs/release/development-release.workflow.json  Editable source for the lifecycle guide
docs/release/development-release.LICENSE.txt    Lifecycle viewer license notice
docs/<area>/design.md         How the shipped feature area works
docs/server-metrics/evidence.md  Blocked server-metrics live compatibility matrix
docs/ui/mockup.html           Interactive UI preview
release/config/              Operational release policy, toolchain, storage, and build inputs
release/contracts/           MySQL v1 acceptance and immutable connector case definitions
release/schemas/             Campaign, connector, and editor JSON schemas
release/evidence/mysql-v1/campaign.json  Canonical campaign and approval/evidence state
release/evidence/mysql-v1/artifacts/    Sanitized attestations and run evidence, when present
release/evidence/mysql-v1/projections/  Generated connector/editor JSON and artifact copies
entry/README.md               HAP day-to-day reference + production file map
libs/                        Immutable driver HAR; provenance pin under release/config/
```

Three conventions keep this set maintainable:

1. **Design docs describe the present.** If one says "will", "planned", or "phase N", it is stale — the item belongs in the roadmap.
2. **All pending work is in `roadmap.md`,** with a code reference on every entry so a reader can re-verify rather than trust. There are deliberately no feature-specific plan files.
3. **No duplication.** A fact is stated once and linked to from everywhere else.

Folders under `docs/` are feature areas, not HarmonyOS module boundaries. This keeps related assets such as `ui/mockup.html` beside their design while the application README owns its detailed production file map.

`docs/` holds design notes, developer documentation, and supporting illustrations, not operational release data. The lifecycle guide's `.workflow.json`, HTML, and license stay together because the JSON is editable documentation source. Machine contracts, configuration, schemas, and sanitized evidence live under `release/`. The campaign is the sole evidence authority; its connector/editor JSON and artifact copies are generated projections, while server-metrics and roadmap prose stays in `docs/`. See the [campaign guide](release/mysql-v1-evidence.md) for the projection boundary. Absent evidence is not represented by empty artifact directories or invented records. Binaries and private operator inputs do not belong in tracked evidence; local APP outputs remain under the ignored `.release-output/` tree.

[`entry/README.md`](../entry/README.md) provides day-to-day application navigation. Driver source and package documentation live in [ArkDB](https://github.com/OrcaSQL-Workbench/ArkDB).

---

## Doc ↔ code map

| Doc folder | Code |
|---|---|
| `docs/connector/` | External `@arkdb/mysql` interface + `entry/.../features/connections/` |
| `docs/object-browser/` | `entry/.../features/object-browser/` |
| `docs/sql-editor/` | `entry/.../features/sql-editor/` + `entry/.../resources/rawfile/editor/` |
| `docs/logging/` | ArkDB logging interface + `entry/.../infrastructure/logging/` |
| `docs/ui/` | `entry/.../app/` (shell) + `entry/.../features/connections/` |
| `docs/release/` | `.github/workflows/` · `.github/actions/` · `tools/` · `release/` |
| `docs/server-metrics/` | ArkDB metrics interface · `entry/.../infrastructure/metrics/` · `entry/.../features/server-metrics/` |

---

## Where to work

Production source lives in `src/main/ets`, `src/main/resources`, and the module manifests. Developer documentation belongs in `docs/`; operational release records belong in `release/`.

Do not hand-edit `build/`, `oh_modules/`, `.preview/`, `**/BuildProfile.ets`, `oh-package-lock.json5`, or the generated CodeMirror bundle under `entry/src/main/resources/rawfile/editor/`. Build commands, checks, and the rules the architecture guard enforces are in [`contributing.md`](contributing.md).
