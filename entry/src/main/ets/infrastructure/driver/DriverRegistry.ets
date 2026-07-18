import { MySqlDriverFactory, OrcaSqlError } from '@arkdb/mysql';
import type { DbDriverFactory } from '@arkdb/mysql';

const DRIVER_FACTORIES: DbDriverFactory[] = [
  new MySqlDriverFactory()
];

export function driverFactoryById(driverId: string): DbDriverFactory {
  for (const factory of DRIVER_FACTORIES) {
    if (factory.driverId === driverId) {
      return factory;
    }
  }
  throw OrcaSqlError.validation('Unsupported database driver: ' + driverId);
}
