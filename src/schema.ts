// The wire schema, read from the vendored `.proto` text.
//
// `@grpc/proto-loader` hands back the raw `.proto` text per message plus descriptors, not a
// traversable schema, and the two things we need at display time are not in its public surface:
//
//   * does a catalogue `path` actually exist, and is it `repeated`? A repeated field has to be read
//     as an array and a scalar as a value; get that wrong and an instrument silently mis-renders.
//   * what are an enum's members and ordinals? `fields.toml` cites state names (`UNSPECIFIED`,
//     `NAVIGATION`) while the wire carries the full member name (`VEHICLE_MASTER_MODE_NAVIGATION`),
//     so the prefix that gets stripped has to come from the enum that declares it.
//
// So this module parses just enough of the IDL to answer those two questions: `package`, `message`,
// `enum`, fields with `repeated`/`optional`, and comments. `service` bodies and `import`s are skipped
// on purpose — the codec comes from proto-loader, and both vendored proto files are parsed here. A
// field type that cannot be resolved in scope is reported as unresolved, never assumed.

import { readdirSync, readFileSync } from 'node:fs';

export interface SchemaModel {
  /** Package name every message and enum is qualified by. */
  package: string;
  /** Qualified message name -> its fields. */
  messages: Record<string, MessageSchema>;
  /** Qualified enum name -> its members. */
  enums: Record<string, EnumSchema>;
  /** Enum member name -> the qualified enum that declares it. Member names are unique in practice. */
  enumOfMember: Record<string, string>;
}

export interface MessageSchema {
  /** Field name -> where it leads. Absent fields are reported as missing, never assumed. */
  fields: Record<string, FieldSchema>;
}

export interface FieldSchema {
  /** Qualified type name, resolved in the field's own scope. */
  type: string;
  repeated: boolean;
}

export interface EnumSchema {
  /** The prefix every member name carries, e.g. `VEHICLE_MASTER_MODE_`. */
  prefix: string;
  /** Member name -> ordinal. */
  members: Record<string, number>;
  /** Ordinal -> member name. */
  byOrdinal: Record<number, string>;
}

const SCALAR_TYPES = new Set(['int32', 'int64', 'uint32', 'uint64', 'sint32', 'sint64', 'float', 'double', 'bool', 'string', 'bytes']);
const FIELD_MODIFIERS = new Set(['repeated', 'optional', 'required']);

/** Read every `.proto` file in a directory into one schema. */
export function readSchema(directory: string): SchemaModel {
  const trimmed = trimDirectory(directory);
  const sources: string[] = [];
  for (const entry of readdirSync(trimmed)) {
    if (!entry.endsWith('.proto')) continue;
    sources.push(stripComments(readFileSync(`${trimmed}/${entry}`, 'utf8')));
  }
  if (sources.length === 0) throw new Error(`schema: no .proto files under ${trimmed}`);
  const packageName = packageOf(sources);
  const model: SchemaModel = { package: packageName, messages: {}, enums: {}, enumOfMember: {} };
  for (const source of sources) {
    parseFile(tokenize(source), model);
  }
  return model;
}

/** Follow a dotted path from a message, one segment at a time. */
export function resolvePath(model: SchemaModel, root: string, path: string): FieldSchema | undefined {
  const chain = resolveChain(model, root, path);
  return chain === undefined ? undefined : chain.at(-1);
}

/**
 * Every field a dotted path walks through, in order, or `undefined` when the path does not exist.
 *
 * The whole chain matters, not just the leaf: a path that crosses a `repeated` field cannot be read
 * as a scalar at all, and the catalogue forbids it (`fields.toml`: a `path` is "a plain accessor").
 */
export function resolveChain(model: SchemaModel, root: string, path: string): FieldSchema[] | undefined {
  let current = model.messages[root];
  if (current === undefined) return undefined;
  const chain: FieldSchema[] = [];
  for (const segment of path.split('.')) {
    const field = current.fields[segment];
    if (field === undefined) return undefined;
    chain.push(field);
    current = model.messages[field.type];
    if (current === undefined) break;
  }
  return chain;
}

/** Is a decoded enum member name's state, de-prefixed? Unknown names are returned unchanged. */
export function enumState(model: SchemaModel, memberName: string): string {
  const qualified = model.enumOfMember[memberName];
  if (qualified === undefined) return memberName;
  const prefix = model.enums[qualified].prefix;
  return memberName.startsWith(prefix) ? memberName.slice(prefix.length) : memberName;
}

/**
 * A decoded enum value -> the state word the catalogue cites (`NAVIGATION`, not
 * `VEHICLE_MASTER_MODE_NAVIGATION`).
 *
 * `enums: String` gives the member name when the wire value is one the schema knows, and the raw
 * ordinal when it is not — a game patch adding a state. `undefined` is returned for both the
 * unknown ordinal and an unknown name, so the caller can render "unknown" instead of guessing:
 * `fields.toml` says "Unknown enum ordinals render as the unknown state, NEVER as the zero
 * member's meaning".
 */
export function enumWord(model: SchemaModel, enumName: string, value: unknown): string | undefined {
  const schema = model.enums[enumName];
  if (schema === undefined) return undefined;
  if (typeof value === 'number') return schema.byOrdinal[value];
  if (typeof value === 'string' && schema.members[value] !== undefined) {
    const prefix = schema.prefix;
    return value.startsWith(prefix) ? value.slice(prefix.length) : value;
  }
  return undefined;
}

/** `VehicleMasterMode` -> `VEHICLE_MASTER_MODE_`, the prefix its members carry. */
function enumPrefix(enumName: string): string {
  const short = enumName.slice(enumName.lastIndexOf('.') + 1);
  return short.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase() + '_';
}

