import { describe, expect, it } from '@ohos/hypium';
import { privacyPolicyParagraphs, PrivacyPolicyParagraph, validatePrivacyPolicyText } from
  '../../main/ets/app/privacy/PrivacyPolicy';
import { privacyPolicyFixture, privacyPolicyFixtureFingerprint } from './PrivacyPolicyFixture';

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
      expect(paragraphs[0].text).assertEqual('OrcaSQL Workbench 隐私政策');
      expect(paragraphs[0].heading).assertTrue();
      expect(paragraphs[paragraphs.length - 3].text).assertEqual('政策更新与说明范围');
      expect(paragraphs[paragraphs.length - 3].heading).assertTrue();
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
      rejectsPolicy(privacyPolicyFixture().replace('如何联系我们', ''));
      rejectsPolicy(privacyPolicyFixture() + '\uFFFD');
    });

    it('rejectsResourcesBeyondTheExplicitReadingBudget', 0, () => {
      rejectsPolicy(privacyPolicyFixture() + 'x'.repeat(65536));
    });

    it('rejectsTrailingTruncationEvenWhenEveryHeadingIsRetained', 0, () => {
      const original = privacyPolicyFixture();
      const heading = '政策更新与说明范围';
      const truncated = original.substring(0, original.lastIndexOf(heading) + heading.length);
      expect(original.length - truncated.length).assertEqual(184);
      rejectsPolicy(truncated);
    });

    it('rejectsBodyEditsAndAdditionalTextWithoutChangingThePolicyHeadings', 0, () => {
      const original = privacyPolicyFixture();
      rejectsPolicy(original.replace('2026年10月11日', '2026年10月12日'));
      rejectsPolicy(original + 'Additional unapproved policy text.\n');
    });

    it('doesNotDiscardTrailingWhitespaceBeforeCheckingTheRevision', 0, () => {
      const original = privacyPolicyFixture();
      rejectsPolicy(original.trim());
      rejectsPolicy(original + '\n');
    });
  });
}
