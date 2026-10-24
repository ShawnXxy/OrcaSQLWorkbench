import { AppLogTag } from '../../infrastructure/logging/AppLogTag';
import { BackupExtensionAbility, BundleVersion } from '@kit.CoreFileKit';
import { Logger } from '@arkdb/mysql';

export default class EntryBackupAbility extends BackupExtensionAbility {
  async onBackup() {
    Logger.i(AppLogTag.Ability, 'onBackup ok');
    await Promise.resolve();
  }

  async onRestore(bundleVersion: BundleVersion) {
    Logger.i(AppLogTag.Ability, 'onRestore ok ' + JSON.stringify(bundleVersion));
    await Promise.resolve();
  }
}