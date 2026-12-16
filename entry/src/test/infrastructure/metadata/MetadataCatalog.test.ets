import { describe, it, expect } from '@ohos/hypium';
import { RpcResponse } from '../../../main/ets/infrastructure/rpc/RpcMessages';
import { MetadataCatalog, MetadataClock, metadataRefreshToken,
  metadataRefreshTokenMatchesProfile } from '../../../main/ets/infrastructure/metadata/MetadataCatalog';
import { MetadataCatalogSource, MetadataColumn, MetadataForeignKey, MetadataIndex, MetadataObject } from
  '../../../main/ets/infrastructure/metadata/MetadataModels';
import { mayChangeMetadata, shouldInvalidateMetadataAfterExecution } from
  '../../../main/ets/features/sql-editor/services/MetadataInvalidationPolicy';

class FakeClock implements MetadataClock {
  value: number = 1000;

  now(): number {
    return this.value;
  }
}

class DeferredIndexes {
  readonly promise: Promise<MetadataIndex[]>;
  private complete: (value: MetadataIndex[]) => void = (value: MetadataIndex[]): void => {};

  constructor() {
    this.promise = new Promise<MetadataIndex[]>((resolve: (value: MetadataIndex[]) => void): void => {
      this.complete = resolve;
    });
  }

  resolve(value: MetadataIndex[]): void {
    this.complete(value);
  }
}

class FakeMetadataSource implements MetadataCatalogSource {
  schemaCalls: number = 0;
  objectCalls: number = 0;
  columnCalls: number = 0;
  indexCalls: number = 0;
  foreignKeyCalls: number = 0;
  failNextIndex: boolean = false;
  deferredIndexes: DeferredIndexes | null = null;
  scopeIndexNames: boolean = false;

  async listDatabases(profileId: string): Promise<string[]> {
    this.schemaCalls++;
    return ['app'];
  }

  async listObjects(profileId: string, schema: string, objectType: string): Promise<MetadataObject[]> {
    this.objectCalls++;
    const object = new MetadataObject();
    object.name = objectType === 'tables' ? 'users' : 'active_users';
    return [object];
  }

  async listColumns(profileId: string, schema: string, objectName: string): Promise<MetadataColumn[]> {
    this.columnCalls++;
    const id = new MetadataColumn();
    id.name = 'id';
    id.nativeTypeName = 'bigint';
    id.ordinal = 1;
    id.nullable = false;
    const name = new MetadataColumn();
    name.name = 'name';
    name.nativeTypeName = 'varchar';
    name.ordinal = 2;
    return [id, name];
  }

  async listIndexes(profileId: string, schema: string, objectName: string): Promise<MetadataIndex[]> {
    this.indexCalls++;
    if (this.failNextIndex) {
      this.failNextIndex = false;
      throw new Error('index load failed');
    }
    if (this.deferredIndexes !== null) {
      return await this.deferredIndexes.promise;
    }
    return [metadataIndex(this.scopeIndexNames ? schema + '|' + objectName : 'PRIMARY')];
  }

  async listForeignKeys(profileId: string, schema: string,
    objectName: string): Promise<MetadataForeignKey[]> {
    this.foreignKeyCalls++;
    return [metadataForeignKey('fk_customer')];
  }
}

