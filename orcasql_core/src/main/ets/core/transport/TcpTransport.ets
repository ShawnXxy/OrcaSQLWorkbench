import { socket } from '@kit.NetworkKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { OrcaSqlError } from '../model/OrcaSqlError';
import { Logger } from '../diagnostics/Logger';
import { LogTag } from '../diagnostics/LogSink';

interface PendingRead {
  need: number;
  resolve: (value: Uint8Array | PromiseLike<Uint8Array>) => void;
  reject: (reason?: Object) => void;
}

/**
 * Thin TCP byte-stream over the HarmonyOS TCPSocket. Inbound bytes accumulate into a
 * chunk queue; the framing layer pulls exact-length reads. One sequential reader at a
 * time (the protocol is strictly request/response per connection).
 */
export class TcpTransport {
  private tcp: socket.TCPSocket | null = null;
  private rxChunks: Uint8Array[] = [];
  private rxLength: number = 0;
  private pending: PendingRead | null = null;
  private fatal: Object | null = null;

  async connect(host: string, port: number, timeoutMs: number): Promise<void> {
    const tcp: socket.TCPSocket = socket.constructTCPSocketInstance();
    this.tcp = tcp;
    tcp.on('message', (info: socket.SocketMessageInfo): void => {
      this.onData(new Uint8Array(info.message));
    });
    tcp.on('close', (): void => {
      this.onClose();
    });
    tcp.on('error', (err: BusinessError): void => {
      this.onError(err);
    });
    const address: socket.NetAddress = { address: host, port: port };
    const options: socket.TCPConnectOptions = { address: address, timeout: timeoutMs };
    try {
      await tcp.connect(options);
      Logger.d(LogTag.Net, 'tcp connected host=' + Logger.mask(host) + ' port=' + port);
    } catch (e) {
      Logger.w(LogTag.Net, 'tcp connect failed host=' + Logger.mask(host) + ' port=' + port + ': ' + asMessage(e));
      throw OrcaSqlError.network('TCP connect to ' + host + ':' + port + ' failed: ' + asMessage(e));
    }
  }

  /** Resolve exactly n bytes (waiting for inbound data as needed). */
  read(n: number): Promise<Uint8Array> {
    return new Promise<Uint8Array>(
      (resolve: (value: Uint8Array | PromiseLike<Uint8Array>) => void, reject: (reason?: Object) => void): void => {
        if (this.fatal !== null) {
          reject(this.fatal);
          return;
        }
        this.pending = { need: n, resolve: resolve, reject: reject };
        this.tryResolve();
      });
  }

  async write(data: Uint8Array): Promise<void> {
    const tcp = this.tcp;
    if (tcp === null) {
      throw OrcaSqlError.network('Cannot write: socket is not connected');
    }
    const ab = new ArrayBuffer(data.length);
    new Uint8Array(ab).set(data);
    const options: socket.TCPSendOptions = { data: ab };
    try {
      await tcp.send(options);
    } catch (e) {
      throw OrcaSqlError.network('TCP send failed: ' + asMessage(e));
    }
  }

  async close(): Promise<void> {
    const tcp = this.tcp;
    this.tcp = null;
    if (this.fatal === null) {
      this.fatal = OrcaSqlError.network('Connection closed');
    }
    if (tcp !== null) {
      try {
        await tcp.close();
      } catch (e) {
        // already closed — ignore
      }
    }
  }

  private onData(chunk: Uint8Array): void {
    if (chunk.length === 0) {
      return;
    }
    this.rxChunks.push(chunk);
    this.rxLength += chunk.length;
    this.tryResolve();
  }

  private onClose(): void {
    if (this.fatal === null) {
      this.fatal = OrcaSqlError.network('Connection closed by server');
    }
    Logger.d(LogTag.Net, 'socket closed');
    this.failPending();
  }

  private onError(err: BusinessError): void {
    this.fatal = OrcaSqlError.network('Socket error: ' + asMessage(err));
    Logger.w(LogTag.Net, 'socket error: ' + asMessage(err));
    this.failPending();
  }

  private failPending(): void {
    const p = this.pending;
    if (p !== null && this.fatal !== null) {
      this.pending = null;
      p.reject(this.fatal);
    }
  }

  private tryResolve(): void {
    const p = this.pending;
    if (p === null) {
      return;
    }
    if (this.fatal !== null) {
      this.pending = null;
      p.reject(this.fatal);
      return;
    }
    if (this.rxLength < p.need) {
      return;
    }
    const out = this.take(p.need);
    this.pending = null;
    p.resolve(out);
  }

  private take(n: number): Uint8Array {
    const out = new Uint8Array(n);
    let off = 0;
    while (off < n) {
      const head = this.rxChunks[0];
      const want = n - off;
      if (head.length <= want) {
        out.set(head, off);
        off += head.length;
        this.rxChunks.shift();
      } else {
        out.set(head.subarray(0, want), off);
        this.rxChunks[0] = head.subarray(want);
        off += want;
      }
    }
    this.rxLength -= n;
    return out;
  }
}

function asMessage(e: Object): string {
  const be = e as BusinessError;
  if (be !== null && be !== undefined && be.message !== undefined) {
    return be.message;
  }
  return String(e);
}
