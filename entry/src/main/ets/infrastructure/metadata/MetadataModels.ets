export class MetadataObject {
  name: string = '';
  sub: string = '';
}

export class MetadataColumn {
  name: string = '';
  nativeTypeName: string = '';
  ordinal: number = 0;
  nullable: boolean = true;
}

export class MetadataIndexColumn {
  name: string = '';
  ordinal: number = 0;
}

export class MetadataIndex {
  name: string = '';
  unique: boolean = false;
  primary: boolean = false;
  columns: MetadataIndexColumn[] = [];
}

export class MetadataForeignKeyColumn {
  localName: string = '';
  referencedName: string = '';
  ordinal: number = 0;
}

export class MetadataForeignKey {
  name: string = '';
  referencedSchema: string = '';
  referencedTable: string = '';
  columns: MetadataForeignKeyColumn[] = [];
}

export interface MetadataCatalogSource {
  listDatabases(profileId: string): Promise<string[]>;
  listObjects(profileId: string, schema: string, objectType: string): Promise<MetadataObject[]>;
  listColumns(profileId: string, schema: string, objectName: string): Promise<MetadataColumn[]>;
  listIndexes(profileId: string, schema: string, objectName: string): Promise<MetadataIndex[]>;
  listForeignKeys(profileId: string, schema: string, objectName: string): Promise<MetadataForeignKey[]>;
}