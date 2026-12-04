import { fork } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { assertReloadReady } from '../services/reload-readiness.js';
import type { Response } from 'express';
import { checkReportMemory } from './report-memory.js';
import { ReportUnavailableError } from './http.js';
import { reportFileCache, turnoverWorkbookFileKey, type OpenReportFile } from './report-file-cache.js';

/** V8 heap of one report process; the container budget is set in `report-memory.ts`. */
export const REPORT_WORKER_HEAP_MB = 768;

export type HeavyReport = {
  kind: 'turnover-preview' | 'turnover-row' | 'turnover-xlsx' | 'compensation-preview' | 'compensation-xlsx';
  query: unknown;
};
export type WorkerMessage =
  | { headers: Record<string, string> }
  | { error: string; statusCode: number; code?: string }
  // A complete file in the report file cache, ready to be sent.
  | { file: string }
  // The streamed body is complete at this many bytes; the worker continues in the background.
  | { complete: number };

const timing = (start: number) => `report;dur=${(performance.now() - start).toFixed(1)};desc="compute"`;

/** Sends an open complete file with its length, so a broken transfer can never look finished. */
async function sendReportFile(res: Response, file: OpenReportFile, status: 'hit' | 'miss', start: number) {
  try {
    res.set(file.headers);
    res.setHeader('Content-Length', String(file.size));
    res.setHeader('X-Report-Cache', status);
    res.setHeader('Server-Timing', timing(start));
    await pipeline(file.handle.createReadStream({autoClose: false}), res);
  } catch {
    res.destroy();
  } finally {
    await file.handle.close();
  }
}

/** Runs one report process. A workbook comes back as an open file, sent after the slot is released. */
async function streamWorker(
  worker: URL, res: Response, report: HeavyReport, start: number, checkMemory?: (reserve: number) => void
): Promise<OpenReportFile | undefined> {
  const child = fork(worker, [], {
    execArgv: [`--max-old-space-size=${REPORT_WORKER_HEAP_MB}`, ...(worker.pathname.endsWith('.ts') ? ['--import', 'tsx'] : [])],
    stdio: ['ignore', 'pipe', 'inherit', 'ipc']
  });
  const output = child.stdout!;
  let failure: Error | undefined;
  let ready = false;
  let file: string | undefined;
  // After the worker reports a complete body, the response ends while the worker keeps its slot.
  let expected: number | undefined;
  let received = 0;
  let responded = false;
  const stop = () => { child.kill('SIGKILL'); };
  const fail = (error: Error) => { failure ??= error; stop(); };
  const abandon = () => { if (!responded) stop(); };
  const finishBody = () => {
    if (responded || expected === undefined || received < expected) return;
    responded = true;
    output.unpipe(res);
    res.end();
  };
  const count = (chunk: Buffer) => { received += chunk.length; finishBody(); };
  const onMessage = (message: WorkerMessage) => {
    if (res.destroyed) return;
    if ('error' in message) {
      failure = message.statusCode === 503 && message.code === 'REPORT_UNAVAILABLE'
        ? new ReportUnavailableError(message.error)
        : Object.assign(new Error(message.error), {statusCode: message.statusCode, code: message.code});
      return;
    }
    if ('file' in message) { file = message.file; return; }
    if ('complete' in message) { expected = message.complete; finishBody(); return; }
    ready = true;
    res.type('json');
    res.set(message.headers);
    res.setHeader('X-Report-Cache', 'bypass');
    res.setHeader('Server-Timing', timing(start));
    // Let HTTP apply backpressure directly to the child. Do not label a truncated file successful.
    output.pipe(res, {end: false});
    // Counted after the pipe has written the same chunk.
    output.on('data', count);
  };
  res.once('close', abandon);
  output.on('error', fail);
  child.on('message', onMessage);
  child.on('error', fail);
  const monitor = checkMemory && setInterval(() => {
    try { checkMemory(0); } catch (err) { fail(err as Error); }
  }, 100).unref();
  try {
    // The queue slot belongs to the child until close (exit AND exhausted pipes), even on cancellation.
    const closed = new Promise<number | null>(resolve => child.once('close', resolve));
    child.send(report, error => { if (error) fail(error); });
    const code = await closed;
    // Background work after a delivered body only fills the cache.
    if (responded || res.destroyed) return;
    // A reported file is complete; it was published before the message was sent.
    const published = file ? await reportFileCache.open(file) : undefined;
    if (published) return published;
    if (failure || code !== 0 || !ready) {
      if (res.headersSent) { res.destroy(); return; }
      res.removeHeader('Content-Disposition');
      res.removeHeader('Content-Type');
      throw failure ?? new ReportUnavailableError('Процесс формирования отчёта завершился без результата.');
    }
    res.end();
    return undefined;
  } finally {
    clearInterval(monitor);
    res.off('close', abandon);
    output.unpipe(res);
    output.off('data', count);
    output.off('error', fail);
    child.off('error', fail);
    child.off('message', onMessage);
  }
}

/** Per API instance: one live report process and one cancellable waiting request. */
export function createHeavyReportSender(worker: URL, guard: (report: HeavyReport) => Promise<void>, checkMemory?: (reserve: number) => void) {
  let busy = false;
  let wake: (() => void) | undefined;
  return async (res: Response, report: HeavyReport) => {
    const start = performance.now();
    res.setHeader('Cache-Control', 'no-store');
    if (res.destroyed) return;
    // A download of a report already prepared for this data generation needs no new calculation.
    const key = report.kind === 'turnover-xlsx' ? turnoverWorkbookFileKey(report.query) : undefined;
    const cached = key ? await reportFileCache.open(key) : undefined;
    if (cached) { await sendReportFile(res, cached, 'hit', start); return; }
    // The client may have left during the lookup; it must not hold the waiting place.
    if (res.destroyed) return;
    if (busy) {
      if (wake) {
        res.setHeader('Retry-After', '5');
        throw new ReportUnavailableError('Два отчёта уже запрошены. Повторите запрос позже.');
      }
      const granted = await new Promise<boolean>(resolve => {
        const closed = () => { wake = undefined; resolve(false); };
        wake = () => { res.off('close', closed); resolve(true); };
        res.once('close', closed);
      });
      if (!granted) return;
    } else busy = true;
    let ready: { file: OpenReportFile; status: 'hit' | 'miss' } | undefined;
    try {
      if (res.destroyed) return;
      // The previous report may have been the preview that prepared this file.
      const prepared = key ? await reportFileCache.open(key) : undefined;
      if (prepared) ready = {file: prepared, status: 'hit'};
      else {
        checkMemory?.(100_000_000);
        await guard(report);
        if (!res.destroyed) {
          checkMemory?.(100_000_000);
          const built = await streamWorker(worker, res, report, start, checkMemory);
          if (built) ready = {file: built, status: 'miss'};
        }
      }
    } finally {
      const next = wake;
      wake = undefined;
      if (next) next(); else busy = false;
    }
    // No process is involved any more: a slow client must not block the next report.
    if (ready) await sendReportFile(res, ready.file, ready.status, start);
  };
}

const worker = new URL(import.meta.url.endsWith('.ts') ? './heavy-report-worker.ts' : './heavy-report-worker.js', import.meta.url);
const deployed = process.env.NODE_ENV === 'production' || (process.platform === 'linux' && worker.pathname.endsWith('.js'));
export const sendHeavyReport = createHeavyReportSender(worker, async (report) => {
  if (report.kind !== 'compensation-preview' && report.kind !== 'compensation-xlsx') await assertReloadReady({kind: 'all'});
}, deployed ? checkReportMemory : undefined);
