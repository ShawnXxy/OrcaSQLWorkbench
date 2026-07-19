import { describe, it, expect } from '@ohos/hypium';
import { SslMode } from '@arkdb/mysql';
import { ConnectionProfile, DbKind } from
  '../main/ets/features/connections/model/ConnectionProfile';
import { configFromProfile } from
  '../main/ets/features/connections/model/ConnectionProfileMapper';
import { QueryHistoryEntry } from '../main/ets/features/sql-editor/model/QueryHistory';
import { WorkspaceViewModel } from '../main/ets/features/sql-editor/services/WorkspaceViewModel';

export default function connectionProfileMapperTest() {
  describe('ConnectionProfileMapper', () => {
    it('mapsAHistoryTabsSchemaIntoItsEditorSessionConfig', 0, () => {
      const profile = profileWithSchema('saved_schema');
      const history = new QueryHistoryEntry();
      history.profileId = profile.id;
      history.schema = 'history_schema';
      history.sql = 'SELECT 1;';
      const model = new WorkspaceViewModel();
      const tab = model.openHistoryTab('history-tab', 'Query 1', history);

      expect(configFromProfile(profile).defaultSchema).assertEqual('saved_schema');
      expect(configFromProfile(profile, tab.schema).defaultSchema).assertEqual('history_schema');
    });
  });
}

function profileWithSchema(schema: string): ConnectionProfile {
  const profile: ConnectionProfile = {
    id: 'profile',
    name: 'Profile',
    host: 'localhost',
    port: 3306,
    user: 'user',
    serverVersion: '',
    kind: DbKind.MySQL,
    ssl: SslMode.DISABLED,
    lastUsed: '',
    glyph: 'DB',
    driverId: 'mysql',
    schema: schema,
    autocommit: true
  };
  return profile;
}