import { describe, it, expect } from '@ohos/hypium';
import { decodeMetadataColumns, decodeMetadataObjects, decodeMetadataSchemas } from
  '../../../main/ets/infrastructure/metadata/MetadataRpcCodec';

export default function metadataRpcCodecTest() {
  describe('MetadataRpcCodec', () => {
    it('rehydratesBoundedMetadataRows', 0, () => {
      const schemas = decodeMetadataSchemas('["app","audit"]');
      const objects = decodeMetadataObjects('[{"name":"users","sub":""}]');
      const columns = decodeMetadataColumns(
        '[{"name":"id","nativeTypeName":"bigint","ordinal":1,"nullable":false}]');
      expect(schemas.length).assertEqual(2);
      expect(objects[0].name).assertEqual('users');
      expect(columns[0].name).assertEqual('id');
      expect(columns[0].ordinal).assertEqual(1);
      expect(columns[0].nullable).assertFalse();
    });

    it('rejectsMalformedOrUnorderedMetadata', 0, () => {
      expectRejected((): void => { decodeMetadataSchemas('{}'); });
      expectRejected((): void => { decodeMetadataObjects('[{"name":"","sub":""}]'); });
      expectRejected((): void => {
        decodeMetadataColumns('[{"name":"a","nativeTypeName":"int","ordinal":2,"nullable":true},' +
          '{"name":"b","nativeTypeName":"int","ordinal":1,"nullable":true}]');
      });
      expectRejected((): void => { decodeMetadataColumns('not-json'); });
    });
  });
}

function expectRejected(operation: () => void): void {
  let rejected = false;
  try {
    operation();
  } catch (error) {
    rejected = true;
  }
  expect(rejected).assertTrue();
}