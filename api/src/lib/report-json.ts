import type { Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const CHUNK_CHARS = 16 * 1024;
const STRING_SLICE = 4096;

// Apply toJSON before the HTTP bigint replacer, as native JSON.stringify does.
function jsonValue(value: unknown, key: string): unknown {
  if (value !== null && (typeof value === 'object' || typeof value === 'function' || typeof value === 'bigint')) {
    const toJSON: unknown = Reflect.get(Object(value), 'toJSON');
    if (typeof toJSON === 'function') value = toJSON.call(value, key);
  }
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'function' || typeof value === 'symbol') return undefined;
  return value;
}

/** Walk report records/arrays in wire order, expanding at most the current row's daily getter. */
function* reportChunks(report: unknown): Generator<string> {
  const ancestors = new Set<object>();
  let chunk = '';

  function* longString(text: string): Generator<string> {
    chunk += '"';
    for (let start = 0; start < text.length;) {
      let end = Math.min(start + STRING_SLICE, text.length);
      // Never split a surrogate pair between calls to the native JSON escaper.
      const last = text.charCodeAt(end - 1);
      if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--;
      chunk += JSON.stringify(text.slice(start, end)).slice(1, -1);
      if (chunk.length >= CHUNK_CHARS) { yield chunk; chunk = ''; }
      start = end;
    }
    chunk += '"';
  }

  function* append(value: unknown): Generator<string> {
    if (value === null || typeof value !== 'object') {
      if (typeof value === 'string' && value.length > STRING_SLICE) yield* longString(value);
      else chunk += JSON.stringify(value);
    } else {
      if (ancestors.has(value)) throw new TypeError('Converting circular structure to JSON');
      ancestors.add(value);
      if (Array.isArray(value)) {
        chunk += '[';
        for (let i = 0, length = value.length; i < length; i++) {
          if (i) chunk += ',';
          yield* append(jsonValue(value[i], String(i)) ?? null);
        }
        chunk += ']';
      } else {
        chunk += '{';
        let first = true;
        for (const key of Object.keys(value)) {
          const child = jsonValue(Reflect.get(value, key), key);
          if (child === undefined) continue;
          if (!first) chunk += ',';
          first = false;
          if (key.length > STRING_SLICE) yield* longString(key);
          else chunk += JSON.stringify(key);
          chunk += ':';
          yield* append(child);
        }
        chunk += '}';
      }
      ancestors.delete(value);
    }
    if (chunk.length >= CHUNK_CHARS) { yield chunk; chunk = ''; }
  }

  const root = jsonValue(report, '');
  if (root !== undefined) yield* append(root);
  if (chunk) yield chunk;
}

/** pipeline stops pulling chunks on backpressure and rejects on writer failure or premature close. */
export async function writeReportJson(report: unknown, output: Writable): Promise<void> {
  await pipeline(reportChunks(report), output);
}
