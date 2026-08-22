import { describe, it, expect } from '@ohos/hypium';
import { MetadataCatalog, MetadataClock, metadataRefreshToken,
  metadataRefreshTokenMatchesProfile } from '../../../main/ets/infrastructure/metadata/MetadataCatalog';
import { MetadataCatalogSource, MetadataColumn, MetadataObject } from
  '../../../main/ets/infrastructure/metadata/MetadataModels';
import { mayChangeMetadata } from
  '../../../main/ets/features/sql-editor/services/MetadataInvalidationPolicy';

class FakeClock implements MetadataClock {
  value: number = 1000;

  now(): number {
    return this.value;
  }
}

class FakeMetadataSource implements MetadataCatalogSource {
  schemaCalls: number = 0;
  objectCalls: number = 0;
  columnCalls: number = 0;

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

    it('notifiesMountedConsumersAfterInvalidation', 0, () => {
      const catalog = new MetadataCatalog(new FakeMetadataSource());
      let invalidatedProfile = '';
      let invalidatedGeneration = 0;
      let invalidatedSchema = '';
      let notificationCount = 0;
      catalog.setInvalidationListener((profileId: string, generation: number, schema: string): void => {
        invalidatedProfile = profileId;
        invalidatedGeneration = generation;
        invalidatedSchema = schema;
        notificationCount++;
      });

      catalog.invalidateSchema('profile', 'app');

      expect(invalidatedProfile).assertEqual('profile');
      expect(invalidatedGeneration).assertEqual(2);
      expect(invalidatedSchema).assertEqual('app');
      catalog.invalidateColumns('profile', 'app', 'users');
      expect(invalidatedGeneration).assertEqual(3);
      catalog.invalidateProfile('profile');
      expect(invalidatedGeneration).assertEqual(4);
      expect(invalidatedSchema).assertEqual('');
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
  });
}