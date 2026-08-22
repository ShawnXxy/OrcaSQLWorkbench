import { describe, it, expect } from '@ohos/hypium';
import type { SqlValue } from '@arkdb/mysql';
import { ResultCodec } from '../../../main/ets/infrastructure/rpc/ResultCodec';

export default function resultCodecTest() {
  describe('ResultCodec', () => {
    it('roundTripsEverySqlValueKind', 0, () => {
      const binary = new Uint8Array([0, 1, 127, 128, 254, 255]);
      const rows: SqlValue[][] = [[
        null,
        '',
        'NULL',
        '125.40',
        -9223372036854775808n,
        18446744073709551615n,
        binary,
        42,
        -1.25
      ]];

      const encoded = ResultCodec.encodeRows(rows);
      const decoded = ResultCodec.decodeRows(encoded);

      expect(encoded).assertContain('"v":1');
      expect(decoded.length).assertEqual(1);
      expect(decoded[0].length).assertEqual(rows[0].length);
      expect(decoded[0][0] === null).assertTrue();
      expect(decoded[0][1] as string).assertEqual('');
      expect(decoded[0][2] as string).assertEqual('NULL');
      expect(decoded[0][3] as string).assertEqual('125.40');
      expect((decoded[0][4] as bigint).toString()).assertEqual('-9223372036854775808');
      expect((decoded[0][5] as bigint).toString()).assertEqual('18446744073709551615');
      const decodedBinary = decoded[0][6] as Uint8Array;
      expect(decodedBinary.length).assertEqual(binary.length);
      for (let index = 0; index < binary.length; index++) {
        expect(decodedBinary[index]).assertEqual(binary[index]);
      }
      expect(decoded[0][7] as number).assertEqual(42);
      expect(decoded[0][8] as number).assertEqual(-1.25);
    });

    it('rejectsUnknownVersionsAndTags', 0, () => {
      let rejectedVersion = false;
      try {
        ResultCodec.decodeRows('{"v":2,"rows":[]}');
      } catch (error) {
        rejectedVersion = true;
      }
      expect(rejectedVersion).assertTrue();

      let rejectedTag = false;
      try {
        ResultCodec.decodeRows('{"v":1,"rows":[[{"t":"future"}]]}');
      } catch (error) {
        rejectedTag = true;
      }
      expect(rejectedTag).assertTrue();

      let rejectedWidth = false;
      try {
        ResultCodec.decodeRows('{"v":1,"rows":[[{"t":"num","v":1}]]}', 2);
      } catch (error) {
        rejectedWidth = true;
      }
      expect(rejectedWidth).assertTrue();
    });
  });
}