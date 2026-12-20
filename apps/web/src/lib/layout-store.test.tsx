import { act, cleanup, render, screen } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { mockTextRows } from "../test/text-rows.ts";
import {
  createLayoutStore,
  defaultLayout,
  layoutKey,
  layoutStore,
  type ReadingWidth,
  setChangeLevel,
  setPdfPreviews,
  tabsDefaultKey,
  useChangeLevel,
  usePdfPreviewMode,
  useReadingLayout,
} from "./layout-store.ts";

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test("defaults include independent pane choices and D.4's 13px code size", () => {
  expect(createLayoutStore().getSnapshot()).toEqual({
    inboxWidth: 280,
    readingShare: 0.42,
    pane: { desktop: "tabs", tablet: "tabs" },
    readingWidth: "narrow",
    changes: "full",
    hideResolved: false,
    diffStyle: "split",
    fileOrder: "topics",
    wrap: false,
    notes: true,
    details: { phone: false, tablet: true, desktop: true },
    inboxCollapsed: false,
    proseSize: 16,
    pdfPreviews: "full",
    codePx: 13,
  });
  expect(JSON.parse(localStorage.getItem(layoutKey) ?? "{}")).toMatchObject({ codePx: 13, codeSize: 12 });
  expect(createLayoutStore().getSnapshot().codePx).toBe(13);
});

function PdfPreviewMode() {
  return <output>{usePdfPreviewMode()}</output>;
}

test("PDF previews fall back to Full, persist on this device and follow other tabs", () => {
  localStorage.setItem(layoutKey, JSON.stringify({ pdfPreviews: "invalid", wrap: true }));
  render(<PdfPreviewMode />);
  const mode = screen.getByRole("status");
  expect(mode.textContent).toBe("full");
  act(() => setPdfPreviews("light"));
  expect(mode.textContent).toBe("light");
  expect(createLayoutStore().getSnapshot()).toMatchObject({ pdfPreviews: "light", wrap: true });
  act(() => {
    localStorage.setItem(layoutKey, JSON.stringify({ pdfPreviews: "off" }));
    window.dispatchEvent(new StorageEvent("storage", { key: layoutKey, storageArea: localStorage }));
  });
  expect(mode.textContent).toBe("off");
});

test("the change level persists independently of the other layout choices", () => {
  const store = createLayoutStore();
  store.update({ changes: "quiet", wrap: true });
  expect(createLayoutStore().getSnapshot()).toMatchObject({ changes: "quiet", wrap: true });
  localStorage.setItem(layoutKey, JSON.stringify({ changes: "invalid", wrap: true }));
  expect(createLayoutStore().getSnapshot()).toMatchObject({ changes: "full", wrap: true });
});

function ChangeLevelReader({ onRender }: { onRender: () => void }) {
  const level = useChangeLevel();
  onRender();
  return (
    <div data-reading-scroll>
      <div id="block-seed" data-block-id="seed">
        {level}
      </div>
    </div>
  );
}

function Level() {
  return <output>{useChangeLevel()}</output>;
}

test.each([1, 64])(
  "%i level subscribers share storage reads on mount, local update and cross-tab notification",
  (count) => {
    localStorage.setItem(layoutKey, JSON.stringify({ changes: "off" }));
    const getItem = vi.spyOn(localStorage, "getItem");
    const ids = Array.from({ length: count }, (_, index) => `block-${index}`);
    render(ids.map((id) => <Level key={id} />));
    expect(screen.getAllByText("off")).toHaveLength(count);
    expect(getItem).toHaveBeenCalledTimes(1);
    getItem.mockClear();
    act(() => setChangeLevel("quiet"));
    expect(screen.getAllByText("quiet")).toHaveLength(count);
    expect(getItem.mock.calls.length).toBeLessThanOrEqual(2);
    getItem.mockClear();
    act(() => {
      localStorage.removeItem(layoutKey);
      window.dispatchEvent(new StorageEvent("storage", { key: layoutKey, storageArea: localStorage }));
    });
    expect(screen.getAllByText("full")).toHaveLength(count);
    expect(getItem).toHaveBeenCalledTimes(1);
  },
);

