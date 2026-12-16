import { MySqlDriverFactory, ArkDbError } from '@arkdb/mysql';
import type { DbDriverFactory } from '@arkdb/mysql';
import { PostgresConnection, PostgresConnectionOptions, PostgresDriverFactory } from '@arkdb/postgres';
import { PostgresDriverAdapterFactory } from './PostgresDriverAdapter';

const POSTGRES_FACTORY: PostgresDriverFactory = new PostgresDriverFactory();

const DRIVER_FACTORIES: DbDriverFactory[] = [
  new MySqlDriverFactory(),
  new PostgresDriverAdapterFactory(
    POSTGRES_FACTORY.capabilities,
    (options: PostgresConnectionOptions): PostgresConnection => POSTGRES_FACTORY.create(options)
  )
];

export function driverFactoryById(driverId: string): DbDriverFactory {
  for (const factory of DRIVER_FACTORIES) {
    if (factory.driverId === driverId) {
      return factory;
    }
  }
  throw ArkDbError.validation('Unsupported database driver: ' + driverId);
}

export function driverUsesConnectionBoundCancel(driverId: string): boolean {
  return driverId === 'postgresql';
}
