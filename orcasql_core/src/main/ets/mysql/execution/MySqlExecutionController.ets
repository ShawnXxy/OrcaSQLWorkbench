import { DbConnection } from '../../core/connection/DbConnection';
import { DbExecutionController } from '../../core/execution/DbExecutionController';
import { OrcaSqlError, OrcaSqlErrorKind } from '../../core/model/OrcaSqlError';

const MAX_MYSQL_CONNECTION_ID: bigint = 4294967295n;
const ER_NO_SUCH_THREAD: number = 1094;
const ER_QUERY_INTERRUPTED: number = 1317;

export class MySqlExecutionController implements DbExecutionController {
  private controlConnection: DbConnection;

  constructor(controlConnection: DbConnection) {
    this.controlConnection = controlConnection;
  }

  async cancel(connectionHandle: string): Promise<void> {
    const query = mysqlKillQueryForHandle(connectionHandle);
    try {
      await this.controlConnection.query(query);
    } catch (error) {
      if (error instanceof OrcaSqlError && error.kind === OrcaSqlErrorKind.Server &&
        error.code === ER_NO_SUCH_THREAD) {
        return;
      }
      throw error as Error;
    }
  }

  isInterruptionError(error: OrcaSqlError): boolean {
    return isMySqlInterruptionError(error);
  }
}

export function isMySqlInterruptionError(error: OrcaSqlError): boolean {
  return error.kind === OrcaSqlErrorKind.Server && error.code === ER_QUERY_INTERRUPTED;
}

export function mysqlKillQueryForHandle(connectionHandle: string): string {
  if (!/^\d+$/.test(connectionHandle)) {
    throw OrcaSqlError.validation('Invalid MySQL connection handle.');
  }
  const connectionId = BigInt(connectionHandle);
  if (connectionId < 1n || connectionId > MAX_MYSQL_CONNECTION_ID) {
    throw OrcaSqlError.validation('MySQL connection handle is outside the unsigned 32-bit range.');
  }
  return 'KILL QUERY ' + connectionId.toString(10);
}