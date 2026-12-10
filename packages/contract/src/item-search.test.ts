import { expect, test } from "vitest";
import { ItemSearchRequest, ItemSearchResult, LIMITS } from "./index.ts";

test("search trims q before checking its limits and rejects unknown body keys", () => {
  const q = "x".repeat(LIMITS.doneQueryChars);
  expect(ItemSearchRequest.parse({ q: `  ${q}\t` })).toEqual({ q });
  expect(ItemSearchRequest.parse({ q: "  atlas brief  " })).toEqual({ q: "atlas brief" });
  expect(ItemSearchRequest.safeParse({ q, extra: "unused" }).success).toBe(false);
  for (const invalid of [{}, { q: " \t" }, { q: `${q}x` }, { q: "a ".repeat(LIMITS.doneQueryWords + 1) }])
    expect(ItemSearchRequest.safeParse(invalid).success).toBe(false);
});

test("search caps inbox rows while total counts all matches", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const item = {
    id,
    title: "Atlas brief",
    origin: { id, name: "Workshop" },
    repo: null,
    branch: null,
    state: "open",
    newestRevision: 1,
    unsentCount: 0,
    openThreads: 0,
    agentWaiting: false,
    pendingSend: false,
    updatedAt: "2026-01-01T00:00:00.000Z",
    movedTo: null,
    list: "active",
    snoozed: false,
    snoozedUntil: null,
    activeUntil: null,
    releasedAt: null,
    pickedUpAt: null,
    kind: "review",
  };
  const total = LIMITS.itemSearchItems + 1;
  const items = Array(LIMITS.itemSearchItems).fill(item);
  expect(ItemSearchResult.safeParse({ items, total }).success).toBe(true);
  expect(ItemSearchResult.safeParse({ items: [...items, item], total }).success).toBe(false);
});
