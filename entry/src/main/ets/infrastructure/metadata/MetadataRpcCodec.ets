import { ForeignKeyInfo, IndexInfo } from '@arkdb/mysql';
import { MetadataColumn, MetadataForeignKey, MetadataForeignKeyColumn, MetadataIndex, MetadataIndexColumn,
  MetadataObject } from './MetadataModels';

const MAX_METADATA_JSON_CHARS: number = 4 * 1024 * 1024;
const MAX_SCHEMAS: number = 100000;
const MAX_OBJECTS: number = 100000;
const MAX_COLUMNS: number = 4096;
const MAX_TABLE_DETAILS: number = 10000;
const MAX_DETAIL_COLUMNS: number = 1024;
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

export function decodeMetadataIndexes(json: string): MetadataIndex[] {
  ensurePayloadSize(json);
  let parsed: MetadataIndex[];
  try {
    parsed = JSON.parse(json) as MetadataIndex[];
  } catch (error) {
    throw new Error('Invalid index metadata JSON.');
  }
  if (!Array.isArray(parsed) || parsed.length > MAX_TABLE_DETAILS) {
    throw new Error('Invalid index metadata payload.');
  }
  const indexes: MetadataIndex[] = [];
  for (const value of parsed) {
    if (value === null || !validIdentifier(value.name) || typeof value.unique !== 'boolean' ||
      typeof value.primary !== 'boolean' || (value.primary && !value.unique) || !Array.isArray(value.columns) ||
      value.columns.length === 0 || value.columns.length > MAX_DETAIL_COLUMNS) {
      throw new Error('Invalid index metadata value.');
    }
    const index = new MetadataIndex();
    index.name = value.name;
    index.unique = value.unique;
    index.primary = value.primary;
    let previousOrdinal = 0;
    for (const valueColumn of value.columns) {
      if (valueColumn === null || !validIdentifier(valueColumn.name) ||
        !Number.isSafeInteger(valueColumn.ordinal) || valueColumn.ordinal < 1 ||
        valueColumn.ordinal <= previousOrdinal) {
        throw new Error('Invalid index column metadata value.');
      }
      const column = new MetadataIndexColumn();
      column.name = valueColumn.name;
      column.ordinal = valueColumn.ordinal;
      index.columns.push(column);
      previousOrdinal = valueColumn.ordinal;
    }
    indexes.push(index);
  }
  return indexes;
}

export function decodeMetadataForeignKeys(json: string): MetadataForeignKey[] {
  ensurePayloadSize(json);
  let parsed: MetadataForeignKey[];
  try {
    parsed = JSON.parse(json) as MetadataForeignKey[];
  } catch (error) {
    throw new Error('Invalid foreign-key metadata JSON.');
  }
  if (!Array.isArray(parsed) || parsed.length > MAX_TABLE_DETAILS) {
    throw new Error('Invalid foreign-key metadata payload.');
  }
  const foreignKeys: MetadataForeignKey[] = [];
  for (const value of parsed) {
    if (value === null || !validIdentifier(value.name) || !validIdentifier(value.referencedSchema) ||
      !validIdentifier(value.referencedTable) || !Array.isArray(value.columns) ||
      value.columns.length === 0 || value.columns.length > MAX_DETAIL_COLUMNS) {
      throw new Error('Invalid foreign-key metadata value.');
    }
    const foreignKey = new MetadataForeignKey();
    foreignKey.name = value.name;
    foreignKey.referencedSchema = value.referencedSchema;
    foreignKey.referencedTable = value.referencedTable;
    let previousOrdinal = 0;
    for (const valueColumn of value.columns) {
      if (valueColumn === null || !validIdentifier(valueColumn.localName) ||
        !validIdentifier(valueColumn.referencedName) || !Number.isSafeInteger(valueColumn.ordinal) ||
        valueColumn.ordinal < 1 || valueColumn.ordinal <= previousOrdinal) {
        throw new Error('Invalid foreign-key column metadata value.');
      }
      const column = new MetadataForeignKeyColumn();
      column.localName = valueColumn.localName;
      column.referencedName = valueColumn.referencedName;
      column.ordinal = valueColumn.ordinal;
      foreignKey.columns.push(column);
      previousOrdinal = valueColumn.ordinal;
    }
    foreignKeys.push(foreignKey);
  }
  return foreignKeys;
}

