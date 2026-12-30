export interface PrunableTaskEntry {
  status?: string;
  finishedAt?: string | number | null;
  updatedAt?: string | number | null;
  createdAt?: string | number | null;
}

const ACTIVE_STATUSES = new Set(['running', 'pending', 'queued']);

function parseTimestamp(value: string | number | null | undefined): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value) {
    const t = Date.parse(value);
    if (Number.isFinite(t)) return t;
  }
  return 0;
}

/**
 * Evicts finished entries older than `ttlMs` and trims remaining finished entries
 * down to `maxFinished`, while NEVER evicting active (`running`/`pending`/`queued`) tasks.
 */
export function pruneFinishedMapEntries<T extends PrunableTaskEntry>(
  map: Map<string, T>,
  options: { maxFinished?: number; ttlMs?: number; nowMs?: number } = {}
): number {
  const maxFinished = options.maxFinished ?? 40;
  const ttlMs = options.ttlMs ?? 30 * 60 * 1000;
  const nowMs = options.nowMs ?? Date.now();
  let removed = 0;

  const finished: Array<[string, number]> = [];
  for (const [key, entry] of map.entries()) {
    const status = String(entry?.status || '').toLowerCase();
    if (ACTIVE_STATUSES.has(status)) continue;

    const ts =
      parseTimestamp(entry?.finishedAt) ||
      parseTimestamp(entry?.updatedAt) ||
      parseTimestamp(entry?.createdAt);
    if (ts > 0 && nowMs - ts > ttlMs) {
      map.delete(key);
      removed += 1;
      continue;
    }
    finished.push([key, ts]);
  }

  if (finished.length > maxFinished) {
    finished.sort((a, b) => a[1] - b[1]);
    const excess = finished.length - maxFinished;
    for (let i = 0; i < excess; i++) {
      map.delete(finished[i][0]);
      removed += 1;
    }
  }

  return removed;
}
