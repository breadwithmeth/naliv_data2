import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Writable } from 'node:stream';
import { finished } from 'node:stream/promises';

export const REPORT_FILE_TTL_MS = 30 * 60_000;
export const REPORT_FILE_MAX_BYTES = 400 * 1024 * 1024;
// An unpublished part or metadata file unchanged for this long belongs to a killed writer.
const ABANDONED_MS = 10 * 60_000;

export type ReportFileHeaders = Record<string, string>;
export type OpenReportFile = { handle: FileHandle; size: number; headers: ReportFileHeaders };

// Sorted object keys make equal selections hash equally regardless of property order.
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => [key, canonical(item)]));
  }
  return value;
}

/** A finished turnover workbook is identified by its selection and the data generation it was built from. */
export function turnoverWorkbookFileKey(query: unknown, generation?: string): string | undefined {
  if (!query || typeof query !== 'object') return undefined;
  const entries = Object.entries(query);
  const requested = entries.find(([key]) => key === 'generation')?.[1];
  const source = generation ?? (typeof requested === 'string' ? requested : undefined);
  if (!source) return undefined;
  const selection = Object.fromEntries(entries.filter(([key]) => key !== 'generation'));
  return createHash('sha256').update(JSON.stringify(['turnover-xlsx-v1', canonical(selection), source])).digest('hex');
}

/**
 * Complete report files on local disk, shared by the API and its report workers.
 * A file becomes visible only after it was fully written; readers never see a partial one.
 */
export class ReportFileCache {
  constructor(
    readonly directory = process.env.REPORT_FILE_CACHE_DIR || join(tmpdir(), 'naliv-report-files'),
    private readonly ttlMs = REPORT_FILE_TTL_MS,
    private readonly maxBytes = REPORT_FILE_MAX_BYTES,
    private readonly now = Date.now
  ) {}

  private paths(key: string) {
    if (!/^[0-9a-f]{64}$/.test(key)) throw new Error('Invalid report file key');
    return { file: join(this.directory, `${key}.xlsx`), meta: join(this.directory, `${key}.json`) };
  }

  /** Opens a fresh file for reading; the open handle survives a concurrent prune. */
  async open(key: string): Promise<OpenReportFile | undefined> {
    const { file, meta } = this.paths(key);
    let handle: FileHandle | undefined;
    try {
      handle = await open(file, 'r');
      const info = await handle.stat();
      if (this.now() - info.mtimeMs > this.ttlMs) {
        await handle.close();
        await this.remove(key);
        return undefined;
      }
      const headers = JSON.parse(await readFile(meta, 'utf8')) as ReportFileHeaders;
      return { handle, size: info.size, headers };
    } catch {
      await handle?.close();
      return undefined;
    }
  }

  /** Writes through a temporary file, publishes it atomically, then enforces the TTL and size cap. */
  async put(key: string, headers: ReportFileHeaders, write: (output: Writable) => Promise<void>): Promise<void> {
    const { file, meta } = this.paths(key);
    // Admin-only report data: no access for other local accounts.
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    // Reclaim space left by killed writers before adding a new file.
    await this.prune();
    const part = join(this.directory, `${key}.${process.pid}.${randomUUID()}.part`);
    try {
      const output = createWriteStream(part, { mode: 0o600 });
      await write(output);
      if (!output.writableEnded) output.end();
      await finished(output);
      // The metadata exists before the file is published, so a visible file always has headers.
      await writeFile(meta, JSON.stringify(headers), { mode: 0o600 });
      await rename(part, file);
    } catch (error) {
      await rm(part, { force: true });
      throw error;
    }
    await this.prune(key);
  }

  private async remove(key: string) {
    const { file, meta } = this.paths(key);
    await rm(file, { force: true }).catch(() => undefined);
    await rm(meta, { force: true }).catch(() => undefined);
  }

  private async prune(keep?: string) {
    const names = await readdir(this.directory).catch(() => []);
    const published = new Set(names.filter(name => name.endsWith('.xlsx')));
    const files: { key: string; size: number; mtime: number }[] = [];
    // Files still being written cannot be evicted, but they occupy the same disk.
    let writing = 0;
    for (const name of names) {
      const path = join(this.directory, name);
      const info = await stat(path).catch(() => undefined);
      if (!info) continue;
      const age = this.now() - info.mtimeMs;
      if (name.endsWith('.part')) {
        // A live writer appends continuously; an unchanged part belongs to a killed one.
        if (age > ABANDONED_MS) await rm(path, { force: true }).catch(() => undefined);
        else writing += info.size;
        continue;
      }
      if (name.endsWith('.json')) {
        // Metadata of a writer killed before it published its file.
        if (!published.has(`${name.slice(0, -'.json'.length)}.xlsx`) && age > ABANDONED_MS) {
          await rm(path, { force: true }).catch(() => undefined);
        }
        continue;
      }
      if (!name.endsWith('.xlsx')) continue;
      const key = name.slice(0, -'.xlsx'.length);
      if (age > this.ttlMs) await this.remove(key);
      else files.push({ key, size: info.size, mtime: info.mtimeMs });
    }
    let total = writing + files.reduce((sum, file) => sum + file.size, 0);
    for (const file of files.sort((a, b) => a.mtime - b.mtime)) {
      if (total <= this.maxBytes) break;
      if (file.key === keep) continue;
      await this.remove(file.key);
      total -= file.size;
    }
  }
}

export const reportFileCache = new ReportFileCache();