export function encodeMetadataIndexes(values: IndexInfo[]): string {
  if (values.length > MAX_TABLE_DETAILS) {
    throw new Error('Invalid index metadata payload.');
  }
  const encodedIndexes: string[] = [];
  let encodedChars = 2;
  for (const value of values) {
    if (value === null || !validIdentifier(value.name) || typeof value.unique !== 'boolean' ||
      typeof value.primary !== 'boolean' || (value.primary && !value.unique) ||
      !Array.isArray(value.columns) || value.columns.length === 0 ||
      value.columns.length > MAX_DETAIL_COLUMNS) {
      throw new Error('Invalid index metadata value.');
    }
    const index = new MetadataIndex();
    index.name = value.name;
    index.unique = value.unique;
    index.primary = value.primary;
    let previousOrdinal = 0;
    for (const valueColumn of value.columns) {
      if (valueColumn === null || !validIdentifier(valueColumn.name) ||
        !Number.isSafeInteger(valueColumn.ordinal) || valueColumn.ordinal < 1 ||
        valueColumn.ordinal <= previousOrdinal) {
        throw new Error('Invalid index column metadata value.');
      }
      const column = new MetadataIndexColumn();
      column.name = valueColumn.name;
      column.ordinal = valueColumn.ordinal;
      index.columns.push(column);
      previousOrdinal = valueColumn.ordinal;
    }
    const encoded = JSON.stringify(index);
    encodedChars += encoded.length + (encodedIndexes.length > 0 ? 1 : 0);
    if (encodedChars > MAX_METADATA_JSON_CHARS) {
      throw new Error('Metadata response exceeds the transport budget.');
    }
    encodedIndexes.push(encoded);
  }
  return '[' + encodedIndexes.join(',') + ']';
}

export function encodeMetadataForeignKeys(values: ForeignKeyInfo[]): string {
  if (values.length > MAX_TABLE_DETAILS) {
    throw new Error('Invalid foreign-key metadata payload.');
  }
  const encodedForeignKeys: string[] = [];
  let encodedChars = 2;
  for (const value of values) {
    if (value === null || !validIdentifier(value.name) || !validIdentifier(value.referencedSchema) ||
      !validIdentifier(value.referencedTable) || !Array.isArray(value.columns) ||
      value.columns.length === 0 || value.columns.length > MAX_DETAIL_COLUMNS) {
      throw new Error('Invalid foreign-key metadata value.');
    }
    const foreignKey = new MetadataForeignKey();
    foreignKey.name = value.name;
    foreignKey.referencedSchema = value.referencedSchema;
    foreignKey.referencedTable = value.referencedTable;
    let previousOrdinal = 0;
    for (const valueColumn of value.columns) {
      if (valueColumn === null || !validIdentifier(valueColumn.localName) ||
        !validIdentifier(valueColumn.referencedName) || !Number.isSafeInteger(valueColumn.ordinal) ||
        valueColumn.ordinal < 1 || valueColumn.ordinal <= previousOrdinal) {
        throw new Error('Invalid foreign-key column metadata value.');
      }
      const column = new MetadataForeignKeyColumn();
      column.localName = valueColumn.localName;
      column.referencedName = valueColumn.referencedName;
      column.ordinal = valueColumn.ordinal;
      foreignKey.columns.push(column);
      previousOrdinal = valueColumn.ordinal;
    }
    const encoded = JSON.stringify(foreignKey);
    encodedChars += encoded.length + (encodedForeignKeys.length > 0 ? 1 : 0);
    if (encodedChars > MAX_METADATA_JSON_CHARS) {
      throw new Error('Metadata response exceeds the transport budget.');
    }
    encodedForeignKeys.push(encoded);
  }
  return '[' + encodedForeignKeys.join(',') + ']';
}

function ensurePayloadSize(json: string): void {
  if (json.length === 0 || json.length > MAX_METADATA_JSON_CHARS) {
    throw new Error('Metadata response exceeds the transport budget.');
  }
}

function validIdentifier(value: string): boolean {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_IDENTIFIER_CHARS;
}