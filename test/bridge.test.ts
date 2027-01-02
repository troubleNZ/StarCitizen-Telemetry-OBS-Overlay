// The bridge: a real gRPC socket on a loopback port, and the retry policy the wire forces.
//
// §11 puts the bridge under test *here*, against a mock on a loopback port, even though it runs on
// the Windows game PC by default. So these tests stand up an in-process grpc-js server that behaves
// like `sc-telemetry-mock`: it reads the `authorization` header, replays a committed capture, and
// answers with the exact status codes the game produces. The port is 127.0.0.1, so nothing here
// reaches the internet, and no MariaDB is involved (the bridge never touches the DB, §14).
//
// Every scenario ends with the mock refusing `UNAUTHENTICATED`, the one state the bridge does not
// retry. A scenario that ended with a retryable error would leave a backoff timer pending, and the
// test process would sit in that backoff instead of exiting.
import { Bridge, CODE_NAMES, type BridgeOptions } from '../src/bridge.ts';
import { Server, ServerCredentials } from '@grpc/grpc-js';
import type { ServerWritableStream, UntypedServiceImplementation } from '@grpc/grpc-js';
import type { ConnectionDetail } from '../src/status.ts';
import { fixtures, framesOf, projectRoot, quietLogger, reader, schema, type Snapshot } from './support.ts';
import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';
import test from 'node:test';

const protoDir = `${projectRoot}/vendor/protos`;
/** The one method the game serves, taken from the vendored proto rather than hand-described. */
const method = schema.stream['TelemetryStream'];
/** A committed capture, decoded: what a mock game replays over the wire. */
const frames = framesOf(`${fixtures}/ship.capture`);

/** What a mock call answers with. */
interface Answer {
  /** Replay this many frames, then close the stream. */
  frames?: number;
  /** Replay this many frames and leave the stream open: the game is quiet, not gone. */
  hold?: number;
  /** Fail the call with this grpc-js status code. */
  code?: number;
  details?: string;
  /** Leave this much wall clock between frames, so the fps figure has something to measure. */
  spacingMs?: number;
}

interface Scenario {
  port: number;
  passphrase: string;
  /** Split mode: the OBS machine's address. Empty means local mode (Option A). */
  targetUrl?: string;
  bridgeToken?: string;
  pushIntervalMs?: number;
  /** Only the boot-error case overrides this; everything else uses the vendored protos. */
  protoDir?: string;
}

interface Seen {
  bridge: Bridge;
  states: ConnectionDetail[];
  snapshots: Snapshot[];
}

/** A bridge wired for a scenario: it records every snapshot and every state change. */
function makeBridge(scenario: Scenario): Seen {
  const states: ConnectionDetail[] = [];
  const snapshots: Snapshot[] = [];
  const options: BridgeOptions = {
    host: '127.0.0.1',
    port: scenario.port,
    passphrase: scenario.passphrase,
    protoDir: scenario.protoDir ?? protoDir,
    targetUrl: scenario.targetUrl ?? '',
    bridgeToken: scenario.bridgeToken ?? '',
    pushIntervalMs: scenario.pushIntervalMs,
    logger: quietLogger(),
    publish: (snapshot) => {
      snapshots.push(snapshot);
    },
    onState: (detail) => {
      states.push(detail);
    },
  };
  const bridge = new Bridge(options, reader);
  return { bridge, states, snapshots };
}

interface Mock {
  server: Server;
  /** The `authorization` header of each call, in order, and when it arrived. */
  auths: string[];
  at: number[];
}

