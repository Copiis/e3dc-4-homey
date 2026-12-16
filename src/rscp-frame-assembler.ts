/**
 * Reassembles one RSCP ciphertext before easy-rscp sees it.
 *
 * easy-rscp 0.9.1 decrypts every TCP `data` chunk as a whole frame.
 * Rijndael-256 (32-byte block) throws "Ciphertext length should be multiple
 * of 256 bit" when a segment is shorter than that. The throw leaves the
 * socket `data` handler and becomes an uncaught exception.
 *
 * The plaintext header is inside the ciphertext: magic E3 DC, then a
 * uint16 length at offset 16, and a checksum flag in bit 0 of control
 * byte 1 (`0011` vs `0010`). A frame is complete when that many padded
 * blocks have arrived. The next IV is the last ciphertext block, same as
 * RijndaelJsAESCipher, starting at 0xFF. Request encryption uses a separate
 * IV, so outgoing writes are ignored.
 */
import { Socket } from 'net';
import Rijndael = require('rijndael-js');

const BLOCK = 32;
const HEADER = 18;
const CHECKSUM = 4;
/** uint16 payload + header + checksum, rounded up to a block. */
const MAX_FRAME = 64 * 1024 + BLOCK;

export class RscpFrameError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RSCP_FRAME';
  }
}

export class RscpFrameAssembler {
  private pending: Buffer = Buffer.alloc(0);
  private iv: Buffer = Buffer.alloc(BLOCK, 0xff);
  private readonly cipher: Rijndael;

  constructor(rscpPassword: string) {
    const key = Buffer.alloc(BLOCK, 0xff);
    const password = Buffer.from(typeof rscpPassword === 'string' ? rscpPassword : '');
    password.copy(key, 0, 0, Math.min(BLOCK, password.length));
    this.cipher = new Rijndael(key, 'cbc');
  }

  /**
   * Append one TCP chunk. Returns every frame that this chunk completed,
   * concatenated, or undefined while the frame is still short.
   */
  push(chunk: Buffer): Buffer | undefined {
    if (!chunk || chunk.length === 0) {
      return undefined;
    }
    this.pending = this.pending.length === 0
      ? Buffer.from(chunk)
      : Buffer.concat([this.pending, chunk]);

    const parts: Buffer[] = [];
    for (;;) {
      const next = this.takeOne();
      if (!next) {
        break;
      }
      parts.push(next);
    }
    if (parts.length === 0) {
      return undefined;
    }
    return parts.length === 1 ? parts[0] : Buffer.concat(parts);
  }

  private takeOne(): Buffer | undefined {
    if (this.pending.length < BLOCK) {
      return undefined;
    }
    const header = Buffer.from(this.cipher.decrypt(this.pending.subarray(0, BLOCK), 256, this.iv));
    if (header[0] !== 0xe3 || header[1] !== 0xdc) {
      throw new RscpFrameError('RSCP frame magic mismatch');
    }
    const withChecksum = (header[3] & 0x01) === 0x01;
    const dataLength = header.readUInt16LE(16);
    const plainLength = HEADER + dataLength + (withChecksum ? CHECKSUM : 0);
    const cipherLength = Math.ceil(plainLength / BLOCK) * BLOCK;
    if (cipherLength < BLOCK || cipherLength > MAX_FRAME) {
      throw new RscpFrameError('RSCP frame length out of range');
    }
    if (this.pending.length < cipherLength) {
      return undefined;
    }
    const frame = Buffer.from(this.pending.subarray(0, cipherLength));
    this.iv = Buffer.from(frame.subarray(frame.length - BLOCK));
    const rest = this.pending.subarray(cipherLength);
    this.pending = rest.length === 0 ? Buffer.alloc(0) : Buffer.from(rest);
    return frame;
  }
}

type DataListener = (chunk: Buffer) => void;

/**
 * Hide raw TCP chunks from later `data` listeners. easy-rscp registers its
 * listener only after createSocket resolves and before it writes a request.
 */
export function armRscpFrameAssembly(socket: Socket, rscpPassword: string): void {
  const assembler = new RscpFrameAssembler(rscpPassword);
  const listeners: DataListener[] = [];
  let held: Buffer | undefined;

  const originalAdd = socket.addListener.bind(socket);
  const originalPrepend = socket.prependListener.bind(socket);
  const originalRemove = socket.removeListener.bind(socket);

  const deliver = (ready: Buffer): void => {
    if (listeners.length === 0) {
      held = held && held.length > 0 ? Buffer.concat([held, ready]) : ready;
      return;
    }
    const payload = held && held.length > 0 ? Buffer.concat([held, ready]) : ready;
    held = undefined;
    for (const listener of listeners.slice()) {
      listener(payload);
    }
  };

  const flushHeld = (): void => {
    if (!held || held.length === 0 || listeners.length === 0) {
      return;
    }
    const payload = held;
    held = undefined;
    for (const listener of listeners.slice()) {
      listener(payload);
    }
  };

  originalAdd('data', ((chunk: Buffer | string) => {
    if (socket.destroyed) {
      return;
    }
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    let ready: Buffer | undefined;
    try {
      ready = assembler.push(buf);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      socket.destroy(error);
      return;
    }
    if (ready && ready.length > 0) {
      deliver(ready);
    }
  }) as (...args: unknown[]) => void);

  const add = (event: string | symbol, listener: DataListener, prepend: boolean): Socket => {
    if (event === 'data') {
      if (prepend) {
        listeners.unshift(listener);
      } else {
        listeners.push(listener);
      }
      flushHeld();
      return socket;
    }
    if (prepend) {
      return originalPrepend(event as never, listener as never);
    }
    return originalAdd(event as never, listener as never);
  };

  const remove = (event: string | symbol, listener: DataListener): Socket => {
    if (event === 'data') {
      for (let i = listeners.length - 1; i >= 0; i--) {
        if (listeners[i] === listener) {
          listeners.splice(i, 1);
          break;
        }
      }
      return socket;
    }
    return originalRemove(event as never, listener as never);
  };

  socket.on = ((event: string | symbol, listener: DataListener) => add(event, listener, false)) as typeof socket.on;
  socket.addListener = socket.on as typeof socket.addListener;
  socket.prependListener = ((event: string | symbol, listener: DataListener) => add(event, listener, true)) as typeof socket.prependListener;
  socket.removeListener = remove as typeof socket.removeListener;
  socket.off = socket.removeListener;
}
