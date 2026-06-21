import { DbDriver, DbCategory } from '../model/DbDriver';
import { DbKind } from '../model/ConnectionProfile';

/**
 * The engine registry. Only MySQL is offered for now; every other engine is
 * reserved (`available: false`) and stays hidden from the picker. To offer an
 * engine later, flip its `available` flag and wire its backend driver —
 * no UI rewrite required.
 */
export const DB_DRIVERS: DbDriver[] = [
  {
    id: 'mysql', name: 'MySQL', kind: DbKind.MySQL, glyph: '🐬', defaultPort: 3306,
    category: DbCategory.Popular, available: true, supportsSsl: true, supportsSchema: true,
    usesFile: false, tagline: 'Popular open-source relational database'
  },
  {
    id: 'mariadb', name: 'MariaDB', kind: DbKind.MariaDB, glyph: '🦭', defaultPort: 3306,
    category: DbCategory.Popular, available: false, supportsSsl: true, supportsSchema: true,
    usesFile: false, tagline: 'Community-developed MySQL fork'
  },
  {
    id: 'postgresql', name: 'PostgreSQL', kind: DbKind.PostgreSQL, glyph: '🐘', defaultPort: 5432,
    category: DbCategory.Popular, available: false, supportsSsl: true, supportsSchema: true,
    usesFile: false, tagline: 'Advanced open-source relational database'
  },
  {
    id: 'sqlserver', name: 'SQL Server', kind: DbKind.SqlServer, glyph: '🟦', defaultPort: 1433,
    category: DbCategory.SQL, available: false, supportsSsl: true, supportsSchema: true,
    usesFile: false, tagline: 'Microsoft relational database'
  },
  {
    id: 'oracle', name: 'Oracle', kind: DbKind.Oracle, glyph: '🔴', defaultPort: 1521,
    category: DbCategory.SQL, available: false, supportsSsl: true, supportsSchema: true,
    usesFile: false, tagline: 'Enterprise relational database'
  },
  {
    id: 'sqlite', name: 'SQLite', kind: DbKind.SQLite, glyph: '🪶', defaultPort: 0,
    category: DbCategory.Embedded, available: false, supportsSsl: false, supportsSchema: false,
    usesFile: true, tagline: 'Self-contained file-based database'
  },
  {
    id: 'mongodb', name: 'MongoDB', kind: DbKind.MongoDB, glyph: '🍃', defaultPort: 27017,
    category: DbCategory.NoSQL, available: false, supportsSsl: true, supportsSchema: false,
    usesFile: false, tagline: 'Document-oriented NoSQL database'
  },
  {
    id: 'redis', name: 'Redis', kind: DbKind.Redis, glyph: '🟥', defaultPort: 6379,
    category: DbCategory.NoSQL, available: false, supportsSsl: true, supportsSchema: false,
    usesFile: false, tagline: 'In-memory key-value store'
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
