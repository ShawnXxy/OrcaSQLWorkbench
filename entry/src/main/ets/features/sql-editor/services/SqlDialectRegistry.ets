import { SqlDialectProfile } from '../model/SqlDialectProfile';

const MYSQL_DIALECT: SqlDialectProfile = createMySqlDialect();
const POSTGRESQL_DIALECT: SqlDialectProfile = createPostgreSqlDialect();

export function sqlDialectProfileById(driverId: string): SqlDialectProfile | null {
  if (driverId === MYSQL_DIALECT.driverId) return MYSQL_DIALECT;
  if (driverId === POSTGRESQL_DIALECT.driverId) return POSTGRESQL_DIALECT;
  return null;
}

export function requireSqlDialectProfile(driverId: string): SqlDialectProfile {
  const profile = sqlDialectProfileById(driverId);
  if (profile === null) {
    throw new Error('No SQL editor dialect is registered for driver: ' + driverId);
  }
  return profile;
}

function createMySqlDialect(): SqlDialectProfile {
  const profile = new SqlDialectProfile();
  profile.driverId = 'mysql';
  profile.codeMirrorDialect = 'mysql';
  profile.formatterLanguage = 'mysql';
  profile.identifierOpen = '`';
  profile.identifierClose = '`';
  profile.defaultDelimiter = ';';
  profile.supportsDelimiterCommand = true;
  profile.keywordCase = 'upper';
  return profile;
}

function createPostgreSqlDialect(): SqlDialectProfile {
  const profile = new SqlDialectProfile();
  profile.driverId = 'postgresql';
  profile.codeMirrorDialect = 'postgresql';
  profile.formatterLanguage = 'postgresql';
  profile.identifierOpen = '"';
  profile.identifierClose = '"';
  profile.defaultDelimiter = ';';
  profile.supportsDelimiterCommand = false;
  profile.keywordCase = 'upper';
  return profile;
}