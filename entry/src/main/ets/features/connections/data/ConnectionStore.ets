import { preferences } from '@kit.ArkData';
import { common } from '@kit.AbilityKit';
import { ConnectionProfile } from '../model/ConnectionProfile';
import { Logger, LogTag } from '@arkdb/mysql';

const STORE_NAME: string = 'orcasql_connections';
const KEY: string = 'profiles';

/**
 * Persists the list of saved connections (everything EXCEPT passwords) via the
 * Preferences store, as a JSON string, so connections survive app restarts.
 * Passwords are held separately in SecretStore (the system keystore).
 */
export class ConnectionStore {
  private static getStore(ctx: common.Context): preferences.Preferences {
    const opt: preferences.Options = { name: STORE_NAME };
    return preferences.getPreferencesSync(ctx, opt);
  }

  /** Load all saved connections (empty array on first run or if data is unreadable). */
  static load(ctx: common.Context): ConnectionProfile[] {
    try {
      const store = ConnectionStore.getStore(ctx);
      const json = store.getSync(KEY, '[]') as string;
      if (json.length === 0) {
        return [];
      }
      return JSON.parse(json) as ConnectionProfile[];
    } catch (e) {
      Logger.w(LogTag.Store, 'connection load failed (returning empty) error=' +
        Logger.errorToken(e as Object));
      return [];
    }
  }

  /** Overwrite the full list and flush to disk. */
  static saveAll(ctx: common.Context, list: ConnectionProfile[]): void {
    const store = ConnectionStore.getStore(ctx);
    store.putSync(KEY, JSON.stringify(list));
    store.flush();
  }
}
