import { KeyCode } from '@kit.InputKit';
import { ColumnDef } from '@arkdb/mysql';
import type { CoreSqlValue as SqlValue } from '@arkdb/mysql';
import { ClipboardService } from '../../../infrastructure/clipboard/ClipboardService';
import { AppColors, AppFonts } from '../../../shared/theme/Tokens';
import { QueryHistoryEntry, QueryHistoryOutcome, searchQueryHistory } from '../model/QueryHistory';
import { historyAgeOptionIndex, historyEntryOptionIndex, historySizeOptionIndex,
  nextLowerPaneMode } from '../model/SqlEditorSettings';
import { QueryExecutionState, QueryMessage, QueryMessageKind, ResultSetState,
  RunResultState, StatementResultState } from '../model/QueryExecution';
import { ResultCsvOptions } from '../services/ResultExportModel';
import { resultPaneContentMode, ResultPaneContentMode, resultPaneNoResultMessage, ResultPaneNoResultLabels,
  resultPaneNoResultState } from
  '../services/ResultPaneContentPolicy';
import { buildResultView, cellRangeContains, createCellRange, DEFAULT_RESULT_COLUMN_WIDTH,
  formatSqlValue, formatSqlValuePreview, nextSortDirection, resizedResultColumnWidth,
  resultCellsToTsv, resultGridWidth, RESULT_ROW_ORDINAL_WIDTH, moveResultCell,
  ResultCellPosition, ResultCellRange, ResultSortDirection, ResultViewOptions,
  ResultViewRow, resultRowsToTsv } from '../services/ResultGridModel';
import { ResultRowDataSource } from '../services/ResultRowDataSource';
import { buildQueryMessageRows, buildQueryMessages, failureMessageForAttention,
  QueryMessageRow } from '../services/QueryMessages';
import { WorkspaceResultStore } from '../services/WorkspaceResultStore';
import { AppLanguage } from '../../../shared/i18n/AppLanguage';
import { localizedText } from '../../../shared/i18n/LocalizedText';

const MAX_COPY_ROWS: number = 10000;
const MAX_CLIPBOARD_CHARS: number = 8 * 1024 * 1024;
/**
 * Action-row icons are single Unicode glyphs whose default strokes read as too thin at
 * caption size, so they are drawn larger, bold, and in body text colour rather than muted.
 */
const ACTION_ICON_SIZE: number = 17;
const ACTION_ICON_WEIGHT: FontWeight = FontWeight.Bold;
/** System symbols carry their own weight, so they are sized like the toolbar's symbols. */
const ACTION_SYMBOL_SIZE: number = 20;

@Component
export struct ResultPane {
  @StorageProp('appLanguage') private appLanguage: AppLanguage = AppLanguage.Chinese;
  @Prop @Watch('onResultRevisionChanged') revision: number;
  @Prop retentionBlocked: boolean;
  @Prop @Watch('onActiveTabChanged') activeTabId: string;
  @Prop historyEntries: QueryHistoryEntry[];
  @Prop historyStorageFailed: boolean;
  @Prop historyEnabled: boolean;
  @Prop historyMaxAgeDays: number;
  @Prop historyMaxEntries: number;
  @Prop historyMaxBytesMiB: number;
  @Prop lowerPaneMode: string;
  @Prop primaryPaneMode: boolean;
  @Prop resultLimitOptions: SelectOption[];
  @Prop resultLimitIndex: number;
  @Prop resultLimitEnabled: boolean;
  @State private selectedResultSetId: string = '';
  @State private selectedPane: string = 'results';
  @State private filterText: string = '';
  @State private historySearchText: string = '';
  @State private historyActionStatus: ResourceStr = '';
  @State private messageActionStatus: ResourceStr = '';
  @State private sortColumn: number = -1;
  @State private sortDirection: ResultSortDirection = ResultSortDirection.None;
  @State private selectedSourceRows: number[] = [];
  @State private copyStatus: ResourceStr = '';
  @State private detailSourceRow: number = -1;
  @State private detailColumn: number = -1;
  @State private showCellDetail: boolean = false;
  @State private detailCopyStatus: ResourceStr = '';
  @State private rangeMode: boolean = false;
  @State private rangeAwaitingFocus: boolean = false;
  @State private selectionAnchorRow: number = -1;
  @State private selectionAnchorColumn: number = -1;
  @State private selectionFocusRow: number = -1;
  @State private selectionFocusColumn: number = -1;
  @State private columnWidths: number[] = [];
  @State private compactDensity: boolean = true;
  @State private showExportOptions: boolean = false;
  @State private exportFormatIndex: number = 0;
  @State private exportIncludeHeaders: boolean = true;
  @State private exportDelimiterIndex: number = 0;
  @State private exportQuoteIndex: number = 0;
  @State private exportLineEndingIndex: number = 0;
  @State private exportNullIndex: number = 0;
  resolveStore: (activeTabId: string, revision: number) => WorkspaceResultStore =
    (_activeTabId: string, _revision: number): WorkspaceResultStore => new WorkspaceResultStore();
  onReleaseOlder: () => void = (): void => {};
  onDiscardIncoming: () => void = (): void => {};
  onCancelRetention: () => void = (): void => {};
  onTogglePin: (runId: string) => void = (runId: string): void => {};
  onCloseResult: (resultSetId: string) => boolean = (resultSetId: string): boolean => false;
  onExportResult: (resultSetId: string, format: string, options: ResultCsvOptions) => void =
    (resultSetId: string, format: string, options: ResultCsvOptions): void => {};
  onRevealMessage: (message: QueryMessage) => boolean = (message: QueryMessage): boolean => false;
  onMessagesAttention: () => void = (): void => {};
  onOpenHistory: (entry: QueryHistoryEntry) => boolean = (entry: QueryHistoryEntry): boolean => false;
  onRunHistory: (entry: QueryHistoryEntry) => boolean = (entry: QueryHistoryEntry): boolean => false;
  onHistoryEnabledChanged: (enabled: boolean) => boolean = (enabled: boolean): boolean => false;
  onHistoryLimitsChanged: (maxAgeDays: number, maxEntries: number,
    maxBytesMiB: number) => boolean =
    (maxAgeDays: number, maxEntries: number, maxBytesMiB: number): boolean => false;
  onLowerPaneModeChanged: (lowerPaneMode: string) => void = (lowerPaneMode: string): void => {};
  onResultLimitChanged: (index: number) => void = (index: number): void => {};
  onClearHistory: () => boolean = (): boolean => false;

  private cachedViewKey: string = '';
  private cachedViewRows: ResultViewRow[] = [];
  private rowDataSource: ResultRowDataSource = new ResultRowDataSource();
  private columnWidthsByResult: Map<string, number[]> = new Map<string, number[]>();
  private gridResultSetId: string = '';
  private resizeColumnIndex: number = -1;
  private resizeStartWidth: number = DEFAULT_RESULT_COLUMN_WIDTH;
  private gridListScroller: Scroller = new Scroller();
  private gridHorizontalScroller: Scroller = new Scroller();
  private autoRevealedRunId: string = '';
  private autoRevealedRunByTab: Map<string, string> = new Map<string, string>();
  private historyAgeOptions: SelectOption[] = [
    { value: $r('app.string.seven_days') }, { value: $r('app.string.thirty_days') }, { value: $r('app.string.ninety_days') }, { value: $r('app.string.one_year') }
  ];
  private historyAgeValues: number[] = [7, 30, 90, 365];
  private historyEntryOptions: SelectOption[] = [
    { value: $r('app.string.queries_100') }, { value: $r('app.string.queries_500') },
    { value: $r('app.string.queries_1000') }, { value: $r('app.string.queries_5000') }
  ];
  private historyEntryValues: number[] = [100, 500, 1000, 5000];
  private historySizeOptions: SelectOption[] = [
    { value: '1 MiB' }, { value: '5 MiB' }, { value: '10 MiB' }, { value: '16 MiB' }
  ];
  private historySizeValues: number[] = [1, 5, 10, 16];
  private exportFormatOptions: SelectOption[] = [{ value: 'CSV' }, { value: 'JSON' }];
  private exportDelimiterOptions: SelectOption[] = [
    { value: $r('app.string.comma') }, { value: $r('app.string.tab_separator') }, { value: $r('app.string.semicolon') }
  ];
  private exportDelimiters: string[] = [',', '\t', ';'];
  private exportQuoteOptions: SelectOption[] = [{ value: $r('app.string.double_quote') }, { value: $r('app.string.single_quote') }];
  private exportQuotes: string[] = ['"', "'"];
  private exportLineEndingOptions: SelectOption[] = [{ value: 'CRLF' }, { value: 'LF' }];
  private exportLineEndings: string[] = ['\r\n', '\n'];
  private exportNullOptions: SelectOption[] = [{ value: 'NULL' }, { value: $r('app.string.empty') }];
  private exportNullValues: string[] = ['NULL', ''];

  private hasMessage(message: ResourceStr): boolean {
    return typeof message !== 'string' || message.length > 0;
  }

  private noticeMatches(message: ResourceStr, resource: Resource): boolean {
    return typeof message !== 'string' && message.id === resource.id;
  }

  private historyNoticeFailed(): boolean {
    return this.noticeMatches(this.historyActionStatus, $r('app.string.copy_failed')) ||
      this.noticeMatches(this.historyActionStatus, $r('app.string.history_setting_failed')) ||
      this.noticeMatches(this.historyActionStatus, $r('app.string.clear_failed'));
  }

  private text(resource: ResourceStr, ...args: Array<string | number>): string {
    return localizedText(this.appLanguage, resource, ...args);
  }

