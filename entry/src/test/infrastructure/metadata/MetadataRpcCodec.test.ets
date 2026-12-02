import { describe, it, expect } from '@ohos/hypium';
import { ForeignKeyColumnInfo, ForeignKeyInfo, IndexColumnInfo, IndexInfo } from '@arkdb/mysql';
import { decodeMetadataColumns, decodeMetadataForeignKeys, decodeMetadataIndexes, decodeMetadataObjects,
  decodeMetadataSchemas, encodeMetadataForeignKeys, encodeMetadataIndexes } from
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

    it('rehydratesOrderedCompositeTableMetadata', 0, () => {
      const indexes = decodeMetadataIndexes(
        '[{"name":"ux_order","unique":true,"primary":false,"columns":[' +
        '{"name":"tenant_id","ordinal":1},{"name":"order_no","ordinal":2}]}]');
      const foreignKeys = decodeMetadataForeignKeys(
        '[{"name":"fk_order_product","referencedSchema":"catalog","referencedTable":"products","columns":[' +
        '{"localName":"tenant_id","referencedName":"tenant_id","ordinal":1},' +
        '{"localName":"product_id","referencedName":"id","ordinal":2}]}]');

      expect(indexes.length).assertEqual(1);
      expect(indexes[0].unique).assertTrue();
      expect(indexes[0].primary).assertFalse();
      expect(indexes[0].columns[0].name).assertEqual('tenant_id');
      expect(indexes[0].columns[1].name).assertEqual('order_no');
      expect(foreignKeys.length).assertEqual(1);
      expect(foreignKeys[0].referencedSchema).assertEqual('catalog');
      expect(foreignKeys[0].referencedTable).assertEqual('products');
      expect(foreignKeys[0].columns[0].localName).assertEqual('tenant_id');
      expect(foreignKeys[0].columns[1].referencedName).assertEqual('id');
    });

    it('acceptsZeroKeyColumnIndexesFromPostgresMetadata', 0, () => {
      const zeroKey = new IndexInfo();
      zeroKey.name = 'idx_include_only';
      zeroKey.unique = false;
      zeroKey.primary = false;
      zeroKey.columns = [];

      const encoded = encodeMetadataIndexes([zeroKey]);
      const decoded = decodeMetadataIndexes(encoded);
      expect(decoded.length).assertEqual(1);
      expect(decoded[0].name).assertEqual('idx_include_only');
      expect(decoded[0].columns.length).assertEqual(0);
    });

    it('encodesOnlyBoundedTableMetadataFields', 0, () => {
      const indexColumn = new IndexColumnInfo();
      indexColumn.name = 'id';
      indexColumn.ordinal = 1;
      const index = new IndexInfo();
      index.context.schema = 'private_schema';
      index.objectName = 'orders';
      index.name = 'PRIMARY';
      index.unique = true;
      index.primary = true;
      index.columns = [indexColumn];

      const foreignKeyColumn = new ForeignKeyColumnInfo();
      foreignKeyColumn.localName = 'customer_id';
      foreignKeyColumn.referencedName = 'id';
      foreignKeyColumn.ordinal = 1;
      const foreignKey = new ForeignKeyInfo();
      foreignKey.context.schema = 'private_schema';
      foreignKey.objectName = 'orders';
      foreignKey.name = 'fk_customer';
      foreignKey.referencedSchema = 'crm';
      foreignKey.referencedTable = 'customers';
      foreignKey.columns = [foreignKeyColumn];

      const indexJson = encodeMetadataIndexes([index]);
      const foreignKeyJson = encodeMetadataForeignKeys([foreignKey]);

      expect(indexJson.indexOf('private_schema')).assertEqual(-1);
      expect(indexJson.indexOf('orders')).assertEqual(-1);
      expect(decodeMetadataIndexes(indexJson)[0].primary).assertTrue();
      expect(foreignKeyJson.indexOf('private_schema')).assertEqual(-1);
      expect(foreignKeyJson.indexOf('orders')).assertEqual(-1);
      expect(decodeMetadataForeignKeys(foreignKeyJson)[0].referencedTable).assertEqual('customers');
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

    it('rejectsMalformedOrUnorderedTableMetadata', 0, () => {
      expectRejected((): void => {
        decodeMetadataIndexes('[{"name":"","unique":true,"primary":false,"columns":' +
          '[{"name":"id","ordinal":1}]}]');
      });
      expectRejected((): void => {
        decodeMetadataIndexes('[{"name":"idx","unique":true,"primary":false,"columns":' +
          '[{"name":"a","ordinal":1},{"name":"b","ordinal":1}]}]');
      });
      expectRejected((): void => {
        decodeMetadataIndexes('[{"name":"idx","unique":true,"primary":false,"columns":' +
          '[{"name":"a","ordinal":2},{"name":"b","ordinal":1}]}]');
      });
      expectRejected((): void => {
        decodeMetadataIndexes('[{"name":"PRIMARY","unique":false,"primary":true,"columns":' +
          '[{"name":"id","ordinal":1}]}]');
      });
      expectRejected((): void => {
        decodeMetadataForeignKeys('[{"name":"fk","referencedSchema":"","referencedTable":"parent","columns":' +
          '[{"localName":"parent_id","referencedName":"id","ordinal":1}]}]');
      });
      expectRejected((): void => {
        decodeMetadataForeignKeys('[{"name":"fk","referencedSchema":"app","referencedTable":"parent","columns":' +
          '[{"localName":"parent_id","referencedName":"id","ordinal":0}]}]');
      });
      expectRejected((): void => { decodeMetadataForeignKeys('not-json'); });
    });

    it('rejectsOversizedTableMetadataCollections', 0, () => {
      const index = '{"name":"idx","unique":false,"primary":false,"columns":[{"name":"id","ordinal":1}]}';
      expectRejected((): void => { decodeMetadataIndexes(repeatedArrayJson(index, 10001)); });

      let columns = '[';
      for (let i = 1; i <= 1025; i++) {
        if (i > 1) columns += ',';
        columns += '{"name":"c","ordinal":' + i + '}';
      }
      columns += ']';
      expectRejected((): void => {
        decodeMetadataIndexes('[{"name":"idx","unique":false,"primary":false,"columns":' + columns + '}]');
      });
      expectRejected((): void => {
        decodeMetadataIndexes('x'.repeat(4 * 1024 * 1024 + 1));
      });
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

function repeatedArrayJson(value: string, count: number): string {
  let json = '[';
  for (let i = 0; i < count; i++) {
    if (i > 0) json += ',';
    json += value;
  }
  return json + ']';
}