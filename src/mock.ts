// The mock telemetry source: authentic capture files replayed through the real reader.
//
// The game cannot run while this project is developed (GPU contention, §11), so the mock is the
// only development path — and it is the path the player uses too, to see the wall before flying.
// It is not a second data model: the capture files are CIG's own `sc-telemetry-mock` output, and
// every frame goes through the same `SnapshotReader` the gRPC bridge feeds, so a mock snapshot and
// a live one are the same object by construction.
//
// The fixtures are replayed in order, which is what makes the run a *scripted flight* rather than
// a loop of one ship: power up and take off (`ship.capture`), walk (`foot.capture`), sit in menus
// (`menu.capture`), then the long demo run (`demo.capture`). The mode swap and the ship panel's
// three states are all reachable this way, which is why §11's screenshots are taken from here.

import { readCapture, frameCodec } from './ingest.ts';
import type { TelemetrySchema } from './ingest.ts';
import type { SnapshotReader } from './snapshot.ts';
import type { Snapshot, RawValue, MessageValue } from './snapshot.ts';
import type { ConnectionDetail } from './status.ts';
import type { Logger } from './logger.ts';

export interface MockOptions {
  /** Capture files, replayed in this order. */
  fixtures: string[];
  reader: SnapshotReader;
  schema: TelemetrySchema;
  publish: (snapshot: Snapshot) => void;
  /** Timer tick in ms. Without frameMs this is also how long each capture frame is shown, keeping
      the original one-frame-per-tick replay used by tests. */
  intervalMs?: number;
  /** Real-time duration of each capture frame when emitting smoothed sub-frames. The app reads
      this from MOCK_FRAME_MS (default 500 ms, slower than the capture's original 250 ms cadence)
      while publishing at the overlay's 30 fps cadence, interpolating numeric readings between
      adjacent frames so the wall stays smooth at any replay speed. */
  frameMs?: number;
  /** Wrap around after the last fixture, so the wall never goes blank. */
  loop?: boolean;
  logger?: Logger;
}

function plainMessage(value: RawValue): value is MessageValue {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Linear blend of two raw values; only numbers (and nested numeric fields) move, while strings,
    booleans, enums and nulls hold the current capture frame until the next frame begins. */
function blendRaw(a: RawValue, b: RawValue, t: number): RawValue {
  if (typeof a === 'number' && typeof b === 'number') return a + (b - a) * t;
  if (plainMessage(a) && plainMessage(b)) {
    const out: MessageValue = {};
    for (const key of Object.keys(a)) out[key] = key in b ? blendRaw(a[key], b[key], t) : a[key];
    for (const key of Object.keys(b)) if (!(key in a)) out[key] = b[key];
    return out;
  }
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) {
    return a.map((value, at) => blendRaw(value, b[at], t));
  }
  return a;
}

/** One smoothed display frame between two consecutive capture snapshots, keeping the current
    frame's identity/mode/events and moving numeric readings toward the next frame. A mode or
    presence change is not blended across — the last frame of the old mode holds until the new one
    starts, so a ship never draws foot values. */
export function blendSnapshots(current: Snapshot, next: Snapshot | null, t: number, receivedAt: number): Snapshot {
  if (next === null || t <= 0 || current.mode !== next.mode || current.actorPresent !== next.actorPresent || current.menuOpen !== next.menuOpen) {
    return { ...current, receivedAt };
  }
  const values: Record<string, RawValue> = {};
  for (const id of Object.keys(current.values)) {
    const from = current.values[id];
    values[id] = id in next.values ? blendRaw(from, next.values[id], t) : from;
  }
  const gameTime = typeof current.gameTimeUnixMs === 'number' && typeof next.gameTimeUnixMs === 'number'
    ? current.gameTimeUnixMs + (next.gameTimeUnixMs - current.gameTimeUnixMs) * t
    : current.gameTimeUnixMs;
  const universe = typeof current.universeTimeMs === 'number' && typeof next.universeTimeMs === 'number'
    ? current.universeTimeMs + (next.universeTimeMs - current.universeTimeMs) * t
    : current.universeTimeMs;
  return { ...current, receivedAt, gameTimeUnixMs: gameTime, universeTimeMs: universe, values };
}

