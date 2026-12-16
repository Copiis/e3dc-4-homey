import { describe, it } from 'node:test';
import assert from 'node:assert';
import net, { Socket } from 'net';
import {
  DataBuilder,
  DefaultFrameParser,
  DefaultHomePowerPlantConnection,
  FrameBuilder,
  RijndaelJsAESCipher,
  RijndaelJsAESCipherFactory,
  type E3dcConnectionData,
} from 'easy-rscp';
import { RscpFrameAssembler, RscpFrameError } from '../src/rscp-frame-assembler';
import { SafeSocketFactory } from '../src/rscp-safe-socket-factory';

const PASSWORD = 'test-key';

function encryptFrame(cipher: RijndaelJsAESCipher, text: string, checksum: boolean): Buffer {
  const builder = new FrameBuilder().timestamp(new Date('2026-12-16T12:00:00Z'));
  if (checksum) {
    builder.enableChecksum();
  } else {
    builder.disableChecksum();
  }
  const frame = builder.addData(new DataBuilder().tag('00000001').string(text).build()).build();
  return cipher.encrypt(Buffer.from(frame.asRSCPFormattedHexString(), 'hex'));
}

function readString(cipher: RijndaelJsAESCipher, ciphertext: Buffer): string {
  const plain = cipher.decrypt(ciphertext);
  return new DefaultFrameParser().parseFrame(plain.toString('hex')).stringByTag('00000001');
}

function pushPieces(assembler: RscpFrameAssembler, payload: Buffer, size: number): Buffer[] {
  const emitted: Buffer[] = [];
  for (let offset = 0; offset < payload.length; offset += size) {
    const ready = assembler.push(payload.subarray(offset, Math.min(offset + size, payload.length)));
    if (ready) {
      emitted.push(ready);
    }
  }
  return emitted;
}

describe('RscpFrameAssembler', () => {
  it('holds a short chunk and emits the 32-byte frame once it is complete', () => {
    const payload = encryptFrame(new RijndaelJsAESCipher(PASSWORD), '1234567', false);
    assert.strictEqual(payload.length, 32);

    const assembler = new RscpFrameAssembler(PASSWORD);
    assert.strictEqual(assembler.push(payload.subarray(0, 20)), undefined);
    const ready = assembler.push(payload.subarray(20));
    assert.ok(ready);
    assert.ok(ready.equals(payload));
    assert.strictEqual(readString(new RijndaelJsAESCipher(PASSWORD), ready), '1234567');
  });

  it('does not emit a block-aligned prefix of a longer frame', () => {
    const payload = encryptFrame(new RijndaelJsAESCipher(PASSWORD), '1234567', true);
    assert.strictEqual(payload.length, 64);

    const assembler = new RscpFrameAssembler(PASSWORD);
    assert.strictEqual(assembler.push(payload.subarray(0, 32)), undefined);
    const ready = assembler.push(payload.subarray(32));
    assert.ok(ready);
    assert.ok(ready.equals(payload));
    assert.strictEqual(readString(new RijndaelJsAESCipher(PASSWORD), ready), '1234567');
  });

  it('reassembles byte-sized pieces and keeps the IV for the next frame', () => {
    const enc = new RijndaelJsAESCipher(PASSWORD);
    const first = encryptFrame(enc, '1234567', false);
    const second = encryptFrame(enc, 'second-frame', true);
    const assembler = new RscpFrameAssembler(PASSWORD);

    const emittedFirst = pushPieces(assembler, first, 1);
    assert.strictEqual(emittedFirst.length, 1);
    assert.ok(emittedFirst[0].equals(first));

    const emittedSecond = pushPieces(assembler, second, 13);
    assert.strictEqual(emittedSecond.length, 1);
    assert.ok(emittedSecond[0].equals(second));

    const dec = new RijndaelJsAESCipher(PASSWORD);
    assert.strictEqual(readString(dec, emittedFirst[0]), '1234567');
    assert.strictEqual(readString(dec, emittedSecond[0]), 'second-frame');
  });

  it('returns two frames that arrived in one chunk as one buffer', () => {
    const enc = new RijndaelJsAESCipher(PASSWORD);
    const first = encryptFrame(enc, '1234567', false);
    const second = encryptFrame(enc, 'second-frame', true);
    const both = Buffer.concat([first, second]);

    const ready = new RscpFrameAssembler(PASSWORD).push(both);
    assert.ok(ready);
    assert.ok(ready.equals(both));

    const dec = new RijndaelJsAESCipher(PASSWORD);
    assert.strictEqual(readString(dec, ready.subarray(0, first.length)), '1234567');
    assert.strictEqual(readString(dec, ready.subarray(first.length)), 'second-frame');
  });

  it('rejects a block that does not start with E3DC', () => {
    const assembler = new RscpFrameAssembler(PASSWORD);
    assert.throws(
      () => assembler.push(Buffer.alloc(32, 1)),
      (err: unknown) => err instanceof RscpFrameError && /magic/.test(err.message),
    );
  });

  it('ignores an empty chunk', () => {
    assert.strictEqual(new RscpFrameAssembler(PASSWORD).push(Buffer.alloc(0)), undefined);
  });
});