  private onActiveTabChanged(): void {
    this.selectedResultSetId = '';
    this.filterText = '';
    this.sortColumn = -1;
    this.sortDirection = ResultSortDirection.None;
    this.selectedSourceRows = [];
    this.copyStatus = '';
    this.messageActionStatus = '';
    const acknowledgedRun = this.autoRevealedRunByTab.get(this.activeTabId);
    this.autoRevealedRunId = acknowledgedRun !== undefined ? acknowledgedRun : '';
    this.clearCellDetail();
    this.clearCellRange();
    this.showExportOptions = false;
    this.cachedViewKey = '';
    this.cachedViewRows = [];
    this.pruneColumnWidths();
    this.syncColumnWidths();
    this.refreshGridRows();
  }

  private onResultRevisionChanged(): void {
    this.cachedViewKey = '';
    this.pruneColumnWidths();
    this.syncColumnWidths();
    this.refreshGridRows();
    this.revealNewFailureMessage();
  }

  aboutToAppear(): void {
    if (this.activeRun() === null && this.historyEntries.length > 0) this.selectedPane = 'history';
    this.syncColumnWidths();
    this.refreshGridRows();
  }

  private currentStore(): WorkspaceResultStore {
    return this.resolveStore(this.activeTabId, this.revision);
  }

  private contentMode(): ResultPaneContentMode {
    return resultPaneContentMode(this.retentionBlocked, this.selectedPane);
  }

  private activeRun(): RunResultState | null {
    return this.currentStore().activeRun();
  }

  private selectedResult(): ResultSetState | null {
    if (this.selectedResultSetId.length > 0) {
      const selected = this.currentStore().resultById(this.selectedResultSetId);
      if (selected !== null) return selected;
    }
    const active = this.currentStore().activeResult();
    if (active !== null) return active;
    const remaining = this.currentStore().allResults();
    return remaining.length > 0 ? remaining[remaining.length - 1] : null;
  }

  private selectedRun(): RunResultState | null {
    const result = this.selectedResult();
    return result !== null ? this.currentStore().runById(result.runId) : this.activeRun();
  }

  private resultTabs(): ResultSetState[] {
    return this.currentStore().allResults();
  }

  private messages(): QueryMessage[] {
    return buildQueryMessages(this.currentStore().runs);
  }

  private messageRows(): QueryMessageRow[] {
    return buildQueryMessageRows(this.currentStore().runs);
  }

  private revealNewFailureMessage(): void {
    const message = failureMessageForAttention(this.messages(), this.autoRevealedRunId);
    if (message === null) return;
    this.autoRevealedRunId = message.runId;
    this.autoRevealedRunByTab.set(this.activeTabId, message.runId);
    this.selectedPane = 'messages';
    this.onMessagesAttention();
  }

  private messageTitle(message: QueryMessage): string {
    if (message.kind === QueryMessageKind.Run) return this.text($r('app.string.run_summary'));
    return this.text($r('app.string.statement_lines'), message.ordinal + 1,
      String(message.startLine) + (message.endLine === message.startLine ? '' : '–' + message.endLine));
  }

  private messageTimestamp(timestampMs: number): string {
    if (!Number.isSafeInteger(timestampMs) || timestampMs <= 0) return '';
    return new Date(timestampMs).toISOString().substring(11, 19);
  }

  private messageStateLabel(message: QueryMessage): string {
    if (message.state === QueryExecutionState.Running) return this.text($r('app.string.running'));
    if (message.state === QueryExecutionState.Succeeded) return this.text($r('app.string.succeeded'));
    if (message.state === QueryExecutionState.Failed) return this.text($r('app.string.failed'));
    if (message.state === QueryExecutionState.Cancelled) return this.text($r('app.string.cancelled'));
    if (message.state === QueryExecutionState.TimedOut) return this.text($r('app.string.timed_out'));
    if (message.state === QueryExecutionState.UnknownOutcome) return this.text($r('app.string.outcome_unknown'));
    if (message.state === QueryExecutionState.Interrupted) return this.text($r('app.string.interrupted'));
    if (message.state === QueryExecutionState.RetentionBlocked) return this.text($r('app.string.memory_blocked'));
    return this.text($r('app.string.pending'));
  }

  private messageStateColor(message: QueryMessage): ResourceColor {
    if (message.state === QueryExecutionState.Succeeded) return AppColors.ok;
    if (message.state === QueryExecutionState.Failed ||
      message.state === QueryExecutionState.UnknownOutcome) return AppColors.err;
    if (message.state === QueryExecutionState.TimedOut || message.truncated ||
      message.state === QueryExecutionState.Interrupted ||
      message.warningCount > 0) return AppColors.warn;
    return AppColors.muted;
  }

  private messageSummary(message: QueryMessage): string {
    const parts: string[] = [];
    if (message.kind === QueryMessageKind.Run) {
      parts.push(this.text(message.statementCount === 1 ? $r('app.string.statement_count_one') :
        $r('app.string.statement_count'), message.statementCount));
      if (message.failureCount > 0) parts.push(this.text($r('app.string.failed_count'), message.failureCount));
    }
    if (message.resultSetCount > 0) {
      parts.push(this.text(message.resultSetCount === 1 ? $r('app.string.result_set_count_one') :
        $r('app.string.result_set_count'), message.resultSetCount));
    }
    if (message.loadedRowCount > 0) parts.push(this.text($r('app.string.rows_loaded'), message.loadedRowCount));
    if (message.affectedRows > 0) parts.push(this.text($r('app.string.rows_affected'), String(message.affectedRows)));
    if (message.lastInsertId !== 0n) parts.push(this.text($r('app.string.insert_id'), message.lastInsertId.toString()));
    if (message.warningCount > 0) {
      parts.push(this.text(message.warningCount === 1 ? $r('app.string.warning_count_one') :
        $r('app.string.warning_count'), message.warningCount));
    }
    if (message.truncated) parts.push(this.text($r('app.string.truncated_reason'), message.truncationReason));
    if (message.truncated && !message.rowCountKnown) parts.push(this.text($r('app.string.total_rows_unknown')));
    if (message.kind === QueryMessageKind.Statement && message.timingPhase.length > 0) {
      parts.push(this.text($r('app.string.time_queued'), String(message.queueTimeMs)));
      if (message.timingPhase === 'firstResponse' || message.timingPhase === 'complete') {
        parts.push(this.text($r('app.string.time_first_response'), String(message.firstResponseTimeMs)));
      }
      if (message.timingPhase === 'complete') {
        parts.push(this.text($r('app.string.time_fetch'), String(message.fetchTimeMs)));
        parts.push(this.text($r('app.string.time_total'), String(message.totalTimeMs)));
      }
    } else {
      if (message.queueTimeMs > 0) parts.push(this.text($r('app.string.time_queued'), String(message.queueTimeMs)));
      if (message.firstResponseTimeMs > 0) {
        parts.push(this.text($r('app.string.time_first_response'), String(message.firstResponseTimeMs)));
      }
      if (message.fetchTimeMs > 0) parts.push(this.text($r('app.string.time_fetch'), String(message.fetchTimeMs)));
      if (message.totalTimeMs > 0) parts.push(this.text($r('app.string.time_total'), String(message.totalTimeMs)));
      else if (message.executionTimeMs > 0) parts.push(this.text($r('app.string.time_total'), String(message.executionTimeMs)));
    }
    return parts.length > 0 ? parts.join(' · ') : this.text($r('app.string.no_result_rows'));
  }

  private messageError(message: QueryMessage): string {
    let prefix = '';
    if (message.errorCode !== 0) prefix = String(message.errorCode);
    if (message.errorSqlState.length > 0) prefix += (prefix.length > 0 ? ' / ' : '') + message.errorSqlState;
    return prefix + (prefix.length > 0 && message.errorMessage.length > 0 ? ' · ' : '') +
      message.errorMessage;
  }

  private revealMessage(message: QueryMessage): void {
    this.messageActionStatus = this.onRevealMessage(message) ?
      $r('app.string.source_range_revealed') : $r('app.string.source_range_stale');
  }

  /**
   * Filter and its toggles only apply to a live result that still holds rows, and must
   * stay hidden under retention pressure so the Release/Discard/Cancel decision stays visible.
   */
  private filterControlsAvailable(): boolean {
    const live = !this.retentionBlocked && this.selectedResult() !== null;
    if (!live) return false;
    const result = this.selectedResult()!;
    return result.hasRows && !result.released;
  }

  /** Fixed tab width so result tabs read like the query tabs; long labels ellipsize. */
  private resultTabWidth(): number {
    return this.primaryPaneMode ? 200 : 220;
  }

  private resultTabLabel(result: ResultSetState): string {
    let runNumber = 0;
    const store = this.currentStore();
    for (let index = 0; index < store.runs.length; index++) {
      if (store.runs[index].runId === result.runId) {
        runNumber = index + 1;
        break;
      }
    }
    const label = this.text($r('app.string.result_tab'), runNumber, result.statementOrdinal + 1,
      result.resultIndex + 1);
    return result.released ? this.text($r('app.string.released_result_tab'), label) : label;
  }

  private latestStatement(): StatementResultState | null {
    const run = this.activeRun();
    return run !== null && run.statements.length > 0 ? run.statements[run.statements.length - 1] : null;
  }

  private noResultMessage(): string {
    const run = this.activeRun();
    const statement = this.latestStatement();
    const labels = new ResultPaneNoResultLabels();
    labels.disconnected = this.text($r('app.string.result_worker_disconnected'));
    labels.waiting = this.text($r('app.string.waiting_result'));
    labels.unknown = this.text($r('app.string.statement_unknown'));
    labels.cancelled = this.text($r('app.string.statement_cancelled'));
    labels.timedOut = this.text($r('app.string.statement_timed_out'));
    labels.failed = this.text($r('app.string.statement_failed'));
    labels.completed = this.text($r('app.string.statement_completed_no_result'));
    return resultPaneNoResultMessage(
      run === null ? QueryExecutionState.Pending : run.state,
      statement === null ? null : statement.state,
      statement === null ? '' : statement.errorMessage, labels);
  }

