import { describe, it, expect } from '@ohos/hypium';
import { CatalogInfo, ColumnInfo, ConnectionState, DatabaseContext, DatabaseSessionStatus, DbObjectInfo,
  DbObjectKind, ForeignKeyInfo, IndexInfo, QueryExecutionSummary, QueryOptions, QueryResult, SchemaInfo,
  ServerInfo } from '@arkdb/mysql';
import type { DbConnection, MetadataProvider, QueryResultSink } from '@arkdb/mysql';
import { SessionRegistry } from '../../main/ets/workers/SessionRegistry';

class Deferred {
  readonly promise: Promise<void>;
  private complete: () => void = (): void => {};

  constructor() {
    this.promise = new Promise<void>((resolve: () => void): void => {
      this.complete = resolve;
    });
  }

  resolve(): void {
    this.complete();
  }
}

class FakeConnection implements DbConnection {
  readonly serverInfo: ServerInfo = new ServerInfo();
  readonly sessionStatus: DatabaseSessionStatus = new DatabaseSessionStatus();
  state: ConnectionState = ConnectionState.Idle;
  failClose: boolean = false;

  constructor(handle: string) {
    this.serverInfo.connectionHandle = handle;
  }

  async connect(): Promise<void> {
    this.state = ConnectionState.Ready;
  }

  async ping(): Promise<void> {}

  async query(sql: string): Promise<QueryResult> {
    return new QueryResult();
  }

  async queryStream(sql: string, options: QueryOptions,
    sink: QueryResultSink): Promise<QueryExecutionSummary> {
    return new QueryExecutionSummary();
  }

  async changeContext(context: DatabaseContext): Promise<void> {}

  async setAutocommit(enabled: boolean): Promise<DatabaseSessionStatus> {
    this.sessionStatus.autocommit = enabled;
    return this.sessionStatus;
  }

  async commit(): Promise<DatabaseSessionStatus> {
    return this.sessionStatus;
  }

  async rollback(): Promise<DatabaseSessionStatus> {
    return this.sessionStatus;
  }

  async close(): Promise<void> {
    this.state = ConnectionState.Closed;
    if (this.failClose) throw new Error('close failed');
  }
}

class FakeMetadataProvider implements MetadataProvider {
  async listCatalogs(): Promise<CatalogInfo[]> {
    return [];
  }

  async listSchemas(catalog: string): Promise<SchemaInfo[]> {
    return [];
  }

  async listObjects(context: DatabaseContext, kind: DbObjectKind): Promise<DbObjectInfo[]> {
    return [];
  }

  async listColumns(context: DatabaseContext, objectName: string): Promise<ColumnInfo[]> {
    return [];
  }

  async listIndexes(context: DatabaseContext, objectName: string): Promise<IndexInfo[]> {
    return [];
  }

  async listForeignKeys(context: DatabaseContext, objectName: string): Promise<ForeignKeyInfo[]> {
    return [];
  }
}

export default function sessionRegistryTest() {
  describe('SessionRegistry', () => {
    it('serializesOneSessionAndAllowsDifferentSessionsToProgress', 0, async () => {
      const registry = new SessionRegistry();
      await registry.openEditor('editor-a', 'profile', new FakeConnection('11'));
      await registry.openEditor('editor-b', 'profile', new FakeConnection('12'));
      const gate = new Deferred();
      const events: string[] = [];

      const firstA = registry.withConnection('editor-a', async (connection: DbConnection): Promise<void> => {
        events.push('a1-start');
        await gate.promise;
        events.push('a1-end');
      });
      const secondA = registry.withConnection('editor-a', async (connection: DbConnection): Promise<void> => {
        events.push('a2');
      }, (): void => { events.push('a2-dequeued'); });
      const firstB = registry.withConnection('editor-b', async (connection: DbConnection): Promise<void> => {
        events.push('b');
      });

      await firstB;
      expect(events.indexOf('a1-start') >= 0).assertTrue();
      expect(events.indexOf('b') >= 0).assertTrue();
      expect(events.indexOf('a2-dequeued')).assertEqual(-1);
      expect(events.indexOf('a2')).assertEqual(-1);
      gate.resolve();
      await firstA;
      await secondA;
      expect(events.indexOf('a2-dequeued') > events.indexOf('a1-end')).assertTrue();
      expect(events.indexOf('a2') > events.indexOf('a2-dequeued')).assertTrue();
      expect(events.indexOf('a2') > events.indexOf('a1-end')).assertTrue();
    });

    it('serializesMetadataOnlyOnBrowserSessions', 0, async () => {
      const registry = new SessionRegistry();
      const provider = new FakeMetadataProvider();
      await registry.openBrowser('browser', 'profile', new FakeConnection('13'), provider);
      await registry.openEditor('editor', 'profile', new FakeConnection('14'));
      const started = new Deferred();
      const gate = new Deferred();
      const events: string[] = [];

      const first = registry.withMetadata('browser', async (metadata: MetadataProvider): Promise<void> => {
        events.push('first-start');
        started.resolve();
        await gate.promise;
        events.push('first-end');
      });
      const second = registry.withMetadata('browser', async (metadata: MetadataProvider): Promise<void> => {
        events.push('second');
      });
      await started.promise;
      expect(events.indexOf('second')).assertEqual(-1);
      gate.resolve();
      await first;
      await second;
      expect(events.indexOf('second') > events.indexOf('first-end')).assertTrue();

      let rejected = false;
      try {
        await registry.withMetadata('editor', async (metadata: MetadataProvider): Promise<void> => {});
      } catch (error) {
        rejected = true;
      }
      expect(rejected).assertTrue();
    });

    it('forceClosesEditorOutsideItsBusyQueue', 0, async () => {
      const registry = new SessionRegistry();
      const connection = new FakeConnection('21');
      await registry.openEditor('editor-force', 'profile', connection);
      const started = new Deferred();
      const gate = new Deferred();
      const operation = registry.withConnection('editor-force',
        async (active: DbConnection): Promise<void> => {
          started.resolve();
          await gate.promise;
        });

      await started.promise;
      await registry.forceCloseEditor('editor-force');
      expect(connection.state).assertEqual(ConnectionState.Closed);
      gate.resolve();
      await operation;

      let rejected = false;
      try {
        await registry.withConnection('editor-force', async (active: DbConnection): Promise<void> => {});
      } catch (error) {
        rejected = true;
      }
      expect(rejected).assertTrue();
    });

    it('doesNotSkipConnectionWorkWhenDequeuedObserverFails', 0, async () => {
      const registry = new SessionRegistry();
      await registry.openEditor('editor-observer', 'profile', new FakeConnection('25'));
      let executed = false;

      await registry.withConnection('editor-observer',
        async (connection: DbConnection): Promise<void> => { executed = true; },
        (): void => { throw new Error('observer failed'); });

      expect(executed).assertTrue();
    });

    it('closesEveryProfileSessionWhenOneCloseFails', 0, async () => {
      const registry = new SessionRegistry();
      const first = new FakeConnection('31');
      const second = new FakeConnection('32');
      first.failClose = true;
      await registry.openEditor('editor-first', 'profile', first);
      await registry.openEditor('editor-second', 'profile', second);

      let rejected = false;
      try {
        await registry.closeProfile('profile');
      } catch (error) {
        rejected = true;
      }

      expect(rejected).assertTrue();
      expect(first.state).assertEqual(ConnectionState.Closed);
      expect(second.state).assertEqual(ConnectionState.Closed);
      expect(registry.size).assertEqual(0);
    });
  });
}