function listen(server: net.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('no port'));
        return;
      }
      resolve(address.port);
    });
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('SafeSocketFactory frame assembly', () => {
  it('does not emit the short chunk and then emits the whole frame', async () => {
    const payload = encryptFrame(new RijndaelJsAESCipher(PASSWORD), '1234567', false);
    const server = net.createServer();
    const port = await listen(server);
    const connected = new Promise<Socket>((resolve) => {
      server.once('connection', resolve);
    });

    const client = await new SafeSocketFactory().createSocket({
      address: '127.0.0.1',
      port,
      portalUser: 'x',
      portalPassword: 'x',
      rscpPassword: PASSWORD,
      connectionTimeoutMillis: 1000,
    });
    const peer = await connected;
    peer.setNoDelay(true);
    client.setNoDelay(true);

    const seen: Buffer[] = [];
    client.on('data', (chunk) => seen.push(Buffer.from(chunk)));

    peer.write(payload.subarray(0, 20));
    await delay(80);
    assert.strictEqual(seen.length, 0, 'short chunk must stay buffered');

    peer.write(payload.subarray(20));
    await delay(80);
    assert.strictEqual(seen.length, 1);
    assert.ok(seen[0].equals(payload));

    client.destroy();
    peer.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('lets easy-rscp decrypt a response that arrives in two short writes', async () => {
    const payload = encryptFrame(new RijndaelJsAESCipher(PASSWORD), '1234567', false);
    const server = net.createServer((peer) => {
      peer.setNoDelay(true);
      peer.once('data', () => {
        peer.write(payload.subarray(0, 20));
        setTimeout(() => {
          if (!peer.destroyed) {
            peer.write(payload.subarray(20));
          }
        }, 40);
      });
    });
    const port = await listen(server);
    const uncaught: Error[] = [];
    const onUncaught = (err: Error) => uncaught.push(err);
    process.on('uncaughtException', onUncaught);

    const connection = new DefaultHomePowerPlantConnection(
      {
        address: '127.0.0.1',
        port,
        portalUser: 'x',
        portalPassword: 'x',
        rscpPassword: PASSWORD,
        connectionTimeoutMillis: 1000,
        readTimeoutMillis: 2000,
      } as E3dcConnectionData,
      new RijndaelJsAESCipherFactory(PASSWORD),
      new SafeSocketFactory(),
    );
    const request = new FrameBuilder()
      .addData(new DataBuilder().tag('00000001').string('ping').build())
      .build();

    try {
      const response = await connection.send(request);
      assert.strictEqual(response.stringByTag('00000001'), '1234567');
      await delay(30);
      assert.strictEqual(
        uncaught.length,
        0,
        'split ciphertext must not throw (got: ' + uncaught.map((e) => e.message).join('; ') + ')',
      );
    } finally {
      process.removeListener('uncaughtException', onUncaught);
      await connection.disconnect().catch(() => undefined);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
