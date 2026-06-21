import { cryptoFramework } from '@kit.CryptoArchitectureKit';

/** Crypto helpers (HarmonyOS Crypto Architecture Kit) used by the auth plugins. */

/** SHA-1 message digest. */
export async function sha1(data: Uint8Array): Promise<Uint8Array> {
  const md = cryptoFramework.createMd('SHA1');
  await md.update({ data: data });
  const out = await md.digest();
  return out.data;
}

/** SHA-256 message digest (caching_sha2_password). */
export async function sha256(data: Uint8Array): Promise<Uint8Array> {
  const md = cryptoFramework.createMd('SHA256');
  await md.update({ data: data });
  const out = await md.digest();
  return out.data;
}

/** Byte-wise XOR, truncated to the shorter operand. */
export function xorBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const n = a.length < b.length ? a.length : b.length;
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = a[i] ^ b[i];
  }
  return out;
}

/** Concatenate two byte arrays. */
export function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}
