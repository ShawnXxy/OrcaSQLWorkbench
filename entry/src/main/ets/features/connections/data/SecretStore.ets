import { AppLogTag } from '../../../infrastructure/logging/AppLogTag';
import { asset } from '@kit.AssetStoreKit';
import { util } from '@kit.ArkTS';
import { BusinessError } from '@kit.BasicServicesKit';
import { Logger } from '@arkdb/mysql';
import { PasswordPersistence, PasswordStorage } from './CredentialPersistence';

class AssetPasswordStorage implements PasswordStorage {
  private toBytes(s: string): Uint8Array {
    return new util.TextEncoder().encodeInto(s);
  }

  private toStr(b: Uint8Array): string {
    return util.TextDecoder.create('utf-8').decodeToString(b);
  }

  async add(id: string, password: string): Promise<void> {
    const attr: asset.AssetMap = new Map();
    attr.set(asset.Tag.SECRET, this.toBytes(password));
    attr.set(asset.Tag.ALIAS, this.toBytes(id));
    attr.set(asset.Tag.ACCESSIBILITY, asset.Accessibility.DEVICE_FIRST_UNLOCKED);
    await asset.add(attr);
  }

  async update(id: string, password: string): Promise<void> {
    const query: asset.AssetMap = new Map();
    query.set(asset.Tag.ALIAS, this.toBytes(id));
    const attr: asset.AssetMap = new Map();
    attr.set(asset.Tag.SECRET, this.toBytes(password));
    await asset.update(query, attr);
  }

  async read(id: string): Promise<string | null> {
    const query: asset.AssetMap = new Map();
    query.set(asset.Tag.ALIAS, this.toBytes(id));
    query.set(asset.Tag.RETURN_TYPE, asset.ReturnType.ALL);
    try {
      const res: Array<asset.AssetMap> = await asset.query(query);
      if (res.length === 0) {
        return null;
      }
      const secret = res[0].get(asset.Tag.SECRET) as Uint8Array;
      if (!(secret instanceof Uint8Array)) {
        throw new Error('Stored credential is unreadable.');
      }
      return this.toStr(secret);
    } catch (e) {
      const err = e as BusinessError;
      if (err.code === asset.ErrorCode.NOT_FOUND) {
        return null;
      }
      Logger.e(AppLogTag.Store, 'getPassword keystore error code=' + err.code + ' conn=' + id);
      throw new Error('Stored credential could not be read.');
    }
  }

  async remove(id: string): Promise<void> {
    const query: asset.AssetMap = new Map();
    query.set(asset.Tag.ALIAS, this.toBytes(id));
    try {
      await asset.remove(query);
    } catch (e) {
      const err = e as BusinessError;
      if (err.code === asset.ErrorCode.NOT_FOUND) {
        return;
      }
      Logger.e(AppLogTag.Store, 'deletePassword keystore error code=' + err.code + ' conn=' + id);
      throw new Error('Stored credential could not be removed.');
    }
  }
}

/** Passwords are keyed by profile id in Asset Store Kit, never in Preferences. */
export class SecretStore {
  static async savePassword(id: string, password: string): Promise<void> {
    await new PasswordPersistence(new AssetPasswordStorage()).save(id, password);
  }

  /** Null means absent; unreadable credentials reject. */
  static readPassword(id: string): Promise<string | null> {
    return new AssetPasswordStorage().read(id);
  }

  static async getPassword(id: string): Promise<string> {
    const password = await SecretStore.readPassword(id);
    return password === null ? '' : password;
  }

  static deletePassword(id: string): Promise<void> {
    return new AssetPasswordStorage().remove(id);
  }
}