/** The mock's own connection card, in the same shape the bridge reports. */
export interface MockState {
  state: ConnectionDetail;
  /** Which fixture is playing, for the console's "this is a mock" card. */
  fixture: string | null;
}

export class MockTelemetry {
  private readonly opts: MockOptions;
  private readonly log?: Logger;
  private timer: NodeJS.Timeout | null = null;
  private frames: Record<string, unknown[]> = {};
  private snapshots: Record<string, Snapshot[]> = {};
  private readonly frameMs: number | null;
  private playing: string | null = null;
  private index = 0;
  private fixtureAt = 0;
  private frameElapsed = 0;
  private lastTickAt = 0;
  private eventsKey = '';
  private recent: number[] = [];
  private lastSeq: number | null = null;
  private lastFrameAt: number | null = null;
  private started = false;
  /** Fixtures are read once, so a later `start()` resumes the same replay instead of re-reading. */
  private loaded = false;

  constructor(options: MockOptions) {
    this.opts = options;
    this.log = options.logger;
    this.frameMs = typeof options.frameMs === 'number' && options.frameMs > 0 ? options.frameMs : null;
  }

  /** Read every fixture once, up front, so a broken file is reported before the first frame. */
  private load(): void {
    if (this.loaded) return;
    this.loaded = true;
    const codec = frameCodec(this.opts.schema);
    for (const file of this.opts.fixtures) {
      try {
        const records = readCapture(file);
        const decoded: unknown[] = [];
        for (const record of records) {
          try {
            decoded.push(codec.decode(record));
          } catch {
            // A frame this codec cannot read is skipped rather than fatal: the capture is CIG's own
            // output, so an unreadable frame means the schema and the file disagree, which the
            // console says once rather than per frame.
            this.log?.warn(`Skipping an undecodable frame in ${file}`);
          }
        }
        this.frames[file] = decoded;
        if (this.frameMs !== null) {
          this.snapshots[file] = decoded.map((frame) => this.opts.reader.read(frame, Date.now()));
        }
      } catch (error) {
        /* The fixture is left empty rather than absent, so `start()` sees a capture with no frames
           and drops it with one warning: an app whose captures are missing still boots, and the
           console's card then says nothing is playing instead of the process dying on the switch. */
        this.frames[file] = [];
        this.snapshots[file] = [];
        this.log?.warn(`Mock: cannot read the fixture ${file}`);
      }
    }
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.load();
    const playable = this.opts.fixtures.filter((file) => this.frames[file].length > 0);
    if (playable.length === 0) {
      this.log?.warn('Mock: no fixture could be read, so nothing replays');
      return;
    }
    this.opts.fixtures = playable;
    /* A player switching the mock on mid-session resumes where the replay left off, so the wall
       keeps a continuous flight rather than starting a new one under the player's hand. A fixture
       that no longer exists (a deleted capture) falls through to the start. */
    if (this.playing === null || playable.indexOf(this.playing) < 0) {
      this.playing = playable[0];
      this.index = 0;
      this.fixtureAt = Date.now();
      this.frameElapsed = 0;
      this.eventsKey = '';
    }
    this.lastTickAt = Date.now();
    const interval = this.opts.intervalMs ?? (this.frameMs === null ? 250 : 1000 / 30);
    this.timer = setInterval(() => this.step(), interval);
  }

