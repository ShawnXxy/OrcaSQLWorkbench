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
  tlsActive: boolean = false;
  /** Editor preferences presented in the shell Preferences dialog. */
  timeoutLabels: string[] = [];
  timeoutIndex: number = 0;
  errorPolicyLabels: string[] = [];
  errorPolicyIndex: number = 0;
  /** Workspace-wide desired autocommit mode, applied to every live editor session. */
  autocommitEnabled: boolean = true;
  /** False while no live session can accept the change, or a command is already running. */
  autocommitEditable: boolean = false;
  rowLimitLabels: string[] = [];
  rowLimitIndex: number = 2;
  /**
   * Document and execution actions rendered in the shell connection band, so the workspace
   * keeps its vertical space for the editor itself.
   */
  canRun: boolean = false;
  canStop: boolean = false;
  cancelling: boolean = false;
  documentActionsEnabled: boolean = false;
  editorThemeDark: boolean = false;
  resultsBeside: boolean = false;
}

/**
 * Handlers the workspace exposes to the shell. They are bundled rather than passed as
 * positional callbacks because the list grew past the point where argument order was safe.
 * Each resolves its index against the workspace's own current values, so a stale label
 * list can never apply the wrong setting.
 */
export class SqlEditorContextHandlers {
  selectConnection: (index: number) => void = (): void => {};
  selectSchema: (index: number) => void = (): void => {};
  selectKeywordCase: (index: number) => void = (): void => {};
  selectTabKey: (index: number) => void = (): void => {};
  selectTimeout: (index: number) => void = (): void => {};
  selectErrorPolicy: (index: number) => void = (): void => {};
  setAutocommit: (enabled: boolean) => void = (): void => {};
  selectRowLimit: (index: number) => void = (): void => {};
  runStatement: () => void = (): void => {};
  stopRun: () => void = (): void => {};
  openDocument: () => void = (): void => {};
  saveDocument: () => void = (): void => {};
  saveDocumentAs: () => void = (): void => {};
  toggleTheme: () => void = (): void => {};
  togglePaneOrientation: () => void = (): void => {};
}

export function sqlEditorContextLabel(labels: string[], index: number, fallback: string): string {
  return index >= 0 && index < labels.length ? labels[index] : fallback;
}

/**
 * Preference option labels. These are static, so the Preferences dialog can render them
 * before any SQL editor is mounted; the workspace publishes the same lists so the dialog
 * and the workspace can never disagree about option order.
 */
export const KEYWORD_CASE_LABELS: string[] = ['Aa · UPPER', 'Aa · lower'];
export const TAB_KEY_LABELS: string[] = ['Tab: Indent', 'Tab: Move focus'];
export const TIMEOUT_LABELS: string[] = ['Timeout: Off', 'Timeout: 5 s', 'Timeout: 15 s',
  'Timeout: 30 s', 'Timeout: 60 s'];
export const ERROR_POLICY_LABELS: string[] = ['Stop on error', 'Continue on error'];
export const ROW_LIMIT_LABELS: string[] = ['Rows: 100', 'Rows: 500', 'Rows: 1,000',
  'Rows: 5,000', 'Rows: 10,000', 'Rows: 50,000'];

/** Falls back to the static list so the dialog still renders without a mounted editor. */
export function preferenceLabels(published: string[], fallback: string[]): string[] {
  return published.length > 0 ? published : fallback;
}
