// The bridge: the game's gRPC telemetry stream -> snapshots.
//
// This is the only hand-written gRPC in the project. The SDK is Rust-only ("the SDK has no samples
// for other languages"), so the client is written against the vendored `.proto` instead — which is
// what lets the same file run on the game PC's Windows box: `@grpc/grpc-js` and `@grpc/proto-loader`
// are pure JS, no native addon.
//
// Three things the wire forces on us, all handled here:
//
//   * Every call carries `authorization: Bearer <passphrase>`, `Bearer` case-sensitive. Missing or
//     wrong is `UNAUTHENTICATED`; a burst of wrong ones makes *every* call fail with
//     `RESOURCE_EXHAUSTED` for up to a second, even a correct one, so that state backs off instead
//     of retrying.
//   * When the player clicks Regenerate, open streams close with `UNAUTHENTICATED` and retrying with
//     the old passphrase fails again — so `submitPassphrase` reconnects with the new value rather
//     than looping.
//   * The stream is not encrypted (CIG's own warning). Nothing here sends anything to the internet,
//     and the passphrase is never logged: `src/logger.ts` scrubs registered secrets.
//
// The bridge never touches MariaDB (§14): there is one writer, on the machine running OBS.

import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { Buffer } from 'node:buffer';
import { setTimeout as delay, clearTimeout } from 'node:timers';
import { Metadata, ChannelCredentials, loadPackageDefinition } from '@grpc/grpc-js';
import type { ClientReadableStream, GrpcObject, ServiceClientConstructor, ServiceError } from '@grpc/grpc-js';
import type { PackageDefinition, ProtobufTypeDefinition } from '@grpc/proto-loader';
import { loadTelemetrySchema } from './ingest.ts';
import type { Snapshot } from './snapshot.ts';
import type { SnapshotReader } from './snapshot.ts';
import type { ConnectionDetail, ConnectionState } from './status.ts';
import type { Logger } from './logger.ts';

export interface BridgeOptions {
  host: string;
  port: number;
  passphrase: string;
  protoDir: string;
  /** Split mode: push snapshots here. Local mode: leave unset and use `publish`. */
  targetUrl: string;
  bridgeToken: string;
  /** Push rate cap in split mode — 20 Hz of JSON over a LAN hop buys nothing. */
  pushIntervalMs?: number;
  logger?: Logger;
  /** Called for every snapshot, in-process (Option A). */
  publish?: (snapshot: Snapshot) => void;
  /** Called when the connection state changes, so the console can react. */
  onState?: (detail: ConnectionDetail) => void;
}

const SERVICE = 'sc.game.telemetry.v1.GameTelemetryService';
const METHOD = 'TelemetryStream';

interface PushTarget {
  /** Where to POST: origin plus the path the server's `/api/bridge/state` route is mounted on. */
  endpoint: string;
  /** `https:` — the LAN hop is plain HTTP, but a shared tunnel would not be. */
  secure: boolean;
}

/** What the SDK's status codes mean for the player, in the console's words. */
const ADVICE: Record<ConnectionState, string> = {
  connected: 'Connected.',
  'no-passphrase': 'The game has no passphrase set: turn telemetry on in the game options, then copy the passphrase into TELEMETRY_PASSPHRASE.',
  unauthorized: "The passphrase is wrong. Copy the current one from the game's Comms settings; if you clicked Regenerate, submit the new one.",
  'rate-limited': 'Too many wrong passphrases in a row: the game refuses every call for up to a second. Backing off.',
  unavailable: 'The game is not answering on the telemetry port. It has to be running, and telemetry has to be enabled in its options.',
  frozen: 'The stream is open but the sequence has stopped advancing: the game is paused, asleep, or the connection went quiet.',
  error: 'The telemetry stream failed; see the server log.',
  off: 'No telemetry source is running.',
};

/**
 * grpc-js's own status numbering, which is what `error.code` carries. Verified against
 * `build/src/constants.js` of the installed version — it is not the canonical wire order, so
 * translating by hand would be a bug.
 */
