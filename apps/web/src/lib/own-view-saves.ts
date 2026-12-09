import { ItemQueryDefinition, type ItemView, SavedItemViewId } from "@recense/contract";
import { z } from "@recense/contract/browser";
import { hashKey } from "@tanstack/react-query";

const maxEntries = 50;
const saveBase = z.object({ viewKey: SavedItemViewId, from: z.int().positive() });
const ownSave = saveBase.extend({ to: z.int().positive() }).refine(({ from, to }) => to > from);
const sentSave = saveBase.extend({ definition: ItemQueryDefinition });

function parseSaves<T>(raw: string | null, schema: z.ZodType<T>): T[] {
  if (!raw) return [];
  try {
    const values: unknown = JSON.parse(raw);
    if (!Array.isArray(values)) return [];
    return values.flatMap<T>((value) => schema.safeParse(value).data ?? []).slice(-maxEntries);
  } catch {
    return [];
  }
}

function createSaveStore<T>(storageKey: string, schema: z.ZodType<T>) {
  let memory: T[] = [];
  let cachedRaw: string | null | undefined;
  let pendingWrite = false;
  let memoryOnly = false;

  function read() {
    if (!memoryOnly && !pendingWrite) {
      try {
        const raw = sessionStorage.getItem(storageKey);
        if (raw !== cachedRaw) {
          memory = parseSaves(raw, schema);
          cachedRaw = raw;
        }
      } catch {
        // Keep the last copy. If the first read failed, protect the unread records until reload.
        memoryOnly = cachedRaw === undefined;
      }
    }
    return memory;
  }

  function write(entries: T[]) {
    memory = entries.slice(-maxEntries);
    if (memoryOnly) return;
    try {
      cachedRaw = JSON.stringify(memory);
      sessionStorage.setItem(storageKey, cachedRaw);
      pendingWrite = false;
    } catch {
      pendingWrite = true;
    }
  }

  return {
    read,
    add(value: T) {
      const entry = schema.safeParse(value);
      if (!entry.success) return;
      write([...read(), entry.data]);
      return entry.data;
    },
    remove(matches: (entry: T) => boolean) {
      const entries = read();
      const kept = entries.filter((entry) => !matches(entry));
      if (kept.length !== entries.length) write(kept);
    },
  };
}

const own = createSaveStore("recense:view-saves", ownSave);
const sent = createSaveStore("recense:sent-view-saves:v1", sentSave);

export function recordOwnViewSave(viewKey: string, from: number, to: number) {
  own.add({ viewKey, from, to });
}

export function recordSentViewSave(viewKey: string, from: number, definition: ItemQueryDefinition) {
  const entry = sent.add({ viewKey, from, definition });
  return () => sent.remove((save) => save === entry);
}

export function resolveViewRevision(
  viewKey: string,
  revision: number,
  listed: Pick<ItemView, "revision" | "definition">,
) {
  const key = viewKey.toLowerCase();
  // A reload can lose the PATCH response. Only the matching next revision confirms that save.
  const to = listed.revision;
  if (to !== null) {
    const from = to - 1;
    const sentSaves = sent.read();
    const matched = sentSaves.some(
      (save) =>
        save.viewKey === key && save.from === from && hashKey([save.definition]) === hashKey([listed.definition]),
    );
    if (matched && !own.read().some((save) => save.viewKey === key && save.from === from)) {
      recordOwnViewSave(key, from, to);
    }
    sent.remove((save) => save.viewKey === key && save.from < to);
  }

  // Every recorded link advances. A gap belongs to a save this tab cannot vouch for.
  const links = new Map<number, number>();
  for (const save of own.read()) {
    if (save.viewKey === key) links.set(save.from, save.to);
  }
  for (;;) {
    const next = links.get(revision);
    if (next === undefined) return revision;
    revision = next;
  }
}
