/**
 * Keeps the last few results of a slow query. Up to `freshMs` a result is returned as is; up to `staleMs` it is still
 * returned at once while one reload runs in the background; older ones are loaded again.
 */
export function createMemo({ enabled = true, freshMs = 10 * 60_000, staleMs = 6 * 3_600_000, maxEntries = 4, now = Date.now } = {}) {
  return <A extends string[], T>(load: (...args: A) => Promise<T>): ((...args: A) => Promise<T>) => {
    type Entry = { at: number; value: Promise<T>; refreshing: boolean };
    const kept = new Map<string, Entry>();
    const start = (key: string, args: A): Promise<T> => {
      const entry: Entry = { at: now(), value: load(...args), refreshing: false };
      kept.delete(key); kept.set(key, entry);
      if (kept.size > maxEntries) kept.delete(kept.keys().next().value!);
      entry.value.catch(() => { if (kept.get(key) === entry) kept.delete(key); });
      return entry.value;
    };
    return (...args) => {
      if (!enabled) return load(...args);
      const key = args.join("|"), hit = kept.get(key);
      if (!hit || now() - hit.at >= staleMs) return start(key, args);
      if (now() - hit.at >= freshMs && !hit.refreshing) {
        hit.refreshing = true;
        // A failed reload keeps the old result and is tried again on the next request.
        load(...args).then(
          (value) => { if (kept.get(key) === hit) kept.set(key, { at: now(), value: Promise.resolve(value), refreshing: false }); },
          () => { hit.refreshing = false; });
      }
      return hit.value;
    };
  };
}
