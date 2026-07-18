# Object Browser — Implementation Plan (navigator tree)

| | |
|---|---|
| **Module** | `object-browser` → UI + view-model + Worker ops in `entry/` (HAP). **No `orcasql_core` changes** — the engine already exposes `query()`. |
| **Design** | [design.md](./design.md) · [../ui/design.md](../ui/design.md) (shell host) · [../ui/mockup.html](../ui/mockup.html) (visual reference) |
| **Roadmap context** | [../roadmap.md](../roadmap.md) — Milestone 2 (Browse & Query) |
| **Last updated** | 2026-06-27 |

This is the **standalone plan** for the Object Browser: a persistent Worker session, the metadata RPC ops that drive it, and a lazy expandable navigator tree (Connection → Databases → Tables · Views · Routines · Triggers · Events → leaves). Phases are numbered **within this module** (P1, P2, …) with **no dependency on any other module's plan**. It builds directly on the connector's public API and Worker bridge — see [../connector/plan.md](../connector/plan.md) (Milestone 1). Check items off as you go.

> **Current status (2026-06-27).**
> - **Design & visual reference: ✅ done** — this plan, [design.md](./design.md), and the **Object Browser** screen in [../ui/mockup.html](../ui/mockup.html).
> - **P1–P4: ✅ implemented & runtime-verified** — double-click a saved connection → live session → the tree populates with databases (user schemas + a **System Databases** folder) and lazy-loads Tables · Views · Routines · Triggers · Events; the right pane shows the SQL-editor placeholder. Verified end-to-end against **MySQL 8.0.44 (Azure)** over plain TCP (`caching_sha2_password`).
> - **Prerequisite carried from the connector:** TLS is **paused**, so a live session runs over **plain TCP** (`SslMode` `Disabled`/`Preferred`).
> - **Key implementation notes:** object groups query **`information_schema`** (uniform col-0 names); **double-click is timestamp-detected** (an ArkUI count:2 `TapGesture` conflicts with the row's single-tap `onClick`); the navigator + status-bar inputs are **`@Prop`** (plain child members don't re-sync with the parent's `@State`).

> **Decoupling.** This module touches only `entry/` — the Worker, the view-model, and the navigator UI. The engine stays untouched and UI-free; the only contract consumed is the connector's **public API + Worker DTOs** ([../connector/design.md](../connector/design.md#8-public-api-shape)).

---

## P1 — Worker session + metadata RPC ops

**Objective:** turn the test-and-close Worker into a **session host** and expose the metadata operations the tree needs, end-to-end (no UI yet).

**Tasks**
- [ ] **Generalize the RPC envelope** in `entry/.../infrastructure/rpc/RpcMessages.ets`: rename `TestRequest` → `RpcRequest`, add `op`, `connId`, `schema`, `objectType`; extend `RpcResponse` with `op` and `dataJson`. Keep both flat `@Sendable` (primitives only) — see [design.md](./design.md#5-rpc-envelope-extended-still-flat-sendable).
- [ ] **Session registry** in `entry/.../workers/engine.worker.ets`: host neutral `DbConnection` sessions and dispatch `onmessage` on `req.op`.
- [ ] `connect`: rebuild `ConnectionConfig` from the request (as `handleTest` does), `connect()`, store under `connId`, reply `serverVersion`/`serverFamily`/`tlsActive`. Keep the existing transient `test` path.
- [ ] `listDatabases`: `SHOW DATABASES` → `string[]` → `JSON.stringify` into `dataJson`.
- [ ] `listObjects`: map `objectType` → the escaped statement ([design.md](./design.md#3-lazy-loading--the-object-queries)); reduce rows to `{ name, sub? }[]` → `dataJson`.
- [ ] `disconnect`: `close()` the session and remove it from the map.
- [ ] **Escaping helpers** `escapeIdent` / `escapeString` (security, [design.md](./design.md#6-security--identifier--string-escaping-owasp-a03-injection)); use them for every interpolated `db`.
- [ ] **Robustness:** unknown `connId` or a mid-session drop replies `ok:false` with a typed error (no Worker crash).
- [ ] **`EngineRpcClient`** (`entry/.../infrastructure/rpc/EngineRpcClient.ets`): generalize the pending map to resolve the raw `RpcResponse`; add `openSession(connId,cfg,pwd):Promise<TestResult>`, `listDatabases(connId):Promise<string[]>`, `listObjects(connId,schema,objectType):Promise<ObjectRow[]>`, `closeSession(connId):Promise<void>`; keep `testConnection`.

**Touches:** `entry/.../infrastructure/rpc/RpcMessages.ets`, `entry/.../infrastructure/rpc/EngineRpcClient.ets`, `entry/.../workers/engine.worker.ets`, and the registered driver's `MetadataProvider`.

**Deliverable:** from a throwaway caller, `openSession → listDatabases → listObjects('tables') → closeSession` returns correct names against a real MySQL over plain TCP.

**Acceptance**
- The Worker hosts ≥1 live session keyed by `connId` and serves repeated metadata queries on it.
- `listDatabases` / `listObjects` return correct names; Routines carry their `PROCEDURE`/`FUNCTION` subtype.
- A name containing a backtick or quote does **not** break the follow-up statement.
- Unknown-session and dropped-connection cases resolve as typed errors, not crashes.

---

## P2 — Object-tree view-model

**Objective:** model the forest, the lazy builders, and the flatten-to-rows projection — independent of the UI.

**Tasks**
- [ ] New `entry/.../features/object-browser/model/ObjectTree.ets`: `TreeNodeKind`, `TreeNode`, `TreeRow` ([design.md](./design.md#2-tree-structure--node-model)).
- [ ] `buildDatabaseNodes(connId, names)`: split user vs the four system schemas → user `Database` nodes + a `SystemGroup` containing the system `Database` nodes.
- [ ] `staticObjectGroups(connId, schema)`: the five `ObjectGroup` nodes (Tables/Views/Routines/Triggers/Events), expandable, unloaded.
- [ ] `buildLeafNodes(group, rows)`: `{name,sub?}[]` → leaf nodes with the right kind/glyph (Routine leaf picks ⚙/ƒ from `sub`).
- [ ] `flatten(forest):TreeRow[]`: pre-order walk descending only into `expanded` nodes; carry `depth`.
- [ ] `configFromProfile(profile):ConnectionConfig` helper (inverse of `Index.deriveProfile`) for reconnect.
- [ ] Stable `key` derivation (`connId::schema::group::name`) used everywhere for `ForEach` keys + click routing.

**Touches:** `entry/.../features/object-browser/model/ObjectTree.ets` (new).

**Deliverable:** pure functions that turn a connection + fetched names into a correct, flatten-able forest (unit-checkable without ArkUI).

**Acceptance**
- System schemas land under `SystemGroup`; user schemas stay top-level.
- `flatten()` yields exactly the visible rows for any expansion state, with correct `depth`.
- Keys are unique and stable across reloads.

---

## P3 — Navigator tree UI

**Objective:** replace the flat `SideNav` list with the lazy, indented tree.

**Tasks**
- [ ] Rework `entry/.../features/object-browser/components/SideNav.ets` to render `visibleRows`: indent by `depth`, caret (▸/▾) or spinner, kind glyph, label, hover ⋯.
- [ ] Callbacks `onToggle(key)` / `onSelect(key)` / `onAdd()`; expandable rows toggle, leaves select.
- [ ] Inline **loading** row (muted "Loading…") and **error** row (red message + Retry) per [design.md](./design.md#8-navigator-tree-ui).
- [ ] Connection-row state styling: greyed (disconnected), normal (connected), spinner (connecting), ⚠ (error); reveal **Refresh** / **Disconnect** on hover.
- [ ] Glyph set per `TreeNodeKind` centralized in the view-model.

**Touches:** `entry/.../features/object-browser/components/SideNav.ets`.

**Deliverable:** an expandable tree that renders any forest/`visibleRows` with per-node loading/error affordances.

**Acceptance**
- Carets expand/collapse; depth indentation is correct at every level.
- Loading and error states render inline without blocking the shell.
- Large forests scroll smoothly (swap to `LazyForEach` if a stress schema demands it).

---

## P4 — Wiring & connection lifecycle (Index + detail pane + status bar)

**Objective:** connect the UI to the Worker — expand-to-connect, lazy expand, disconnect, and real status.

**Tasks**
- [ ] `Index.ets`: hold `@State visibleRows: TreeRow[]`, the canonical forest (rebuilt from `connections`), and a non-persisted `connId → state` map; reassign `visibleRows = flatten(forest)` on every change.
- [ ] `onConnect(profile)`: `SecretStore.getPassword(id)` → `configFromProfile` → `engineClient.openSession`; success → `connected` + `listDatabases` + `buildDatabaseNodes` + expand; failure → `error` + inline message.
- [ ] `onToggle(key)`: **Connection** → auto-connect if needed, then load databases; **Database** → attach `staticObjectGroups`; **ObjectGroup** → `listObjects` → `buildLeafNodes`; collapse just toggles. Set `loading`/`error` around each fetch; cache via `loaded`.
- [ ] `onDisconnect(connId)`: `closeSession` → collapse + drop loaded children + mark `disconnected`.
- [ ] **Wire the dead Connect button** in the detail pane to `onConnect`; add **Disconnect** when connected; **Refresh** clears `loaded` and re-toggles.
- [ ] `StatusBar.ets`: reflect real session state (connected / connecting / error), not mere selection.

**Touches:** `entry/.../app/pages/Index.ets`, `entry/.../app/shell/StatusBar.ets` (+ `features/object-browser/components/SideNav.ets` props).

**Deliverable:** end-to-end — **expand a saved connection → it connects → databases appear (system grouped) → open a database → open Tables → table leaves load**; Disconnect collapses and greys it.

**Acceptance**
- Expanding a disconnected connection auto-connects (spinner) then lists databases; the Connect button does the same.
- Each object group lazy-loads on first expand and caches; Refresh re-queries.
- Disconnect tears down the session and resets the subtree; reconnect works.
- The shell stays responsive throughout (all I/O on the Worker); the status bar tracks the live session.

---

## Tests & verification

- **Build (required):** the real ArkTS compiler catches `@Sendable`/structural lints the LSP misses — build the entry HAP after each phase:
  ```pwsh
  $env:DEVECO_SDK_HOME = "C:\Program Files\Huawei\DevEco Studio\sdk"
  $env:PATH = "C:\Program Files\Huawei\DevEco Studio\tools\node;" + $env:PATH
  & "C:\Program Files\Huawei\DevEco Studio\tools\hvigor\bin\hvigorw.bat" `
      --mode module -p module=entry@default -p product=default assembleHap --no-daemon
  ```
- **View-model unit checks (P2):** `buildDatabaseNodes` system grouping, `flatten()` visibility/depth, key stability.
- **Security (P1):** a database/object name containing `` ` `` or `'` must not break the follow-up query (escape round-trip).
- **Integration (needs reachable MySQL, plain TCP):** connect → databases (user + System folder) → five groups → leaves; empty group → "(empty)"; bad creds / host down / mid-session drop → inline error + reconnect; permission-denied schema isolated to its node.
- **Threading:** the shell stays responsive while a large group loads.

---

## Definition of done (module)

- P1–P4 acceptance criteria met.
- `orcasql_core` remains **untouched and UI-free**; all DB access goes through the Worker RPC bridge.
- App-generated metadata statements are **escaped** (no injection via server-returned names); the browser issues read-only statements only.
- [../ui/design.md](../ui/design.md) and [../ui/mockup.html](../ui/mockup.html) reflect the navigator tree; [../roadmap.md](../roadmap.md) marks the Object Browser **in progress** and links here.
