import { Console } from 'node:console';
import { PassThrough } from 'node:stream';
import { finished } from 'node:stream/promises';
import { prisma } from '../prisma.js';
import { compensationQuerySchema, compensationWorkbookQuerySchema, getMarketingCompensationReport } from '../services/marketing-compensation.js';
import { writeMarketingCompensationWorkbook } from '../services/marketing-compensation-workbook.js';
import { assertReloadReady } from '../services/reload-readiness.js';
import { buildTurnoverWorkbookFile, deliverTurnover, prepareTurnoverWorkbookFile } from '../services/turnover-delivery.js';
import type { TurnoverPreview } from '../services/turnover-types.js';
import { writeReportJson } from './report-json.js';
import { ReportUnavailableError } from './http.js';
import type { HeavyReport, WorkerMessage } from './heavy-reports.js';

// stdout is exclusively the response body; application and Prisma diagnostics go to stderr.
globalThis.console = new Console(process.stderr, process.stderr);
const parentLost = () => process.exit(1);
process.once('disconnect', parentLost);
const send = (message: WorkerMessage) => process.send!(message);
process.once('message', async (job: HeavyReport) => {
  // ExcelJS owns its destination's finish event; process.stdout itself is not an endable file stream.
  const body = new PassThrough();
  body.pipe(process.stdout, {end: false});
  // The parent ends the HTTP response after exactly these bytes and lets background work continue.
  let sent = 0;
  body.on('data', (chunk: Buffer) => { sent += chunk.length; });
  const headers = (values: Record<string, string>) => { send({headers: values}); };
  let preview: TurnoverPreview | undefined;
  try {
    if (job.kind === 'compensation-xlsx') {
      const {acceptedFrom, acceptedToExclusive, ...query} = compensationWorkbookQuerySchema.parse(job.query);
      const report = await getMarketingCompensationReport({...query,
        acceptedPeriod: acceptedFrom && acceptedToExclusive ? {from: acceptedFrom, to: acceptedToExclusive} : undefined
      });
      headers({'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="marketing-compensations_${report.from}_${report.to}_${report.calculationMode}.xlsx"`});
      await writeMarketingCompensationWorkbook(report, body);
    } else if (job.kind === 'compensation-preview') {
      const report = await getMarketingCompensationReport(compensationQuerySchema.parse(job.query));
      headers({'Content-Type': 'application/json; charset=utf-8'});
      await writeReportJson(report, body);
    } else if (job.kind === 'turnover-xlsx') {
      await assertReloadReady({kind: 'all'});
      // The workbook is complete on disk before the parent sends a single byte of it.
      send({file: await buildTurnoverWorkbookFile(job.query)});
    } else {
      await assertReloadReady({kind: 'all'});
      preview = await deliverTurnover(job.kind, job.query, body, headers);
    }
    if (!body.writableEnded) body.end();
    await finished(body);
    await new Promise<void>((resolve, reject) => process.stdout.write('', err => err ? reject(err) : resolve()));
    if (preview) {
      send({complete: sent});
      // Prepare the download of what is on screen while the data is still in memory.
      // A failure only means the next download is calculated again.
      try { await prepareTurnoverWorkbookFile(job.query, preview); } catch (cause) { console.error(cause); }
    }
  } catch (cause) {
    body.destroy();
    const err = cause as Error & {statusCode?: number; code?: string};
    // Only public application errors cross IPC; native/SQL diagnostics must not become response bodies.
    const statusCode = err.statusCode ?? 500;
    if (statusCode === 500) console.error(cause);
    send({error: statusCode === 500 ? 'Не удалось сформировать отчёт.' : err.message, statusCode,
      ...(err instanceof ReportUnavailableError || err.code === 'ANALYTICS_RELOAD_INCOMPLETE' ? {code: err.code} : {})});
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
    console.info(JSON.stringify({event:'report_worker_exit', kind:job.kind, peakRssBytes:process.resourceUsage().maxRSS * 1024}));
    process.off('disconnect', parentLost);
    if (process.connected) process.disconnect();
  }
});