test.each(["local", "storage", "storage after a snapshot read"])(
  "%s change levels keep the subscriber's reading anchor",
  (source) => {
    const rendered = vi.fn();
    const view = render(<ChangeLevelReader onRender={rendered} />);
    const block = screen.getByText("full");
    const pane = block.parentElement as HTMLElement;
    pane.scrollTop = 180;
    vi.spyOn(block, "getBoundingClientRect").mockImplementation(() => {
      // In-flow labels above this paragraph occupy 40px in Full.
      return new DOMRect(0, (block.textContent === "full" ? 160 : 120) - pane.scrollTop, 200, 50);
    });
    rendered.mockClear();
    act(() => layoutStore.update({ wrap: true }));
    expect(rendered).not.toHaveBeenCalled();
    for (const level of ["quiet", "off", "full"] as const) {
      act(() => {
        if (source === "local") setChangeLevel(level);
        else {
          localStorage.setItem(layoutKey, JSON.stringify({ ...layoutStore.getSnapshot(), changes: level }));
          if (source === "storage after a snapshot read") {
            expect(layoutStore.getSnapshot().changes).toBe(level);
            // A full-layout consumer can subscribe between its render and the storage event.
            const unsubscribe = layoutStore.subscribe(() => {});
            expect(layoutStore.getChangeLevel()).toBe(block.textContent);
            unsubscribe();
          }
          window.dispatchEvent(new StorageEvent("storage", { key: layoutKey, storageArea: localStorage }));
        }
      });
      expect(view.getByText(level)).toBe(block);
      expect(Math.abs(block.getBoundingClientRect().top + 20)).toBeLessThanOrEqual(1);
    }
  },
);

type ReadingField = "proseSize" | "codePx" | "readingWidth";
function ReadingLayoutReader({ field, onRender }: { field: ReadingField; onRender?: () => void }) {
  const layout = useReadingLayout();
  onRender?.();
  return (
    <div data-reading-scroll>
      <div id="block-seed" data-block-id="seed">
        {layout[field]}
      </div>
    </div>
  );
}

describe.each(["local", "storage", "storage after a snapshot read"])("%s layout changes", (source) => {
  test.each([
    ["proseSize", 18],
    ["codePx", 15],
    ["readingWidth", "wide"],
  ] as const)("%s keeps the subscriber's reading anchor", (field, value) => {
    render(<ReadingLayoutReader field={field} />);
    const previous = layoutStore.getReadingLayout();
    const block = screen.getByText(String(previous[field]));
    const pane = block.parentElement as HTMLElement;
    pane.scrollTop = 180;
    vi.spyOn(block, "getBoundingClientRect").mockImplementation(() => {
      const offset = block.textContent === String(value) ? 220 : 160;
      return new DOMRect(0, offset - pane.scrollTop, 200, 50);
    });
    const patch = { [field]: value };
    act(() => {
      if (source === "local") layoutStore.update(patch);
      else {
        localStorage.setItem(layoutKey, JSON.stringify({ ...layoutStore.getSnapshot(), ...patch }));
        if (source === "storage after a snapshot read") {
          expect(layoutStore.getSnapshot()[field]).toBe(value);
          const unsubscribe = layoutStore.subscribe(() => {});
          try {
            expect(layoutStore.getReadingLayout()).toBe(previous);
            expect(block.textContent).toBe(String(defaultLayout[field]));
          } finally {
            unsubscribe();
          }
        }
        window.dispatchEvent(new StorageEvent("storage", { key: layoutKey, storageArea: localStorage }));
      }
    });
    expect(screen.getByText(String(value))).toBe(block);
    expect(block.getBoundingClientRect().top).toBe(-20);
  });
});

test("a size change emits the capture event only after a block hold", () => {
  render(<ReadingLayoutReader field="proseSize" />);
  const block = screen.getByText("16");
  const pane = block.parentElement as HTMLElement;
  const captures: number[] = [];
  pane.addEventListener("recense:capture-reading-position", () => captures.push(pane.scrollTop));
  vi.spyOn(block, "getBoundingClientRect").mockImplementation(() => {
    const top = block.textContent === "18" ? 60 : 40;
    return new DOMRect(0, top - pane.scrollTop, 200, 100);
  });
  act(() => layoutStore.update({ proseSize: 18 }));
  expect(captures).toEqual([]);
  pane.scrollTop = 80;
  act(() => layoutStore.update({ proseSize: 16 }));
  expect(captures).toEqual([60]);
});

