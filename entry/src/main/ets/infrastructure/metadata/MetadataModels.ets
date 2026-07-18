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

export interface MetadataCatalogSource {
  listDatabases(profileId: string): Promise<string[]>;
  listObjects(profileId: string, schema: string, objectType: string): Promise<MetadataObject[]>;
  listColumns(profileId: string, schema: string, objectName: string): Promise<MetadataColumn[]>;
}