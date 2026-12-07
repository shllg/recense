import { expect, test } from "vitest";
import { DoneQuery, DoneView, LIMITS } from "./index.ts";

const id = "11111111-1111-4111-8111-111111111111";
const updatedAt = "2026-11-04T10:00:00.000Z";
const origin = { id, name: "Workshop" };
const item = {
  id,
  origin,
  title: "Synthetic review",
  kind: "review",
  state: "approved",
  project: null,
  branch: null,
  updatedAt,
  newestRevision: 1,
  tags: [],
};

test("Done accepts filters and a paired cursor, and ignores a whitespace search", () => {
  const query = { beforeId: id, beforeAt: updatedAt, kind: "publish", machine: id, project: "Atlas", q: "a" };
  expect(DoneQuery.parse(query)).toEqual(query);
  expect(DoneQuery.parse({})).toEqual({});
  expect(DoneQuery.parse({ q: " \t " }).q).toBeUndefined();
  const eightWords = "one two\tthree\nfour five six seven eight";
  expect(DoneQuery.parse({ q: eightWords }).q).toBe(eightWords);
  expect(DoneQuery.safeParse({ q: "x".repeat(LIMITS.doneQueryChars), kind: "review" }).success).toBe(true);
  for (const invalid of [
    { beforeId: id },
    { beforeAt: updatedAt },
    { beforeAt: "yesterday", beforeId: id },
    { beforeAt: updatedAt, beforeId: "unknown" },
    { q: "" },
    { q: `${eightWords}\u00a0nine` },
    { q: "x".repeat(LIMITS.doneQueryChars + 1) },
    { kind: "doc" },
    { machine: "Workshop" },
    { project: "" },
    { project: "x".repeat(LIMITS.titleChars + 1) },
  ])
    expect(DoneQuery.safeParse(invalid).success).toBe(false);
});

test("Done pages carry completed rows, pagination and facets", () => {
  const view = { items: [item], total: 1, more: false, machines: [origin], projects: [] };
  expect(DoneView.parse(view)).toEqual(view);
  expect(DoneView.safeParse({ ...view, items: Array(LIMITS.doneItems + 1).fill(item) }).success).toBe(false);
  for (const patch of [{ state: "open" }, { newestRevision: 0 }, { kind: "doc" }])
    expect(DoneView.safeParse({ ...view, items: [{ ...item, ...patch }] }).success).toBe(false);
  expect(DoneView.safeParse({ ...view, total: -1 }).success).toBe(false);
  expect(DoneView.safeParse({ ...view, machines: [origin.name] }).success).toBe(false);
});