test.each([
  { name: "prose size", patch: { proseSize: 18 }, textHold: true },
  { name: "code size", patch: { codePx: 15 }, textHold: true },
  { name: "reading width", patch: { readingWidth: "wide" }, textHold: true },
  { name: "unmeasurable text", patch: { proseSize: 18 }, textHold: false },
  { name: "Changes level switch", patch: { changes: "off", proseSize: 18 }, textHold: false },
] as const)("uneven reflow inside a blockquote uses the expected anchor for $name", ({ name, patch, textHold }) => {
  const { container } = render(
    <div data-reading-scroll>
      <blockquote id="block-quote" data-block-id="quote">
        <p>First paragraph wraps.</p>
        <p>Second paragraph stays short.</p>
        <aside data-reading-thread-popover>Thread</aside>
      </blockquote>
    </div>,
  );
  const block = container.querySelector("blockquote");
  const pane = block?.parentElement;
  const text = screen.getByText("Second paragraph stays short.").firstChild;
  if (!block || !pane || !text) throw new Error("Missing blockquote fixture");
  const store = createLayoutStore();
  // The first paragraph gains 120px during the update. The second keeps its 152px height.
  let firstHeight = 88;
  const unsubscribe = store.subscribe(() => {
    firstHeight = 208;
  });
  const gap = name === "reading width" ? 8 : 0;
  const start = firstHeight - gap;
  pane.scrollTop = start;
  vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(new DOMRect(40, 100, 200, 400));
  vi.spyOn(block, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(40, 100 - pane.scrollTop, 200, firstHeight + 152),
  );
  const textTop = () => block.getBoundingClientRect().top + firstHeight;
  mockTextRows((node) => {
    if (name === "unmeasurable text") return [];
    return [{ start: 0, top: node === text ? textTop() : block.getBoundingClientRect().top }];
  });
  try {
    act(() => store.update(patch));
    if (textHold) expect(textTop()).toBe(100 + gap);
    else {
      if (name === "Changes level switch") expect(Range.prototype.getClientRects).not.toHaveBeenCalled();
      expect(pane.scrollTop).toBe(start * 1.5);
      expect(textTop()).toBeGreaterThan(100 + gap);
    }
  } finally {
    unsubscribe();
  }
});

test("an unrelated update preserves the reading layout and skips its subscribers' renders", () => {
  const rendered = vi.fn();
  render(<ReadingLayoutReader field="proseSize" onRender={rendered} />);
  const previous = layoutStore.getReadingLayout();
  rendered.mockClear();
  act(() => layoutStore.update({ wrap: true }));
  expect(layoutStore.getReadingLayout()).toBe(previous);
  expect(rendered).not.toHaveBeenCalled();
});

test("a disconnected reading layout follows the snapshot and reconciles on first subscription", () => {
  const store = createLayoutStore();
  localStorage.setItem(layoutKey, JSON.stringify({ ...defaultLayout, proseSize: 17 }));
  store.getSnapshot();
  const layout = store.getReadingLayout();
  expect(layout.proseSize).toBe(17);
  expect(store.getReadingLayout()).toBe(layout);

  localStorage.setItem(layoutKey, JSON.stringify({ ...defaultLayout, proseSize: 18 }));
  store.getSnapshot();
  const listener = vi.fn();
  const unsubscribe = store.subscribeReading(listener);
  try {
    expect(listener).toHaveBeenCalledOnce();
    expect(store.getReadingLayout().proseSize).toBe(18);
  } finally {
    unsubscribe();
  }
});

test("empty storage starts at Narrow, persists it and returns to Narrow after removal", () => {
  const store = createLayoutStore();
  expect(store.getSnapshot().readingWidth).toBe("narrow");
  expect(JSON.parse(localStorage.getItem(layoutKey) ?? "{}").readingWidth).toBe("narrow");
  expect(createLayoutStore().getSnapshot().readingWidth).toBe("narrow");
  store.update({ readingWidth: "wide" });
  localStorage.removeItem(layoutKey);
  expect(store.getSnapshot().readingWidth).toBe("narrow");
});

test.each(
  ["comfortable", "wide", "narrow"].flatMap((readingWidth) =>
    [false, true].map((marker) => ({ readingWidth, marker })),
  ),
)(
  "a saved $readingWidth width survives reloads and unrelated updates with Tabs marker=$marker",
  ({ readingWidth, marker }) => {
    if (marker) localStorage.setItem(tabsDefaultKey, "1");
    localStorage.setItem(layoutKey, JSON.stringify({ ...defaultLayout, readingWidth, codeSize: 12 }));
    const store = createLayoutStore();
    expect(store.getSnapshot().readingWidth).toBe(readingWidth);
    expect(createLayoutStore().getSnapshot().readingWidth).toBe(readingWidth);
    store.update({ wrap: true });
    expect(JSON.parse(localStorage.getItem(layoutKey) ?? "{}")).toMatchObject({ readingWidth, wrap: true });
  },
);

