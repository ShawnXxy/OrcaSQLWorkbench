import { describe, expect, it } from '@ohos/hypium';
import { AppLanguage, AppLanguagePort, AppLanguageSettings, decodeAppLanguage } from
  '../../main/ets/shared/i18n/AppLanguage';
import { languageCommand } from '../../main/ets/features/sql-editor/model/EditorBridgeMessages';

class MemoryLanguagePort implements AppLanguagePort {
  stored: string = '';
  durable: string = '';
  applied: AppLanguage = AppLanguage.English;
  readFails: boolean = false;
  writesToFail: number = 0;
  applyCalls: number = 0;
  failApplyAt: number = 0;
  applyBeforeFailure: boolean = false;
  failBeforeCacheAt: number = 0;
  applyFailures: number[] = [];
  writes: AppLanguage[] = [];

  read(): string {
    if (this.readFails) throw new Error('Preference read failed.');
    return this.stored;
  }

  write(language: AppLanguage): void {
    this.writes.push(language);
    if (this.writes.length === this.failBeforeCacheAt) throw new Error('Preference put failed.');
    this.stored = language;
    if (this.writesToFail > 0) {
      this.writesToFail--;
      throw new Error('Preference flush failed.');
    }
    this.durable = language;
  }

  apply(language: AppLanguage): void {
    this.applyCalls++;
    if (this.applyCalls === this.failApplyAt || this.applyFailures.indexOf(this.applyCalls) >= 0) {
      if (this.applyBeforeFailure) this.applied = language;
      throw new Error('Language application failed.');
    }
    this.applied = language;
  }
}

function rejects(action: () => void): void {
  let rejected = false;
  try {
    action();
  } catch (error) {
    rejected = true;
  }
  expect(rejected).assertTrue();
}

