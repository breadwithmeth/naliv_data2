import type { SourceClient } from "./types.js";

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