test.each([{}, { readingWidth: "invalid" }])("a saved layout without a valid width uses Comfortable: %j", (record) => {
  localStorage.setItem(layoutKey, JSON.stringify(record));
  expect(createLayoutStore().getSnapshot().readingWidth).toBe("comfortable");
});

describe.each([
  ["recense.diff.layout", "unified"],
  ["recense.diff.wrap", "true"],
  ["recense.inbox.collapsed", "true"],
])("with legacy %s set", (key, value) => {
  beforeEach(() => localStorage.setItem(key, value));

  test("a browser without a v1 record starts at Narrow", () => {
    expect(createLayoutStore().getSnapshot().readingWidth).toBe("narrow");
  });

  test("an open store agrees with a fresh store and persists that width on a wrap update", () => {
    const store = createLayoutStore();
    const unsubscribe = store.subscribe(() => {});
    function checkWidth(expected: ReadingWidth, restoreStorage?: () => void) {
      const openWidth = store.getSnapshot().readingWidth;
      const freshWidth = createLayoutStore().getSnapshot().readingWidth;
      expect(openWidth).toBe(freshWidth);
      expect(openWidth).toBe(expected);
      restoreStorage?.();
      store.update({ wrap: true });
      expect(JSON.parse(localStorage.getItem(layoutKey) ?? "{}")).toMatchObject({
        readingWidth: openWidth,
        wrap: true,
      });
    }

    try {
      for (const raw of ["{}", '{"readingWidth":"invalid"}', "{"]) {
        localStorage.setItem(layoutKey, raw);
        checkWidth("comfortable");
      }
      for (const readingWidth of ["narrow", "comfortable", "wide"] as const) {
        localStorage.setItem(layoutKey, JSON.stringify({ readingWidth }));
        checkWidth(readingWidth);
      }
      localStorage.removeItem(layoutKey);
      checkWidth("narrow", () => localStorage.removeItem(layoutKey));

      localStorage.removeItem(layoutKey);
      store.getSnapshot();
      localStorage.clear();
      checkWidth("narrow", () => localStorage.clear());
    } finally {
      unsubscribe();
    }
  });
});

test.each([11, 12, 13, 14])("legacy code size %s derives pixels without writing or losing preferences", (codeSize) => {
  localStorage.setItem(tabsDefaultKey, "1");
  localStorage.setItem(layoutKey, JSON.stringify({ codeSize, proseSize: 18, wrap: true }));
  const write = vi.spyOn(localStorage, "setItem");
  const store = createLayoutStore();
  expect(store.getSnapshot()).toMatchObject({ codePx: codeSize + 1, proseSize: 18, wrap: true });
  expect(store.getSnapshot()).not.toHaveProperty("codeSize");
  expect(createLayoutStore().getSnapshot().codePx).toBe(codeSize + 1);
  expect(createLayoutStore().getSnapshot().codePx).toBe(codeSize + 1);
  expect(write).not.toHaveBeenCalled();
});

test.each([{ codePx: 15, codeSize: 14 }, { codePx: 12 }, { codePx: 12, codeSize: 14 }])(
  "valid pixels take precedence in %j",
  (record) => {
    localStorage.setItem(tabsDefaultKey, "1");
    localStorage.setItem(layoutKey, JSON.stringify(record));
    const write = vi.spyOn(localStorage, "setItem");
    const snapshot = createLayoutStore().getSnapshot();
    expect(snapshot.codePx).toBe(record.codePx);
    expect(snapshot).not.toHaveProperty("codeSize");
    expect(write).not.toHaveBeenCalled();
  },
);

test.each([undefined, null, "12", 12.5, 100])("invalid pixels %s derive from a valid legacy size", (codePx) => {
  localStorage.setItem(layoutKey, JSON.stringify({ codePx, codeSize: 13 }));
  expect(createLayoutStore().getSnapshot().codePx).toBe(14);
});

test.each([undefined, null, "12", 12.5, 100])("invalid pixels %s without a legacy size use 13px", (codePx) => {
  localStorage.setItem(layoutKey, JSON.stringify({ codePx }));
  expect(createLayoutStore().getSnapshot().codePx).toBe(13);
});

