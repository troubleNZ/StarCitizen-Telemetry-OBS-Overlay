// Reading a .glb ourselves: the glTF JSON, the BIN chunk, and the accessors that tie them together.
//
// This is deliberately small and deliberately not a model loader. The ship panel needs one thing from
// a downloaded hull: a triangle soup. No materials, no scene-graph traversal beyond the names we use
// for the edge groups, no animation, no textures. Anything the panel cannot use, this file does not
// read, and a file that cannot be read the way this file reads it fails rather than reading as zeros.
//
// Draco is one narrow exception, and meshopt is the other: the decoders are Google's own WASM
// build (`draco3dgltf`, Apache-2.0) and zeux's (`meshoptimizer`, MIT), each loaded *only* when a
// primitive declares `KHR_DRACO_MESH_COMPRESSION` or a bufferView declares
// `EXT_meshopt_compression` (which always pairs with `KHR_mesh_quantization`, whose signed-short
// accessors this parser does read). A file without those extensions never touches either decoder.
// Because both packages are devDependencies, this file only ever runs where the dev tree is
// installed: the import script and the tests. The overlay runtime never parses a GLB at all — it
// reads the plain JSON edge lists this file produces (§5, "the committed artifact is the JSON,
// not the GLB").
//
// The two fixtures this is tested against are described in `test/fixtures/README.md`: one unit cube
// written as plain accessors and the same cube through the official encoder, so the parser has to
// agree with itself across the two encodings.

import { createRequire } from 'node:module';

/** A triangle soup: three floats per vertex and three vertex indices per triangle. */
export interface TriangleMesh {
  /** The mesh's own `name`, or the node that draws it, when the file carries one. */
  name: string;
  positions: Float32Array;
  indices: Uint32Array;
}

/** The two chunks of a .glb container: the JSON document and the single binary chunk. */
export interface GlbFile {
  json: unknown;
  bin: Buffer;
}

/** One accessor's elements, read as numbers rather than as a typed view so alignment never matters. */
interface Accessor {
  componentCount: number;
  count: number;
  /** Set for the float component types, `null` for the integer ones, and the reverse below. */
  floats: Float32Array | null;
  ints: Uint32Array | null;
}

/**
 * Split a .glb into its JSON document and its BIN chunk.
 *
 * The container is eight bytes of header (magic, version, total length) and then chunks of
 * `length u32` + `type 4` + body, where the type is NUL-padded. A `.gltf` with sidecar files is not
 * accepted: the import script downloads one file, and a parser that quietly ignored missing buffers
 * would read a mesh of zeros instead of failing.
 */
export function readGlb(bytes: Buffer): GlbFile {
  if (bytes.length < 20 || bytes.readUInt32LE(0) !== 0x4654_6c67) {
    throw new Error('not a .glb: the container does not start with the glTF magic');
  }
  const total = bytes.readUInt32LE(8);
  if (total > bytes.length) throw new Error('the .glb header claims more bytes than the file has');
  let json: unknown;
  let bin = Buffer.alloc(0);
  let off = 12;
  while (off + 8 <= total) {
    const length = bytes.readUInt32LE(off);
    const kind = bytes.slice(off + 4, off + 8).toString('latin1').replace(/\0+$/, '');
    const body = bytes.slice(off + 8, off + 8 + length);
    if (kind === 'JSON') {
      if (json !== undefined) throw new Error('the .glb has more than one JSON chunk');
      json = JSON.parse(body.toString('utf8'));
    } else if (kind === 'BIN') {
      if (bin.length > 0) throw new Error('the .glb has more than one BIN chunk');
      bin = body;
    }
    off += 8 + length;
  }
  if (json === undefined) throw new Error('the .glb has no JSON chunk to read');
  return { json, bin };
}