  private noResultState(): QueryExecutionState {
    const run = this.activeRun();
    const statement = this.latestStatement();
    return resultPaneNoResultState(
      run === null ? QueryExecutionState.Pending : run.state,
      statement === null ? null : statement.state);
  }

  private selectResult(resultSetId: string): void {
    this.selectedResultSetId = resultSetId;
    this.filterText = '';
    this.sortColumn = -1;
    this.sortDirection = ResultSortDirection.None;
    this.selectedSourceRows = [];
    this.copyStatus = '';
    this.clearCellDetail();
    this.clearCellRange();
    this.cachedViewKey = '';
    this.syncColumnWidths();
    this.refreshGridRows();
  }

  private closeResult(resultSetId: string): void {
    const selected = this.selectedResult();
    if (!this.onCloseResult(resultSetId)) {
      this.copyStatus = $r('app.string.result_finalizing');
      return;
    }
    this.columnWidthsByResult.delete(resultSetId);
    if (selected !== null && selected.resultSetId === resultSetId) this.selectedResultSetId = '';
    this.filterText = '';
    this.sortColumn = -1;
    this.sortDirection = ResultSortDirection.None;
    this.selectedSourceRows = [];
    this.copyStatus = '';
    this.clearCellDetail();
    this.clearCellRange();
    this.showExportOptions = false;
    this.cachedViewKey = '';
    this.cachedViewRows = [];
    this.syncColumnWidths();
    this.refreshGridRows();
  }

  private clearCellDetail(): void {
    this.detailSourceRow = -1;
    this.detailColumn = -1;
    this.showCellDetail = false;
    this.detailCopyStatus = '';
  }

  private selectCell(viewRow: number, sourceRow: number, column: number,
    extend: boolean = false): void {
    this.selectedSourceRows = [];
    this.detailSourceRow = sourceRow;
    this.detailColumn = column;
    this.showCellDetail = true;
    this.detailCopyStatus = '';
    if (extend && this.selectionAnchorRow >= 0) {
      this.selectionFocusRow = viewRow;
      this.selectionFocusColumn = column;
      this.rangeAwaitingFocus = false;
    } else if (this.rangeMode && this.rangeAwaitingFocus && this.selectionAnchorRow >= 0) {
      this.selectionFocusRow = viewRow;
      this.selectionFocusColumn = column;
      this.rangeAwaitingFocus = false;
    } else {
      this.selectionAnchorRow = viewRow;
      this.selectionAnchorColumn = column;
      this.selectionFocusRow = viewRow;
      this.selectionFocusColumn = column;
      this.rangeAwaitingFocus = this.rangeMode;
    }
    this.copyStatus = '';
    focusControl.requestFocus(this.gridFocusId());
  }

  private cellDetailAvailable(): boolean {
    const result = this.selectedResult();
    return result !== null && this.detailSourceRow >= 0 && this.detailSourceRow < result.rows.length &&
      this.detailColumn >= 0 && this.detailColumn < result.columns.length;
  }

  private cellDetailValue(): SqlValue {
    if (!this.cellDetailAvailable()) return null;
    return this.selectedResult()!.rows[this.detailSourceRow][this.detailColumn];
  }

  private cellDetailTitle(): string {
    if (!this.cellDetailAvailable()) return '';
    const column = this.selectedResult()!.columns[this.detailColumn];
    return this.text($r('app.string.cell_detail_title'), column.name, this.detailSourceRow + 1) +
      (column.nativeTypeName.length > 0 ? ' · ' + column.nativeTypeName : '');
  }

  private copyCellDetail(): void {
    if (!this.cellDetailAvailable()) return;
    ClipboardService.copyText(formatSqlValue(this.cellDetailValue())).then(
      (): void => { this.detailCopyStatus = $r('app.string.value_copied'); },
      (error: Object): void => { this.detailCopyStatus = $r('app.string.copy_failed'); }
    );
  }

  private clearCellRange(): void {
    this.selectionAnchorRow = -1;
    this.selectionAnchorColumn = -1;
    this.selectionFocusRow = -1;
    this.selectionFocusColumn = -1;
    this.rangeAwaitingFocus = false;
  }

  private selectedCellRange(): ResultCellRange | null {
    if (this.selectionAnchorRow < 0 || this.selectionAnchorColumn < 0 ||
      this.selectionFocusRow < 0 || this.selectionFocusColumn < 0) return null;
    return createCellRange(this.selectionAnchorRow, this.selectionAnchorColumn,
      this.selectionFocusRow, this.selectionFocusColumn);
  }

  private toggleRangeMode(): void {
    this.rangeMode = !this.rangeMode;
    this.clearCellRange();
    this.clearCellDetail();
    this.copyStatus = '';
  }

  private clickExtendsRange(event: ClickEvent): boolean {
    try {
      return event.getModifierKeyState !== undefined && event.getModifierKeyState(['shift']);
    } catch (error) {
      return false;
    }
  }

  private csvExportOptions(): ResultCsvOptions {
    const options = new ResultCsvOptions();
    options.includeHeaders = this.exportIncludeHeaders;
    options.delimiter = this.exportDelimiters[this.exportDelimiterIndex];
    options.quote = this.exportQuotes[this.exportQuoteIndex];
    options.lineEnding = this.exportLineEndings[this.exportLineEndingIndex];
    options.nullText = this.exportNullValues[this.exportNullIndex];
    return options;
  }

  private requestExport(): void {
    const result = this.selectedResult();
    if (result === null || result.released || result.rows.length === 0 ||
      !this.currentStore().canCloseResult(result.resultSetId)) {
      this.copyStatus = $r('app.string.wait_completed_result');
      return;
    }
    const format = this.exportFormatIndex === 0 ? 'csv' : 'json';
    const exportAction = (): void => {
      this.onExportResult(result.resultSetId, format, this.csvExportOptions());
      this.showExportOptions = false;
    };
    if (!result.truncated) {
      exportAction();
      return;
    }
    AlertDialog.show({
      title: $r('app.string.export_loaded_rows'),
      message: result.rowCountKnown ?
        $r('app.string.export_truncated_known', result.loadedRowCount, String(result.rowCount)) :
        $r('app.string.export_truncated_unknown', result.loadedRowCount),
      autoCancel: true,
      alignment: DialogAlignment.Center,
      primaryButton: {
        value: $r('app.string.cancel'),
        action: (): void => {}
      },
      secondaryButton: {
        value: $r('app.string.export_loaded'),
        action: exportAction
      }
    });
  }

  private isCellSelected(viewRow: number, column: number): boolean {
    const range = this.selectedCellRange();
    return range !== null && cellRangeContains(range, viewRow, column);
  }

  private resultViewRows(): ResultViewRow[] {
    return this.cachedViewRows;
  }

  private refreshGridRows(): void {
    const result = this.selectedResult();
    if (result === null) {
      this.gridResultSetId = '';
      this.cachedViewKey = '';
      this.cachedViewRows = [];
      this.clearCellRange();
      this.clearCellDetail();
      this.rowDataSource.replace([]);
      return;
    }
    if (this.gridResultSetId !== result.resultSetId) {
      this.gridResultSetId = result.resultSetId;
      this.selectedSourceRows = [];
      this.clearCellRange();
      this.clearCellDetail();
    }
    const key = this.revision + '|' + result.resultSetId + '|' + this.filterText + '|' +
      this.sortColumn + '|' + String(this.sortDirection);
    if (key !== this.cachedViewKey) {
      const options = new ResultViewOptions();
      options.filterText = this.filterText;
      options.sortColumn = this.sortColumn;
      options.sortDirection = this.sortDirection;
      this.cachedViewRows = buildResultView(result, options);
      this.cachedViewKey = key;
      if (this.sortDirection !== ResultSortDirection.None ||
        this.selectionAnchorRow >= this.cachedViewRows.length ||
        this.selectionFocusRow >= this.cachedViewRows.length ||
        this.selectionAnchorColumn >= result.columns.length ||
        this.selectionFocusColumn >= result.columns.length) {
        this.clearCellRange();
      }
      this.rowDataSource.replace(this.cachedViewRows);
    }
  }

  private pruneColumnWidths(): void {
    const retained = new Set<string>();
    for (const result of this.currentStore().allResults()) retained.add(result.resultSetId);
    const expired: string[] = [];
    this.columnWidthsByResult.forEach((widths: number[], resultSetId: string): void => {
      if (!retained.has(resultSetId)) expired.push(resultSetId);
    });
    for (const resultSetId of expired) this.columnWidthsByResult.delete(resultSetId);
  }

  private syncColumnWidths(): void {
    const result = this.selectedResult();
    if (result === null) {
      this.columnWidths = [];
      return;
    }
    const retained = this.columnWidthsByResult.get(result.resultSetId);
    const widths: number[] = retained !== undefined ? retained.slice(0, result.columns.length) : [];
    while (widths.length < result.columns.length) widths.push(DEFAULT_RESULT_COLUMN_WIDTH);
    this.columnWidthsByResult.set(result.resultSetId, widths.slice());
    this.columnWidths = widths;
  }

  private columnWidth(column: number): number {
    return column >= 0 && column < this.columnWidths.length ?
      this.columnWidths[column] : DEFAULT_RESULT_COLUMN_WIDTH;
  }

  private gridWidth(): number {
    const result = this.selectedResult();
    if (result === null) return 0;
    const widths: number[] = [];
    for (let column = 0; column < result.columns.length; column++) widths.push(this.columnWidth(column));
    return resultGridWidth(widths);
  }

  private gridHeaderHeight(): number {
    return this.compactDensity ? 30 : 36;
  }

  private gridRowHeight(): number {
    return this.compactDensity ? 28 : 36;
  }

  private gridFocusId(): string {
    return 'result-grid-' + this.activeTabId;
  }

