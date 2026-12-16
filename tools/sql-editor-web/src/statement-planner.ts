export class SqlSourceRange {
  from = 0;
  to = 0;
  startLine = 1;
  endLine = 1;
}

export class PlannedStatement {
  ordinal = 0;
  sql = '';
  delimiter = ';';
  range = new SqlSourceRange();
}

export interface StatementPlanner {
  statementAt(sql: string, cursor: number): PlannedStatement | null;
  statementsIn(sql: string, from: number, to: number): PlannedStatement[];
}

const enum LexicalState {
  Normal,
  SingleQuote,
  DoubleQuote,
  Backtick,
  DollarQuote,
  LineComment,
  BlockComment
}

interface ScannedStatement {
  statement: PlannedStatement;
  segmentFrom: number;
  segmentTo: number;
}

interface ScanResult {
  statements: ScannedStatement[];
  delimiter: string;
}

interface DelimiterDirective {
  delimiter: string;
  nextOffset: number;
}

export class MySqlStatementPlanner implements StatementPlanner {
  statementAt(sql: string, cursor: number): PlannedStatement | null {
    validateOffset(sql, cursor, 'cursor');
    const scanned = scanRange(sql, 0, sql.length, ';').statements;
    if (scanned.length === 0) return null;

    // The caret sits inside the statement text itself.
    for (const candidate of scanned) {
      const range = candidate.statement.range;
      if (cursor >= range.from && cursor <= range.to) return candidate.statement;
    }

    // The caret trails the delimiter that ended a statement on the same line, so it belongs to
    // the statement that just closed. DBeaver, MySQL Workbench and Navicat all resolve it that
    // way. Without this the caret falls into the FOLLOWING statement's segment below, which
    // silently runs the wrong SQL.
    const preceding = precedingStatement(scanned, cursor);
    if (preceding !== null && trailsOnSameLine(sql, preceding, cursor)) return preceding.statement;

    // The caret sits in the whitespace that leads into a statement.
    for (const candidate of scanned) {
      if (cursor >= candidate.segmentFrom && cursor < candidate.segmentTo) return candidate.statement;
    }

    // Only whitespace follows the final statement, so the caret still belongs to it.
    const last = scanned[scanned.length - 1];
    if (cursor >= last.segmentTo && isBlankRange(sql, last.segmentTo, sql.length)) {
      return last.statement;
    }
    return null;
  }

  statementsIn(sql: string, from: number, to: number): PlannedStatement[] {
    validateOffset(sql, from, 'from');
    validateOffset(sql, to, 'to');
    if (to < from) throw new Error('Statement range end must not precede its start');
    if (from === to) return [];
    const initialDelimiter = from === 0 ? ';' : scanRange(sql, 0, from, ';').delimiter;
    return scanRange(sql, from, to, initialDelimiter).statements.map(item => item.statement);
  }
}

