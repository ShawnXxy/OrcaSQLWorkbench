import { MetadataCatalogSource, MetadataColumn, MetadataForeignKey, MetadataIndex, MetadataObject } from
  './MetadataModels';

export const COMPLETION_METADATA_VERSION: number = 1;
const DEFAULT_TTL_MS: number = 60 * 1000;

export interface MetadataClock {
  now(): number;
}

export type MetadataInvalidationListener =
  (profileId: string, generation: number, schema: string, objectName: string) => void;

export function metadataRefreshToken(profileId: string, generation: number): string {
  if (profileId.length === 0 || !Number.isSafeInteger(generation) || generation < 1) {
    throw new Error('Invalid metadata refresh token.');
  }
  return profileId + ':' + generation;
}

export function metadataRefreshTokenMatchesProfile(token: string, profileId: string): boolean {
  const separator = token.lastIndexOf(':');
  if (separator <= 0 || token.substring(0, separator) !== profileId) return false;
  const encodedGeneration = token.substring(separator + 1);
  const generation = Number(encodedGeneration);
  return Number.isSafeInteger(generation) && generation > 0 && String(generation) === encodedGeneration;
}

class SystemMetadataClock implements MetadataClock {
  now(): number {
    return Date.now();
  }
}

class CacheEntry<T> {
  value: T;
  expiresAt: number;

  constructor(value: T, expiresAt: number) {
    this.value = value;
    this.expiresAt = expiresAt;
  }
}

export class CompletionObjectMetadata {
  name: string = '';
  kind: string = '';
  columns: string[] = [];
  columnsLoaded: boolean = false;
}

export class CompletionMetadataSnapshot {
  v: number = COMPLETION_METADATA_VERSION;
  generation: number = 1;
  schema: string = '';
  objects: CompletionObjectMetadata[] = [];
}

export class MetadataCatalog {
  private source: MetadataCatalogSource;
  private ttlMs: number;
  private clock: MetadataClock;
  private generations: Map<string, number> = new Map();
  private schemaCache: Map<string, CacheEntry<string[]>> = new Map();
  private objectCache: Map<string, CacheEntry<MetadataObject[]>> = new Map();
  private columnCache: Map<string, CacheEntry<MetadataColumn[]>> = new Map();
  private indexCache: Map<string, CacheEntry<MetadataIndex[]>> = new Map();
  private foreignKeyCache: Map<string, CacheEntry<MetadataForeignKey[]>> = new Map();
  private pendingSchemas: Map<string, Promise<string[]>> = new Map();
  private pendingObjects: Map<string, Promise<MetadataObject[]>> = new Map();
  private pendingColumns: Map<string, Promise<MetadataColumn[]>> = new Map();
  private pendingIndexes: Map<string, Promise<MetadataIndex[]>> = new Map();
  private pendingForeignKeys: Map<string, Promise<MetadataForeignKey[]>> = new Map();
  private invalidationListener: MetadataInvalidationListener =
    (profileId: string, generation: number, schema: string, objectName: string): void => {};

  constructor(source: MetadataCatalogSource, ttlMs: number = DEFAULT_TTL_MS,
    clock: MetadataClock = new SystemMetadataClock()) {
    this.source = source;
    this.ttlMs = ttlMs;
    this.clock = clock;
  }

  generation(profileId: string): number {
    const generation = this.generations.get(profileId);
    return generation !== undefined ? generation : 1;
  }

  setInvalidationListener(listener: MetadataInvalidationListener): void {
    this.invalidationListener = listener;
  }

  listSchemas(profileId: string): Promise<string[]> {
    const key = profileId;
    const cached = this.schemaCache.get(key);
    if (cached !== undefined && cached.expiresAt > this.clock.now()) {
      return Promise.resolve(cached.value);
    }
    this.schemaCache.delete(key);
    const generation = this.generation(profileId);
    const pendingKey = generationKey(key, generation);
    const pending = this.pendingSchemas.get(pendingKey);
    if (pending !== undefined) {
      return pending;
    }
    const loading = this.source.listDatabases(profileId).then(
      (schemas: string[]): string[] => {
        this.pendingSchemas.delete(pendingKey);
        if (this.generation(profileId) === generation) {
          this.schemaCache.set(key, new CacheEntry(schemas, this.clock.now() + this.ttlMs));
        }
        return schemas;
      },
      (error: Object): string[] => {
        this.pendingSchemas.delete(pendingKey);
        throw error as Error;
      }
    );
    this.pendingSchemas.set(pendingKey, loading);
    return loading;
  }

