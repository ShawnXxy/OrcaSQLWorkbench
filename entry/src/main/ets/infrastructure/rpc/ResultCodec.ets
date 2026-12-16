import type { CoreSqlValue as SqlValue } from '@arkdb/mysql';

const RESULT_CODEC_VERSION: number = 1;
const BASE64_ALPHABET: string = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const MAX_CHUNK_JSON_CHARS: number = 4 * 1024 * 1024;
const MAX_CHUNK_ROWS: number = 200;

interface TaggedSqlValue {
  t: string;
  v?: string | number | boolean;
}

interface TaggedRowsPayload {
  v: number;
  rows: TaggedSqlValue[][];
}

export class ResultCodec {
  static encodeRows(rows: SqlValue[][]): string {
    const encodedRows: TaggedSqlValue[][] = [];
    for (const row of rows) {
      const encodedRow: TaggedSqlValue[] = [];
      for (const value of row) {
        encodedRow.push(ResultCodec.encodeValue(value));
      }
      encodedRows.push(encodedRow);
    }
    const payload: TaggedRowsPayload = {
      v: RESULT_CODEC_VERSION,
      rows: encodedRows
    };
    return JSON.stringify(payload);
  }

  static decodeRows(json: string, expectedColumnCount: number = -1): SqlValue[][] {
    if (json.length === 0 || json.length > MAX_CHUNK_JSON_CHARS ||
      (expectedColumnCount !== -1 &&
        (!Number.isSafeInteger(expectedColumnCount) || expectedColumnCount < 0))) {
      throw new Error('Invalid result codec transport budget.');
    }
    let payload: TaggedRowsPayload;
    try {
      payload = JSON.parse(json) as TaggedRowsPayload;
    } catch (error) {
      throw new Error('Invalid result codec JSON.');
    }
    if (payload === null || payload.v !== RESULT_CODEC_VERSION || !Array.isArray(payload.rows) ||
      payload.rows.length > MAX_CHUNK_ROWS) {
      throw new Error('Unsupported result codec version or payload.');
    }

    const rows: SqlValue[][] = [];
    for (const encodedRow of payload.rows) {
      if (!Array.isArray(encodedRow)) {
        throw new Error('Invalid result codec row.');
      }
      if (expectedColumnCount >= 0 && encodedRow.length !== expectedColumnCount) {
        throw new Error('Result row column count does not match metadata.');
      }
      const row: SqlValue[] = [];
      for (const encoded of encodedRow) {
        row.push(ResultCodec.decodeValue(encoded));
      }
      rows.push(row);
    }
    return rows;
  }

  static encodeInt64(value: bigint): string {
    return value.toString(10);
  }

  static decodeInt64(value: string): bigint {
    if (!/^-?\d+$/.test(value)) {
      throw new Error('Invalid decimal integer in result codec.');
    }
    return BigInt(value);
  }

  private static encodeValue(value: SqlValue): TaggedSqlValue {
    if (value === null) {
      return { t: 'null' };
    }
    if (typeof value === 'boolean') {
      return { t: 'bool', v: value };
    }
    if (typeof value === 'string') {
      return { t: 'str', v: value };
    }
    if (typeof value === 'bigint') {
      return { t: 'i64', v: ResultCodec.encodeInt64(value) };
    }
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) {
        throw new Error('Non-finite number in SQL result.');
      }
      return { t: 'num', v: value };
    }
    if (value instanceof Uint8Array) {
      return { t: 'bin', v: encodeBase64(value) };
    }
    throw new Error('Unsupported SQL value in result codec.');
  }

  private static decodeValue(encoded: TaggedSqlValue): SqlValue {
    if (encoded === null || typeof encoded.t !== 'string') {
      throw new Error('Invalid tagged value in result codec.');
    }
    if (encoded.t === 'null') {
      return null;
    }
    if (encoded.t === 'bool') {
      if (typeof encoded.v !== 'boolean') {
        throw new Error('Invalid boolean value in result codec.');
      }
      return encoded.v;
    }
    if (encoded.t === 'str') {
      if (typeof encoded.v !== 'string') {
        throw new Error('Invalid string value in result codec.');
      }
      return encoded.v;
    }
    if (encoded.t === 'i64') {
      if (typeof encoded.v !== 'string') {
        throw new Error('Invalid integer value in result codec.');
      }
      return ResultCodec.decodeInt64(encoded.v);
    }
    if (encoded.t === 'bin') {
      if (typeof encoded.v !== 'string') {
        throw new Error('Invalid binary value in result codec.');
      }
      return decodeBase64(encoded.v);
    }
    if (encoded.t === 'num') {
      if (typeof encoded.v !== 'number' || !Number.isFinite(encoded.v)) {
        throw new Error('Invalid number value in result codec.');
      }
      return encoded.v;
    }
    throw new Error('Unknown result codec tag: ' + encoded.t);
  }
}

function encodeBase64(bytes: Uint8Array): string {
  let encoded = '';
  for (let offset = 0; offset < bytes.length; offset += 3) {
    const first = bytes[offset];
    const hasSecond = offset + 1 < bytes.length;
    const hasThird = offset + 2 < bytes.length;
    const second = hasSecond ? bytes[offset + 1] : 0;
    const third = hasThird ? bytes[offset + 2] : 0;
    encoded += BASE64_ALPHABET.charAt(first >> 2);
    encoded += BASE64_ALPHABET.charAt(((first & 0x03) << 4) | (second >> 4));
    encoded += hasSecond ? BASE64_ALPHABET.charAt(((second & 0x0f) << 2) | (third >> 6)) : '=';
    encoded += hasThird ? BASE64_ALPHABET.charAt(third & 0x3f) : '=';
  }
  return encoded;
}

function decodeBase64(encoded: string): Uint8Array {
  if (encoded.length === 0) {
    return new Uint8Array(new ArrayBuffer(0));
  }
  if (encoded.length % 4 !== 0) {
    throw new Error('Invalid base64 length in result codec.');
  }
  let padding = 0;
  if (encoded.charAt(encoded.length - 1) === '=') {
    padding++;
  }
  if (encoded.charAt(encoded.length - 2) === '=') {
    padding++;
  }
  const byteLength = encoded.length / 4 * 3 - padding;
  const decoded = new Uint8Array(new ArrayBuffer(byteLength));
  let writeOffset = 0;
  for (let offset = 0; offset < encoded.length; offset += 4) {
    const lastBlock = offset + 4 === encoded.length;
    const first = base64Index(encoded.charAt(offset));
    const second = base64Index(encoded.charAt(offset + 1));
    const thirdChar = encoded.charAt(offset + 2);
    const fourthChar = encoded.charAt(offset + 3);
    const third = thirdChar === '=' && lastBlock ? 0 : base64Index(thirdChar);
    const fourth = fourthChar === '=' && lastBlock ? 0 : base64Index(fourthChar);
    decoded[writeOffset++] = (first << 2) | (second >> 4);
    if (writeOffset < byteLength + 1 && thirdChar !== '=') {
      decoded[writeOffset++] = ((second & 0x0f) << 4) | (third >> 2);
    }
    if (writeOffset < byteLength + 1 && fourthChar !== '=') {
      decoded[writeOffset++] = ((third & 0x03) << 6) | fourth;
    }
  }
  if (encodeBase64(decoded) !== encoded) {
    throw new Error('Non-canonical base64 value in result codec.');
  }
  return decoded;
}

function base64Index(character: string): number {
  const index = BASE64_ALPHABET.indexOf(character);
  if (index < 0) {
    throw new Error('Invalid base64 value in result codec.');
  }
  return index;
}