test.each([undefined, null, "12", 12.5, 15, 100])(
  "a missing or invalid legacy size %s keeps the fallback across the Tabs migration",
  (codeSize) => {
    localStorage.setItem(layoutKey, JSON.stringify({ codeSize, pane: { desktop: "split", tablet: "split" } }));
    expect(createLayoutStore().getSnapshot()).toMatchObject({ codePx: 13, pane: { desktop: "tabs" } });
    expect(JSON.parse(localStorage.getItem(layoutKey) ?? "{}")).toMatchObject({ codePx: 13, codeSize: 12 });
    expect(createLayoutStore().getSnapshot().codePx).toBe(13);
  },
);

test.each([false, true])("legacy size never drifts across three stores with writes denied=%s", (denied) => {
  localStorage.setItem(layoutKey, JSON.stringify({ codeSize: 12 }));
  if (denied) {
    const storage = localStorage;
    vi.stubGlobal("localStorage", {
      getItem: storage.getItem.bind(storage),
      setItem() {
        throw Error("Full");
      },
    });
  }
  for (let load = 0; load < 3; load++) {
    const store = createLayoutStore();
    expect(store.getSnapshot().codePx).toBe(13);
    expect(store.getSnapshot()).not.toHaveProperty("codeSize");
  }
});

test("denied writes keep pixel updates in memory", () => {
  localStorage.setItem(layoutKey, JSON.stringify({ codeSize: 12 }));
  const storage = localStorage;
  vi.stubGlobal("localStorage", {
    getItem: storage.getItem.bind(storage),
    setItem() {
      throw Error("Full");
    },
  });
  const store = createLayoutStore();
  expect(store.getSnapshot().codePx).toBe(13);
  store.update({ codePx: 15 });
  expect(store.getSnapshot().codePx).toBe(15);
});

test("pixel updates persist both units in one write and keep the legacy field out of memory", () => {
  const store = createLayoutStore();
  const write = vi.spyOn(localStorage, "setItem");
  store.update({ codePx: 15 });
  expect(write).toHaveBeenCalledOnce();
  expect(JSON.parse(localStorage.getItem(layoutKey) ?? "{}")).toEqual({ ...store.getSnapshot(), codeSize: 14 });
  expect(store.getSnapshot().codePx).toBe(15);
  expect(store.getSnapshot()).not.toHaveProperty("codeSize");
  expect(createLayoutStore().getSnapshot()).toEqual(store.getSnapshot());
});

test("an older tab's storage event derives pixels from its legacy size", () => {
  const store = createLayoutStore();
  store.update({ codePx: 15 });
  const changed = vi.fn();
  const unsubscribe = store.subscribe(changed);
  try {
    const newValue = JSON.stringify({ codeSize: 12 });
    localStorage.setItem(layoutKey, newValue);
    const write = vi.spyOn(localStorage, "setItem");
    window.dispatchEvent(new StorageEvent("storage", { key: layoutKey, newValue, storageArea: localStorage }));
    expect(changed).toHaveBeenCalledOnce();
    expect(store.getSnapshot().codePx).toBe(13);
    expect(store.getSnapshot()).not.toHaveProperty("codeSize");
    expect(write).not.toHaveBeenCalled();
  } finally {
    unsubscribe();
  }
});

