import { ConnectionConfig, SslConfig } from '@arkdb/mysql';
import { ConnectionProfile } from './ConnectionProfile';

export function configFromProfile(profile: ConnectionProfile): ConnectionConfig {
  const config = new ConnectionConfig();
  config.id = profile.id;
  config.name = profile.name;
  config.driverId = profile.driverId;
  config.host = profile.host;
  config.port = profile.port;
  config.user = profile.user;
  config.autocommit = profile.autocommit !== undefined ? profile.autocommit : true;
  if (profile.schema.length > 0) {
    config.defaultSchema = profile.schema;
  }
  const ssl = new SslConfig();
  ssl.mode = profile.ssl;
  config.ssl = ssl;
  return config;
}