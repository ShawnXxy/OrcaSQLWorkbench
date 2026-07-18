import { DatabaseContext } from '../model/DatabaseContext';

export enum DbObjectKind {
  Table = 'table',
  View = 'view',
  Routine = 'routine',
  Trigger = 'trigger',
  Event = 'event'
}

export class CatalogInfo {
  name: string = '';
}

export class SchemaInfo {
  catalog: string = '';
  name: string = '';
  system: boolean = false;
}

export class DbObjectInfo {
  context: DatabaseContext = new DatabaseContext();
  name: string = '';
  kind: DbObjectKind = DbObjectKind.Table;
  subtype: string = '';
}

export class ColumnInfo {
  context: DatabaseContext = new DatabaseContext();
  objectName: string = '';
  name: string = '';
  nativeTypeName: string = '';
  ordinal: number = 0;
  nullable: boolean = true;
}