export const CODE_NAMES = [
  'OK',
  'CANCELLED',
  'UNKNOWN',
  'INVALID_ARGUMENT',
  'DEADLINE_EXCEEDED',
  'NOT_FOUND',
  'ALREADY_EXISTS',
  'PERMISSION_DENIED',
  'RESOURCE_EXHAUSTED',
  'FAILED_PRECONDITION',
  'ABORTED',
  'OUT_OF_RANGE',
  'UNIMPLEMENTED',
  'INTERNAL',
  'UNAVAILABLE',
  'DATA_LOSS',
  'UNAUTHENTICATED',
];

/**
 * The retry policy (§3.1). The stream interval defaults to 50 ms, so 20 frames are a second:
 * a `sequence` that has not moved in 5 s is a quiet connection, not a slow game. Past 20 s the
 * stream is dead in practice and the cheapest fix is a new call rather than more waiting.
 */
const FROZEN_MS = 5_000;
const RECONNECT_MS = 20_000;
/** The game refuses **every** call for up to a second after a burst of wrong passphrases. */
const RATE_LIMIT_MS = 1_200;
const BACKOFF_FIRST_MS = 250;
const BACKOFF_MAX_MS = 8_000;
/** One watchdog tick per second is enough to decide "the sequence stopped advancing". */
const WATCH_MS = 1_000;

/** Walk the dotted service name through the object hierarchy `loadPackageDefinition` builds. */
function serviceCtor(root: PackageDefinition, dotted: string): ServiceClientConstructor {
  let node: GrpcObject | ServiceClientConstructor | ProtobufTypeDefinition = loadPackageDefinition(root);
  for (const part of dotted.split('.')) {
    if (typeof node === 'function') break;
    node = (node as Record<string, unknown>)[part] as GrpcObject | ServiceClientConstructor | ProtobufTypeDefinition;
  }
  if (typeof node !== 'function') throw new Error(`bridge: ${dotted} is not in the proto package`);
  return node as ServiceClientConstructor;
}

/** Split mode's one HTTP hop, resolved at boot: a typo in `.env` must fail before the game does. */
function resolvePushTarget(targetUrl: string): PushTarget {
  const base = new URL(targetUrl);
  if (base.protocol !== 'http:' && base.protocol !== 'https:') {
    throw new Error(`bridge: ${targetUrl} is not an http:// or https:// address`);
  }
  return {
    endpoint: `${base.origin}${base.pathname.replace(/\/+$/, '')}/api/bridge/state`,
    secure: base.protocol === 'https:',
  };
}

export class Bridge {
  private readonly opts: BridgeOptions;
  private readonly reader: SnapshotReader;
  private readonly ctor: ServiceClientConstructor;
  private readonly peer: string;
  private state: ConnectionDetail = {
    state: 'off',
    advice: ADVICE.off,
    lastSeq: null,
    lastFrameAt: null,
    framesPerSecond: 0,
    code: null,
  };
  private stream: ClientReadableStream<unknown> | null = null;
  private passphrase: string;
  private lastPushAt = 0;
  private recent: number[] = [];
  /** When the last frame arrived; the watchdog's clock for "is the sequence still moving". */
  private lastFrameAt = 0;
  /** Consecutive failed calls, to grow the backoff. Reset on a call that streams frames. */
  private attempts = 0;
  /**
   * The last stream error by status name. `connect()` reports `connected` the moment it opens a
   * call — before the wire can answer — so a dead game is `connected → unavailable` every retry
   * and the state itself can never say "this is the same failure again". The name can, and a
   * repeat of it is not a fact. Cleared when a frame arrives, so the next failure is a new one.
   */
  private lastStreamError: string | null = null;
  /** True once shutdown has begun, so the cancelled stream does not queue another call. */
  private shuttingDown = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private watchTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * The push endpoint, resolved once at boot. A malformed `BRIDGE_TARGET_URL` in the game PC's
   * `.env` has to be a boot error, not an exception thrown out of the first frame that arrives.
   */
  private pushTo: PushTarget | null = null;

