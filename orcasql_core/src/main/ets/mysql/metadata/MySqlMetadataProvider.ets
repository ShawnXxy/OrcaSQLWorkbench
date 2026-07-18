import { DbConnection } from '../../core/connection/DbConnection';
import { DatabaseContext } from '../../core/model/DatabaseContext';
import { CatalogInfo, SchemaInfo, DbObjectKind, DbObjectInfo, ColumnInfo } from '../../core/metadata/Metadata';
import { MetadataProvider } from '../../core/metadata/MetadataProvider';
import { OrcaSqlError } from '../../core/model/OrcaSqlError';
import { SqlValue } from '../../core/model/QueryResult';

const SYSTEM_SCHEMAS: string[] = ['information_schema', 'mysql', 'performance_schema', 'sys'];

export class MySqlMetadataProvider implements MetadataProvider {
  private connection: DbConnection;

  constructor(connection: DbConnection) {
    this.connection = connection;
  }

  async listCatalogs(): Promise<CatalogInfo[]> {
    const schemas = await this.listSchemas('');
    const catalogs: CatalogInfo[] = [];
    for (const schema of schemas) {
      const catalog = new CatalogInfo();
      catalog.name = schema.name;
      catalogs.push(catalog);
    }
    return catalogs;
  }

  async listSchemas(catalog: string): Promise<SchemaInfo[]> {
    const result = await this.connection.query('SHOW DATABASES');
    const schemas: SchemaInfo[] = [];
    for (const row of result.rows) {
      const schema = new SchemaInfo();
      schema.catalog = catalog;
      schema.name = valueAsString(row[0]);
      schema.system = isSystemSchema(schema.name);
      schemas.push(schema);
    }
    return schemas;
  }

  async listObjects(context: DatabaseContext, kind: DbObjectKind): Promise<DbObjectInfo[]> {
    const result = await this.connection.query(objectQuery(kind, context.schema));
    const objects: DbObjectInfo[] = [];
    for (const row of result.rows) {
      const object = new DbObjectInfo();
      object.context = context.clone();
      object.name = valueAsString(row[0]);
      object.kind = kind;
      if (kind === DbObjectKind.Routine && row.length > 1) {
        object.subtype = valueAsString(row[1]);
      }
      objects.push(object);
    }
    return objects;
  }

  async listColumns(context: DatabaseContext, objectName: string): Promise<ColumnInfo[]> {
    const schema = escapeString(context.schema);
    const table = escapeString(objectName);
    const sql = 'SELECT COLUMN_NAME, DATA_TYPE, ORDINAL_POSITION, IS_NULLABLE ' +
      'FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ' + schema +
      ' AND TABLE_NAME = ' + table + ' ORDER BY ORDINAL_POSITION';
    const result = await this.connection.query(sql);
    const columns: ColumnInfo[] = [];
    for (const row of result.rows) {
      const column = new ColumnInfo();
      column.context = context.clone();
      column.objectName = objectName;
      column.name = valueAsString(row[0]);
      column.nativeTypeName = valueAsString(row[1]);
      column.ordinal = valueAsNumber(row[2]);
      column.nullable = row.length > 3 && valueAsString(row[3]) === 'YES';
      columns.push(column);
    }
    return columns;
  }
}

function objectQuery(kind: DbObjectKind, schema: string): string {
  const escapedSchema = escapeString(schema);
  if (kind === DbObjectKind.Table) {
    return 'SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ' + escapedSchema +
      " AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME";
  }
  if (kind === DbObjectKind.View) {
    return 'SELECT TABLE_NAME FROM information_schema.VIEWS WHERE TABLE_SCHEMA = ' + escapedSchema +
      ' ORDER BY TABLE_NAME';
  }
  if (kind === DbObjectKind.Routine) {
    return 'SELECT ROUTINE_NAME, ROUTINE_TYPE FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = ' +
      escapedSchema + ' ORDER BY ROUTINE_NAME';
  }
  if (kind === DbObjectKind.Trigger) {
    return 'SELECT TRIGGER_NAME FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = ' + escapedSchema +
      ' ORDER BY TRIGGER_NAME';
  }
  if (kind === DbObjectKind.Event) {
    return 'SELECT EVENT_NAME FROM information_schema.EVENTS WHERE EVENT_SCHEMA = ' + escapedSchema +
      ' ORDER BY EVENT_NAME';
  }
  throw OrcaSqlError.validation('Unsupported metadata object kind: ' + String(kind));
}

function escapeString(value: string): string {
  return "'" + value.replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
}

function isSystemSchema(name: string): boolean {
  const normalized = name.toLowerCase();
  for (const systemSchema of SYSTEM_SCHEMAS) {
    if (systemSchema === normalized) {
      return true;
    }
  }
  return false;
}

function valueAsString(value: SqlValue): string {
  return value === null ? '' : (typeof value === 'string' ? value : String(value));
}

function valueAsNumber(value: SqlValue): number {
  if (value === null) {
    return 0;
  }
  if (typeof value === 'number') {
    return value;
  }
  return Number(valueAsString(value));
}
