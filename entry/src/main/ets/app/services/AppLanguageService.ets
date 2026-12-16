import { AppLogTag } from '../../infrastructure/logging/AppLogTag';
import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { i18n } from '@kit.LocalizationKit';
import { Logger } from '@arkdb/mysql';
import { AppLanguage, AppLanguagePort, AppLanguageSettings } from '../../shared/i18n/AppLanguage';

const STORE_NAME: string = 'orcasql_application';
const LANGUAGE_KEY: string = 'language';

class PreferencesLanguagePort implements AppLanguagePort {
  private store: preferences.Preferences;

  constructor(context: common.Context) {
    this.store = preferences.getPreferencesSync(context, { name: STORE_NAME });
  }

  read(): string {
    const value = this.store.getSync(LANGUAGE_KEY, '');
    if (typeof value !== 'string') throw new Error('Invalid application language preference.');
    return value;
  }

  write(language: AppLanguage): void {
    this.store.putSync(LANGUAGE_KEY, language);
    this.store.flushSync();
  }

  apply(language: AppLanguage): void {
    i18n.System.setAppPreferredLanguage(language);
  }
}

export class AppLanguageService {
  private static settings: AppLanguageSettings | null = null;

  static initialize(context: common.Context): void {
    try {
      if (AppLanguageService.settings === null) {
        AppLanguageService.settings = new AppLanguageSettings(new PreferencesLanguagePort(context));
      }
      AppLanguageService.settings.restore();
      AppLanguageService.publish(false);
    } catch (error) {
      Logger.e(AppLogTag.App, 'application language recovery failed error=' +
        Logger.errorToken(error as Object));
      AppLanguageService.publish(true);
    }
  }

  static select(language: AppLanguage): void {
    try {
      const settings = AppLanguageService.settings;
      if (settings === null) throw new Error('Application language is not initialized.');
      settings.select(language);
      AppLanguageService.publish(false);
    } catch (error) {
      Logger.e(AppLogTag.App, 'application language change failed error=' +
        Logger.errorToken(error as Object));
      AppLanguageService.publish(true);
    }
  }

  private static publish(failed: boolean): void {
    const settings = AppLanguageService.settings;
    AppStorage.setOrCreate('appLanguage', settings === null ? AppLanguage.Chinese : settings.language);
    AppStorage.setOrCreate('appLanguageReady', settings !== null && settings.ready);
    AppStorage.setOrCreate('appLanguageFailed', failed);
  }
}