/** Stand up a mock game on a loopback port. `decide` sees each call in order. */
async function mockGame(port: number, decide: (call: number, auth: string | null) => Answer): Promise<Mock> {
  const mock: Mock = { server: undefined as unknown as Server, auths: [], at: [] };
  const server = new Server();
  mock.server = server;
  const implementation: UntypedServiceImplementation = {
    TelemetryStream: (stream: ServerWritableStream<unknown, unknown>) => {
      const header = stream.metadata.get('authorization');
      // No `authorization` header at all is an empty array, not null: that is the no-passphrase case.
      const auth = header === null || header.length === 0 ? '' : String(header[0]);
      mock.auths.push(auth);
      mock.at.push(Date.now());
      const answer = decide(mock.auths.length, auth === '' ? null : auth);
      if (answer.code !== undefined) {
        stream.emit('error', { code: answer.code, details: answer.details ?? 'mock game' });
        return;
      }
      const count = answer.frames ?? answer.hold ?? 0;
      const spaced = answer.spacingMs ?? 0;
      for (let index = 0; index < count; index += 1) {
        if (spaced > 0 && index > 0) {
          setTimeout(() => void stream.write(frames[index]), index * spaced);
        } else {
          stream.write(frames[index]);
        }
      }
      // `hold` is the quiet-game case: frames went out, the stream stays open.
      if (answer.frames !== undefined) {
        if (spaced > 0) setTimeout(() => void stream.end(), count * spaced);
        else stream.end();
      }
    },
  };
  server.addService({ TelemetryStream: method }, implementation);
  await new Promise<void>((done) => {
    void server.bindAsync(`127.0.0.1:${port}`, ServerCredentials.createInsecure(), () => void done());
  });
  return mock;
}

/** Tear the mock down once a scenario has settled into a state with no pending retry. */
function shutdown(mock: Mock): void {
  try {
    mock.server.forceShutdown();
  } catch {
    // already down
  }
}

interface Pushed {
  path: string;
  body: Record<string, unknown>;
}

