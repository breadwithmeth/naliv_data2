import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Writable } from 'node:stream';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { stringifyJson } from '../src/lib/http.js';
import { writeReportJson } from '../src/lib/report-json.js';

test('streamed reports match the existing wire encoding byte-for-byte, even for large escaped strings', async () => {
  // Put a valid surrogate pair across a slice boundary; preserve lone surrogates as JSON escapes.
  const label = ('а'.repeat(4095) + '🛒\u0000\n"\\\ud800!').repeat(48);
  const payload = {
    summary: { missing: undefined, zero: -0, qty: 9007199254740993n, net: -2.15, price: null },
    rows: [{ name: label, daily: [null, , undefined, NaN, Infinity, Symbol(), () => null] }],
    options: { [label]: [{ '10': 'ten', '2': 'two', [Symbol()]: 'not enumerable by JSON' }] },
    generatedAt: new Date('2026-11-27T00:00:00Z'),
    byKey: { toJSON: (key: string) => ({ key, amount: 42n }) },
    hidden: { toJSON() { return undefined; } }
  };
  const chunks: Buffer[] = [];
  await writeReportJson(payload, new Writable({ write(bytes, _encoding, done) { chunks.push(bytes); done(); } }));
  assert.ok(Math.max(...chunks.map(c => c.length)) < 128 * 1024, 'a large single field must not be a single write');
  assert.deepEqual(Buffer.concat(chunks), Buffer.from(stringifyJson(payload)));
});

test('backpressure stops expansion of subsequent rows until the destination accepts more data', { timeout: 5000 }, async () => {
  let expanded = 0;
  const day = { date: '2026-11-19', sales: -1, value: null, provenance: 'цена'.repeat(200) };
  const rows = Array.from({ length: 1024 }, (_, sku) => ({ sku, get daily() { ++expanded; return [day]; } }));
  let writes = 0, bytes = 0;
  const sink = new Writable({ highWaterMark: 1, write(chunk, _encoding, done) {
    bytes += chunk.length;
    if (++writes === 1) this.emit('blocked', done); else done();
  } });
  const blocked = once(sink, 'blocked');
  const sending = writeReportJson({ rows }, sink);
  const [release] = await blocked;
  await setImmediate();
  const whileBlocked = expanded;
  release();
  await sending;
  assert.ok(whileBlocked < rows.length, 'serializing every row before drain defeats lazy daily history');
  assert.equal(expanded, rows.length, 'each daily getter runs once');
  const expected = { rows: rows.map(({ sku }) => ({ sku, daily: [day] })) };
  assert.equal(bytes, Buffer.byteLength(stringifyJson(expected)));
  assert.ok(sink.writableFinished);
});

test('a destination that closes before drain aborts the write', { timeout: 5000 }, async () => {
  const sink = new Writable({ highWaterMark: 1, write() { this.destroy(); } });
  await assert.rejects(writeReportJson({ text: 'x'.repeat(1_000_000) }, sink), { code: 'ERR_STREAM_PREMATURE_CLOSE' });
});

test('a serialization error rejects and destroys the destination rather than completing truncated JSON', async () => {
  const error = new Error('cannot materialize day');
  const sink = new Writable({ write(_bytes, _encoding, done) { done(); } });
  const report = { prefix: 'x'.repeat(64 * 1024), get daily() { throw error; } };
  await assert.rejects(writeReportJson(report, sink), err => err === error);
  assert.ok(sink.destroyed);
  assert.equal(sink.writableFinished, false);
});
