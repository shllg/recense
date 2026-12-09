import { SavedItemViewId } from "@recense/contract";
import { z } from "@recense/contract/browser";

const storageKey = "recense:view-saves";
const maxEntries = 50;
const ownSave = z
  .object({ viewKey: SavedItemViewId, from: z.int().positive(), to: z.int().positive() })
  .refine(({ from, to }) => to > from);
type OwnSave = z.infer<typeof ownSave>;

let memory: OwnSave[] = [];
let pendingWrite = false;

function parseSaves(raw: string | null): OwnSave[] {
  if (!raw) return [];
  try {
    const values: unknown = JSON.parse(raw);
    if (!Array.isArray(values)) return [];
    return values.flatMap((value) => ownSave.safeParse(value).data ?? []).slice(-maxEntries);
  } catch {
    return [];
  }
}

function readSaves() {
  if (!pendingWrite) {
    try {
      memory = parseSaves(sessionStorage.getItem(storageKey));
    } catch {
      // Storage is unavailable. Keep the last in-memory copy.
    }
  }
  return memory;
}

export function recordOwnViewSave(viewKey: string, from: number, to: number) {
  const entry = ownSave.safeParse({ viewKey, from, to });
  if (!entry.success) return;
  memory = [...readSaves(), entry.data].slice(-maxEntries);
  try {
    sessionStorage.setItem(storageKey, JSON.stringify(memory));
    pendingWrite = false;
  } catch {
    pendingWrite = true;
  }
}

export function resolveViewRevision(viewKey: string, revision: number) {
  const links = new Map<number, number>();
  const key = viewKey.toLowerCase();
  for (const save of readSaves()) {
    if (save.viewKey === key) links.set(save.from, save.to);
  }
  // Every recorded link advances. A gap belongs to a save this tab cannot vouch for.
  for (;;) {
    const next = links.get(revision);
    if (next === undefined) return revision;
    revision = next;
  }
}
