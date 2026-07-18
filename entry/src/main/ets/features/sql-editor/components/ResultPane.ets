import { ColumnDef } from '@arkdb/mysql';
import type { SqlValue } from '@arkdb/mysql';
import { ClipboardService } from '../../../infrastructure/clipboard/ClipboardService';
import { AppColors, AppFonts } from '../../../shared/theme/Tokens';
import { QueryExecutionState, ResultSetState, RunResultState, StatementResultState } from '../model/QueryExecution';
import { buildResultView, formatSqlValue, nextSortDirection, ResultSortDirection,
  ResultViewOptions, ResultViewRow, resultRowsToTsv } from '../services/ResultGridModel';
import { WorkspaceResultStore } from '../services/WorkspaceResultStore';

const PREVIEW_ROWS: number = 200;
const PREVIEW_COLUMNS: number = 6;
const MAX_COPY_ROWS: number = 10000;
const MAX_CLIPBOARD_CHARS: number = 8 * 1024 * 1024;

@Component
export struct ResultPane {
  @Prop revision: number;
  @Prop retentionBlocked: boolean;
  @State private selectedResultSetId: string = '';
  @State private filterText: string = '';
  @State private sortColumn: number = -1;
  @State private sortDirection: ResultSortDirection = ResultSortDirection.None;
  @State private selectedSourceRows: number[] = [];
  @State private copyStatus: string = '';
  store: WorkspaceResultStore = new WorkspaceResultStore();
  onReleaseOlder: () => void = (): void => {};
  onTogglePin: (runId: string) => void = (runId: string): void => {};

  private cachedViewKey: string = '';
  private cachedViewRows: ResultViewRow[] = [];

  private activeRun(): RunResultState | null {
    return this.store.activeRun();
  }

  private selectedResult(): ResultSetState | null {
    if (this.selectedResultSetId.length > 0) {
      const selected = this.store.resultById(this.selectedResultSetId);
      if (selected !== null) return selected;
    }
    return this.store.activeResult();
  }

  private selectedRun(): RunResultState | null {
    const result = this.selectedResult();
    return result !== null ? this.store.runById(result.runId) : this.activeRun();
  }

  private resultTabs(): ResultSetState[] {
    return this.store.allResults();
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
    this.cachedViewKey = '';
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
        Text(formatSqlValue(value))
          .width(150)
          .fontSize(AppFonts.sm)
          .fontColor(value === null ? AppColors.muted : AppColors.text)
          .fontStyle(value === null ? FontStyle.Italic : FontStyle.Normal)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .padding({ left: 8, right: 8 })
      }, (value: SqlValue, columnIndex: number): string => String(columnIndex))
    }
    .height(28)
    .backgroundColor(this.isRowSelected(row.sourceIndex) ? AppColors.select : Color.Transparent)
    .border({ width: { bottom: 1 }, color: AppColors.border })
    .onClick((): void => this.toggleRow(row.sourceIndex))
  }

  build() {
    Column() {
      Row({ space: 8 }) {
        Text('Results')
          .fontSize(AppFonts.sm)
          .fontWeight(FontWeight.Bold)
          .fontColor(AppColors.text)
        if (this.selectedResult() !== null) {
          Text(this.resultLabel(this.selectedResult()!))
            .fontSize(AppFonts.xs)
            .fontColor(AppColors.muted)
        }
        Blank()
        if (this.selectedRun() !== null) {
          Button(this.selectedRun()!.pinned ? 'Pinned' : 'Pin')
            .width(62)
            .height(30)
            .fontSize(15)
            .fontColor(this.selectedRun()!.pinned ? AppColors.accent : AppColors.muted)
            .backgroundColor(Color.Transparent)
            .onClick((): void => this.onTogglePin(this.selectedRun()!.runId))
        }
      }
      .width('100%')
      .height(38)
      .padding({ left: 12, right: 8 })
      .backgroundColor(AppColors.panel2)
      .border({ width: { top: 1, bottom: 1 }, color: AppColors.border })

      if (this.resultTabs().length > 0) {
        List({ space: 4 }) {
          ForEach(this.resultTabs(), (result: ResultSetState) => {
            ListItem() {
              Button('Result ' + (result.statementOrdinal + 1) + '.' + (result.resultIndex + 1) +
                (result.released ? ' · released' : ''))
                .height(30)
                .fontSize(AppFonts.xs)
                .fontColor(this.selectedResult()!.resultSetId === result.resultSetId ? AppColors.panel : AppColors.text)
                .backgroundColor(this.selectedResult()!.resultSetId === result.resultSetId ? AppColors.accent : AppColors.panel2)
                .onClick((): void => this.selectResult(result.resultSetId))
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
        }
        .width('100%')
        .height(38)
        .padding({ left: 8, right: 8 })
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
    .width('100%')
    .height(240)
    .backgroundColor(AppColors.panel)
  }
}