/** The binary payload a buffer refers to: the BIN chunk when it names no uri, a `data:` URI otherwise. */
function bufferBytes(root: Record<string, unknown>, index: number, bin: Buffer): Buffer {
  const buffers = root.buffers;
  if (!Array.isArray(buffers)) throw new Error('the glTF has no buffers');
  const entry = (buffers as unknown[])[index];
  if (typeof entry !== 'object' || entry === null) throw new Error(`buffer ${index} is not an object`);
  const uri = (entry as Record<string, unknown>).uri;
  if (uri === undefined) return bin;
  if (typeof uri !== 'string' || !uri.startsWith('data:')) {
    throw new Error(`buffer ${index} reads a file this parser does not open`);
  }
  const comma = uri.indexOf(',');
  const payload = uri.slice(comma + 1);
  if (uri.startsWith('data:application/octet-stream;base64,')) return Buffer.from(payload, 'base64');
  return Buffer.from(decodeURIComponent(payload), 'latin1');
}

/**
 * The plain bytes a meshopt-compressed bufferView decodes to.
 *
 * The extension names the buffer holding the compressed stream and the mode that decodes it;
 * the view's own `byteLength` is the decoded size, which is what the accessors stride against.
 * `meshoptimizer`'s WASM writes bytes, so the result is re-read with the accessor's own types.
 */
function readMeshoptView(root: Record<string, unknown>, view: Record<string, unknown>, ext: Record<string, unknown>, bin: Buffer): Buffer {
  const payload = bufferBytes(root, Number(ext.buffer), bin);
  const byteOffset = Number(ext.byteOffset ?? 0);
  const byteLength = Number(ext.byteLength ?? 0);
  const source = Uint8Array.from(payload.slice(byteOffset, byteOffset + byteLength));
  const count = Number(ext.count ?? 0);
  const byteStride = Number(ext.byteStride ?? 0);
  const mode = ext.mode;
  const decoded = Number(view.byteLength ?? 0);
  if (typeof mode !== 'string' || !(count > 0) || !(byteStride > 0) || count * byteStride !== decoded) {
    throw new Error('the meshopt extension does not describe the view it sits on');
  }
  const require = createRequire(import.meta.url);
  const decode = require('meshoptimizer').MeshoptDecoder as { decodeGltfBuffer: (target: Uint8Array, count: number, size: number, source: Uint8Array, mode: string) => void };
  const target = new Uint8Array(count * byteStride);
  decode.decodeGltfBuffer(target, count, byteStride, source, mode);
  return Buffer.from(target);
}

/**
 * One accessor's elements, read element by element so a misaligned bufferView still reads correctly.
 *
 * The spec allows a `byteStride` larger than the element, which is what a packed struct looks like;
 * reading through a typed view of the whole buffer would read the padding as data.
 */
