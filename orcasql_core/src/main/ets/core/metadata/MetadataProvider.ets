import { DatabaseContext } from '../model/DatabaseContext';
import { CatalogInfo, SchemaInfo, DbObjectKind, DbObjectInfo, ColumnInfo } from './Metadata';

export interface MetadataProvider {
  listCatalogs(): Promise<CatalogInfo[]>;
  listSchemas(catalog: string): Promise<SchemaInfo[]>;
  listObjects(context: DatabaseContext, kind: DbObjectKind): Promise<DbObjectInfo[]>;
  listColumns(context: DatabaseContext, objectName: string): Promise<ColumnInfo[]>;
}
