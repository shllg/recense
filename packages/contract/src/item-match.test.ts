import { expect, test } from "vitest";
import { compileItemQuery, type ItemFacts } from "./item-match.ts";
import { BUILT_IN_VIEWS } from "./item-views.ts";
import type { ItemQueryNode } from "./items.ts";

const day = 86_400_000;
const repo = "a".repeat(64);
const now = Date.parse("2026-11-04T12:00:00.000Z");
const item: ItemFacts = {
  title: "Shipping notes",
  origin: { id: "machine", name: "Workshop" },
  branch: "main",
  project: "Parcel",
  repo,
  state: "open",
  kind: "review",
  groupId: "group",
  pinned: true,
  waiting: true,
  tags: new Set(["tag"]),
  createdAt: now - 7 * day,
  updatedAt: now,
  snoozed: true,
  snoozedUntil: null,
};
const other: ItemFacts = {
  ...item,
  origin: { id: "other", name: "Depot" },
  branch: null,
  project: null,
  repo: null,
  state: "settled",
  kind: "publish",
  groupId: null,
  pinned: false,
  waiting: false,
  tags: new Set(),
  snoozed: false,
};

const conditions = [
  { field: "kind", op: "is", values: ["review"] },
  { field: "tag", op: "is", values: ["other-tag", "tag"] },
  { field: "group", op: "is", values: ["group"] },
  { field: "machine", op: "is", values: ["machine"] },
  { field: "project", op: "is", values: ["Parcel"] },
  { field: "waiting", op: "is" },
  { field: "state", op: "is", values: ["open"] },
  { field: "snoozed", op: "is" },
  { field: "pinned", op: "is" },
  { field: "repository", op: "is", values: [repo] },
  { field: "branch", op: "is", values: ["release", "main"] },
] satisfies ItemQueryNode[];

test.each(conditions)("$field matches is and isNot against the item's fields", (condition) => {
  for (const op of ["is", "isNot"] as const) {
    const { matches } = compileItemQuery({ ...condition, op });
    expect(matches(item, now)).toBe(op === "is");
    expect(matches(other, now)).toBe(op === "isNot");
  }
});

test("an absent condition matches everything and needs no lookups or timers", () => {
  const { matches, ...metadata } = compileItemQuery();
  expect(matches(item, now)).toBe(true);
  expect(matches(other, now)).toBe(true);
  expect(metadata).toEqual({
    refs: { tag: new Set(), group: new Set(), machine: new Set() },
    windows: [],
    usesWaiting: false,
    usesSnooze: false,
  });
});

test("a nested text condition matches words across the four searchable fields", () => {
  const text = { field: "text", op: "matches", value: "shpng wrkshp mn pcl" } as const;
  const { matches } = compileItemQuery({
    all: [{ not: { field: "pinned", op: "is" } }, { any: [text, { field: "waiting", op: "is" }] }],
  });
  expect(matches({ ...item, pinned: false, waiting: false }, now)).toBe(true);
  expect(matches({ ...other, waiting: true }, now)).toBe(true);
  expect(matches(other, now)).toBe(false);
  expect(matches(item, now)).toBe(false);
});

test.each(["created", "updated"] as const)("%s uses the exact boundaries for all four time operators", (field) => {
  const time = field === "created" ? "createdAt" : "updatedAt";
  const cutoff = now - day;
  const at = new Date(cutoff).toISOString();
  for (const [condition, expected] of [
    [{ field, op: "inLast", days: 1 }, [false, false, true]],
    [{ field, op: "notInLast", days: 1 }, [true, true, false]],
    [{ field, op: "before", at }, [true, false, false]],
    [{ field, op: "after", at }, [false, true, true]],
  ] satisfies [ItemQueryNode, boolean[]][]) {
    const { matches } = compileItemQuery(condition);
    expect([-1, 0, 1].map((delta) => matches({ ...item, [time]: cutoff + delta }, now))).toEqual(expected);
    if (field === "created") expect(matches({ ...item, createdAt: null }, now)).toBe(false);
  }
});

test("snooze expires at its wake time and only applies to open items", () => {
  const { matches } = compileItemQuery({ field: "snoozed", op: "is" });
  const timed = { ...item, snoozedUntil: now };
  expect(matches(timed, now - 1)).toBe(true);
  expect(matches(timed, now)).toBe(false);
  expect(matches(item, now)).toBe(true);
  expect(matches({ ...item, state: "approved" }, now)).toBe(false);
  expect(matches({ ...item, snoozed: false }, now)).toBe(false);
});

test("nested window and snooze conditions use the supplied clock on every evaluation", () => {
  const { matches } = compileItemQuery({
    not: {
      any: [
        { field: "snoozed", op: "isNot" },
        { field: "updated", op: "notInLast", days: 7 },
      ],
    },
  });
  const timed = { ...item, updatedAt: now - 7 * day + 1, snoozedUntil: now + 2 };
  expect(matches(timed, now)).toBe(true);
  expect(matches(timed, now + 1)).toBe(false);
  expect(matches({ ...timed, updatedAt: now }, now + 2)).toBe(false);
});

test("compilation collects every lookup and relative window inside negated groups", () => {
  const { refs, windows, usesSnooze, usesWaiting } = compileItemQuery({
    not: {
      any: [
        { field: "tag", op: "isNot", values: ["first", "second"] },
        { field: "group", op: "isNot", values: ["group"] },
        { field: "machine", op: "isNot", values: ["machine"] },
        {
          all: [
            { field: "waiting", op: "isNot" },
            { field: "snoozed", op: "isNot" },
          ],
        },
        { field: "updated", op: "notInLast", days: 7 },
        { field: "created", op: "inLast", days: 1 },
        { field: "updated", op: "after", at: new Date(now).toISOString() },
      ],
    },
  });
  expect(refs).toEqual({ tag: new Set(["first", "second"]), group: new Set(["group"]), machine: new Set(["machine"]) });
  expect(windows).toEqual([
    { time: "updatedAt", duration: 7 * day },
    { time: "createdAt", duration: day },
  ]);
  expect(usesSnooze).toBe(true);
  expect(usesWaiting).toBe(true);
});

test("Asks appear in All and in Reviews while an agent waits", () => {
  const matches = (waiting: boolean) =>
    BUILT_IN_VIEWS.filter((view) =>
      compileItemQuery("where" in view.definition ? view.definition.where : undefined).matches(
        { ...item, kind: "ask", waiting },
        now,
      ),
    ).map((view) => view.key);
  expect(matches(false)).toEqual(["all"]);
  expect(matches(true)).toEqual(["all", "reviews"]);
});
