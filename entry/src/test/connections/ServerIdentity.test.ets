import { describe, expect, it } from '@ohos/hypium';
import { formatServerIdentity, formatServerProductVersion, ServerIdentity,
  serverIdentityIsLive, ServerIdentitySource } from
  '../../main/ets/features/connections/model/ServerIdentity';

export default function serverIdentityTest() {
  describe('ServerIdentity', () => {
    it('formatsMatchingLiveProductAndDriver', 0, () => {
      const identity = liveIdentity(ServerIdentitySource.Browser, 'MySQL', 'MySQL', '8.0.44',
        '127.0.0.1', 3306);
      expect(formatServerIdentity(identity))
        .assertEqual('Browser connected · MySQL 8.0.44 · 127.0.0.1:3306');
    });

    it('disclosesCompatibleProductAndConfiguredDriver', 0, () => {
      const identity = liveIdentity(ServerIdentitySource.Editor, 'MySQL', 'MariaDB', '11.4',
        'db.example.com', 3306);
      expect(formatServerIdentity(identity))
        .assertEqual('Editor connected · MariaDB 11.4 · MySQL driver · db.example.com:3306');
    });

    it('disclosesUnavailableLiveVersion', 0, () => {
      const identity = liveIdentity(ServerIdentitySource.Browser, 'PostgreSQL', 'PostgreSQL', '',
        'pg.example.com', 5432);
      expect(formatServerIdentity(identity))
        .assertEqual('Browser connected · PostgreSQL · version unavailable · pg.example.com:5432');
    });

    it('formatsConfiguredDriverAsOfflinePlaceholder', 0, () => {
      const identity = new ServerIdentity();
      identity.configuredDriver = 'PostgreSQL';
      identity.host = 'pg.example.com';
      identity.port = 5432;
      expect(formatServerIdentity(identity))
        .assertEqual('Editor context · PostgreSQL · not connected · pg.example.com:5432');
    });

    it('formatsACompactLabelFromTheSameIdentity', 0, () => {
      const live = liveIdentity(ServerIdentitySource.Browser, 'MySQL', 'MariaDB', '11.4',
        'db.example.com', 3306);
      expect(formatServerProductVersion(live)).assertEqual('MariaDB 11.4');

      const noVersion = liveIdentity(ServerIdentitySource.Editor, 'MySQL', 'MySQL', '',
        'db.example.com', 3306);
      expect(formatServerProductVersion(noVersion)).assertEqual('MySQL');

      const offline = new ServerIdentity();
      offline.configuredDriver = 'PostgreSQL';
      // Offline must never show a version, only the configured engine.
      expect(formatServerProductVersion(offline)).assertEqual('PostgreSQL');
    });

    it('treatsEditorAndBrowserSessionsAsLiveTransportSources', 0, () => {
      const editor = new ServerIdentity();
      editor.source = ServerIdentitySource.Editor;
      expect(serverIdentityIsLive(editor)).assertTrue();
      const browser = new ServerIdentity();
      browser.source = ServerIdentitySource.Browser;
      expect(serverIdentityIsLive(browser)).assertTrue();
      expect(serverIdentityIsLive(new ServerIdentity())).assertFalse();
    });
  });
}

function liveIdentity(source: ServerIdentitySource, configuredDriver: string,
  detectedProduct: string, version: string, host: string, port: number): ServerIdentity {
  const identity = new ServerIdentity();
  identity.source = source;
  identity.configuredDriver = configuredDriver;
  identity.detectedProduct = detectedProduct;
  identity.version = version;
  identity.host = host;
  identity.port = port;
  return identity;
}