// The small async store the DB writer talks to, with one adapter per dialect.
//
// Both adapters expose the same five operations — query rows, execute, transaction, describe
// columns, close — plus an insert-ignore batch whose SQL spelling belongs to the adapter, never
// to the writer. MariaDB uses mysql2; SQLite uses Node's built-in `node:sqlite` (`DatabaseSync`),
// so it needs no native dependency, no service, no password and no Windows build step.

import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createConnection } from 'mysql2';
import type { Connection, ConnectionOptions } from 'mysql2';
import { DatabaseSync } from 'node:sqlite';
import type { SQLInputValue } from 'node:sqlite';
import type { DbDialect } from './db-schema.ts';

export type DbValue = string | number | null | boolean;

export interface DbColumnInfo {
  name: string;
  type: string;
}

export interface DbExecResult {
  affectedRows: number;
  insertId: number;
}

export interface DbStore {
  readonly dialect: DbDialect;
  query(sql: string, values?: DbValue[]): Promise<Record<string, unknown>[]>;
  execute(sql: string, values?: DbValue[]): Promise<DbExecResult>;
  /** Dialect-specific INSERT IGNORE/OR IGNORE for a batch of rows; returns affected rows. */
  insertIgnore(table: string, columns: string[], rows: DbValue[][]): Promise<number>;
  transaction<T>(work: () => Promise<T> | T): Promise<T>;
  describeColumns(table: string): Promise<DbColumnInfo[]>;
  close(): Promise<void>;
}

/** The connection factory seam existing tests use for MariaDB; the real app uses mysql2's own. */
export type Connect = (options: ConnectionOptions) => Connection;

function identifier(name: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(`db: illegal identifier ${name}`);
  return name;
}

function normalizeValue(value: DbValue): string | number | null {
  if (value === null) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value;
}

/** MariaDB via mysql2's callback connection (the same connection existing tests inject). */
export class MariaDbStore implements DbStore {
  readonly dialect: DbDialect = 'mariadb';
  private readonly connection: Connection;
  private chain: Promise<unknown> = Promise.resolve();
  private inTransaction = false;

  constructor(options: ConnectionOptions, connect: Connect = createConnection) {
    this.connection = connect(options);
  }

  private serialize<T>(work: () => Promise<T> | T): Promise<T> {
    if (this.inTransaction) return Promise.resolve().then(work);
    const run = this.chain.then(work, work);
    this.chain = run.then(() => undefined, () => undefined);
    return run;
  }

  private raw(sql: string, values: DbValue[]): Promise<unknown> {
    return new Promise((resolve, reject) => {
      this.connection.query(sql, values.map(normalizeValue), (error, result) => {
        if (error !== null) {
          reject(error);
          return;
        }
        resolve(result);
      });
    });
  }

  async query(sql: string, values: DbValue[] = []): Promise<Record<string, unknown>[]> {
    return this.serialize(async () => {
      const result = await this.raw(sql, values);
      return Array.isArray(result) ? (result as Record<string, unknown>[]) : [];
    });
  }

  async execute(sql: string, values: DbValue[] = []): Promise<DbExecResult> {
    return this.serialize(async () => {
      const result = await this.raw(sql, values) as { affectedRows?: unknown; insertId?: unknown } | undefined;
      return {
        affectedRows: Number(result?.affectedRows ?? 0),
        insertId: Number(result?.insertId ?? 0),
      };
    });
  }

  async insertIgnore(table: string, columns: string[], rows: DbValue[][]): Promise<number> {
    if (rows.length === 0) return 0;
    const name = identifier(table);
    const cols = columns.map((column) => `\`${identifier(column)}\``).join(', ');
    const group = `(${columns.map(() => '?').join(', ')})`;
    const groups = rows.map(() => group).join(', ');
    const values: DbValue[] = [];
    for (const row of rows) for (const value of row) values.push(value);
    const result = await this.execute(`INSERT IGNORE INTO \`${name}\` (${cols}) VALUES ${groups}`, values);
    return result.affectedRows;
  }

  async transaction<T>(work: () => Promise<T> | T): Promise<T> {
    return this.serialize(async () => {
      this.inTransaction = true;
      await this.raw('START TRANSACTION', []);
      try {
        const result = await work();
        await this.raw('COMMIT', []);
        return result;
      } catch (error) {
        try {
          await this.raw('ROLLBACK', []);
        } catch {
          // the original failure is the one the caller needs to read
        }
        throw error;
      } finally {
        this.inTransaction = false;
      }
    });
  }

  async describeColumns(table: string): Promise<DbColumnInfo[]> {
    const name = identifier(table);
    const rows = await this.query(`SHOW COLUMNS FROM \`${name}\``, []);
    return rows.map((row) => ({ name: String(row.Field ?? row.field ?? ''), type: String(row.Type ?? row.type ?? '') }));
  }

  async close(): Promise<void> {
    try {
      this.connection.end();
    } catch {
      // already closed
    }
  }
}

function privatePath(file: string, platform: NodeJS.Platform): void {
  if (platform === 'win32') return;
  try {
    chmodSync(file, 0o600);
  } catch {
    // best effort: the creator's mode is the guarantee on POSIX
  }
}

function ensureParent(file: string, platform: NodeJS.Platform, createMode = true): void {
  const dir = path.dirname(file);
  if (dir === '' || dir === '.') return;
  if (!createMode) return;
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  if (platform !== 'win32') {
    try {
      chmodSync(dir, 0o700);
    } catch {
      // pre-existing directory on another mount
    }
  }
}

