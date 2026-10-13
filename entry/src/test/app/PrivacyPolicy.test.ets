import { describe, expect, it } from '@ohos/hypium';
import { privacyPolicyParagraphs, PrivacyPolicyParagraph, validatePrivacyPolicyText } from
  '../../main/ets/app/privacy/PrivacyPolicy';
import { privacyPolicyFixture } from './PrivacyPolicyFixture';

function rejectsPolicy(text: string): void {
  let rejected = false;
  try {
    validatePrivacyPolicyText(text);
  } catch (error) {
    rejected = true;
  }
  expect(rejected).assertTrue();
}

export default function privacyPolicyTest(): void {
  describe('PrivacyPolicy', () => {
    it('preservesTheOriginalParagraphsAndDistinguishesHeadings', 0, () => {
      const text = privacyPolicyFixture();
      const paragraphs = privacyPolicyParagraphs(text);
      expect(paragraphs.length).assertEqual(13);
      expect(paragraphs[0].text).assertEqual('OrcaSQL Workbench 隐私政策');
      expect(paragraphs[0].heading).assertTrue();
      expect(paragraphs[11].text).assertEqual('政策更新与说明范围');
      expect(paragraphs[11].heading).assertTrue();
      expect(paragraphs[12].text).assertEqual('Synthetic policy fixture body.');
      expect(paragraphs[12].heading).assertFalse();
      expect(paragraphs.map((paragraph: PrivacyPolicyParagraph): string =>
        paragraph.text).join('\n\n')).assertEqual(text);
    });

    it('normalizesLineEndingsWithoutChangingPolicyWordsOrPunctuation', 0, () => {
      const original = privacyPolicyFixture();
      const paragraphs = privacyPolicyParagraphs(original.replace(/\n/g, '\r\n'));
      expect(paragraphs.map((paragraph: PrivacyPolicyParagraph): string =>
        paragraph.text).join('\n\n')).assertEqual(original);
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
  });
}
