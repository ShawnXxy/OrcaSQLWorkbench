import { ColumnDef, DbValueKind } from '@arkdb/mysql';
import { describe, expect, it } from '@ohos/hypium';
import { ResultSetState } from
  '../../../../main/ets/features/sql-editor/model/QueryExecution';
import { buildResultView, moveResultCell, ResultViewOptions, ResultViewRow } from
  '../../../../main/ets/features/sql-editor/services/ResultGridModel';
import { ResultRowDataSource } from
  '../../../../main/ets/features/sql-editor/services/ResultRowDataSource';

const DEVICE_ROW_LIMIT: number = 50000;

export default function largeGridDeviceTest(): void {
  describe('SqlEditorLargeGridDevice', () => {
    it('navigatesTheBoundedRowLimitThroughTheArkUIDataSource', 0, () => {
      const result = largeResult();
      const rows = buildResultView(result, new ResultViewOptions());
      const source = new ResultRowDataSource();
      const listener = new ReloadListener();
      source.registerDataChangeListener(listener);
      source.replace(rows);

      const last = moveResultCell(0, 0, source.totalCount(), 1,
        DEVICE_ROW_LIMIT - 1, 0);
      expect(source.totalCount()).assertEqual(DEVICE_ROW_LIMIT);
      expect(last.row).assertEqual(DEVICE_ROW_LIMIT - 1);
      expect(source.getData(last.row).sourceIndex).assertEqual(DEVICE_ROW_LIMIT - 1);
      expect(source.getData(last.row).values[0] as number).assertEqual(DEVICE_ROW_LIMIT - 1);

      source.replace(rows);
      expect(listener.reloads).assertEqual(2);
      expect(source.getData(last.row).sourceIndex).assertEqual(DEVICE_ROW_LIMIT - 1);
      source.unregisterDataChangeListener(listener);
    });
  });
}

function largeResult(): ResultSetState {
  const column = new ColumnDef();
  column.name = 'ordinal';
  column.valueKind = DbValueKind.Integer;
  const result = new ResultSetState();
  result.resultSetId = 'device-large-grid';
  result.columns = [column];
  for (let index = 0; index < DEVICE_ROW_LIMIT; index++) {
    result.rows.push([index]);
  }
  return result;
}

class ReloadListener implements DataChangeListener {
  reloads: number = 0;

  onDataReloaded(): void { this.reloads++; }
  onDataAdded(index: number): void {}
  onDataAdd(index: number): void {}
  onDataMoved(from: number, to: number): void {}
  onDataMove(from: number, to: number): void {}
  onDataDeleted(index: number): void {}
  onDataDelete(index: number): void {}
  onDataChanged(index: number): void {}
  onDataChange(index: number): void {}
  onDatasetChange(dataOperations: DataOperation[]): void {}
}