  private handleGridKey(event: KeyEvent): boolean {
    if (event.type !== KeyType.Down) return false;
    if (event.keyCode === KeyCode.KEYCODE_COPY ||
      (event.keyCode === KeyCode.KEYCODE_C && this.keyModifierPressed(event, 'ctrl'))) {
      this.copyRows();
      event.stopPropagation();
      return true;
    }
    let rowDelta = 0;
    let columnDelta = 0;
    if (event.keyCode === KeyCode.KEYCODE_DPAD_UP) rowDelta = -1;
    else if (event.keyCode === KeyCode.KEYCODE_DPAD_DOWN) rowDelta = 1;
    else if (event.keyCode === KeyCode.KEYCODE_DPAD_LEFT) columnDelta = -1;
    else if (event.keyCode === KeyCode.KEYCODE_DPAD_RIGHT) columnDelta = 1;
    else return false;
    const result = this.selectedResult();
    const rows = this.resultViewRows();
    if (result === null || rows.length === 0 || result.columns.length === 0) return false;
    const currentRow = this.selectionFocusRow >= 0 ? this.selectionFocusRow : 0;
    const currentColumn = this.selectionFocusColumn >= 0 ? this.selectionFocusColumn : 0;
    const next: ResultCellPosition = moveResultCell(currentRow, currentColumn,
      rows.length, result.columns.length, rowDelta, columnDelta);
    this.selectCell(next.row, rows[next.row].sourceIndex, next.column,
      this.keyModifierPressed(event, 'shift'));
    this.gridListScroller.scrollToIndex(next.row, false, ScrollAlign.AUTO);
    if (columnDelta !== 0) {
      this.gridHorizontalScroller.scrollTo({
        xOffset: this.columnStartOffset(next.column), yOffset: 0, animation: false
      });
    }
    event.stopPropagation();
    return true;
  }

  private keyModifierPressed(event: KeyEvent, key: string): boolean {
    try {
      return event.getModifierKeyState !== undefined && event.getModifierKeyState([key]);
    } catch (error) {
      return false;
    }
  }

  private columnStartOffset(column: number): number {
    let offset = RESULT_ROW_ORDINAL_WIDTH;
    for (let index = 0; index < column; index++) offset += this.columnWidth(index);
    return offset;
  }

  private beginColumnResize(column: number): void {
    this.resizeColumnIndex = column;
    this.resizeStartWidth = this.columnWidth(column);
  }

  private updateColumnResize(offsetX: number): void {
    if (this.resizeColumnIndex < 0) return;
    const widths = this.columnWidths.slice();
    widths[this.resizeColumnIndex] = resizedResultColumnWidth(this.resizeStartWidth, offsetX);
    this.columnWidths = widths;
    const result = this.selectedResult();
    if (result !== null) this.columnWidthsByResult.set(result.resultSetId, widths.slice());
  }

  private finishColumnResize(): void {
    const result = this.selectedResult();
    if (result !== null) this.columnWidthsByResult.set(result.resultSetId, this.columnWidths.slice());
    this.resizeColumnIndex = -1;
  }

  private cancelColumnResize(): void {
    if (this.resizeColumnIndex >= 0) {
      const widths = this.columnWidths.slice();
      widths[this.resizeColumnIndex] = this.resizeStartWidth;
      this.columnWidths = widths;
    }
    this.resizeColumnIndex = -1;
  }

  private cycleSort(columnIndex: number): void {
    const next = nextSortDirection(this.sortColumn, columnIndex, this.sortDirection);
    this.sortColumn = next === ResultSortDirection.None ? -1 : columnIndex;
    this.sortDirection = next;
    this.selectedSourceRows = [];
    this.clearCellRange();
    this.clearCellDetail();
    this.cachedViewKey = '';
    this.refreshGridRows();
  }

  private sortIndicator(columnIndex: number): string {
    if (this.sortColumn !== columnIndex) return '';
    if (this.sortDirection === ResultSortDirection.Ascending) return ' ↑';
    if (this.sortDirection === ResultSortDirection.Descending) return ' ↓';
    return '';
  }

  private toggleRow(sourceIndex: number): void {
    this.clearCellRange();
    this.clearCellDetail();
    const selected: number[] = [];
    let removed = false;
    for (const existing of this.selectedSourceRows) {
      if (existing === sourceIndex) removed = true;
      else selected.push(existing);
    }
    if (!removed) selected.push(sourceIndex);
    this.selectedSourceRows = selected;
    this.copyStatus = '';
  }

  private isRowSelected(sourceIndex: number): boolean {
    return this.selectedSourceRows.indexOf(sourceIndex) >= 0;
  }

  private copyRows(): void {
    const result = this.selectedResult();
    if (result === null) return;
    const visible = this.resultViewRows();
    const cellRange = this.selectedCellRange();
    if (cellRange !== null) {
      if (cellRange.endRow - cellRange.startRow + 1 > MAX_COPY_ROWS) {
        this.copyStatus = $r('app.string.copy_visible_limit');
        return;
      }
      const tsv = resultCellsToTsv(result, visible, cellRange);
      if (tsv.length > MAX_CLIPBOARD_CHARS) {
        this.copyStatus = $r('app.string.copy_size_limit');
        return;
      }
      ClipboardService.copyText(tsv).then(
        (): void => {
          const cells = (cellRange.endRow - cellRange.startRow + 1) *
            (cellRange.endColumn - cellRange.startColumn + 1);
          this.copyStatus = $r('app.string.copied_cells', cells);
        },
        (error: Object): void => { this.copyStatus = $r('app.string.copy_failed'); }
      );
      return;
    }
    const rows: ResultViewRow[] = [];
    if (this.selectedSourceRows.length > 0) {
      for (const row of visible) {
        if (this.isRowSelected(row.sourceIndex)) rows.push(row);
      }
    } else {
      if (visible.length > MAX_COPY_ROWS) {
        this.copyStatus = $r('app.string.copy_loaded_limit');
        return;
      }
      for (const row of visible) rows.push(row);
    }
    if (rows.length === 0) {
      this.copyStatus = this.selectedSourceRows.length > 0 ?
        $r('app.string.no_selected_rows_visible') : $r('app.string.no_loaded_rows_to_copy');
      return;
    }
    const selectedScope = this.selectedSourceRows.length > 0;
    const filteredScope = !selectedScope && this.filterText.trim().length > 0;
    const tsv = resultRowsToTsv(result, rows);
    if (tsv.length > MAX_CLIPBOARD_CHARS) {
      this.copyStatus = $r('app.string.copy_size_limit');
      return;
    }
    ClipboardService.copyText(tsv).then(
      (): void => {
        this.copyStatus = selectedScope ? $r('app.string.copied_selected_rows', rows.length) :
          filteredScope ? $r('app.string.copied_filtered_rows', rows.length) :
            $r('app.string.copied_loaded_rows', rows.length);
      },
      (error: Object): void => {
        this.copyStatus = $r('app.string.copy_failed');
      }
    );
  }

  private copyButtonLabel(): string {
    if (this.selectedCellRange() !== null) return this.text($r('app.string.copy_cells'));
    if (this.selectedSourceRows.length > 0) return this.text($r('app.string.copy_selected'));
    return this.text(this.filterText.trim().length > 0 ? $r('app.string.copy_filtered') : $r('app.string.copy_loaded'));
  }

  private resultLabel(result: ResultSetState): string {
    if (result.discardPending) return result.rows.length + ' rows retained · discarding';
    if (result.state === QueryExecutionState.Discarded) return 'Incoming result discarded';
    if (result.released) return 'Result data released';
    if (result.truncated) return result.loadedRowCount + ' rows · truncated (' +
      result.truncationReason + ')' + (result.rowCountKnown ? '' : ' · total unknown');
    if (result.state === QueryExecutionState.UnknownOutcome) return result.rows.length + ' rows retained · outcome unknown';
    if (result.state === QueryExecutionState.Cancelled) return result.rows.length + ' rows retained · cancelled';
    if (result.state === QueryExecutionState.TimedOut) return result.rows.length + ' rows retained · timed out';
    if (result.state === QueryExecutionState.Failed) return result.rows.length + ' rows retained · failed';
    if (result.state === QueryExecutionState.Running || result.state === QueryExecutionState.RetentionBlocked) {
      return result.rows.length + ' rows retained · streaming';
    }
    if (!result.hasRows) return result.affectedRows + ' rows affected';
    return result.loadedRowCount + ' rows loaded';
  }

  private filteredHistory(): QueryHistoryEntry[] {
    const outcomeLabels = new Map<QueryHistoryOutcome, string>();
    outcomeLabels.set(QueryHistoryOutcome.Succeeded, this.text($r('app.string.succeeded')));
    outcomeLabels.set(QueryHistoryOutcome.Failed, this.text($r('app.string.failed')));
    outcomeLabels.set(QueryHistoryOutcome.Cancelled, this.text($r('app.string.cancelled')));
    outcomeLabels.set(QueryHistoryOutcome.TimedOut, this.text($r('app.string.timed_out')));
    outcomeLabels.set(QueryHistoryOutcome.UnknownOutcome, this.text($r('app.string.outcome_unknown')));
    return searchQueryHistory(this.historyEntries, this.historySearchText, outcomeLabels);
  }

  private copyHistorySql(entry: QueryHistoryEntry): void {
    ClipboardService.copyText(entry.sql).then(
      (): void => { this.historyActionStatus = $r('app.string.sql_copied'); },
      (error: Object): void => { this.historyActionStatus = $r('app.string.copy_failed'); }
    );
  }

  private openHistory(entry: QueryHistoryEntry): void {
    this.historyActionStatus = this.onOpenHistory(entry) ?
      $r('app.string.history_opened') : $r('app.string.history_not_opened');
  }

  private runHistory(entry: QueryHistoryEntry): void {
    this.historyActionStatus = this.onRunHistory(entry) ?
      $r('app.string.rerun_started') : $r('app.string.history_not_run');
  }