  listObjects(profileId: string, schema: string, objectType: string): Promise<MetadataObject[]> {
    const key = objectKey(profileId, schema, objectType);
    const cached = this.objectCache.get(key);
    if (cached !== undefined && cached.expiresAt > this.clock.now()) {
      return Promise.resolve(cached.value);
    }
    this.objectCache.delete(key);
    const generation = this.generation(profileId);
    const pendingKey = generationKey(key, generation);
    const pending = this.pendingObjects.get(pendingKey);
    if (pending !== undefined) {
      return pending;
    }
    const loading = this.source.listObjects(profileId, schema, objectType).then(
      (objects: MetadataObject[]): MetadataObject[] => {
        this.pendingObjects.delete(pendingKey);
        if (this.generation(profileId) === generation) {
          this.objectCache.set(key, new CacheEntry(objects, this.clock.now() + this.ttlMs));
        }
        return objects;
      },
      (error: Object): MetadataObject[] => {
        this.pendingObjects.delete(pendingKey);
        throw error as Error;
      }
    );
    this.pendingObjects.set(pendingKey, loading);
    return loading;
  }

  listColumns(profileId: string, schema: string, objectName: string): Promise<MetadataColumn[]> {
    const key = columnKey(profileId, schema, objectName);
    const cached = this.columnCache.get(key);
    if (cached !== undefined && cached.expiresAt > this.clock.now()) {
      return Promise.resolve(cached.value);
    }
    this.columnCache.delete(key);
    const generation = this.generation(profileId);
    const pendingKey = generationKey(key, generation);
    const pending = this.pendingColumns.get(pendingKey);
    if (pending !== undefined) {
      return pending;
    }
    const loading = this.source.listColumns(profileId, schema, objectName).then(
      (columns: MetadataColumn[]): MetadataColumn[] => {
        this.pendingColumns.delete(pendingKey);
        if (this.generation(profileId) === generation) {
          this.columnCache.set(key, new CacheEntry(columns, this.clock.now() + this.ttlMs));
        }
        return columns;
      },
      (error: Object): MetadataColumn[] => {
        this.pendingColumns.delete(pendingKey);
        throw error as Error;
      }
    );
    this.pendingColumns.set(pendingKey, loading);
    return loading;
  }

  listIndexes(profileId: string, schema: string, objectName: string): Promise<MetadataIndex[]> {
    const key = columnKey(profileId, schema, objectName);
    const cached = this.indexCache.get(key);
    if (cached !== undefined && cached.expiresAt > this.clock.now()) {
      return Promise.resolve(cached.value);
    }
    this.indexCache.delete(key);
    const generation = this.generation(profileId);
    const pendingKey = generationKey(key, generation);
    const pending = this.pendingIndexes.get(pendingKey);
    if (pending !== undefined) {
      return pending;
    }
    const loading = this.source.listIndexes(profileId, schema, objectName).then(
      (indexes: MetadataIndex[]): MetadataIndex[] => {
        this.pendingIndexes.delete(pendingKey);
        if (this.generation(profileId) === generation) {
          this.indexCache.set(key, new CacheEntry(indexes, this.clock.now() + this.ttlMs));
        }
        return indexes;
      },
      (error: Object): MetadataIndex[] => {
        this.pendingIndexes.delete(pendingKey);
        throw error as Error;
      }
    );
    this.pendingIndexes.set(pendingKey, loading);
    return loading;
  }

  listForeignKeys(profileId: string, schema: string, objectName: string): Promise<MetadataForeignKey[]> {
    const key = columnKey(profileId, schema, objectName);
    const cached = this.foreignKeyCache.get(key);
    if (cached !== undefined && cached.expiresAt > this.clock.now()) {
      return Promise.resolve(cached.value);
    }
    this.foreignKeyCache.delete(key);
    const generation = this.generation(profileId);
    const pendingKey = generationKey(key, generation);
    const pending = this.pendingForeignKeys.get(pendingKey);
    if (pending !== undefined) {
      return pending;
    }
    const loading = this.source.listForeignKeys(profileId, schema, objectName).then(
      (foreignKeys: MetadataForeignKey[]): MetadataForeignKey[] => {
        this.pendingForeignKeys.delete(pendingKey);
        if (this.generation(profileId) === generation) {
          this.foreignKeyCache.set(key, new CacheEntry(foreignKeys, this.clock.now() + this.ttlMs));
        }
        return foreignKeys;
      },
      (error: Object): MetadataForeignKey[] => {
        this.pendingForeignKeys.delete(pendingKey);
        throw error as Error;
      }
    );
    this.pendingForeignKeys.set(pendingKey, loading);
    return loading;
  }

