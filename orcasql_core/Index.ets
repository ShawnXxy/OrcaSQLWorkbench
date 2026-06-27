/**
 * orcasql_core — public API barrel (HAR entry, see oh-package.json5 "main").
 *
 * Headless MySQL/MariaDB engine. No UI imports. Consumers (the `entry` HAP, a future
 * CLI, or an ohpm release) import the canonical model + connection API from here.
 */

export { OrcaSqlError, OrcaSqlErrorKind } from './src/main/ets/model/OrcaSqlError';
export { SslMode, SslConfig, ConnectionConfig } from './src/main/ets/model/ConnectionConfig';
export { ConnectionState, ServerFamily, ServerInfo } from './src/main/ets/model/ServerInfo';
export { ColumnDef, QueryResult } from './src/main/ets/model/QueryResult';
export type { SqlValue } from './src/main/ets/model/QueryResult';

// Connection API
export { MySqlConnection, createMySqlConnection } from './src/main/ets/MySqlConnection';

// Logging & diagnostics
export { LogLevel, LOG_DOMAIN, LogTag } from './src/main/ets/diag/LogSink';
export type { LogSink } from './src/main/ets/diag/LogSink';
export { Logger } from './src/main/ets/diag/Logger';
