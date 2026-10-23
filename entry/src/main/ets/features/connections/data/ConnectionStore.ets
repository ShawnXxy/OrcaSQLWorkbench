import { AppLogTag } from '../../../infrastructure/logging/AppLogTag';
import { preferences } from '@kit.ArkData';
import { common } from '@kit.AbilityKit';
import { ConnectionProfile, decodeConnectionProfiles } from '../model/ConnectionProfile';
import { Logger } from '@arkdb/mysql';

const STORE_NAME: string = 'orcasql_connections';
const KEY: string = 'profiles';

export const CONNECTION_RECOVERY_ERROR: string =
  'Saved connections could not be recovered. Stored data has not been replaced. ' +
  'Retry recovery before creating, editing, or deleting connections.';

export interface ConnectionProfileStoragePort {
  readProfiles(): preferences.ValueType;
  writeProfiles(json: string): Promise<void>;
}

class PreferencesConnectionProfileStorage implements ConnectionProfileStoragePort {
  private ctx: common.Context;

  constructor(ctx: common.Context) {
    this.ctx = ctx;
  }

  private getStore(): preferences.Preferences {
    const opt: preferences.Options = { name: STORE_NAME };
    return preferences.getPreferencesSync(this.ctx, opt);
  }

  readProfiles(): preferences.ValueType {
    return this.getStore().getSync(KEY, '[]');
  }

  writeProfiles(json: string): Promise<void> {
    const store = this.getStore();
    store.putSync(KEY, json);
    return store.flush();
  }
}

export class RecoverableConnectionStore {
  private port: ConnectionProfileStoragePort;
  private recovered: boolean = false;

  constructor(port: ConnectionProfileStoragePort) {
    this.port = port;
  }

  load(): ConnectionProfile[] {
    this.recovered = false;
    try {
      const value = this.port.readProfiles();
      if (typeof value !== 'string') throw new Error('Invalid saved connection value type.');
      const profiles = decodeConnectionProfiles(value);
      this.recovered = true;
      return profiles;
    } catch (e) {
      Logger.w(AppLogTag.Store, 'connection recovery failed; writes blocked error=' +
        Logger.errorToken(e as Object));
      throw new Error(CONNECTION_RECOVERY_ERROR);
    }
  }

  saveAll(list: ConnectionProfile[]): Promise<void> {
    if (!this.recovered) return Promise.reject(new Error(CONNECTION_RECOVERY_ERROR));
    return this.port.writeProfiles(JSON.stringify(list));
  }
}

/**
 * Persists the list of saved connections (everything EXCEPT passwords) via the
 * Preferences store, as a JSON string, so connections survive app restarts.
 * Passwords are held separately in SecretStore (the system keystore).
 */
export class ConnectionStore {
  private static stores: Map<string, RecoverableConnectionStore> = new Map();

  private static getStore(ctx: common.Context): RecoverableConnectionStore {
    let store = ConnectionStore.stores.get(ctx.filesDir);
    if (store === undefined) {
      store = new RecoverableConnectionStore(new PreferencesConnectionProfileStorage(ctx));
      ConnectionStore.stores.set(ctx.filesDir, store);
    }
    return store;
  }

  /** Only absent data or a valid empty list recovers as empty; failures block writes. */
  static load(ctx: common.Context): ConnectionProfile[] {
    return ConnectionStore.getStore(ctx).load();
  }

  /** Overwrite the full list and flush to disk. */
  static saveAll(ctx: common.Context, list: ConnectionProfile[]): Promise<void> {
    return ConnectionStore.getStore(ctx).saveAll(list);
  }
}
