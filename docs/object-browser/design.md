# Object Browser — Design (navigator tree)

| | |
|---|---|
| **Module** | `object-browser` — the schema/object navigator that populates after a successful login |
| **Code** | `entry/` (HAP) — UI, view-model and Worker operations; metadata models and providers are consumed through the external `@arkdb/mysql` interface |
| **Companion docs** | [../roadmap.md](../roadmap.md#42-object-browser) (remaining work) · [../connector/design.md](../connector/design.md) (engine it drives) · [../ui/design.md](../ui/design.md) (shell host) · [../ui/mockup.html](../ui/mockup.html) (visual reference) · [../architecture.md](../architecture.md) (system context) |
| **Status** | Built and in use — connection → databases → object groups → objects → lazy table columns, indexes, and foreign keys, with a caching metadata catalog |
| **Last updated** | 2026-08-30 |

After a connection authenticates, the left navigator turns it into an **expandable tree** — Connection → Databases → object groups → leaf objects — lazily loaded from server metadata. This is the **Object Browser**, the visible surface of **Milestone 1** ([../roadmap.md](../roadmap.md#21-m1--connect-and-browse)). It reuses the Worker RPC bridge and neutral `MetadataProvider`; the registered MySQL provider owns its `SHOW …` / `information_schema` statements while the Worker remains database-neutral.

> **Evidence boundary.** Deterministic provider, RPC, cache, and tree tests cover table-detail behavior. Live MySQL/MariaDB and SQL-mode verification remains [roadmap O1–O2](../roadmap.md#42-object-browser). Table data editing remains outside this feature.

---

## 1. What we learned from existing clients

Navicat, DBeaver, and MySQL Workbench converge on the same navigator model, which OrcaSQL adopts:

| Convention | Navicat | DBeaver | Workbench | OrcaSQL |
|---|---|---|---|---|
| Left **tree** of connections → schemas → objects | ✔ | ✔ (Database Navigator) | ✔ (Navigator › Schemas) | ✔ |
| **Expand a connection to open it** (connect on demand) | double-click | expand/connect | implicit on open | **expand auto-connects** + a detail-pane **Connect** button |
| **Lazy loading** — children fetched only when a node is expanded | ✔ | ✔ | ✔ | ✔ |
| **Object groups** under a schema (Tables / Views / Routines / …) | ✔ | ✔ | ✔ | ✔ |
| **Open vs closed** connection state (bold / greyed) | ✔ | ✔ (bold) | ✔ | ✔ |
| **System schemas** visible | shown | shown | shown | **grouped under a "System Databases" folder** |
| Per-node **refresh** | ✔ | ✔ | ✔ | ✔ |
| Type **icons** per node kind | ✔ | ✔ | ✔ | ✔ (glyphs) |

In MySQL a **database and a schema are synonyms**; `SHOW DATABASES` enumerates them. We keep the user's databases at the top and collect the four MySQL system schemas (`information_schema`, `mysql`, `performance_schema`, `sys`) under a collapsible **System Databases** node so the working set stays uncluttered (the Workbench/DBeaver default of mixing them in is the main thing we improve on).

---

## 2. Tree structure & node model

```
🐬 Connection                      (open │ closed │ connecting │ error)
├─ 🗄 <user database>              (schema)
│   ├─ 📋 Tables        → ▦ table
│   │                     ├─ ▤ Columns      → ▫ column
│   │                     ├─ ⌗ Indexes      → ⌗ index
│   │                     └─ ⇢ Foreign Keys → ⇢ foreign key
│   ├─ 👁 Views         → ◳ view
│   ├─ ⚙ Routines       → ⚙ procedure │ ƒ function
│   ├─ ⚡ Triggers       → ⚡ trigger
│   └─ ⏰ Events         → ⏰ event
└─ 📁 System Databases             (folder grouping the 4 system schemas)
    └─ 🗄 information_schema │ mysql │ performance_schema │ sys
        └─ … the same five object groups …
```

Every row is one `TreeNode`. Nodes are typed so the UI can pick a glyph, decide whether the row is expandable, and route an expand to the right loader.

```typescript
export enum TreeKind {
  Connection,     // root — one per saved ConnectionProfile
  SystemGroup,    // "System Databases" folder under a connection
  Database,       // a schema (user or system)
  ObjectGroup,    // Tables | Views | Routines | Triggers | Events
  Table, View, Routine, Trigger, Event,
  TableDetailGroup, Column, Index, ForeignKey
}

export class TreeNode {
  key: string = '';                 // stable path id, e.g. "prod::sales::tables::orders"
  kind: TreeKind = TreeKind.Connection;
  label: string = '';
  glyph: string = '';
  connId: string = '';              // owning connection (session key)
  schema: string = '';              // owning database (for groups/leaves)
  group: string = '';               // ObjectGroup discriminator: tables|views|routines|triggers|events
  objectName: string = '';          // owning table for table-detail groups/leaves
  sub: string = '';                 // leaf subtype, e.g. PROCEDURE|FUNCTION for a Routine
  expandable: boolean = false;
  expanded: boolean = false;
  loaded: boolean = false;          // children fetched at least once (lazy cache)
  loading: boolean = false;
  error: string = '';               // non-empty → render an inline error row
  children: TreeNode[] = [];

  // invalidation / staleness bookkeeping (see §3.5)
  stale: boolean = false;           // catalog generation moved on; children need a re-fetch
  loadVersion: number = 0;          // guards against a late reply overwriting newer children
  metadataLoading: boolean = false; // a catalog fetch is in flight for this node
  connectionVersion: number = 0;    // guards against a reply from a previous session
  connState: string = '';           // '' | 'disconnected' | 'connecting' | 'connected' | 'error'
}
```

`TreeNode` deliberately carries **no** `depth`. Indentation is derived during flattening and emitted onto `TreeRow` (§7), so the same node can be rendered at any depth without mutation.

Connection state is likewise a **field on the connection node**, not a parallel map: `connStateOf(id)` (`Index.ets`) resolves it by finding the node in the forest.

**Stable keys.** Child keys use a shared encoded-segment path builder, so metadata names containing path delimiters cannot collide with another object or a static detail group. The key drives `ForEach` diffing and maps callbacks back to canonical nodes. Database object groups and table detail groups are static; network work starts only when a metadata group is expanded.

---

## 3. Lazy loading & the object queries

Each expandable node fetches its children **on first expand** and caches them (`loaded = true`); collapse/re-expand is free; **Refresh** clears `loaded` and re-queries. All statements address the database **by name** (`… FROM \`db\``) so they never mutate the shared session's current schema — one session can serve every node.

| Group | Statement (`MySqlMetadataProvider`; `<db>` = escaped schema) | Name (col 0) | Leaf subtype |
|---|---|---|---|
| Databases | `SHOW DATABASES` | `Database` | — |
| Tables | `SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = <schema literal> AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME` | `TABLE_NAME` | — |
| Views | `SELECT TABLE_NAME FROM information_schema.VIEWS WHERE TABLE_SCHEMA = <schema literal> ORDER BY TABLE_NAME` | `TABLE_NAME` | — |
| Routines | `SELECT ROUTINE_NAME, ROUTINE_TYPE FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = <schema literal> ORDER BY ROUTINE_NAME` | `ROUTINE_NAME` | `ROUTINE_TYPE` (PROCEDURE \| FUNCTION) |
| Triggers | `SELECT TRIGGER_NAME FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = <schema literal> ORDER BY TRIGGER_NAME` | `TRIGGER_NAME` | — |
| Events | `SELECT EVENT_NAME FROM information_schema.EVENTS WHERE EVENT_SCHEMA = <schema literal> ORDER BY EVENT_NAME` | `EVENT_NAME` | — |
| Columns | `SELECT COLUMN_NAME, DATA_TYPE, ORDINAL_POSITION, IS_NULLABLE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = <schema literal> AND TABLE_NAME = <table literal> ORDER BY ORDINAL_POSITION` | `COLUMN_NAME` | — |
| Indexes | `SELECT INDEX_NAME, NON_UNIQUE, SEQ_IN_INDEX, COLUMN_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = <schema literal> AND TABLE_NAME = <table literal> ORDER BY INDEX_NAME, SEQ_IN_INDEX` | grouped by `INDEX_NAME` | `SEQ_IN_INDEX` order |
| Foreign keys | `SELECT CONSTRAINT_NAME, ORDINAL_POSITION, COLUMN_NAME, REFERENCED_TABLE_SCHEMA, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = <schema literal> AND TABLE_NAME = <table literal> AND REFERENCED_TABLE_NAME IS NOT NULL ORDER BY CONSTRAINT_NAME, ORDINAL_POSITION` | grouped by `CONSTRAINT_NAME` | `ORDINAL_POSITION` order |

`listCatalogs()` delegates to `listSchemas('')` and re-labels the result, because MySQL has no catalog level distinct from the schema level.

`listColumns`, `listIndexes`, and `listForeignKeys` run through the same neutral provider → Worker → `EngineRpcClient` → `MetadataCatalog` path. A table first expands into three static groups; each group starts its own bounded metadata request only when expanded.

> **Scoped literals.** `mysqlMetadataLiteral()` UTF-8 encodes the schema/table value and emits only `CONVERT(X'<uppercase hex>' USING utf8mb4)`. Raw names never enter provider SQL. Repository tests cover quotes, backslashes, NUL, CR/LF, and utf8mb4 input; live default-mode and `NO_BACKSLASH_ESCAPES` verification remains [O2](../roadmap.md#o2). Object actions quote qualified identifiers through `features/sql-editor/services/ObjectBrowserSql.ets`.

> **Why `information_schema` (not `SHOW …`)?** Uniform `SELECT`s keep the object name at **column 0** for every group and dodge `SHOW TABLES`' dynamic `Tables_in_<db>` column name and `SHOW EVENTS`' name-in-column-1 quirk. **Routines** combine stored procedures and functions in one node (the roadmap taxonomy), each leaf tagged by `ROUTINE_TYPE`; they can later split into two folders with no model change. (`SHOW FULL TABLES … Table_type` is the documented alternative for Tables vs Views.)

`MySqlMetadataProvider` maps result rows to neutral metadata classes. The Worker encodes only bounded primitive DTO fields; the UI strictly decodes collection size, identifier length, parent-column count, boolean fields, and strictly increasing ordinals before building tree nodes.

### 3.5 `MetadataCatalog` — the cache that sits in front of every fetch

The tree never calls `EngineRpcClient` directly. `entry/src/main/ets/infrastructure/metadata/MetadataCatalog.ets` sits between them and is the single owner of *"what does this connection currently look like"*. It exists because two consumers need the same metadata — the navigator tree and the SQL editor's completion engine — and neither should trigger a duplicate round-trip.

| Concern | Mechanism |
|---|---|
| **TTL** | Entries expire after **60 s**; an expired read re-fetches transparently |
| **In-flight de-duplication** | Per-type pending maps hold the *promise*, so concurrent callers for one exact scope share one RPC |
| **Separate caches** | `schemas`, `objects`, `columns`, `indexes`, and `foreignKeys` are cached independently |
| **Cache keys** | Profile/schema/table/type segments are length-prefixed, so control characters cannot collide or widen prefix invalidation |
| **Generation counters** | Every profile carries a generation number; profile, schema, and table invalidation prevent late responses from repopulating invalidated entries |
| **Invalidation listener** | An `invalidationListener` callback lets the tree react (mark nodes stale, cancel doomed loads) when something else invalidates the catalog |
| **Completion snapshot** | `completionSnapshot()` / `completionSnapshotJson()` project the caches into the shape the CodeMirror completion source consumes ([../sql-editor/design.md](../sql-editor/design.md)) |

Staleness is applied to the tree by `markProfileStale`, `markSchemaStale`, or `markTableStale`, followed by `cancelStaleLoads`. Two guards stop a late reply from clobbering fresh state: `loadVersion` (bumped per node on each expand) and `connectionVersion` (bumped per session on connect/disconnect). A reply whose captured version no longer matches the node is dropped.

This is also why the tree survives a reconnect cleanly: the connection node's `connectionVersion` moves, every outstanding metadata promise for the old session becomes unmatchable, and the newly expanded nodes fetch against the new session.

---

## 4. Worker session lifecycle

The Worker's original mode was **test-and-close** ([../connector/design.md](../connector/design.md)): `handleTest` opens a `MySqlConnection`, pings, and closes immediately. The Object Browser needs a **live, reusable session**, so the Worker owns a registry:

```typescript
// engine.worker.ets
const sessions: SessionRegistry = new SessionRegistry();
```

`SessionRegistry` is more than a map. Each entry is a `SessionRecord` holding the connection, its `MetadataProvider`, an optional execution controller, and — critically — a **per-session promise queue** so two commands can never interleave on one socket. Sessions are typed by `kind`: `browser` (the navigator's long-lived session), `editor` (a SQL editor tab), and `control` (the side-channel used to `KILL QUERY`). `withMetadata(sessionId, fn)` is the accessor the metadata ops use; it resolves the record, enqueues onto that session's queue, and hands the provider to the callback.

This matches the threading model in [../architecture.md](../architecture.md#43-threading-model) — *one Worker manages N connections*. Sessions are opened on **Connect**, reused for every metadata query, and torn down on **Disconnect**. The transient `test` op is unchanged.

```mermaid
sequenceDiagram
  participant UI as UI thread (Index + tree)
  participant W as Worker (SessionRegistry)
  participant DB as MySQL
  UI->>W: {op:'connect', connId, cfg, pwd}
  W->>DB: TCP connect + handshake + auth
  DB-->>W: OK (Ready)
  W-->>UI: {ok, serverVersion, family, tls}
  Note over UI: state[connId] = connected → auto load databases
  UI->>W: {op:'listDatabases', connId}
  W->>DB: SHOW DATABASES
  DB-->>W: rows
  W-->>UI: {ok, dataJson:'["sales","mysql",…]'}
  Note over UI: split user vs system → build nodes
  UI->>W: {op:'listObjects', connId, schema:'sales', objectType:'tables'}
  W->>DB: SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA='sales' AND TABLE_TYPE='BASE TABLE'
  DB-->>W: rows
  W-->>UI: {ok, dataJson:'[{"name":"orders"},…]'}
  UI->>W: {op:'disconnect', connId}
  W->>DB: COM_QUIT + close
  W-->>UI: {ok}
```

**Connect path.** The Worker rebuilds a `ConnectionConfig` from the request fields (exactly as `handleTest` does today), calls `connect()`, and — on success — stores the connection under `connId` and replies with `serverVersion` / `family` / `tlsActive`. The password is fetched UI-side from the Asset Store ([`SecretStore`](../architecture.md#5-security)) and passed in the request; it is never logged.

**Robustness.** A `listDatabases`/`listObjects` for an unknown `connId` (e.g. the Worker was recreated) replies `ok:false` with a `Server`/`Protocol` error so the UI can mark the connection disconnected and offer reconnect. A mid-session drop surfaces as a typed error on the expanding node.

---

## 5. RPC envelope (extended, still flat `@Sendable`)

The bridge keeps its **flat-DTO** rule ([../connector/design.md](../connector/design.md#9-configuration-model)): only primitive-typed `@Sendable` classes cross `postMessage`. We **generalize** two messages rather than adding many — `RpcRequest` and `RpcResponse` in `entry/src/main/ets/infrastructure/rpc/RpcMessages.ets`.

Both classes have since grown well past the object-browser's needs, because the SQL editor reuses the same envelope: `RpcRequest` currently carries **37** fields and `RpcResponse` **22**, plus a third message `RpcEvent` for streaming. The excerpt below shows only the fields the Object Browser uses — treat `RpcMessages.ets` as the authority.

```typescript
@Sendable
export class RpcRequest {
  id: number = 0;
  op: string = 'test';               // 'test' | 'connect' | 'listDatabases' | 'listObjects'
                                     // | 'listColumns' | 'listIndexes' | 'listForeignKeys'
                                     // | 'disconnect' | … (editor ops)
  connId: string = '';               // session key ('' for a transient test)
  // connect/test config:
  host: string = ''; port: number = 3306; user: string = ''; password: string = '';
  database: string = ''; sslMode: string = 'preferred';
  connectTimeoutMs: number = 10000; charset: string = 'utf8mb4'; driverId: string = 'mysql';
  // metadata ops:
  schema: string = '';               // target database
  objectType: string = '';           // tables | views | routines | triggers | events
  objectName: string = '';           // table name for table-detail operations
}

@Sendable
export class RpcResponse {
  id: number = 0;
  op: string = '';
  ok: boolean = false;
  // connect/test:
  serverVersion: string = ''; serverFamily: string = ''; serverProduct: string = '';
  tlsActive: boolean = false;
  // capability flags echoed from the driver factory:
  supportsCatalogs: boolean = false; supportsSchemas: boolean = false;
  supportsTransactions: boolean = false; supportsMultipleResults: boolean = false;
  supportsStreamingResults: boolean = false;
  // list ops:
  dataJson: string = '';             // versioned, bounded metadata JSON
  // error:
  errorKind: string = ''; errorCode: number = 0; errorSqlState: string = ''; errorMessage: string = '';
}
```

> **Why `dataJson` is a string.** ArkTS `@Sendable` properties must be sendable types; a built-in `string[]` is **not** one. Rather than adopt `collections.Array` across the bridge, we carry the (already small) name list as a **JSON string** and `JSON.parse` it UI-side — consistent with the existing flat-primitive DTO philosophy. The Worker dispatches on `req.op`; `EngineRpcClient`'s pending map resolves the raw `RpcResponse`, and each client method maps it to its own typed result (`TestResult`, `string[]`, `MetadataObject[]`, `void`). The Worker's internal `ObjRow` class exists only to shape that JSON and is not part of the client-facing API.

---

## 6. Security — identifier & string escaping (OWASP A03 Injection)

Database and object names come from the server and feed later metadata queries. The concrete provider converts each scoped value into a bounded UTF-8 hex literal, so quote and backslash interpretation cannot change the statement shape. No schema, table, constraint, index, or column name is logged. Navigator actions that generate executable SQL use the dialect-aware identifier quoting in `ObjectBrowserSql.ets`.

Metadata providers issue read-only statements only; `LOCAL INFILE` is already refused by the engine. Passwords/salts are never logged.

---

## 7. View-model & render model

The canonical tree is a **forest** of `TreeNode` (one root per saved connection, mirroring `Index.connections`). ArkUI renders a **flattened list of visible rows**, recomputed whenever expansion/loading/error changes — the same "reassign `@State` to re-render" pattern `Index` already uses for `this.connections = next`.

```typescript
// Lightweight, flat render struct (one per visible row).
export class TreeRow {
  key: string = ''; depth: number = 0; label: string = ''; glyph: string = '';
  kind: TreeKind = TreeKind.Connection;
  connId: string = ''; schema: string = ''; group: string = ''; sub: string = '';
  expandable: boolean = false; expanded: boolean = false; loading: boolean = false;
  isPlaceholder: boolean = false;   // the muted "Loading…" / "(empty)" child
  isError: boolean = false; message: string = '';
  connState: string = '';           // projected from the owning connection node
  stale: boolean = false;           // catalog generation moved on
}

export function flatten(forest: TreeNode[]): TreeRow[] { /* pre-order walk, descend only into expanded nodes */ }
```

`depth` lives **here**, not on `TreeNode`: `appendNode` computes it during the pre-order walk, which is why the same node can be rendered at any nesting level without mutation. Placeholder and error rows are ordinary `TreeRow`s flagged with `isPlaceholder` / `isError` rather than a separate row type.

- `entry/.../features/object-browser/model/ObjectTree.ets` owns `TreeKind`, `TreeNode`, `TreeRow`, database/object builders, table-detail group and leaf builders, staleness guards, and `flatten()`.
- `Index` holds `@State visibleRows: TreeRow[]`. Connection state is **not** a separate map — it is `TreeNode.connState` on the connection root, read back through the `connStateOf(connId)` helper. Mutations update the forest, then `this.visibleRows = flatten(forest)`.
- Catalog invalidation marks loaded connection/database/object-group nodes stale while preserving children and expansion. The flat row projects that state as a compact indicator; explicit refresh or the next expansion reloads the owning node. Invalidation during an in-flight load remains visible after the response so old data cannot silently appear current.
- Schema/object requests carry a per-node `loadVersion`. Scoped invalidation logically cancels matching loads, stops the spinner, and allows a new request immediately. Since the Worker metadata RPC has no abort operation, the source operation may complete, but callbacks apply only when version, loading state, and exact node identity still match the canonical forest.
- Connection authentication uses a separate `connectionVersion` and is never cancelled by metadata invalidation. Disconnect supersedes that version; deletion or same-key replacement fails exact identity checks, so late password/open success or error callbacks cannot reactivate or mutate an obsolete connection node.
- `SideNav` renders `ForEach` over `visibleRows` keyed by `key`. That is ample for typical sidebars; `LazyForEach` (already used by the result grid) is the documented scale path for very large schemas — [roadmap L16](../roadmap.md#l16).

> **Reactivity (load-bearing).** `SideNav` and the status bar render the page's `@State`, so their inputs MUST be **`@Prop`** (`@Prop rows: TreeRow[]`, `@Prop selectedKey`, …) — **not** plain member variables. A plain member is set once at the child's first construction and is **not** re-synced when the parent's `@State` changes, so the child renders the first frame forever (symptom: rows load in the logs but never appear in the tree). This was the verified fix for the original "tree won't populate after connect" bug.

> **Runtime state is never persisted.** `ConnectionProfile` (Preferences) stays a pure display/reconnect projection; open/closed status, loaded children, and errors live only in memory. A small `configFromProfile(profile)` helper (the inverse of `Index.deriveProfile`) rebuilds a `ConnectionConfig` for reconnect from the saved `driverId / host / port / user / schema / ssl`.

---

## 8. Navigator tree UI

The existing flat [`SideNav`](../ui/design.md#1-layout-pc2in1-first) (a selectable connection list) becomes the **lazy tree**. Each row:

```
[indent ⨉ depth]  [▸/▾ caret │ ⟳ spinner]  [glyph]  label            [⋮ actions]
```

- **Caret** appears for `expandable` rows; click toggles `expanded` (lazy-loading children on first open). A **spinner** replaces the caret while `loading`.
- **Single-click** selects the node (a *connection* shows its detail pane; a database/group toggles expand; a *leaf* is a no-op for now). **Double-click a connection** connects it. A *connected* connection toggles its subtree on single-click.
- **Inline states:** a `loading` group shows a muted "Loading…" child; an `error` node shows a red child row with the message and a **Retry**.
- **Glyphs:** 🐬 connection · 🗄 database · 📁 System Databases · 📋 Tables · 👁 Views · ⚙ Routines · ⚡ Triggers · ⏰ Events · ▦ table · ▤ Columns · ⌗ Indexes · ⇢ Foreign Keys.
- **Action menu.** The trailing button is `⋮` (U+22EE) and is **always rendered** whenever `actionMenu(row)` returns at least one entry — it is not hover-gated. Hover-only affordances are a poor fit for a form factor that may be driven by touch.

A connection row reflects state: **greyed** when disconnected, normal when connected, a spinner while connecting, and a small ⚠ when errored.

`ObjectBrowserActions.ets` is the single source of menu contents. A connected connection row offers **Disconnect** and **Refresh**; connecting, disconnected, and error rows offer only **Refresh**. The disconnect item has an explicit accessible label and routes through `disconnectProfile` in `Index.ets`, the same transaction-resolution and profile-teardown lifecycle used by the connection detail pane and workspace header. Invocation re-resolves the current profile and tree node, then rejects a stale menu action unless that current node is still connected. It also selects that profile before teardown so the detail pane cannot display a previously selected connection while the target disconnects, and reports the request only when the lifecycle accepts it. Table-detail groups offer **Refresh**; column, index, and foreign-key leaves expose no SQL/edit action.

---

## 9. Connection lifecycle & triggers

Three entry points open a session (all call the same handler):

1. **Double-click a connection** — in the navigator tree **or** a home-page card; connects, shows the connecting indicator, then loads databases and expands (DBeaver/Navicat behavior). Double-click is detected by timestamp, because a count:2 `TapGesture` conflicts with the row's single-tap `onClick` in ArkUI.
2. **Connect button** in the detail pane — wired to the same path; the pane gains a **Disconnect** when connected.
3. **Single-click** a connection selects it (shows the detail pane); single-clicking an already-**connected** connection toggles its subtree.

Once connected, the right pane switches from the connection cards / detail inspector to the **SQL workspace** — the editor, tab strip, and result grid described in [../sql-editor/design.md](../sql-editor/design.md).

```
disconnected ──Connect/Expand──▶ connecting ──ok──▶ connected ──load DBs──▶ (tree populates)
      ▲                               │                  │
      └────────── Disconnect ─────────┴──── error ◀──────┘  (auth/network/dropped → inline message)
```

On **connect success**: set `connected`, run `listDatabases`, split user vs system, build child nodes, expand the connection. On **failure**: set `error`, surface the typed message on the connection node, leave it collapsed. On **Disconnect**: `closeSession`, drop loaded children, collapse, mark `disconnected`. The **status bar** reflects real session state instead of mere selection.

---

## 10. Error handling & edge cases

| Case | Behavior |
|---|---|
| Auth/network failure on connect | Connection node → `error` with the typed `ArkDbError` message; Retry re-runs Connect. |
| Session missing in Worker (recreated) | List op returns `ok:false`; UI marks the connection disconnected and prompts reconnect. |
| Mid-session drop (server closed) | The expanding node shows an inline error; the connection flips to `error`/`disconnected`. |
| Empty group (no tables/views/…) | Group expands to a single muted "(empty)" row; `loaded` stays true. |
| Empty table detail group | Columns, Indexes, or Foreign Keys expands to a single muted "(empty)" row. |
| Permission denied on a schema | The group/database shows the server's `ERR` message inline; siblings are unaffected. |
| Name with quote, backslash, control byte, or utf8mb4 text | Encoded as a bounded provider-owned hex literal; live server-mode evidence remains O2. |
| Huge schema (10k+ objects) | Lazy loading already avoids up-front cost; switching the row renderer to `LazyForEach` is the next step ([roadmap L16](../roadmap.md#l16)). |

---

### Navigator command delivery

`Index` publishes the action kind, originating profile, schema and SQL payload, selection context, and initial status before advancing `objectActionRevision`. The `SqlWorkspace` prop declarations and parent binding also place the payload before that watched revision. This keeps commands complete when the workspace is already mounted, rather than relying on its initial-activation handler to pick them up. Acknowledgement clears the pending payload and supplies the final navigator status; the parent does not overwrite it with a later “Preparing” update.

## 11. References

- MySQL `SHOW DATABASES`, `SHOW FULL TABLES`, `SHOW TRIGGERS`, `SHOW EVENTS`; `information_schema.ROUTINES` / `.SCHEMATA`.
- Reference clients — Navicat, DBeaver (Database Navigator), MySQL Workbench (Navigator › Schemas).
- OrcaSQL [connector design](../connector/design.md) (engine API, Worker DTOs) and [architecture](../architecture.md) (threading, security, escaping mandate).
