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
import type { Snapshot } from './snapshot.ts';
import type { ConnectionDetail } from './status.ts';
import type { Logger } from './logger.ts';

export interface MockOptions {
  /** Capture files, replayed in this order. */
  fixtures: string[];
  reader: SnapshotReader;
  schema: TelemetrySchema;
  publish: (snapshot: Snapshot) => void;
  /** Replay rate. Matches the bridge's push cap so the mock exercises the same rhythm. */
  intervalMs?: number;
  /** Wrap around after the last fixture, so the wall never goes blank. */
  loop?: boolean;
  logger?: Logger;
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
  private playing: string | null = null;
  private index = 0;
  private fixtureAt = 0;
  private recent: number[] = [];
  private lastSeq: number | null = null;
  private lastFrameAt: number | null = null;
  private started = false;
  /** Fixtures are read once, so a later `start()` resumes the same replay instead of re-reading. */
  private loaded = false;

  constructor(options: MockOptions) {
    this.opts = options;
    this.log = options.logger;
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
      } catch (error) {
        /* The fixture is left empty rather than absent, so `start()` sees a capture with no frames
           and drops it with one warning: an app whose captures are missing still boots, and the
           console's card then says nothing is playing instead of the process dying on the switch. */
        this.frames[file] = [];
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
    }
    const interval = this.opts.intervalMs ?? 250;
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

  /** One frame of the replay, or the move to the next fixture when this one runs out. */
  private step(): void {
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
    this.lastFrameAt = receivedAt;
    this.lastSeq = snapshot.seq;
    this.recent.push(receivedAt);
    const cutoff = receivedAt - 5000;
    this.recent = this.recent.filter((at) => at >= cutoff);
    this.opts.publish(snapshot);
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
