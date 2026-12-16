import { DbValueKind } from '@arkdb/mysql';
import type { CoreSqlValue as SqlValue } from '@arkdb/mysql';
import { ResultSetState } from '../model/QueryExecution';

export const MAX_RESULT_EXPORT_BYTES: number = 64 * 1024 * 1024;

export class ResultCsvOptions {
  includeHeaders: boolean = true;
  delimiter: string = ',';
  quote: string = '"';
  lineEnding: string = '\r\n';
  nullText: string = 'NULL';
}

export function resultRowsToCsv(result: ResultSetState, options: ResultCsvOptions,
  maxBytes: number = MAX_RESULT_EXPORT_BYTES): string {
  validateCsvOptions(options);
  validateExportLimit(maxBytes);
  if (csvByteLength(result, options) > maxBytes) throw exportLimitError();
  const lines: string[] = [];
  if (options.includeHeaders) {
    const headers: string[] = [];
    for (const column of result.columns) {
      headers.push(csvField(column.name, options, true));
    }
    lines.push(headers.join(options.delimiter));
  }
  for (const row of result.rows) {
    validateRowWidth(result, row);
    const fields: string[] = [];
    for (let index = 0; index < row.length; index++) {
      const value = row[index];
      fields.push(csvField(exportText(value, options.nullText), options,
        typeof value === 'string' && !isNumericKind(result.columns[index].valueKind)));
    }
    lines.push(fields.join(options.delimiter));
  }
  return lines.join(options.lineEnding);
}

export function resultRowsToJson(result: ResultSetState,
  maxBytes: number = MAX_RESULT_EXPORT_BYTES): string {
  validateExportLimit(maxBytes);
  const names = uniqueColumnNames(result);
  if (jsonByteLength(result, names) > maxBytes) throw exportLimitError();
  const rows: string[] = [];
  for (const row of result.rows) {
    validateRowWidth(result, row);
    const fields: string[] = [];
    for (let index = 0; index < row.length; index++) {
      fields.push(JSON.stringify(names[index]) + ':' + jsonValue(row[index]));
    }
    rows.push('{' + fields.join(',') + '}');
  }
  return '[' + rows.join(',') + ']';
}

function validateCsvOptions(options: ResultCsvOptions): void {
  if ((options.delimiter !== ',' && options.delimiter !== '\t' && options.delimiter !== ';') ||
    (options.quote !== '"' && options.quote !== "'") ||
    (options.lineEnding !== '\r\n' && options.lineEnding !== '\n')) {
    throw new Error('Invalid CSV export options.');
  }
}

function validateExportLimit(maxBytes: number): void {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    throw new Error('Result export limit must be a positive integer.');
  }
}

function validateRowWidth(result: ResultSetState, row: SqlValue[]): void {
  if (row.length !== result.columns.length) {
    throw new Error('Result row column count does not match export metadata.');
  }
}

function csvField(value: string, options: ResultCsvOptions, protectFormula: boolean): string {
  const safe = protectFormula && /^[\t\r\n ]*[=+\-@]/.test(value) ? "'" + value : value;
  if (!safe.includes(options.delimiter) && !safe.includes(options.quote) &&
    !safe.includes('\r') && !safe.includes('\n')) {
    return safe;
  }
  return options.quote + safe.split(options.quote).join(options.quote + options.quote) + options.quote;
}

function exportText(value: SqlValue, nullText: string): string {
  if (value === null) return nullText;
  if (value instanceof Uint8Array) return binaryLiteral(value);
  return String(value);
}

function jsonValue(value: SqlValue): string {
  if (value === null) return 'null';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Cannot export a non-finite SQL number.');
    return String(value);
  }
  if (typeof value === 'bigint') return JSON.stringify(value.toString());
  if (value instanceof Uint8Array) return JSON.stringify(binaryLiteral(value));
  return JSON.stringify(value);
}

function binaryLiteral(value: Uint8Array): string {
  let text = '0x';
  for (let index = 0; index < value.length; index++) {
    text += value[index].toString(16).padStart(2, '0');
  }
  return text;
}

function uniqueColumnNames(result: ResultSetState): string[] {
  const names: string[] = [];
  const used = new Set<string>();
  const nextSuffix = new Map<string, number>();
  for (const column of result.columns) {
    const base = column.name.length > 0 ? column.name : 'column';
    let candidate = base;
    let suffix = nextSuffix.has(base) ? nextSuffix.get(base)! : 2;
    while (used.has(candidate)) {
      candidate = base + '_' + suffix;
      suffix++;
    }
    nextSuffix.set(base, suffix);
    used.add(candidate);
    names.push(candidate);
  }
  return names;
}

