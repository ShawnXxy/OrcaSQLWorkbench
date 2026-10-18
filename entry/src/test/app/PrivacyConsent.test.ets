import { describe, expect, it } from '@ohos/hypium';
import { PrivacyConsent, PrivacyConsentFailure, PrivacyConsentPort } from
  '../../main/ets/app/privacy/PrivacyConsent';
import { PRIVACY_POLICY_REVISION } from '../../main/ets/app/privacy/PrivacyPolicy';
import { privacyPolicyFixture, privacyPolicyFixtureEditedText, privacyPolicyFixtureFingerprint,
  PRIVACY_POLICY_FIXTURE_LAST_HEADING } from './PrivacyPolicyFixture';

function createPrivacyConsent(port: PrivacyConsentPort): PrivacyConsent {
  return new PrivacyConsent(port, privacyPolicyFixtureFingerprint);
}

class MemoryPrivacyConsentPort implements PrivacyConsentPort {
  cached: string = '';
  durable: string = '';
  readFails: boolean = false;
  policyReadFails: boolean = false;
  policy: string = privacyPolicyFixture();
  reads: number = 0;
  policyReads: number = 0;
  writes: string[] = [];
  writesToFail: number = 0;
  failBeforeCacheAt: number = 0;

  readRevision(): string {
    this.reads++;
    if (this.readFails) throw new Error('Preference read failed.');
    return this.cached;
  }

  writeRevision(revision: string): void {
    this.writes.push(revision);
    if (this.writes.length === this.failBeforeCacheAt) throw new Error('Preference put failed.');
    this.cached = revision;
    if (this.writesToFail > 0) {
      this.writesToFail--;
      throw new Error('Preference flush failed.');
    }
    this.durable = revision;
  }

