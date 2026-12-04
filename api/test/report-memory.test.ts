import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkReportMemory } from '../src/lib/report-memory.js';

test('refuses unbounded deployments and distinguishes admission reserve from in-flight usage', t => {
  const path = mkdtempSync(join(tmpdir(), 'naliv-cgroup-'));
  t.after(() => rmSync(path, {recursive:true, force:true}));
  const max = join(path,'memory.max'), now = join(path,'memory.current');
  writeFileSync(now,'145715200\n');
  for (const limit of ['max','4294967297','']) {
    writeFileSync(max, limit); assert.throws(() => checkReportMemory(0,path), {statusCode:503, code:'REPORT_UNAVAILABLE'});
  }
  // 2 GiB container: the soft stop is at 85%, 1 825 361 100.8 bytes, including the admission reserve.
  writeFileSync(max,'2147483648\n');
  writeFileSync(now,'1725361100'); checkReportMemory(100000000,path);
  writeFileSync(now,'1725361101');
  assert.throws(() => checkReportMemory(100000000,path), {statusCode:503, code:'REPORT_UNAVAILABLE'});
  writeFileSync(now,'1825361100'); checkReportMemory(0,path);
  writeFileSync(now,'1825361101'); assert.throws(() => checkReportMemory(0,path), {statusCode:503});
  // A rolling deploy can still have the previous 950 MiB cap: preserve its 15% margin.
  writeFileSync(max,'996147200'); writeFileSync(now,'846725120');
  assert.throws(() => checkReportMemory(0,path), {statusCode:503});
  writeFileSync(max,'400000000'); writeFileSync(now,'340000000');
  assert.throws(() => checkReportMemory(0,path), {statusCode:503});
});
