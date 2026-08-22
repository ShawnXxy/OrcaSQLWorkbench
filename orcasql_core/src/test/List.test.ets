import coreTests from './core/List.test';
import mysqlTests from './mysql/List.test';

export default function testsuite(): void {
  coreTests();
  mysqlTests();
}