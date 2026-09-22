import { TreeNode, isCurrentConnectionLoad } from '../../features/object-browser/model/ObjectTree';
import { TestResult } from '../../infrastructure/rpc/EngineRpcClient';

export async function openSavedConnection(readPassword: () => Promise<string | null>,
  isCurrent: () => boolean, openSession: (password: string) => Promise<TestResult>): Promise<TestResult> {
  const password = await readPassword();
  if (!isCurrent()) throw new Error('Connection request superseded.');
  return openSession(password === null ? '' : password);
}

export function applySavedConnectionFailure(forest: TreeNode[], node: TreeNode,
  connectionVersion: number, error: Object): boolean {
  if (!isCurrentConnectionLoad(forest, node, connectionVersion)) return false;
  node.loading = false;
  node.connState = 'error';
  node.error = (error as Error).message;
  return true;
}
