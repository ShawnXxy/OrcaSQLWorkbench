import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { util } from '@kit.ArkTS';
import { PrivacyConsent, PrivacyConsentPort } from './PrivacyConsent';
import { PRIVACY_POLICY_FILE, validatePrivacyPolicyText } from './PrivacyPolicy';

const STORE_NAME: string = 'orcasql_privacy';
const REVISION_KEY: string = 'accepted_policy_revision';

export function readPrivacyPolicy(context: common.Context): string {
  const bytes = context.resourceManager.getRawFileContentSync(PRIVACY_POLICY_FILE);
  if (bytes.byteLength === 0 || bytes.byteLength > 65536) {
    throw new Error('Privacy policy resource is unavailable or too large.');
  }
  const text = util.TextDecoder.create('utf-8').decodeToString(bytes);
  validatePrivacyPolicyText(text);
  return text;
}

class PreferencesPrivacyConsentPort implements PrivacyConsentPort {
  private context: common.Context;

  constructor(context: common.Context) {
    this.context = context;
  }

  private store(): preferences.Preferences {
    return preferences.getPreferencesSync(this.context, { name: STORE_NAME });
  }

  readRevision(): string {
    const value = this.store().getSync(REVISION_KEY, '');
    if (typeof value !== 'string') throw new Error('Invalid privacy consent preference.');
    return value;
  }

  writeRevision(revision: string): void {
    const store = this.store();
    store.putSync(REVISION_KEY, revision);
    store.flushSync();
  }

  readPolicy(): string {
    return readPrivacyPolicy(this.context);
  }
}

export class PrivacyConsentStore {
  private static controllers: Map<string, PrivacyConsent> = new Map();

  static forContext(context: common.Context): PrivacyConsent {
    let controller = PrivacyConsentStore.controllers.get(context.filesDir);
    if (controller === undefined) {
      controller = new PrivacyConsent(new PreferencesPrivacyConsentPort(context));
      PrivacyConsentStore.controllers.set(context.filesDir, controller);
    }
    return controller;
  }
}
