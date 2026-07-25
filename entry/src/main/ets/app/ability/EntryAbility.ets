import { AbilityConstant, ConfigurationConstant, UIAbility, Want } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { Logger, LogTag } from '@arkdb/mysql';
import { announceSqlAccessibility, SqlAnnouncementKind } from
  '../../features/sql-editor/services/SqlAccessibility';

export default class EntryAbility extends UIAbility {
  onCreate(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    // Logger.level is already build-aware (set in the core from BuildProfile);
    // attach the rotating, PII-free file sink in the app sandbox.
    try {
      Logger.enableFileSink(this.context.filesDir + '/logs', 'main', Logger.level);
    } catch (err) {
      Logger.w(LogTag.Ability, 'file log sink unavailable error=' + Logger.errorToken(err as Object));
    }

    try {
      this.context.getApplicationContext().setColorMode(ConfigurationConstant.ColorMode.COLOR_MODE_NOT_SET);
    } catch (err) {
      Logger.e(LogTag.Ability, 'set colorMode failed error=' + Logger.errorToken(err as Object));
    }
    Logger.i(LogTag.Ability, 'onCreate');
  }

  onDestroy(): void {
    Logger.i(LogTag.Ability, 'onDestroy');
  }

  onWindowStageCreate(windowStage: window.WindowStage): void {
    // Main window is created, set main page for this ability
    Logger.i(LogTag.Ability, 'onWindowStageCreate');

    windowStage.loadContent('app/pages/Index', (err) => {
      if (err.code) {
        Logger.e(LogTag.Ability, 'loadContent failed: ' + JSON.stringify(err));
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
    announceSqlAccessibility(this.context, SqlAnnouncementKind.Started);
    setTimeout((): void => {
      announceSqlAccessibility(this.context, SqlAnnouncementKind.Completed, 1);
    }, 500);
    Logger.i(LogTag.Ability, 'onForeground');
  }

  onBackground(): void {
    // Ability has back to background
    this.context.eventHub.emit('orcasql.app.background');
    Logger.i(LogTag.Ability, 'onBackground');
  }
}