function scanRange(sql: string, from: number, to: number, initialDelimiter: string): ScanResult {
  const lineStarts = buildLineStarts(sql);
  const statements: ScannedStatement[] = [];
  let delimiter = initialDelimiter;
  let state = LexicalState.Normal;
  let segmentFrom = from;
  let executable = false;
  let offset = from;

  while (offset < to) {
    if (state === LexicalState.Normal && isPhysicalLineStart(sql, offset)) {
      const directive = readDelimiterDirective(sql, offset, to);
      if (directive !== null) {
        appendStatement(sql, segmentFrom, offset, offset, delimiter, executable, lineStarts, statements);
        delimiter = directive.delimiter;
        offset = directive.nextOffset;
        segmentFrom = offset;
        executable = false;
        continue;
      }
    }

    if (state === LexicalState.Normal) {
      if (matchesDelimiter(sql, offset, to, delimiter)) {
        appendStatement(sql, segmentFrom, offset, offset + delimiter.length,
          delimiter, executable, lineStarts, statements);
        offset += delimiter.length;
        segmentFrom = offset;
        executable = false;
        continue;
      }
      const character = sql.charAt(offset);
      if (character === "'") {
        executable = true;
        state = LexicalState.SingleQuote;
        offset++;
        continue;
      }
      if (character === '"') {
        executable = true;
        state = LexicalState.DoubleQuote;
        offset++;
        continue;
      }
      if (character === '`') {
        executable = true;
        state = LexicalState.Backtick;
        offset++;
        continue;
      }
      if (character === '#') {
        state = LexicalState.LineComment;
        offset++;
        continue;
      }
      if (character === '-' && startsDashComment(sql, offset, to)) {
        state = LexicalState.LineComment;
        offset += 2;
        continue;
      }
      if (character === '/' && offset + 1 < to && sql.charAt(offset + 1) === '*') {
        if (offset + 2 < to && sql.charAt(offset + 2) === '!') executable = true;
        state = LexicalState.BlockComment;
        offset += 2;
        continue;
      }
      if (!isWhitespace(character)) executable = true;
      offset++;
      continue;
    }

    if (state === LexicalState.LineComment) {
      if (sql.charAt(offset) === '\n' || sql.charAt(offset) === '\r') state = LexicalState.Normal;
      offset++;
      continue;
    }

    if (state === LexicalState.BlockComment) {
      if (sql.charAt(offset) === '*' && offset + 1 < to && sql.charAt(offset + 1) === '/') {
        state = LexicalState.Normal;
        offset += 2;
      } else {
        offset++;
      }
      continue;
    }

    const quote = state === LexicalState.SingleQuote ? "'" :
      state === LexicalState.DoubleQuote ? '"' : '`';
    const character = sql.charAt(offset);
    if (character === '\\' && offset + 1 < to) {
      offset += 2;
    } else if (character === quote && offset + 1 < to && sql.charAt(offset + 1) === quote) {
      offset += 2;
    } else if (character === quote) {
      state = LexicalState.Normal;
      offset++;
    } else {
      offset++;
    }
  }

  appendStatement(sql, segmentFrom, to, to, delimiter, executable, lineStarts, statements);
  return { statements, delimiter };
}

function appendStatement(sql: string, rawFrom: number, rawTo: number, segmentTo: number,
  delimiter: string, executable: boolean, lineStarts: number[], output: ScannedStatement[]): void {
  if (!executable) return;
  let from = rawFrom;
  let to = rawTo;
  while (from < to && isWhitespace(sql.charAt(from))) from++;
  while (to > from && isWhitespace(sql.charAt(to - 1))) to--;
  if (from === to) return;

  const range = new SqlSourceRange();
  range.from = from;
  range.to = to;
  range.startLine = lineNumberAt(lineStarts, from);
  range.endLine = lineNumberAt(lineStarts, Math.max(from, to - 1));
  const statement = new PlannedStatement();
  statement.ordinal = output.length;
  statement.sql = sql.slice(from, to);
  statement.delimiter = delimiter;
  statement.range = range;
  output.push({ statement, segmentFrom: rawFrom, segmentTo });
}

function readDelimiterDirective(sql: string, offset: number, end: number): DelimiterDirective | null {
  const newline = sql.indexOf('\n', offset);
  const lineEnd = newline >= 0 && newline < end ? newline : end;
  if (lineEnd === end && end < sql.length && sql.charAt(end) !== '\n') return null;
  const contentEnd = lineEnd > offset && sql.charAt(lineEnd - 1) === '\r' ? lineEnd - 1 : lineEnd;
  const line = sql.slice(offset, contentEnd);
  const match = /^[\t ]*DELIMITER[\t ]+(\S+)[\t ]*$/i.exec(line);
  if (match === null || match[1].length === 0) return null;
  return {
    delimiter: match[1],
    nextOffset: newline >= 0 && newline < end ? newline + 1 : lineEnd
  };
}

function matchesDelimiter(sql: string, offset: number, end: number, delimiter: string): boolean {
  return delimiter.length > 0 && offset + delimiter.length <= end && sql.startsWith(delimiter, offset);
}

function startsDashComment(sql: string, offset: number, end: number): boolean {
  if (offset + 1 >= end || sql.charAt(offset + 1) !== '-') return false;
  if (offset + 2 >= end) return true;
  return sql.charCodeAt(offset + 2) <= 0x20;
}

function isPhysicalLineStart(sql: string, offset: number): boolean {
  return offset === 0 || sql.charAt(offset - 1) === '\n';
}

