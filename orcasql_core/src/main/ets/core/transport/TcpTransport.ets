import { socket } from '@kit.NetworkKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { OrcaSqlError } from '../model/OrcaSqlError';
import { Logger } from '../diagnostics/Logger';
import { LogTag } from '../diagnostics/LogSink';

interface PendingRead {
  need: number;
  timeoutId: number;
  resolve: (value: Uint8Array | PromiseLike<Uint8Array>) => void;
  reject: (reason?: Object) => void;
}

export interface TcpByteSender {
  send(data: Uint8Array): Promise<void>;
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
  private sender: TcpByteSender | null;

  constructor(sender: TcpByteSender | null = null) {
    this.sender = sender;
  }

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
  read(n: number, timeoutMs: number = 0): Promise<Uint8Array> {
    return new Promise<Uint8Array>(
      (resolve: (value: Uint8Array | PromiseLike<Uint8Array>) => void, reject: (reason?: Object) => void): void => {
        if (this.fatal !== null) {
          reject(this.fatal);
          return;
        }
        if (this.pending !== null) {
          reject(OrcaSqlError.protocol('Concurrent transport reads are not supported'));
          return;
        }
        const pending: PendingRead = { need: n, timeoutId: 0, resolve: resolve, reject: reject };
        this.pending = pending;
        if (timeoutMs > 0) {
          pending.timeoutId = setTimeout((): void => {
            if (this.pending !== pending) return;
            this.pending = null;
            pending.reject(OrcaSqlError.protocol(
              'Truncated result exceeded synchronization drain time budget'));
          }, timeoutMs);
        }
        this.tryResolve();
      });
  }

  async write(data: Uint8Array, timeoutMs: number = 0): Promise<void> {
    if (this.fatal !== null) throw this.fatal as Error;
    const ab = new ArrayBuffer(data.length);
    new Uint8Array(ab).set(data);
    let operation: Promise<void>;
    if (this.sender !== null) {
      operation = this.sender.send(new Uint8Array(ab));
    } else {
      const tcp = this.tcp;
      if (tcp === null) throw OrcaSqlError.network('Cannot write: socket is not connected');
      const options: socket.TCPSendOptions = { data: ab };
      operation = tcp.send(options);
    }
    try {
      await this.awaitWrite(operation, timeoutMs);
    } catch (e) {
      if (e instanceof OrcaSqlError) throw e;
      throw OrcaSqlError.network('TCP send failed: ' + asMessage(e));
    }
  }

  private awaitWrite(operation: Promise<void>, timeoutMs: number): Promise<void> {
    if (timeoutMs <= 0) return operation;
    return new Promise<void>((resolve: () => void,
      reject: (reason?: Object) => void): void => {
      let settled = false;
      const timeoutId = setTimeout((): void => {
        if (settled) return;
        settled = true;
        const error = OrcaSqlError.protocol(
          'Truncated result exceeded synchronization drain time budget');
        this.fatal = error;
        this.failPending();
        reject(error);
      }, timeoutMs);
      operation.then(
        (): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timeoutId);
          resolve();
        },
        (error: Object): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timeoutId);
          reject(error);
        }
      );
    });
  }

  async close(): Promise<void> {
    const tcp = this.tcp;
    this.tcp = null;
    if (this.fatal === null) {
      this.fatal = OrcaSqlError.network('Connection closed');
    }
    this.failPending();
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
      this.clearPendingTimer(p);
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
      this.clearPendingTimer(p);
      p.reject(this.fatal);
      return;
    }
    if (this.rxLength < p.need) {
      return;
    }
    const out = this.take(p.need);
    this.pending = null;
    this.clearPendingTimer(p);
    p.resolve(out);
  }

  private clearPendingTimer(pending: PendingRead): void {
    if (pending.timeoutId !== 0) {
      clearTimeout(pending.timeoutId);
      pending.timeoutId = 0;
    }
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
