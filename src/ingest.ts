// Telemetry ingest: bytes on the wire -> decoded frames.
//
// The wire format is whatever the Rust client crate produces, so it is defined here rather than
// assumed: a capture file is a sequence of varint-length-delimited `TelemetryStreamResponse`
// messages with no header and no timestamps (`capture.rs` writes exactly that), and the live gRPC
// stream hands us the same message once per stream frame.
//
// Two things about the decoder are easy to get wrong and are asserted by tests:
//
//   * proto-loader converts field names to camelCase, so the catalogue's snake_case `path`s need
//     a segment-by-segment mapping (`ifcs_g_safe` -> `ifcsGSafe`). Only segments are rewritten;
//     message names keep their case.
//   * with `enums: String` an enum decodes to its name when the value is one the schema knows, and
//     to the raw number when it is not (a future game state). Both are kept as-is: an unknown
//     number must not be dressed up as a name we invented.

import { loadSync } from '@grpc/proto-loader';
import type { PackageDefinition, ServiceDefinition } from '@grpc/proto-loader';
import { readFileSync } from 'node:fs';
import { resolveChain } from './schema.ts';
import type { SchemaModel } from './schema.ts';

export interface FrameCodec {
  /** Decode one `TelemetryStreamResponse` into a plain object. */
  decode: (record: Buffer) => unknown;
  /** Encode a plain object back into one `TelemetryStreamResponse`. Used by fixtures and tests. */
  encode: (message: Record<string, unknown>) => Buffer;
}

export interface PathShape {
  camel: string;
  repeated: boolean;
}

const SERVICE = 'sc.game.telemetry.v1.GameTelemetryService';
const METHOD = 'TelemetryStream';
/** Every catalogue `path` is rooted here (`fields.toml` header). */
const ROOT = 'sc.game.telemetry.v1.TelemetryStreamResponse';

export function loadTelemetrySchema(protoDir: string): TelemetrySchema {
  const root: PackageDefinition = loadSync('sc/game/telemetry/v1/api.proto', {
    includeDirs: [protoDir],
    enums: String,
    longs: Number,
  });
  const service = root[SERVICE];
  if (service === undefined) throw new Error(`ingest: ${SERVICE} is not in the proto package`);
  const stream = service as ServiceDefinition;
  const method = stream[METHOD];
  if (method === undefined) throw new Error(`ingest: ${SERVICE} has no ${METHOD}`);
  return { root, stream };
}

export interface TelemetrySchema {
  root: PackageDefinition;
  stream: ServiceDefinition;
}

export function frameCodec(schema: TelemetrySchema): FrameCodec {
  const method = schema.stream[METHOD];
  return {
    decode: (record) => method.responseDeserialize(record),
    encode: (message) => method.responseSerialize(message),
  };
}

export function readCapture(file: string): Buffer[] {
  return readRecords(readFileSync(file));
}

export function readRecords(bytes: Buffer | Uint8Array): Buffer[] {
  const records: Buffer[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    let length = 0;
    let shift = 0;
    for (;;) {
      if (offset >= bytes.length) throw new Error('capture: truncated length prefix');
      const byte = bytes[offset];
      offset += 1;
      length |= (byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) break;
      shift += 7;
      if (shift > 28) throw new Error('capture: length prefix too long');
    }
    if (length < 0 || offset + length > bytes.length) throw new Error('capture: truncated record');
    records.push(Buffer.from(bytes.subarray(offset, offset + length)));
    offset += length;
  }
  return records;
}

export function writeCapture(records: Buffer[]): Buffer {
  const parts: Buffer[] = [];
  let total = 0;
  for (const record of records) {
    const prefix = writeVarint(record.length);
    parts.push(prefix, record);
    total += prefix.length + record.length;
  }
  return Buffer.concat(parts, total);
}

function writeVarint(value: number): Buffer {
  const bytes: number[] = [];
  let remaining = value;
  do {
    let byte = remaining & 0x7f;
    remaining >>>= 7;
    if (remaining !== 0) byte |= 0x80;
    bytes.push(byte);
  } while (remaining !== 0);
  return Buffer.from(bytes);
}

/**
 * Map every catalogue `path` to its camelCase form, and say whether the wire schema treats it as
 * repeated.
 *
 * This reads the vendored `.proto` text (`src/schema.ts`), not proto-loader's generated codec:
 * probing the codec by encoding a value at the path cannot tell a repeated MESSAGE from a scalar
 * one, because an array probe encodes as an empty message and decodes back as `{}`. The text is the
 * same schema the codec was generated from, so it is the answer.
 */
export function validateCataloguePaths(model: SchemaModel, paths: string[]): Record<string, PathShape> {
  const shapes: Record<string, PathShape> = {};
  for (const path of paths) {
    const chain = resolveChain(model, ROOT, path);
    if (chain === undefined) continue;
    shapes[path] = { camel: path.split('.').map(camelCase).join('.'), repeated: chain.some((field) => field.repeated) };
  }
  return shapes;
}

export function camelCase(segment: string): string {
  return segment.replace(/_([a-z0-9])/g, (_, letter) => letter.toUpperCase());
}

/**
 * Read a catalogue `path` out of a decoded frame.
 *
 * `undefined` means the frame does not carry it, which is not the same as a value of `0` or
 * `false`: proto3 sub-messages that are absent are absent here, and that absence is what tells a
 * panel "no data" rather than "zero". A leaf that is present keeps its value as-is, including
 * `""`, `0` and `false` — the catalogue's `zero_sentinel` decides whether those mean unknown.
 */
export function readPath(frame: unknown, path: string): unknown {
  let node = frame;
  for (const segment of path.split('.')) {
    if (typeof node !== 'object' || node === null) return undefined;
    const next = (node as Record<string, unknown>)[camelCase(segment)];
    if (next === undefined || next === null) return undefined;
    node = next;
  }
  return node;
}
