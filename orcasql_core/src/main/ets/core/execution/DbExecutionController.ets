export interface DbExecutionController {
  cancel(connectionHandle: string): Promise<void>;
}