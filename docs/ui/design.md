# UI — Design (app shell + connection management)

| | |
|---|---|
| **Module** | `ui` — the ArkUI application (shell, navigation, connection management) |
| **Code** | `entry/` (HAP) |
| **Companion docs** | [mockup.html](./mockup.html) (visual guidance) · [../connector/design.md](../connector/design.md) (engine it drives) · [../object-browser/design.md](../object-browser/design.md) · [../sql-editor/design.md](../sql-editor/design.md) · [../server-metrics/design.md](../server-metrics/design.md) · [server-metrics live evidence](../server-metrics/evidence.md) · [../architecture.md](../architecture.md) (system context) · [../roadmap.md](../roadmap.md#45-ui-shell) (remaining work) |
| **Last updated** | 2026-10-14 |

The UI module is the ArkUI front end. It runs on the **UI thread** and talks to the headless [connector](../connector/design.md) running in a Worker via the Promise-based RPC bridge (see [../architecture.md](../architecture.md#43-threading-model)). The app shell, connection management, object browser, and SQL workspace are all built. The **object browser** (the post-login navigator tree of databases & objects) and the **SQL workspace** each have their own design — see [../object-browser/design.md](../object-browser/design.md) and [../sql-editor/design.md](../sql-editor/design.md).

> **The UI has no standalone milestone.** It grows *adaptively* as modules are added: each feature ships the UI that surfaces it. This document and [mockup.html](./mockup.html) are the cumulative design those features build toward; shell-level gaps that remain are tracked in [../roadmap.md §4.5](../roadmap.md#45-ui-shell).

---

## 1. Layout (PC/2in1 first)

A classic three-pane desktop layout, implemented with ArkUI. The **object browser** (left navigator tree) and the editor/result/output panes are built — see [../object-browser/design.md](../object-browser/design.md) and [../sql-editor/design.md](../sql-editor/design.md).

```
┌───────────────────────────────────────────────────────────────────────┐
│  TitleBar: OrcaSQL Workbench — HarmonyOS Database Client       [icon] │
├───────────────────────────────────────────────────────────────────────┤
│  MenuBar: File · Edit · View · Tools                                   │
├───────────────────────────────────────────────────────────────────────┤
│  Toolbar: ☰ · ⌂ · + New · Refresh · [connection ▾] · [schema ▾] · search │
├──────────────┬────────────────────────────────────────────────────────┤
│ Navigator    │  Work area                                             │
│ (SideBar)    │  ┌───────────────────────────────────────────────────┐ │
│ • Connections│  │ SQL Editor (CodeMirror)                           │ │
│   • DBs      │  │                                                   │ │
│     • Tables │  ├───────────────────────────────────────────────────┤ │
│     • Views  │  │ Result Grid (bounded rows, columns, filtering)    │ │
│     • Routines│ └───────────────────────────────────────────────────┘ │
├──────────────┴────────────────────────────────────────────────────────┤
│  StatusBar: ● connection · server version · 🔒 SSL badge              │
└───────────────────────────────────────────────────────────────────────┘
```

The shell render tree is a single `Column` — `TitleBar`, `MenuBar`, `Toolbar`,
`SideBarContainer{ SideNav, contentArea }`, `StatusBar` — built by the one `@Entry` page,
`entry/src/main/ets/app/pages/Index.ets`. `contentArea` renders exactly one of the
workspace pane, the connection detail pane, the Server Metrics pane, or the home pane. Its page
state is independent of the active connection, so opening Home does not disconnect browser or
editor sessions.

The menu bar exposes only working v1 actions: New Connection, Preferences, Language, Toggle Sidebar,
Refresh, Query Editor, and capability-gated Server Status. Query Editor targets the active
connected profile and reuses the workspace object-action path that opens a new query tab; it is
disabled while no eligible profile exists or a profile lifecycle operation is blocking tab work.
Refresh is enabled only on Server Metrics or when the current navigator selection has a supported
refresh path; Home, disconnected connections, the System Databases grouping, and profile lifecycle
operations disable it.
The toolbar renders connection and schema selectors only while the SQL editor is visible. Its
search field is Home-only and filters the saved card list in memory by profile name, configured
engine display name, and, for network drivers, host, port, or username. File-based profiles never
match their path-like host, port, or username fields. Search text is neither persisted nor logged
and does not inspect schema, history, TLS paths/material, passwords, or live server values.

| Region | ArkUI building block |
|---|---|
| Title / menu / toolbar | `Row` + `Text`/`Button`; the toolbar is wrapped in a horizontal `Scroll` |
| Left navigator | `SideBarContainer` (250 vp, min 200, max 330, `showControlButton false`) + a flattened tree over `List`/`ForEach` — see [object browser](../object-browser/design.md#8-navigator-tree-ui) |
| Editor tab strip | a horizontal `List` + `ForEach` over the open tabs — **not** ArkUI `Tabs`/`TabContent`, because a tab must keep its retained editor state and result store alive while inactive |
| SQL editor | one local `Web`/CodeMirror 6 view with a retained `EditorState` per tab |
| Result grid | native read-only virtualized `List` + `LazyForEach` over a bounded row data source |
| Server metrics | profile-scoped capability-gated page with bounded read-only category cards and process table; see [server-metrics/design.md](../server-metrics/design.md) |
| Connection dialog | `@CustomDialog`; its tab strip is hand-rolled (`@State activeTab` + a `@Builder` per pane) for the same reason |
| Status bar | `Row` with a state dot, connection name, server version, and an SSL/state badge |

Tablet and narrow-window adaptation is a single predicate rather than a breakpoint system:
`navigatorUsesDrawer(width, height) => width <= 970 || height > width`
(`app/shell/NavigatorLayout.ets`). When it flips, the same `SideBarContainer` switches from
`Embed` to `Overlay`, so the navigator becomes a drawer without rebuilding the tree.
`onAreaChange` on the root `Column` re-evaluates it on every resize. There is no
`GridRow`/`GridCol` usage anywhere in the app.

### 1.1 Application identity

The application and launcher labels are **OrcaSQL Workbench**. The title bar, idle status,
and connection-dialog caption share the `app_name` resource. The embedded editor and UI mockup
use the same public name; bundle identifiers, package names, and saved connection names remain
separate.

The desktop icon, startup icon, and title-bar mark use the
[orca/database artwork](assets/orcasql-workbench.svg). Keep the AppScope and entry
`foreground.png`/`background.png` pairs identical: a transparent foreground over an opaque,
solid `#103A5C` background. Their existing `layered_image.json` references are unchanged.
`startIcon.png` is a flattened 144 × 144 export, while the title bar uses the transparent
foreground. These resources have different purposes; do not make the layered foreground opaque.

For manual AppGallery Connect submission, upload
[`orcasql-workbench-appgallery.png`](assets/orcasql-workbench-appgallery.png), not
`foreground.png`, the SVG, or `startIcon.png`. This flattened 1024 × 1024 PNG composites the
committed application foreground over its solid `#103A5C` background, preserving the artwork
without resizing or corner clipping. It uses RGB encoding with no alpha channel or transparent
color key, so every pixel, including all four corners, is fully opaque.

`npm run export:appgallery-icon` regenerates only the store asset from the committed PNG layers;
it does not change application resources or upload anything. `npm run check:appgallery-icon`
checks every composed pixel, synchronized AppScope/entry layers, their resource references,
the opaque startup icon, and the title-bar foreground. The toolchain-free CI gate runs this check.
The export reads the source PNGs, not build caches or images extracted from a HAP.

Huawei's [icon configuration guidance](https://developer.huawei.com/consumer/cn/doc/best-practices/bpta-app-icon-configuration)
distinguishes packaged layered icons from uploaded store artwork and requires the same application
identity. The [layered-icon FAQ](https://developer.huawei.com/consumer/cn/doc/harmonyos-faqs/faqs-appgallery-4)
requires transparent foregrounds and solid, non-transparent backgrounds. The store export retains
the source's 1024 × 1024 resolution; this is not a claim about every AGC upload field's accepted
dimensions or file-size limit. Confirm the current [material specifications](https://developer.huawei.com/consumer/cn/doc/app/agc-help-app-visual-asset-spec-0000002277607976)
and the actual submission-page preview when replacing the previously uploaded icon. Repository
checks do not upload to AGC, run its UX tests, or establish review approval.

### 1.2 Application language

**Settings > Language...** opens the existing Preferences dialog. **Edit > Preferences...**
remains available. The language selector offers **简体中文** and **English**, including on Home
without an open query editor. Editor-specific preferences keep their existing availability guards.
The dialog scrolls within the window so the language row and remaining controls stay reachable.

The default is Simplified Chinese (`zh-Hans`), independent of the system language.
`AppLanguageService` restores the `language` key from the `orcasql_application` Preferences store
before the entry page loads and applies it through
[`i18n.System.setAppPreferredLanguage`](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/i18n-preferred-language).
Changes apply without restarting the app and are flushed to Preferences. A failed change restores
the previous preference and application language; a failed rollback blocks further changes until
recovery succeeds. Retry completes any outstanding writeback and language reset for the last
confirmed choice; it does not accept the failed choice from the Preferences cache. A language-only
repair does not write Preferences again. Read, apply, and save failures are logged without preference
values and shown in the dialog with Retry.

Native labels use the
[`base`, `zh_Hans`, and `en` resource directories](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/l10n-multilingual-resources).
`base` and `zh_Hans` contain the same Chinese strings. Presentation helpers resolve formatted
text for the selected language; formatter inputs retain their original numbers, server identities,
and diagnostic fields. Result notices retain resource references so an existing notice changes
language without changing its error styling.

The embedded editor receives an application-wide `setLanguage` bridge command. It reconfigures
CodeMirror phrases and accessibility labels in active and retained tabs without replacing their
documents, selections, undo history, or viewports. An open search panel is rebuilt with the same
query, field values, and focus. Language changes do not reconnect sessions, execute SQL, reload
workspace snapshots, or rename saved profiles, documents, or database objects. Server diagnostics
remain verbatim.

### 1.3 System appearance

The application follows the device's light/dark mode. `EntryAbility` keeps
`ConfigurationConstant.ColorMode.COLOR_MODE_NOT_SET`, publishes the effective
`context.config.colorMode` before loading the window, and updates `currentColorMode` in
`AppStorage` on `onConfigurationUpdate` and foreground return. Configuration updates without
a resolved light/dark value leave the last known mode intact.

`shared/theme/Tokens.ets` retains `Resource` references into matching
`resources/base/element/color.json` and `resources/dark/element/color.json` catalogs, rather
than caching resolved color strings. ArkUI selects those resources for mounted shell, Home,
connection form/dialog, navigator, metrics, editor chrome, result, and status surfaces.
The light brand and surface palette is preserved; its green, amber, and red semantic colors use
darker shades so they remain readable as both status text and white-text action backgrounds.
The dark palette keeps the ocean brand backgrounds while providing separate foregrounds and
semantic status backgrounds. Native action foreground/background pairs are checked in both
catalogs at a minimum 4.5:1 in light mode and 5:1 in dark mode; light semantic status text is also
checked at 4.5:1 against its corresponding tinted surface. Use `AppColors.heading` for
heading text and `AppColors.onAccent` for colored-button/selected-tab text. `ocean`/`ocean2`
are brand backgrounds and `panel` is a surface, not a substitute for white text. Connection
inputs, neutral security badges, and loading/test banners use the same resource mechanism.

The embedded editor defaults to **Follow system**; Preferences also offers explicit
**Light** and **Dark** overrides for that editor only. Its native `Web` background and
`darkMode` setting match the resolved editor theme, with `forceDarkAccess(false)` so ArkWeb
does not algorithmically recolor the authored palette. The Web page uses that initial media
preference before the bridge is ready; subsequent `setTheme` commands update active, retained,
and future CodeMirror tab states. See [editor dynamic configuration](../sql-editor/design.md#62-dynamic-configuration).

System appearance changes do not reload the page, recreate the workspace, restore snapshots,
write editor preferences, reconnect sessions, or execute SQL. The implementation follows
Huawei's [application appearance guidance](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/ui-dark-light-color-adaptation)
and [Web dark-mode guidance](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/web-set-dark-mode).
Native resource/lifecycle regressions and Chromium editor tests are local checks, not target-device
approval evidence; the remaining physical checks are tracked in [U4](../roadmap.md#u4).

### 1.4 First-launch privacy notice

The root page renders an application-owned native **privacy gate** before mounting the business
shell. It uses a generated snapshot of the Simplified Chinese
[OrcaSQL Workbench privacy policy](https://orcasql-workbench.github.io/privacy/).
The website repository owns the editable policy source; its generated text and manifest feed
`resources/rawfile/privacy/policy-zh-Hans.txt`, the marked metadata region in `PrivacyPolicy.ets`,
and the native digest fixtures. [`privacy-policy-source.json`](../../release/config/privacy-policy-source.json)
records the effective date, ordered headings, complete-text SHA-256, immutable policy URL and
upstream source commit. No applicable app version is invented when the source has none.
The text includes metadata, table captions, headings, row labels and entries; website navigation
and the repeated footer are omitted. No legal translation or new data-processing claims are added.
Chinese and English controls both identify the original Chinese document.

The daily/manual `privacy-policy-sync.yml` workflow resolves the website's `main` once, downloads
both exports at that exact commit and verifies them against the published immutable revision.
Only then does it generate a reviewable app PR; it never merges the PR or releases an app.
Unrelated website commits leave an existing policy pin unchanged. `npm run check:privacy-policy`
checks all generated app outputs offline and is included in the fast CI gate.
See [contributing](../contributing.md#privacy-policy-synchronization) for activation and local commands.
An explicitly imported local website preview records `sourceCommit: null`, not a fictitious
published commit; `--require-published` rejects it until a real published import replaces it.

`app/privacy/PrivacyGate.ets` lets users read the complete policy offline, explicitly **Agree and
continue**, choose **Not now**, or **Exit application**. The agreement button remains disabled
until the policy resource has successfully opened. Opening the document is not evidence that the
user read or understood it; agreement still requires a separate button action. There is no default
agreement, checkbox, timer, or Enter-to-agree shortcut. Opening/closing the reader, declining,
returning, and closing the application do not save agreement. Declining leaves the gate visible;
users may read again and reconsider or exit. Root Back is consumed while the business shell is
unavailable.

Synchronization is build/CI tooling only; installed apps do not fetch the website.
Before admission, the ability restores application language and configures window appearance.
The gate reads only its decision preference and, on request, the bundled public policy. Existing
system-log lifecycle/error diagnostics remain available. The rotating file-log sink, saved
connection recovery, and mounting of the workspace are deferred to `Index.initializeAfterPrivacy`.
The Worker remains lazy; there is no automatic database connection or SQL execution at admission.
The root initializes once after either a confirmed existing decision or a successfully saved new
decision.

`PrivacyConsentStore` uses a separate `orcasql_privacy` Preferences store containing only
`accepted_policy_revision`. Its value is the SHA-256 of the LF-normalized packaged policy text.
Runtime policy validation hashes that same complete UTF-8 text before it can be displayed as
reviewed. The string-length check follows CRLF-to-LF normalization; the fingerprint still enforces
a 65,536-byte limit on complete normalized UTF-8 content. Only CRLF-to-LF line endings are
normalized for the fingerprint; trailing whitespace,
body edits, missing final paragraphs, and appended content are not discarded. A mismatch or
digest error follows the visible policy-read failure path and cannot enable agreement.
An absent preference or a different valid revision requires review; no default agreement is
written. Read/validation failures block admission. Agreement becomes current only after
`putSync` **and** `flushSync` succeed. A failed save compensates to the last confirmed revision;
if compensation fails, Retry repairs that revision before reading Preferences again, rather than
promoting a dirty cache. The controller is retained across gate recreation within the process.
Failures are logged using error tokens, displayed in the gate, and require recovery plus a fresh
explicit decision. Policy-read and exit failures also remain visible and retryable.

**Preferences > Privacy policy > Read privacy policy** reuses `PrivacyPolicyContent` in a read-only
dialog, independently of editor visibility. It does not change consent or reload application work.
Both reading surfaces use native selectable text, vertical scrolling, keyboard-focusable controls,
and a viewport-bounded layout (92% width, at most 680 vp and 90% height); actions have at least
44/48-vp heights. The full policy is never ellipsized.

Registered `PrivacyConsent` and `PrivacyPolicy` Hypium suites cover first/subsequent launch,
revision changes, refusal, reader dismissal, policy errors, read/put/flush/compensation failures,
heading-preserving truncation/body edits, LF/CRLF compatibility, and retry without implicit
agreement. `npm run test:localization` additionally executes the policy/consent modules against
real SHA-256-backed platform shims and checks complete fixture/resource parity, the root
initialization boundary, and the gate admission callback. Local Hypium's default encoder/digest
providers return empty bytes; its privacy suites therefore inject independently pinned fingerprint
vectors, which the Node gate checks against real UTF-8 SHA-256 results. Production keeps the
native encoder/digest as the default fingerprint provider.
These checks and native compilation do not establish device accessibility, legal compliance, or
marketplace acceptance. Physical/distribution checks remain in [roadmap U5](../roadmap.md#u5);
the AGC custom-versus-hosted choice and policy URL require [operator confirmation](../release/release-prerequisites.md#privacy-notice-before-appgallery-resubmission).

## 2. Connection manager + dialog

This is the **v1 milestone surface** — rendered visually in [mockup.html](./mockup.html).

- **Home / connection list:** a wrapping card grid of saved connections (`Flex` wrap, 33.33 % per card). First run is empty and always shows **+ New Connection**; no sample profiles are injected. Each saved card shows name, `host:port`, User, Engine, and Security. The Home-only toolbar search filters these cards in memory without changing persistence. The toolbar Home button returns to this list without closing live sessions. Selecting a connected card restores its retained workspace; selecting an offline card opens a **detail pane** with the full profile, including last-used, and the actions Connect/Disconnect, Edit, Delete.
- **New / Edit Connection dialog** — a `@CustomDialog` with **two steps**:
  - **Step 1 — engine picker.** A grid of available driver cards. Only **MySQL** is currently available, so unavailable registry entries are filtered out. **Continue** advances; **‹ Back** returns. Editing an existing profile skips straight to step 2.
  - **Step 2 — settings form**, with a hand-rolled tab strip:
    - **General:** Connection Name, Host, Port (3306), Username, Password, Default Schema. Invalid identity or port values receive an inline warning border and field-local message.
    - **SSL / TLS:** SSL Mode (`Disabled / Preferred / Required / Verify CA / Verify Identity`), native document pickers for CA/client certificate/private key, a TLS Version dropdown (`TLSv1.2 / TLSv1.3`), and optional cipher suites. TLS-only controls are hidden when SSL is disabled; client credential pairing and TLS-version failures are shown beside those controls.
    - **Advanced:** Connect timeout and Autocommit. Timeout input uses the same strict positive-integer parsing as Port.
    - **Actions:** **Test Connection** (shows success/failure, server identity, and negotiated transport), **Cancel**, **Save**, **Save & Connect**.
- **Test Connection states:** idle → testing (spinner) → success (server product/version and transport badge) | failure (the surfaced connection error message).

The dialog binds to a `ConnectionConfig` view-model; the canonical config and field-addressable
error shapes are owned by the connector
([../connector/design.md](../connector/design.md#9-configuration-model)). Port and timeout text must
parse as complete, safe decimal integers in range; invalid text is never replaced with a default.
Field edits clear only that field's stale validation message. Network, TLS, picker, Asset Store, and
persistence failures remain in the asynchronous status banner. Passwords are stored via the Asset
Store Kit, never in the saved config (see [../architecture.md](../architecture.md#5-security)).
Local validation messages use the selected language. The UI maps neutral field identifiers to
resources and uses structured rejected TLS values for formatting; it does not parse or replace
the connector's original diagnostics.

Saved/Home connections wait for the stored credential before opening a session. An absent
credential permits an empty password; a read failure prevents the opening RPC and settles the
current connection's loading state with the credential error. Late read results and failures
cannot update a replaced, removed, or superseded connection load. The saved-connection path
does not log credential values or read-error text, change stored credentials, or retry with an
empty password.

Editing retains the selected list entry while reading its saved credential. The dialog's
`@State` value can be a proxy, so request identity is checked against the captured list entry,
not the dialog object's reference. Only the latest request for that still-present entry may
open the form or report a credential-read failure. Removed or replaced profiles, newer New/Edit
requests, and pending profile operations prevent a late reply from opening the dialog.

Save remains open while its request is pending and cannot be dismissed outside the dialog. The
form, ordinary Cancel, and Back controls are disabled while saving. Endpoint identity edits use
the same `ProfileContextCoordinator` as disconnect and delete: the workspace decision checks
**execution, then pending session commands, then open transactions** across every tab belonging
to the profile. Execution or command blockers reject the save with a specific message and leave
the form intact. An open transaction holds the original save request and presents **Cancel save**,
**Roll back all**, and **Commit all** inside the connection dialog, not behind its modal surface.
These controls are disabled while the selected transaction commands are in flight. Failure leaves
the choice open; retry targets only transactions that remain open. Cancellation rejects the save
without closing live sessions or writing credentials or configuration. No transaction choice or SQL
replay is automatic.

Authorization is rechecked immediately before teardown, including the originating profile and
Worker identity. New editor/session work is blocked while a profile change is pending. Transaction
responses must still match the pending request, tab binding, session id, and in-memory session
revision; a replaced or disconnected session cannot be authorized by a late reply, even when its id
is reused. Worker failure or root shutdown invalidates a held request and prevents further commands.
Only after authorization does an endpoint edit dispose metrics, close the existing profile, apply the
credential keep/replace/remove intent, persist the profile, and dispatch its original optional reconnect.
New and display-only saves do not require teardown or transaction resolution. A final close or password-save failure leaves
the dialog open with fixed error text. A final close failure clears live identity, metrics capability,
workspace runtime, metadata, and navigator children; it retains the saved profile and requires an
explicit reconnect. A rejected pre-close guard leaves the live session untouched.

Connection deletion holds a per-profile guard through authorization, teardown, credential
removal, and profile persistence. The profile remains visible until both storage operations
complete. Only then is it removed; Home navigation also requires that the user has not changed
the selected connection or page while deletion was pending.

A credential-removal rejection reports that removal could not be confirmed. A profile-write
rejection after credential removal reports that the saved password was removed. Both retain
the displayed profile and a **Retry Delete** action, with connect, edit, and save blocked for
that profile until deletion completes. Other profiles remain usable. Retry repeats idempotent
credential removal and the serialized profile write; it does not recreate the password.
Late callbacks cannot remove a replacement profile, project deletion success onto it, or
attach the original request's retry state to it. A live-context change after credential removal
still retains recovery for the original profile if it remains in the displayed list.
This retry state is in memory, not a cross-store crash transaction; see
[connection deletion recovery](../connector/design.md#connection-deletion-recovery).

### 2.1 Server identity (driver-neutral)

The workspace connection band shows the connection name on the first line and the server
identity on the metadata line, e.g. `Browser connected · MySQL 8.0.44 · 127.0.0.1:3306`.
The same value is reused, compacted, by the status bar and the connection detail row so the
surfaces cannot disagree.

- **Live only.** A product and version are rendered only while the session that reported them
  is open. Nothing is persisted, so a version can never be presented as current after it goes
  stale. `ConnectionProfile` deliberately carries no server version.
- **Offline placeholder.** With no live session the configured engine is shown instead:
  `Editor context · PostgreSQL · not connected · host:5432`. A live session that reports no
  version shows `· version unavailable` rather than a blank or a guess.
- **Removed profile.** A retained workspace whose saved profile is missing shows the
  removed-connection message and unavailable-connection labels in the selected application
  language. The toolbar retains a resource-backed placeholder, so language changes do not leave
  a cached label in the previous language. Existing profile names, option identities, and
  connection-selection guards are unchanged.
- **Compatible products.** When the detected product differs from the configured driver, both
  are disclosed: `Editor connected · MariaDB 11.4 · MySQL driver · host:3306`.
- **Selection order.** The active tab's ready editor session wins, then the connected browser
  session, then the offline placeholder.
- **Test Connection does not register identity.** Its session closes immediately, so it may
  report the product/version in the dialog but never populates the workspace band.
- **Adding an engine** means populating `ServerInfo.productName` and `ServerInfo.version` in the
  new driver. The UI has no engine-specific branch and never parses `driverId` or version strings.
- An endpoint edit (driver, host, port, user, or SSL) closes the live session and clears its
  identity, so a new endpoint is never shown beside the previous server's version.

### 2.2 SSL/TLS

`MySqlDriverFactory` reports `supportsSsl: true`, so the SSL pane is active. Its primitive
fields persist with the profile and cross the Worker RPC bridge without certificate content or
private-key material entering Preferences. The Worker reads configured files only when opening
the connection. Picker URI read grants are persisted when selected and reactivated before every
test/reconnect so the Worker can open the selected files after application or device restart.

- `Preferred` upgrades when the server offers `CLIENT_SSL`; `Required` fails rather than downgrade.
- `Verify CA` uses a supplied PEM CA path or the system trust store.
- `Verify Identity` adds DNS/IP hostname matching.
- The CA picker stays available in every enabled TLS mode for configuration reuse, while an inline
  note states that only `Verify CA` and `Verify Identity` consume it.
- Test Connection and the status bar display the **negotiated** transport (`TLS` or `Plain TCP`),
  not merely the configured mode.

### 2.3 Theme tokens

There is no ArkUI theme system in play. `shared/theme/Tokens.ets` exports three static
classes that every surface imports, and their values mirror the CSS custom properties in
[mockup.html](./mockup.html) one-for-one:

| Class | Contents | Examples |
|---|---|---|
| `AppColors` | 21 colour constants | `ocean '#103A5C'`, `accent '#0A7EA4'`, `panel`, `text`, `warn` |
| `AppDimens` | shell metrics in vp | `titleBarH 40`, `menuBarH 36`, `toolbarH 50`, `statusBarH 28`, `sideBarW 250` |
| `AppFonts` | type scale | `xs 11` … `xl 20` |

The palette is **light-mode only**. Dark mode is deliberately not faked in TypeScript — the
note in `Tokens.ets` records that it belongs in `resources/base|dark/element/color.json`,
which does not exist yet ([U4](../roadmap.md#u4)).

## 3. SQL workspace

The authoritative behavior, state, security, performance budgets, and module decomposition live in [SQL Editor — Design & Product Specification](../sql-editor/design.md). The shell-level decisions are:

- Bundle **CodeMirror 6** and `@codemirror/lang-sql` as local assets under `entry/src/main/resources/rawfile/editor/`; one Web view swaps retained per-tab `EditorState`s.
- Use a versioned structured ArkTS ↔ Web bridge for snapshots, selection/source ranges, execution requests, diagnostics, metadata completion, and theme/context changes. SQL is data, never interpolated JavaScript.
- Configure the MySQL dialect for parsing, highlighting, keyword/schema completion, comments, and bracket behavior. A shared `MetadataCatalog` feeds both the object browser and editor; the editor does not scrape the rendered tree.
- Treat Lezer parse errors as non-blocking **parser hints**. `@codemirror/lang-sql` does not include an authoritative MySQL linter or formatter.
- Bundle `sql-formatter` separately and disable it for unsupported stored-program/custom-`DELIMITER` regions.
- Give every query tab an isolated lazy execution session; stream exact, acknowledged, memory-bounded results into a native read-only virtualized grid.
- Place **Results · Messages · History** in a resizable lower pane. Keep connection, schema, row limit, transaction, and insecure-transport state visible.
- Enable runtime controls from the selected driver's capability snapshot. `SqlDialectProfile` configures editor syntax only; it does not claim transaction, streaming, cancellation, or explain support.
- Treat profile autocommit as the desired initial mode and normalized server status as authoritative. Manual mode can have no open transaction; Commit/Rollback enable only while `inTransaction` is true.
- Adapt the embedded navigator into a drawer and stack/switch panes at tablet portrait or narrow split-screen widths. Tabs and toolbars remain horizontally scrollable — the toolbar is a horizontal `Scroll` with the scrollbar suppressed rather than a control that sheds labels — and coarse-pointer controls expand to 44-vp hit areas.

The **SQL Workspace** screen in [mockup.html](./mockup.html) demonstrates query tabs, current-statement highlighting, Run/Script/Stop, sorting/filtering, result pin/value/export affordances, Messages/History, transaction controls, recovery, and the plain-TCP warning. Its controls simulate local states and do not contact a database. The **Workspace preview** selector sits outside the product surface and exposes the required visual state matrix:

| Preview state | Required production meaning |
|---|---|
| Running / cancel requested | Progress is announced; repeated Stop is disabled while cancellation resolves |
| Complete / row-limit / byte-limit | Bounded result identifies whether it is complete and, when truncated, the exact reason and session outcome |
| Empty / server error | Empty success remains distinct from failure; ordinary server errors preserve a synchronized session |
| Disconnected / unknown outcome | No automatic replay; reconnect is explicit |
| Workspace memory pressure | Pause result intake and ask what retained result to close/unpin or whether to discard/cancel |
| Open transaction / close prompt | Manual mode alone is not a transaction; Commit/Rollback/Cancel protects real server-reported open work |
| Recovered drafts | Documents return, but sessions, results, and transactions do not |

Desktop keeps the navigator and editor/results split visible. At narrow widths the navigator becomes an explicit drawer and **Editor / Results** becomes a primary-pane switch. Both modes must preserve document/result state rather than recreate the Web editor or result data source.

## 4. Server metrics

**Tools → Server Status** opens the profile-scoped Server Metrics page only for a connected profile whose
capability snapshot has `supportsServerMetrics: true` and whose profile ID is valid for the metrics
RPC. Its disabled accessible label identifies the unmet condition. The page opens a dedicated
serialized metrics session and starts in manual-refresh mode; it does not issue an automatic read.

The page renders the active profile name, live server product/version, freshness, last-refresh time,
Refresh, and polling control without rendering endpoint, credential, database, process-identifier,
or SQL text. It renders availability, stale, partial, and disconnected states explicitly rather
than replacing unavailable values with zero. The adaptive card and process-table layout, exact
fields and units, bounded payloads, in-memory sample retention, and accessibility order are
specified in [server-metrics/design.md](../server-metrics/design.md).

Leaving the page, a profile disconnect, an endpoint identity change, Worker failure, or application
shutdown disposes polling and snapshots before closing the metrics session. A late, superseded, or
disposed response does not update the page. The blocked live compatibility matrix is
[server-metrics/evidence.md](../server-metrics/evidence.md).
