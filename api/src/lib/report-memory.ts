import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ReportUnavailableError } from './http.js';

const HARD_BYTES = 1_200_000_000;
const TARGET_BYTES = 900_000_000;

/** In Coolify's private cgroup v2 namespace the root counters cover the API and its children. */
export function checkReportMemory(reserveBytes: number, directory = '/sys/fs/cgroup') {
  let limit: number, current: number;
  try {
    limit = Number(readFileSync(join(directory, 'memory.max'), 'utf8').trim());
    current = Number(readFileSync(join(directory, 'memory.current'), 'utf8').trim());
  } catch {
    throw new ReportUnavailableError('Нельзя проверить лимит памяти контейнера отчётов (cgroup v2).');
  }
  if (!Number.isSafeInteger(limit) || limit <= 0 || limit > HARD_BYTES || !Number.isSafeInteger(current) || current <= 0) {
    throw new ReportUnavailableError('Для контейнера аналитики нужен проверяемый лимит памяти не более 1,2 ГБ.');
  }
  // Soft stop: sample the whole container, not just V8. The kernel enforces memory.max between samples.
  if (current + reserveBytes >= Math.min(TARGET_BYTES, limit * 0.85)) {
    throw new ReportUnavailableError('Недостаточно памяти для этого отчёта. Уменьшите период или уточните фильтры.');
  }
}
