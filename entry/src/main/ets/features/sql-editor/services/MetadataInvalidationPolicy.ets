import { RpcResponse } from '../../../infrastructure/rpc/RpcMessages';

export function mayChangeMetadata(sql: string): boolean {
  const keyword = leadingKeyword(sql);
  return keyword === 'CREATE' || keyword === 'ALTER' || keyword === 'DROP' ||
    keyword === 'RENAME' || keyword === 'TRUNCATE';
}

export function shouldInvalidateMetadataAfterExecution(response: RpcResponse,
  workerAvailable: boolean, sql: string): boolean {
  return workerAvailable && response.driverSucceeded && mayChangeMetadata(sql);
}

function leadingKeyword(sql: string): string {
  let index = 0;
  while (index < sql.length) {
    index = skipWhitespace(sql, index);
    if (index >= sql.length) return '';
    if (sql.charAt(index) === '#') {
      index = skipLine(sql, index + 1);
      continue;
    }
    if (sql.charAt(index) === '-' && sql.charAt(index + 1) === '-' &&
      isCommentWhitespace(sql.charCodeAt(index + 2))) {
      index = skipLine(sql, index + 2);
      continue;
    }
    if (sql.charAt(index) === '/' && sql.charAt(index + 1) === '*') {
      if (sql.charAt(index + 2) === '!') {
        let executable = index + 3;
        while (executable < sql.length && isDigit(sql.charCodeAt(executable))) executable++;
        executable = skipWhitespace(sql, executable);
        return readKeyword(sql, executable);
      }
      const end = sql.indexOf('*/', index + 2);
      if (end < 0) return '';
      index = end + 2;
      continue;
    }
    return readKeyword(sql, index);
  }
  return '';
}

function skipWhitespace(sql: string, index: number): number {
  let next = index;
  while (next < sql.length) {
    const code = sql.charCodeAt(next);
    if (code !== 9 && code !== 10 && code !== 13 && code !== 32 && code !== 0xfeff) break;
    next++;
  }
  return next;
}

function skipLine(sql: string, index: number): number {
  let next = index;
  while (next < sql.length && sql.charCodeAt(next) !== 10 && sql.charCodeAt(next) !== 13) next++;
  return next;
}

function readKeyword(sql: string, index: number): string {
  let end = index;
  while (end < sql.length && isAsciiLetter(sql.charCodeAt(end))) end++;
  return sql.substring(index, end).toUpperCase();
}

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isCommentWhitespace(code: number): boolean {
  return Number.isNaN(code) || code <= 32;
}