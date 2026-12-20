import { ChangeLevel, CodePx, ProseSize, ReadingWidth, z } from "@recense/contract";
import { useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { applyAnchor, captureTextAnchor, findAnchor } from "./reading-position.ts";
import { captureReadingPosition, stopReadingRestore } from "./use-reading-position.ts";

export type { ChangeLevel };
export { ChangeLevel as changeLevelSchema };
export const changeLevelLabels = { full: "Full", quiet: "Quiet", off: "Off" } satisfies Record<ChangeLevel, string>;

export const layoutKey = "recense.layout.v1";
export const tabsDefaultKey = "recense.layout.tabs-default";
const paneChoice = z.enum(["split", "tabs"]);
export const layoutSchema = z.object({
  inboxWidth: z.number().min(220).max(520).catch(280),
  readingShare: z.number().min(0).max(1).catch(0.42),
  pane: z
    .object({ desktop: paneChoice.catch("tabs"), tablet: paneChoice.catch("tabs") })
    .catch({ desktop: "tabs", tablet: "tabs" }),
  readingWidth: ReadingWidth.catch("narrow"),
  changes: ChangeLevel.catch("full"),
  hideResolved: z.boolean().catch(false),
  diffStyle: z.enum(["split", "unified"]).catch("split"),
  fileOrder: z.enum(["topics", "path"]).catch("topics"),
  wrap: z.boolean().catch(false),
  notes: z.boolean().catch(true),
  // Diff topic headers: true shows the summary and blast radius. One choice per device class.
  details: z
    .object({ phone: z.boolean().catch(false), tablet: z.boolean().catch(true), desktop: z.boolean().catch(true) })
    .catch({ phone: false, tablet: true, desktop: true }),
  inboxCollapsed: z.boolean().catch(false),
  proseSize: ProseSize.catch(16),
  pdfPreviews: z.enum(["full", "light", "off"]).catch("full"),
  // Code in diffs inherits --type-code, currently 13px.
  codePx: CodePx.catch(13),
});
export type LayoutPreferences = z.infer<typeof layoutSchema>;
export type FileOrder = LayoutPreferences["fileOrder"];
export type { ReadingWidth };
export const readingMeasure = { comfortable: "1024px", wide: "1248px", narrow: "56ch" } as const;
type LayoutPatch = Partial<Omit<LayoutPreferences, "proseSize" | "codePx">> & {
  proseSize?: number;
  codePx?: number;
};
export const defaultLayout = layoutSchema.parse({});

type ReadingLayout = Pick<LayoutPreferences, "changes" | "proseSize" | "codePx" | "readingWidth">;
function readingLayout({ changes, proseSize, codePx, readingWidth }: ReadingLayout, previous?: ReadingLayout) {
  if (
    previous?.changes === changes &&
    previous.proseSize === proseSize &&
    previous.codePx === codePx &&
    previous.readingWidth === readingWidth
  )
    return previous;
  return { changes, proseSize, codePx, readingWidth };
}
const defaultReadingLayout = readingLayout(defaultLayout);

function parse(raw: string | null): LayoutPreferences {
  // A missing v1 record starts at Narrow. A present record uses its valid width or falls back to Comfortable.
  if (raw === null) return layoutSchema.parse({});
  try {
    const value = JSON.parse(raw);
    if (value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
      if (!ReadingWidth.safeParse(value.readingWidth).success) value.readingWidth = "comfortable";
      if (!CodePx.safeParse(value.codePx).success && [11, 12, 13, 14].includes(value.codeSize)) {
        // Legacy sizes use Martian Mono units; JetBrains Mono needs 1px more for the same visual size.
        value.codePx = value.codeSize + 1;
      }
    }
    return layoutSchema.parse(value);
  } catch {
    return layoutSchema.parse({ readingWidth: "comfortable" });
  }
}
function read(key: string): string | null | undefined {
  try {
    return localStorage.getItem(key);
  } catch {
    return undefined;
  }
}

export function createLayoutStore() {
  let saved = read(layoutKey);
  const tabsDefault = read(tabsDefaultKey);
  let snapshot: LayoutPreferences;
  if (saved == null) {
    const diffStyle = read("recense.diff.layout");
    const wrap = read("recense.diff.wrap");
    const inboxCollapsed = read("recense.inbox.collapsed");
    snapshot = layoutSchema.parse({
      diffStyle: diffStyle ?? undefined,
      wrap: wrap === "true",
      inboxCollapsed: inboxCollapsed === "true",
    });
  } else {
    snapshot = parse(saved);
  }
  const listeners = new Set<() => void>();
  // Full snapshot reads can see a storage write before its event. Publish changes, prose size,
  // code size and reading width together so reading surfaces reflow inside the position hold.
  let published = readingLayout(snapshot);
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const publish = (local: boolean) => {
    const next = readingLayout(snapshot, published);
    const update = () => {
      published = next;
      notify();
    };
    if (listeners.size && next !== published) holdReadingPosition(update, next.changes === published.changes, local);
    else update();
  };
  const persist = () => {
    try {
      // Older tabs still use 11–14 units; keep their visual size in the same atomic write.
      const raw = JSON.stringify({ ...snapshot, codeSize: snapshot.codePx - 1 });
      localStorage.setItem(layoutKey, raw);
      saved = raw;
    } catch {
      // Preferences still work in memory when storage is denied or full.
    }
  };
  // A separate marker keeps older tabs that strip unknown layout fields from repeating the move.
  if (saved != null && tabsDefault === null) {
    snapshot = { ...snapshot, pane: { ...snapshot.pane, desktop: "tabs" } };
    persist();
  }
  if (saved === null) persist();
  if (tabsDefault === null) {
    try {
      localStorage.setItem(tabsDefaultKey, "1");
    } catch {
      // Preferences still work in memory when storage is denied or full.
    }
  }
  const getSnapshot = () => {
    const raw = read(layoutKey);
    if (raw !== undefined && raw !== saved) {
      saved = raw;
      snapshot = parse(raw);
    }
    return snapshot;
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== layoutKey) return;
    try {
      if (event.storageArea && event.storageArea !== localStorage) return;
    } catch {
      return;
    }
    // A render may already have refreshed the cache before this event was delivered.
    getSnapshot();
    publish(false);
  };
  function subscribe(listener: () => void, refresh: boolean) {
    const first = listeners.size === 0;
    if (first) window.addEventListener("storage", onStorage);
    listeners.add(listener);
    // The first subscriber catches writes while disconnected. Full snapshots also
    // reconcile on each subscription to catch writes since their render-time storage read.
    if (first || refresh) {
      const previous = snapshot;
      getSnapshot();
      const previousReading = published;
      if (first) published = readingLayout(snapshot, published);
      if (previousReading !== published || previous !== snapshot) notify();
    }
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) window.removeEventListener("storage", onStorage);
    };
  }
  return {
    getSnapshot,
    getChangeLevel: () => (listeners.size ? published.changes : snapshot.changes),
    getReadingLayout() {
      if (!listeners.size) published = readingLayout(snapshot, published);
      return published;
    },
    subscribe: (listener: () => void) => subscribe(listener, true),
    subscribeReading: (listener: () => void) => subscribe(listener, false),
    update(patch: LayoutPatch) {
      const next = { ...getSnapshot(), ...patch };
      next.inboxWidth = Math.min(520, Math.max(220, next.inboxWidth));
      next.readingShare = Math.min(1, Math.max(0, next.readingShare));
      snapshot = layoutSchema.parse({
        ...next,
        proseSize: Math.round(Math.min(18, Math.max(15, next.proseSize))),
        codePx: Math.round(Math.min(15, Math.max(12, next.codePx))),
      });
      persist();
      publish(true);
    },
  };
}

