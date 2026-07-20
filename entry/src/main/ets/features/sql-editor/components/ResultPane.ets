import { ColumnDef } from '@arkdb/mysql';
import type { SqlValue } from '@arkdb/mysql';
import { ClipboardService } from '../../../infrastructure/clipboard/ClipboardService';
import { AppColors, AppFonts } from '../../../shared/theme/Tokens';
import { QueryHistoryEntry, QueryHistoryOutcome, searchQueryHistory } from '../model/QueryHistory';
import { historyAgeOptionIndex, historyEntryOptionIndex, historySizeOptionIndex,
  nextLowerPaneMode } from '../model/SqlEditorSettings';
import { QueryExecutionState, ResultSetState, RunResultState, StatementResultState } from '../model/QueryExecution';
import { ResultCsvOptions } from '../services/ResultExportModel';
import { buildResultView, formatSqlValue, formatSqlValuePreview, nextSortDirection,
  ResultSortDirection, ResultViewOptions, ResultViewRow, resultRowsToTsv } from
  '../services/ResultGridModel';
import { WorkspaceResultStore } from '../services/WorkspaceResultStore';

const PREVIEW_ROWS: number = 200;
const PREVIEW_COLUMNS: number = 6;
const MAX_COPY_ROWS: number = 10000;
const MAX_CLIPBOARD_CHARS: number = 8 * 1024 * 1024;

@Component
export struct ResultPane {
  @Prop revision: number;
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
  @State private selectedResultSetId: string = '';
  @State private selectedPane: string = 'results';
  @State private filterText: string = '';
  @State private historySearchText: string = '';
  @State private historyActionStatus: string = '';
  @State private sortColumn: number = -1;
  @State private sortDirection: ResultSortDirection = ResultSortDirection.None;
  @State private selectedSourceRows: number[] = [];
  @State private copyStatus: string = '';
  @State private detailSourceRow: number = -1;
  @State private detailColumn: number = -1;
  @State private detailCopyStatus: string = '';
  @State private showExportOptions: boolean = false;
  @State private exportFormatIndex: number = 0;
  @State private exportIncludeHeaders: boolean = true;
  @State private exportDelimiterIndex: number = 0;
  @State private exportQuoteIndex: number = 0;
  @State private exportLineEndingIndex: number = 0;
  @State private exportNullIndex: number = 0;
  @Prop store: WorkspaceResultStore = new WorkspaceResultStore();
  onReleaseOlder: () => void = (): void => {};
  onTogglePin: (runId: string) => void = (runId: string): void => {};
  onCloseResult: (resultSetId: string) => boolean = (resultSetId: string): boolean => false;
  onExportResult: (resultSetId: string, format: string, options: ResultCsvOptions) => void =
    (resultSetId: string, format: string, options: ResultCsvOptions): void => {};
  onOpenHistory: (entry: QueryHistoryEntry) => boolean = (entry: QueryHistoryEntry): boolean => false;
  onRunHistory: (entry: QueryHistoryEntry) => boolean = (entry: QueryHistoryEntry): boolean => false;
  onHistoryEnabledChanged: (enabled: boolean) => boolean = (enabled: boolean): boolean => false;
  onHistoryLimitsChanged: (maxAgeDays: number, maxEntries: number,
    maxBytesMiB: number) => boolean =
    (maxAgeDays: number, maxEntries: number, maxBytesMiB: number): boolean => false;
  onLowerPaneModeChanged: (lowerPaneMode: string) => void = (lowerPaneMode: string): void => {};
  onClearHistory: () => boolean = (): boolean => false;

  private cachedViewKey: string = '';
  private cachedViewRows: ResultViewRow[] = [];
  private historyAgeOptions: SelectOption[] = [
    { value: '7 days' }, { value: '30 days' }, { value: '90 days' }, { value: '1 year' }
  ];
  private historyAgeValues: number[] = [7, 30, 90, 365];
  private historyEntryOptions: SelectOption[] = [
    { value: '100 queries' }, { value: '500 queries' },
    { value: '1,000 queries' }, { value: '5,000 queries' }
  ];
  private historyEntryValues: number[] = [100, 500, 1000, 5000];
  private historySizeOptions: SelectOption[] = [
    { value: '1 MiB' }, { value: '5 MiB' }, { value: '10 MiB' }, { value: '16 MiB' }
  ];
  private historySizeValues: number[] = [1, 5, 10, 16];
  private exportFormatOptions: SelectOption[] = [{ value: 'CSV' }, { value: 'JSON' }];
  private exportDelimiterOptions: SelectOption[] = [
    { value: 'Comma' }, { value: 'Tab' }, { value: 'Semicolon' }
  ];
  private exportDelimiters: string[] = [',', '\t', ';'];
  private exportQuoteOptions: SelectOption[] = [{ value: 'Double quote' }, { value: 'Single quote' }];
  private exportQuotes: string[] = ['"', "'"];
  private exportLineEndingOptions: SelectOption[] = [{ value: 'CRLF' }, { value: 'LF' }];
  private exportLineEndings: string[] = ['\r\n', '\n'];
  private exportNullOptions: SelectOption[] = [{ value: 'NULL' }, { value: 'Empty' }];
  private exportNullValues: string[] = ['NULL', ''];

