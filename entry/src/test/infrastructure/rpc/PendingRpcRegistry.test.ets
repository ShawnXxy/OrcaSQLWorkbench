import { describe, it, expect } from '@ohos/hypium';
import { PendingRpcRegistry, PendingRpcRequest } from
  '../../../main/ets/infrastructure/rpc/PendingRpcRegistry';
import { RpcEvent, RpcResponse } from '../../../main/ets/infrastructure/rpc/RpcMessages';

export default function pendingRpcRegistryTest() {
  describe('PendingRpcRegistry', () => {
    it('keepsEventListenerUntilOneTerminalTake', 0, () => {
      const registry = new PendingRpcRegistry();
      let events = 0;
      const request = new PendingRpcRequest(1, 'executeStatement',
        (response: RpcResponse): void => {}, (error: Object): void => {}, 10, 0,
        (event: RpcEvent): void => { events++; });
      registry.add(request);
      registry.get(1)!.onEvent!(new RpcEvent());
      expect(events).assertEqual(1);
      expect(registry.size).assertEqual(1);
      expect(registry.take(1) === request).assertTrue();
      expect(registry.size).assertEqual(0);
      expect(registry.take(1) === null).assertTrue();
    });

    it('expiryTakeAndTerminationDrainLeaveNoPendingRequests', 0, () => {
      const registry = new PendingRpcRegistry();
      registry.add(pending(2, 'listObjects', 22));
      registry.add(pending(3, 'commit', 33));
      const expired = registry.take(2);
      expect(expired!.timerId).assertEqual(22);
      expect(registry.size).assertEqual(1);
      const drained = registry.drain();
      expect(drained.length).assertEqual(1);
      expect(drained[0].op).assertEqual('commit');
      expect(registry.size).assertEqual(0);
      expect(registry.drain().length).assertEqual(0);
      expect(drained.length).assertEqual(1);
    });

    it('rejectsDuplicatePendingIds', 0, () => {
      const registry = new PendingRpcRegistry();
      registry.add(pending(4, 'ping', 0));
      let rejected = false;
      try {
        registry.add(pending(4, 'ping', 0));
      } catch (error) {
        rejected = true;
      }
      expect(rejected).assertTrue();
    });
  });
}

function pending(id: number, op: string, timerId: number): PendingRpcRequest {
  return new PendingRpcRequest(id, op, (response: RpcResponse): void => {},
    (error: Object): void => {}, 1, timerId);
}