function readAccessor(root: Record<string, unknown>, index: number, bin: Buffer): Accessor {
  const accessors = root.accessors;
  const views = root.bufferViews;
  if (!Array.isArray(accessors) || !Array.isArray(views)) {
    throw new Error('the glTF has no accessors or bufferViews to read');
  }
  const entry = (accessors as unknown[])[index];
  if (typeof entry !== 'object' || entry === null) throw new Error(`accessor ${index} is not an object`);
  const accessor = entry as Record<string, unknown>;

  const viewIndex = accessor.bufferView;
  if (typeof viewIndex !== 'number') throw new Error(`accessor ${index} names no bufferView`);
  const view = (views as unknown[])[viewIndex] as Record<string, unknown>;
  if (typeof view !== 'object' || view === null) throw new Error(`bufferView ${viewIndex} is not an object`);
  // A meshopt-compressed bufferView names its own compressed stream in the extension; decoding
  // it replaces the raw bytes, and the decoded rows are already the view.
  const extensions = view.extensions;
  const compressed = extensions !== undefined && typeof extensions === 'object' && extensions !== null
    ? (extensions as Record<string, unknown>).EXT_meshopt_compression
    : undefined;
  let data: Buffer;
  let viewBase: number;
  if (compressed !== undefined && typeof compressed === 'object' && compressed !== null) {
    data = readMeshoptView(root, view, compressed as Record<string, unknown>, bin);
    viewBase = 0;
  } else {
    const bufferIndex = view.buffer;
    if (typeof bufferIndex !== 'number') throw new Error(`bufferView ${viewIndex} names no buffer`);
    data = bufferBytes(root, bufferIndex, bin);
    viewBase = Number(view.byteOffset ?? 0);
  }

  const componentType = accessor.componentType;
  // A `VEC3` type carries three components even when an exporter leaves `componentCount` off;
  // the quantised exports (KHR_mesh_quantization) write POSITION exactly like that.
  const typeMatch = /^VEC([2-4])$/.exec(String(accessor.type ?? ''));
  const componentCount = Number(accessor.componentCount ?? 0) || (typeMatch === null ? 1 : Number(typeMatch[1]));
  const count = Number(accessor.count ?? 0);
  if (componentCount <= 0 || count <= 0) throw new Error(`accessor ${index} has no elements`);

  let elementBytes: number;
  let readAt: (at: number) => number;
  if (componentType === 5126) {
    elementBytes = 4;
    readAt = (at) => data.readFloatLE(at);
  } else if (componentType === 5127) {
    elementBytes = 8;
    readAt = (at) => Number(data.readDoubleLE(at));
  } else if (componentType === 5121) {
    elementBytes = 1;
    readAt = (at) => data.readUInt8(at);
  } else if (componentType === 5123) {
    elementBytes = 2;
    readAt = (at) => data.readUInt16LE(at);
  } else if (componentType === 5125) {
    elementBytes = 4;
    readAt = (at) => data.readUInt32LE(at);
  } else if (componentType === 5123) {
    elementBytes = 2;
    readAt = (at) => data.readUInt16LE(at);
  } else if (componentType === 5122) {
    // Signed shorts: the only component type a quantised attribute export writes. Signed, so
    // this is an attribute — `readPlainPrimitive` rejects negative index values below.
    elementBytes = 2;
    readAt = (at) => data.readInt16LE(at);
  } else {
    throw new Error(`accessor ${index} has a component type this parser does not read`);
  }

  const byteStride = Number(accessor.byteStride ?? 0);
  const viewStride = Number(view.byteStride ?? 0);
  const stride = byteStride > 0 ? byteStride : viewStride > 0 ? viewStride : elementBytes * componentCount;
  const base = viewBase + Number(accessor.byteOffset ?? 0);
  // A normalized integer attribute is a fixed-point float: the spec's divisor is the type's
  // own maximum. Quantised exports (the pilot figure among them) write positions this way;
  // the panel normalises the model to fit, so the scale this division leaves is fine.
  const normalized = accessor.normalized === true;
  const isFloat = componentType === 5126 || componentType === 5127 || normalized;
  const divisor = isFloat && componentType !== 5126 && componentType !== 5127
    ? componentType === 5125 ? 4294967295 : componentType === 5123 ? 65535 : componentType === 5121 ? 255 : componentType === 5122 ? 32767 : 127
    : 1;
  const values = isFloat ? new Float32Array(count * componentCount) : new Uint32Array(count * componentCount);
  for (let element = 0; element < count; element += 1) {
    for (let component = 0; component < componentCount; component += 1) {
      const at = base + element * stride + component * elementBytes;
      if (at + elementBytes > data.length) throw new Error(`accessor ${index} reads past the end of its buffer`);
      values[element * componentCount + component] = readAt(at) / divisor;
    }
  }
  return { componentCount, count, floats: isFloat ? values as Float32Array : null, ints: isFloat ? null : values as Uint32Array };
}

/** One primitive's triangles, from the plain accessors the file names. */
function readPlainPrimitive(root: Record<string, unknown>, primitive: Record<string, unknown>, bin: Buffer): TriangleMesh {
  const attributes = primitive.attributes;
  if (typeof attributes !== 'object' || attributes === null) throw new Error('a primitive has no attributes');
  const positionIndex = (attributes as Record<string, unknown>).POSITION;
  if (typeof positionIndex !== 'number') throw new Error('a primitive has no POSITION accessor');
  const position = readAccessor(root, positionIndex, bin);
  if (position.floats === null || position.componentCount !== 3) {
    throw new Error('a primitive has a POSITION accessor this parser cannot read');
  }
  const indexIndex = primitive.indices;
  let triangles: Uint32Array;
  if (typeof indexIndex === 'number') {
    const read = readAccessor(root, indexIndex, bin);
    if (read.ints === null) throw new Error('a primitive has an index accessor this parser cannot read');
    triangles = read.ints;
  } else {
    // An unindexed primitive is still a triangle soup: the vertices are the triangles, in order.
    triangles = new Uint32Array(position.count);
    for (let at = 0; at < position.count; at += 1) triangles[at] = at;
  }
  if (triangles.length % 3 !== 0) throw new Error('a primitive has a partial triangle');
  for (const at of triangles) {
    if (at * 3 + 2 >= position.floats.length) throw new Error('a primitive indexes a vertex it does not have');
  }
  return { name: '', positions: position.floats, indices: triangles };
}

