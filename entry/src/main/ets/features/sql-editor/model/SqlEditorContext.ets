/**
 * Display state the SQL workspace publishes to the application toolbar so the active
 * connection, default schema, and keyword case can be presented at shell level.
 *
 * Only presentation data crosses this boundary. Selection handlers stay inside
 * `SqlWorkspace`, which resolves each index against its own current option values and
 * applies the existing execution/transaction guards, so a stale label list can never
 * rebind the wrong profile or schema.
 */
export class SqlEditorContext {
  visible: boolean = false;
  connectionLabels: string[] = [];
  connectionIndex: number = 0;
  connectionEnabled: boolean = false;
  schemaLabels: string[] = [];
  schemaIndex: number = 0;
  schemaDisplay: string = '';
  schemaEnabled: boolean = false;
  keywordLabels: string[] = [];
  keywordIndex: number = 0;
  tabKeyLabels: string[] = [];
  tabKeyIndex: number = 0;
  /**
   * Profile owning the active tab's READY editor session, or '' when it is not live.
   * Publishing this makes the shell's server-identity band reactive: the workspace model
   * itself is not ArkUI-observed, so the band would otherwise render a stale session.
   */
  sessionProfileId: string = '';
  serverProduct: string = '';
  serverVersion: string = '';
}

export function sqlEditorContextLabel(labels: string[], index: number, fallback: string): string {
  return index >= 0 && index < labels.length ? labels[index] : fallback;
}