export default function appLanguageTest(): void {
  describe('AppLanguage', () => {
    it('defaultsToChineseEvenWhenThePreviousPlatformLanguageIsEnglish', 0, () => {
      const port = new MemoryLanguagePort();
      const settings = new AppLanguageSettings(port);
      settings.restore();
      expect(settings.language).assertEqual(AppLanguage.Chinese);
      expect(port.applied).assertEqual(AppLanguage.Chinese);
      expect(settings.ready).assertTrue();
      expect(port.writes.length).assertEqual(0);
    });

    it('persistsBothChoicesAndRestoresThemInAFreshController', 0, () => {
      const port = new MemoryLanguagePort();
      const settings = new AppLanguageSettings(port);
      settings.restore();
      settings.select(AppLanguage.English);
      expect(port.stored).assertEqual(AppLanguage.English);
      expect(port.durable).assertEqual(AppLanguage.English);
      port.stored = port.durable;
      const restarted = new AppLanguageSettings(port);
      restarted.restore();
      expect(restarted.language).assertEqual(AppLanguage.English);
      restarted.select(AppLanguage.Chinese);
      port.stored = port.durable;
      const restartedAgain = new AppLanguageSettings(port);
      restartedAgain.restore();
      expect(restartedAgain.language).assertEqual(AppLanguage.Chinese);
      expect(port.applied).assertEqual(AppLanguage.Chinese);
    });

    it('doesNotReapplyOrWriteAnUnchangedChoice', 0, () => {
      const port = new MemoryLanguagePort();
      const settings = new AppLanguageSettings(port);
      settings.restore();
      settings.select(AppLanguage.Chinese);
      expect(port.applyCalls).assertEqual(1);
      expect(port.writes.length).assertEqual(0);
    });

    it('rejectsUnsupportedStoredLanguagesWithoutReplacingThem', 0, () => {
      const port = new MemoryLanguagePort();
      port.stored = 'fr';
      const settings = new AppLanguageSettings(port);
      rejects((): void => settings.restore());
      rejects((): void => settings.select(AppLanguage.English));
      expect(settings.ready).assertFalse();
      expect(port.stored).assertEqual('fr');
      expect(port.writes.length).assertEqual(0);
      rejects((): void => { decodeAppLanguage('EN'); });
      rejects((): void => { decodeAppLanguage('zh-Hant'); });
    });

    it('blocksChangesAfterReadFailureAndAllowsRecovery', 0, () => {
      const port = new MemoryLanguagePort();
      port.stored = AppLanguage.English;
      port.readFails = true;
      const settings = new AppLanguageSettings(port);
      rejects((): void => settings.restore());
      rejects((): void => settings.select(AppLanguage.Chinese));
      expect(port.writes.length).assertEqual(0);
      port.readFails = false;
      settings.restore();
      expect(settings.language).assertEqual(AppLanguage.English);
      expect(settings.ready).assertTrue();
    });

    it('doesNotPersistAChoiceThatThePlatformRejects', 0, () => {
      const port = new MemoryLanguagePort();
      const settings = new AppLanguageSettings(port);
      settings.restore();
      port.failApplyAt = 2;
      port.applyBeforeFailure = true;
      rejects((): void => settings.select(AppLanguage.English));
      expect(settings.language).assertEqual(AppLanguage.Chinese);
      expect(port.applied).assertEqual(AppLanguage.Chinese);
      expect(port.writes.length).assertEqual(0);
    });

    it('encodesBothLanguagesWithoutIncludingOrChangingSql', 0, () => {
      const chinese = languageCommand('language-1', 'tab-1', 4, AppLanguage.Chinese);
      const english = languageCommand('language-2', 'tab-1', 4, AppLanguage.English);
      expect(chinese.command).assertEqual('setLanguage');
      expect(chinese.payload.language).assertEqual('zh-Hans');
      expect(english.payload.language).assertEqual('en');
      expect(chinese.payload.text).assertEqual('');
      expect(english.documentVersion).assertEqual(4);
      rejects((): void => { languageCommand('', 'tab-1', 4, AppLanguage.English); });
    });

    it('restoresBothTheCachedPreferenceAndLanguageAfterFlushFailure', 0, () => {
      const port = new MemoryLanguagePort();
      const settings = new AppLanguageSettings(port);
      settings.restore();
      port.writesToFail = 1;
      rejects((): void => settings.select(AppLanguage.English));
      expect(settings.language).assertEqual(AppLanguage.Chinese);
      expect(port.stored).assertEqual(AppLanguage.Chinese);
      expect(port.applied).assertEqual(AppLanguage.Chinese);
      expect(settings.ready).assertTrue();
      settings.select(AppLanguage.English);
      expect(settings.language).assertEqual(AppLanguage.English);
    });

    it('requiresRecoveryWhenPreferenceRollbackFails', 0, () => {
      const port = new MemoryLanguagePort();
      const settings = new AppLanguageSettings(port);
      settings.restore();
      port.writesToFail = 2;
      rejects((): void => settings.select(AppLanguage.English));
      expect(port.applied).assertEqual(AppLanguage.Chinese);
      expect(settings.ready).assertFalse();
      rejects((): void => settings.select(AppLanguage.English));
      settings.restore();
      expect(settings.ready).assertTrue();
    });

    it('repairsTheConfirmedLanguageInsteadOfPromotingADirtyCache', 0, () => {
      const port = new MemoryLanguagePort();
      port.stored = AppLanguage.Chinese;
      port.durable = AppLanguage.Chinese;
      const settings = new AppLanguageSettings(port);
      settings.restore();
      port.writesToFail = 1;
      port.failBeforeCacheAt = 2;

      rejects((): void => settings.select(AppLanguage.English));
      expect(settings.ready).assertFalse();
      expect(port.stored).assertEqual(AppLanguage.English);
      expect(port.durable).assertEqual(AppLanguage.Chinese);

      settings.restore();
      expect(settings.language).assertEqual(AppLanguage.Chinese);
      expect(port.applied).assertEqual(AppLanguage.Chinese);
      expect(port.stored).assertEqual(AppLanguage.Chinese);
      expect(port.durable).assertEqual(AppLanguage.Chinese);
      expect(port.writes.length).assertEqual(3);
      expect(settings.ready).assertTrue();
      port.stored = port.durable;
      const restarted = new AppLanguageSettings(port);
      restarted.restore();
      expect(restarted.language).assertEqual(settings.language);
    });

    it('keepsRetryBlockedUntilTheCompensatingFlushSucceeds', 0, () => {
      const port = new MemoryLanguagePort();
      const settings = new AppLanguageSettings(port);
      settings.restore();
      port.writesToFail = 3;
      rejects((): void => settings.select(AppLanguage.English));
      rejects((): void => settings.restore());
      expect(settings.ready).assertFalse();
      expect(port.writes.length).assertEqual(3);
      rejects((): void => settings.select(AppLanguage.English));

      settings.restore();
      expect(settings.ready).assertTrue();
      expect(port.writes.length).assertEqual(4);
      expect(settings.language).assertEqual(port.durable);
    });

    it('repairsPlatformOnlyFailureWithoutWritingPreferences', 0, () => {
      const port = new MemoryLanguagePort();
      const settings = new AppLanguageSettings(port);
      settings.restore();
      port.applyFailures = [2, 3];
      port.applyBeforeFailure = true;
      rejects((): void => settings.select(AppLanguage.English));
      expect(settings.ready).assertFalse();
      settings.restore();
      expect(settings.ready).assertTrue();
      expect(port.applied).assertEqual(AppLanguage.Chinese);
      expect(port.writes.length).assertEqual(0);
    });

    it('requiresRecoveryWhenPlatformRollbackFails', 0, () => {
      const port = new MemoryLanguagePort();
      const settings = new AppLanguageSettings(port);
      settings.restore();
      port.writesToFail = 1;
      port.failApplyAt = 3;
      rejects((): void => settings.select(AppLanguage.English));
      expect(settings.ready).assertFalse();
      expect(port.stored).assertEqual(AppLanguage.Chinese);
      rejects((): void => settings.select(AppLanguage.English));
      port.readFails = true;
      settings.restore();
      expect(port.applied).assertEqual(AppLanguage.Chinese);
      expect(port.writes.length).assertEqual(2);
    });
  });
}
