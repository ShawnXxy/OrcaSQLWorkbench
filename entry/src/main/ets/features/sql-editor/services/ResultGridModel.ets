import { DbValueKind } from '@arkdb/mysql';
import type { CoreSqlValue as SqlValue } from '@arkdb/mysql';
import { ResultSetState } from '../model/QueryExecution';

export const RESULT_ROW_ORDINAL_WIDTH: number = 50;
export const DEFAULT_RESULT_COLUMN_WIDTH: number = 150;
export const MIN_RESULT_COLUMN_WIDTH: number = 80;
export const MAX_RESULT_COLUMN_WIDTH: number = 480;

export enum ResultSortDirection {
  None = 'none',
  Ascending = 'ascending',
  Descending = 'descending'
}

export class ResultViewOptions {
  filterText: string = '';
  sortColumn: number = -1;
  sortDirection: ResultSortDirection = ResultSortDirection.None;
}

export class ResultViewRow {
  resultSetId: string = '';
  sourceIndex: number = 0;
  values: SqlValue[] = [];
}

export class ResultCellRange {
  startRow: number = 0;
  endRow: number = 0;
  startColumn: number = 0;
  endColumn: number = 0;
}

export class ResultCellPosition {
  row: number = 0;
  column: number = 0;
}

export function nextSortDirection(currentColumn: number, requestedColumn: number,
  currentDirection: ResultSortDirection): ResultSortDirection {
  if (currentColumn !== requestedColumn) return ResultSortDirection.Ascending;
  if (currentDirection === ResultSortDirection.Ascending) return ResultSortDirection.Descending;
  if (currentDirection === ResultSortDirection.Descending) return ResultSortDirection.None;
  return ResultSortDirection.Ascending;
}

export function buildResultView(result: ResultSetState, options: ResultViewOptions): ResultViewRow[] {
  const filter = options.filterText.trim().toLowerCase();
  const rows: ResultViewRow[] = [];
  for (let sourceIndex = 0; sourceIndex < result.rows.length; sourceIndex++) {
    const values = result.rows[sourceIndex];
    if (filter.length > 0 && !rowMatchesFilter(values, filter)) continue;
    const row = new ResultViewRow();
    row.resultSetId = result.resultSetId;
    row.sourceIndex = sourceIndex;
    row.values = values;
    rows.push(row);
  }
  if (options.sortDirection === ResultSortDirection.None || options.sortColumn < 0 ||
    options.sortColumn >= result.columns.length) {
    return rows;
  }
  const column = result.columns[options.sortColumn];
  const direction = options.sortDirection === ResultSortDirection.Ascending ? 1 : -1;
  rows.sort((left: ResultViewRow, right: ResultViewRow): number => {
    const leftValue = left.values[options.sortColumn];
    const rightValue = right.values[options.sortColumn];
    if (leftValue === null || rightValue === null) {
      if (leftValue === null && rightValue === null) return left.sourceIndex - right.sourceIndex;
      if (options.sortDirection === ResultSortDirection.Ascending) return leftValue === null ? -1 : 1;
      return leftValue === null ? 1 : -1;
    }
    const compared = compareSqlValues(leftValue, rightValue,
      column.valueKind);
    return compared !== 0 ? compared * direction : left.sourceIndex - right.sourceIndex;
  });
  return rows;
}

export function resultRowsToTsv(result: ResultSetState, rows: ResultViewRow[],
  includeHeaders: boolean = true): string {
  const lines: string[] = [];
  if (includeHeaders) {
    const headers: string[] = [];
    for (const column of result.columns) headers.push(tsvField(column.name));
    lines.push(headers.join('\t'));
  }
  for (const row of rows) {
    const fields: string[] = [];
    for (const value of row.values) fields.push(tsvField(formatSqlValue(value), typeof value === 'string'));
    lines.push(fields.join('\t'));
  }
  return lines.join('\r\n');
}

