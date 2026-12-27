// Shared by the test files: the vendored catalogue and schema, the fixture directory, and the
// snapshots the committed captures produce.
//
// Nothing here reaches the network or a live MariaDB (§11). The catalogue, the schema and the
// captures are the committed artifacts, so a test that reads them is testing against CIG's own
// data rather than a hand-written stand-in.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { frameCodec, loadTelemetrySchema, readCapture, type FrameCodec, type TelemetrySchema } from '../src/ingest.ts';
import { createSnapshotReader, type RawValue, type Snapshot, type SnapshotReader } from '../src/snapshot.ts';
export type { RawValue, Snapshot, SnapshotReader };
import { readCatalogue, type Catalogue } from '../src/catalogue.ts';
import { readSchema, type SchemaModel } from '../src/schema.ts';
import { createLogger } from '../src/logger.ts';
import type { Logger } from '../src/logger.ts';

export const projectRoot = path.resolve(import.meta.dirname, '..');

export const catalogue: Catalogue = readCatalogue(
  readFileSync(`${projectRoot}/vendor/field-catalog/fields.toml`, 'utf8'),
);

export const model: SchemaModel = readSchema(`${projectRoot}/vendor/protos/sc/game/telemetry/v1`);

export const schema: TelemetrySchema = loadTelemetrySchema(`${projectRoot}/vendor/protos`);

export const codec: FrameCodec = frameCodec(schema);

export const fixtures = `${projectRoot}/test/fixtures`;

/** The reader the bridge feeds, so a fixture snapshot is read the same way a live frame is. */
export const reader: SnapshotReader = createSnapshotReader(model, catalogue);

/** Every frame of a committed capture, decoded. */
export function framesOf(file: string): unknown[] {
  const out: unknown[] = [];
  for (const record of readCapture(file)) out.push(codec.decode(record));
  return out;
}

/** One snapshot read from a capture, at a fixed clock so a test's expected readings are stable. */
export function snapshotOf(file: string, at = 0, receivedAt = 1_700_000_000_000): Snapshot {
  const frames = framesOf(file);
  if (at >= frames.length) throw new Error(`${file} has only ${frames.length} frames`);
  return reader.read(frames[at], receivedAt);
}

/** A snapshot's values, replaced by name, for the tests that ask the wall about one reading. */
export function withValues(snapshot: Snapshot, values: Record<string, RawValue>): Snapshot {
  const next: Snapshot = { ...snapshot, values: { ...snapshot.values, ...values } };
  return next;
}

/** A logger that swallows, so a test's expected warnings do not litter the run. */
export function quietLogger(): Logger {
  return createLogger('test');
}