/**
 * Google's own Draco WASM, typed only as far as the calls this file makes.
 *
 * The package ships no `.d.ts`, so this is the surface we use rather than a guess at its whole shape:
 * the entry points were read off `draco_nodejs_example.js`, the package's own example. These classes
 * exist to be typed against; the objects themselves come from the module, so calling one of these
 * bodies would be a bug, and saying so is better than returning a plausible-looking zero.
 */
class DracoBuffer {
  Init(data: Int8Array, byteLength: number): void {
    throw new Error('the Draco classes in this file are types only');
  }
}
class DracoMesh {
  num_points(): number {
    throw new Error('the Draco classes in this file are types only');
  }
  num_faces(): number {
    throw new Error('the Draco classes in this file are types only');
  }
}
class DracoFloat32Array {
  size(): number {
    throw new Error('the Draco classes in this file are types only');
  }
  GetValue(at: number): number {
    throw new Error('the Draco classes in this file are types only');
  }
}
class DracoInt32Array {
  size(): number {
    throw new Error('the Draco classes in this file are types only');
  }
  GetValue(at: number): number {
    throw new Error('the Draco classes in this file are types only');
  }
}
class DracoDecoder {
  GetEncodedGeometryType(buffer: DracoBuffer): number {
    throw new Error('the Draco classes in this file are types only');
  }
  DecodeBufferToMesh(buffer: DracoBuffer, mesh: DracoMesh): DracoStatus {
    throw new Error('the Draco classes in this file are types only');
  }
  GetAttributeId(mesh: DracoMesh, attribute: number): number {
    throw new Error('the Draco classes in this file are types only');
  }
  GetAttribute(mesh: DracoMesh, attributeId: number): unknown {
    throw new Error('the Draco classes in this file are types only');
  }
  GetAttributeFloatForAllPoints(mesh: DracoMesh, attribute: unknown, out: DracoFloat32Array): boolean {
    throw new Error('the Draco classes in this file are types only');
  }
  GetFaceFromMesh(mesh: DracoMesh, face: number, out: DracoInt32Array): void {
    throw new Error('the Draco classes in this file are types only');
  }
}
interface DracoStatus {
  ok(): boolean;
}
interface DracoAttribute {
  readonly __dracoAttribute: never;
}
interface DracoModule {
  readonly POSITION: number;
  readonly TRIANGULAR_MESH: number;
  DecoderBuffer: typeof DracoBuffer;
  Mesh: typeof DracoMesh;
  DracoFloat32Array: typeof DracoFloat32Array;
  DracoInt32Array: typeof DracoInt32Array;
  Decoder: typeof DracoDecoder;
  destroy(target: unknown): void;
}

/**
 * Decode one Draco-compressed primitive.
 *
 * The extension names the bufferView holding the compressed stream; the attribute indices inside the
 * extension are the *decoder's* indices, so the decoded mesh's own attributes are looked up by name
 * instead of trusting them.
 */