export function createCellRange(anchorRow: number, anchorColumn: number,
  focusRow: number, focusColumn: number): ResultCellRange {
  if (!nonNegativeInteger(anchorRow) || !nonNegativeInteger(anchorColumn) ||
    !nonNegativeInteger(focusRow) || !nonNegativeInteger(focusColumn)) {
    throw new Error('Cell range coordinates must be non-negative integers.');
  }
  const range = new ResultCellRange();
  range.startRow = Math.min(anchorRow, focusRow);
  range.endRow = Math.max(anchorRow, focusRow);
  range.startColumn = Math.min(anchorColumn, focusColumn);
  range.endColumn = Math.max(anchorColumn, focusColumn);
  return range;
}

export function cellRangeContains(range: ResultCellRange, row: number, column: number): boolean {
  return row >= range.startRow && row <= range.endRow &&
    column >= range.startColumn && column <= range.endColumn;
}

export function resultCellsToTsv(result: ResultSetState, rows: ResultViewRow[],
  range: ResultCellRange, includeHeaders: boolean = true): string {
  if (range.endRow >= rows.length || range.endColumn >= result.columns.length) {
    throw new Error('Cell range exceeds the visible result.');
  }
  const lines: string[] = [];
  if (includeHeaders) {
    const headers: string[] = [];
    for (let column = range.startColumn; column <= range.endColumn; column++) {
      headers.push(tsvField(result.columns[column].name));
    }
    lines.push(headers.join('\t'));
  }
  for (let rowIndex = range.startRow; rowIndex <= range.endRow; rowIndex++) {
    const fields: string[] = [];
    const values = rows[rowIndex].values;
    for (let column = range.startColumn; column <= range.endColumn; column++) {
      const value = values[column];
      fields.push(tsvField(formatSqlValue(value), typeof value === 'string'));
    }
    lines.push(fields.join('\t'));
  }
  return lines.join('\r\n');
}

export function resizedResultColumnWidth(startWidth: number, offsetX: number): number {
  if (!Number.isFinite(startWidth) || !Number.isFinite(offsetX)) {
    throw new Error('Invalid result column resize geometry.');
  }
  return Math.round(Math.max(MIN_RESULT_COLUMN_WIDTH,
    Math.min(MAX_RESULT_COLUMN_WIDTH, startWidth + offsetX)));
}

export function resultGridWidth(columnWidths: number[]): number {
  let width = RESULT_ROW_ORDINAL_WIDTH;
  for (const columnWidth of columnWidths) {
    if (!Number.isFinite(columnWidth) || columnWidth < MIN_RESULT_COLUMN_WIDTH ||
      columnWidth > MAX_RESULT_COLUMN_WIDTH) {
      throw new Error('Invalid result column width.');
    }
    width += columnWidth;
  }
  return width;
}

export function moveResultCell(row: number, column: number, rowCount: number,
  columnCount: number, rowDelta: number, columnDelta: number): ResultCellPosition {
  if (!nonNegativeInteger(row) || !nonNegativeInteger(column) ||
    !Number.isSafeInteger(rowCount) || rowCount < 1 ||
    !Number.isSafeInteger(columnCount) || columnCount < 1 ||
    !Number.isSafeInteger(rowDelta) || !Number.isSafeInteger(columnDelta)) {
    throw new Error('Invalid result cell navigation.');
  }
  const position = new ResultCellPosition();
  position.row = Math.max(0, Math.min(rowCount - 1, row + rowDelta));
  position.column = Math.max(0, Math.min(columnCount - 1, column + columnDelta));
  return position;
}

export function formatSqlValue(value: SqlValue): string {
  if (value === null) return 'NULL';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'bigint') return String(value);
  return value.length + ' bytes' + (value.length > 0 ? ' · ' + binaryHex(value, value.length) : '');
}

export function formatSqlValuePreview(value: SqlValue, maxUnits: number = 64): string {
  if (!Number.isSafeInteger(maxUnits) || maxUnits < 1) {
    throw new Error('Result preview limit must be a positive integer.');
  }
  if (typeof value === 'string') {
    return value.length > maxUnits ? value.substring(0, maxUnits) + '…' : value;
  }
  if (value instanceof Uint8Array) {
    const count = Math.min(value.length, maxUnits);
    return value.length + ' bytes' + (count > 0 ? ' · ' + binaryHex(value, count) : '') +
      (value.length > count ? ' …' : '');
  }
  return formatSqlValue(value);
}

