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
  for (const limit of ['max','1200000001','']) {
    writeFileSync(max, limit); assert.throws(() => checkReportMemory(0,path), {statusCode:503, code:'REPORT_UNAVAILABLE'});
  }
  writeFileSync(max,'1200000000\n');
  writeFileSync(now,'799999999'); checkReportMemory(100000000,path);
  writeFileSync(now,'800000000');
  assert.throws(() => checkReportMemory(100000000,path), {statusCode:503, code:'REPORT_UNAVAILABLE'});
  writeFileSync(now,'899999999'); checkReportMemory(0,path);
  writeFileSync(now,'900000000'); assert.throws(() => checkReportMemory(0,path), {statusCode:503});
  // A rolling deploy can still have the previous 950 MiB cap: preserve its 15% margin.
  writeFileSync(max,'996147200'); writeFileSync(now,'846725120');
  assert.throws(() => checkReportMemory(0,path), {statusCode:503});
  writeFileSync(max,'400000000'); writeFileSync(now,'340000000');
  assert.throws(() => checkReportMemory(0,path), {statusCode:503});
});