export default function metadataCatalogTest() {
  describe('MetadataCatalog', () => {
    it('deduplicatesLoadsAndAddsColumnsLazily', 0, async () => {
      const source = new FakeMetadataSource();
      const clock = new FakeClock();
      const catalog = new MetadataCatalog(source, 100, clock);
      const first = catalog.completionSnapshot('profile', 'app');
      const second = catalog.completionSnapshot('profile', 'app');
      const snapshots = await Promise.all([first, second]);

      expect(source.objectCalls).assertEqual(2);
      expect(source.columnCalls).assertEqual(0);
      expect(snapshots[0].objects.length).assertEqual(2);
      expect(snapshots[0].objects[0].columnsLoaded).assertFalse();

      const withColumns = await catalog.completionSnapshot('profile', 'app', 'users');
      expect(source.objectCalls).assertEqual(2);
      expect(source.columnCalls).assertEqual(1);
      expect(withColumns.objects[0].columnsLoaded).assertTrue();
      expect(withColumns.objects[0].columns[0]).assertEqual('id');
      expect(withColumns.objects[0].columns[1]).assertEqual('name');

      await catalog.completionSnapshot('profile', 'app', 'users');
      expect(source.columnCalls).assertEqual(1);
    });

    it('expiresAndInvalidatesTargetedMetadata', 0, async () => {
      const source = new FakeMetadataSource();
      const clock = new FakeClock();
      const catalog = new MetadataCatalog(source, 100, clock);
      await catalog.listSchemas('profile');
      await catalog.listSchemas('profile');
      expect(source.schemaCalls).assertEqual(1);
      clock.value = 1200;
      await catalog.listSchemas('profile');
      expect(source.schemaCalls).assertEqual(2);

      await catalog.completionSnapshot('profile', 'app', 'users');
      const generation = catalog.generation('profile');
      catalog.invalidateColumns('profile', 'app', 'users');
      expect(catalog.generation('profile')).assertEqual(generation + 1);
      await catalog.completionSnapshot('profile', 'app', 'users');
      expect(source.columnCalls).assertEqual(2);

      catalog.invalidateProfile('profile');
      await catalog.listSchemas('profile');
      expect(source.schemaCalls).assertEqual(3);
    });

    it('deduplicatesAndExpiresTableDetailsByMetadataType', 0, async () => {
      const source = new FakeMetadataSource();
      const clock = new FakeClock();
      const catalog = new MetadataCatalog(source, 100, clock);

      const indexes = await Promise.all([
        catalog.listIndexes('profile', 'app', 'users'),
        catalog.listIndexes('profile', 'app', 'users')
      ]);
      const foreignKeys = await Promise.all([
        catalog.listForeignKeys('profile', 'app', 'users'),
        catalog.listForeignKeys('profile', 'app', 'users')
      ]);

      expect(source.indexCalls).assertEqual(1);
      expect(source.foreignKeyCalls).assertEqual(1);
      expect(indexes[0][0].name).assertEqual('PRIMARY');
      expect(foreignKeys[0][0].name).assertEqual('fk_customer');
      clock.value = 1200;
      await catalog.listIndexes('profile', 'app', 'users');
      await catalog.listForeignKeys('profile', 'app', 'users');
      expect(source.indexCalls).assertEqual(2);
      expect(source.foreignKeyCalls).assertEqual(2);
    });

    it('invalidatesAllDetailsForOneTableAndBroaderScopes', 0, async () => {
      const source = new FakeMetadataSource();
      const catalog = new MetadataCatalog(source);
      await catalog.listColumns('profile', 'app', 'users');
      await catalog.listIndexes('profile', 'app', 'users');
      await catalog.listForeignKeys('profile', 'app', 'users');

      catalog.invalidateTable('profile', 'app', 'users');
      await catalog.listColumns('profile', 'app', 'users');
      await catalog.listIndexes('profile', 'app', 'users');
      await catalog.listForeignKeys('profile', 'app', 'users');
      expect(source.columnCalls).assertEqual(2);
      expect(source.indexCalls).assertEqual(2);
      expect(source.foreignKeyCalls).assertEqual(2);

      catalog.invalidateSchema('profile', 'app');
      await catalog.listIndexes('profile', 'app', 'users');
      await catalog.listForeignKeys('profile', 'app', 'users');
      expect(source.indexCalls).assertEqual(3);
      expect(source.foreignKeyCalls).assertEqual(3);

      catalog.invalidateProfile('profile');
      await catalog.listIndexes('profile', 'app', 'users');
      await catalog.listForeignKeys('profile', 'app', 'users');
      expect(source.indexCalls).assertEqual(4);
      expect(source.foreignKeyCalls).assertEqual(4);
    });

    it('doesNotCacheLateOrFailedTableDetailLoads', 0, async () => {
      const source = new FakeMetadataSource();
      const catalog = new MetadataCatalog(source);
      const deferred = new DeferredIndexes();
      source.deferredIndexes = deferred;
      const pending = catalog.listIndexes('profile', 'app', 'users');
      catalog.invalidateTable('profile', 'app', 'users');
      deferred.resolve([metadataIndex('idx_late')]);
      await pending;
      source.deferredIndexes = null;
      const fresh = await catalog.listIndexes('profile', 'app', 'users');
      expect(source.indexCalls).assertEqual(2);
      expect(fresh[0].name).assertEqual('PRIMARY');

      catalog.invalidateTable('profile', 'app', 'users');
      source.failNextIndex = true;
      let rejected = false;
      try {
        await catalog.listIndexes('profile', 'app', 'users');
      } catch (error) {
        rejected = true;
      }
      expect(rejected).assertTrue();
      await catalog.listIndexes('profile', 'app', 'users');
      expect(source.indexCalls).assertEqual(4);
    });

    it('keepsNulContainingTableScopesDistinctDuringCachingAndInvalidation', 0, async () => {
      const source = new FakeMetadataSource();
      source.scopeIndexNames = true;
      const catalog = new MetadataCatalog(source);

      const first = await catalog.listIndexes('profile', 'a\u0000b', 'c');
      const second = await catalog.listIndexes('profile', 'a', 'b\u0000c');
      expect(source.indexCalls).assertEqual(2);
      expect(first[0].name).assertEqual('a\u0000b|c');
      expect(second[0].name).assertEqual('a|b\u0000c');

      await catalog.listIndexes('profile', 'a\u0000b', 'other');
      expect(source.indexCalls).assertEqual(3);
      catalog.invalidateSchema('profile', 'a');
      await catalog.listIndexes('profile', 'a\u0000b', 'other');
      expect(source.indexCalls).assertEqual(3);
      await catalog.listIndexes('profile', 'a', 'b\u0000c');
      expect(source.indexCalls).assertEqual(4);
    });

    it('notifiesMountedConsumersAfterInvalidation', 0, () => {
      const catalog = new MetadataCatalog(new FakeMetadataSource());
      let invalidatedProfile = '';
      let invalidatedGeneration = 0;
      let invalidatedSchema = '';
      let invalidatedObject = '';
      let notificationCount = 0;
      catalog.setInvalidationListener((profileId: string, generation: number, schema: string,
        objectName: string): void => {
        invalidatedProfile = profileId;
        invalidatedGeneration = generation;
        invalidatedSchema = schema;
        invalidatedObject = objectName;
        notificationCount++;
      });

      catalog.invalidateSchema('profile', 'app');

      expect(invalidatedProfile).assertEqual('profile');
      expect(invalidatedGeneration).assertEqual(2);
      expect(invalidatedSchema).assertEqual('app');
      catalog.invalidateTable('profile', 'app', 'users');
      expect(invalidatedGeneration).assertEqual(3);
      expect(invalidatedObject).assertEqual('users');
      catalog.invalidateProfile('profile');
      expect(invalidatedGeneration).assertEqual(4);
      expect(invalidatedSchema).assertEqual('');
      expect(invalidatedObject).assertEqual('');
      expect(notificationCount).assertEqual(3);
    });

    it('matchesRefreshTokensByExactProfileId', 0, () => {
      const token = metadataRefreshToken('profile:child', 2);
      expect(metadataRefreshTokenMatchesProfile(token, 'profile:child')).assertTrue();
      expect(metadataRefreshTokenMatchesProfile(token, 'profile')).assertFalse();
      expect(metadataRefreshTokenMatchesProfile('malformed', 'profile:child')).assertFalse();
    });

    it('classifiesOnlyLeadingDdlForConservativeInvalidation', 0, () => {
      expect(mayChangeMetadata('CREATE TABLE sales.orders (id INT)')).assertTrue();
      expect(mayChangeMetadata('\n-- migration\nALTER TABLE orders ADD total DECIMAL(10,2)')).assertTrue();
      expect(mayChangeMetadata('# cleanup\nDROP VIEW active_orders')).assertTrue();
      expect(mayChangeMetadata('/* maintenance */ TRUNCATE TABLE staging')).assertTrue();
      expect(mayChangeMetadata('RENAME TABLE old_name TO new_name')).assertTrue();
      expect(mayChangeMetadata('/*!80000 CREATE TABLE future_table (id INT) */')).assertTrue();
      expect(mayChangeMetadata("SELECT 'CREATE TABLE ignored' AS sql_text")).assertFalse();
      expect(mayChangeMetadata('INSERT INTO audit_log(message) VALUES (\'DROP TABLE\')')).assertFalse();
      expect(mayChangeMetadata('/* CREATE TABLE hidden (id INT) */ SELECT 1')).assertFalse();
      expect(mayChangeMetadata('')).assertFalse();
      expect(mayChangeMetadata(' \n\t')).assertFalse();
    });

    it('invalidatesDriverSuccessfulDdlEvenWhenDisplayedAsCancelled', 0, () => {
      const response = new RpcResponse();
      response.ok = false;
      response.errorKind = 'cancelled';
      response.driverSucceeded = true;

      expect(shouldInvalidateMetadataAfterExecution(response, true,
        'CREATE TABLE sales.orders (id INT)')).assertTrue();
      expect(shouldInvalidateMetadataAfterExecution(response, true, 'SELECT 1')).assertFalse();
      expect(shouldInvalidateMetadataAfterExecution(response, false,
        'CREATE TABLE sales.orders (id INT)')).assertFalse();
      response.driverSucceeded = false;
      expect(shouldInvalidateMetadataAfterExecution(response, true,
        'CREATE TABLE sales.orders (id INT)')).assertFalse();
    });
  });
}

function metadataIndex(name: string): MetadataIndex {
  const index = new MetadataIndex();
  index.name = name;
  index.unique = name === 'PRIMARY';
  index.primary = name === 'PRIMARY';
  return index;
}

function metadataForeignKey(name: string): MetadataForeignKey {
  const foreignKey = new MetadataForeignKey();
  foreignKey.name = name;
  foreignKey.referencedSchema = 'app';
  foreignKey.referencedTable = 'customers';
  return foreignKey;
}