function binaryHex(value: Uint8Array, count: number): string {
  let hex = '';
  for (let index = 0; index < count; index++) {
    if (index > 0) hex += ' ';
    hex += value[index].toString(16).padStart(2, '0');
  }
  return hex;
}

function rowMatchesFilter(row: SqlValue[], filter: string): boolean {
  for (const value of row) {
    if (formatSqlValue(value).toLowerCase().includes(filter)) return true;
  }
  return false;
}

function compareSqlValues(left: SqlValue, right: SqlValue, kind: DbValueKind): number {
  if (left === null && right === null) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  if (typeof left === 'boolean' && typeof right === 'boolean') return left === right ? 0 : left ? 1 : -1;
  if (left instanceof Uint8Array && right instanceof Uint8Array) return compareBinary(left, right);
  if (typeof left === 'bigint' && typeof right === 'bigint') return left < right ? -1 : left > right ? 1 : 0;
  if (typeof left === 'number' && typeof right === 'number') return left < right ? -1 : left > right ? 1 : 0;
  if (kind === DbValueKind.Decimal || kind === DbValueKind.BigInteger || kind === DbValueKind.Integer) {
    const numeric = compareDecimalText(String(left), String(right));
    if (numeric !== null) return numeric;
  }
  const leftText = formatSqlValue(left);
  const rightText = formatSqlValue(right);
  return leftText < rightText ? -1 : leftText > rightText ? 1 : 0;
}

function compareBinary(left: Uint8Array, right: Uint8Array): number {
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index++) {
    if (left[index] !== right[index]) return left[index] < right[index] ? -1 : 1;
  }
  return left.length < right.length ? -1 : left.length > right.length ? 1 : 0;
}

function compareDecimalText(left: string, right: string): number | null {
  const normalizedLeft = normalizeDecimal(left);
  const normalizedRight = normalizeDecimal(right);
  if (normalizedLeft === null || normalizedRight === null) return null;
  if (normalizedLeft.negative !== normalizedRight.negative) {
    return normalizedLeft.negative ? -1 : 1;
  }
  let compared = compareUnsignedDecimal(normalizedLeft.integer, normalizedLeft.fraction,
    normalizedRight.integer, normalizedRight.fraction);
  if (normalizedLeft.negative) compared = -compared;
  return compared;
}

interface NormalizedDecimal {
  negative: boolean;
  integer: string;
  fraction: string;
}

function normalizeDecimal(value: string): NormalizedDecimal | null {
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(value)) return null;
  let offset = 0;
  let negative = false;
  if (value.charAt(0) === '-' || value.charAt(0) === '+') {
    negative = value.charAt(0) === '-';
    offset = 1;
  }
  const parts = value.substring(offset).split('.');
  let integer = parts[0].replace(/^0+(?=\d)/, '');
  let fraction = parts.length > 1 ? parts[1].replace(/0+$/, '') : '';
  if (integer.length === 0) integer = '0';
  if (integer === '0' && fraction.length === 0) negative = false;
  return { negative, integer, fraction };
}

function compareUnsignedDecimal(leftInteger: string, leftFraction: string,
  rightInteger: string, rightFraction: string): number {
  if (leftInteger.length !== rightInteger.length) return leftInteger.length < rightInteger.length ? -1 : 1;
  if (leftInteger !== rightInteger) return leftInteger < rightInteger ? -1 : 1;
  const length = Math.max(leftFraction.length, rightFraction.length);
  const paddedLeft = leftFraction.padEnd(length, '0');
  const paddedRight = rightFraction.padEnd(length, '0');
  return paddedLeft < paddedRight ? -1 : paddedLeft > paddedRight ? 1 : 0;
}

function tsvField(value: string, protectFormula: boolean = false): string {
  const safe = protectFormula && /^[\t\r\n ]*[=+\-@]/.test(value) ? "'" + value : value;
  if (!/[\t\r\n"]/.test(safe)) return safe;
  return '"' + safe.replace(/"/g, '""') + '"';
}

function nonNegativeInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}