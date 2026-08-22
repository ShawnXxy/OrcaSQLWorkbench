import { describe, it, expect } from '@ohos/hypium';
import { OrcaSqlError, OrcaSqlErrorKind } from '../../../main/ets/core/model/OrcaSqlError';
import { dnsNameFromSan, dnsNameMatchesHost, ipAddressBytes, TcpByteSender,
  TcpTransport } from '../../../main/ets/core/transport/TcpTransport';
import { remainingPacketWriteTimeMs } from '../../../main/ets/mysql/protocol/PacketChannel';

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

    it('matchesCertificateDnsNamesWithoutBroadeningWildcards', 0, () => {
      expect(dnsNameMatchesHost('db.example.com', 'DB.EXAMPLE.COM.')).assertTrue();
      expect(dnsNameMatchesHost('*.example.com', 'db.example.com')).assertTrue();
      expect(dnsNameMatchesHost('*.example.com', 'nested.db.example.com')).assertFalse();
      expect(dnsNameMatchesHost('*db.example.com', 'db.example.com')).assertFalse();
    });

    it('readsRawAndDerEncodedDnsSubjectAltNames', 0, () => {
      const raw = asciiBytes('db.example.com', 1);
      const der = new Uint8Array(raw.length + 1);
      der[0] = 0x82;
      der[1] = raw.length - 1;
      der.set(raw.subarray(0, raw.length - 1), 2);
      expect(dnsNameFromSan(raw)).assertEqual('db.example.com');
      expect(dnsNameFromSan(der)).assertEqual('db.example.com');
    });

    it('parsesIpLiteralsForCertificateIdentityMatching', 0, () => {
      const ipv4 = ipAddressBytes('127.0.0.1');
      expect(ipv4 !== null).assertTrue();
      expect(ipv4!.length).assertEqual(4);
      expect(ipv4![3]).assertEqual(1);

      const ipv6 = ipAddressBytes('[2001:db8::1]');
      expect(ipv6 !== null).assertTrue();
      expect(ipv6!.length).assertEqual(16);
      expect(ipv6![0]).assertEqual(0x20);
      expect(ipv6![15]).assertEqual(1);
      expect(ipAddressBytes('2001:db8::1::2') === null).assertTrue();
    });

  });
}

function asciiBytes(value: string, trailingZeroes: number): Uint8Array {
  const data = new Uint8Array(value.length + trailingZeroes);
  for (let index = 0; index < value.length; index++) data[index] = value.charCodeAt(index);
  return data;
}
