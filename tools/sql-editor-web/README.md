# OrcaSQL Workbench SQL Editor Web Bundle

This private tool package builds the local CodeMirror editor loaded by the HarmonyOS `Web` component.

## Commands

```powershell
& "C:\Program Files\nodejs\npm.cmd" install
& "C:\Program Files\nodejs\npm.cmd" test
& "C:\Program Files\nodejs\npm.cmd" run build
& "C:\Program Files\nodejs\npm.cmd" run check
```

`build` deterministically writes generated assets to `entry/src/main/resources/rawfile/editor/`. Do not hand-edit those generated files. `check` rebuilds in memory and fails when committed output is stale.

The source bundle owns retained CodeMirror states, MySQL UTF-16 statement planning (including client-side `DELIMITER` commands), execution range events, strict versioned metadata completion with lazy columns, CSP-safe non-blocking **Parser hint** diagnostics, dialect reconfiguration, and guarded `sql-formatter` edits. Unit fixtures cover strings/comments, procedures/functions/triggers/events, cursor/selection/script policy, UTF-16 offsets, completion races, parser errors, and unsupported formatting regions.

The browser bundle exposes `window.OrcaSqlEditor.receive(command)` and `receiveBase64(encodedCommand)`. Events leave through a structured `MessagePort`, an ArkTS JavaScript proxy named `orcasqlHost`, or the browser-only `orcasql:outbound` custom event, in that order.