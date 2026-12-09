import { ItemQueryDefinition, type ItemView, SavedItemViewId } from "@recense/contract";
import { z } from "@recense/contract/browser";
import { hashKey } from "@tanstack/react-query";

const maxEntries = 50;
const saveBase = z.object({ viewKey: SavedItemViewId, from: z.int().positive() });
const ownSave = saveBase.extend({ to: z.int().positive() }).refine(({ from, to }) => to > from);
const pendingSave = saveBase.extend({ definition: ItemQueryDefinition });
export type PendingViewSave = z.infer<typeof pendingSave>;

function parseSaves<T>(raw: string | null, schema: z.ZodType<T>): T[] {
  if (!raw) return [];
  try {
    const values: unknown = JSON.parse(raw);
    if (!Array.isArray(values)) return [];
    return values
      .flatMap((value) => {
        const result = schema.safeParse(value);
        return result.success ? [result.data] : [];
      })
      .slice(-maxEntries);
  } catch {
    return [];
  }
}

function createSaveStore<T>(storageKey: string, schema: z.ZodType<T>) {
  let memory: readonly T[] = [];
  let cachedRaw: string | null = null;
  let pendingWrite = false;
  const listeners = new Set<() => void>();

  function snapshot() {
    if (!pendingWrite) {
      try {
        const raw = sessionStorage.getItem(storageKey);
        if (raw !== cachedRaw) {
          memory = parseSaves(raw, schema);
          cachedRaw = raw;
        }
      } catch {
        // Storage is unavailable. Keep the last in-memory copy.
      }
    }
    return memory;
  }

  function write(entries: readonly T[]) {
    memory = entries.slice(-maxEntries);
    try {
      cachedRaw = JSON.stringify(memory);
      sessionStorage.setItem(storageKey, cachedRaw);
      pendingWrite = false;
    } catch {
      pendingWrite = true;
    }
    for (const listener of listeners) listener();
  }

  return {
    snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    add(value: T) {
      const entry = schema.safeParse(value);
      if (!entry.success) return;
      write([...snapshot(), entry.data]);
      return entry.data;
    },
    remove(entries: readonly T[]) {
      const current = snapshot();
      const kept = current.filter((entry) => !entries.includes(entry));
      if (kept.length !== current.length) write(kept);
    },
  };
}

const own = createSaveStore("recense:view-saves", ownSave);
export const pendingViewSaves = createSaveStore("recense:pending-view-saves:v1", pendingSave);

export function recordOwnViewSave(viewKey: string, from: number, to: number) {
  own.add({ viewKey, from, to });
}

export function resolveViewRevision(viewKey: string, revision: number) {
  const links = new Map<number, number>();
  const key = viewKey.toLowerCase();
  for (const save of own.snapshot()) {
    if (save.viewKey === key) links.set(save.from, save.to);
  }
  // Every recorded link advances. A gap belongs to a save this tab cannot vouch for.
  for (;;) {
    const next = links.get(revision);
    if (next === undefined) return revision;
    revision = next;
  }
}

export function resolvePendingViewSaves(
  records: readonly PendingViewSave[],
  views: readonly ItemView[],
  shown?: ItemView,
) {
  const settled: PendingViewSave[] = [];
  for (const save of records) {
    if (save.viewKey !== shown?.key) {
      if (!views.some((view) => view.key === save.viewKey)) settled.push(save);
      continue;
    }
    if (shown.revision === null || shown.revision <= save.from) continue;
    if (
      shown.revision === save.from + 1 &&
      hashKey([shown.definition]) === hashKey([save.definition]) &&
      resolveViewRevision(save.viewKey, save.from) === save.from
    ) {
      recordOwnViewSave(save.viewKey, save.from, shown.revision);
    }
    settled.push(save);
  }
  if (settled.length) pendingViewSaves.remove(settled);
}
