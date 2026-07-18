import { TcpTransport } from '../../core/transport/TcpTransport';
import { PacketReader } from './PacketReader';
import { Logger } from '../../core/diagnostics/Logger';
import { LogTag } from '../../core/diagnostics/LogSink';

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
  readPacket(): Promise<MysqlPacket>;
}

/**
 * MySQL packet framing over a byte-stream transport.
 * Frame = [3-byte LE length][1-byte sequence][payload]. Reassembles 0xFFFFFF-chunked
 * large packets and tracks the running sequence id (reset per command/handshake).
 */
export class PacketChannel implements MysqlPacketSource {
  private transport: TcpTransport;
  private seq: number = 0;

  constructor(transport: TcpTransport) {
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

  async readPacket(): Promise<MysqlPacket> {
    const header = await this.transport.read(4);
    let len = header[0] | (header[1] << 8) | (header[2] << 16);
    const firstSeq = header[3];
    let payload = await this.transport.read(len);
    this.seq = (firstSeq + 1) & 0xff;

    // A payload of exactly 0xFFFFFF means more chunks follow; reassemble them.
    if (len === 0xffffff) {
      Logger.d(LogTag.Proto, 'reassembling multi-packet payload seq=' + firstSeq);
    }
    while (len === 0xffffff) {
      const moreHeader = await this.transport.read(4);
      const moreLen = moreHeader[0] | (moreHeader[1] << 8) | (moreHeader[2] << 16);
      const moreSeq = moreHeader[3];
      const chunk = await this.transport.read(moreLen);
      payload = concat(payload, chunk);
      len = moreLen;
      this.seq = (moreSeq + 1) & 0xff;
    }
    return new MysqlPacket(firstSeq, payload);
  }

  async writePacket(payload: Uint8Array): Promise<void> {
    if (payload.length < 0xffffff) {
      await this.transport.write(this.frame(payload, 0, payload.length));
      this.seq = (this.seq + 1) & 0xff;
      return;
    }
    // Large payload: split into 0xFFFFFF chunks (rare in v1).
    let offset = 0;
    while (offset < payload.length) {
      const chunkLen = Math.min(0xffffff, payload.length - offset);
      await this.transport.write(this.frame(payload, offset, chunkLen));
      this.seq = (this.seq + 1) & 0xff;
      offset += chunkLen;
    }
    if (payload.length % 0xffffff === 0) {
      await this.transport.write(this.frame(payload, 0, 0)); // trailing empty packet
      this.seq = (this.seq + 1) & 0xff;
    }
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

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}