  private onActiveTabChanged(): void {
    this.selectedResultSetId = '';
    this.filterText = '';
    this.sortColumn = -1;
    this.sortDirection = ResultSortDirection.None;
    this.selectedSourceRows = [];
    this.copyStatus = '';
    this.clearCellDetail();
    this.showExportOptions = false;
    this.cachedViewKey = '';
    this.cachedViewRows = [];
  }

  aboutToAppear(): void {
    if (this.activeRun() === null && this.historyEntries.length > 0) this.selectedPane = 'history';
  }

  private activeRun(): RunResultState | null {
    return this.store.activeRun();
  }

  private selectedResult(): ResultSetState | null {
    if (this.selectedResultSetId.length > 0) {
      const selected = this.store.resultById(this.selectedResultSetId);
      if (selected !== null) return selected;
    }
    const active = this.store.activeResult();
    if (active !== null) return active;
    const remaining = this.store.allResults();
    return remaining.length > 0 ? remaining[remaining.length - 1] : null;
  }

  private selectedRun(): RunResultState | null {
    const result = this.selectedResult();
    return result !== null ? this.store.runById(result.runId) : this.activeRun();
  }

  private resultTabs(): ResultSetState[] {
    return this.store.allResults();
  }

  private resultTabLabel(result: ResultSetState): string {
    let runNumber = 0;
    for (let index = 0; index < this.store.runs.length; index++) {
      if (this.store.runs[index].runId === result.runId) {
        runNumber = index + 1;
        break;
      }
    }
    return 'Run ' + runNumber + ' · Result ' + (result.statementOrdinal + 1) + '.' +
      (result.resultIndex + 1) + (result.released ? ' · released' : '');
  }

  private latestStatement(): StatementResultState | null {
    const run = this.activeRun();
    return run !== null && run.statements.length > 0 ? run.statements[run.statements.length - 1] : null;
  }

  private noResultMessage(): string {
    const statement = this.latestStatement();
    if (statement === null || statement.state === QueryExecutionState.Running) return 'Waiting for a result set';
    if (statement.state === QueryExecutionState.UnknownOutcome) return 'Statement outcome unknown after force disconnect';
    if (statement.state === QueryExecutionState.Cancelled) return 'Statement cancelled';
    if (statement.state === QueryExecutionState.TimedOut) return 'Statement timed out';
    if (statement.state === QueryExecutionState.Failed) {
      return statement.errorMessage.length > 0 ? statement.errorMessage : 'Statement failed';
    }
    return 'Statement completed without a result set';
  }

  private selectResult(resultSetId: string): void {
    this.selectedResultSetId = resultSetId;
    this.filterText = '';
    this.sortColumn = -1;
    this.sortDirection = ResultSortDirection.None;
    this.selectedSourceRows = [];
    this.copyStatus = '';
    this.clearCellDetail();
    this.cachedViewKey = '';
  }

  private closeResult(resultSetId: string): void {
    const selected = this.selectedResult();
    if (!this.onCloseResult(resultSetId)) {
      this.copyStatus = 'Result is still finalizing';
      return;
    }
    if (selected !== null && selected.resultSetId === resultSetId) this.selectedResultSetId = '';
    this.filterText = '';
    this.sortColumn = -1;
    this.sortDirection = ResultSortDirection.None;
    this.selectedSourceRows = [];
    this.copyStatus = '';
    this.clearCellDetail();
    this.showExportOptions = false;
    this.cachedViewKey = '';
    this.cachedViewRows = [];
  }

  private clearCellDetail(): void {
    this.detailSourceRow = -1;
    this.detailColumn = -1;
    this.detailCopyStatus = '';
  }