  private changeHistoryEnabled(enabled: boolean): void {
    this.historyActionStatus = this.onHistoryEnabledChanged(enabled) ?
      (enabled ? $r('app.string.history_enabled') : $r('app.string.history_paused')) : $r('app.string.history_setting_failed');
  }

  private changeHistoryLimits(maxAgeDays: number, maxEntries: number, maxBytesMiB: number): void {
    this.historyActionStatus = this.onHistoryLimitsChanged(maxAgeDays, maxEntries, maxBytesMiB) ?
      $r('app.string.history_retention_updated') : $r('app.string.history_setting_failed');
  }

  private toggleCollapsed(): void {
    this.onLowerPaneModeChanged(nextLowerPaneMode(this.lowerPaneMode, 'collapse'));
  }

  private toggleMaximized(): void {
    this.onLowerPaneModeChanged(nextLowerPaneMode(this.lowerPaneMode, 'maximize'));
  }

  private confirmClearHistory(): void {
    AlertDialog.show({
      title: $r('app.string.clear_query_history'),
      message: $r('app.string.clear_history_confirmation'),
      autoCancel: true,
      alignment: DialogAlignment.Center,
      primaryButton: {
        value: $r('app.string.cancel'),
        action: (): void => {}
      },
      secondaryButton: {
        value: $r('app.string.clear'),
        fontColor: AppColors.err,
        action: (): void => {
          this.historyActionStatus = this.onClearHistory() ? $r('app.string.history_cleared') : $r('app.string.clear_failed');
          this.historySearchText = '';
        }
      }
    });
  }

  private historyTimestamp(timestampMs: number): string {
    return new Date(timestampMs).toISOString().substring(0, 16).replace('T', ' ');
  }

  private historyOutcomeLabel(entry: QueryHistoryEntry): string {
    if (entry.outcome === QueryHistoryOutcome.Succeeded) {
      if (entry.loadedRowCount > 0) return this.text($r('app.string.row_count'), entry.loadedRowCount);
      return this.text($r('app.string.affected_count'), String(entry.affectedRows));
    }
    if (entry.outcome === QueryHistoryOutcome.Cancelled) return this.text($r('app.string.cancelled'));
    if (entry.outcome === QueryHistoryOutcome.TimedOut) return this.text($r('app.string.timed_out'));
    if (entry.outcome === QueryHistoryOutcome.UnknownOutcome) return this.text($r('app.string.outcome_unknown'));
    if (entry.errorCode !== 0) {
      return String(entry.errorCode) + (entry.errorSqlState.length > 0 ? ' / ' + entry.errorSqlState : '');
    }
    return this.text($r('app.string.failed'));
  }

  private historyOutcomeColor(entry: QueryHistoryEntry): ResourceColor {
    if (entry.outcome === QueryHistoryOutcome.Succeeded) return AppColors.ok;
    if (entry.outcome === QueryHistoryOutcome.Cancelled) return AppColors.muted;
    if (entry.outcome === QueryHistoryOutcome.TimedOut) return AppColors.warn;
    return AppColors.err;
  }

  @Builder
  retentionPressureContent() {
    Column({ space: 4 }) {
      Text($r('app.string.memory_full'))
        .fontSize(AppFonts.sm)
        .fontColor(AppColors.warn)
        .width('100%')
      Scroll() {
        Row({ space: 8 }) {
          Button($r('app.string.release_older'))
            .width(108)
            .height(44)
            .fontSize(AppFonts.xs)
            .fontColor(AppColors.onAccent)
            .backgroundColor(AppColors.warn)
            .accessibilityText($r('app.string.release_older_accessibility'))
            .onClick((): void => this.onReleaseOlder())
          Button($r('app.string.discard_incoming'))
            .width(124)
            .height(44)
            .fontSize(AppFonts.xs)
            .fontColor(AppColors.err)
            .backgroundColor(AppColors.panel)
            .border({ width: 1, color: AppColors.err })
            .accessibilityText($r('app.string.discard_incoming_accessibility'))
            .onClick((): void => this.onDiscardIncoming())
          Button($r('app.string.cancel_query'))
            .width(104)
            .height(44)
            .fontSize(AppFonts.xs)
            .fontColor(AppColors.onAccent)
            .backgroundColor(AppColors.err)
            .accessibilityText($r('app.string.cancel_query_accessibility'))
            .onClick((): void => this.onCancelRetention())
        }
        .height(44)
      }
      .width('100%')
      .height(44)
      .scrollable(ScrollDirection.Horizontal)
      .scrollBar(BarState.Off)
    }
    .width('100%')
    .height(84)
    .padding({ left: 12, right: 12, top: 4 })
    .backgroundColor(AppColors.warnBg)
  }

  @Builder
  headerRow(result: ResultSetState) {
    Row() {
      Text('#')
        .width(RESULT_ROW_ORDINAL_WIDTH)
        .height(this.gridHeaderHeight())
        .fontSize(AppFonts.xs)
        .fontColor(AppColors.muted)
        .textAlign(TextAlign.End)
        .padding({ right: 8 })
      ForEach(result.columns, (column: ColumnDef, columnIndex: number) => {
        Row({ space: 0 }) {
          Text(column.name + this.sortIndicator(columnIndex) +
            (column.nativeTypeName.length > 0 ? '  ' + column.nativeTypeName : ''))
            .layoutWeight(1)
            .height(this.gridHeaderHeight())
            .fontSize(AppFonts.xs)
            .fontWeight(FontWeight.Bold)
            .fontColor(AppColors.text)
            .backgroundColor(Color.Transparent)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .padding({ left: 8, right: 4 })
            .onClick((): void => this.cycleSort(columnIndex))
          Row() {
            Divider()
              .vertical(true)
              .height(20)
              .color(AppColors.border)
          }
          .width(12)
          .height(this.gridHeaderHeight())
          .backgroundColor(Color.Transparent)
          .justifyContent(FlexAlign.Center)
          .gesture(
            PanGesture({ fingers: 1, direction: PanDirection.Horizontal, distance: 1 })
              .onActionStart((event: GestureEvent): void => this.beginColumnResize(columnIndex))
              .onActionUpdate((event: GestureEvent): void => this.updateColumnResize(event.offsetX))
              .onActionEnd((event: GestureEvent): void => {
                this.updateColumnResize(event.offsetX);
                this.finishColumnResize();
              })
              .onActionCancel((): void => this.cancelColumnResize())
          )
        }
        .width(this.columnWidth(columnIndex))
        .height(this.gridHeaderHeight())
      }, (column: ColumnDef, columnIndex: number): string => String(columnIndex))
    }
    .width(this.gridWidth())
    .height(this.gridHeaderHeight())
    .backgroundColor(AppColors.panel2)
    .border({ width: { bottom: 1 }, color: AppColors.border })
  }

  @Builder
  dataRow(row: ResultViewRow, viewIndex: number) {
    Row() {
      Text(String(row.sourceIndex + 1))
        .width(RESULT_ROW_ORDINAL_WIDTH)
        .height(this.gridRowHeight())
        .fontSize(AppFonts.xs)
        .fontColor(AppColors.muted)
        .textAlign(TextAlign.End)
        .padding({ right: 8 })
        .backgroundColor(this.isRowSelected(row.sourceIndex) ? AppColors.select : Color.Transparent)
        .onClick((): void => this.toggleRow(row.sourceIndex))
      ForEach(row.values, (value: SqlValue, columnIndex: number) => {
        Text(formatSqlValuePreview(value))
          .width(this.columnWidth(columnIndex))
          .height(this.gridRowHeight())
          .fontSize(AppFonts.sm)
          .fontColor(value === null ? AppColors.muted : AppColors.text)
          .fontStyle(value === null ? FontStyle.Italic : FontStyle.Normal)
          .backgroundColor(this.isCellSelected(viewIndex, columnIndex) ?
            AppColors.select : Color.Transparent)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .padding({ left: 8, right: 8 })
          .onClick((event: ClickEvent): void => {
            this.selectCell(viewIndex, row.sourceIndex, columnIndex, this.clickExtendsRange(event));
          })
      }, (value: SqlValue, columnIndex: number): string => String(columnIndex))
    }
    .width(this.gridWidth())
    .height(this.gridRowHeight())
    .backgroundColor(Color.Transparent)
    .border({ width: { bottom: 1 }, color: AppColors.border })
  }

  @Builder
  cellDetail() {
    Column() {
      Row({ space: 8 }) {
        Text(this.cellDetailTitle())
          .fontSize(AppFonts.xs)
          .fontWeight(FontWeight.Bold)
          .fontColor(AppColors.text)
          .layoutWeight(1)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        if (this.hasMessage(this.detailCopyStatus)) {
          Text(this.detailCopyStatus)
            .fontSize(AppFonts.xs)
            .fontColor(this.noticeMatches(this.detailCopyStatus, $r('app.string.copy_failed')) ? AppColors.err : AppColors.muted)
        }
        Button($r('app.string.copy'))
          .height(44)
          .fontSize(AppFonts.xs)
          .fontColor(AppColors.text)
          .backgroundColor(AppColors.panel2)
          .accessibilityText($r('app.string.copy_full_cell'))
          .onClick((): void => this.copyCellDetail())
        Button('×')
          .width(44)
          .height(44)
          .fontSize(AppFonts.xs)
          .fontColor(AppColors.muted)
          .backgroundColor(Color.Transparent)
          .accessibilityText($r('app.string.close_cell_detail'))
          .bindTips($r('app.string.close_cell_detail'))
          .onClick((): void => this.clearCellDetail())
      }
      .width('100%')
      .height(52)
      .padding({ left: 10, right: 8 })

      Scroll() {
        Text(formatSqlValue(this.cellDetailValue()))
          .width('100%')
          .fontSize(AppFonts.sm)
          .fontColor(this.cellDetailValue() === null ? AppColors.muted : AppColors.text)
          .fontStyle(this.cellDetailValue() === null ? FontStyle.Italic : FontStyle.Normal)
          .padding({ left: 10, right: 10, bottom: 8 })
      }
      .layoutWeight(1)
      .width('100%')
      .align(Alignment.TopStart)
    }
    .width('100%')
    .height(122)
    .backgroundColor(AppColors.panel2)
    .border({ width: { top: 1 }, color: AppColors.border })
  }

