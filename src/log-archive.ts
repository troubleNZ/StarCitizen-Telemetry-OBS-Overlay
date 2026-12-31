// The game-log archive: the parsed mission records and damage marks, kept across restarts.
//
// The live tailer (`src/game-log.ts`) reads the game's own `game.log`, but the game replaces that
// file on every launch. This module keeps what the app actually understood from it — mission and
// contract records and the two damage mark kinds — in an append-only JSONL file under `dataDir`,
// with a small cursor file beside it. It never stores the raw log: a line the reader did not
// classify is not written here.
//
// The cursor (path, session id, byte offset, prefix fingerprint) lets a restart continue the same
// session without reading the old bytes twice. Records are appended before the cursor advances, so a
// crash between the two leaves the cursor behind and the next read re-offers the same lines; the
// loader deduplicates on session + source offset + record identity to keep that from doubling rows.
// Deletion is not part of this layer: the history is append-only, and deleting the JSONL file is the
// player's own way to clear it.

import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { createLogger, type Logger } from './logger.ts';
import type { DamageRecord, FeedRecord } from './game-log.ts';

/** The history file's name under `dataDir`. */
export const HISTORY_FILE = 'game-log-history.jsonl';
/** The cursor file beside it. */
export const HISTORY_STATE_FILE = 'game-log-history.state.json';

/** How many sessions and records the history API delivers at most. */
export const HISTORY_SESSION_CAP = 50;
export const HISTORY_RECORD_CAP = 400;

export interface ArchivedFeedRecord extends FeedRecord {
  type: 'feed';
  session: string;
  sequence: number;
  /** Byte offset of the source line in `game.log`. */
  offset: number;
}

export interface ArchivedDamageRecord extends DamageRecord {
  type: 'damage';
  session: string;
  sequence: number;
  offset: number;
}

export type ArchivedRecord = ArchivedFeedRecord | ArchivedDamageRecord;

export interface LogSessionSummary {
  id: string;
  startedAt: number;
  endedAt: number | null;
  /** Where the folder came from: `windows-registry`, `player` or `unknown`. */
  origin: string;
  branch: string;
  recordCount: number;
  damageCount: number;
  totalRecords: number;
}

export interface ArchiveCursor {
  file: string;
  sessionId: string;
  offset: number;
  fingerprint: string;
}

export interface ArchiveChange {
  session: LogSessionSummary;
  record?: ArchivedRecord;
}

export interface LogHistoryPayload {
  sessions: LogSessionSummary[];
  selected: string | null;
  records: ArchivedRecord[];
  totalRecords: number;
  truncated: boolean;
  note: string;
}

export interface LogArchiveOptions {
  dataDir: string;
  logger?: Logger;
  /** The platform seam so a Windows test can assert no POSIX chmod is claimed. */
  platform?: NodeJS.Platform;
  now?: () => number;
}

type JsonRecord = Record<string, unknown>;