  private selectCell(sourceRow: number, column: number): void {
    this.detailSourceRow = sourceRow;
    this.detailColumn = column;
    this.detailCopyStatus = '';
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
    return column.name + ' · row ' + (this.detailSourceRow + 1) +
      (column.nativeTypeName.length > 0 ? ' · ' + column.nativeTypeName : '');
  }

  private copyCellDetail(): void {
    if (!this.cellDetailAvailable()) return;
    ClipboardService.copyText(formatSqlValue(this.cellDetailValue())).then(
      (): void => { this.detailCopyStatus = 'Value copied'; },
      (error: Object): void => { this.detailCopyStatus = 'Copy failed'; }
    );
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
      !this.store.canCloseResult(result.resultSetId)) {
      this.copyStatus = 'Wait for a completed result with loaded rows';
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
      title: 'Export loaded rows',
      message: 'This result is truncated. Export only the ' + result.loadedRowCount +
        ' loaded rows out of ' + result.rowCount + '?',
      autoCancel: true,
      alignment: DialogAlignment.Center,
      primaryButton: {
        value: 'Cancel',
        action: (): void => {}
      },
      secondaryButton: {
        value: 'Export loaded',
        action: exportAction
      }
    });
  }

  private isCellSelected(sourceRow: number, column: number): boolean {
    return this.detailSourceRow === sourceRow && this.detailColumn === column;
  }

  private resultViewRows(): ResultViewRow[] {
    const result = this.selectedResult();
    if (result === null) return [];
    const key = this.revision + '|' + result.resultSetId + '|' + this.filterText + '|' +
      this.sortColumn + '|' + String(this.sortDirection);
    if (key !== this.cachedViewKey) {
      const options = new ResultViewOptions();
      options.filterText = this.filterText;
      options.sortColumn = this.sortColumn;
      options.sortDirection = this.sortDirection;
      this.cachedViewRows = buildResultView(result, options);
      this.cachedViewKey = key;
    }
    return this.cachedViewRows;
  }

  private previewRows(): ResultViewRow[] {
    return this.resultViewRows().slice(0, PREVIEW_ROWS);
  }

  private previewCells(row: ResultViewRow): SqlValue[] {
    return row.values.slice(0, PREVIEW_COLUMNS);
  }

  private cycleSort(columnIndex: number): void {
    const next = nextSortDirection(this.sortColumn, columnIndex, this.sortDirection);
    this.sortColumn = next === ResultSortDirection.None ? -1 : columnIndex;
    this.sortDirection = next;
    this.selectedSourceRows = [];
    this.cachedViewKey = '';
  }

  private sortIndicator(columnIndex: number): string {
    if (this.sortColumn !== columnIndex) return '';
    if (this.sortDirection === ResultSortDirection.Ascending) return ' ↑';
    if (this.sortDirection === ResultSortDirection.Descending) return ' ↓';
    return '';
  }

  private toggleRow(sourceIndex: number): void {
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
    const rows: ResultViewRow[] = [];
    if (this.selectedSourceRows.length > 0) {
      for (const row of visible) {
        if (this.isRowSelected(row.sourceIndex)) rows.push(row);
      }
    } else {
      if (visible.length > MAX_COPY_ROWS) {
        this.copyStatus = 'Select up to 10,000 loaded rows before copying';
        return;
      }
      for (const row of visible) rows.push(row);
    }
    if (rows.length === 0) {
      this.copyStatus = this.selectedSourceRows.length > 0 ?
        'No selected rows are visible' : 'No loaded rows to copy';
      return;
    }
    const selectedScope = this.selectedSourceRows.length > 0;
    const filteredScope = !selectedScope && this.filterText.trim().length > 0;
    const tsv = resultRowsToTsv(result, rows);
    if (tsv.length > MAX_CLIPBOARD_CHARS) {
      this.copyStatus = 'Copy exceeds 8 MiB; narrow the selection';
      return;
    }
    ClipboardService.copyText(tsv).then(
      (): void => {
        this.copyStatus = 'Copied ' + rows.length +
          (selectedScope ? ' selected' : filteredScope ? ' filtered' : '') + ' loaded rows';
      },
      (error: Object): void => {
        this.copyStatus = 'Copy failed';
      }
    );
  }

  private copyButtonLabel(): string {
    if (this.selectedSourceRows.length > 0) return 'Copy selected';
    return this.filterText.trim().length > 0 ? 'Copy filtered' : 'Copy loaded';
  }

  private resultLabel(result: ResultSetState): string {
    if (result.released) return 'Result data released';
    if (result.truncated) return result.loadedRowCount + ' rows · truncated (' + result.truncationReason + ')';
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
    return searchQueryHistory(this.historyEntries, this.historySearchText);
  }

  private copyHistorySql(entry: QueryHistoryEntry): void {
    ClipboardService.copyText(entry.sql).then(
      (): void => { this.historyActionStatus = 'SQL copied'; },
      (error: Object): void => { this.historyActionStatus = 'Copy failed'; }
    );
  }

  private openHistory(entry: QueryHistoryEntry): void {
    this.historyActionStatus = this.onOpenHistory(entry) ?
      'Opened in a new query' : 'History entry was not opened';
  }

  private runHistory(entry: QueryHistoryEntry): void {
    this.historyActionStatus = this.onRunHistory(entry) ?
      'Rerun started' : 'History entry was not run';
  }

  private changeHistoryEnabled(enabled: boolean): void {
    this.historyActionStatus = this.onHistoryEnabledChanged(enabled) ?
      (enabled ? 'History enabled' : 'History paused') : 'History setting save failed';
  }

  private changeHistoryLimits(maxAgeDays: number, maxEntries: number, maxBytesMiB: number): void {
    this.historyActionStatus = this.onHistoryLimitsChanged(maxAgeDays, maxEntries, maxBytesMiB) ?
      'History retention updated' : 'History setting save failed';
  }

  private toggleCollapsed(): void {
    this.onLowerPaneModeChanged(nextLowerPaneMode(this.lowerPaneMode, 'collapse'));
  }

  private toggleMaximized(): void {
    this.onLowerPaneModeChanged(nextLowerPaneMode(this.lowerPaneMode, 'maximize'));
  }

  private confirmClearHistory(): void {
    AlertDialog.show({
      title: 'Clear query history',
      message: 'Permanently remove all locally stored query history?',
      autoCancel: true,
      alignment: DialogAlignment.Center,
      primaryButton: {
        value: 'Cancel',
        action: (): void => {}
      },
      secondaryButton: {
        value: 'Clear',
        fontColor: AppColors.err,
        action: (): void => {
          this.historyActionStatus = this.onClearHistory() ? 'History cleared' : 'Clear failed';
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
      if (entry.loadedRowCount > 0) return entry.loadedRowCount + ' rows';
      return entry.affectedRows + ' affected';
    }
    if (entry.outcome === QueryHistoryOutcome.Cancelled) return 'Cancelled';
    if (entry.outcome === QueryHistoryOutcome.TimedOut) return 'Timed out';
    if (entry.outcome === QueryHistoryOutcome.UnknownOutcome) return 'Outcome unknown';
    if (entry.errorCode !== 0) {
      return String(entry.errorCode) + (entry.errorSqlState.length > 0 ? ' / ' + entry.errorSqlState : '');
    }
    return 'Failed';
  }

  private historyOutcomeColor(entry: QueryHistoryEntry): string {
    if (entry.outcome === QueryHistoryOutcome.Succeeded) return AppColors.ok;
    if (entry.outcome === QueryHistoryOutcome.Cancelled) return AppColors.muted;
    if (entry.outcome === QueryHistoryOutcome.TimedOut) return AppColors.warn;
    return AppColors.err;
  }

  @Builder
  headerRow(result: ResultSetState) {
    Row() {
      Text('#')
        .width(42)
        .fontSize(AppFonts.xs)
        .fontColor(AppColors.muted)
        .textAlign(TextAlign.End)
        .padding({ right: 8 })
      ForEach(result.columns.slice(0, PREVIEW_COLUMNS), (column: ColumnDef, columnIndex: number) => {
        Text(column.name + this.sortIndicator(columnIndex) +
          (column.nativeTypeName.length > 0 ? '  ' + column.nativeTypeName : ''))
          .width(150)
          .height(30)
          .fontSize(AppFonts.xs)
          .fontWeight(FontWeight.Bold)
          .fontColor(AppColors.text)
          .backgroundColor(Color.Transparent)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .padding({ left: 8, right: 8 })
          .onClick((): void => this.cycleSort(columnIndex))
      }, (column: ColumnDef, columnIndex: number): string => String(columnIndex))
    }
    .height(30)
    .backgroundColor(AppColors.panel2)
    .border({ width: { bottom: 1 }, color: AppColors.border })
  }

  @Builder
  dataRow(row: ResultViewRow) {
    Row() {
      Text(String(row.sourceIndex + 1))
        .width(42)
        .fontSize(AppFonts.xs)
        .fontColor(AppColors.muted)
        .textAlign(TextAlign.End)
        .padding({ right: 8 })
      ForEach(this.previewCells(row), (value: SqlValue, columnIndex: number) => {
        Text(formatSqlValuePreview(value))
          .width(150)
          .fontSize(AppFonts.sm)
          .fontColor(value === null ? AppColors.muted : AppColors.text)
          .fontStyle(value === null ? FontStyle.Italic : FontStyle.Normal)
          .backgroundColor(this.isCellSelected(row.sourceIndex, columnIndex) ?
            AppColors.select : Color.Transparent)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .padding({ left: 8, right: 8 })
          .onClick((): void => this.selectCell(row.sourceIndex, columnIndex))
      }, (value: SqlValue, columnIndex: number): string => String(columnIndex))
    }
    .height(28)
    .backgroundColor(this.isRowSelected(row.sourceIndex) ? AppColors.select : Color.Transparent)
    .border({ width: { bottom: 1 }, color: AppColors.border })
    .onClick((): void => this.toggleRow(row.sourceIndex))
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
        if (this.detailCopyStatus.length > 0) {
          Text(this.detailCopyStatus)
            .fontSize(AppFonts.xs)
            .fontColor(this.detailCopyStatus === 'Copy failed' ? AppColors.err : AppColors.muted)
        }
        Button('Copy')
          .height(28)
          .fontSize(AppFonts.xs)
          .fontColor(AppColors.text)
          .backgroundColor(AppColors.panel2)
          .onClick((): void => this.copyCellDetail())
        Button('×')
          .width(28)
          .height(28)
          .fontSize(AppFonts.xs)
          .fontColor(AppColors.muted)
          .backgroundColor(Color.Transparent)
          .onClick((): void => this.clearCellDetail())
      }
      .width('100%')
      .height(34)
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
    .height(104)
    .backgroundColor(AppColors.panel2)
    .border({ width: { top: 1 }, color: AppColors.border })
  }

  @Builder
  historyContent() {
    Column() {
      Row({ space: 8 }) {
        TextInput({ placeholder: 'Search SQL, profile, schema, or outcome', text: this.historySearchText })
          .height(30)
          .layoutWeight(1)
          .fontSize(AppFonts.sm)
          .onChange((value: string): void => {
            this.historySearchText = value;
            this.historyActionStatus = '';
          })
        Text(this.filteredHistory().length + ' / ' + this.historyEntries.length)
          .fontSize(AppFonts.xs)
          .fontColor(AppColors.muted)
        Button('Clear')
          .height(30)
          .fontSize(AppFonts.xs)
          .enabled(this.historyEntries.length > 0)
          .fontColor(AppColors.err)
          .backgroundColor(AppColors.panel2)
          .onClick((): void => this.confirmClearHistory())
      }
      .width('100%')
      .height(38)
      .padding({ left: 8, right: 8 })
      .border({ width: { bottom: 1 }, color: AppColors.border })

      Row({ space: 8 }) {
        Toggle({ type: ToggleType.Switch, isOn: this.historyEnabled })
          .onChange((enabled: boolean): void => this.changeHistoryEnabled(enabled))
        Text('Record history')
          .fontSize(AppFonts.xs)
          .fontColor(AppColors.text)
        Blank()
        Select(this.historyAgeOptions)
          .selected(historyAgeOptionIndex(this.historyMaxAgeDays))
          .value(this.historyAgeOptions[historyAgeOptionIndex(this.historyMaxAgeDays)].value)
          .font({ size: AppFonts.xs })
          .width(88)
          .onSelect((index: number, value: string): void => {
            this.changeHistoryLimits(this.historyAgeValues[index], this.historyMaxEntries,
              this.historyMaxBytesMiB);
          })
        Select(this.historyEntryOptions)
          .selected(historyEntryOptionIndex(this.historyMaxEntries))
          .value(this.historyEntryOptions[historyEntryOptionIndex(this.historyMaxEntries)].value)
          .font({ size: AppFonts.xs })
          .width(104)
          .onSelect((index: number, value: string): void => {
            this.changeHistoryLimits(this.historyMaxAgeDays, this.historyEntryValues[index],
              this.historyMaxBytesMiB);
          })
        Select(this.historySizeOptions)
          .selected(historySizeOptionIndex(this.historyMaxBytesMiB))
          .value(this.historySizeOptions[historySizeOptionIndex(this.historyMaxBytesMiB)].value)
          .font({ size: AppFonts.xs })
          .width(76)
          .onSelect((index: number, value: string): void => {
            this.changeHistoryLimits(this.historyMaxAgeDays, this.historyMaxEntries,
              this.historySizeValues[index]);
          })
      }
      .width('100%')
      .height(38)
      .padding({ left: 8, right: 8 })
      .border({ width: { bottom: 1 }, color: AppColors.border })

      if (this.historyStorageFailed || this.historyActionStatus.length > 0) {
        Text(this.historyStorageFailed ?
          'History is kept in memory but could not be saved locally' : this.historyActionStatus)
          .width('100%')
          .height(24)
          .padding({ left: 10, right: 10 })
          .fontSize(AppFonts.xs)
          .fontColor(this.historyStorageFailed || this.historyActionStatus.endsWith('failed') ?
            AppColors.err : AppColors.muted)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }

      if (this.filteredHistory().length === 0) {
        Column() {
          Text(this.historyEntries.length === 0 ? 'No query history yet' : 'No matching history')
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
                  Button('Open')
                    .width(48)
                    .height(26)
                    .fontSize(AppFonts.xs)
                    .fontColor(AppColors.accent)
                    .backgroundColor(Color.Transparent)
                    .onClick((): void => this.openHistory(entry))
                  Button('Run')
                    .width(44)
                    .height(26)
                    .fontSize(AppFonts.xs)
                    .fontColor(AppColors.accent)
                    .backgroundColor(Color.Transparent)
                    .onClick((): void => this.runHistory(entry))
                  Button('Copy SQL')
                    .width(72)
                    .height(26)
                    .fontSize(AppFonts.xs)
                    .fontColor(AppColors.accent)
                    .backgroundColor(Color.Transparent)
                    .onClick((): void => this.copyHistorySql(entry))
                }
              }
              .width('100%')
              .height(58)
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
      Row({ space: 8 }) {
        Button('Results')
          .height(30)
          .fontSize(AppFonts.sm)
          .fontWeight(FontWeight.Bold)
          .fontColor(this.selectedPane === 'results' ? AppColors.panel : AppColors.text)
          .backgroundColor(this.selectedPane === 'results' ? AppColors.accent : Color.Transparent)
          .onClick((): void => { this.selectedPane = 'results'; })
        Button('History ' + this.historyEntries.length)
          .height(30)
          .fontSize(AppFonts.sm)
          .fontWeight(FontWeight.Bold)
          .fontColor(this.selectedPane === 'history' ? AppColors.panel : AppColors.text)
          .backgroundColor(this.selectedPane === 'history' ? AppColors.accent : Color.Transparent)
          .onClick((): void => { this.selectedPane = 'history'; })
        if (this.selectedPane === 'results' && this.selectedResult() !== null) {
          Text(this.resultLabel(this.selectedResult()!))
            .fontSize(AppFonts.xs)
            .fontColor(AppColors.muted)
            .layoutWeight(1)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        } else {
          Blank()
        }
        if (this.selectedPane === 'results' && this.selectedRun() !== null) {
          Button(this.selectedRun()!.pinned ? 'Pinned' : 'Pin')
            .width(62)
            .height(30)
            .fontSize(15)
            .fontColor(this.selectedRun()!.pinned ? AppColors.accent : AppColors.muted)
            .backgroundColor(Color.Transparent)
            .onClick((): void => this.onTogglePin(this.selectedRun()!.runId))
        }
        if (!this.primaryPaneMode) {
          Button(this.lowerPaneMode === 'collapsed' ? 'Show' : 'Hide')
            .width(50)
            .height(30)
            .fontSize(AppFonts.xs)
            .fontColor(AppColors.muted)
            .backgroundColor(Color.Transparent)
            .onClick((): void => this.toggleCollapsed())
          Button(this.lowerPaneMode === 'maximized' ? 'Restore' : 'Max')
            .width(58)
            .height(30)
            .fontSize(AppFonts.xs)
            .fontColor(AppColors.muted)
            .backgroundColor(Color.Transparent)
            .onClick((): void => this.toggleMaximized())
        }
      }
      .width('100%')
      .height(38)
      .padding({ left: 12, right: 8 })
      .backgroundColor(AppColors.panel2)
      .border({ width: { top: 1, bottom: 1 }, color: AppColors.border })

      if (this.primaryPaneMode || this.lowerPaneMode !== 'collapsed') {
        if (this.selectedPane === 'history') {
          this.historyContent()
        } else {
      if (this.resultTabs().length > 0) {
        List({ space: 4 }) {
          ForEach(this.resultTabs(), (result: ResultSetState) => {
            ListItem() {
              Row({ space: 0 }) {
                Button(this.resultTabLabel(result))
                  .height(30)
                  .fontSize(AppFonts.xs)
                  .fontColor(this.selectedResult()!.resultSetId === result.resultSetId ?
                    AppColors.panel : AppColors.text)
                  .backgroundColor(this.selectedResult()!.resultSetId === result.resultSetId ?
                    AppColors.accent : AppColors.panel2)
                  .borderRadius({ topLeft: 6, bottomLeft: 6 })
                  .onClick((): void => this.selectResult(result.resultSetId))
                Button('×')
                  .width(28)
                  .height(30)
                  .fontSize(AppFonts.xs)
                  .fontColor(this.selectedResult()!.resultSetId === result.resultSetId ?
                    AppColors.panel : AppColors.muted)
                  .backgroundColor(this.selectedResult()!.resultSetId === result.resultSetId ?
                    AppColors.accent : AppColors.panel2)
                  .borderRadius({ topRight: 6, bottomRight: 6 })
                  .enabled(this.store.canCloseResult(result.resultSetId))
                  .onClick((): void => this.closeResult(result.resultSetId))
              }
              .height(30)
              .borderRadius(6)
              .border({ width: 1, color: this.selectedResult()!.resultSetId === result.resultSetId ?
                AppColors.accent : AppColors.border })
            }
          }, (result: ResultSetState): string => result.resultSetId)
        }
        .width('100%')
        .height(36)
        .padding({ left: 8, right: 8, top: 3, bottom: 3 })
        .listDirection(Axis.Horizontal)
        .scrollBar(BarState.Off)
      }

      if (this.selectedResult() !== null && this.selectedResult()!.hasRows && !this.selectedResult()!.released) {
        Row({ space: 8 }) {
          TextInput({ placeholder: 'Filter loaded rows', text: this.filterText })
            .width(190)
            .height(30)
            .fontSize(AppFonts.sm)
            .onChange((value: string): void => {
              this.filterText = value;
              this.copyStatus = '';
              this.clearCellDetail();
              this.cachedViewKey = '';
            })
          Text(this.resultViewRows().length + ' visible / ' + this.selectedResult()!.rows.length + ' loaded')
            .fontSize(AppFonts.xs)
            .fontColor(AppColors.muted)
          Blank()
          if (this.copyStatus.length > 0) {
            Text(this.copyStatus)
              .fontSize(AppFonts.xs)
              .fontColor(this.copyStatus === 'Copy failed' ? AppColors.err : AppColors.muted)
              .maxLines(1)
          }
          Button(this.copyButtonLabel())
            .height(30)
            .fontSize(AppFonts.xs)
            .fontColor(AppColors.text)
            .backgroundColor(AppColors.panel2)
            .onClick((): void => this.copyRows())
          Button('Export')
            .height(30)
            .fontSize(AppFonts.xs)
            .fontColor(this.showExportOptions ? AppColors.panel : AppColors.text)
            .backgroundColor(this.showExportOptions ? AppColors.accent : AppColors.panel2)
            .onClick((): void => { this.showExportOptions = !this.showExportOptions; })
        }
        .width('100%')
        .height(38)
        .padding({ left: 8, right: 8 })
        .border({ width: { bottom: 1 }, color: AppColors.border })
      }

      if (this.showExportOptions && this.selectedResult() !== null) {
        Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Center }) {
          Select(this.exportFormatOptions)
            .selected(this.exportFormatIndex)
            .value(this.exportFormatOptions[this.exportFormatIndex].value)
            .width(76)
            .height(30)
            .font({ size: AppFonts.xs })
            .margin({ right: 6, bottom: 4 })
            .onSelect((index: number, value: string): void => { this.exportFormatIndex = index; })
          if (this.exportFormatIndex === 0) {
            Row({ space: 4 }) {
              Toggle({ type: ToggleType.Checkbox, isOn: this.exportIncludeHeaders })
                .onChange((enabled: boolean): void => { this.exportIncludeHeaders = enabled; })
              Text('Headers').fontSize(AppFonts.xs).fontColor(AppColors.text)
            }
            .height(30)
            .margin({ right: 8, bottom: 4 })
            Select(this.exportDelimiterOptions)
              .selected(this.exportDelimiterIndex)
              .value(this.exportDelimiterOptions[this.exportDelimiterIndex].value)
              .width(92)
              .height(30)
              .font({ size: AppFonts.xs })
              .margin({ right: 6, bottom: 4 })
              .onSelect((index: number, value: string): void => { this.exportDelimiterIndex = index; })
            Select(this.exportQuoteOptions)
              .selected(this.exportQuoteIndex)
              .value(this.exportQuoteOptions[this.exportQuoteIndex].value)
              .width(108)
              .height(30)
              .font({ size: AppFonts.xs })
              .margin({ right: 6, bottom: 4 })
              .onSelect((index: number, value: string): void => { this.exportQuoteIndex = index; })
            Select(this.exportLineEndingOptions)
              .selected(this.exportLineEndingIndex)
              .value(this.exportLineEndingOptions[this.exportLineEndingIndex].value)
              .width(72)
              .height(30)
              .font({ size: AppFonts.xs })
              .margin({ right: 6, bottom: 4 })
              .onSelect((index: number, value: string): void => { this.exportLineEndingIndex = index; })
            Select(this.exportNullOptions)
              .selected(this.exportNullIndex)
              .value(this.exportNullOptions[this.exportNullIndex].value)
              .width(72)
              .height(30)
              .font({ size: AppFonts.xs })
              .margin({ right: 6, bottom: 4 })
              .onSelect((index: number, value: string): void => { this.exportNullIndex = index; })
          }
          Button('Save loaded')
            .height(30)
            .fontSize(AppFonts.xs)
            .fontColor(AppColors.panel)
            .backgroundColor(AppColors.accent)
            .margin({ bottom: 4 })
            .onClick((): void => this.requestExport())
        }
        .width('100%')
        .height(72)
        .padding({ left: 8, right: 8, top: 4 })
        .backgroundColor(AppColors.panel2)
        .border({ width: { bottom: 1 }, color: AppColors.border })
      }

      if (this.retentionBlocked) {
        Row({ space: 10 }) {
          Text('Workspace result memory is full. Release all older results, including pinned results, to continue.')
            .fontSize(AppFonts.sm)
            .fontColor(AppColors.warn)
            .layoutWeight(1)
          Button('Release all older')
            .height(32)
            .fontSize(AppFonts.sm)
            .fontColor(AppColors.panel)
            .backgroundColor(AppColors.warn)
            .onClick((): void => this.onReleaseOlder())
        }
        .width('100%')
        .height(44)
        .padding({ left: 12, right: 12 })
        .backgroundColor(AppColors.warnBg)
      }

      if (this.selectedResult() === null) {
        Column() {
          Text(this.noResultMessage())
            .fontSize(AppFonts.sm)
            .fontColor(this.latestStatement() !== null &&
              (this.latestStatement()!.state === QueryExecutionState.Failed ||
                this.latestStatement()!.state === QueryExecutionState.UnknownOutcome) ? AppColors.err : AppColors.muted)
        }
        .layoutWeight(1)
        .justifyContent(FlexAlign.Center)
      } else if (this.selectedResult()!.released) {
        Column() {
          Text('This result was released to free workspace memory.')
            .fontSize(AppFonts.sm)
            .fontColor(AppColors.muted)
        }
        .layoutWeight(1)
        .justifyContent(FlexAlign.Center)
      } else if (!this.selectedResult()!.hasRows) {
        Column() {
          Text(this.selectedResult()!.state === QueryExecutionState.Running ? 'Executing statement…' :
            this.selectedResult()!.affectedRows + ' rows affected')
            .fontSize(AppFonts.sm)
            .fontColor(AppColors.muted)
        }
        .layoutWeight(1)
        .justifyContent(FlexAlign.Center)
      } else {
        this.headerRow(this.selectedResult()!)
        List({ space: 0 }) {
          ForEach(this.previewRows(), (row: ResultViewRow) => {
            ListItem() {
              this.dataRow(row)
            }
          }, (row: ResultViewRow): string => String(row.sourceIndex))
        }
        .layoutWeight(1)
        .width('100%')
        .scrollBar(BarState.Auto)

        if (this.cellDetailAvailable()) {
          this.cellDetail()
        }

        if (this.resultViewRows().length > PREVIEW_ROWS ||
          this.selectedResult()!.columns.length > PREVIEW_COLUMNS) {
          Text('Previewing first ' + Math.min(this.resultViewRows().length, PREVIEW_ROWS) + ' visible rows and ' +
            Math.min(this.selectedResult()!.columns.length, PREVIEW_COLUMNS) + ' columns')
            .width('100%')
            .height(24)
            .padding({ left: 12 })
            .fontSize(AppFonts.xs)
            .fontColor(AppColors.muted)
        }
        }
      }
      }
    }
    .width('100%')
    .backgroundColor(AppColors.panel)
  }
}