async function readDracoPrimitive(root: Record<string, unknown>, primitive: Record<string, unknown>, bin: Buffer): Promise<TriangleMesh> {
  const extension = (primitive.extensions as Record<string, unknown>)?.KHR_draco_mesh_compression;
  if (typeof extension !== 'object' || extension === null) throw new Error('no Draco extension to decode');
  const viewIndex = (extension as Record<string, unknown>).bufferView;
  if (typeof viewIndex !== 'number') throw new Error('the Draco extension names no bufferView');
  const views = root.bufferViews;
  if (!Array.isArray(views)) throw new Error('the glTF has no bufferViews');
  const view = (views as unknown[])[viewIndex] as Record<string, unknown>;
  if (typeof view !== 'object' || view === null) throw new Error(`bufferView ${viewIndex} is not an object`);
  const data = bufferBytes(root, Number(view.buffer), bin);
  const byteOffset = Number(view.byteOffset ?? 0);
  const byteLength = Number(view.byteLength ?? 0);
  const payload = data.slice(byteOffset, byteOffset + byteLength);

  const require = createRequire(import.meta.url);
  const draco = require('draco3dgltf') as { createDecoderModule: (input: unknown) => unknown };
  const module = await draco.createDecoderModule({}) as DracoModule;
  const decoder = new module.Decoder();
  const buffer = new module.DecoderBuffer();
  buffer.Init(new Int8Array(payload), payload.byteLength);
  if (decoder.GetEncodedGeometryType(buffer) !== module.TRIANGULAR_MESH) {
    throw new Error('the Draco stream is a point cloud, which has no edges to extract');
  }
  const mesh = new module.Mesh();
  if (!decoder.DecodeBufferToMesh(buffer, mesh).ok()) throw new Error('the Draco stream did not decode');
  const attributeId = decoder.GetAttributeId(mesh, module.POSITION);
  if (attributeId < 0) throw new Error('the Draco stream carries no POSITION');
  const attribute = decoder.GetAttribute(mesh, attributeId);
  const values = new module.DracoFloat32Array();
  if (!decoder.GetAttributeFloatForAllPoints(mesh, attribute, values)) throw new Error('the Draco POSITION attribute did not read');
  const points = mesh.num_points();
  const positions = new Float32Array(points * 3);
  for (let at = 0; at < points * 3; at += 1) positions[at] = Number(values.GetValue(at));
  const faces = mesh.num_faces();
  const indices = new Uint32Array(faces * 3);
  const face = new module.DracoInt32Array();
  for (let at = 0; at < faces; at += 1) {
    decoder.GetFaceFromMesh(mesh, at, face);
    indices[at * 3] = Number(face.GetValue(0));
    indices[at * 3 + 1] = Number(face.GetValue(1));
    indices[at * 3 + 2] = Number(face.GetValue(2));
  }
  module.destroy(face);
  module.destroy(values);
  module.destroy(buffer);
  module.destroy(mesh);
  module.destroy(decoder);
  return { name: '', positions, indices };
}

/**
 * Every triangle mesh in a .glb, plain accessors or Draco.
 *
 * The Draco decoder is required inside the branch that needs it rather than at the top of the module,
 * so a file that does not declare the extension never loads it.
 */
export async function readTriangleMeshes(bytes: Buffer): Promise<TriangleMesh[]> {
  const file = readGlb(bytes);
  const root = file.json as Record<string, unknown>;
  const views = root.bufferViews;
  if (Array.isArray(views) && views.some((view) => {
    if (typeof view !== 'object' || view === null) return false;
    const ext = (view as Record<string, unknown>).extensions;
    return typeof ext === 'object' && ext !== null && (ext as Record<string, unknown>).EXT_meshopt_compression !== undefined;
  })) {
    // The WASM decoder instantiates asynchronously; waiting once here means the synchronous
    // accessor reads below find it ready.
    const require = createRequire(import.meta.url);
    const ready = require('meshoptimizer').MeshoptDecoder as { ready: unknown };
    await ready.ready as Promise<void>;
  }
  const meshes = root.meshes;
  if (!Array.isArray(meshes)) throw new Error('the glTF has no meshes');
  const out: TriangleMesh[] = [];
  for (const mesh of meshes as unknown[]) {
    if (typeof mesh !== 'object' || mesh === null) continue;
    const record = mesh as Record<string, unknown>;
    const primitives = record.primitives;
    if (!Array.isArray(primitives)) continue;
    const name = typeof record.name === 'string' ? record.name : '';
    for (const primitive of primitives as unknown[]) {
      if (typeof primitive !== 'object' || primitive === null) continue;
      const shape = primitive as Record<string, unknown>;
      const mode = Number(shape.mode ?? 4);
      if (mode !== 4) continue;
      const usesDraco = typeof shape.extensions === 'object'
        && shape.extensions !== null
        && (shape.extensions as Record<string, unknown>).KHR_draco_mesh_compression !== undefined;
      const decoded = usesDraco
        ? await readDracoPrimitive(root, shape, file.bin)
        : readPlainPrimitive(root, shape, file.bin);
      decoded.name = name;
      out.push(decoded);
    }
  }
  if (out.length === 0) throw new Error('the glTF has no triangle primitives to read');
  return out;
}