function isWhitespace(character: string): boolean {
  return /\s/.test(character);
}

function isBlankRange(sql: string, from: number, to: number): boolean {
  return sql.slice(from, to).trim().length === 0;
}

function precedingStatement(scanned: ScannedStatement[], cursor: number): ScannedStatement | null {
  for (let index = scanned.length - 1; index >= 0; index--) {
    if (scanned[index].statement.range.to <= cursor) return scanned[index];
  }
  return null;
}

function trailsOnSameLine(sql: string, candidate: ScannedStatement, cursor: number): boolean {
  if (sql.slice(candidate.statement.range.to, cursor).indexOf('\n') >= 0) return false;
  // Everything from the statement text to its delimiter is whitespace plus the delimiter by
  // construction, so only text beyond the delimiter has to be checked.
  return cursor <= candidate.segmentTo || isBlankRange(sql, candidate.segmentTo, cursor);
}

function validateOffset(sql: string, offset: number, name: string): void {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > sql.length) {
    throw new Error(name + ' must be a UTF-16 offset within the SQL document');
  }
}

function buildLineStarts(sql: string): number[] {
  const starts = [0];
  for (let offset = 0; offset < sql.length; offset++) {
    if (sql.charAt(offset) === '\n') starts.push(offset + 1);
  }
  return starts;
}

function lineNumberAt(lineStarts: number[], offset: number): number {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    if (lineStarts[middle] <= offset) low = middle + 1;
    else high = middle - 1;
  }
  return high + 1;
}

export class PostgresStatementPlanner implements StatementPlanner {
  statementAt(sql: string, cursor: number): PlannedStatement | null {
    validateOffset(sql, cursor, 'cursor');
    const scanned = scanPostgresRange(sql, 0, sql.length);
    if (scanned.length === 0) return null;

    for (const candidate of scanned) {
      const range = candidate.statement.range;
      if (cursor >= range.from && cursor <= range.to) return candidate.statement;
    }

    const preceding = precedingStatement(scanned, cursor);
    if (preceding !== null && trailsOnSameLine(sql, preceding, cursor)) return preceding.statement;

    for (const candidate of scanned) {
      if (cursor >= candidate.segmentFrom && cursor < candidate.segmentTo) return candidate.statement;
    }

    const last = scanned[scanned.length - 1];
    if (cursor >= last.segmentTo && isBlankRange(sql, last.segmentTo, sql.length)) {
      return last.statement;
    }
    return null;
  }

  statementsIn(sql: string, from: number, to: number): PlannedStatement[] {
    validateOffset(sql, from, 'from');
    validateOffset(sql, to, 'to');
    if (to < from) throw new Error('Statement range end must not precede its start');
    if (from === to) return [];
    return scanPostgresRange(sql, from, to).map(item => item.statement);
  }
}

