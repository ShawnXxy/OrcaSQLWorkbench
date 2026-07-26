import { SqlDialectProfile } from '../model/SqlDialectProfile';

const MYSQL_DIALECT: SqlDialectProfile = createMySqlDialect();

export function sqlDialectProfileById(driverId: string): SqlDialectProfile | null {
  return driverId === MYSQL_DIALECT.driverId ? MYSQL_DIALECT : null;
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