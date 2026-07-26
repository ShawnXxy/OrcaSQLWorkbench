import { util } from '@kit.ArkTS';
import { fileIo } from '@kit.CoreFileKit';

export const MAX_SQL_DOCUMENT_BYTES: number = 16 * 1024 * 1024;

export class SqlDocumentFileService {
  read(documentUri: string): string {
    const file = fileIo.openSync(documentUri, fileIo.OpenMode.READ_ONLY);
    try {
      const size = fileIo.statSync(file.fd).size;
      if (!Number.isSafeInteger(size) || size < 0 || size > MAX_SQL_DOCUMENT_BYTES) {
        throw new Error('SQL document exceeds the 16 MB editor limit.');
      }
      if (size === 0) return '';
      const buffer = new ArrayBuffer(size);
      const read = fileIo.readSync(file.fd, buffer, { offset: 0, length: size });
      if (read !== size) throw new Error('SQL document could not be read completely.');
      return util.TextDecoder.create('utf-8').decodeToString(new Uint8Array(buffer));
    } finally {
      fileIo.closeSync(file);
    }
  }

  write(documentUri: string, text: string): void {
    const encoded = new util.TextEncoder().encodeInto(text);
    if (encoded.length > MAX_SQL_DOCUMENT_BYTES) {
      throw new Error('SQL document exceeds the 16 MB editor limit.');
    }
    const file = fileIo.openSync(documentUri,
      fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
    try {
      const written = fileIo.writeSync(file.fd, encoded.buffer);
      if (written !== encoded.length) throw new Error('SQL document could not be written completely.');
      fileIo.fsyncSync(file.fd);
    } finally {
      fileIo.closeSync(file);
    }
  }
}

export function sqlDocumentTitle(documentUri: string): string {
  const pathEnd = firstSuffixIndex(documentUri);
  const path = documentUri.substring(0, pathEnd);
  const slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  const encodedName = path.substring(slash + 1);
  if (encodedName.length === 0) return 'Query.sql';
  try {
    return decodeURIComponent(encodedName);
  } catch (error) {
    return encodedName;
  }
}

function firstSuffixIndex(value: string): number {
  const query = value.indexOf('?');
  const fragment = value.indexOf('#');
  if (query < 0) return fragment < 0 ? value.length : fragment;
  if (fragment < 0) return query;
  return Math.min(query, fragment);
}