  @Builder
  messagesContent() {
    Column() {
      if (this.hasMessage(this.messageActionStatus)) {
        Text(this.messageActionStatus)
          .width('100%')
          .height(24)
          .padding({ left: 10, right: 10 })
          .fontSize(AppFonts.xs)
          .fontColor(this.noticeMatches(this.messageActionStatus, $r('app.string.source_range_stale')) ? AppColors.warn : AppColors.muted)
      }
      if (this.messageRows().length === 0) {
        Column() {
          Text($r('app.string.no_messages'))
            .fontSize(AppFonts.sm)
            .fontColor(AppColors.muted)
        }
        .layoutWeight(1)
        .justifyContent(FlexAlign.Center)
      } else {
        List({ space: 0 }) {
          ForEach(this.messageRows(), (row: QueryMessageRow) => {
            ListItem() {
              Column({ space: 4 }) {
                Row({ space: 8 }) {
                  Text(this.messageTitle(row.message))
                    .fontSize(AppFonts.sm)
                    .fontWeight(FontWeight.Bold)
                    .fontColor(AppColors.text)
                    .layoutWeight(1)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                  if (this.messageTimestamp(row.message.timestampMs).length > 0) {
                    Text(this.messageTimestamp(row.message.timestampMs))
                      .fontSize(AppFonts.xs)
                      .fontColor(AppColors.muted)
                  }
                  Text(this.messageStateLabel(row.message))
                    .fontSize(AppFonts.xs)
                    .fontColor(this.messageStateColor(row.message))
                  Button($r('app.string.reveal'))
                    .height(44)
                    .fontSize(AppFonts.xs)
                    .fontColor(AppColors.accent)
                    .backgroundColor(Color.Transparent)
                    .enabled(row.message.sourceTo > row.message.sourceFrom)
                    .accessibilityText($r('app.string.reveal_statement_source'))
                    .onClick((): void => this.revealMessage(row.message))
                }
                Text(this.messageSummary(row.message))
                  .width('100%')
                  .fontSize(AppFonts.xs)
                  .fontColor(AppColors.muted)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                if (this.messageError(row.message).length > 0) {
                  Text(this.messageError(row.message))
                    .width('100%')
                    .fontSize(AppFonts.xs)
                    .fontColor(AppColors.err)
                    .maxLines(2)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                }
              }
              .width('100%')
              .padding({ left: 10, right: 8, top: 7, bottom: 7 })
              .border({ width: { bottom: 1 }, color: AppColors.border })
            }
          }, (row: QueryMessageRow): string => row.key)
        }
        .layoutWeight(1)
        .width('100%')
        .scrollBar(BarState.Auto)
      }
    }
    .layoutWeight(1)
    .width('100%')
  }

  @Builder
  historyContent() {
    Column() {
      Row({ space: 8 }) {
        TextInput({ placeholder: $r('app.string.history_search_placeholder'), text: this.historySearchText })
          .height(44)
          .layoutWeight(1)
          .fontSize(AppFonts.sm)
          .accessibilityText($r('app.string.search_query_history'))
          .onChange((value: string): void => {
            this.historySearchText = value;
            this.historyActionStatus = '';
          })
        Text(this.filteredHistory().length + ' / ' + this.historyEntries.length)
          .fontSize(AppFonts.xs)
          .fontColor(AppColors.muted)
        Button($r('app.string.clear'))
          .height(44)
          .fontSize(AppFonts.xs)
          .enabled(this.historyEntries.length > 0)
          .fontColor(AppColors.err)
          .backgroundColor(AppColors.panel2)
          .accessibilityText($r('app.string.clear_query_history'))
          .onClick((): void => this.confirmClearHistory())
      }
      .width('100%')
      .height(52)
      .padding({ left: 8, right: 8 })
      .border({ width: { bottom: 1 }, color: AppColors.border })

      Scroll() {
        Row({ space: 8 }) {
          Toggle({ type: ToggleType.Switch, isOn: this.historyEnabled })
            .accessibilityText($r('app.string.record_query_history'))
            .onChange((enabled: boolean): void => this.changeHistoryEnabled(enabled))
          Text($r('app.string.record_history'))
            .fontSize(AppFonts.xs)
            .fontColor(AppColors.text)
            .accessibilityLevel('no')
          Select(this.historyAgeOptions)
          .selected(historyAgeOptionIndex(this.historyMaxAgeDays))
          .value(this.historyAgeOptions[historyAgeOptionIndex(this.historyMaxAgeDays)].value)
          .font({ size: AppFonts.xs })
          .width(88)
          .height(44)
          .accessibilityText($r('app.string.history_age_limit'))
          .onSelect((index: number, value: string): void => {
            this.changeHistoryLimits(this.historyAgeValues[index], this.historyMaxEntries,
              this.historyMaxBytesMiB);
          })
          Select(this.historyEntryOptions)
          .selected(historyEntryOptionIndex(this.historyMaxEntries))
          .value(this.historyEntryOptions[historyEntryOptionIndex(this.historyMaxEntries)].value)
          .font({ size: AppFonts.xs })
          .width(104)
          .height(44)
          .accessibilityText($r('app.string.history_entry_limit'))
          .onSelect((index: number, value: string): void => {
            this.changeHistoryLimits(this.historyMaxAgeDays, this.historyEntryValues[index],
              this.historyMaxBytesMiB);
          })
          Select(this.historySizeOptions)
          .selected(historySizeOptionIndex(this.historyMaxBytesMiB))
          .value(this.historySizeOptions[historySizeOptionIndex(this.historyMaxBytesMiB)].value)
          .font({ size: AppFonts.xs })
          .width(76)
          .height(44)
          .accessibilityText($r('app.string.history_storage_limit'))
          .onSelect((index: number, value: string): void => {
            this.changeHistoryLimits(this.historyMaxAgeDays, this.historyMaxEntries,
              this.historySizeValues[index]);
          })
        }
        .height(52)
        .padding({ left: 8, right: 8 })
      }
      .width('100%')
      .height(52)
      .scrollable(ScrollDirection.Horizontal)
      .scrollBar(BarState.Off)
      .border({ width: { bottom: 1 }, color: AppColors.border })

      if (this.historyStorageFailed || this.hasMessage(this.historyActionStatus)) {
        Text(this.historyStorageFailed ?
          $r('app.string.history_memory_only') : this.historyActionStatus)
          .width('100%')
          .height(24)
          .padding({ left: 10, right: 10 })
          .fontSize(AppFonts.xs)
          .fontColor(this.historyStorageFailed || this.historyNoticeFailed() ?
            AppColors.err : AppColors.muted)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }

      if (this.filteredHistory().length === 0) {
        Column() {
          Text(this.historyEntries.length === 0 ? $r('app.string.no_query_history') : $r('app.string.no_matching_history'))
            .fontSize(AppFonts.sm)
            .fontColor(AppColors.muted)
        }
        .layoutWeight(1)
        .justifyContent(FlexAlign.Center)
      } else {
        List({ space: 0 }) {
          ForEach(this.filteredHistory(), (entry: QueryHistoryEntry) => {
            ListItem() {
              Column({ space: 3 }) {
                Row({ space: 8 }) {
                  Text(this.historyTimestamp(entry.timestampMs))
                    .fontSize(AppFonts.xs)
                    .fontColor(AppColors.muted)
                  Text(entry.profileName + (entry.schema.length > 0 ? ' / ' + entry.schema : ''))
                    .fontSize(AppFonts.xs)
                    .fontColor(AppColors.text)
                    .layoutWeight(1)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                  Text(this.historyOutcomeLabel(entry))
                    .fontSize(AppFonts.xs)
                    .fontColor(this.historyOutcomeColor(entry))
                }
                Row({ space: 8 }) {
                  Text(entry.sql.replace(/\s+/g, ' '))
                    .fontSize(AppFonts.sm)
                    .fontColor(AppColors.text)
                    .layoutWeight(1)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                  Button($r('app.string.open'))
                    .width(48)
                    .height(44)
                    .fontSize(AppFonts.xs)
                    .fontColor(AppColors.accent)
                    .backgroundColor(Color.Transparent)
                    .accessibilityText($r('app.string.open_history_sql'))
                    .onClick((): void => this.openHistory(entry))
                  Button($r('app.string.run'))
                    .width(44)
                    .height(44)
                    .fontSize(AppFonts.xs)
                    .fontColor(AppColors.accent)
                    .backgroundColor(Color.Transparent)
                    .accessibilityText($r('app.string.run_history_sql'))
                    .onClick((): void => this.runHistory(entry))
                  Button($r('app.string.copy_sql'))
                    .width(72)
                    .height(44)
                    .fontSize(AppFonts.xs)
                    .fontColor(AppColors.accent)
                    .backgroundColor(Color.Transparent)
                    .accessibilityText($r('app.string.copy_history_sql'))
                    .onClick((): void => this.copyHistorySql(entry))
                }
              }
              .width('100%')
              .height(76)
              .padding({ left: 10, right: 8, top: 5, bottom: 5 })
              .border({ width: { bottom: 1 }, color: AppColors.border })
            }
          }, (entry: QueryHistoryEntry): string => entry.id)
        }
        .layoutWeight(1)
        .width('100%')
        .scrollBar(BarState.Auto)
      }
    }
    .layoutWeight(1)
    .width('100%')
  }

