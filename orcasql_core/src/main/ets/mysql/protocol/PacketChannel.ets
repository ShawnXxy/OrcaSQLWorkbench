import { PacketByteTransport } from '../../core/transport/TcpTransport';
import { PacketReader } from './PacketReader';
import { Logger } from '../../core/diagnostics/Logger';
import { LogTag } from '../../core/diagnostics/LogSink';
import { OrcaSqlError } from '../../core/model/OrcaSqlError';
import { monotonicNowMs } from '../../core/time/MonotonicClock';

/** One logical protocol packet: 1-byte sequence id + payload. */
export class MysqlPacket {
  seq: number;
  payload: Uint8Array;

  constructor(seq: number, payload: Uint8Array) {
    this.seq = seq;
    this.payload = payload;
  }

  reader(): PacketReader {
    return new PacketReader(this.payload);
  }
}

export interface MysqlPacketSource {
  readPacket(timeoutMs?: number): Promise<MysqlPacket>;
}

/**
 * MySQL packet framing over a byte-stream transport.
 * Frame = [3-byte LE length][1-byte sequence][payload]. Reassembles 0xFFFFFF-chunked
 * large packets and tracks the running sequence id (reset per command/handshake).
 */
export class PacketChannel implements MysqlPacketSource {
  private transport: PacketByteTransport;
  private seq: number = 0;

  constructor(transport: PacketByteTransport) {
    this.transport = transport;
  }

  resetSequence(): void {
    this.seq = 0;
  }

  setSequence(v: number): void {
    this.seq = v & 0xff;
  }

  get sequence(): number {
    return this.seq;
  }

  async readPacket(timeoutMs: number = 0): Promise<MysqlPacket> {
    const startedAtMs = monotonicNowMs();
    const header = await this.readBytes(4, timeoutMs, startedAtMs);
    let len = header[0] | (header[1] << 8) | (header[2] << 16);
    const firstSeq = header[3];
    let payload = await this.readBytes(len, timeoutMs, startedAtMs);
    this.seq = (firstSeq + 1) & 0xff;

    // A payload of exactly 0xFFFFFF means more chunks follow; reassemble them.
    if (len === 0xffffff) {
      Logger.d(LogTag.Proto, 'reassembling multi-packet payload seq=' + firstSeq);
    }
    while (len === 0xffffff) {
      const moreHeader = await this.readBytes(4, timeoutMs, startedAtMs);
      const moreLen = moreHeader[0] | (moreHeader[1] << 8) | (moreHeader[2] << 16);
      const moreSeq = moreHeader[3];
      const chunk = await this.readBytes(moreLen, timeoutMs, startedAtMs);
      payload = concat(payload, chunk);
      len = moreLen;
      this.seq = (moreSeq + 1) & 0xff;
    }
    return new MysqlPacket(firstSeq, payload);
  }

  private readBytes(length: number, timeoutMs: number, startedAtMs: number): Promise<Uint8Array> {
    if (timeoutMs <= 0) return this.transport.read(length);
    const remaining = timeoutMs - (monotonicNowMs() - startedAtMs);
    if (remaining <= 0) {
      return Promise.reject(OrcaSqlError.protocol(
        'Truncated result exceeded synchronization drain time budget'));
    }
    return this.transport.read(length, remaining);
  }

  async writePacket(payload: Uint8Array, timeoutMs: number = 0): Promise<void> {
    const startedAtMs = monotonicNowMs();
    if (payload.length < 0xffffff) {
      await this.writeFrame(this.frame(payload, 0, payload.length), timeoutMs, startedAtMs);
      this.seq = (this.seq + 1) & 0xff;
      return;
    }
    // Large payload: split into 0xFFFFFF chunks (rare in v1).
    let offset = 0;
    while (offset < payload.length) {
      const chunkLen = Math.min(0xffffff, payload.length - offset);
      await this.writeFrame(this.frame(payload, offset, chunkLen), timeoutMs, startedAtMs);
      this.seq = (this.seq + 1) & 0xff;
      offset += chunkLen;
    }
    if (payload.length % 0xffffff === 0) {
      await this.writeFrame(this.frame(payload, 0, 0), timeoutMs, startedAtMs); // trailing empty packet
      this.seq = (this.seq + 1) & 0xff;
    }
  }

  private writeFrame(frame: Uint8Array, timeoutMs: number, startedAtMs: number): Promise<void> {
    if (timeoutMs <= 0) return this.transport.write(frame);
    const remaining = remainingPacketWriteTimeMs(timeoutMs, startedAtMs, monotonicNowMs());
    if (remaining <= 0) {
      return Promise.reject(OrcaSqlError.protocol(
        'Truncated result exceeded synchronization drain time budget'));
    }
    return this.transport.write(frame, remaining);
  }

  private frame(payload: Uint8Array, offset: number, len: number): Uint8Array {
    const out = new Uint8Array(4 + len);
    out[0] = len & 0xff;
    out[1] = (len >>> 8) & 0xff;
    out[2] = (len >>> 16) & 0xff;
    out[3] = this.seq & 0xff;
    out.set(payload.subarray(offset, offset + len), 4);
    return out;
  }
}

export function remainingPacketWriteTimeMs(timeoutMs: number,
  startedAtMs: number, nowMs: number): number {
  return timeoutMs - (nowMs - startedAtMs);
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}
