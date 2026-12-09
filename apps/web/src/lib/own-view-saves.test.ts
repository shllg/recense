import { afterEach, beforeEach, expect, test, vi } from "vitest";

const viewKey = "77777777-7777-4777-8777-000000000001";
const otherView = "77777777-7777-4777-8777-000000000002";
const storageKey = "recense:view-saves";
const sentKey = "recense:sent-view-saves:v1";
const definition = { version: 1, limit: null, sort: "updated" } as const;
const listed = { revision: 3, definition };

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("sessionStorage", new Storage());
});
afterEach(() => vi.unstubAllGlobals());

function failNextStorageRead() {
  vi.spyOn(sessionStorage, "getItem").mockImplementationOnce(() => {
    throw new Error("Storage unavailable");
  });
}

test("a failed first read keeps new sent saves in memory and preserves stored sent saves across reload", async () => {
  const stored = JSON.stringify([{ viewKey: otherView, from: 2, definition }]);
  sessionStorage.setItem(sentKey, stored);
  const { recordSentViewSave, resolveViewRevision } = await import("./own-view-saves.ts");
  failNextStorageRead();
  recordSentViewSave(viewKey, 2, definition);
  expect(sessionStorage.getItem(sentKey)).toBe(stored);
  expect(resolveViewRevision(viewKey, 2, listed)).toBe(3);

  vi.resetModules();
  const reloaded = await import("./own-view-saves.ts");
  expect(reloaded.resolveViewRevision(otherView, 2, listed)).toBe(3);
});

test("a failed first read keeps new own saves in memory and preserves stored links across reload", async () => {
  const stored = JSON.stringify([{ viewKey: otherView, from: 1, to: 2 }]);
  sessionStorage.setItem(storageKey, stored);
  const { recordOwnViewSave, resolveViewRevision } = await import("./own-view-saves.ts");
  failNextStorageRead();
  recordOwnViewSave(viewKey, 2, 3);
  expect(sessionStorage.getItem(storageKey)).toBe(stored);
  expect(resolveViewRevision(viewKey, 2, listed)).toBe(3);

  vi.resetModules();
  const reloaded = await import("./own-view-saves.ts");
  expect(reloaded.resolveViewRevision(otherView, 1, listed)).toBe(2);
});

test("the newest 50 own saves survive a reload", async () => {
  const { recordOwnViewSave } = await import("./own-view-saves.ts");
  for (let from = 1; from <= 51; from++) recordOwnViewSave(viewKey, from, from + 1);
  expect(JSON.parse(sessionStorage.getItem(storageKey) ?? "null")).toHaveLength(50);
  vi.resetModules();
  const { resolveViewRevision } = await import("./own-view-saves.ts");
  expect(resolveViewRevision(viewKey, 1, listed)).toBe(1);
  expect(resolveViewRevision(viewKey, 2, listed)).toBe(52);
});

test.each(["invalid JSON", "null", "{}"])(
  "invalid stored saves (%s) can be replaced by a successful save",
  async (raw) => {
    sessionStorage.setItem(storageKey, raw);
    const { resolveViewRevision, recordOwnViewSave } = await import("./own-view-saves.ts");
    expect(resolveViewRevision(viewKey, 1, listed)).toBe(1);
    recordOwnViewSave(viewKey, 1, 2);
    expect(resolveViewRevision(viewKey, 1, listed)).toBe(2);
  },
);

test("malformed entries and another view's saves cannot advance a draft", async () => {
  sessionStorage.setItem(
    storageKey,
    JSON.stringify([
      null,
      { viewKey, from: 1, to: "5" },
      { viewKey, from: 1, to: 2.5 },
      { viewKey, from: 1, to: 0 },
      { viewKey, from: 1, to: 1 },
      { viewKey: "all", from: 1, to: 7 },
      { viewKey: otherView, from: 1, to: 4 },
      { viewKey, from: 2, to: 3 },
      { viewKey, from: 1, to: 2 },
      { viewKey, from: 3, to: 2 },
    ]),
  );
  const { resolveViewRevision } = await import("./own-view-saves.ts");
  expect(resolveViewRevision("all", 1, listed)).toBe(1);
  expect(resolveViewRevision(viewKey, 1, listed)).toBe(3);
  expect(resolveViewRevision(otherView, 1, listed)).toBe(4);
});

test.each(["writes", "reads and writes"])("own saves stay in memory when storage blocks %s", async (blocked) => {
  const denied = () => {
    throw new Error("Storage unavailable");
  };
  vi.stubGlobal("sessionStorage", { getItem: blocked === "writes" ? () => null : denied, setItem: denied });
  const { recordOwnViewSave, resolveViewRevision } = await import("./own-view-saves.ts");
  recordOwnViewSave(viewKey, 1, 2);
  recordOwnViewSave(viewKey, 2, 3);
  expect(resolveViewRevision(viewKey, 1, listed)).toBe(3);
});

test("settling a sent save ignores malformed entries, preserves other views and never bridges a gap", async () => {
  const other = { viewKey: otherView, from: 1, definition };
  const current = { viewKey, from: 3, definition };
  sessionStorage.setItem(
    sentKey,
    JSON.stringify([
      null,
      { ...current, viewKey: "all" },
      { ...current, from: 3.5 },
      { ...current, from: 0 },
      { ...current, definition: { version: 2 } },
      { ...current, from: 1 },
      { ...current, from: 2 },
      other,
      current,
    ]),
  );
  const { resolveViewRevision } = await import("./own-view-saves.ts");
  expect(resolveViewRevision(viewKey, 1, listed)).toBe(1);
  expect(JSON.parse(sessionStorage.getItem(sentKey) ?? "null")).toEqual([other, current]);
  // The recovered link remains available after the evidence is consumed.
  vi.resetModules();
  const reloaded = await import("./own-view-saves.ts");
  expect(reloaded.resolveViewRevision(viewKey, 2, listed)).toBe(3);
});

test("a matching sent save preserves an existing own-save link from the same revision", async () => {
  sessionStorage.setItem(sentKey, JSON.stringify([{ viewKey, from: 2, definition }]));
  const { recordOwnViewSave, resolveViewRevision } = await import("./own-view-saves.ts");
  recordOwnViewSave(viewKey, 2, 4);
  expect(resolveViewRevision(viewKey, 2, listed)).toBe(4);
  expect(JSON.parse(sessionStorage.getItem(sentKey) ?? "[]")).toEqual([]);
});

test("only the newest 50 sent saves survive a reload", async () => {
  const { recordSentViewSave } = await import("./own-view-saves.ts");
  for (let from = 1; from <= 51; from++) recordSentViewSave(viewKey, from, definition);
  expect(JSON.parse(sessionStorage.getItem(sentKey) ?? "null")).toHaveLength(50);
  vi.resetModules();
  const { resolveViewRevision } = await import("./own-view-saves.ts");
  expect(resolveViewRevision(viewKey, 1, { revision: 2, definition })).toBe(1);
  expect(resolveViewRevision(viewKey, 51, { revision: 52, definition })).toBe(52);
});

test("sent saves can be removed or recovered while storage writes are blocked", async () => {
  vi.spyOn(sessionStorage, "setItem").mockImplementation(() => {
    throw new Error("Storage unavailable");
  });
  const { recordSentViewSave, resolveViewRevision } = await import("./own-view-saves.ts");
  const finish = recordSentViewSave(viewKey, 1, definition);
  recordSentViewSave(viewKey, 2, definition);
  finish();
  expect(resolveViewRevision(viewKey, 1, { revision: 2, definition })).toBe(1);
  expect(resolveViewRevision(viewKey, 2, listed)).toBe(3);
});