function trimDirectory(directory: string): string {
  return directory.replace(/\/+$/, '');
}

function packageOf(sources: string[]): string {
  for (const source of sources) {
    const match = /\bpackage\s+([A-Za-z0-9_.]+)\s*;/.exec(source);
    if (match) return match[1];
  }
  throw new Error('schema: no package declaration');
}

function tokenize(source: string): string[] {
  const tokens: string[] = [];
  const pattern = /"[^"]*"|[A-Za-z_][A-Za-z0-9_.]*|\d+|[{};=<>]/g;
  for (const match of source.matchAll(pattern)) tokens.push(match[0]);
  return tokens;
}

function stripComments(source: string): string {
  return source.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
}

/** File level: `package`, `import`, `option`, `message`, `enum`, `service`. */
function parseFile(tokens: string[], model: SchemaModel): void {
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index];
    index += 1;
    if (token === 'package' || token === 'import' || token === 'option' || token === 'syntax') {
      index = skipToStatementEnd(tokens, index);
      continue;
    }
    if (token === 'message') {
      const name = tokens[index] ?? '';
      index += 1;
      if (index < tokens.length && tokens[index] === '{') {
        const qualified = qualify(name, model.package);
        const schema: MessageSchema = { fields: {} };
        model.messages[qualified] = schema;
        index = parseMessageBody(tokens, index + 1, qualified, model, schema);
      }
      continue;
    }
    if (token === 'enum') {
      const name = tokens[index] ?? '';
      index += 1;
      if (index < tokens.length && tokens[index] === '{') {
        index = parseEnumBody(tokens, index + 1, qualify(name, model.package), model);
      }
      continue;
    }
    if (token === 'service' || token === 'rpc') {
      if (index < tokens.length && tokens[index] === '{') index = skipBlock(tokens, index);
      continue;
    }
  }
}

/**
 * One message body: field declarations plus nested `message`/`enum` blocks. `scope` is this
 * message's own qualified name, which is what gives a nested type its qualified name.
 */
function parseMessageBody(tokens: string[], index: number, scope: string, model: SchemaModel, schema: MessageSchema): number {
  while (index < tokens.length) {
    const token = tokens[index];
    if (token === '}') return index + 1;
    index += 1;
    if (token === ';' || token === '=' || token === '<' || token === '>' || /^\d+$/.test(token)) continue;
    if (token === 'reserved' || token === 'extensions' || token === 'define') {
      while (index < tokens.length && tokens[index] !== ';' && tokens[index] !== '{') index += 1;
      if (index < tokens.length && tokens[index] === '{') index = skipBlock(tokens, index);
      continue;
    }

    if (token === 'message') {
      const name = tokens[index] ?? '';
      index += 1;
      if (index < tokens.length && tokens[index] === '{') {
        const qualified = qualify(name, scope);
        const nested: MessageSchema = { fields: {} };
        model.messages[qualified] = nested;
        index = parseMessageBody(tokens, index + 1, qualified, model, nested);
      }
      continue;
    }
    if (token === 'enum') {
      const name = tokens[index] ?? '';
      index += 1;
      if (index < tokens.length && tokens[index] === '{') index = parseEnumBody(tokens, index + 1, qualify(name, scope), model);
      continue;
    }
    if (token === 'repeated' || token === 'optional' || token === 'required') {
      const type = tokens[index] ?? '';
      const name = tokens[index + 1] ?? '';
      index += 2;
      if (index < tokens.length && tokens[index] === '=') index += 2;
      if (name !== '' && type !== '') schema.fields[name] = { type: resolveType(type, scope, model), repeated: token === 'repeated' };
      continue;
    }
    // A plain field: `type name = ordinal ;`. `option`s and `//`-stripped text never reach here.
    const type = token;
    const name = tokens[index] ?? '';
    index += 1;
    if (index < tokens.length && tokens[index] === '=') index += 2;
    if (name === '' || type === '') continue;
    schema.fields[name] = { type: resolveType(type, scope, model), repeated: false };
  }
  return index;
}

function parseEnumBody(tokens: string[], index: number, qualified: string, model: SchemaModel): number {
  const schema: EnumSchema = { prefix: enumPrefix(qualified), members: {}, byOrdinal: {} };
  model.enums[qualified] = schema;
  while (index < tokens.length) {
    const token = tokens[index];
    if (token === '}') return index + 1;
    index += 1;
    if (index + 1 < tokens.length && tokens[index] === '=' && /^\d+$/.test(tokens[index + 1])) {
      const ordinal = Number(tokens[index + 1]);
      schema.members[token] = ordinal;
      schema.byOrdinal[ordinal] = token;
      model.enumOfMember[token] = qualified;
      index += 2;
    }
  }
  return index;
}

function skipToStatementEnd(tokens: string[], index: number): number {
  while (index < tokens.length && tokens[index] !== ';' && tokens[index] !== '{') index += 1;
  if (index < tokens.length && tokens[index] === '{') return skipBlock(tokens, index);
  return index + 1;
}

function skipBlock(tokens: string[], index: number): number {
  let depth = 0;
  for (; index < tokens.length; index += 1) {
    if (tokens[index] === '{') depth += 1;
    if (tokens[index] === '}') {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
  }
  return index;
}

function qualify(name: string, scope: string): string {
  return scope === '' ? name : `${scope}.${name}`;
}

function resolveType(type: string, scope: string, model: SchemaModel): string {
  if (SCALAR_TYPES.has(type)) return type;
  if (type.includes('.')) return type;
  const local = qualify(type, scope);
  if (model.messages[local] !== undefined || model.enums[local] !== undefined) return local;
  return model.package === '' ? type : `${model.package}.${type}`;
}