export const layoutStore = createLayoutStore();
export function useLayoutPreferences() {
  return useSyncExternalStore(layoutStore.subscribe, layoutStore.getSnapshot, () => defaultLayout);
}

export function useChangeLevel() {
  return useSyncExternalStore(layoutStore.subscribeReading, layoutStore.getChangeLevel, () => defaultLayout.changes);
}

export function usePdfPreviewMode() {
  return useSyncExternalStore(
    layoutStore.subscribe,
    () => layoutStore.getSnapshot().pdfPreviews,
    () => defaultLayout.pdfPreviews,
  );
}

export function useReadingLayout() {
  return useSyncExternalStore(layoutStore.subscribeReading, layoutStore.getReadingLayout, () => defaultReadingLayout);
}

function holdReadingPosition(update: () => void, preferText: boolean, local: boolean) {
  const scroller = document.querySelector<HTMLElement>("[data-reading-scroll]");
  // Heading IDs inside prose can resemble app IDs. Anchor on the app's own leaf blocks or frame.
  // Use cards on a comments-only surface; an HTML frame's container can itself contain cards.
  const blocks = '[data-block-id][id^="block-"], .em-html-doc[id^="html-doc-"]';
  const selector = scroller?.querySelector(blocks) ? blocks : 'article[id^="thread-"]';
  const anchor = scroller && findAnchor(scroller, selector);
  if (!anchor || !scroller) {
    update();
    return;
  }
  const restoreText = preferText ? captureTextAnchor(scroller, anchor) : undefined;
  flushSync(update);
  if (restoreText?.() || applyAnchor(scroller, anchor, undefined, selector) !== undefined) {
    if (local) captureReadingPosition();
    else stopReadingRestore();
  }
}

export function setChangeLevel(changes: ChangeLevel) {
  if (changes === layoutStore.getSnapshot().changes) return;
  layoutStore.update({ changes });
}

export function setPdfPreviews(pdfPreviews: LayoutPreferences["pdfPreviews"]) {
  if (pdfPreviews === layoutStore.getSnapshot().pdfPreviews) return;
  layoutStore.update({ pdfPreviews });
}