test("details fall back per device class and keep valid choices", () => {
  localStorage.setItem(layoutKey, JSON.stringify({ details: { phone: true, tablet: "no", desktop: false } }));
  expect(createLayoutStore().getSnapshot().details).toEqual({ phone: true, tablet: true, desktop: false });
  localStorage.setItem(layoutKey, JSON.stringify({ details: "x" }));
  expect(createLayoutStore().getSnapshot().details).toEqual(defaultLayout.details);
});
test("invalid fields fall back independently, including each device choice", () => {
  localStorage.setItem(
    layoutKey,
    JSON.stringify({
      inboxWidth: 521,
      readingShare: 0.6,
      pane: { desktop: "invalid", tablet: "split" },
      readingWidth: "invalid",
      hideResolved: "true",
      diffStyle: "unified",
      fileOrder: "invalid",
      wrap: "true",
      notes: "false",
      inboxCollapsed: true,
      proseSize: 999,
      codePx: 14,
    }),
  );
  expect(createLayoutStore().getSnapshot()).toEqual({
    ...defaultLayout,
    readingShare: 0.6,
    pane: { desktop: "tabs", tablet: "split" },
    readingWidth: "comfortable",
    diffStyle: "unified",
    inboxCollapsed: true,
    codePx: 14,
  });
});
test("file order persists across stores and follows other tabs' updates", () => {
  const store = createLayoutStore();
  store.update({ fileOrder: "path" });
  expect(JSON.parse(localStorage.getItem(layoutKey) ?? "{}").fileOrder).toBe("path");
  expect(createLayoutStore().getSnapshot().fileOrder).toBe("path");
  const changed = vi.fn();
  const unsubscribe = store.subscribe(changed);
  try {
    const newValue = JSON.stringify({ ...store.getSnapshot(), fileOrder: "topics" });
    localStorage.setItem(layoutKey, newValue);
    window.dispatchEvent(new StorageEvent("storage", { key: layoutKey, newValue, storageArea: localStorage }));
    expect(changed).toHaveBeenCalledOnce();
    expect(store.getSnapshot().fileOrder).toBe("topics");
  } finally {
    unsubscribe();
  }
});
test.each([
  '{"reading":"focus"}',
  '{"reading":"focus","compact":false}',
  '{"reading":"focus","compact":null}',
  '{"reading":"standard"}',
  '{"reading":"standard","compact":true}',
] as const)("obsolete reading and compact preferences are stripped from %s, keeping Comfortable", (raw) => {
  localStorage.setItem(layoutKey, raw);
  const store = createLayoutStore();
  expect(store.getSnapshot()).toEqual({ ...defaultLayout, readingWidth: "comfortable" });
  expect(store.getSnapshot()).not.toHaveProperty("reading");
  store.update({ wrap: true });
  const saved = JSON.parse(localStorage.getItem(layoutKey) ?? "{}");
  expect(saved).toMatchObject({ wrap: true });
  expect(saved).not.toHaveProperty("reading");
  expect(saved).not.toHaveProperty("compact");
  expect(saved).toEqual({ ...createLayoutStore().getSnapshot(), codeSize: 12 });
});

test.each([undefined, "wide"] as const)(
  "without a marker, desktop moves to Tabs once with readingWidth=%s and keeps other choices",
  (readingWidth) => {
    localStorage.setItem(
      layoutKey,
      JSON.stringify({ pane: { desktop: "split", tablet: "split" }, proseSize: 18, readingWidth }),
    );
    const write = vi.spyOn(localStorage, "setItem");
    const store = createLayoutStore();
    expect(write).toHaveBeenCalledTimes(2);
    expect(write).toHaveBeenCalledWith(tabsDefaultKey, "1");
    expect(localStorage.getItem(tabsDefaultKey)).toBe("1");
    expect(store.getSnapshot()).toEqual({
      ...defaultLayout,
      pane: { desktop: "tabs", tablet: "split" },
      readingWidth: readingWidth ?? "comfortable",
      proseSize: 18,
    });
    expect(JSON.parse(localStorage.getItem(layoutKey) ?? "{}")).toEqual({ ...store.getSnapshot(), codeSize: 12 });
    write.mockClear();
    store.getSnapshot();
    createLayoutStore();
    expect(write).not.toHaveBeenCalled();
    store.update({ pane: { desktop: "split", tablet: "split" } });
    expect(createLayoutStore().getSnapshot().pane.desktop).toBe("split");
  },
);

test("the marker preserves a chosen desktop Split even without a stored reading width", () => {
  localStorage.setItem(tabsDefaultKey, "1");
  localStorage.setItem(layoutKey, JSON.stringify({ pane: { desktop: "split", tablet: "tabs" } }));
  const write = vi.spyOn(localStorage, "setItem");
  expect(createLayoutStore().getSnapshot()).toMatchObject({ pane: { desktop: "split" }, readingWidth: "comfortable" });
  expect(write).not.toHaveBeenCalled();
});

test("a fresh browser records the Tabs default and a later Split choice survives store creation", () => {
  const store = createLayoutStore();
  expect(store.getSnapshot().pane).toEqual({ desktop: "tabs", tablet: "tabs" });
  expect(localStorage.getItem(tabsDefaultKey)).toBe("1");
  expect(JSON.parse(localStorage.getItem(layoutKey) ?? "{}")).toEqual({ ...store.getSnapshot(), codeSize: 12 });
  store.update({ pane: { desktop: "split", tablet: "tabs" } });
  expect(createLayoutStore().getSnapshot().pane.desktop).toBe("split");
});

