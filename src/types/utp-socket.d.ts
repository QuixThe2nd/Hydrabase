declare module 'utp-socket' {
  import { EventEmitter } from 'events'
  import { Duplex } from 'stream'

  export interface UTPConnection extends Duplex {
    /** Private. Whether `close` was emitted, or is about to be. */
    _closed: boolean;
    /** Private. Stops the timers, forgets the connection and emits `close`, once. */
    _closing(): void;
    /** Private. How many packets the other side has not confirmed. They are sent again until it does. */
    _inflightPackets: number;
    /** Private. The id by which this side knows this connection. */
    _recvId: number;
    /** Private. The id by which the other side knows this connection. */
    _sendId: number;
    /** Private. The number of the next packet. */
    _seq: number;
    address(): AddressInfo;
    destroy(): void;
    on(event: 'close' | 'connect' | 'end', listener: () => void): this;
    on(event: 'error', listener: (err: Error) => void): this;
    on(event: 'data', listener: (data: Buffer) => void): this;
    remoteAddress: string;
    remotePort: number;
    setContentSize(size: number): void;
    setInteractive(interactive: boolean): void;
    setTimeout(ms: number, ontimeout?: () => void): void;
  }

  export interface UTPSocket extends EventEmitter {
    /** Private. Every open connection, by the host of the other side and the `_recvId`. */
    _connections: Record<string, undefined | UTPConnection>;
    address(): AddressInfo;
    bind(port?: number, host?: string, onlistening?: () => void): void;
    close(): void;
    connect(port: number, host: string): UTPConnection;
    listen(port?: number, host?: string, onlistening?: () => void): void;
    on(event: 'close' | 'listening', listener: () => void): this;
    on(event: 'message', listener: (buffer: Buffer, rinfo: AddressInfo) => void): this;
    on(event: 'error', listener: (err: Error) => void): this;
    on(event: 'connection', listener: (connection: UTPConnection) => void): this;
    ref(): void;
    send(
      buf: Buffer,
      offset: number,
      len: number,
      port: number,
      host: string,
      callback?: (err: Error | null) => void
    ): void;
    unref(): void;
  }

  interface AddressInfo {
    address: string;
    port: number;
  }

  interface UtpOptions {
    allowHalfOpen?: boolean;
  }

  function utp(options?: UtpOptions): UTPSocket;

  export = utp;
}