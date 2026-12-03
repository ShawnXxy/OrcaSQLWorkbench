import { format } from 'sql-formatter';
import { PlannedStatement, StatementPlanner } from './statement-planner';

export interface FormatEdit {
  from: number;
  to: number;
  text: string;
}

export type SqlKeywordCase = 'upper' | 'lower';
export type SqlFormatterLanguage = 'mysql' | 'postgresql';

export function formatSelectionOrCurrentStatement(document: string, selectionFrom: number,
  selectionTo: number, cursor: number, planner: StatementPlanner,
  keywordCase: SqlKeywordCase = 'upper',
  language: SqlFormatterLanguage = 'mysql'): FormatEdit {
  if (selectionFrom !== selectionTo) {
    return formatSqlRange(document, selectionFrom, selectionTo, planner, undefined, keywordCase, language);
  }
  const statement = planner.statementAt(document, cursor);
  if (statement === null) throw new Error('No executable statement to format');
  return formatSqlRange(document, statement.range.from, statement.range.to, planner, statement, keywordCase, language);
}

export function formatMySqlRange(document: string, from: number, to: number,
  planner: StatementPlanner, knownStatement?: PlannedStatement,
  keywordCase: SqlKeywordCase = 'upper'): FormatEdit {
  return formatSqlRange(document, from, to, planner, knownStatement, keywordCase, 'mysql');
}

export function formatSqlRange(document: string, from: number, to: number,
  planner: StatementPlanner, knownStatement?: PlannedStatement,
  keywordCase: SqlKeywordCase = 'upper',
  language: SqlFormatterLanguage = 'mysql'): FormatEdit {
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to <= from || to > document.length) {
    throw new Error('Invalid SQL formatting range');
  }
  const source = document.slice(from, to);
  const statements = knownStatement === undefined ? planner.statementsIn(document, from, to) : [knownStatement];
  if (language === 'mysql') {
    if (/^\s*DELIMITER\s+/im.test(source) ||
      /\bCREATE\s+(PROCEDURE|FUNCTION|TRIGGER|EVENT)\b/i.test(source) ||
      statements.some(statement => statement.delimiter !== ';')) {
      throw new Error('Formatting unavailable for stored-program or custom-delimiter regions');
    }
  } else {
    if (/\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:PROCEDURE|FUNCTION|TRIGGER)\b/i.test(source) ||
      /^\s*DO\s+\$/im.test(source)) {
      throw new Error('Formatting unavailable for stored-program or custom-delimiter regions');
    }
  }
  return {
    from,
    to,
    text: format(source, { language, keywordCase })
  };
}