test.each(["snapshot", "storage event"])("an older client's write preserves Split through a %s", (refresh) => {
  localStorage.setItem(layoutKey, JSON.stringify({ pane: { desktop: "split", tablet: "split" } }));
  const store = createLayoutStore();
  expect(store.getSnapshot().pane.desktop).toBe("tabs");
  store.update({ pane: { desktop: "split", tablet: "split" } });
  const changed = vi.fn();
  const unsubscribe = store.subscribe(changed);
  const newValue = JSON.stringify({ pane: { desktop: "split", tablet: "split" }, proseSize: 18 });
  localStorage.setItem(layoutKey, newValue);
  const write = vi.spyOn(localStorage, "setItem");
  try {
    if (refresh === "storage event") {
      window.dispatchEvent(new StorageEvent("storage", { key: layoutKey, newValue, storageArea: localStorage }));
      expect(changed).toHaveBeenCalledOnce();
    }
    expect(store.getSnapshot()).toMatchObject({ pane: { desktop: "split", tablet: "split" }, proseSize: 18 });
    expect(createLayoutStore().getSnapshot().pane.desktop).toBe("split");
    expect(write).not.toHaveBeenCalled();
  } finally {
    unsubscribe();
  }
});

test("denied storage reads neither throw nor record the pane move", () => {
  const write = vi.fn();
  vi.stubGlobal("localStorage", {
    getItem() {
      throw Error("Denied");
    },
    setItem: write,
  });
  expect(createLayoutStore().getSnapshot()).toEqual(defaultLayout);
  expect(write).not.toHaveBeenCalled();
});

test("an unreadable marker leaves a saved Split alone", () => {
  localStorage.setItem(layoutKey, JSON.stringify({ pane: { desktop: "split", tablet: "split" } }));
  const storage = localStorage;
  const write = vi.fn(storage.setItem.bind(storage));
  vi.stubGlobal("localStorage", {
    getItem(key: string) {
      if (key === tabsDefaultKey) throw Error("Denied");
      return storage.getItem(key);
    },
    setItem: write,
  });
  expect(createLayoutStore().getSnapshot().pane).toEqual({ desktop: "split", tablet: "split" });
  expect(write).not.toHaveBeenCalled();
});

test("obsolete Contents is stripped from preferences", () => {
  localStorage.setItem(layoutKey, '{"contents":true}');
  expect(createLayoutStore().getSnapshot()).not.toHaveProperty("contents");
  expect(JSON.parse(localStorage.getItem(layoutKey) ?? "{}")).not.toHaveProperty("contents");
});

test.each(["{", "null", "[]", '"text"'])("bad root %s uses defaults with Comfortable reading width", (raw) => {
  localStorage.setItem(layoutKey, raw);
  expect(createLayoutStore().getSnapshot()).toEqual({ ...defaultLayout, readingWidth: "comfortable" });
});
test("migration reads all three old keys only when v1 is missing and leaves them intact", () => {
  localStorage.setItem("recense.diff.layout", "unified");
  localStorage.setItem("recense.diff.wrap", "true");
  localStorage.setItem("recense.inbox.collapsed", "true");
  const store = createLayoutStore();
  expect(store.getSnapshot()).toMatchObject({ diffStyle: "unified", wrap: true, inboxCollapsed: true });
  expect(JSON.parse(localStorage.getItem(layoutKey) ?? "{}")).toEqual({ ...store.getSnapshot(), codeSize: 12 });
  store.update({ diffStyle: "split", wrap: false, inboxCollapsed: false });
  expect(createLayoutStore().getSnapshot()).toMatchObject({ diffStyle: "split", wrap: false, inboxCollapsed: false });
  expect(localStorage.getItem("recense.diff.layout")).toBe("unified");
  expect(localStorage.getItem("recense.diff.wrap")).toBe("true");
  expect(localStorage.getItem("recense.inbox.collapsed")).toBe("true");
});
test.each(["read", "write", "both"])("denied %s keeps preferences in memory", (denied) => {
  const storage = localStorage;
  vi.stubGlobal("localStorage", {
    getItem(key: string) {
      if (denied !== "write") throw Error("Denied");
      return storage.getItem(key);
    },
    setItem(key: string, value: string) {
      if (denied !== "read") throw Error("Full");
      storage.setItem(key, value);
    },
  });
  const store = createLayoutStore();
  expect(store.getSnapshot().codePx).toBe(13);
  store.update({ proseSize: 18, inboxWidth: 400 });
  expect(store.getSnapshot()).toMatchObject({ proseSize: 18, inboxWidth: 400 });
  expect(store.getSnapshot()).toBe(store.getSnapshot());
});
function Read({ store }: { store: ReturnType<typeof createLayoutStore> }) {
  const value = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return <output>{value.proseSize}</output>;
}
test("React subscribers receive other tabs' updates and storage clears", () => {
  const store = createLayoutStore();
  render(<Read store={store} />);
  expect(screen.getByRole("status").textContent).toBe("16");
  act(() => {
    const newValue = JSON.stringify({ ...defaultLayout, proseSize: 18 });
    localStorage.setItem(layoutKey, newValue);
    expect(store.getSnapshot().proseSize).toBe(18);
    window.dispatchEvent(new StorageEvent("storage", { key: layoutKey, newValue, storageArea: localStorage }));
  });
  expect(screen.getByRole("status").textContent).toBe("18");
  act(() => {
    sessionStorage.setItem(layoutKey, "{}");
    window.dispatchEvent(new StorageEvent("storage", { key: layoutKey, newValue: "{}", storageArea: sessionStorage }));
  });
  expect(screen.getByRole("status").textContent).toBe("18");
  act(() => {
    localStorage.clear();
    window.dispatchEvent(new StorageEvent("storage", { key: null, storageArea: localStorage }));
  });
  expect(screen.getByRole("status").textContent).toBe("16");
});

