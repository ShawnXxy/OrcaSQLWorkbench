import { ColumnDef } from '@arkdb/mysql';
import type { SqlValue } from '@arkdb/mysql';
import { AppColors, AppFonts } from '../../../shared/theme/Tokens';
import { ResultSetState, RunResultState } from '../model/QueryExecution';
import { WorkspaceResultStore } from '../services/WorkspaceResultStore';

const PREVIEW_ROWS: number = 200;
const PREVIEW_COLUMNS: number = 6;

@Component
export struct ResultPane {
  @Prop revision: number;
  @Prop retentionBlocked: boolean;
  store: WorkspaceResultStore = new WorkspaceResultStore();
  onReleaseOlder: () => void = (): void => {};
  onTogglePin: () => void = (): void => {};

  private activeRun(): RunResultState | null {
    return this.store.activeRun();
  }

  private activeResult(): ResultSetState | null {
    return this.store.activeResult();
  }

  private previewRows(): SqlValue[][] {
    const result = this.activeResult();
    return result !== null ? result.rows.slice(0, PREVIEW_ROWS) : [];
  }

  private previewCells(row: SqlValue[]): SqlValue[] {
    return row.slice(0, PREVIEW_COLUMNS);
  }

  private formatValue(value: SqlValue): string {
    if (value === null) return 'NULL';
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'bigint') return String(value);
    const previewLength = Math.min(value.length, 8);
    let preview = '';
    for (let index = 0; index < previewLength; index++) {
      if (index > 0) preview += ' ';
      preview += value[index].toString(16).padStart(2, '0');
    }
    return value.length + ' bytes' + (preview.length > 0 ? ' · ' + preview : '');
  }

  private resultLabel(result: ResultSetState): string {
    if (result.released) return 'Result data released';
    if (result.truncated) return result.loadedRowCount + ' rows · truncated (' + result.truncationReason + ')';
    if (result.state === 'running' || result.state === 'retentionBlocked') {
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
        Text(column.name + (column.nativeTypeName.length > 0 ? '  ' + column.nativeTypeName : ''))
          .width(150)
          .fontSize(AppFonts.xs)
          .fontWeight(FontWeight.Bold)
          .fontColor(AppColors.text)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .padding({ left: 8, right: 8 })
      }, (column: ColumnDef, columnIndex: number): string => String(columnIndex))
    }
    .height(30)
    .backgroundColor(AppColors.panel2)
    .border({ width: { bottom: 1 }, color: AppColors.border })
  }

  @Builder
  dataRow(row: SqlValue[], rowIndex: number) {
    Row() {
      Text(String(rowIndex + 1))
        .width(42)
        .fontSize(AppFonts.xs)
        .fontColor(AppColors.muted)
        .textAlign(TextAlign.End)
        .padding({ right: 8 })
      ForEach(this.previewCells(row), (value: SqlValue, columnIndex: number) => {
        Text(this.formatValue(value))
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
    .border({ width: { bottom: 1 }, color: AppColors.border })
  }

  build() {
    Column() {
      Row({ space: 8 }) {
        Text('Results')
          .fontSize(AppFonts.sm)
          .fontWeight(FontWeight.Bold)
          .fontColor(AppColors.text)
        if (this.activeResult() !== null) {
          Text(this.resultLabel(this.activeResult()!))
            .fontSize(AppFonts.xs)
            .fontColor(AppColors.muted)
        }
        Blank()
        if (this.activeRun() !== null) {
          Button(this.activeRun()!.pinned ? 'Pinned' : 'Pin')
            .width(62)
            .height(30)
            .fontSize(15)
            .fontColor(this.activeRun()!.pinned ? AppColors.accent : AppColors.muted)
            .backgroundColor(Color.Transparent)
            .onClick((): void => this.onTogglePin())
        }
      }
      .width('100%')
      .height(38)
      .padding({ left: 12, right: 8 })
      .backgroundColor(AppColors.panel2)
      .border({ width: { top: 1, bottom: 1 }, color: AppColors.border })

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

      if (this.activeResult() === null) {
        Column() {
          Text('Waiting for a result set')
            .fontSize(AppFonts.sm)
            .fontColor(AppColors.muted)
        }
        .layoutWeight(1)
        .justifyContent(FlexAlign.Center)
      } else if (this.activeResult()!.released) {
        Column() {
          Text('This result was released to free workspace memory.')
            .fontSize(AppFonts.sm)
            .fontColor(AppColors.muted)
        }
        .layoutWeight(1)
        .justifyContent(FlexAlign.Center)
      } else if (!this.activeResult()!.hasRows) {
        Column() {
          Text(this.activeResult()!.state === 'running' ? 'Executing statement…' :
            this.activeResult()!.affectedRows + ' rows affected')
            .fontSize(AppFonts.sm)
            .fontColor(AppColors.muted)
        }
        .layoutWeight(1)
        .justifyContent(FlexAlign.Center)
      } else {
        this.headerRow(this.activeResult()!)
        List({ space: 0 }) {
          ForEach(this.previewRows(), (row: SqlValue[], rowIndex: number) => {
            ListItem() {
              this.dataRow(row, rowIndex)
            }
          }, (row: SqlValue[], rowIndex: number): string => String(rowIndex))
        }
        .layoutWeight(1)
        .width('100%')
        .scrollBar(BarState.Auto)

        if (this.activeResult()!.rows.length > PREVIEW_ROWS ||
          this.activeResult()!.columns.length > PREVIEW_COLUMNS) {
          Text('Previewing first ' + Math.min(this.activeResult()!.rows.length, PREVIEW_ROWS) + ' rows and ' +
            Math.min(this.activeResult()!.columns.length, PREVIEW_COLUMNS) + ' columns')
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