  async completionSnapshot(profileId: string, schema: string,
    requestedObject: string = ''): Promise<CompletionMetadataSnapshot> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const generation = this.generation(profileId);
      if (schema.length === 0) {
        const empty = new CompletionMetadataSnapshot();
        empty.generation = generation;
        return empty;
      }
      const tables = await this.listObjects(profileId, schema, 'tables');
      const views = await this.listObjects(profileId, schema, 'views');
      if (requestedObject.length > 0 && containsObject(tables, views, requestedObject)) {
        await this.listColumns(profileId, schema, requestedObject);
      }
      if (generation !== this.generation(profileId)) continue;

      const snapshot = new CompletionMetadataSnapshot();
      snapshot.generation = generation;
      snapshot.schema = schema;
      appendCompletionObjects(snapshot.objects, tables, 'table', profileId, schema, this.columnCache, this.clock.now());
      appendCompletionObjects(snapshot.objects, views, 'view', profileId, schema, this.columnCache, this.clock.now());
      return snapshot;
    }
    throw new Error('Metadata changed repeatedly while building completion snapshot.');
  }

  async completionSnapshotJson(profileId: string, schema: string,
    requestedObject: string = ''): Promise<string> {
    return JSON.stringify(await this.completionSnapshot(profileId, schema, requestedObject));
  }

  invalidateColumns(profileId: string, schema: string, objectName: string): void {
    this.invalidateTable(profileId, schema, objectName);
  }

  invalidateTable(profileId: string, schema: string, objectName: string): void {
    this.bumpGeneration(profileId, schema, objectName);
    this.columnCache.delete(columnKey(profileId, schema, objectName));
    this.indexCache.delete(columnKey(profileId, schema, objectName));
    this.foreignKeyCache.delete(columnKey(profileId, schema, objectName));
  }

  invalidateSchema(profileId: string, schema: string): void {
    this.bumpGeneration(profileId, schema, '');
    deleteMatching(this.objectCache, profileSchemaPrefix(profileId, schema));
    deleteMatching(this.columnCache, profileSchemaPrefix(profileId, schema));
    deleteMatching(this.indexCache, profileSchemaPrefix(profileId, schema));
    deleteMatching(this.foreignKeyCache, profileSchemaPrefix(profileId, schema));
  }

  invalidateProfile(profileId: string): void {
    this.bumpGeneration(profileId, '', '');
    const prefix = profilePrefix(profileId);
    this.schemaCache.delete(profileId);
    deleteMatching(this.objectCache, prefix);
    deleteMatching(this.columnCache, prefix);
    deleteMatching(this.indexCache, prefix);
    deleteMatching(this.foreignKeyCache, prefix);
  }

  private bumpGeneration(profileId: string, schema: string, objectName: string): void {
    const generation = this.generation(profileId) + 1;
    this.generations.set(profileId, generation);
    this.invalidationListener(profileId, generation, schema, objectName);
  }
}

function appendCompletionObjects(output: CompletionObjectMetadata[], objects: MetadataObject[], kind: string,
  profileId: string, schema: string, columns: Map<string, CacheEntry<MetadataColumn[]>>, now: number): void {
  for (const object of objects) {
    const metadata = new CompletionObjectMetadata();
    metadata.name = object.name;
    metadata.kind = kind;
    const cached = columns.get(columnKey(profileId, schema, object.name));
    if (cached !== undefined && cached.expiresAt > now) {
      metadata.columnsLoaded = true;
      for (const column of cached.value) {
        metadata.columns.push(column.name);
      }
    }
    output.push(metadata);
  }
}

function containsObject(tables: MetadataObject[], views: MetadataObject[], objectName: string): boolean {
  for (const object of tables) {
    if (object.name === objectName) return true;
  }
  for (const object of views) {
    if (object.name === objectName) return true;
  }
  return false;
}

function profilePrefix(profileId: string): string {
  return cachePath([profileId]);
}

function profileSchemaPrefix(profileId: string, schema: string): string {
  return cachePath([profileId, schema]);
}

function objectKey(profileId: string, schema: string, objectType: string): string {
  return cachePath([profileId, schema, objectType]);
}

function columnKey(profileId: string, schema: string, objectName: string): string {
  return cachePath([profileId, schema, objectName]);
}

function generationKey(key: string, generation: number): string {
  return cachePath([key, String(generation)]);
}

function cachePath(segments: string[]): string {
  let key = '';
  for (const segment of segments) {
    key += String(segment.length) + ':' + segment;
  }
  return key;
}

function deleteMatching<T>(cache: Map<string, T>, prefix: string): void {
  const keys: string[] = [];
  cache.forEach((value: T, key: string): void => {
    if (key.startsWith(prefix)) keys.push(key);
  });
  for (const key of keys) cache.delete(key);
}