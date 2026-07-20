import { describe, it, expect } from '@ohos/hypium';
import { DatabaseSessionStatus, estimateSqlRowsBytes, QueryOptions, QueryResultMeta,
  QueryResultSink, QueryResultSummary, QueryRowChunk } from '../main/ets/core/model/QueryStream';
import { OrcaSqlError, OrcaSqlErrorKind } from '../main/ets/core/model/OrcaSqlError';
import { parseQueryStream } from '../main/ets/mysql/command/Query';
import { Capabilities, ColumnType, StatusFlags } from '../main/ets/mysql/protocol/Constants';
import { MysqlPacket, MysqlPacketSource } from '../main/ets/mysql/protocol/PacketChannel';
import { PacketReader } from '../main/ets/mysql/protocol/PacketReader';
import { PacketWriter } from '../main/ets/mysql/protocol/PacketWriter';

class FixtureSource implements MysqlPacketSource {
  packets: MysqlPacket[];

  constructor(packets: MysqlPacket[]) {
    this.packets = packets;
  }

  async readPacket(): Promise<MysqlPacket> {
    const packet = this.packets.shift();
    if (packet === undefined) {
      throw new Error('Fixture packet queue exhausted');
    }
    return packet;
  }
}

class RecordingSink implements QueryResultSink {
  starts: QueryResultMeta[] = [];
  chunks: QueryRowChunk[] = [];
  ends: QueryResultSummary[] = [];

  async onResultStart(meta: QueryResultMeta): Promise<void> {
    this.starts.push(meta);
    await Promise.resolve();
  }

  async onRows(chunk: QueryRowChunk): Promise<void> {
    this.chunks.push(chunk);
    await Promise.resolve();
  }

  async onResultEnd(summary: QueryResultSummary): Promise<void> {
    this.ends.push(summary);
    await Promise.resolve();
  }
}

