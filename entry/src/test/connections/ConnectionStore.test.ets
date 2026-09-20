import { describe, expect, it } from '@ohos/hypium';
import { ConnectionProfileStoragePort, RecoverableConnectionStore } from
  '../../main/ets/features/connections/data/ConnectionStore';
import { ConnectionProfile, decodeConnectionProfiles, upsertConnectionProfile } from
  '../../main/ets/features/connections/model/ConnectionProfile';

class MemoryConnectionProfileStorage implements ConnectionProfileStoragePort {
  json: string | undefined = undefined;
  failRead: boolean = false;
  writes: number = 0;

  readProfiles(): string {
    if (this.failRead) throw new Error('synthetic read failure');
    return this.json === undefined ? '[]' : this.json;
  }

  writeProfiles(json: string): Promise<void> {
    this.writes++;
    this.json = json;
    return Promise.resolve();
  }
}

class NonStringConnectionProfileStorage implements ConnectionProfileStoragePort {
  writes: number = 0;

  readProfiles(): number {
    return 42;
  }

  writeProfiles(json: string): Promise<void> {
    this.writes++;
    return Promise.resolve();
  }
}

function loadRejected(store: RecoverableConnectionStore): boolean {
  try {
    store.load();
    return false;
  } catch (error) {
    return true;
  }
}

async function saveRejected(store: RecoverableConnectionStore,
  profiles: ConnectionProfile[]): Promise<boolean> {
  try {
    await store.saveAll(profiles);
    return false;
  } catch (error) {
    return true;
  }
}

export default function connectionStoreTest(): void {
  describe('ConnectionStore', () => {
    it('failedReadThenNewEditAndDeleteCannotOverwriteStoredProfiles', 0, async () => {
      const port = new MemoryConnectionProfileStorage();
      const original = '[{"id":"existing","host":"original"}]';
      port.json = original;
      port.failRead = true;
      const store = new RecoverableConnectionStore(port);
      const rejected = loadRejected(store);
      port.failRead = false;
      const created = decodeConnectionProfiles('[{"id":"new"}]');
      const edited = decodeConnectionProfiles('[{"id":"existing","host":"changed"}]');

      expect(await saveRejected(store, created)).assertTrue();
      expect(await saveRejected(store, edited)).assertTrue();
      expect(await saveRejected(store, [])).assertTrue();
      expect(rejected).assertTrue();
      expect(port.json).assertEqual(original);
      expect(port.writes).assertEqual(0);
    });

    it('failedDecodeNeverBecomesAnAuthoritativeEmptyLoad', 0, async () => {
      const invalid = ['not json', '', '{}', 'null', '[null]', '[{"name":"lost"}]',
        '[{"id":"good"},{"id":""}]', '[{"id":"duplicate"},{"id":"duplicate"}]',
        '[{"id":"good","kind":"MySQL"},{"id":"bad","kind":"unknown"}]'];
      for (const json of invalid) {
        const port = new MemoryConnectionProfileStorage();
        port.json = json;
        const store = new RecoverableConnectionStore(port);
        expect(loadRejected(store)).assertTrue();
        expect(await saveRejected(store, [])).assertTrue();
        expect(port.json).assertEqual(json);
        expect(port.writes).assertEqual(0);
      }
    });

    it('rejectsNonStringPreferencesValuesWithoutWriting', 0, async () => {
      const port = new NonStringConnectionProfileStorage();
      const store = new RecoverableConnectionStore(port);
      expect(loadRejected(store)).assertTrue();
      expect(await saveRejected(store, [])).assertTrue();
      expect(port.readProfiles()).assertEqual(42);
      expect(port.writes).assertEqual(0);
    });

    it('repeatedDecodeRetriesRemainReadOnlyUntilThePayloadIsValid', 0, async () => {
      const port = new MemoryConnectionProfileStorage();
      port.json = '[{"id":"existing"},null]';
      const original = port.json;
      const store = new RecoverableConnectionStore(port);
      expect(loadRejected(store)).assertTrue();
      expect(loadRejected(store)).assertTrue();
      expect(await saveRejected(store, [])).assertTrue();
      expect(port.json).assertEqual(original);
      expect(port.writes).assertEqual(0);

      port.json = '[{"id":"existing"}]';
      const recovered = store.load();
      expect(recovered.length).assertEqual(1);
      expect(recovered[0].id).assertEqual('existing');
      expect(port.writes).assertEqual(0);
      await store.saveAll(recovered);
      expect(port.writes).assertEqual(1);
    });

    it('successfulExplicitRetryRecoversProfilesBeforeAdmittingMutations', 0, async () => {
      const port = new MemoryConnectionProfileStorage();
      port.json = '[{"id":"existing","ssl":2,"serverVersion":"obsolete"}]';
      port.failRead = true;
      const store = new RecoverableConnectionStore(port);
      expect(loadRejected(store)).assertTrue();
      port.failRead = false;
      const recovered = store.load();
      expect(recovered.length).assertEqual(1);
      expect(recovered[0].id).assertEqual('existing');
      const created = decodeConnectionProfiles('[{"id":"new"}]')[0];
      await store.saveAll(upsertConnectionProfile(recovered, created));

      const saved = decodeConnectionProfiles(port.readProfiles());
      expect(saved.length).assertEqual(2);
      expect(saved[0].id).assertEqual('existing');
      expect(saved[1].id).assertEqual('new');
      expect(port.writes).assertEqual(1);
    });

    it('firstRunAndExplicitEmptyListsAllowCreatingTheFirstProfile', 0, async () => {
      const port = new MemoryConnectionProfileStorage();
      const store = new RecoverableConnectionStore(port);
      const initial = store.load();
      expect(initial.length).assertEqual(0);
      await store.saveAll(initial);
      expect(store.load().length).assertEqual(0);
      const created = decodeConnectionProfiles('[{"id":"first"}]')[0];
      await store.saveAll(upsertConnectionProfile(initial, created));
      expect(decodeConnectionProfiles(port.readProfiles())[0].id).assertEqual('first');
    });

    it('requiresSuccessfulRecoveryBeforeTheFirstSave', 0, async () => {
      const port = new MemoryConnectionProfileStorage();
      port.json = '[{"id":"existing"}]';
      const store = new RecoverableConnectionStore(port);
      expect(await saveRejected(store, [])).assertTrue();
      expect(port.writes).assertEqual(0);
      expect(decodeConnectionProfiles(port.readProfiles())[0].id).assertEqual('existing');
    });

    it('laterFailedLoadRevokesEarlierWriteAdmissionUntilRetry', 0, async () => {
      const port = new MemoryConnectionProfileStorage();
      port.json = '[{"id":"existing"}]';
      const store = new RecoverableConnectionStore(port);
      const previous = store.load();
      port.failRead = true;
      expect(loadRejected(store)).assertTrue();
      port.failRead = false;
      expect(await saveRejected(store, previous)).assertTrue();
      expect(port.writes).assertEqual(0);
      const recovered = store.load();
      await store.saveAll(recovered);
      expect(port.writes).assertEqual(1);
    });
  });
}
