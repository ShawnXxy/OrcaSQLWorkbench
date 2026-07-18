import { BackupExtensionAbility, BundleVersion } from '@kit.CoreFileKit';
import { Logger, LogTag } from '@arkdb/mysql';

export default class EntryBackupAbility extends BackupExtensionAbility {
  async onBackup() {
    Logger.i(LogTag.Ability, 'onBackup ok');
    await Promise.resolve();
  }

  async onRestore(bundleVersion: BundleVersion) {
    Logger.i(LogTag.Ability, 'onRestore ok ' + JSON.stringify(bundleVersion));
    await Promise.resolve();
  }
}