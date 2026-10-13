import { AbilityConstant, Configuration, ConfigurationConstant, UIAbility, Want } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { Logger, LogTag } from '@arkdb/mysql';
import { AppLanguageService } from '../services/AppLanguageService';
import { updateSystemColorMode } from '../../shared/theme/SystemTheme';

export default class EntryAbility extends UIAbility {
  onCreate(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    // Logger.level is already build-aware (set in the core from BuildProfile);
    // attach the rotating, PII-free file sink in the app sandbox.
    try {
      Logger.enableFileSink(this.context.filesDir + '/logs', 'main', Logger.level);
    } catch (err) {
      Logger.w(LogTag.Ability, 'file log sink unavailable error=' + Logger.errorToken(err as Object));
    }

    AppLanguageService.initialize(this.context);

    try {
      this.context.getApplicationContext().setColorMode(ConfigurationConstant.ColorMode.COLOR_MODE_NOT_SET);
    } catch (err) {
      Logger.e(LogTag.Ability, 'set colorMode failed error=' + Logger.errorToken(err as Object));
    }
    updateSystemColorMode(this.context.config.colorMode);
    Logger.i(LogTag.Ability, 'onCreate');
  }

  onConfigurationUpdate(newConfig: Configuration): void {
    updateSystemColorMode(newConfig.colorMode);
  }

  onDestroy(): void {
    Logger.i(LogTag.Ability, 'onDestroy');
  }

  onWindowStageCreate(windowStage: window.WindowStage): void {
    // Main window is created, set main page for this ability
    Logger.i(LogTag.Ability, 'onWindowStageCreate');

    updateSystemColorMode(this.context.config.colorMode);
    windowStage.loadContent('app/pages/Index', (err) => {
      if (err.code) {
        Logger.e(LogTag.Ability, 'loadContent failed error=' + Logger.errorToken(err as Object));
        return;
      }
      Logger.i(LogTag.Ability, 'content loaded');
    });
  }

  onWindowStageDestroy(): void {
    // Main window is destroyed, release UI related resources
    Logger.i(LogTag.Ability, 'onWindowStageDestroy');
  }

  onForeground(): void {
    // Ability has brought to foreground
    updateSystemColorMode(this.context.config.colorMode);
    Logger.i(LogTag.Ability, 'onForeground');
  }

  onBackground(): void {
    // Ability has back to background
    this.context.eventHub.emit('orcasql.app.background');
    Logger.i(LogTag.Ability, 'onBackground');
  }
}