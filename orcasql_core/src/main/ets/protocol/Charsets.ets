import { util } from '@kit.ArkTS';

/** UTF-8 encode/decode helpers shared by the protocol codecs. */

const utf8Encoder: util.TextEncoder = new util.TextEncoder();

export function utf8Encode(s: string): Uint8Array {
  return utf8Encoder.encodeInto(s);
}

export function utf8Decode(bytes: Uint8Array): string {
  // A fresh decoder per call keeps stream state clean (slices are always complete).
  const decoder: util.TextDecoder = util.TextDecoder.create('utf-8');
  return decoder.decodeToString(bytes);
}