  build() {
    Column() {
      Scroll() {
        Row({ space: 2 }) {
          Button({ type: ButtonType.Normal }) {
            Row({ space: 5 }) {
              Text($r('app.string.results'))
                .fontSize(AppFonts.sm)
                .fontWeight(FontWeight.Bold)
              Text(String(this.selectedResult() === null ? 0 : this.selectedResult()!.loadedRowCount))
                .fontSize(9)
                .fontColor(AppColors.muted)
                .padding({ left: 6, right: 6, top: 1, bottom: 1 })
                .borderRadius(10)
                .backgroundColor(AppColors.panel2)
            }
          }
          .height(44)
          .padding({ left: 10, right: 10 })
          .fontColor(this.selectedPane === 'results' ? AppColors.accent : AppColors.muted)
          .backgroundColor(Color.Transparent)
          .border({ width: { bottom: 2 }, color: this.selectedPane === 'results' ?
            AppColors.accent : Color.Transparent })
          .accessibilityText($r('app.string.show_query_results'))
          .accessibilityDescription(this.selectedPane === 'results' ? $r('app.string.selected_lower_pane') : $r('app.string.show_results_pane'))
          .onClick((): void => { this.selectedPane = 'results'; })
          Button({ type: ButtonType.Normal }) {
            Row({ space: 5 }) {
              Text($r('app.string.messages'))
                .fontSize(AppFonts.sm)
                .fontWeight(FontWeight.Bold)
              Text(String(this.messages().length))
                .fontSize(9)
                .fontColor(AppColors.muted)
                .padding({ left: 6, right: 6, top: 1, bottom: 1 })
                .borderRadius(10)
                .backgroundColor(AppColors.panel2)
            }
          }
          .height(44)
          .padding({ left: 10, right: 10 })
          .fontColor(this.selectedPane === 'messages' ? AppColors.accent : AppColors.muted)
          .backgroundColor(Color.Transparent)
          .border({ width: { bottom: 2 }, color: this.selectedPane === 'messages' ?
            AppColors.accent : Color.Transparent })
          .accessibilityText($r('app.string.show_messages_count', this.messages().length))
          .accessibilityDescription(this.selectedPane === 'messages' ? $r('app.string.selected_lower_pane') : $r('app.string.show_messages_pane'))
          .onClick((): void => { this.selectedPane = 'messages'; })
          Button({ type: ButtonType.Normal }) {
            Row({ space: 5 }) {
              Text($r('app.string.history'))
                .fontSize(AppFonts.sm)
                .fontWeight(FontWeight.Bold)
              Text(String(this.historyEntries.length))
                .fontSize(9)
                .fontColor(AppColors.muted)
                .padding({ left: 6, right: 6, top: 1, bottom: 1 })
                .borderRadius(10)
                .backgroundColor(AppColors.panel2)
            }
          }
          .height(44)
          .padding({ left: 10, right: 10 })
          .fontColor(this.selectedPane === 'history' ? AppColors.accent : AppColors.muted)
          .backgroundColor(Color.Transparent)
          .border({ width: { bottom: 2 }, color: this.selectedPane === 'history' ?
            AppColors.accent : Color.Transparent })
          .accessibilityText($r('app.string.show_history_count', this.historyEntries.length))
          .accessibilityDescription(this.selectedPane === 'history' ? $r('app.string.selected_lower_pane') : $r('app.string.show_history_pane'))
          .onClick((): void => { this.selectedPane = 'history'; })
          Blank()
          if (this.selectedPane === 'results' && this.selectedRun() !== null) {
            Button({ type: ButtonType.Normal }) {
              SymbolGlyph(this.selectedRun()!.pinned ?
                $r('sys.symbol.pin_fill') : $r('sys.symbol.pin'))
                .fontSize(ACTION_SYMBOL_SIZE)
                .fontColor([this.selectedRun()!.pinned ? AppColors.accent : AppColors.text])
            }
            .width(44)
            .height(44)
            .padding(0)
            .backgroundColor(Color.Transparent)
            .accessibilityText(this.selectedRun()!.pinned ? $r('app.string.unpin_selected_run') : $r('app.string.pin_selected_run'))
            .bindTips(this.selectedRun()!.pinned ? $r('app.string.unpin_result') : $r('app.string.pin_result'))
            .onClick((): void => this.onTogglePin(this.selectedRun()!.runId))
          }
          if (this.selectedPane === 'results') {
            Button('☰')
              .width(44)
              .height(44)
              .padding(0)
              .fontSize(ACTION_ICON_SIZE)
              .fontWeight(ACTION_ICON_WEIGHT)
              .enabled(this.cellDetailAvailable())
              .fontColor(this.showCellDetail ? AppColors.accent : AppColors.text)
              .backgroundColor(Color.Transparent)
              .accessibilityText(this.showCellDetail ? $r('app.string.hide_selected_detail') : $r('app.string.inspect_selected_value'))
              .bindTips(this.showCellDetail ? $r('app.string.hide_value_detail') : $r('app.string.inspect_selected_value'))
              .onClick((): void => { this.showCellDetail = !this.showCellDetail; })
            Select(this.resultLimitOptions)
              .selected(this.resultLimitIndex)
              .value(this.resultLimitOptions[this.resultLimitIndex].value)
              // Fits the longest label ($r('app.string.rows_50000')) plus the dropdown arrow; 104 truncated it.
              .width(140)
              .height(44)
              .font({ size: AppFonts.xs })
              .enabled(this.resultLimitEnabled)
              .accessibilityText($r('app.string.maximum_rows_accessibility'))
              .onSelect((index: number, value: string): void => this.onResultLimitChanged(index))
            Button('⧉')
              .width(44)
              .height(44)
              .padding(0)
              .fontSize(ACTION_ICON_SIZE)
              .fontWeight(ACTION_ICON_WEIGHT)
              .enabled(this.selectedResult() !== null && this.selectedResult()!.hasRows &&
                !this.selectedResult()!.released)
              .fontColor(AppColors.text)
              .backgroundColor(Color.Transparent)
              .accessibilityText(this.copyButtonLabel())
              .bindTips(this.copyButtonLabel())
              .onClick((): void => this.copyRows())
            Button('⇩')
              .width(44)
              .height(44)
              .padding(0)
              .fontSize(ACTION_ICON_SIZE)
              .fontWeight(ACTION_ICON_WEIGHT)
              .enabled(this.selectedResult() !== null && this.selectedResult()!.hasRows &&
                !this.selectedResult()!.released)
              .fontColor(this.showExportOptions ? AppColors.accent : AppColors.text)
              .backgroundColor(Color.Transparent)
              .accessibilityText(this.showExportOptions ? $r('app.string.hide_export_options') : $r('app.string.export_loaded_rows'))
              .bindTips(this.showExportOptions ? $r('app.string.hide_export_options') : $r('app.string.export_loaded_rows'))
              .onClick((): void => { this.showExportOptions = !this.showExportOptions; })
          }
          if (!this.primaryPaneMode) {
            Button(this.lowerPaneMode === 'collapsed' ? '⌃' : '⌄')
            .width(44)
            .height(44)
            .padding(0)
            .fontSize(ACTION_ICON_SIZE)
            .fontWeight(ACTION_ICON_WEIGHT)
            .fontColor(AppColors.text)
            .backgroundColor(Color.Transparent)
            .accessibilityText(this.lowerPaneMode === 'collapsed' ? $r('app.string.show_lower_pane') : $r('app.string.hide_lower_pane'))
            .bindTips(this.lowerPaneMode === 'collapsed' ? $r('app.string.show_lower_pane') : $r('app.string.hide_lower_pane'))
            .onClick((): void => this.toggleCollapsed())
            Button({ type: ButtonType.Normal }) {
              SymbolGlyph(this.lowerPaneMode === 'maximized' ?
                $r('sys.symbol.arrow_down_right_and_arrow_up_left') :
                $r('sys.symbol.arrow_up_left_and_arrow_down_right'))
                .fontSize(ACTION_SYMBOL_SIZE)
                .fontColor([AppColors.text])
            }
            .width(44)
            .height(44)
            .padding(0)
            .backgroundColor(Color.Transparent)
            .accessibilityText(this.lowerPaneMode === 'maximized' ?
              $r('app.string.restore_lower_pane_size') : $r('app.string.maximize_lower_pane'))
            .bindTips(this.lowerPaneMode === 'maximized' ? $r('app.string.restore_lower_pane') : $r('app.string.maximize_lower_pane'))
            .onClick((): void => this.toggleMaximized())
          }
        }
        .width('100%')
        .height(52)
        .padding({ left: 12, right: 8 })
      }
      .width('100%')
      .height(52)
      .scrollable(ScrollDirection.Horizontal)
      .scrollBar(BarState.Off)
      .backgroundColor(AppColors.panel2)
      .border({ width: { top: 1, bottom: 1 }, color: AppColors.border })

      if (this.primaryPaneMode || this.lowerPaneMode !== 'collapsed') {
        if (this.contentMode() === ResultPaneContentMode.Pressure) {
          this.retentionPressureContent()
        } else if (this.contentMode() === ResultPaneContentMode.History) {
          this.historyContent()
        } else if (this.contentMode() === ResultPaneContentMode.Messages) {
          this.messagesContent()
        } else {
      if (this.resultTabs().length > 0 && !this.retentionBlocked) {
        // Tabs scroll on the left; filter and its toggles stay pinned right, as in the mockup.
        Row({ space: 8 }) {
        List({ space: 4 }) {
          ForEach(this.resultTabs(), (result: ResultSetState) => {
            ListItem() {
              Row({ space: 0 }) {
                Button(this.resultTabLabel(result))
                  .layoutWeight(1)
                  .height(44)
                  .padding({ left: 10, right: 2 })
                  .fontSize(AppFonts.xs)
                  .fontColor(this.selectedResult()!.resultSetId === result.resultSetId ?
                    AppColors.panel : AppColors.text)
                  .backgroundColor(Color.Transparent)
                  .accessibilityText($r('app.string.show_named', this.resultTabLabel(result)))
                  .onClick((): void => this.selectResult(result.resultSetId))
                Button('×')
                  .width(44)
                  .height(44)
                  .padding(0)
                  .fontSize(ACTION_ICON_SIZE)
                  .fontWeight(ACTION_ICON_WEIGHT)
                  .fontColor(this.selectedResult()!.resultSetId === result.resultSetId ?
                    AppColors.panel : AppColors.text)
                  .backgroundColor(Color.Transparent)
                  .enabled(this.currentStore().canCloseResult(result.resultSetId))
                  .accessibilityText($r('app.string.close_named', this.resultTabLabel(result)))
                  .bindTips($r('app.string.close_result'))
                  .onClick((): void => this.closeResult(result.resultSetId))
              }
              // One background/radius on the wrapper so the label and × read as a single
              // browser-style tab instead of two abutting boxes.
              .width(this.resultTabWidth())
              .height(44)
              .backgroundColor(this.selectedResult()!.resultSetId === result.resultSetId ?
                AppColors.accent : AppColors.panel2)
              .borderRadius(6)
              .border({ width: 1, color: this.selectedResult()!.resultSetId === result.resultSetId ?
                AppColors.accent : AppColors.border })
            }
          }, (result: ResultSetState): string => result.resultSetId)
        }
        .layoutWeight(1)
        .height(52)
        .padding({ left: 8, right: 0, top: 3, bottom: 3 })
        .listDirection(Axis.Horizontal)
        .scrollBar(BarState.Off)

        if (this.filterControlsAvailable()) {
          Text(this.hasMessage(this.copyStatus) ? this.copyStatus :
            this.resultViewRows().length + ' / ' + this.selectedResult()!.rows.length)
            .fontSize(AppFonts.xs)
            .fontColor(this.noticeMatches(this.copyStatus, $r('app.string.copy_failed')) ? AppColors.err : AppColors.muted)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .constraintSize({ maxWidth: 160 })
            .accessibilityText(this.hasMessage(this.copyStatus) ? this.text(this.copyStatus) :
              this.text($r('app.string.rows_visible'), this.resultViewRows().length,
                this.selectedResult()!.rows.length))
          TextInput({ placeholder: $r('app.string.filter_rows'), text: this.filterText })
            .width(170)
            .height(44)
            .fontSize(AppFonts.sm)
            .accessibilityText($r('app.string.filter_loaded_rows'))
            .onChange((value: string): void => {
              this.filterText = value;
              this.copyStatus = '';
              this.clearCellDetail();
              this.clearCellRange();
              this.cachedViewKey = '';
              this.refreshGridRows();
            })
          Button({ type: ButtonType.Normal }) {
            SymbolGlyph($r('sys.symbol.crop'))
              .fontSize(ACTION_SYMBOL_SIZE)
              .fontColor([this.rangeMode ? AppColors.onAccent : AppColors.text])
          }
          .width(44)
          .height(44)
          .padding(0)
          .backgroundColor(this.rangeMode ? AppColors.accent : Color.Transparent)
          .borderRadius(6)
          .accessibilityText(this.rangeMode ? $r('app.string.range_selection_on') : $r('app.string.range_selection_off'))
          .bindTips(this.rangeMode ? $r('app.string.cell_range_on') : $r('app.string.select_cell_range'))
          .onClick((): void => this.toggleRangeMode())
          Button({ type: ButtonType.Normal }) {
            SymbolGlyph($r('sys.symbol.text_arrow_up_and_down'))
              .fontSize(ACTION_SYMBOL_SIZE)
              .fontColor([this.compactDensity ? AppColors.text : AppColors.onAccent])
          }
          .width(44)
          .height(44)
          .padding(0)
          .backgroundColor(this.compactDensity ? Color.Transparent : AppColors.accent)
          .borderRadius(6)
          .accessibilityText(this.compactDensity ? $r('app.string.row_density_compact') :
            $r('app.string.row_density_comfortable'))
          .bindTips(this.compactDensity ? $r('app.string.comfortable_rows') : $r('app.string.compact_rows'))
          .onClick((): void => { this.compactDensity = !this.compactDensity; })
        }
        }
        .width('100%')
        .height(52)
        .padding({ right: 8 })
      }

      if (!this.retentionBlocked && this.showExportOptions && this.selectedResult() !== null) {
        Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Center }) {
          Select(this.exportFormatOptions)
            .selected(this.exportFormatIndex)
            .value(this.exportFormatOptions[this.exportFormatIndex].value)
            .width(76)
            .height(44)
            .font({ size: AppFonts.xs })
            .accessibilityText($r('app.string.export_format'))
            .margin({ right: 6, bottom: 4 })
            .onSelect((index: number, value: string): void => { this.exportFormatIndex = index; })
          if (this.exportFormatIndex === 0) {
            Row({ space: 4 }) {
              Toggle({ type: ToggleType.Checkbox, isOn: this.exportIncludeHeaders })
                .accessibilityText($r('app.string.include_column_headers'))
                .onChange((enabled: boolean): void => { this.exportIncludeHeaders = enabled; })
              Text($r('app.string.headers')).fontSize(AppFonts.xs).fontColor(AppColors.text).accessibilityLevel('no')
            }
            .height(44)
            .margin({ right: 8, bottom: 4 })
            Select(this.exportDelimiterOptions)
              .selected(this.exportDelimiterIndex)
              .value(this.exportDelimiterOptions[this.exportDelimiterIndex].value)
              .width(92)
              .height(44)
              .font({ size: AppFonts.xs })
              .accessibilityText($r('app.string.csv_delimiter'))
              .margin({ right: 6, bottom: 4 })
              .onSelect((index: number, value: string): void => { this.exportDelimiterIndex = index; })
            Select(this.exportQuoteOptions)
              .selected(this.exportQuoteIndex)
              .value(this.exportQuoteOptions[this.exportQuoteIndex].value)
              .width(108)
              .height(44)
              .font({ size: AppFonts.xs })
              .accessibilityText($r('app.string.csv_quote'))
              .margin({ right: 6, bottom: 4 })
              .onSelect((index: number, value: string): void => { this.exportQuoteIndex = index; })
            Select(this.exportLineEndingOptions)
              .selected(this.exportLineEndingIndex)
              .value(this.exportLineEndingOptions[this.exportLineEndingIndex].value)
              .width(72)
              .height(44)
              .font({ size: AppFonts.xs })
              .accessibilityText($r('app.string.csv_line_ending'))
              .margin({ right: 6, bottom: 4 })
              .onSelect((index: number, value: string): void => { this.exportLineEndingIndex = index; })
            Select(this.exportNullOptions)
              .selected(this.exportNullIndex)
              .value(this.exportNullOptions[this.exportNullIndex].value)
              .width(72)
              .height(44)
              .font({ size: AppFonts.xs })
              .accessibilityText($r('app.string.csv_null'))
              .margin({ right: 6, bottom: 4 })
              .onSelect((index: number, value: string): void => { this.exportNullIndex = index; })
          }
          Button($r('app.string.save_loaded'))
            .height(44)
            .fontSize(AppFonts.xs)
            .fontColor(AppColors.onAccent)
            .backgroundColor(AppColors.accent)
            .accessibilityText($r('app.string.save_loaded_rows'))
            .margin({ bottom: 4 })
            .onClick((): void => this.requestExport())
        }
        .width('100%')
        .height(104)
        .padding({ left: 8, right: 8, top: 4 })
        .backgroundColor(AppColors.panel2)
        .border({ width: { bottom: 1 }, color: AppColors.border })
      }

      if (this.selectedResult() === null) {
        Column() {
          Text(this.noResultMessage())
            .fontSize(AppFonts.sm)
            .fontColor(this.noResultState() === QueryExecutionState.Failed ||
              this.noResultState() === QueryExecutionState.UnknownOutcome ? AppColors.err :
              this.noResultState() === QueryExecutionState.Interrupted ? AppColors.warn : AppColors.muted)
        }
        .layoutWeight(1)
        .justifyContent(FlexAlign.Center)
      } else if (this.selectedResult()!.released) {
        Column() {
          Text(this.selectedResult()!.state === QueryExecutionState.Discarded ?
            $r('app.string.result_discarded_description') :
            $r('app.string.result_released_description'))
            .fontSize(AppFonts.sm)
            .fontColor(AppColors.muted)
        }
        .layoutWeight(1)
        .justifyContent(FlexAlign.Center)
      } else if (!this.selectedResult()!.hasRows) {
        Column() {
          Text(this.selectedResult()!.state === QueryExecutionState.Running ? $r('app.string.executing_statement') :
            $r('app.string.rows_affected', String(this.selectedResult()!.affectedRows)))
            .fontSize(AppFonts.sm)
            .fontColor(AppColors.muted)
        }
        .layoutWeight(1)
        .justifyContent(FlexAlign.Center)
      } else {
        Scroll(this.gridHorizontalScroller) {
          Column() {
            this.headerRow(this.selectedResult()!)
            List({ space: 0, scroller: this.gridListScroller }) {
              LazyForEach(this.rowDataSource, (row: ResultViewRow, viewIndex: number) => {
                ListItem() {
                  this.dataRow(row, viewIndex)
                }
              }, (row: ResultViewRow, viewIndex: number): string =>
                row.resultSetId + ':' + row.sourceIndex)
            }
            .layoutWeight(1)
            .width(this.gridWidth())
            .scrollBar(BarState.Auto)
            .cachedCount(12)
          }
          .width(this.gridWidth())
          .height('100%')
        }
        .layoutWeight(1)
        .width('100%')
        .scrollable(ScrollDirection.Horizontal)
        .scrollBar(BarState.Auto)
        .id(this.gridFocusId())
        .focusable(true)
        .focusOnTouch(true)
        .onKeyEvent((event: KeyEvent): boolean => this.handleGridKey(event))

        if (this.cellDetailAvailable() && this.showCellDetail) {
          this.cellDetail()
        }
        }
      }
      }
    }
    .width('100%')
    .backgroundColor(AppColors.panel)
  }
}