/** SQLite's WAL sidecars are private beside the database on POSIX too. */
function privateSqliteFiles(file: string, platform: NodeJS.Platform): void {
  if (platform === 'win32') return;
  for (const target of [file, `${file}-wal`, `${file}-shm`]) {
    if (!existsSync(target)) continue;
    try {
      chmodSync(target, 0o600);
    } catch {
      // best effort: the creator's mode is the guarantee on POSIX
    }
  }
}

/** SQLite via Node's built-in DatabaseSync. One synchronous connection serialized by a queue. */
export class SqliteStore implements DbStore {
  readonly dialect: DbDialect = 'sqlite';
  readonly file: string;
  private readonly db: DatabaseSync;
  private readonly platform: NodeJS.Platform;
  private chain: Promise<unknown> = Promise.resolve();
  private inTransaction = false;

  constructor(file: string, options: { platform?: NodeJS.Platform } = {}) {
    this.file = file;
    this.platform = options.platform ?? process.platform;
    if (!existsSync(file)) {
      throw new Error(`SQLite database not found at ${file}; run \`npm run db-init\` to create it`);
    }
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA journal_mode = WAL;');
    privateSqliteFiles(file, this.platform);
  }

  private serialize<T>(work: () => Promise<T> | T): Promise<T> {
    if (this.inTransaction) return Promise.resolve().then(work);
    const run = this.chain.then(work, work);
    this.chain = run.then(() => undefined, () => undefined);
    return run;
  }

  private bound(values: DbValue[]): SQLInputValue[] {
    return values.map((value) => normalizeValue(value));
  }

  async query(sql: string, values: DbValue[] = []): Promise<Record<string, unknown>[]> {
    return this.serialize(() => {
      const rows = this.db.prepare(sql).all(...this.bound(values));
      return rows.map((row) => ({ ...row }) as Record<string, unknown>);
    });
  }

  async execute(sql: string, values: DbValue[] = []): Promise<DbExecResult> {
    return this.serialize(() => {
      const result = this.db.prepare(sql).run(...this.bound(values));
      return {
        affectedRows: Number(result.changes ?? 0),
        insertId: Number(result.lastInsertRowid ?? 0),
      };
    });
  }

  async insertIgnore(table: string, columns: string[], rows: DbValue[][]): Promise<number> {
    if (rows.length === 0) return 0;
    const name = identifier(table);
    const cols = columns.map((column) => `"${identifier(column)}"`).join(', ');
    const group = `(${columns.map(() => '?').join(', ')})`;
    const groups = rows.map(() => group).join(', ');
    const values: DbValue[] = [];
    for (const row of rows) for (const value of row) values.push(value);
    const result = await this.execute(`INSERT OR IGNORE INTO "${name}" (${cols}) VALUES ${groups}`, values);
    return result.affectedRows;
  }

  async transaction<T>(work: () => Promise<T> | T): Promise<T> {
    return this.serialize(async () => {
      this.inTransaction = true;
      this.db.exec('BEGIN IMMEDIATE');
      try {
        const result = await work();
        this.db.exec('COMMIT');
        return result;
      } catch (error) {
        try {
          this.db.exec('ROLLBACK');
        } catch {
          // the original failure is the one the caller needs to read
        }
        throw error;
      } finally {
        this.inTransaction = false;
      }
    });
  }

  async describeColumns(table: string): Promise<DbColumnInfo[]> {
    const name = identifier(table);
    const rows = this.db.prepare(`PRAGMA table_info("${name}")`).all();
    return rows.map((row) => ({ name: String(row.name ?? ''), type: String(row.type ?? '') }));
  }

  async close(): Promise<void> {
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      // a read-only or already-closed database still closes below
    }
    try {
      this.db.close();
    } catch {
      // already closed
    }
    privateSqliteFiles(this.file, this.platform);
  }
}

/** Open an existing SQLite database for the app; a missing file is a refusal, not a creation. */
export function openSqliteStore(file: string, platform: NodeJS.Platform = process.platform): SqliteStore {
  ensureParent(file, platform, false);
  return new SqliteStore(file, { platform });
}

/** Create (or re-apply schema to) a SQLite database file, privately, without admin rights. */
export function initSqliteDatabase(file: string, ddl: string, platform: NodeJS.Platform = process.platform): void {
  ensureParent(file, platform);
  if (!existsSync(file)) {
    // Create the file itself at 0600 before SQLite opens it, so the WAL sidecars inherit privacy.
    writeFileSync(file, '', { mode: 0o600, flag: 'wx' });
  }
  privatePath(file, platform);
  const db = new DatabaseSync(file);
  try {
    db.exec(ddl);
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('PRAGMA busy_timeout = 5000;');
  } finally {
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      // init can still close without a checkpoint
    }
    db.close();
    privateSqliteFiles(file, platform);
  }
}

/** Build the adapter the config asked for. MariaDB connection failures surface at first query. */
export function createDbStore(options: {
  driver: DbDialect;
  sqlitePath?: string;
  connection?: Connect;
  connectionOptions?: ConnectionOptions;
  platform?: NodeJS.Platform;
}): DbStore {
  if (options.driver === 'sqlite') {
    if (options.sqlitePath === undefined || options.sqlitePath === '') {
      throw new Error('db: SQLite path is missing');
    }
    return openSqliteStore(options.sqlitePath, options.platform);
  }
  if (options.connectionOptions === undefined) {
    throw new Error('db: MariaDB connection options are missing');
  }
  return new MariaDbStore(options.connectionOptions, options.connection);
}
