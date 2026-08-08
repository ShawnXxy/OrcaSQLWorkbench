import { ConnectionConfig, SslConfig } from '@arkdb/mysql';
import { ConnectionProfile } from './ConnectionProfile';

export function configFromProfile(profile: ConnectionProfile,
  defaultSchema: string = profile.schema): ConnectionConfig {
  const config = new ConnectionConfig();
  config.id = profile.id;
  config.name = profile.name;
  config.driverId = profile.driverId;
  config.host = profile.host;
  config.port = profile.port;
  config.user = profile.user;
  config.autocommit = profile.autocommit !== undefined ? profile.autocommit : true;
  config.connectTimeoutMs = profile.connectTimeoutMs !== undefined ?
    profile.connectTimeoutMs : config.connectTimeoutMs;
  if (defaultSchema.length > 0) {
    config.defaultSchema = defaultSchema;
  }
  const ssl = new SslConfig();
  ssl.mode = profile.ssl;
  ssl.caCertPath = profile.caCertPath;
  ssl.clientCertPath = profile.clientCertPath;
  ssl.clientKeyPath = profile.clientKeyPath;
  ssl.tlsVersions = profile.tlsVersions !== undefined && profile.tlsVersions.length > 0 ?
    profile.tlsVersions.split(',') : undefined;
  ssl.cipherSuites = profile.cipherSuites;
  config.ssl = ssl;
  return config;
}