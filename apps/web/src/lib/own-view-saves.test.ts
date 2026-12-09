import { afterEach, beforeEach, expect, test, vi } from "vitest";

const viewKey = "77777777-7777-4777-8777-000000000001";
const otherView = "77777777-7777-4777-8777-000000000002";
const storageKey = "recense:view-saves";

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("sessionStorage", new Storage());
});
afterEach(() => vi.unstubAllGlobals());

test("the newest 50 own saves survive a reload", async () => {
  const { recordOwnViewSave } = await import("./own-view-saves.ts");
  for (let from = 1; from <= 51; from++) recordOwnViewSave(viewKey, from, from + 1);
  expect(JSON.parse(sessionStorage.getItem(storageKey) ?? "null")).toHaveLength(50);
  vi.resetModules();
  const { resolveViewRevision } = await import("./own-view-saves.ts");
  expect(resolveViewRevision(viewKey, 1)).toBe(1);
  expect(resolveViewRevision(viewKey, 2)).toBe(52);
});

test.each(["invalid JSON", "null", "{}"])(
  "invalid stored saves (%s) can be replaced by a successful save",
  async (raw) => {
    sessionStorage.setItem(storageKey, raw);
    const { resolveViewRevision, recordOwnViewSave } = await import("./own-view-saves.ts");
    expect(resolveViewRevision(viewKey, 1)).toBe(1);
    recordOwnViewSave(viewKey, 1, 2);
    expect(resolveViewRevision(viewKey, 1)).toBe(2);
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
  expect(resolveViewRevision("all", 1)).toBe(1);
  expect(resolveViewRevision(viewKey, 1)).toBe(3);
  expect(resolveViewRevision(otherView, 1)).toBe(4);
});

test.each(["writes", "reads and writes"])("own saves stay in memory when storage blocks %s", async (blocked) => {
  const denied = () => {
    throw new Error("Storage unavailable");
  };
  vi.stubGlobal("sessionStorage", { getItem: blocked === "writes" ? () => null : denied, setItem: denied });
  const { recordOwnViewSave, resolveViewRevision } = await import("./own-view-saves.ts");
  recordOwnViewSave(viewKey, 1, 2);
  recordOwnViewSave(viewKey, 2, 3);
  expect(resolveViewRevision(viewKey, 1)).toBe(3);
});