test("migration writes during store creation, never during snapshot reads", () => {
  localStorage.setItem("recense.diff.wrap", "true");
  const write = vi.spyOn(localStorage, "setItem");
  const store = createLayoutStore();
  expect(write).toHaveBeenCalledTimes(2);
  expect(write).toHaveBeenCalledWith(tabsDefaultKey, "1");
  write.mockClear();
  const initial = store.getSnapshot();
  expect(initial.wrap).toBe(true);
  expect(store.getSnapshot()).toBe(initial);
  localStorage.removeItem(layoutKey);
  const cleared = store.getSnapshot();
  expect(cleared.wrap).toBe(false);
  expect(store.getSnapshot()).toBe(cleared);
  expect(write).not.toHaveBeenCalled();
});

test("subscribe reconciles a write after the first snapshot and unrelated updates preserve it", () => {
  const store = createLayoutStore();
  const first = store.getSnapshot();
  localStorage.setItem(layoutKey, JSON.stringify({ ...first, proseSize: 18 }));
  const snapshots: (typeof first)[] = [];
  const unsubscribe = store.subscribe(() => snapshots.push(store.getSnapshot()));
  expect(snapshots).toHaveLength(1);
  expect(snapshots[0]?.proseSize).toBe(18);
  expect(store.getSnapshot()).toBe(snapshots[0]);
  store.update({ wrap: true });
  expect(store.getSnapshot()).toMatchObject({ proseSize: 18, wrap: true });
  expect(JSON.parse(localStorage.getItem(layoutKey) ?? "{}")).toMatchObject({ proseSize: 18, wrap: true });
  unsubscribe();
});

test("snapshot reads catch cross-tab writes before events without changing identity for unchanged storage", () => {
  const store = createLayoutStore();
  const unsubscribe = store.subscribe(() => {});
  const first = store.getSnapshot();
  expect(store.getSnapshot()).toBe(first);
  localStorage.setItem(layoutKey, JSON.stringify({ ...first, codePx: 14 }));
  const next = store.getSnapshot();
  expect(next.codePx).toBe(14);
  expect(next).not.toBe(first);
  expect(store.getSnapshot()).toBe(next);
  store.update({ inboxCollapsed: true });
  expect(store.getSnapshot()).toMatchObject({ codePx: 14, inboxCollapsed: true });
  unsubscribe();
});

test("local numeric updates clamp to their ranges instead of restoring defaults", () => {
  const store = createLayoutStore();
  store.update({ inboxWidth: 999, readingShare: -1, proseSize: 25, codePx: 1 });
  expect(store.getSnapshot()).toMatchObject({ inboxWidth: 520, readingShare: 0, proseSize: 18, codePx: 12 });
  store.update({ inboxWidth: 1, readingShare: 2, proseSize: 3, codePx: 99 });
  expect(store.getSnapshot()).toMatchObject({ inboxWidth: 220, readingShare: 1, proseSize: 15, codePx: 15 });
});
