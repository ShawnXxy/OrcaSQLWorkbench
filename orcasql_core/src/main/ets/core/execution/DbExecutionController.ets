import { OrcaSqlError } from '../model/OrcaSqlError';

export interface DbExecutionController {
  cancel(connectionHandle: string): Promise<void>;
  isInterruptionError(error: OrcaSqlError): boolean;
}