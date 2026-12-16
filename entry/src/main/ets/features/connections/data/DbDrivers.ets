import { SslMode } from '@arkdb/mysql';
import { DbDriver, DbCategory } from '../model/DbDriver';
import { DbKind, SSL_MODE_ORDER } from '../model/ConnectionProfile';

const POSTGRES_SSL_MODES: SslMode[] = [
  SslMode.DISABLED,
  SslMode.REQUIRED,
  SslMode.VERIFY_CA,
  SslMode.VERIFY_IDENTITY
];

/**
 * The engine registry. MySQL and PostgreSQL are currently enabled; every other
 * engine is reserved (`available: false`) and stays hidden from the picker.
 */
export const DB_DRIVERS: DbDriver[] = [
  {
    id: 'mysql', name: 'MySQL', kind: DbKind.MySQL, glyph: '🐬', defaultPort: 3306,
    category: DbCategory.Popular, available: true, supportsSsl: true, supportsSchema: true,
    usesFile: false, supportsAutocommitToggle: true, supportsEvents: true, catalogIsDatabase: false,
    sslModes: SSL_MODE_ORDER, defaultSslMode: SslMode.PREFERRED,
    tagline: $r('app.string.mysql_tagline')
  },
  {
    id: 'postgresql', name: 'PostgreSQL', kind: DbKind.PostgreSQL, glyph: '🐘', defaultPort: 5432,
    category: DbCategory.Popular, available: true, supportsSsl: true, supportsSchema: true,
    usesFile: false, supportsAutocommitToggle: false, supportsEvents: false, catalogIsDatabase: true,
    sslModes: POSTGRES_SSL_MODES, defaultSslMode: SslMode.VERIFY_IDENTITY,
    tagline: $r('app.string.postgresql_tagline')
  },
  {
    id: 'sqlserver', name: 'SQL Server', kind: DbKind.SqlServer, glyph: '🟦', defaultPort: 1433,
    category: DbCategory.SQL, available: false, supportsSsl: true, supportsSchema: true,
    usesFile: false, supportsAutocommitToggle: true, supportsEvents: false, catalogIsDatabase: true,
    sslModes: SSL_MODE_ORDER, defaultSslMode: SslMode.PREFERRED,
    tagline: $r('app.string.sqlserver_tagline')
  },
  {
    id: 'oracle', name: 'Oracle', kind: DbKind.Oracle, glyph: '🔴', defaultPort: 1521,
    category: DbCategory.SQL, available: false, supportsSsl: true, supportsSchema: true,
    usesFile: false, supportsAutocommitToggle: true, supportsEvents: false, catalogIsDatabase: false,
    sslModes: SSL_MODE_ORDER, defaultSslMode: SslMode.PREFERRED,
    tagline: $r('app.string.oracle_tagline')
  },
  {
    id: 'sqlite', name: 'SQLite', kind: DbKind.SQLite, glyph: '🪶', defaultPort: 0,
    category: DbCategory.Embedded, available: false, supportsSsl: false, supportsSchema: false,
    usesFile: true, supportsAutocommitToggle: false, supportsEvents: false, catalogIsDatabase: false,
    sslModes: [SslMode.DISABLED], defaultSslMode: SslMode.DISABLED,
    tagline: $r('app.string.sqlite_tagline')
  },
  {
    id: 'mongodb', name: 'MongoDB', kind: DbKind.MongoDB, glyph: '🍃', defaultPort: 27017,
    category: DbCategory.NoSQL, available: false, supportsSsl: true, supportsSchema: false,
    usesFile: false, supportsAutocommitToggle: false, supportsEvents: false, catalogIsDatabase: true,
    sslModes: SSL_MODE_ORDER, defaultSslMode: SslMode.PREFERRED,
    tagline: $r('app.string.mongodb_tagline')
  },
  {
    id: 'redis', name: 'Redis', kind: DbKind.Redis, glyph: '🟥', defaultPort: 6379,
    category: DbCategory.NoSQL, available: false, supportsSsl: true, supportsSchema: false,
    usesFile: false, supportsAutocommitToggle: false, supportsEvents: false, catalogIsDatabase: false,
    sslModes: SSL_MODE_ORDER, defaultSslMode: SslMode.PREFERRED,
    tagline: $r('app.string.redis_tagline')
  }
];

/** Order in which categories appear in the picker. */
export const DB_CATEGORIES: DbCategory[] = [
  DbCategory.Popular, DbCategory.SQL, DbCategory.NoSQL, DbCategory.Embedded
];

/** Drivers belonging to a category, in registry order. */
export function driversByCategory(category: DbCategory): DbDriver[] {
  return DB_DRIVERS.filter((d: DbDriver): boolean => d.category === category);
}

/** Only the available (offered) drivers in a category — used to populate the picker. */
export function availableDriversByCategory(category: DbCategory): DbDriver[] {
  return DB_DRIVERS.filter((d: DbDriver): boolean => d.category === category && d.available);
}

/** Categories that currently have at least one available driver. */
export function visibleCategories(): DbCategory[] {
  return DB_CATEGORIES.filter((c: DbCategory): boolean => availableDriversByCategory(c).length > 0);
}

/** Look up a driver by id; falls back to the default (MySQL). */
export function driverById(id: string): DbDriver {
  for (const d of DB_DRIVERS) {
    if (d.id === id) {
      return d;
    }
  }
  return DB_DRIVERS[0];
}

/** Look up a driver by engine kind; falls back to the default (MySQL). */
export function driverByKind(kind: DbKind): DbDriver {
  for (const d of DB_DRIVERS) {
    if (d.kind === kind) {
      return d;
    }
  }
  return DB_DRIVERS[0];
}

/** The default engine offered when starting a new connection. */
export function defaultDriver(): DbDriver {
  return DB_DRIVERS[0];
}

export function driverSslModes(driverId: string): SslMode[] {
  return driverById(driverId).sslModes;
}

export function driverDefaultSslMode(driverId: string): SslMode {
  return driverById(driverId).defaultSslMode;
}

export function driverSupportsAutocommitToggle(driverId: string): boolean {
  return driverById(driverId).supportsAutocommitToggle;
}

export function driverSupportsEvents(driverId: string): boolean {
  return driverById(driverId).supportsEvents;
}

export function driverCatalogIsDatabase(driverId: string): boolean {
  return driverById(driverId).catalogIsDatabase;
}
