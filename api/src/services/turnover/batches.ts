import { Prisma } from "@prisma/client";
import type { SourceClient } from "./types.js";

/** Limit of the report transaction and of every connection that shares its snapshot. */
export const TURNOVER_TIMEOUT_MS = 1_200_000;

export type BatchRunner = {
  /** The client of the report transaction; it also fetches batches. */
  primary: SourceClient;
  /** Total concurrent fetchers including `primary`; 1 keeps the sequential path. */
  concurrency: number;
  /** Exports the snapshot of the report transaction so other connections can read the same data. */
  exportSnapshot: () => Promise<string>;
  /** Runs `work` in a transaction that reads exactly the exported snapshot. */
  openWorker: (snapshot: string, work: (client: SourceClient) => Promise<void>) => Promise<void>;
};

type Slot<T> = { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void };

function slot<T>(): Slot<T> {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  promise.catch(() => undefined);
  return { promise, resolve, reject };
}

/**
 * Fetches every batch and hands the results to `consume` strictly in batch order,
 * so the report is identical to a sequential run. Extra connections read the same
 * snapshot as the report transaction; they only run read queries.
 */
export async function consumeBatchesInOrder<T>(
  batches: string[][],
  fetch: (client: SourceClient, keys: string[]) => Promise<T>,
  consume: (value: T, index: number) => void,
  runner: BatchRunner
): Promise<void> {
  const fetchers = Math.min(runner.concurrency, batches.length);
  if (fetchers < 2) {
    for (let index = 0; index < batches.length; index++) consume(await fetch(runner.primary, batches[index]!), index);
    return;
  }

  const snapshot = await runner.exportSnapshot();
  const results = batches.map(() => slot<T>());
  // Fetchers stay a little ahead of the consumer, so unread results stay bounded.
  const lookahead = fetchers * 2;
  let next = 0, consumed = 0, failure: { error: unknown } | undefined;
  let wake: (() => void) | undefined;
  const fail = (error: unknown) => {
    failure ??= { error };
    for (const item of results) item.reject(error);
    wake?.();
  };
  const fetcher = async (client: SourceClient) => {
    while (!failure) {
      const index = next;
      if (index >= batches.length) return;
      if (index - consumed >= lookahead) {
        await new Promise<void>(resolve => { wake = resolve; });
        wake = undefined;
        continue;
      }
      next++;
      try { results[index]!.resolve(await fetch(client, batches[index]!)); } catch (error) { fail(error); }
    }
  };

  const running = [
    fetcher(runner.primary),
    ...Array.from({ length: fetchers - 1 }, () => runner.openWorker(snapshot, fetcher))
  ].map(run => run.catch(fail));
  try {
    for (let index = 0; index < batches.length; index++) {
      consume(await results[index]!.promise, index);
      consumed = index + 1;
      wake?.();
    }
  } catch (error) {
    fail(error);
    throw error;
  } finally {
    // A fetcher keeps its transaction until it returns; wait before the report transaction closes.
    await Promise.allSettled(running);
  }
}

/** Opens on its own connection and then returns its part of every batch, called with rising batch numbers. */
export type BatchLane<T> = (client: SourceClient) => Promise<(batch: number) => Promise<T>>;

/**
 * Reads `count` batches as parallel lanes, each on its own connection with the snapshot of the report transaction,
 * and hands the joined parts to `consume` in batch order. The first lane uses the report connection.
 */
export async function consumeLanesInOrder<T extends unknown[]>(
  count: number, lanes: { [K in keyof T]: BatchLane<T[K]> }, consume: (parts: T, index: number) => void, runner: BatchRunner
): Promise<void> {
  const snapshot = await runner.exportSnapshot();
  const results = Array.from({ length: count }, () => lanes.map(() => slot<unknown>()));
  const lookahead = 6;
  const waiting = new Set<() => void>();
  const wakeAll = () => { for (const wake of waiting) wake(); waiting.clear(); };
  let consumed = 0, failure: { error: unknown } | undefined;
  const fail = (error: unknown) => {
    failure ??= { error };
    for (const parts of results) for (const part of parts) part.reject(error);
    wakeAll();
  };
  const run = (lane: BatchLane<unknown>, position: number) => async (client: SourceClient) => {
    try {
      const read = await lane(client);
      for (let index = 0; index < count && !failure; index++) {
        while (!failure && index - consumed >= lookahead) await new Promise<void>(resolve => { waiting.add(resolve); });
        if (!failure) results[index]![position]!.resolve(await read(index));
      }
    } catch (error) { fail(error); }
  };
  const running = lanes.map((lane, position) => position === 0
    ? run(lane, position)(runner.primary) : runner.openWorker(snapshot, run(lane, position)).catch(fail));
  try {
    for (let index = 0; index < count; index++) {
      const parts = await Promise.all(results[index]!.map(part => part.promise));
      results[index] = [];
      consume(parts as T, index);
      consumed = index + 1;
      wakeAll();
    }
  } catch (error) {
    fail(error);
    throw error;
  } finally {
    // A lane keeps its transaction until it returns; wait before the report transaction closes.
    await Promise.allSettled(running);
  }
}

/** Batches read together by `groupedLane`: fewer queries, while larger groups lose the item indexes. */
const GROUPED_BATCHES = 8;

/** Reads several batches with one query and splits the packet by item key. */
export function groupedLane<T>(
  batches: readonly string[][], read: (client: SourceClient, keys: string[]) => Promise<T>, split: (packet: T, keys: ReadonlySet<string>) => T
): BatchLane<T> {
  return async client => {
    // A repeated statement would switch to one generic plan, made without knowing how many items a group has.
    await client.$queryRaw(Prisma.sql`select set_config('plan_cache_mode', 'force_custom_plan', true)`);
    let group = -1, packet: T;
    return async index => {
      const wanted = Math.floor(index / GROUPED_BATCHES);
      if (wanted !== group) {
        packet = await read(client, batches.slice(wanted * GROUPED_BATCHES, (wanted + 1) * GROUPED_BATCHES).flat());
        group = wanted;
      }
      return split(packet, new Set(batches[index]!));
    };
  };
}