function isNumericKind(kind: DbValueKind): boolean {
  return kind === DbValueKind.Integer || kind === DbValueKind.BigInteger ||
    kind === DbValueKind.Decimal || kind === DbValueKind.FloatingPoint;
}

function csvByteLength(result: ResultSetState, options: ResultCsvOptions): number {
  let bytes = 0;
  let lineCount = 0;
  if (options.includeHeaders) {
    for (let index = 0; index < result.columns.length; index++) {
      if (index > 0) bytes += 1;
      bytes += csvFieldByteLength(result.columns[index].name, options, true);
    }
    lineCount++;
  }
  for (const row of result.rows) {
    validateRowWidth(result, row);
    if (lineCount > 0) bytes += options.lineEnding.length;
    for (let index = 0; index < row.length; index++) {
      if (index > 0) bytes += 1;
      const value = row[index];
      if (value instanceof Uint8Array) {
        bytes += 2 + value.length * 2;
      } else {
        bytes += csvFieldByteLength(exportText(value, options.nullText), options,
          typeof value === 'string' && !isNumericKind(result.columns[index].valueKind));
      }
    }
    lineCount++;
  }
  return bytes;
}

function csvFieldByteLength(value: string, options: ResultCsvOptions,
  protectFormula: boolean): number {
  const prefixed = protectFormula && /^[\t\r\n ]*[=+\-@]/.test(value);
  let bytes = utf8Length(value) + (prefixed ? 1 : 0);
  let quoteCount = prefixed && options.quote === "'" ? 1 : 0;
  let quoted = quoteCount > 0;
  for (let index = 0; index < value.length; index++) {
    const char = value.charAt(index);
    if (char === options.quote) {
      quoteCount++;
      quoted = true;
    } else if (char === options.delimiter || char === '\r' || char === '\n') {
      quoted = true;
    }
  }
  bytes += quoteCount;
  if (quoted) bytes += 2;
  return bytes;
}

function jsonByteLength(result: ResultSetState, names: string[]): number {
  let bytes = 2;
  for (let rowIndex = 0; rowIndex < result.rows.length; rowIndex++) {
    const row = result.rows[rowIndex];
    validateRowWidth(result, row);
    if (rowIndex > 0) bytes++;
    bytes += 2;
    for (let index = 0; index < row.length; index++) {
      if (index > 0) bytes++;
      bytes += jsonStringByteLength(names[index]) + 1 + jsonValueByteLength(row[index]);
    }
  }
  return bytes;
}

function jsonValueByteLength(value: SqlValue): number {
  if (value === null) return 4;
  if (typeof value === 'boolean') return value ? 4 : 5;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Cannot export a non-finite SQL number.');
    return String(value).length;
  }
  if (typeof value === 'bigint') return value.toString().length + 2;
  if (value instanceof Uint8Array) return 4 + value.length * 2;
  return jsonStringByteLength(value);
}

function jsonStringByteLength(value: string): number {
  let bytes = 2;
  for (let index = 0; index < value.length; index++) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit === 0x22 || codeUnit === 0x5c || codeUnit === 0x08 || codeUnit === 0x09 ||
      codeUnit === 0x0a || codeUnit === 0x0c || codeUnit === 0x0d) {
      bytes += 2;
    } else if (codeUnit <= 0x1f) {
      bytes += 6;
    } else if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      if (index + 1 < value.length) {
        const next = value.charCodeAt(index + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          bytes += 4;
          index++;
        } else {
          bytes += 6;
        }
      } else {
        bytes += 6;
      }
    } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      bytes += 6;
    } else if (codeUnit <= 0x7f) {
      bytes++;
    } else if (codeUnit <= 0x7ff) {
      bytes += 2;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function utf8Length(value: string): number {
  let bytes = 0;
  for (let index = 0; index < value.length; index++) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit <= 0x7f) {
      bytes++;
    } else if (codeUnit <= 0x7ff) {
      bytes += 2;
    } else if (codeUnit >= 0xd800 && codeUnit <= 0xdbff && index + 1 < value.length) {
      const next = value.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index++;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function exportLimitError(): Error {
  return new Error('Result export exceeds the 64 MiB UTF-8 limit.');
}