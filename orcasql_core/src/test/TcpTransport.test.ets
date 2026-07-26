import { describe, it, expect } from '@ohos/hypium';
import { OrcaSqlError, OrcaSqlErrorKind } from '../main/ets/core/model/OrcaSqlError';
import { TcpByteSender, TcpTransport } from '../main/ets/core/transport/TcpTransport';
import { remainingPacketWriteTimeMs } from '../main/ets/mysql/protocol/PacketChannel';

class HangingSender implements TcpByteSender {
  send(data: Uint8Array): Promise<void> {
    return new Promise<void>((resolve: () => void,
      reject: (reason?: Object) => void): void => {});
  }
}

export default function tcpTransportTest() {
  describe('TcpTransport', () => {
    it('rejectsAndClearsAPendingReadAtItsDeadline', 0, async () => {
      const transport = new TcpTransport();
      let first: OrcaSqlError | null = null;
      try {
        await transport.read(1, 1);
      } catch (error) {
        first = error as OrcaSqlError;
      }
      expect(first !== null).assertTrue();
      expect(first!.kind).assertEqual(OrcaSqlErrorKind.Protocol);

      let second: OrcaSqlError | null = null;
      try {
        await transport.read(1, 1);
      } catch (error) {
        second = error as OrcaSqlError;
      }
      expect(second !== null).assertTrue();
      expect(second!.kind).assertEqual(OrcaSqlErrorKind.Protocol);
    });

    it('rejectsAHangingSendAtItsDeadline', 0, async () => {
      const transport = new TcpTransport(new HangingSender());
      const pendingRead = transport.read(1);
      let writeError: OrcaSqlError | null = null;
      try {
        await transport.write(new Uint8Array(new ArrayBuffer(1)), 1);
      } catch (error) {
        writeError = error as OrcaSqlError;
      }
      let readError: OrcaSqlError | null = null;
      try {
        await pendingRead;
      } catch (error) {
        readError = error as OrcaSqlError;
      }

      expect(writeError !== null).assertTrue();
      expect(writeError!.kind).assertEqual(OrcaSqlErrorKind.Protocol);
      expect(readError !== null).assertTrue();
      expect(readError!.kind).assertEqual(OrcaSqlErrorKind.Protocol);
      let laterError: OrcaSqlError | null = null;
      try {
        await transport.write(new Uint8Array(new ArrayBuffer(1)), 1);
      } catch (error) {
        laterError = error as OrcaSqlError;
      }
      expect(laterError !== null).assertTrue();
      expect(laterError!.kind).assertEqual(OrcaSqlErrorKind.Protocol);
    });

    it('keepsOneDecreasingDeadlineAcrossPacketFrames', 0, () => {
      expect(remainingPacketWriteTimeMs(5000, 1000, 1100)).assertEqual(4900);
      expect(remainingPacketWriteTimeMs(5000, 1000, 1500)).assertEqual(4500);
      expect(remainingPacketWriteTimeMs(5000, 1000, 6100) <= 0).assertTrue();
    });
  });
}