  readPolicy(): string {
    this.policyReads++;
    if (this.policyReadFails) throw new Error('Policy read failed.');
    return this.policy;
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

function remainsBlocked(consent: PrivacyConsent): void {
  expect(consent.snapshot().accepted).assertFalse();
}

export default function privacyConsentTest(): void {
  describe('PrivacyConsent', () => {
    it('firstLaunchRequiresReadingAndAnExplicitDecisionWithoutWritingADefault', 0, () => {
      const port = new MemoryPrivacyConsentPort();
      const consent = createPrivacyConsent(port);
      consent.restore();
      expect(consent.snapshot().ready).assertTrue();
      expect(consent.snapshot().reviewed).assertFalse();
      remainsBlocked(consent);
      rejects((): void => consent.accept());
      expect(port.writes.length).assertEqual(0);
      expect(port.policyReads).assertEqual(0);
    });

    it('restoresOnlyTheConfirmedCurrentPolicyWithoutReopeningOrRewritingIt', 0, () => {
      const port = new MemoryPrivacyConsentPort();
      port.cached = PRIVACY_POLICY_REVISION;
      port.durable = PRIVACY_POLICY_REVISION;
      const consent = createPrivacyConsent(port);
      consent.restore();
      expect(consent.snapshot().ready).assertTrue();
      expect(consent.snapshot().accepted).assertTrue();
      expect(port.writes.length).assertEqual(0);
      expect(port.policyReads).assertEqual(0);
    });

    it('aDifferentPolicyRevisionRequiresANewExplicitDecision', 0, () => {
      const port = new MemoryPrivacyConsentPort();
      const previous = '0'.repeat(64);
      port.cached = previous;
      port.durable = previous;
      const consent = createPrivacyConsent(port);
      consent.restore();
      remainsBlocked(consent);
      expect(port.durable).assertEqual(previous);
      consent.openPolicy();
      consent.accept();
      expect(port.durable).assertEqual(PRIVACY_POLICY_REVISION);
    });

    it('openingAndClosingTheFullPolicyNeverPersistsAgreement', 0, () => {
      const port = new MemoryPrivacyConsentPort();
      const consent = createPrivacyConsent(port);
      consent.restore();
      consent.openPolicy();
      expect(consent.snapshot().policyText).assertEqual(port.policy);
      expect(consent.snapshot().reviewing).assertTrue();
      expect(consent.snapshot().reviewed).assertTrue();
      remainsBlocked(consent);
      consent.closePolicy();
      expect(consent.snapshot().reviewing).assertFalse();
      remainsBlocked(consent);
      expect(port.writes.length).assertEqual(0);
    });

    it('decliningKeepsTheGateClosedAndAllowsAnExplicitLaterReconsideration', 0, () => {
      const port = new MemoryPrivacyConsentPort();
      const consent = createPrivacyConsent(port);
      consent.restore();
      consent.openPolicy();
      consent.decline();
      consent.closePolicy();
      expect(consent.snapshot().declined).assertTrue();
      expect(consent.snapshot().reviewed).assertFalse();
      rejects((): void => consent.accept());
      remainsBlocked(consent);
      expect(port.writes.length).assertEqual(0);
      consent.openPolicy();
      expect(consent.snapshot().declined).assertFalse();
      remainsBlocked(consent);
      consent.accept();
      expect(consent.snapshot().accepted).assertTrue();
      expect(port.durable).assertEqual(PRIVACY_POLICY_REVISION);
    });

    it('decliningAndRestartingDoesNotInventAStoredAgreement', 0, () => {
      const port = new MemoryPrivacyConsentPort();
      const consent = createPrivacyConsent(port);
      consent.restore();
      consent.decline();
      const restarted = createPrivacyConsent(port);
      restarted.restore();
      remainsBlocked(restarted);
      expect(restarted.snapshot().reviewed).assertFalse();
      expect(port.writes.length).assertEqual(0);
    });

    it('successfulAgreementSurvivesRestartAndDuplicateAcceptanceDoesNotWriteAgain', 0, () => {
      const port = new MemoryPrivacyConsentPort();
      const consent = createPrivacyConsent(port);
      consent.restore();
      consent.openPolicy();
      consent.accept();
      consent.accept();
      expect(port.writes.length).assertEqual(1);
      expect(port.durable).assertEqual(PRIVACY_POLICY_REVISION);
      port.cached = port.durable;
      const restarted = createPrivacyConsent(port);
      restarted.restore();
      expect(restarted.snapshot().accepted).assertTrue();
      expect(port.policyReads).assertEqual(1);
    });

    it('readFailureCannotBecomeFirstLaunchOrAllowAWrite', 0, () => {
      const port = new MemoryPrivacyConsentPort();
      port.cached = PRIVACY_POLICY_REVISION;
      port.readFails = true;
      const consent = createPrivacyConsent(port);
      rejects((): void => consent.restore());
      expect(consent.snapshot().storageFailure).assertEqual(PrivacyConsentFailure.Read);
      expect(consent.snapshot().ready).assertFalse();
      consent.openPolicy();
      rejects((): void => consent.accept());
      remainsBlocked(consent);
      expect(port.writes.length).assertEqual(0);
      port.readFails = false;
      consent.restore();
      expect(consent.snapshot().accepted).assertTrue();
    });

    it('invalidStoredValuesRemainIntactAndBlockedUntilTheyCanBeRecovered', 0, () => {
      const port = new MemoryPrivacyConsentPort();
      port.cached = 'true';
      const consent = createPrivacyConsent(port);
      rejects((): void => consent.restore());
      expect(port.cached).assertEqual('true');
      expect(consent.snapshot().storageFailure).assertEqual(PrivacyConsentFailure.Read);
      remainsBlocked(consent);
      expect(port.writes.length).assertEqual(0);
      port.cached = '';
      consent.restore();
      expect(consent.snapshot().ready).assertTrue();
      remainsBlocked(consent);
    });

    it('failedPolicyReadIsVisibleAndRetryDoesNotImplicitlyAccept', 0, () => {
      const port = new MemoryPrivacyConsentPort();
      const consent = createPrivacyConsent(port);
      consent.restore();
      port.policyReadFails = true;
      rejects((): void => consent.openPolicy());
      expect(consent.snapshot().policyFailed).assertTrue();
      expect(consent.snapshot().policyText).assertEqual('');
      rejects((): void => consent.accept());
      remainsBlocked(consent);
      port.policyReadFails = false;
      consent.openPolicy();
      expect(consent.snapshot().policyFailed).assertFalse();
      remainsBlocked(consent);
      expect(port.writes.length).assertEqual(0);
      consent.accept();
      expect(consent.snapshot().accepted).assertTrue();
    });

    it('emptyAndIncompletePolicyResourcesCannotEnableAcceptance', 0, () => {
      const port = new MemoryPrivacyConsentPort();
      const consent = createPrivacyConsent(port);
      consent.restore();
      port.policy = '';
      rejects((): void => consent.openPolicy());
      rejects((): void => consent.accept());
      port.policy = 'OrcaSQL Workbench 隐私政策';
      rejects((): void => consent.openPolicy());
      expect(consent.snapshot().reviewed).assertFalse();
      remainsBlocked(consent);
      expect(port.writes.length).assertEqual(0);
    });

    it('aTruncatedOrEditedPolicyCannotPersistTheApprovedRevision', 0, () => {
      const original = privacyPolicyFixture();
      const heading = PRIVACY_POLICY_FIXTURE_LAST_HEADING;
      const changed = [
        original.substring(0, original.lastIndexOf(heading) + heading.length),
        privacyPolicyFixtureEditedText(),
        original + 'Additional unapproved policy text.\n'
      ];
      for (const text of changed) {
        const port = new MemoryPrivacyConsentPort();
        port.policy = text;
        const consent = createPrivacyConsent(port);
        consent.restore();
        rejects((): void => consent.openPolicy());
        expect(consent.snapshot().policyFailed).assertTrue();
        expect(consent.snapshot().reviewed).assertFalse();
        expect(consent.snapshot().reviewing).assertFalse();
        expect(consent.snapshot().policyText).assertEqual('');
        rejects((): void => consent.accept());
        remainsBlocked(consent);
        expect(port.writes.length).assertEqual(0);
        port.policy = original.replace(/\n/g, '\r\n');
        consent.openPolicy();
        expect(consent.snapshot().policyFailed).assertFalse();
        remainsBlocked(consent);
        consent.accept();
        expect(port.durable).assertEqual(PRIVACY_POLICY_REVISION);
      }
    });

    it('failedPutRemainsBlockedEvenWhenCompensationSucceeds', 0, () => {
      const port = new MemoryPrivacyConsentPort();
      const consent = createPrivacyConsent(port);
      consent.restore();
      consent.openPolicy();
      port.failBeforeCacheAt = 1;
      rejects((): void => consent.accept());
      expect(consent.snapshot().storageFailure).assertEqual(PrivacyConsentFailure.Save);
      expect(consent.snapshot().ready).assertFalse();
      remainsBlocked(consent);
      expect(port.cached).assertEqual('');
      expect(port.durable).assertEqual('');
      rejects((): void => consent.accept());
      consent.restore();
      rejects((): void => consent.accept());
      consent.openPolicy();
      consent.accept();
      expect(consent.snapshot().accepted).assertTrue();
    });

    it('failedFlushNeverAdmitsTheDirtyPreferencesCache', 0, () => {
      const port = new MemoryPrivacyConsentPort();
      const consent = createPrivacyConsent(port);
      consent.restore();
      consent.openPolicy();
      port.writesToFail = 1;
      rejects((): void => consent.accept());
      remainsBlocked(consent);
      expect(consent.snapshot().ready).assertFalse();
      expect(port.cached).assertEqual('');
      expect(port.durable).assertEqual('');
      consent.restore();
      remainsBlocked(consent);
      expect(consent.snapshot().reviewed).assertFalse();
      consent.openPolicy();
      consent.accept();
      expect(port.durable).assertEqual(PRIVACY_POLICY_REVISION);
    });

    it('retryRepairsTheLastConfirmedValueBeforeReadingAnUnconfirmedCachedAgreement', 0, () => {
      const port = new MemoryPrivacyConsentPort();
      const consent = createPrivacyConsent(port);
      consent.restore();
      consent.openPolicy();
      port.writesToFail = 1;
      port.failBeforeCacheAt = 2;
      rejects((): void => consent.accept());
      expect(port.cached).assertEqual(PRIVACY_POLICY_REVISION);
      expect(port.durable).assertEqual('');
      expect(consent.snapshot().storageFailure).assertEqual(PrivacyConsentFailure.Recovery);
      remainsBlocked(consent);
      consent.restore();
      expect(port.writes.length).assertEqual(3);
      expect(port.cached).assertEqual('');
      expect(port.durable).assertEqual('');
      remainsBlocked(consent);
      rejects((): void => consent.accept());
    });

    it('repeatedCompensationFailureRequiresRecoveryAndANewExplicitAgreement', 0, () => {
      const port = new MemoryPrivacyConsentPort();
      const consent = createPrivacyConsent(port);
      consent.restore();
      consent.openPolicy();
      port.writesToFail = 3;
      rejects((): void => consent.accept());
      rejects((): void => consent.restore());
      expect(consent.snapshot().storageFailure).assertEqual(PrivacyConsentFailure.Recovery);
      expect(consent.snapshot().ready).assertFalse();
      remainsBlocked(consent);
      rejects((): void => consent.accept());
      consent.restore();
      expect(consent.snapshot().ready).assertTrue();
      remainsBlocked(consent);
      expect(port.writes.length).assertEqual(4);
      consent.openPolicy();
      consent.accept();
      expect(consent.snapshot().accepted).assertTrue();
    });

    it('compensationPreservesAnOlderConfirmedRevisionInsteadOfDeletingIt', 0, () => {
      const port = new MemoryPrivacyConsentPort();
      const previous = '1'.repeat(64);
      port.cached = previous;
      port.durable = previous;
      const consent = createPrivacyConsent(port);
      consent.restore();
      consent.openPolicy();
      port.writesToFail = 1;
      rejects((): void => consent.accept());
      expect(port.cached).assertEqual(previous);
      expect(port.durable).assertEqual(previous);
      remainsBlocked(consent);
    });

    it('aReadFailureAfterCompensationStillPreventsAdmission', 0, () => {
      const port = new MemoryPrivacyConsentPort();
      const consent = createPrivacyConsent(port);
      consent.restore();
      consent.openPolicy();
      port.writesToFail = 2;
      rejects((): void => consent.accept());
      port.readFails = true;
      rejects((): void => consent.restore());
      expect(port.durable).assertEqual('');
      expect(consent.snapshot().storageFailure).assertEqual(PrivacyConsentFailure.Read);
      remainsBlocked(consent);
      port.readFails = false;
      consent.restore();
      expect(consent.snapshot().ready).assertTrue();
      remainsBlocked(consent);
    });

    it('changingARenderedSnapshotCannotInventConsentOrPolicyReview', 0, () => {
      const port = new MemoryPrivacyConsentPort();
      const consent = createPrivacyConsent(port);
      consent.restore();
      const rendered = consent.snapshot();
      rendered.accepted = true;
      rendered.reviewed = true;
      rejects((): void => consent.accept());
      remainsBlocked(consent);
      expect(port.writes.length).assertEqual(0);
    });
  });
}
