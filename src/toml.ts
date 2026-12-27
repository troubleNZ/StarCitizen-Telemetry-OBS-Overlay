// A TOML subset parser — enough of TOML to read the vendored `fields.toml` and nothing more.
//
// Node has no TOML in its builtins and the catalogue is the only file we read, so this stays a
// deliberate subset: bare/quoted/dotted keys, `key = value`, `[table]` and `[[array of tables]]`,
// basic strings, integers and floats (with `_` separators), booleans, arrays and inline tables.
// Anything outside that subset throws rather than guessing, so a future catalogue that starts
// using multi-line strings or `[[a.b]]` fails loudly instead of silently reading the wrong thing.

// Every parsed value is heterogeneous, so it stays `unknown` and callers narrow it at the point of
// use. That is deliberate: a recursive union here would only be a type-level restatement of the
// parser, and narrowing at the use site is where the catalogue's rules get checked.
export type TomlValue = unknown;

export interface TomlDocument {
  values: Record<string, TomlValue>;
  tables: Record<string, TomlValue[]>;
}

export function parseToml(source: string): TomlDocument {
  const document: TomlDocument = { values: {}, tables: {} };
  let currentTable: Record<string, TomlValue> | undefined;
  let index = 0;

  function skipTrivia(): void {
    while (index < source.length) {
      const char = source[index];
      if (char === ' ' || char === '\t' || char === '\r' || char === '\n') {
        index += 1;
        continue;
      }
      if (char === '#') {
        while (index < source.length && source[index] !== '\n') index += 1;
        continue;
      }
      return;
    }
  }

  function readKey(): string {
    skipTrivia();
    const key = readKeyPart();
    if (index < source.length && source[index] === '.') {
      index += 1;
      return `${key}.${readKeyPart()}`;
    }
    return key;
  }

  function readKeyPart(): string {
    if (index < source.length && source[index] === '"') return readStringBody();
    const start = index;
    while (index < source.length && /[A-Za-z0-9_-]/.test(source[index])) index += 1;
    if (index === start) throw new Error(`toml: expected a key at offset ${index}`);
    return source.slice(start, index);
  }

  function readStringBody(): string {
    index += 1; // opening quote
    let out = '';
    while (index < source.length && source[index] !== '"') {
      if (source[index] === '\\') {
        const escape = source[index + 1];
        if (escape === 'n') out += '\n';
        else if (escape === 't') out += '\t';
        else if (escape === 'r') out += '\r';
        else if (escape === 'u') {
          const hex = source.slice(index + 2, index + 6);
          out += String.fromCharCode(Number.parseInt(hex, 16));
          index += 4;
        } else out += escape;
        index += 2;
        continue;
      }
      out += source[index];
      index += 1;
    }
    if (index >= source.length) throw new Error('toml: unterminated string');
    index += 1; // closing quote
    return out;
  }

  function readValue(): TomlValue {
    skipTrivia();
    if (index >= source.length) throw new Error('toml: expected a value');
    const char = source[index];
    if (char === '"') return readStringBody();
    if (char === '[') return readArray();
    if (char === '{') return readInlineTable();
    if (source.startsWith('true', index)) { index += 4; return true; }
    if (source.startsWith('false', index)) { index += 5; return false; }
    if (char === "'" || char === '`') {
      throw new Error(`toml: unsupported string form at offset ${index}`);
    }
    const start = index;
    while (index < source.length && /[0-9+\-_.eExXa-fA-F]/.test(source[index])) index += 1;
    const token = source.slice(start, index);
    const number = Number(token.replace(/_/g, ''));
    if (!Number.isFinite(number) && token !== 'inf' && token !== 'nan') {
      throw new Error(`toml: not a number at offset ${start}: ${token || '(empty)'}`);
    }
    return number;
  }

  function readArray(): TomlValue[] {
    index += 1; // [
    const items: TomlValue[] = [];
    for (;;) {
      skipTrivia();
      if (index < source.length && source[index] === ']') { index += 1; return items; }
      items.push(readValue());
      skipTrivia();
      if (index < source.length && source[index] === ',') { index += 1; continue; }
      if (index < source.length && source[index] === ']') { index += 1; return items; }
      throw new Error(`toml: expected , or ] at offset ${index}`);
    }
  }

  function readInlineTable(): Record<string, TomlValue> {
    index += 1; // {
    const table: Record<string, TomlValue> = {};
    for (;;) {
      skipTrivia();
      if (index < source.length && source[index] === '}') { index += 1; return table; }
      const key = readKey();
      skipTrivia();
      if (index >= source.length || source[index] !== '=') {
        throw new Error(`toml: expected = after key at offset ${index}`);
      }
      index += 1;
      assignKey(table, key, readValue());
      skipTrivia();
      if (index < source.length && source[index] === ',') { index += 1; continue; }
      if (index < source.length && source[index] === '}') { index += 1; return table; }
      throw new Error(`toml: expected , or } at offset ${index}`);
    }
  }

  function assignKey(table: Record<string, TomlValue>, key: string, value: TomlValue): void {
    const parts = key.split('.');
    let target = table;
    for (const part of parts.slice(0, -1)) {
      const next = target[part];
      if (next === undefined) {
        const nested: Record<string, TomlValue> = {};
        target[part] = nested;
        target = nested;
      } else if (typeof next !== 'object' || Array.isArray(next)) {
        throw new Error(`toml: cannot descend into "${part}"`);
      } else {
        target = next as Record<string, TomlValue>;
      }
    }
    target[parts.at(-1) ?? ''] = value;
  }

  for (;;) {
    skipTrivia();
    if (index >= source.length) return document;
    if (source[index] === '[') {
      const repeated = source.startsWith('[[', index);
      index += repeated ? 2 : 1;
      const name = readKey();
      skipTrivia();
      const closing = repeated ? ']]' : ']';
      if (!source.startsWith(closing, index)) {
        throw new Error(`toml: expected ${closing} after table name at offset ${index}`);
      }
      index += closing.length;
      const bucket = document.tables[name] ??= [];
      const table: Record<string, TomlValue> = {};
      bucket.push(table);
      currentTable = table;
      continue;
    }
    const key = readKey();
    skipTrivia();
    if (index >= source.length || source[index] !== '=') {
      throw new Error(`toml: expected = after key "${key}" at offset ${index}`);
    }
    index += 1;
    assignKey(currentTable ?? document.values, key, readValue());
  }
}
