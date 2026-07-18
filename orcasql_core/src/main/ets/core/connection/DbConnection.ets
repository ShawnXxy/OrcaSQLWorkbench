import { DatabaseContext } from '../model/DatabaseContext';
import { ConnectionState, ServerInfo } from '../model/ServerInfo';
import { QueryResult } from '../model/QueryResult';

export interface DbConnection {
  connect(): Promise<void>;
  ping(): Promise<void>;
  query(sql: string): Promise<QueryResult>;
  changeContext(context: DatabaseContext): Promise<void>;
  close(): Promise<void>;
  readonly state: ConnectionState;
  readonly serverInfo: ServerInfo;
}
