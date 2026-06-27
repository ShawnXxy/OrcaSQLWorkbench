import { asset } from '@kit.AssetStoreKit';
import { util } from '@kit.ArkTS';
import { BusinessError } from '@kit.BasicServicesKit';
import { Logger, LogTag } from '@arkdb/mysql';

/**
 * Secure password storage backed by the Asset Store Kit (the system keystore).
 *
 * Passwords are keyed by connection id and are NEVER written to Preferences or
 * disk in clear text — only ConnectionStore (non-secret settings) goes there.
 * This matches the connector design: ConnectionConfig holds no password; the
 * secret lives in the keystore, referenced by the connection `id`.
 */
export class SecretStore {
  private static toBytes(s: string): Uint8Array {
    return new util.TextEncoder().encodeInto(s);
  }

  private static toStr(b: Uint8Array): string {
    return util.TextDecoder.create('utf-8').decodeToString(b);
  }

  /** Store (or replace) the password for a connection id. Empty passwords are not stored. */
  static async savePassword(id: string, password: string): Promise<void> {
    await SecretStore.deletePassword(id);
    if (password.length === 0) {
      return;
    }
    const attr: asset.AssetMap = new Map();
    attr.set(asset.Tag.SECRET, SecretStore.toBytes(password));
    attr.set(asset.Tag.ALIAS, SecretStore.toBytes(id));
    attr.set(asset.Tag.ACCESSIBILITY, asset.Accessibility.DEVICE_FIRST_UNLOCKED);
    await asset.add(attr);
  }

  /** Retrieve the stored password for a connection id, or '' if none exists. */
  static async getPassword(id: string): Promise<string> {
    const query: asset.AssetMap = new Map();
    query.set(asset.Tag.ALIAS, SecretStore.toBytes(id));
    query.set(asset.Tag.RETURN_TYPE, asset.ReturnType.ALL);
    try {
      const res: Array<asset.AssetMap> = await asset.query(query);
      if (res.length === 0) {
        return '';
      }
      const secret = res[0].get(asset.Tag.SECRET) as Uint8Array;
      return secret !== undefined ? SecretStore.toStr(secret) : '';
    } catch (e) {
      const err = e as BusinessError;
      if (err.code === asset.ErrorCode.NOT_FOUND) {
        return '';
      }
      Logger.e(LogTag.Store, 'getPassword keystore error code=' + err.code + ' conn=' + id);
      throw e as Error;
    }
  }

  /** Remove the stored password for a connection id (no-op if absent). */
  static async deletePassword(id: string): Promise<void> {
    const query: asset.AssetMap = new Map();
    query.set(asset.Tag.ALIAS, SecretStore.toBytes(id));
    try {
      await asset.remove(query);
    } catch (e) {
      const err = e as BusinessError;
      if (err.code === asset.ErrorCode.NOT_FOUND) {
        return;
      }
      Logger.e(LogTag.Store, 'deletePassword keystore error code=' + err.code + ' conn=' + id);
      throw e as Error;
    }
  }
}
