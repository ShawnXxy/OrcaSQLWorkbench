import { DbValueKind } from '@arkdb/mysql';
import type { SqlValue } from '@arkdb/mysql';
import { ResultSetState } from '../model/QueryExecution';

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
  sourceIndex: number = 0;
  values: SqlValue[] = [];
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

export function formatSqlValue(value: SqlValue): string {
  if (value === null) return 'NULL';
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