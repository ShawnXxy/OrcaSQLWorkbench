import { TreeKind, TreeRow } from '../../object-browser/model/ObjectTree';
import { SqlDialectProfile } from '../model/SqlDialectProfile';

export function qualifiedObjectName(row: TreeRow, dialect: SqlDialectProfile): string {
  if (row.kind === TreeKind.Database) {
    return quoteIdentifier(row.schema.length > 0 ? row.schema : row.label, dialect);
  }
  if (row.schema.length === 0 || row.label.length === 0 || row.kind === TreeKind.Connection ||
    row.kind === TreeKind.SystemGroup || row.kind === TreeKind.ObjectGroup ||
    row.kind === TreeKind.TableDetailGroup || row.kind === TreeKind.Column ||
    row.kind === TreeKind.Index || row.kind === TreeKind.ForeignKey) {
    throw new Error('The selected navigator row has no qualified SQL name.');
  }
  return quoteIdentifier(row.schema, dialect) + '.' + quoteIdentifier(row.label, dialect);
}

export function selectFirstRowsSql(row: TreeRow, dialect: SqlDialectProfile,
  maxRows: number): string {
  if ((row.kind !== TreeKind.Table && row.kind !== TreeKind.View) ||
    !Number.isSafeInteger(maxRows) || maxRows < 1 || maxRows > 10000) {
    throw new Error('Select first rows requires a table or view and a bounded row count.');
  }
  return 'SELECT *\nFROM ' + qualifiedObjectName(row, dialect) + '\nLIMIT ' + maxRows + ';';
}

function quoteIdentifier(identifier: string, dialect: SqlDialectProfile): string {
  if (identifier.length === 0 || dialect.identifierOpen.length === 0 ||
    dialect.identifierClose.length === 0) {
    throw new Error('Identifier quoting is unavailable.');
  }
  const escaped = identifier.split(dialect.identifierClose)
    .join(dialect.identifierClose + dialect.identifierClose);
  return dialect.identifierOpen + escaped + dialect.identifierClose;
}