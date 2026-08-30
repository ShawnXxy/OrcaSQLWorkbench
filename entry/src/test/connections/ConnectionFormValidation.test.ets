import { describe, expect, it } from '@ohos/hypium';
import { parseConnectionInteger } from
  '../../main/ets/features/connections/services/ConnectionFormValidation';

export default function connectionFormValidationTest(): void {
  describe('ConnectionFormValidation', () => {
    it('parsesTrimmedCanonicalDecimalIntegers', 0, () => {
      expect(parseConnectionInteger(' 3306 ', 1, 65535)).assertEqual(3306);
      expect(parseConnectionInteger('1', 1, 65535)).assertEqual(1);
      expect(parseConnectionInteger('65535', 1, 65535)).assertEqual(65535);
    });

    it('rejectsNonCanonicalIntegerText', 0, () => {
      assertRejected('12abc', 1, 65535);
      assertRejected('12.5', 1, 65535);
      assertRejected('1e3', 1, 65535);
      assertRejected('+12', 1, 65535);
      assertRejected('-12', 1, 65535);
      assertRejected('', 1, 65535);
      assertRejected('   ', 1, 65535);
    });

    it('rejectsUnsafeAndOutOfRangeIntegers', 0, () => {
      assertRejected('9007199254740992', 1, Number.MAX_SAFE_INTEGER);
      assertRejected('0', 1, 65535);
      assertRejected('65536', 1, 65535);
    });
  });
}

function assertRejected(value: string, minimum: number, maximum: number): void {
  const parsed: number | null = parseConnectionInteger(value, minimum, maximum);
  expect(parsed === null).assertTrue();
}
