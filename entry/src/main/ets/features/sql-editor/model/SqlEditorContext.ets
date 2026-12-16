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
  connectionLabels: ResourceStr[] = [];
  connectionIndex: number = 0;
  connectionEnabled: boolean = false;
  schemaLabels: ResourceStr[] = [];
  schemaIndex: number = 0;
  schemaDisplay: ResourceStr = '';
  schemaEnabled: boolean = false;
  keywordLabels: ResourceStr[] = [];
  keywordIndex: number = 0;
  tabKeyLabels: ResourceStr[] = [];
  tabKeyIndex: number = 0;
  themeLabels: ResourceStr[] = [];
  themeIndex: number = 0;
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
  timeoutLabels: ResourceStr[] = [];
  timeoutIndex: number = 0;
  errorPolicyLabels: ResourceStr[] = [];
  errorPolicyIndex: number = 0;
  /** Workspace-wide desired autocommit mode, applied to every live editor session. */
  autocommitEnabled: boolean = true;
  /** False while no live session can accept the change, or a command is already running. */
  autocommitEditable: boolean = false;
  rowLimitLabels: ResourceStr[] = [];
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
  selectTheme: (index: number) => void = (): void => {};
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

export function sqlEditorContextLabel(labels: ResourceStr[], index: number, fallback: ResourceStr): ResourceStr {
  return index >= 0 && index < labels.length ? labels[index] : fallback;
}

/**
 * Preference option labels. These are static, so the Preferences dialog can render them
 * before any SQL editor is mounted; the workspace publishes the same lists so the dialog
 * and the workspace can never disagree about option order.
 */
export const KEYWORD_CASE_LABELS: ResourceStr[] = [$r('app.string.keyword_upper'), $r('app.string.keyword_lower')];
export const TAB_KEY_LABELS: ResourceStr[] = [$r('app.string.tab_indent'), $r('app.string.tab_focus')];
export const EDITOR_THEME_LABELS: ResourceStr[] = [$r('app.string.theme_system'),
  $r('app.string.theme_light'), $r('app.string.theme_dark')];
export const TIMEOUT_LABELS: ResourceStr[] = [$r('app.string.timeout_off'), $r('app.string.timeout_5'), $r('app.string.timeout_15'),
  $r('app.string.timeout_30'), $r('app.string.timeout_60')];
export const ERROR_POLICY_LABELS: ResourceStr[] = [$r('app.string.stop_on_error'), $r('app.string.continue_on_error')];
export const ROW_LIMIT_LABELS: ResourceStr[] = [$r('app.string.rows_100'), $r('app.string.rows_500'), $r('app.string.rows_1000'),
  $r('app.string.rows_5000'), $r('app.string.rows_10000'), $r('app.string.rows_50000')];

/** Falls back to the static list so the dialog still renders without a mounted editor. */
export function preferenceLabels(published: ResourceStr[], fallback: ResourceStr[]): ResourceStr[] {
  return published.length > 0 ? published : fallback;
}
