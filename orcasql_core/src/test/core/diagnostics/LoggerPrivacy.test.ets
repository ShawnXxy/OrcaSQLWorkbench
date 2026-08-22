import { describe, expect, it } from '@ohos/hypium';
import { Logger } from '../../../main/ets/core/diagnostics/Logger';

export default function loggerPrivacyTest() {
  describe('Logger privacy', () => {
    it('tokenizesExceptionMessagesWithoutDisclosure', 0, () => {
      const first = Logger.errorToken(new Error("syntax near 'private_customer'"));
      const second = Logger.errorToken(new Error("syntax near 'private_customer'"));
      expect(first.startsWith('#')).assertTrue();
      expect(first.includes('private_customer')).assertFalse();
      expect(first).assertEqual(second);
    });
  });
}