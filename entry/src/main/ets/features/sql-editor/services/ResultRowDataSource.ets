import { ResultViewRow } from './ResultGridModel';

export class ResultRowDataSource implements IDataSource {
  private rows: ResultViewRow[] = [];
  private listeners: DataChangeListener[] = [];

  totalCount(): number {
    return this.rows.length;
  }

  getData(index: number): ResultViewRow {
    if (!Number.isSafeInteger(index) || index < 0 || index >= this.rows.length) {
      throw new Error('Result row index is out of range.');
    }
    return this.rows[index];
  }

  registerDataChangeListener(listener: DataChangeListener): void {
    if (this.listeners.indexOf(listener) < 0) this.listeners.push(listener);
  }

  unregisterDataChangeListener(listener: DataChangeListener): void {
    const index = this.listeners.indexOf(listener);
    if (index >= 0) this.listeners.splice(index, 1);
  }

  replace(rows: ResultViewRow[]): void {
    this.rows = rows.slice();
    for (const listener of this.listeners) listener.onDataReloaded();
  }
}