export default function queryStreamTest() {
  describe('queryStream', () => {
    it('usesStableDecodedByteAccounting', 0, () => {
      const binary = new Uint8Array(new ArrayBuffer(3));
      binary[0] = 1;
      binary[1] = 2;
      binary[2] = 3;
      expect(estimateSqlRowsBytes([[null, 'ab', 42, 123n, binary]])).assertEqual(22);
    });

    it('streamsClassicEofInBoundedChunks', 0, async () => {
      const source = new FixtureSource([
        packet(bytes(1)), columnPacket('name'), eofPacket(StatusFlags.AUTOCOMMIT, 0),
        textRow('alpha'), textRow('beta'), textRow('gamma'), eofPacket(StatusFlags.AUTOCOMMIT, 1)
      ]);
      const sink = new RecordingSink();
      const options = new QueryOptions();
      options.maxChunkRows = 2;
      const execution = await parseQueryStream(source, Capabilities.PROTOCOL_41, options, sink);

      expect(sink.starts.length).assertEqual(1);
      expect(sink.chunks.length).assertEqual(2);
      expect(sink.chunks[0].rows.length).assertEqual(2);
      expect(sink.chunks[1].rows.length).assertEqual(1);
      expect(sink.ends[0].warningCount).assertEqual(1);
      expect(sink.ends[0].status.autocommit).assertTrue();
      expect(sink.ends[0].status.inTransaction).assertFalse();
      expect(execution.rowCount).assertEqual(3);
      expect(execution.loadedRowCount).assertEqual(3);
      expect(source.packets.length).assertEqual(0);
    });

    it('keepsNullEmptyAndTextNullFramingDistinct', 0, () => {
      const nullValue = new PacketReader(nullRow().payload).readLenEncBytes();
      const emptyValue = new PacketReader(binaryRow().payload).readLenEncBytes();
      const textNull = new PacketReader(binaryRow(0x4e, 0x55, 0x4c, 0x4c).payload).readLenEncBytes();

      expect(nullValue === null).assertTrue();
      expect(emptyValue !== null).assertTrue();
      expect(emptyValue!.length).assertEqual(0);
      expect(textNull !== null).assertTrue();
      expect(textNull!.length).assertEqual(4);
    });

    it('drainsDeprecatedEofRowsPastLimit', 0, async () => {
      const status = StatusFlags.AUTOCOMMIT | StatusFlags.IN_TRANS;
      const source = new FixtureSource([
        packet(bytes(1)), columnPacket('value'), textRow('one'), textRow('two'), textRow('three'),
        okPacket(0xfe, status, 0)
      ]);
      const sink = new RecordingSink();
      const options = new QueryOptions();
      options.maxRows = 2;
      const capabilities = Capabilities.PROTOCOL_41 | Capabilities.DEPRECATE_EOF;
      const execution = await parseQueryStream(source, capabilities, options, sink);

      expect(sink.ends[0].rowCount).assertEqual(3);
      expect(sink.ends[0].loadedRowCount).assertEqual(2);
      expect(sink.ends[0].truncated).assertTrue();
      expect(sink.ends[0].truncationReason).assertEqual('rowLimit');
      expect(execution.status.autocommit).assertTrue();
      expect(execution.status.inTransaction).assertTrue();
      expect(source.packets.length).assertEqual(0);
    });

    it('consumesMultipleOkResults', 0, async () => {
      const source = new FixtureSource([
        okPacket(0x00, StatusFlags.AUTOCOMMIT | StatusFlags.MORE_RESULTS_EXISTS, 0),
        okPacket(0x00, StatusFlags.AUTOCOMMIT, 2)
      ]);
      const sink = new RecordingSink();
      const execution = await parseQueryStream(source, Capabilities.PROTOCOL_41, new QueryOptions(), sink);

      expect(execution.resultSetCount).assertEqual(2);
      expect(sink.starts.length).assertEqual(2);
      expect(sink.ends.length).assertEqual(2);
      expect(sink.ends[1].warningCount).assertEqual(2);
      expect(source.packets.length).assertEqual(0);
    });

    it('truncatesAtDecodedByteBudget', 0, async () => {
      const source = new FixtureSource([
        packet(bytes(1)), columnPacket('payload', 63), eofPacket(StatusFlags.AUTOCOMMIT, 0),
        binaryRow(0x61, 0x62, 0x63), binaryRow(0x64, 0x65, 0x66), eofPacket(StatusFlags.AUTOCOMMIT, 0)
      ]);
      const sink = new RecordingSink();
      const options = new QueryOptions();
      options.maxResultBytes = 4;
      await parseQueryStream(source, Capabilities.PROTOCOL_41, options, sink);

      expect(sink.ends[0].rowCount).assertEqual(2);
      expect(sink.ends[0].loadedRowCount).assertEqual(1);
      expect(sink.ends[0].loadedBytes).assertEqual(3);
      expect(sink.ends[0].truncated).assertTrue();
      expect(sink.ends[0].truncationReason).assertEqual('resultBytes');
      expect(source.packets.length).assertEqual(0);
    });

    it('rejectsExcessiveResultSets', 0, async () => {
      const source = new FixtureSource([
        okPacket(0x00, StatusFlags.AUTOCOMMIT | StatusFlags.MORE_RESULTS_EXISTS, 0),
        okPacket(0x00, StatusFlags.AUTOCOMMIT | StatusFlags.MORE_RESULTS_EXISTS, 0),
        okPacket(0x00, StatusFlags.AUTOCOMMIT, 0)
      ]);
      const options = new QueryOptions();
      options.maxResultSets = 2;
      let caught: OrcaSqlError | null = null;
      try {
        await parseQueryStream(source, Capabilities.PROTOCOL_41, options, new RecordingSink());
      } catch (error) {
        caught = error as OrcaSqlError;
      }
      expect(caught !== null).assertTrue();
      expect(caught!.kind).assertEqual(OrcaSqlErrorKind.Protocol);
      expect(source.packets.length).assertEqual(1);
    });

    it('closesWhenDrainBudgetIsExceeded', 0, async () => {
      const source = new FixtureSource([
        packet(bytes(1)), columnPacket('value'), eofPacket(StatusFlags.AUTOCOMMIT, 0),
        binaryRow(0x31), binaryRow(0x31, 0x32, 0x33), eofPacket(StatusFlags.AUTOCOMMIT, 0)
      ]);
      const options = new QueryOptions();
      options.maxRows = 1;
      options.maxDrainBytes = 1;
      let caught: OrcaSqlError | null = null;
      try {
        await parseQueryStream(source, Capabilities.PROTOCOL_41, options, new RecordingSink());
      } catch (error) {
        caught = error as OrcaSqlError;
      }
      expect(caught !== null).assertTrue();
      expect(caught!.kind).assertEqual(OrcaSqlErrorKind.Protocol);
    });

    it('surfacesTypedServerError', 0, async () => {
      const source = new FixtureSource([errorPacket(1064, '42000', 'syntax error')]);
      const sink = new RecordingSink();
      let caught: OrcaSqlError | null = null;
      try {
        await parseQueryStream(source, Capabilities.PROTOCOL_41, new QueryOptions(), sink);
      } catch (error) {
        caught = error as OrcaSqlError;
      }
      expect(caught !== null).assertTrue();
      expect(caught!.kind).assertEqual(OrcaSqlErrorKind.Server);
      expect(caught!.code).assertEqual(1064);
    });

    it('clonesNormalizedSessionStatus', 0, () => {
      const status = new DatabaseSessionStatus();
      status.autocommit = false;
      status.inTransaction = true;
      const copy = status.clone();
      expect(copy.autocommit).assertFalse();
      expect(copy.inTransaction).assertTrue();
    });
  });
}

