import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { decodeSqlEditorSettings, encodeSqlEditorSettings, SqlEditorSettings } from
  '../model/SqlEditorSettings';

const STORE_NAME: string = 'orcasql_sql_editor';
const SETTINGS_KEY: string = 'settings';

export class SqlEditorSettingsStore {
  private store: preferences.Preferences;

  constructor(context: common.Context) {
    this.store = preferences.getPreferencesSync(context, { name: STORE_NAME });
  }

  load(): SqlEditorSettings {
    try {
      const json = this.store.getSync(SETTINGS_KEY, '') as string;
      return json.length === 0 ? new SqlEditorSettings() : decodeSqlEditorSettings(json);
    } catch (error) {
      return new SqlEditorSettings();
    }
  }

  save(settings: SqlEditorSettings): void {
    this.store.putSync(SETTINGS_KEY, encodeSqlEditorSettings(settings));
    this.store.flushSync();
  }
}