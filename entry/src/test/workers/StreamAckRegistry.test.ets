import { describe, it, expect } from '@ohos/hypium';
import { StreamAckRegistry } from '../../main/ets/workers/StreamAckRegistry';

export default function streamAckRegistryTest() {
  describe('StreamAckRegistry', () => {
    it('releasesOnlyTheMatchingChunk', 0, async () => {
      const registry = new StreamAckRegistry();
      const waiting = registry.wait(7, 'editor-a', 3);

      expect(registry.size).assertEqual(1);
      expect(registry.acknowledge(7, 2)).assertFalse();
      expect(registry.size).assertEqual(1);
      expect(registry.acknowledge(8, 3)).assertFalse();
      expect(registry.acknowledge(7, 3)).assertTrue();
      await waiting;
      expect(registry.size).assertEqual(0);
      expect(registry.acknowledge(7, 3)).assertFalse();
    });

    it('rejectsBlockedChunksWhenSessionCloses', 0, async () => {
      const registry = new StreamAckRegistry();
      const observed = registry.wait(9, 'editor-b', 1).then(
        (): boolean => false,
        (error: Object): boolean => true
      );

      registry.rejectSession('editor-b', 'Session closed.');

      expect(await observed).assertTrue();
      expect(registry.size).assertEqual(0);
    });

    it('releasesBlockedChunkForCancellation', 0, async () => {
      const registry = new StreamAckRegistry();
      const waiting = registry.wait(12, 'editor-c', 4);

      expect(registry.releaseRequest(12)).assertTrue();
      await waiting;
      expect(registry.size).assertEqual(0);
      expect(registry.acknowledge(12, 4)).assertFalse();
      expect(registry.releaseRequest(12)).assertFalse();
    });

    it('releasesChunksRegisteredAfterCancellationSettles', 0, async () => {
      const registry = new StreamAckRegistry();

      expect(registry.releaseRequest(13)).assertTrue();
      await registry.wait(13, 'editor-d', 5);
      await registry.wait(13, 'editor-d', 6);

      expect(registry.size).assertEqual(0);
      expect(registry.rejectRequest(13, 'Statement completed.')).assertTrue();
    });
  });
}