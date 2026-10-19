import { describe, expect, it } from '@ohos/hypium';
import { privacyPolicyParagraphs, PrivacyPolicyParagraph, validatePrivacyPolicyText } from
  '../../main/ets/app/privacy/PrivacyPolicy';
import { privacyPolicyFixture, privacyPolicyFixtureEditedText, privacyPolicyFixtureFingerprint,
  PRIVACY_POLICY_FIXTURE_LAST_HEADING } from './PrivacyPolicyFixture';

function rejectsPolicy(text: string): void {
  let rejected = false;
  try {
    validatePrivacyPolicyText(text, privacyPolicyFixtureFingerprint);
  } catch (error) {
    rejected = true;
  }
  expect(rejected).assertTrue();
}

export default function privacyPolicyTest(): void {
  describe('PrivacyPolicy', () => {
    it('preservesTheOriginalParagraphsAndDistinguishesHeadings', 0, () => {
      const text = privacyPolicyFixture();
      const paragraphs = privacyPolicyParagraphs(text, privacyPolicyFixtureFingerprint);
      expect(paragraphs.length).assertEqual(text.trim().split('\n\n').length);
      expect(paragraphs[0].text).assertEqual(text.trim().split('\n\n')[0]);
      expect(paragraphs[0].heading).assertTrue();
      expect(paragraphs.some((paragraph: PrivacyPolicyParagraph): boolean =>
        paragraph.text === PRIVACY_POLICY_FIXTURE_LAST_HEADING && paragraph.heading)).assertTrue();
      expect(paragraphs[paragraphs.length - 1].heading).assertFalse();
      expect(paragraphs.map((paragraph: PrivacyPolicyParagraph): string =>
        paragraph.text).join('\n\n')).assertEqual(text.trim());
    });

    it('normalizesLineEndingsWithoutChangingPolicyWordsOrPunctuation', 0, () => {
      const original = privacyPolicyFixture();
      const paragraphs = privacyPolicyParagraphs(original.replace(/\n/g, '\r\n'), privacyPolicyFixtureFingerprint);
      expect(paragraphs.map((paragraph: PrivacyPolicyParagraph): string =>
        paragraph.text).join('\n\n')).assertEqual(original.trim());
    });

    it('rejectsAbsentTruncatedOrUndecodablePolicies', 0, () => {
      rejectsPolicy('');
      rejectsPolicy('OrcaSQL Workbench 隐私政策');
      rejectsPolicy(privacyPolicyFixture().replace(PRIVACY_POLICY_FIXTURE_LAST_HEADING, ''));
      rejectsPolicy(privacyPolicyFixture() + '\uFFFD');
    });

    it('rejectsResourcesBeyondTheExplicitReadingBudget', 0, () => {
      rejectsPolicy(privacyPolicyFixture() + 'x'.repeat(65536));
    });

    it('rejectsTrailingTruncationEvenWhenEveryHeadingIsRetained', 0, () => {
      const original = privacyPolicyFixture();
      const heading = PRIVACY_POLICY_FIXTURE_LAST_HEADING;
      const truncated = original.substring(0, original.lastIndexOf(heading) + heading.length);
      expect(original.length > truncated.length).assertTrue();
      rejectsPolicy(truncated);
    });

    it('rejectsBodyEditsAndAdditionalTextWithoutChangingThePolicyHeadings', 0, () => {
      const original = privacyPolicyFixture();
      rejectsPolicy(privacyPolicyFixtureEditedText());
      rejectsPolicy(original + 'Additional unapproved policy text.\n');
    });

    it('doesNotDiscardTrailingWhitespaceBeforeCheckingTheRevision', 0, () => {
      const original = privacyPolicyFixture();
      rejectsPolicy(original.trim());
      rejectsPolicy(original + '\n');
    });
  });
}
