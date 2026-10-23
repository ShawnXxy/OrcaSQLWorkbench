import { ConnectionConfig, SslConfig } from '@arkdb/mysql';
import { ConnectionProfile } from './ConnectionProfile';
import { driverById } from '../data/DbDrivers';

export function configFromProfile(profile: ConnectionProfile,
  defaultSchema: string = profile.schema): ConnectionConfig {
  const config = new ConnectionConfig();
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

export function profileFromConfig(config: ConnectionConfig, id: string,
  name: string, driverId: string): ConnectionProfile {
  const driver = driverById(driverId);
  const profile: ConnectionProfile = {
    id: id,
    name: name,
    host: config.host,
    port: config.port,
    user: config.user,
    kind: driver.kind,
    ssl: config.ssl.mode,
    lastUsed: 'Just now',
    glyph: driver.glyph,
    driverId: driverId,
    schema: config.defaultSchema !== undefined ? config.defaultSchema : '',
    autocommit: config.autocommit,
    connectTimeoutMs: config.connectTimeoutMs,
    caCertPath: config.ssl.caCertPath,
    clientCertPath: config.ssl.clientCertPath,
    clientKeyPath: config.ssl.clientKeyPath,
    tlsVersions: config.ssl.tlsVersions !== undefined ? config.ssl.tlsVersions.join(',') : undefined,
    cipherSuites: config.ssl.cipherSuites
  };
  return profile;
}