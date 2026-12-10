import type { Db } from "../db/client.ts";
import { storedWaits } from "../db/repo/waiters.ts";
import type { ReviewEvents } from "./events.ts";

export interface StoredWaitWatcherOptions {
  intervalMs?: number;
  now?: () => number;
  clock?: Pick<typeof globalThis, "setInterval" | "clearInterval">;
}

/**
 * A direct wait starts when the CLI finds no server, so the server polls the table to see it.
 * If the CLI is killed, its wait ends at the stored expiry.
 */
export function watchStoredWaits(
  db: Db,
  events: ReviewEvents,
  { intervalMs = 2000, now = Date.now, clock = globalThis }: StoredWaitWatcherOptions = {},
): () => void {
  const baselines = new Map<string, Map<string, number>>();
  let reading = false;
  let stopped = false;
  const tick = async () => {
    if (stopped || reading) return;
    reading = true;
    try {
      const owners = new Set(events.streamOwners());
      for (const owner of baselines.keys()) if (!owners.has(owner)) baselines.delete(owner);
      for (const owner of owners) {
        const next = await db.read((q) => storedWaits(owner, q, now())).catch(() => undefined);
        if (stopped) return;
        if (!events.streamOwners().includes(owner)) {
          baselines.delete(owner);
          continue;
        }
        if (!next) continue;
        const previous = baselines.get(owner) ?? new Map<string, number>();
        for (const [reviewId, revision] of next)
          if (!previous.has(reviewId)) events.emit(owner, { type: "waiting", reviewId, revision });
        for (const [reviewId, revision] of previous)
          if (!next.has(reviewId)) events.emit(owner, { type: "waiting", reviewId, revision });
        baselines.set(owner, next);
      }
    } finally {
      reading = false;
    }
  };
  const timer = clock.setInterval(tick, intervalMs);
  timer.unref();
  return () => {
    stopped = true;
    clock.clearInterval(timer);
    baselines.clear();
  };
}