function packet(payload: Uint8Array): MysqlPacket {
  return new MysqlPacket(0, payload);
}

function bytes(...values: number[]): Uint8Array {
  return new Uint8Array(values);
}

function columnPacket(name: string, charset: number = 45): MysqlPacket {
  const writer = new PacketWriter();
  writer.writeLenEncString('def');
  writer.writeLenEncString('schema');
  writer.writeLenEncString('table');
  writer.writeLenEncString('table');
  writer.writeLenEncString(name);
  writer.writeLenEncString(name);
  writer.writeLenEncInt(12);
  writer.writeUInt16(charset);
  writer.writeUInt32(255);
  writer.writeUInt8(ColumnType.VAR_STRING);
  writer.writeUInt16(0);
  writer.writeUInt8(0);
  writer.writeUInt16(0);
  return packet(writer.toUint8Array());
}

function textRow(value: string): MysqlPacket {
  const writer = new PacketWriter();
  writer.writeLenEncString(value);
  return packet(writer.toUint8Array());
}

function nullRow(): MysqlPacket {
  return packet(bytes(0xfb));
}

function eofPacket(statusFlags: number, warnings: number): MysqlPacket {
  const writer = new PacketWriter();
  writer.writeUInt8(0xfe);
  writer.writeUInt16(warnings);
  writer.writeUInt16(statusFlags);
  return packet(writer.toUint8Array());
}

function okPacket(header: number, statusFlags: number, warnings: number): MysqlPacket {
  const writer = new PacketWriter();
  writer.writeUInt8(header);
  writer.writeLenEncInt(0);
  writer.writeLenEncInt(0);
  writer.writeUInt16(statusFlags);
  writer.writeUInt16(warnings);
  return packet(writer.toUint8Array());
}

function errorPacket(code: number, sqlState: string, message: string): MysqlPacket {
  const writer = new PacketWriter();
  writer.writeUInt8(0xff);
  writer.writeUInt16(code);
  writer.writeUInt8(0x23);
  writer.writeString(sqlState);
  writer.writeString(message);
  return packet(writer.toUint8Array());
}

function binaryRow(...value: number[]): MysqlPacket {
  const payload = new Uint8Array(value.length + 1);
  payload[0] = value.length;
  for (let index = 0; index < value.length; index += 1) {
    payload[index + 1] = value[index];
  }
  return packet(payload);
}