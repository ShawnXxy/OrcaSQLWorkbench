import { fingerprintPrivacyPolicyText, PrivacyPolicyFingerprint, PRIVACY_POLICY_REVISION,
  validatePrivacyPolicyText } from './PrivacyPolicy';

export enum PrivacyConsentFailure {
  None = 'none',
  Read = 'read',
  Save = 'save',
  Recovery = 'recovery'
}

export interface PrivacyConsentPort {
  readRevision(): string;
  writeRevision(revision: string): void;
  readPolicy(): string;
}

export class PrivacyConsentState {
  ready: boolean = false;
  accepted: boolean = false;
  reviewed: boolean = false;
  reviewing: boolean = false;
  declined: boolean = false;
  storageFailure: PrivacyConsentFailure = PrivacyConsentFailure.None;
  policyFailed: boolean = false;
  policyText: string = '';
}

export class PrivacyConsent {
  private port: PrivacyConsentPort;
  private fingerprint: PrivacyPolicyFingerprint;
  private state: PrivacyConsentState = new PrivacyConsentState();
  private confirmedRevision: string = '';
  private rollbackPending: boolean = false;

  constructor(port: PrivacyConsentPort, fingerprint: PrivacyPolicyFingerprint = fingerprintPrivacyPolicyText) {
    this.port = port;
    this.fingerprint = fingerprint;
  }

  snapshot(): PrivacyConsentState {
    const state = new PrivacyConsentState();
    state.ready = this.state.ready;
    state.accepted = this.state.accepted;
    state.reviewed = this.state.reviewed;
    state.reviewing = this.state.reviewing;
    state.declined = this.state.declined;
    state.storageFailure = this.state.storageFailure;
    state.policyFailed = this.state.policyFailed;
    state.policyText = this.state.policyText;
    return state;
  }

  restore(): void {
    this.state = new PrivacyConsentState();
    if (this.rollbackPending) {
      try {
        this.port.writeRevision(this.confirmedRevision);
        this.rollbackPending = false;
      } catch (error) {
        this.state.storageFailure = PrivacyConsentFailure.Recovery;
        throw error as Error;
      }
    }
    try {
      const revision = this.port.readRevision();
      if (revision !== '' && !/^[a-f0-9]{64}$/.test(revision)) {
        throw new Error('Invalid privacy consent revision.');
      }
      this.confirmedRevision = revision;
      this.state.ready = true;
      this.state.accepted = revision === PRIVACY_POLICY_REVISION;
    } catch (error) {
      this.state.storageFailure = PrivacyConsentFailure.Read;
      throw error as Error;
    }
  }

  openPolicy(): void {
    try {
      const text = this.port.readPolicy();
      validatePrivacyPolicyText(text, this.fingerprint);
      this.state.policyText = text;
      this.state.policyFailed = false;
      this.state.reviewed = true;
      this.state.reviewing = true;
      this.state.declined = false;
    } catch (error) {
      this.state.policyText = '';
      this.state.policyFailed = true;
      this.state.reviewed = false;
      this.state.reviewing = false;
      throw error as Error;
    }
  }

  closePolicy(): void {
    this.state.reviewing = false;
  }

  decline(): void {
    if (this.state.accepted) throw new Error('The first-launch decision is already complete.');
    this.state.declined = true;
    this.state.reviewed = false;
    this.state.reviewing = false;
  }

  accept(): void {
    if (this.state.accepted) return;
    if (!this.state.ready || !this.state.reviewed || this.state.declined) {
      throw new Error('Privacy policy must be available and reviewed before accepting.');
    }
    this.state.ready = false;
    this.rollbackPending = true;
    try {
      this.port.writeRevision(PRIVACY_POLICY_REVISION);
    } catch (error) {
      this.state.storageFailure = PrivacyConsentFailure.Save;
      try {
        // Preferences may cache a put whose flush failed; never admit that unconfirmed value.
        this.port.writeRevision(this.confirmedRevision);
        this.rollbackPending = false;
      } catch (recoveryError) {
        this.state.storageFailure = PrivacyConsentFailure.Recovery;
        throw recoveryError as Error;
      }
      throw error as Error;
    }
    this.rollbackPending = false;
    this.confirmedRevision = PRIVACY_POLICY_REVISION;
    this.state.ready = true;
    this.state.accepted = true;
    this.state.storageFailure = PrivacyConsentFailure.None;
  }
}