/** A stand-in for the OBS machine: the HTTP endpoint the bridge pushes snapshots to. */
function pushTarget(port: number, received: Pushed[]): { close(): void } {
  const server = createServer((request, response) => {
    const chunks: string[] = [];
    request.on('data', (chunk) => {
      chunks.push(String(chunk));
    });
    request.on('end', () => {
      received.push({ path: String(request.url), body: JSON.parse(chunks.join('')) });
      response.statusCode = 204;
      response.end();
    });
  });
  server.listen(port, '127.0.0.1');
  return {
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

// ---------------------------------------------------------------------------
// The states before any call
// ---------------------------------------------------------------------------
test("an idle bridge says off, in the console's words, with no sequence yet", async () => {
  const seen = makeBridge({ port: 39242, passphrase: '' });
  const state = seen.bridge.getState();
  assert.strictEqual(state.state, 'off');
  assert.strictEqual(state.advice, 'No telemetry source is running.');
  assert.strictEqual(state.lastSeq, null);
  assert.strictEqual(state.lastFrameAt, null);
  assert.strictEqual(state.code, null);
  // Nothing was ever dialed up, so there is nothing to shut down.
  seen.bridge.stop();
});

test('a proto package without the telemetry service is refused at construction', () => {
  // The bridge loads the vendored `.proto` itself, so a bad `protoDir` is a boot error, not a
  // silent bridge that never connects.
  assert.throws(
    () => makeBridge({ port: 39243, passphrase: 'p', protoDir: '/no-such-dir' }),
    /ENOENT/,
  );
});
// ---------------------------------------------------------------------------
// The handshake: what the game does with the passphrase
// ---------------------------------------------------------------------------
test('the call carries the passphrase the way the SDK does, and the mock sees it verbatim', async () => {
  const mock = await mockGame(39244, (call) => (call === 1 ? { frames: 1 } : { code: 16 }));
  const seen = makeBridge({ port: 39244, passphrase: 'correct horse battery' });
  seen.bridge.connect();
  await sleep(500);
  // `Bearer` is case-sensitive and the value is verbatim: the game compares the whole header.
  assert.strictEqual(mock.auths[0], 'Bearer correct horse battery');
  seen.bridge.stop();
  shutdown(mock);
});

test('an empty passphrase sends no header at all, which is what the no-passphrase advice is for', async () => {
  const mock = await mockGame(39245, () => ({ code: 16, details: 'the game has no passphrase set' }));
  const seen = makeBridge({ port: 39245, passphrase: '' });
  seen.bridge.connect();
  await sleep(200);
  assert.deepStrictEqual(mock.auths, ['']);
  seen.bridge.stop();
  shutdown(mock);
});

test("a wrong passphrase stops the bridge instead of looping, and says so in the console's words", async () => {
  const mock = await mockGame(39246, () => ({ code: 16, details: 'wrong passphrase' }));
  const seen = makeBridge({ port: 39246, passphrase: 'stale' });
  seen.bridge.connect();
  await sleep(400);
  const state = seen.bridge.getState();
  assert.strictEqual(state.state, 'unauthorized');
  assert.strictEqual(
    state.advice,
    "The passphrase is wrong. Copy the current one from the game's Comms settings; if you clicked Regenerate, submit the new one.",
  );
  assert.strictEqual(state.code, 'UNAUTHENTICATED');
  // Retrying with the value we hold would loop forever, so exactly one call was made.
  assert.strictEqual(mock.auths.length, 1);
  // The console gets the very object the bridge holds, so a card can read it without copying.
  assert.ok(seen.states.at(-1) === state);
  seen.bridge.stop();
  shutdown(mock);
});

test('a burst of wrong passphrases makes the game refuse every call: back off, do not hammer', async () => {
  const mock = await mockGame(39247, (call) => (call === 1 ? { code: 8 } : { code: 16 }));
  const seen = makeBridge({ port: 39247, passphrase: 'stale' });
  seen.bridge.connect();
  await sleep(1800);
  assert.strictEqual(seen.states[1].state, 'rate-limited');
  assert.strictEqual(seen.states[1].code, 'RESOURCE_EXHAUSTED');
  assert.strictEqual(seen.bridge.getState().state, 'unauthorized');
  // The retry waited out the game's own cooldown rather than the 250 ms first backoff.
  assert.strictEqual(mock.auths.length, 2);
  assert.ok(mock.at[1] - mock.at[0] >= 1100);
  seen.bridge.stop();
  shutdown(mock);
});

test('a game that is not answering on the port is retried, with a backoff that grows', async () => {
  const mock = await mockGame(39248, (call) => (call <= 2 ? { code: 14 } : { code: 16 }));
  const seen = makeBridge({ port: 39248, passphrase: 'p' });
  seen.bridge.connect();
  await sleep(1200);
  assert.strictEqual(mock.auths.length, 3);
  assert.ok(mock.at[1] - mock.at[0] >= 200);
  assert.ok(mock.at[2] - mock.at[1] >= 200);
  assert.strictEqual(seen.states[1].state, 'unavailable');
  assert.strictEqual(seen.states[1].code, 'UNAVAILABLE');
  assert.strictEqual(seen.bridge.getState().state, 'unauthorized');
  seen.bridge.stop();
  shutdown(mock);
});

test("the status names come from grpc-js's own numbering, not the canonical wire order", () => {
  // `UNAUTHENTICATED` is 16 in grpc-js and 101 on the wire, so translating by hand would be a bug.
  assert.strictEqual(CODE_NAMES[0], 'OK');
  assert.strictEqual(CODE_NAMES[8], 'RESOURCE_EXHAUSTED');
  assert.strictEqual(CODE_NAMES[14], 'UNAVAILABLE');
  assert.strictEqual(CODE_NAMES[16], 'UNAUTHENTICATED');
  assert.strictEqual(CODE_NAMES.length, 17);
});

test('a status the bridge has no words for still says error, with UNKNOWN rather than a crash', async () => {
  const mock = await mockGame(39249, (call) => (call === 1 ? { code: 13 } : { code: 99 }));
  const seen = makeBridge({ port: 39249, passphrase: 'p' });
  seen.bridge.connect();
  await sleep(700);
  assert.strictEqual(seen.states[1].state, 'error');
  assert.strictEqual(seen.states[1].code, 'INTERNAL');
  assert.strictEqual(seen.bridge.getState().code, 'UNKNOWN');
  seen.bridge.stop();
  shutdown(mock);
});

// ---------------------------------------------------------------------------
// The watchdog: the stream is open but the sequence stopped
// ---------------------------------------------------------------------------
test('a stream the game closed while connected is quiet, not a lost connection', async () => {
  // No frames, no error: the game hung up. That is what clicking Regenerate does.
  const mock = await mockGame(39250, (call) => (call === 1 ? { frames: 0 } : { code: 16 }));
  const seen = makeBridge({ port: 39250, passphrase: 'p' });
  seen.bridge.connect();
  await sleep(600);
  assert.strictEqual(seen.states[1].state, 'frozen');
  assert.strictEqual(seen.states[1].code, null);
  assert.strictEqual(seen.bridge.getState().state, 'unauthorized');
  seen.bridge.stop();
  shutdown(mock);
});

test('an open stream whose sequence stopped advancing says frozen, and does not reconnect yet', async () => {
  const mock = await mockGame(39251, (call) => (call === 1 ? { hold: 5 } : { code: 16 }));
  const seen = makeBridge({ port: 39251, passphrase: 'p' });
  seen.bridge.connect();
  // Past the 5 s the watchdog needs, and well short of the 20 s at which it gives up on the call.
  await sleep(6200);
  const state = seen.bridge.getState();
  assert.strictEqual(state.state, 'frozen');
  assert.strictEqual(state.advice, 'The stream is open but the sequence has stopped advancing: the game is paused, asleep, or the connection went quiet.');
  assert.strictEqual(state.code, null);
  assert.strictEqual(state.lastSeq, 5);
  // The stream is still open, so the game has not been called a second time.
  assert.strictEqual(mock.auths.length, 1);
  // Stopping clears the watchdog, which is the only reason the process can exit here.
  seen.bridge.stop();
  shutdown(mock);
});

// ---------------------------------------------------------------------------
// Regenerate: a new passphrase mid-session
// ---------------------------------------------------------------------------
test('a new passphrase after Regenerate reconnects with it instead of looping on the old one', async () => {
  const mock = await mockGame(39252, (call) => (call === 2 ? { frames: 3 } : { code: 16 }));
  const seen = makeBridge({ port: 39252, passphrase: 'old' });
  seen.bridge.connect();
  await sleep(300);
  assert.strictEqual(seen.bridge.getState().state, 'unauthorized');
  seen.bridge.submitPassphrase('new');
  await sleep(500);
  assert.deepStrictEqual(mock.auths, ['Bearer old', 'Bearer new', 'Bearer new']);
  assert.strictEqual(seen.bridge.getState().state, 'unauthorized');
  assert.strictEqual(seen.snapshots.length, 3);
  seen.bridge.stop();
  shutdown(mock);
});

test('an empty passphrase is not a submission: the bridge keeps the one it has', async () => {
  const mock = await mockGame(39253, (call) => (call === 1 ? { frames: 1 } : { code: 16 }));
  const seen = makeBridge({ port: 39253, passphrase: 'keep' });
  seen.bridge.connect();
  await sleep(500);
  seen.bridge.submitPassphrase('');
  await sleep(100);
  // No extra call, and the header the game saw is still the passphrase we hold.
  assert.deepStrictEqual(mock.auths, ['Bearer keep', 'Bearer keep']);
  seen.bridge.stop();
  shutdown(mock);
});

// ---------------------------------------------------------------------------
// The two transports: in-process (Option A) and the LAN hop (Option B)
// ---------------------------------------------------------------------------
test('the frames the wire delivers are read by the same reader a fixture uses', async () => {
  const mock = await mockGame(39254, (call) => (call === 1 ? { frames: 4, spacingMs: 50 } : { code: 16 }));
  const seen = makeBridge({ port: 39254, passphrase: 'p' });
  seen.bridge.connect();
  await sleep(900);
  assert.strictEqual(seen.snapshots.length, 4);
  const seqs = seen.snapshots.map((snapshot) => snapshot.seq);
  assert.deepEqual(seqs, [1, 2, 3, 4]);
  assert.ok(seen.snapshots.every((snapshot) => snapshot.mode === 'ship'));
  const state = seen.bridge.getState();
  assert.strictEqual(state.lastSeq, 4);
  // Frames 50 ms apart is 20 Hz; the console prints this to say the stream is alive.
  assert.ok(state.framesPerSecond > 5);
  seen.bridge.stop();
  shutdown(mock);
});

test('a second connect while connected does not open a second stream', async () => {
  const mock = await mockGame(39255, (call) => (call === 1 ? { frames: 2 } : { code: 16 }));
  const seen = makeBridge({ port: 39255, passphrase: 'p' });
  seen.bridge.connect();
  seen.bridge.connect();
  seen.bridge.connect();
  await sleep(700);
  // One call plus the one retry the closed stream queued: the extra connects did nothing.
  assert.strictEqual(mock.auths.length, 2);
  seen.bridge.stop();
  shutdown(mock);
});

// ---------------------------------------------------------------------------
// The two transports: in-process (Option A) and the LAN hop (Option B)
// ---------------------------------------------------------------------------
test('split mode posts the snapshot to the OBS machine, at the push cap, not once a frame', async () => {
  const received: Pushed[] = [];
  const target = pushTarget(39256, received);
  const mock = await mockGame(39257, (call) => (call === 1 ? { frames: frames.length } : { code: 16 }));
  const seen = makeBridge({
    port: 39257,
    passphrase: 'p',
    targetUrl: `http://127.0.0.1:39256/`,
    bridgeToken: 'bridge-token-1',
  });
  seen.bridge.connect();
  await sleep(400);
  // Every frame is published in-process; the LAN hop is capped, so one burst is one POST.
  assert.strictEqual(seen.snapshots.length, frames.length);
  assert.strictEqual(received.length, 1);
  assert.strictEqual(received[0].path, '/api/bridge/state');
  assert.deepStrictEqual(Object.keys(received[0].body), ['token', 'snapshot']);
  assert.strictEqual(received[0].body.token, 'bridge-token-1');
  const snapshot = received[0].body.snapshot as Snapshot;
  assert.strictEqual(snapshot.seq, 1);
  assert.strictEqual(snapshot.mode, 'ship');
  assert.ok(Object.keys(snapshot.values).length > 100);
  seen.bridge.stop();
  shutdown(mock);
  target.close();
});

test('a target with a path in it keeps that path: the route is mounted under it', async () => {
  const received: Pushed[] = [];
  const target = pushTarget(39258, received);
  const mock = await mockGame(39259, (call) => (call === 1 ? { frames: 1 } : { code: 16 }));
  const seen = makeBridge({
    port: 39259,
    passphrase: 'p',
    targetUrl: `http://127.0.0.1:39258/obs/`,
    bridgeToken: 't',
  });
  seen.bridge.connect();
  await sleep(400);
  assert.strictEqual(received.length, 1);
  assert.strictEqual(received[0].path, '/obs/api/bridge/state');
  seen.bridge.stop();
  shutdown(mock);
  target.close();
});

test('local mode never leaves the process: nothing is posted anywhere', async () => {
  const received: Pushed[] = [];
  const target = pushTarget(39260, received);
  const mock = await mockGame(39261, (call) => (call === 1 ? { frames: 3 } : { code: 16 }));
  const seen = makeBridge({ port: 39261, passphrase: 'p' });
  seen.bridge.connect();
  await sleep(600);
  assert.strictEqual(received.length, 0);
  assert.strictEqual(seen.snapshots.length, 3);
  seen.bridge.stop();
  shutdown(mock);
  target.close();
});

test('a target that is not http is refused at boot, before the first frame arrives', () => {
  // `BRIDGE_TARGET_URL` comes from the game PC's `.env`, so a typo has to fail loudly at boot.
  assert.throws(
    () => makeBridge({ port: 39262, passphrase: 'p', targetUrl: 'ftp://127.0.0.1:9/' }),
    /not an http/,
  );
});
