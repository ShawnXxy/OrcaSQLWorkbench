import type { SQLNamespace } from '@codemirror/lang-sql';

export interface CompletionMetadataObject {
  name: string;
  kind: 'table' | 'view';
  columns: string[];
  columnsLoaded: boolean;
}

export interface CompletionMetadataSnapshot {
  v: 1;
  generation: number;
  schema: string;
  objects: CompletionMetadataObject[];
}

export interface CompletionMetadataRequest {
  schema: string;
  objectName: string;
  generation: number;
  key: string;
}

export function parseCompletionMetadata(json: string): CompletionMetadataSnapshot | null {
  if (json.length === 0) return null;
  if (json.length > 4 * 1024 * 1024) throw new Error('Completion metadata payload is too large');
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error('Invalid completion metadata JSON');
  }
  if (typeof parsed !== 'object' || parsed === null) throw new Error('Invalid completion metadata payload');
  const candidate = parsed as Record<string, unknown>;
  if (candidate.v !== 1) throw new Error('Unsupported completion metadata version');
  if (!Number.isSafeInteger(candidate.generation) || (candidate.generation as number) < 1) {
    throw new Error('Invalid completion metadata generation');
  }
  if (typeof candidate.schema !== 'string' || candidate.schema.length > 512) {
    throw new Error('Invalid completion metadata schema');
  }
  if (!Array.isArray(candidate.objects) || candidate.objects.length > 100000) {
    throw new Error('Invalid completion metadata objects');
  }

  const objects: CompletionMetadataObject[] = [];
  const names = new Set<string>();
  for (const value of candidate.objects) {
    if (typeof value !== 'object' || value === null) throw new Error('Invalid completion metadata object');
    const object = value as Record<string, unknown>;
    if (typeof object.name !== 'string' || object.name.length === 0 || object.name.length > 512 ||
      (object.kind !== 'table' && object.kind !== 'view') || typeof object.columnsLoaded !== 'boolean' ||
      !Array.isArray(object.columns) || object.columns.length > 4096) {
      throw new Error('Invalid completion metadata object');
    }
    if (names.has(object.name)) throw new Error('Duplicate completion metadata object');
    names.add(object.name);
    const columns: string[] = [];
    for (const column of object.columns) {
      if (typeof column !== 'string' || column.length === 0 || column.length > 512) {
        throw new Error('Invalid completion metadata column');
      }
      columns.push(column);
    }
    objects.push({
      name: object.name,
      kind: object.kind,
      columns,
      columnsLoaded: object.columnsLoaded
    });
  }
  return {
    v: 1,
    generation: candidate.generation as number,
    schema: candidate.schema,
    objects
  };
}

export function completionNamespace(snapshot: CompletionMetadataSnapshot | null): SQLNamespace | undefined {
  if (snapshot === null) return undefined;
  const objects: Record<string, SQLNamespace> = Object.create(null) as Record<string, SQLNamespace>;
  for (const object of snapshot.objects) objects[object.name] = object.columns;
  if (snapshot.schema.length === 0) return objects;
  const schemas: Record<string, SQLNamespace> = Object.create(null) as Record<string, SQLNamespace>;
  schemas[snapshot.schema] = objects;
  return schemas;
}

export function completionRequestAt(snapshot: CompletionMetadataSnapshot | null, document: string,
  cursor: number, requested: Set<string>): CompletionMetadataRequest | null {
  if (snapshot === null || cursor < 0 || cursor > document.length) return null;
  const prefix = document.slice(Math.max(0, cursor - 512), cursor);
  const typedName = extractQualifierAtCursor(prefix);
  if (typedName === null) return null;
  const object = findObject(snapshot.objects, typedName);
  if (object === null || object.columnsLoaded) return null;
  const key = snapshot.generation + '\u0000' + snapshot.schema + '\u0000' + object.name;
  if (requested.has(key)) return null;
  requested.add(key);
  return {
    schema: snapshot.schema,
    objectName: object.name,
    generation: snapshot.generation,
    key
  };
}

function extractQualifierAtCursor(prefix: string): string | null {
  const dotMatch = /\.\s*(?:`(?:``|[^`])*|"(?:""|[^"])*|[A-Za-z_$][\w$]*)?$/.exec(prefix);
  if (dotMatch === null || dotMatch.index <= 0) return null;
  const dotIndex = dotMatch.index;
  const closing = prefix.charAt(dotIndex - 1);
  if (closing === '"' || closing === '`') {
    for (let i = dotIndex - 2; i >= 0; i -= 1) {
      if (prefix.charAt(i) === closing) {
        if (i > 0 && prefix.charAt(i - 1) === closing) {
          i -= 1;
          continue;
        }
        const raw = prefix.slice(i + 1, dotIndex - 1);
        return raw.length === 0 ? null : raw.split(closing + closing).join(closing);
      }
    }
    return null;
  }
  let start = dotIndex;
  while (start > 0 && /[\w$]/.test(prefix.charAt(start - 1))) {
    start -= 1;
  }
  if (start === dotIndex) return null;
  const identifier = prefix.slice(start, dotIndex);
  return /^[A-Za-z_$]/.test(identifier) ? identifier : null;
}

function findObject(objects: CompletionMetadataObject[], name: string): CompletionMetadataObject | null {
  for (const object of objects) {
    if (object.name === name) return object;
  }
  const normalized = name.toLowerCase();
  let matched: CompletionMetadataObject | null = null;
  for (const object of objects) {
    if (object.name.toLowerCase() === normalized) {
      if (matched !== null) return null;
      matched = object;
    }
  }
  return matched;
}

export function mergeCompletionMetadata(current: CompletionMetadataSnapshot | null,
  incoming: CompletionMetadataSnapshot | null): CompletionMetadataSnapshot | null {
  if (incoming === null) return current;
  if (current === null || incoming.generation > current.generation || incoming.schema !== current.schema) {
    return incoming;
  }
  if (incoming.generation < current.generation) return current;

  const previous = new Map<string, CompletionMetadataObject>();
  for (const object of current.objects) previous.set(object.name, object);
  const objects: CompletionMetadataObject[] = [];
  const included = new Set<string>();
  for (const object of incoming.objects) {
    const existing = previous.get(object.name);
    objects.push(!object.columnsLoaded && existing?.columnsLoaded === true ? existing : object);
    included.add(object.name);
  }
  for (const object of current.objects) {
    if (!included.has(object.name)) objects.push(object);
  }
  return {
    v: 1,
    generation: incoming.generation,
    schema: incoming.schema,
    objects
  };
}