  stop(): void {
    /* Clearing `started` is what makes a later `start()` mean anything: without it the second call
       would return before the interval was rebuilt, so switching the mock off and on again would
       leave the wall frozen at the last frame it ever sent. */
    this.started = false;
    if (this.timer === null) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  /** One tick of the replay: either the original one-frame-per-tick step, or the timed smoothed
      sub-frame that keeps each capture frame on screen for `frameMs` real milliseconds. */
  private step(): void {
    if (this.frameMs === null) {
      this.stepFrames();
      return;
    }
    const now = Date.now();
    const delta = Math.max(0, now - this.lastTickAt);
    this.lastTickAt = now;
    this.frameElapsed += delta;
    while (this.frameElapsed >= this.frameMs) {
      this.frameElapsed -= this.frameMs;
      if (!this.advanceSmoothedFrame(now)) return;
    }
    const frames = this.snapshots[this.playing ?? ''] ?? [];
    if (frames.length === 0) return;
    if (this.index >= frames.length && !this.advanceSmoothedFrame(now)) return;
    const current = frames[this.index];
    const next = this.index + 1 < frames.length ? frames[this.index + 1] : null;
    const progress = next === null ? 0 : Math.min(0.999999, Math.max(0, this.frameElapsed / this.frameMs));
    const snapshot = blendSnapshots(current, next, progress, now);
    const key = `${this.playing}:${this.index}`;
    if (key !== this.eventsKey) {
      this.eventsKey = key;
      snapshot.events = current.events;
      snapshot.interpolated = false;
    } else {
      snapshot.events = [];
      snapshot.interpolated = true;
    }
    this.publishSnapshot(snapshot, now);
  }

  /** Move to the next capture frame, or next fixture; false when the scripted flight is over. */
  private advanceSmoothedFrame(now: number): boolean {
    const frames = this.snapshots[this.playing ?? ''] ?? [];
    if (this.index + 1 < frames.length) {
      this.index += 1;
      return true;
    }
    const fixtures = this.opts.fixtures;
    const at = fixtures.indexOf(this.playing ?? '');
    const next = at + 1 < fixtures.length ? fixtures[at + 1] : this.loopRequested() ? fixtures[0] : null;
    if (next === null) {
      this.stop();
      this.log?.info('Mock: the scripted flight finished');
      return false;
    }
    this.playing = next;
    this.index = 0;
    this.fixtureAt = now;
    this.log?.info(`Mock: replaying ${next}`);
    return true;
  }

  private publishSnapshot(snapshot: Snapshot, receivedAt: number): void {
    this.lastFrameAt = receivedAt;
    this.lastSeq = snapshot.seq;
    this.recent.push(receivedAt);
    const cutoff = receivedAt - 5000;
    this.recent = this.recent.filter((at) => at >= cutoff);
    this.opts.publish(snapshot);
  }

  /** The original replay path: one capture frame per timer tick (the tests' fast interval). */
  private stepFrames(): void {
    const fixtures = this.opts.fixtures;
    const frames = this.frames[this.playing ?? ''] ?? [];
    if (this.index >= frames.length) {
      const at = fixtures.indexOf(this.playing ?? '');
      const next = at + 1 < fixtures.length ? fixtures[at + 1] : this.loopRequested() ? fixtures[0] : null;
      if (next === null) {
        this.stop();
        this.log?.info('Mock: the scripted flight finished');
        return;
      }
      this.playing = next;
      this.index = 0;
      this.fixtureAt = Date.now();
      this.log?.info(`Mock: replaying ${next}`);
      return;
    }
    const frame = frames[this.index];
    this.index += 1;
    const receivedAt = Date.now();
    const snapshot = this.opts.reader.read(frame, receivedAt);
    this.publishSnapshot(snapshot, receivedAt);
  }

  private loopRequested(): boolean {
    return this.opts.loop ?? true;
  }

  getState(): ConnectionDetail {
    const now = Date.now();
    const span = this.recent.length > 1 ? (now - this.recent[0]) / 1000 : 0;
    const fps = span > 0 ? (this.recent.length - 1) / span : 0;
    const frozen = this.lastFrameAt !== null && now - this.lastFrameAt > 5000;
    return {
      state: frozen ? 'frozen' : 'connected',
      advice: frozen
        ? 'The replay has stopped; the wall is showing the last frame it received.'
        : 'Mock replay — the game is not the source. Nothing is being read from a live stream.',
      lastSeq: this.lastSeq,
      lastFrameAt: this.lastFrameAt,
      framesPerSecond: fps,
      code: null,
    };
  }

  /** Which fixture is playing right now, as a basename so the console can name it. */
  getFixture(): string | null {
    if (this.playing === null) return null;
    const at = this.playing.lastIndexOf('/');
    return at < 0 ? this.playing : this.playing.slice(at + 1);
  }
}

/** The fixture set the mock replays, in the order that makes a scripted flight. */
export function mockFixtures(dir: string): string[] {
  return ['ship.capture', 'foot.capture', 'menu.capture', 'demo.capture'].map((name) => `${dir}/${name}`);
}