function scanPostgresRange(sql: string, from: number, to: number): ScannedStatement[] {
  const lineStarts = buildLineStarts(sql);
  const statements: ScannedStatement[] = [];
  let state = LexicalState.Normal;
  let escapeSingleQuote = false;
  let dollarTag = '';
  let blockCommentDepth = 0;
  let segmentFrom = from;
  let executable = false;
  let offset = from;

  while (offset < to) {
    if (state === LexicalState.Normal) {
      const character = sql.charAt(offset);
      if (character === ';') {
        appendStatement(sql, segmentFrom, offset, offset + 1, ';', executable, lineStarts, statements);
        offset += 1;
        segmentFrom = offset;
        executable = false;
        continue;
      }
      if (character === "'") {
        executable = true;
        escapeSingleQuote = isPostgresEscapeStringPrefix(sql, from, offset);
        state = LexicalState.SingleQuote;
        offset += 1;
        continue;
      }
      if (character === '"') {
        executable = true;
        state = LexicalState.DoubleQuote;
        offset += 1;
        continue;
      }
      if (character === '$') {
        const tag = readDollarQuoteTag(sql, from, offset, to);
        if (tag !== null) {
          executable = true;
          dollarTag = tag;
          state = LexicalState.DollarQuote;
          offset += tag.length;
          continue;
        }
      }
      if (character === '-' && offset + 1 < to && sql.charAt(offset + 1) === '-') {
        state = LexicalState.LineComment;
        offset += 2;
        continue;
      }
      if (character === '/' && offset + 1 < to && sql.charAt(offset + 1) === '*') {
        state = LexicalState.BlockComment;
        blockCommentDepth = 1;
        offset += 2;
        continue;
      }
      if (!isWhitespace(character)) executable = true;
      offset += 1;
      continue;
    }

    if (state === LexicalState.DollarQuote) {
      if (sql.charAt(offset) === '$' && offset + dollarTag.length <= to &&
        sql.startsWith(dollarTag, offset)) {
        offset += dollarTag.length;
        dollarTag = '';
        state = LexicalState.Normal;
      } else {
        offset += 1;
      }
      continue;
    }

    if (state === LexicalState.LineComment) {
      if (sql.charAt(offset) === '\n' || sql.charAt(offset) === '\r') state = LexicalState.Normal;
      offset += 1;
      continue;
    }

    if (state === LexicalState.BlockComment) {
      if (sql.charAt(offset) === '/' && offset + 1 < to && sql.charAt(offset + 1) === '*') {
        blockCommentDepth += 1;
        offset += 2;
      } else if (sql.charAt(offset) === '*' && offset + 1 < to && sql.charAt(offset + 1) === '/') {
        blockCommentDepth -= 1;
        offset += 2;
        if (blockCommentDepth === 0) state = LexicalState.Normal;
      } else {
        offset += 1;
      }
      continue;
    }

    if (state === LexicalState.SingleQuote) {
      const character = sql.charAt(offset);
      if (escapeSingleQuote && character === '\\' && offset + 1 < to) {
        offset += 2;
      } else if (character === "'" && offset + 1 < to && sql.charAt(offset + 1) === "'") {
        offset += 2;
      } else if (character === "'") {
        state = LexicalState.Normal;
        escapeSingleQuote = false;
        offset += 1;
      } else {
        offset += 1;
      }
      continue;
    }

    const character = sql.charAt(offset);
    if (character === '"' && offset + 1 < to && sql.charAt(offset + 1) === '"') {
      offset += 2;
    } else if (character === '"') {
      state = LexicalState.Normal;
      offset += 1;
    } else {
      offset += 1;
    }
  }

  appendStatement(sql, segmentFrom, to, to, ';', executable, lineStarts, statements);
  return statements;
}

function isPostgresEscapeStringPrefix(sql: string, minOffset: number, quoteOffset: number): boolean {
  if (quoteOffset <= minOffset) return false;
  const previous = sql.charAt(quoteOffset - 1);
  if (previous !== 'E' && previous !== 'e') return false;
  if (quoteOffset - 1 === minOffset) return true;
  return !/[A-Za-z0-9_$]/.test(sql.charAt(quoteOffset - 2));
}

function readDollarQuoteTag(sql: string, minOffset: number, offset: number, end: number): string | null {
  if (offset + 1 >= end || sql.charAt(offset) !== '$') return null;
  if (offset > minOffset && /[A-Za-z0-9_\u0080-\uffff$]/.test(sql.charAt(offset - 1))) return null;
  if (sql.charAt(offset + 1) === '$') return '$$';
  const first = sql.charAt(offset + 1);
  if (!/[A-Za-z_\u0080-\uffff]/.test(first)) return null;
  for (let cursor = offset + 2; cursor < end; cursor++) {
    const ch = sql.charAt(cursor);
    if (ch === '$') return sql.slice(offset, cursor + 1);
    if (!/[A-Za-z0-9_\u0080-\uffff]/.test(ch)) return null;
  }
  return null;
}

export type ExecutionMode = 'statement' | 'script';

export function planExecution(planner: StatementPlanner, sql: string, mode: ExecutionMode,
  selectionFrom: number, selectionTo: number, cursor: number): PlannedStatement[] {
  if (selectionFrom !== selectionTo) return planner.statementsIn(sql, selectionFrom, selectionTo);
  if (mode === 'script') return planner.statementsIn(sql, 0, sql.length);
  const statement = planner.statementAt(sql, cursor);
  return statement === null ? [] : [statement];
}