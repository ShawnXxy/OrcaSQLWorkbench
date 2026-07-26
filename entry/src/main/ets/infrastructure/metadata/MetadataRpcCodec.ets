import { MetadataColumn, MetadataObject } from './MetadataModels';

const MAX_METADATA_JSON_CHARS: number = 4 * 1024 * 1024;
const MAX_SCHEMAS: number = 100000;
const MAX_OBJECTS: number = 100000;
const MAX_COLUMNS: number = 4096;
const MAX_IDENTIFIER_CHARS: number = 512;

export function decodeMetadataSchemas(json: string): string[] {
  ensurePayloadSize(json);
  let parsed: string[];
  try {
    parsed = JSON.parse(json) as string[];
  } catch (error) {
    throw new Error('Invalid schema metadata JSON.');
  }
  if (!Array.isArray(parsed) || parsed.length > MAX_SCHEMAS) {
    throw new Error('Invalid schema metadata payload.');
  }
  const schemas: string[] = [];
  for (const value of parsed) {
    if (!validIdentifier(value)) throw new Error('Invalid schema metadata value.');
    schemas.push(value);
  }
  return schemas;
}

export function decodeMetadataObjects(json: string): MetadataObject[] {
  ensurePayloadSize(json);
  let parsed: MetadataObject[];
  try {
    parsed = JSON.parse(json) as MetadataObject[];
  } catch (error) {
    throw new Error('Invalid object metadata JSON.');
  }
  if (!Array.isArray(parsed) || parsed.length > MAX_OBJECTS) {
    throw new Error('Invalid object metadata payload.');
  }
  const objects: MetadataObject[] = [];
  for (const value of parsed) {
    if (value === null || !validIdentifier(value.name) || typeof value.sub !== 'string' ||
      value.sub.length > MAX_IDENTIFIER_CHARS) {
      throw new Error('Invalid object metadata value.');
    }
    const object = new MetadataObject();
    object.name = value.name;
    object.sub = value.sub;
    objects.push(object);
  }
  return objects;
}

export function decodeMetadataColumns(json: string): MetadataColumn[] {
  ensurePayloadSize(json);
  let parsed: MetadataColumn[];
  try {
    parsed = JSON.parse(json) as MetadataColumn[];
  } catch (error) {
    throw new Error('Invalid column metadata JSON.');
  }
  if (!Array.isArray(parsed) || parsed.length > MAX_COLUMNS) {
    throw new Error('Invalid column metadata payload.');
  }
  const columns: MetadataColumn[] = [];
  let previousOrdinal = 0;
  for (const value of parsed) {
    if (value === null || !validIdentifier(value.name) || typeof value.nativeTypeName !== 'string' ||
      value.nativeTypeName.length === 0 || value.nativeTypeName.length > MAX_IDENTIFIER_CHARS ||
      !Number.isSafeInteger(value.ordinal) || value.ordinal < 1 || value.ordinal <= previousOrdinal ||
      typeof value.nullable !== 'boolean') {
      throw new Error('Invalid column metadata value.');
    }
    const column = new MetadataColumn();
    column.name = value.name;
    column.nativeTypeName = value.nativeTypeName;
    column.ordinal = value.ordinal;
    column.nullable = value.nullable;
    columns.push(column);
    previousOrdinal = value.ordinal;
  }
  return columns;
}

function ensurePayloadSize(json: string): void {
  if (json.length === 0 || json.length > MAX_METADATA_JSON_CHARS) {
    throw new Error('Metadata response exceeds the transport budget.');
  }
}

function validIdentifier(value: string): boolean {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_IDENTIFIER_CHARS;
}