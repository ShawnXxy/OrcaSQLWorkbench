import { AppLogTag } from '../../infrastructure/logging/AppLogTag';
import { AbilityConstant, Configuration, ConfigurationConstant, UIAbility, Want } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { Logger, LogLevel } from '@arkdb/mysql';
import BuildProfile from 'entry/BuildProfile';
import { AppLanguageService } from '../services/AppLanguageService';
import { updateSystemColorMode } from '../../shared/theme/SystemTheme';

export default class EntryAbility extends UIAbility {
  onCreate(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    Logger.setLevel(BuildProfile.DEBUG ? LogLevel.DEBUG : LogLevel.INFO);
    AppLanguageService.initialize(this.context);

    try {
      this.context.getApplicationContext().setColorMode(ConfigurationConstant.ColorMode.COLOR_MODE_NOT_SET);
    } catch (err) {
      Logger.e(AppLogTag.Ability, 'set colorMode failed error=' + Logger.errorToken(err as Object));
    }
    updateSystemColorMode(this.context.config.colorMode);
    Logger.i(AppLogTag.Ability, 'onCreate');
  }

  onConfigurationUpdate(newConfig: Configuration): void {
    updateSystemColorMode(newConfig.colorMode);
  }

  onDestroy(): void {
    Logger.i(AppLogTag.Ability, 'onDestroy');
  }

  onWindowStageCreate(windowStage: window.WindowStage): void {
    // Main window is created, set main page for this ability
    Logger.i(AppLogTag.Ability, 'onWindowStageCreate');

    updateSystemColorMode(this.context.config.colorMode);
    windowStage.loadContent('app/pages/Index', (err) => {
      if (err.code) {
        Logger.e(AppLogTag.Ability, 'loadContent failed error=' + Logger.errorToken(err as Object));
        return;
      }
      Logger.i(AppLogTag.Ability, 'content loaded');
    });
  }

  onWindowStageDestroy(): void {
    // Main window is destroyed, release UI related resources
    Logger.i(AppLogTag.Ability, 'onWindowStageDestroy');
  }

  onForeground(): void {
    // Ability has brought to foreground
    updateSystemColorMode(this.context.config.colorMode);
    Logger.i(AppLogTag.Ability, 'onForeground');
  }

  onBackground(): void {
    // Ability has back to background
    this.context.eventHub.emit('orcasql.app.background');
    Logger.i(AppLogTag.Ability, 'onBackground');
  }
}