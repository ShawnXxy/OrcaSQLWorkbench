# `entry` — OrcaSQL Application HAP

`entry` is the executable HarmonyOS module. It owns ArkUI, application state, secure persistence, the UI-to-Worker RPC bridge, and the stateful database Worker. Database wire implementations remain in driver HAR packages.

| | |
|---|---|
| **Kind** | HAP (executable), form factors `2in1` + `tablet` |
| **Design docs** | [UI shell](../docs/ui/design.md) · [object browser](../docs/object-browser/design.md) · [SQL editor](../docs/sql-editor/design.md) |
| **Remaining work** | [../docs/roadmap.md](../docs/roadmap.md) |

## Structure

```text
src/main/
├─ ets/
│  ├─ app/
│  │  ├─ ability/               EntryAbility and EntryBackupAbility
│  │  ├─ pages/                 Index root page/composition
│  │  └─ shell/                 TitleBar, MenuBar, Toolbar, StatusBar
│  ├─ features/
│  │  ├─ connections/
│  │  │  ├─ components/         ConnectionCard
│  │  │  ├─ dialog/             ConnectionDialog
│  │  │  ├─ model/              ConnectionProfile, UI driver descriptors, profile mapper
│  │  │  └─ data/               Driver list, seed data, Preferences/Asset stores
│  │  ├─ object-browser/
│  │  │  ├─ components/         SideNav
│  │  │  └─ model/              ObjectTree nodes/builders/flattening
│  │  └─ sql-editor/
│  │     ├─ components/         SqlWorkspace, CodeEditorHost, ResultPane
│  │     ├─ dialog/             PreferencesDialog
│  │     ├─ services/           View model, execution coordinator, result store, policies
│  │     ├─ model/              Editor tabs, settings, dialect profile, bridge messages
│  │     └─ data/               Workspace/history/settings stores, private FS, export
│  ├─ infrastructure/
│  │  ├─ driver/                DriverRegistry composition root
│  │  ├─ metadata/              MetadataCatalog (cached neutral metadata)
│  │  ├─ clipboard/             Pasteboard adapter
│  │  └─ rpc/                   EngineRpcClient and RpcMessages
│  ├─ shared/theme/             AppColors, AppDimens, AppFonts
│  └─ workers/                  engine.worker.ets + queued SessionRegistry
├─ resources/rawfile/editor/    Generated local CodeMirror HTML/JS/CSS bundle
├─ resources/                   HarmonyOS resources and page/backup profiles
└─ module.json5                 Ability, device, and permission declarations
```

## Dependency direction

```text
app  ───────→ features
 │              │
 ├──────────→ infrastructure
 └──────────→ shared

features ───→ shared
features ───→ infrastructure (service calls only)
workers  ───→ infrastructure + neutral @arkdb contracts
```

`DriverRegistry` is the only application file that selects concrete database drivers. Feature components and the Worker should otherwise use neutral contracts/capabilities.

## Runtime flow

1. `EntryAbility` initializes logging and loads `app/pages/Index`.
2. `Index` loads saved connection profiles and renders app shell/features.
3. `EngineRpcClient` posts flat `@Sendable` requests to `engine.worker.ets`.
4. The Worker obtains a `DbDriverFactory` from `DriverRegistry` and owns live `DbConnection` instances.
5. Browser, editor, and capability-gated control sessions run through independent promise queues in `SessionRegistry`.
6. Metadata requests use the driver's `MetadataProvider`; MySQL SQL does not live in the app module.
7. Connected workspaces mount the local CodeMirror bundle through `CodeEditorHost`; first execution lazily
	opens an isolated editor session and streams exact bounded rows through acknowledged RPC events.
8. The active tab combines exact retained results with authoritative transaction state, capability-gated Stop/timeout selection, deterministic user/timeout/force intent, confirmed force fallback, and timeout progress states. Ordinary non-mutating RPCs have finite deadlines; stream listeners and timers clean up on every terminal channel path. Results are virtualized, exportable, and persisted across restarts.

Known gaps in this module are listed in [../docs/roadmap.md § 4](../docs/roadmap.md#4-pending-backlog) and [§ 5](../docs/roadmap.md#5-current-limitations).

## Placement guide

| New code | Location |
|---|---|
| SQL editor tabs/grid/history | `features/sql-editor/` |
| Connection form/profile behavior | `features/connections/` |
| Navigator/catalog behavior | `features/object-browser/` |
| Generic ArkUI control/theme | `shared/` |
| File, preference, platform, RPC adapter | `infrastructure/` or the owning feature's `data/` |
| Ability/root navigation/composition | `app/` |
| Worker entry/dispatch | `workers/` |

Avoid returning feature coordination to `Index.ets`; new features should own their view-model/coordinator and let `Index` compose them.

## Important configuration

- [`build-profile.json5`](build-profile.json5) registers `workers/engine.worker.ets`.
- [`src/main/module.json5`](src/main/module.json5) registers abilities and `ohos.permission.INTERNET`.
- [`src/main/resources/base/profile/main_pages.json`](src/main/resources/base/profile/main_pages.json) registers `app/pages/Index`.
- [`oh-package.json5`](oh-package.json5) maps `@arkdb/mysql` to the local `orcasql_core` HAR.
- [`../tools/sql-editor-web/`](../tools/sql-editor-web/README.md) owns the pinned Web source and
	deterministic generator. Files under `src/main/resources/rawfile/editor/` are generated.