  constructor(options: BridgeOptions, reader: SnapshotReader) {
    this.opts = options;
    this.reader = reader;
    const schema = loadTelemetrySchema(options.protoDir);
    if (schema.stream[METHOD] === undefined) throw new Error(`bridge: ${SERVICE} has no ${METHOD}`);
    this.ctor = serviceCtor(schema.root, SERVICE);
    this.peer = `${options.host}:${options.port}`;
    this.passphrase = options.passphrase;
    if (options.targetUrl) this.pushTo = resolvePushTarget(options.targetUrl);
  }

  /** Start streaming. Idempotent: a second call while connected does nothing. */
  connect(): void {
    if (this.stream !== null) return;
    this.shuttingDown = false;
    const metadata = new Metadata();
    if (this.passphrase) metadata.set('authorization', `Bearer ${this.passphrase}`);
    let stream: ClientReadableStream<unknown>;
    try {
      const client = new this.ctor(this.peer, ChannelCredentials.createInsecure());
      stream = client[METHOD]({}, metadata);
    } catch (error) {
      this.fail(error as Error);
      this.scheduleRetry(this.backoffMs());
      return;
    }
    this.stream = stream;
    this.lastFrameAt = Date.now();
    // grpc-js fires `end` after `error` too, so the error handler gets to decide the retry once.
    let failed = false;
    stream.on('data', (frame) => this.onFrame(frame));
    stream.on('error', (error) => {
      failed = true;
      this.onStreamError(error);
    });
    stream.on('end', () => {
      if (failed) return;
      // The game closed the stream itself. That is what a new passphrase does, so do not
      // reconnect with a value we already know is wrong while in the unauthorized state.
      this.stream = null;
      if (this.state.state === 'connected') this.report('frozen');
      if (!this.shuttingDown && this.state.state !== 'unauthorized') this.scheduleRetry(this.backoffMs());
      this.attempts += 1;
    });
    this.report('connected');
    this.watch();
  }

