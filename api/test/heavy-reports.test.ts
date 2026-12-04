import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import express from 'express';
import { ReportUnavailableError } from '../src/lib/http.js';
// Config is evaluated at import time. The lifecycle fixture uses no database.
const cacheDir = mkdtempSync(join(tmpdir(), 'naliv-report-files-'));
Object.assign(process.env, {DATABASE_URL:'postgresql://unused@127.0.0.1:1/unused',
  APP_ADMIN_EMAIL:'admin@test.invalid', APP_ADMIN_PASSWORD:'offline-test',
  APP_MARKETING_EMAIL:'marketing@test.invalid', APP_MARKETING_PASSWORD:'offline-marketing-test',
  JWT_SECRET:'offline-secret-for-report-lifecycle', REPORT_FILE_CACHE_DIR: cacheDir});
const {createHeavyReportSender} = await import('../src/lib/heavy-reports.js');
const {turnoverWorkbookFileKey} = await import('../src/lib/report-file-cache.js');

// HTTP client cancellation must also stop CPU-bound work, not just hide its result.
test('one worker runs, one waits; disconnect and successful completion both reap the worker', async () => {
  let pressure = false;
  const send = createHeavyReportSender(new URL('./fixtures/heavy-report-worker.mjs', import.meta.url), async () => {}, () => {
    if (pressure) throw Object.assign(new Error('report memory budget'), {statusCode:503});
  });
  const app = express();
  app.get('/:mode', (req, res, next) => { void send(res, {kind: 'turnover-preview', query: {mode: req.params.mode}}).catch(next); });
  app.use((error: Error & {statusCode?: number}, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(error.statusCode ?? 500).json({error: error.message, ...(error instanceof ReportUnavailableError ? {code: error.code} : {})});
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address(); assert.ok(addr && typeof addr !== 'string');
  const base = `http://127.0.0.1:${addr.port}`;
  const ctrl = new AbortController();
  try {
    const running = await fetch(base + '/hold', {signal: ctrl.signal});
    const reader = running.body!.getReader();
    const {value} = await reader.read();
    const firstPid = Number(new TextDecoder().decode(value).trim()); assert.ok(firstPid > 0);
    // Order arrivals deterministically: sending headers starts only after admission.
    const abandoned = new AbortController();
    let arrived = once(server, 'request');
    const left = fetch(base + '/normal', {signal: abandoned.signal});
    const [, waitingResponse] = await arrived;
    const disconnected = once(waitingResponse, 'close');
    assert.equal((await fetch(base + '/normal')).status, 503);
    abandoned.abort();
    await assert.rejects(left, {name:'AbortError'});
    await disconnected;
    // The waiting client must not consume a slot or start a report after leaving.
    arrived = once(server, 'request'); const waiting = fetch(base + '/normal'); await arrived;
    const overflow = await fetch(base + '/normal'); assert.equal(overflow.status, 503);
    assert.equal(overflow.headers.get('retry-after'), '5');
    ctrl.abort();
    const result = await waiting; assert.equal(result.status, 200);
    const nextPid = Number((await result.text()).trim()); assert.ok(nextPid > 0 && nextPid !== firstPid);
    for (const pid of [firstPid, nextPid]) assert.throws(() => process.kill(pid, 0), {code:'ESRCH'});
    const failed = await fetch(base + '/error'); assert.equal(failed.status, 409);
    assert.deepEqual(await failed.json(), {error:'changed generation'});
    const priceGap = await fetch(base + '/price-gap');
    assert.equal(priceGap.status, 503);
    assert.deepEqual(await priceGap.json(), {error:'Не подтверждена загрузка цен.', code:'REPORT_UNAVAILABLE'});
    const limited = await fetch(base + '/hold');
    const stream = limited.body!.getReader();
    const heldPid = Number(new TextDecoder().decode((await stream.read()).value).trim());
    assert.ok(heldPid > 0);
    pressure = true;
    await assert.rejects(stream.read());
    assert.throws(() => process.kill(heldPid, 0), {code:'ESRCH'});
    const denied = await fetch(base + '/normal'); assert.equal(denied.status, 503);
    pressure = false;
    assert.equal((await fetch(base + '/normal')).status, 200);
  } finally { ctrl.abort(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});

test('a prepared download is sent whole from disk; a preview ends before its background work', async t => {
  t.after(() => rmSync(cacheDir, {recursive: true, force: true}));
  const send = createHeavyReportSender(new URL('./fixtures/heavy-report-worker.mjs', import.meta.url), async () => {});
  const app = express();
  app.get('/xlsx/:mode', (req, res, next) => {
    void send(res, {kind: 'turnover-xlsx', query: {mode: req.params.mode, key: req.query.key, generation: req.query.generation}}).catch(next);
  });
  app.get('/:mode', (req, res, next) => { void send(res, {kind: 'turnover-preview', query: {mode: req.params.mode}}).catch(next); });
  app.use((error: Error & {statusCode?: number}, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(error.statusCode ?? 500).json({error: error.message});
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address(); assert.ok(addr && typeof addr !== 'string');
  const base = `http://127.0.0.1:${addr.port}`;
  try {
    // The worker reports a published file; the parent sends it with its exact length.
    const built = await fetch(`${base}/xlsx/file?key=${'a'.repeat(64)}`);
    assert.equal(built.status, 200);
    assert.equal(built.headers.get('x-report-cache'), 'miss');
    assert.equal(built.headers.get('content-length'), String(Buffer.byteLength('complete file')));
    assert.equal(await built.text(), 'complete file');

    // A file already prepared for this selection and data generation starts no worker:
    // the 'error' fixture would answer 409.
    const generation = 'b'.repeat(64);
    const key = turnoverWorkbookFileKey({mode: 'error', key: undefined, generation})!;
    writeFileSync(join(cacheDir, `${key}.json`), JSON.stringify({'Content-Type': 'application/octet-stream'}));
    writeFileSync(join(cacheDir, `${key}.xlsx`), 'prepared');
    const hit = await fetch(`${base}/xlsx/error?generation=${generation}`);
    assert.equal(hit.status, 200);
    assert.equal(hit.headers.get('x-report-cache'), 'hit');
    assert.equal(await hit.text(), 'prepared');

    // The preview response is complete while its worker still works in the background.
    const preview = await fetch(`${base}/background`);
    const backgroundPid = Number((await preview.text()).trim());
    assert.doesNotThrow(() => process.kill(backgroundPid, 0));
    // The next report waits for that worker instead of running beside it.
    const next = Number((await (await fetch(`${base}/normal`)).text()).trim());
    assert.ok(next > 0 && next !== backgroundPid);
    assert.throws(() => process.kill(backgroundPid, 0), {code: 'ESRCH'});
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});