function isObject(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function num(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** One line's identity for the crash-between-append-and-cursor dedupe. */
function recordKey(session: string, offset: number, type: string, identity: string, at: number): string {
  return `${session}|${offset}|${type}|${identity}|${at}`;
}

export class LogArchive {
  readonly dataDir: string;
  readonly historyFile: string;
  readonly stateFile: string;
  private readonly logger: Logger;
  private readonly platform: NodeJS.Platform;
  private readonly now: () => number;
  private readonly sessions = new Map<string, LogSessionSummary>();
  private readonly records = new Map<string, ArchivedRecord[]>();
  private readonly seen = new Set<string>();
  private readonly nextSeq = new Map<string, number>();
  private readonly listeners: Array<(change: ArchiveChange) => void> = [];
  private cursor: ArchiveCursor | null = null;
  private truncatedLine = false;
  private note = '';

  constructor(options: LogArchiveOptions) {
    this.dataDir = options.dataDir;
    this.historyFile = path.join(this.dataDir, HISTORY_FILE);
    this.stateFile = path.join(this.dataDir, HISTORY_STATE_FILE);
    this.logger = options.logger ?? createLogger('log-archive');
    this.platform = options.platform ?? process.platform;
    this.now = options.now ?? Date.now;
    this.ensureDir();
    this.load();
  }

  private ensureDir(): void {
    mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    if (this.platform !== 'win32') {
      try {
        chmodSync(this.dataDir, 0o700);
      } catch {
        // best effort: an existing directory on another filesystem may refuse
      }
    }
  }

  private privateFile(file: string): void {
    if (this.platform === 'win32') return;
    try {
      chmodSync(file, 0o600);
    } catch {
      // the mode was requested at creation; chmod is the reinforcement
    }
  }

  private load(): void {
    if (!existsSync(this.historyFile)) return;
    let text = '';
    try {
      text = readFileSync(this.historyFile, 'utf8');
    } catch (error) {
      this.note = `could not read ${HISTORY_FILE}: ${messageOf(error)}`;
      this.logger.warn(`log archive: ${this.note}`);
      return;
    }
    const lines = text.split('\n');
    if (text.length > 0 && !text.endsWith('\n')) {
      /* a crash mid-append can leave a partial final line; reading it as a record would invent a
         half record, so it is ignored and reported, and the next append puts its own newline. */
      this.truncatedLine = true;
      lines.pop();
    }
    for (const line of lines) {
      if (line.trim() === '') continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        this.note = 'ignored a malformed history line';
        continue;
      }
      if (!isObject(parsed)) continue;
      const type = str(parsed.type);
      if (type === 'session') {
        const id = str(parsed.id);
        if (id === '') continue;
        const existing = this.sessions.get(id);
        const startedAt = num(parsed.startedAt, 0);
        if (existing === undefined) {
          this.sessions.set(id, {
            id,
            startedAt,
            endedAt: typeof parsed.endedAt === 'number' ? parsed.endedAt : null,
            origin: str(parsed.origin) || 'unknown',
            branch: str(parsed.branch),
            recordCount: 0,
            damageCount: 0,
            totalRecords: 0,
          });
        } else if (typeof parsed.endedAt === 'number') {
          existing.endedAt = parsed.endedAt;
        }
        continue;
      }
      if (type === 'session-end') {
        const id = str(parsed.id);
        const session = this.sessions.get(id);
        if (session !== undefined && typeof parsed.endedAt === 'number') session.endedAt = parsed.endedAt;
        continue;
      }
      if (type !== 'feed' && type !== 'damage') continue;
      const sessionId = str(parsed.session);
      if (sessionId === '') continue;
      const sequence = num(parsed.sequence, -1);
      if (sequence < 0) continue;
      const offset = num(parsed.offset, 0);
      const at = num(parsed.at, 0);
      if (type === 'feed') {
        const record: ArchivedFeedRecord = {
          type: 'feed',
          session: sessionId,
          sequence,
          offset,
          at,
          kind: str(parsed.kind),
          label: str(parsed.label),
          text: str(parsed.text),
          source: str(parsed.source) || 'game-log',
          mission: str(parsed.mission),
          contract: str(parsed.contract),
          objective: str(parsed.objective),
        };
        if (!this.addLoaded(record)) continue;
      } else {
        const who = str(parsed.who);
        if (who !== 'ship' && who !== 'suit') continue;
        const record: ArchivedDamageRecord = {
          type: 'damage',
          session: sessionId,
          sequence,
          offset,
          at,
          who,
          line: str(parsed.line),
        };
        if (!this.addLoaded(record)) continue;
      }
    }
    if (this.truncatedLine) {
      this.note = 'ignored a truncated final history line; later records are appended after a newline.';
      this.logger.warn(`log archive: ${this.note}`);
    }
    if (!existsSync(this.stateFile)) return;
    try {
      const state = JSON.parse(readFileSync(this.stateFile, 'utf8')) as unknown;
      if (!isObject(state) || !isObject(state.cursor)) return;
      const cursor = state.cursor;
      const file = str(cursor.file);
      const sessionId = str(cursor.sessionId);
      if (file === '' || sessionId === '') return;
      this.cursor = {
        file,
        sessionId,
        offset: num(cursor.offset, 0),
        fingerprint: str(cursor.fingerprint),
      };
    } catch (error) {
      this.note = `could not read ${HISTORY_STATE_FILE}: ${messageOf(error)}`;
      this.logger.warn(`log archive: ${this.note}`);
    }
  }

  private sessionOf(id: string, fallbackAt: number): LogSessionSummary {
    const existing = this.sessions.get(id);
    if (existing !== undefined) return existing;
    const made: LogSessionSummary = {
      id,
      startedAt: fallbackAt,
      endedAt: null,
      origin: 'unknown',
      branch: '',
      recordCount: 0,
      damageCount: 0,
      totalRecords: 0,
    };
    this.sessions.set(id, made);
    return made;
  }

  private addLoaded(record: ArchivedRecord): boolean {
    const identity = record.type === 'feed' ? record.kind : record.who;
    const key = recordKey(record.session, record.offset, record.type, identity, record.at);
    if (this.seen.has(key)) return false;
    this.seen.add(key);
    const session = this.sessionOf(record.session, record.at);
    if (record.type === 'feed') session.recordCount += 1;
    else session.damageCount += 1;
    session.totalRecords = session.recordCount + session.damageCount;
    const list = this.records.get(record.session) ?? [];
    list.push(record);
    this.records.set(record.session, list);
    this.nextSeq.set(record.session, Math.max(this.nextSeq.get(record.session) ?? 0, record.sequence + 1));
    return true;
  }

  /** Session summaries, newest first. Bounded for the history API. */
  sessionsList(limit = HISTORY_SESSION_CAP): LogSessionSummary[] {
    return [...this.sessions.values()]
      .sort((left, right) => right.startedAt - left.startedAt)
      .slice(0, Math.max(0, limit))
      .map((session) => ({ ...session }));
  }

  private summary(id: string): LogSessionSummary | null {
    const found = this.sessions.get(id);
    return found === undefined ? null : { ...found };
  }

  /** The saved cursor for this exact file path, if any. */
  resume(file: string): ArchiveCursor | null {
    if (this.cursor === null || this.cursor.file !== file) return null;
    return { ...this.cursor };
  }

  /** Close the session the cursor points at, if it is still open. */
  private closeCursorSession(at: number): void {
    if (this.cursor === null) return;
    const session = this.sessions.get(this.cursor.sessionId);
    if (session !== undefined && session.endedAt === null) {
      session.endedAt = at;
      this.appendLines([JSON.stringify({ type: 'session-end', id: session.id, endedAt: at })] + '\n');
      const copy = { ...session };
      for (const listener of this.listeners) listener({ session: copy });
    }
  }

  /** Start a new archive session, closing the previous cursor's session first. */
  start(file: string, meta: { origin: string; branch: string }, fingerprint: string): string {
    const at = this.now();
    this.closeCursorSession(at);
    const id = `log-${at.toString(36)}-${randomUUID().slice(0, 8)}`;
    const summary: LogSessionSummary = {
      id,
      startedAt: at,
      endedAt: null,
      origin: meta.origin,
      branch: meta.branch,
      recordCount: 0,
      damageCount: 0,
      totalRecords: 0,
    };
    this.sessions.set(id, summary);
    this.records.set(id, []);
    this.nextSeq.set(id, 1);
    this.appendLines(JSON.stringify({
      type: 'session',
      id,
      startedAt: at,
      origin: meta.origin,
      branch: meta.branch,
    }) + '\n');
    this.cursor = { file, sessionId: id, offset: 0, fingerprint };
    this.saveState();
    for (const listener of this.listeners) listener({ session: { ...summary } });
    return id;
  }

  /** End a session without discarding the cursor (a restart at the same untouched file resumes). */
  end(sessionId: string, endedAt = this.now()): void {
    const session = this.sessions.get(sessionId);
    if (session === undefined || session.endedAt !== null) return;
    session.endedAt = endedAt;
    this.appendLines(JSON.stringify({ type: 'session-end', id: sessionId, endedAt }) + '\n');
    for (const listener of this.listeners) listener({ session: { ...session } });
  }

  /** Close the current session and forget the cursor: the folder was cleared. */
  clear(endedAt = this.now()): void {
    this.closeCursorSession(endedAt);
    this.cursor = null;
    this.saveState();
  }

  /** Append the parsed records for one source line, before the cursor is allowed to move. */
  append(sessionId: string, offset: number, feed: FeedRecord | null, damage: DamageRecord | null): boolean {
    const records: ArchivedRecord[] = [];
    const lines: string[] = [];
    const session = this.sessions.get(sessionId);
    if (session === undefined) return false;
    let seq = this.nextSeq.get(sessionId) ?? 1;
    if (feed !== null) {
      const record: ArchivedFeedRecord = {
        type: 'feed',
        session: sessionId,
        sequence: seq,
        offset,
        at: feed.at,
        kind: feed.kind,
        label: feed.label,
        text: feed.text,
        source: feed.source,
        mission: feed.mission,
        contract: feed.contract,
        objective: feed.objective,
      };
      seq += 1;
      records.push(record);
      lines.push(JSON.stringify(record));
    }
    if (damage !== null) {
      const record: ArchivedDamageRecord = {
        type: 'damage',
        session: sessionId,
        sequence: seq,
        offset,
        at: damage.at,
        who: damage.who,
        line: damage.line,
      };
      seq += 1;
      records.push(record);
      lines.push(JSON.stringify(record));
    }
    if (records.length === 0) return true;
    try {
      /* records land before the cursor advances; a crash in between is repaired by the dedupe. */
      const prefix = this.needsLeadingNewline() ? '\n' : '';
      this.appendLines(`${prefix}${lines.join('\n')}\n`);
    } catch (error) {
      const why = messageOf(error);
      this.note = `could not append to ${HISTORY_FILE}: ${why}`;
      this.logger.warn(`log archive: ${this.note}`);
      return false;
    }
    for (const record of records) {
      const identity = record.type === 'feed' ? record.kind : record.who;
      this.seen.add(recordKey(sessionId, offset, record.type, identity, record.at));
      const list = this.records.get(sessionId) ?? [];
      list.push(record);
      this.records.set(sessionId, list);
      if (record.type === 'feed') session.recordCount += 1;
      else session.damageCount += 1;
    }
    session.totalRecords = session.recordCount + session.damageCount;
    this.nextSeq.set(sessionId, seq);
    this.truncatedLine = false;
    for (const record of records) {
      for (const listener of this.listeners) listener({ session: { ...session }, record });
    }
    return true;
  }

  private needsLeadingNewline(): boolean {
    return this.truncatedLine;
  }

  private appendLines(text: string): void {
    appendFileSync(this.historyFile, text, { mode: 0o600 });
    this.privateFile(this.historyFile);
  }

  /** Move the saved cursor after the records for those bytes were appended. */
  advance(sessionId: string, file: string, offset: number, fingerprint: string): void {
    if (this.cursor !== null && this.cursor.sessionId !== sessionId) return;
    this.cursor = { file, sessionId, offset, fingerprint };
    this.saveState();
  }

  private saveState(): void {
    this.ensureDir();
    const body = JSON.stringify({ version: 1, cursor: this.cursor }, null, 2) + '\n';
    const temp = `${this.stateFile}.${process.pid}.tmp`;
    try {
      writeFileSync(temp, body, { mode: 0o600 });
      this.privateFile(temp);
      renameSync(temp, this.stateFile);
      this.privateFile(this.stateFile);
    } catch (error) {
      try {
        writeFileSync(this.stateFile, body, { mode: 0o600 });
        this.privateFile(this.stateFile);
      } catch {
        this.note = `could not save ${HISTORY_STATE_FILE}: ${messageOf(error)}`;
        this.logger.warn(`log archive: ${this.note}`);
      }
    }
  }

  /** The bounded history view the console reads. Telemetry stream events are never stored here. */
  history(session?: string): LogHistoryPayload {
    const sessions = this.sessionsList();
    const known = new Set(sessions.map((summary) => summary.id));
    let selected: string | null = null;
    if (session !== undefined && session !== '') selected = known.has(session) ? session : null;
    else if (sessions.length > 0) selected = sessions[0].id;
    let all: ArchivedRecord[] = [];
    if (selected !== null) {
      all = (this.records.get(selected) ?? []).slice().sort((left, right) => left.sequence - right.sequence);
    }
    const truncated = all.length > HISTORY_RECORD_CAP;
    const records = truncated ? all.slice(all.length - HISTORY_RECORD_CAP) : all;
    const notes: string[] = [];
    if (session !== undefined && session !== '' && selected === null) notes.push(`no archived session named ${session}`);
    if (this.note !== '') notes.push(this.note);
    if (truncated) notes.push(`only the newest ${HISTORY_RECORD_CAP} of ${all.length} records are delivered`);
    return {
      sessions,
      selected,
      records,
      totalRecords: all.length,
      truncated,
      note: notes.join('; '),
    };
  }

  /** One session's archived records, oldest first, for a resumed live reading's hydration. */
  recordsOf(sessionId: string): ArchivedRecord[] {
    return (this.records.get(sessionId) ?? []).slice().sort((left, right) => left.sequence - right.sequence);
  }

  /** Every archived record, for DB backfill. */
  allRecords(): ArchivedRecord[] {
    const out: ArchivedRecord[] = [];
    for (const session of this.sessions.values()) {
      const list = (this.records.get(session.id) ?? []).slice().sort((left, right) => left.sequence - right.sequence);
      for (const record of list) out.push(record);
    }
    return out;
  }

  /** Every archived session summary, for DB backfill. */
  allSessions(): LogSessionSummary[] {
    return [...this.sessions.values()].map((session) => ({ ...session }));
  }

  subscribe(listener: (change: ArchiveChange) => void): () => void {
    this.listeners.push(listener);
    return () => {
      const at = this.listeners.indexOf(listener);
      if (at >= 0) this.listeners.splice(at, 1);
    };
  }

  get warning(): string {
    return this.note;
  }
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