  /** Give up on the current stream: cancel it, and drop any retry that was queued. */
  stop(): void {
    this.shuttingDown = true;
    if (this.watchTimer !== null) {
      clearTimeout(this.watchTimer);
      this.watchTimer = null;
    }
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.stream === null) return;
    try {
      this.stream.cancel();
    } catch {
      // ignore: cancelling an already-closed stream is not an error we can act on
    }
    this.stream = null;
  }

  /** A new passphrase after the player clicked Regenerate: reconnect with it, do not loop. */
  submitPassphrase(passphrase: string): void {
    if (!passphrase) return;
    this.passphrase = passphrase;
    this.attempts = 0;
    this.stop();
    this.connect();
  }

  getState(): ConnectionDetail {
    return this.state;
  }

  private onFrame(frame: unknown): void {
    const receivedAt = Date.now();
    const snapshot = this.reader.read(frame, receivedAt);
    this.attempts = 0;
    this.lastStreamError = null;
    this.lastFrameAt = receivedAt;
    this.recent.push(receivedAt);
    const cutoff = receivedAt - 5000;
    this.recent = this.recent.filter((at) => at >= cutoff);
    const span = this.recent.length > 1 ? (receivedAt - this.recent[0]) / 1000 : 0;
    this.state = {
      ...this.state,
      state: 'connected',
      advice: ADVICE.connected,
      lastSeq: snapshot.seq,
      lastFrameAt: receivedAt,
      framesPerSecond: span > 0 ? (this.recent.length - 1) / span : 0,
      code: null,
    };
    const publish = this.opts.publish;
    publish?.(snapshot);
    this.push(snapshot);
  }

  /** Split mode (Option B): hand the snapshot to the web server on the OBS machine. */
  private push(snapshot: Snapshot): void {
    if (this.pushTo === null) return;
    const interval = this.opts.pushIntervalMs ?? 250;
    const now = Date.now();
    if (now - this.lastPushAt < interval) return;
    this.lastPushAt = now;
    const body = Buffer.from(JSON.stringify({ token: this.opts.bridgeToken, snapshot }));
    const doRequest = this.pushTo.secure ? httpsRequest : httpRequest;
    try {
      const post = doRequest(
        this.pushTo.endpoint,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'content-length': String(body.length) },
        },
        (_response) => void 0,
      );
      post.on('error', (error: Error) => this.opts.logger?.warn('bridge push failed:', error.message));
      post.end(body);
    } catch (error) {
      this.opts.logger?.warn('bridge push failed:', error);
    }
  }

  private onStreamError(error: ServiceError): void {
    this.stream = null;
    const name = CODE_NAMES[error.code] ?? 'UNKNOWN';
    const repeated = this.lastStreamError === name;
    this.lastStreamError = name;
    let state: ConnectionState = 'error';
    let retryMs = this.backoffMs();
    if (name === 'UNAUTHENTICATED') {
      // A wrong passphrase, or a stream closed because the player made a new one. Retrying with
      // the value we have would loop, so stop and let the console card ask.
      state = 'unauthorized';
      retryMs = 0;
    } else if (name === 'RESOURCE_EXHAUSTED') {
      // Every call fails for up to a second after a burst of wrong passphrases, even a correct one.
      state = 'rate-limited';
      retryMs = RATE_LIMIT_MS;
    } else if (name === 'UNAVAILABLE') {
      state = 'unavailable';
    }
    this.attempts += 1;
    this.report(state, name);
    // A game that is not running is the ordinary state of an app that is, and grpc re-fires the
    // same status on every backoff: the same sentence, every few seconds, forever, about a state
    // the console's Game PC card already answers with the words that fix it. So the terminal says
    // a failure once and goes quiet while it stays that failure. UNAVAILABLE is grpc's own
    // "No connection established. Resolution note:" — a sentence with no fact in it — so even the
    // first one is said in these words, naming the port. A new status, or one after frames
    // stopped arriving, is a new fact and is logged as it came.
    if (!repeated) {
      if (name === 'UNAVAILABLE') {
        this.opts.logger?.warn(`telemetry stream: nothing is answering on ${this.peer}. The game has to be running with telemetry on.`);
      } else {
        this.opts.logger?.warn('telemetry stream:', error.message);
      }
    }
    if (retryMs > 0 && !this.shuttingDown) this.scheduleRetry(retryMs);
  }

  /** Exponential backoff over consecutive failed calls, capped so a dead game stays quiet. */
  private backoffMs(): number {
    const steps = this.attempts > 0 ? this.attempts - 1 : 0;
    return Math.min(BACKOFF_FIRST_MS * 2 ** Math.min(steps, 5), BACKOFF_MAX_MS);
  }

  /** Queue the next call. One pending retry at a time, so a burst of errors cannot stack up. */
  private scheduleRetry(delayMs: number): void {
    if (delayMs <= 0) return;
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.connect();
    }, delayMs);
  }

  /** Re-arm the watchdog: one tick per second while a stream is open. */
  private watch(): void {
    if (this.watchTimer !== null) clearTimeout(this.watchTimer);
    this.watchTimer = setTimeout(() => {
      this.watchTimer = null;
      this.tick();
    }, WATCH_MS);
  }

  /** §3.1: `header.sequence` stops advancing while connected — say so, and reconnect if it stays dead. */
  private tick(): void {
    if (this.stream === null) return;
    const quiet = Date.now() - this.lastFrameAt;
    if (quiet >= FROZEN_MS && this.state.state === 'connected') this.report('frozen');
    if (quiet >= RECONNECT_MS) {
      this.stop();
      this.scheduleRetry(this.backoffMs());
      return;
    }
    this.watch();
  }

  private report(state: ConnectionState, code: string | null = null): void {
    this.state = { ...this.state, state, advice: ADVICE[state], code };
    const onState = this.opts.onState;
    onState?.(this.state);
  }

  private fail(error: Error): void {
    this.report('error');
    this.opts.logger?.warn('telemetry call failed:', error.message);
  }
}
