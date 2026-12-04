import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

process.once('message', ({query}) => {
  if (query.mode === 'price-gap') {
    process.send({error: 'Не подтверждена загрузка цен.', statusCode: 503, code: 'REPORT_UNAVAILABLE'}, () => process.disconnect());
    process.exitCode = 1;
    return;
  }
  if (query.mode === 'error') {
    process.send({error: 'changed generation', statusCode: 409}, () => process.disconnect());
    process.exitCode = 1;
    return;
  }
  if (query.mode === 'file') {
    // A real worker publishes the complete workbook before announcing it.
    const dir = process.env.REPORT_FILE_CACHE_DIR;
    writeFileSync(join(dir, `${query.key}.json`), JSON.stringify({'Content-Type': 'application/octet-stream',
      'Content-Disposition': 'attachment; filename="report.bin"'}));
    writeFileSync(join(dir, `${query.key}.xlsx`), 'complete file');
    process.send({file: query.key}, () => process.disconnect());
    return;
  }
  if (query.mode === 'background') {
    process.send({headers: {'Content-Type': 'text/plain'}});
    const body = String(process.pid) + '\n';
    process.stdout.write(body, () => {
      process.send({complete: Buffer.byteLength(body)});
      // Background work after the response keeps the report slot.
      setTimeout(() => process.disconnect(), 400);
    });
    return;
  }
  process.send({headers: {'Content-Type': 'text/plain'}});
  process.stdout.write(String(process.pid) + '\n');
  if (query.mode === 'hold') {
    // Keep touched physical pages and a live job until the client disconnects.
    const allocation = Buffer.alloc(8 * 1024 * 1024, 1);
    setInterval(() => allocation[0]++, 1000);
  } else process.disconnect();
});
