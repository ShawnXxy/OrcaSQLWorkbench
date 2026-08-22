import { describe, it, expect } from '@ohos/hypium';
import { ResultViewRow } from '../../../main/ets/features/sql-editor/services/ResultGridModel';
import { ResultRowDataSource } from
  '../../../main/ets/features/sql-editor/services/ResultRowDataSource';

export default function resultRowDataSourceTest() {
  describe('ResultRowDataSource', () => {
    it('replacesRowsAndNotifiesOnlyRegisteredListeners', 0, () => {
      const source = new ResultRowDataSource();
      const listener = new ReloadListener();
      source.registerDataChangeListener(listener);
      source.replace([row(4), row(9)]);

      expect(source.totalCount()).assertEqual(2);
      expect(source.getData(0).sourceIndex).assertEqual(4);
      expect(source.getData(1).sourceIndex).assertEqual(9);
      expect(listener.reloads).assertEqual(1);

      source.unregisterDataChangeListener(listener);
      source.replace([row(12)]);
      expect(listener.reloads).assertEqual(1);
      expectRejected((): void => { source.getData(1); });
    });
  });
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

function row(sourceIndex: number): ResultViewRow {
  const value = new ResultViewRow();
  value.sourceIndex = sourceIndex;
  return value;
}

function expectRejected(operation: () => void): void {
  let rejected = false;
  try {
    operation();
  } catch (error) {
    rejected = true;
  }
  expect(rejected).assertTrue();
}