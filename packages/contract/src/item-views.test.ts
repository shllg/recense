import { expect, test } from "vitest";
import {
  BUILT_IN_VIEWS,
  CreateItemViewRequest,
  ItemView,
  ItemViewDefinition,
  ItemViewList,
  ItemViewPreferences,
  isRunnableDefinition,
  UpdateItemViewRequest,
  ViewName,
} from "./item-views.ts";
import { LIMITS } from "./limits.ts";

test("the built-in views have stable keys in display order and valid definitions", () => {
  expect(BUILT_IN_VIEWS.map((view) => view.key)).toEqual(["all", "reviews", "pubs"]);
  for (const view of BUILT_IN_VIEWS) {
    expect(view.key).toMatch(/^[a-z]+$/);
    expect(ItemView.parse(view)).toEqual(view);
  }
});

test("view names normalize whitespace and NFC, support printable symbols and count code points", () => {
  expect(ViewName.parse("  Cafe\u0301\n\t / Exports 📦!  ")).toBe("Café / Exports 📦!");
  expect(ViewName.parse("📦".repeat(60))).toHaveLength(120);
  for (const name of [" \n ", "A\uFEFFB", "A\u200DB", "A\u0000B", "A\uD800"]) {
    expect(ViewName.safeParse(name).error?.issues[0]?.message).toBe("Enter a view name.");
  }
  expect(ViewName.safeParse("📦".repeat(61)).error?.issues[0]?.message).toBe("Use at most 60 characters.");
});

test("only version 1 runs and newer definitions retain unknown fields within the byte cap", () => {
  const definition = BUILT_IN_VIEWS[1].definition;
  expect(isRunnableDefinition(ItemViewDefinition.parse(definition))).toBe(true);
  const future = { version: 2, filter: "📦" };
  const bytes = new TextEncoder().encode(JSON.stringify(future)).byteLength;
  future.filter += "x".repeat(LIMITS.itemQueryBytes - bytes);
  expect(ItemViewDefinition.parse(future)).toEqual(future);
  expect(isRunnableDefinition(future)).toBe(false);
  for (const invalid of [
    { version: 1 },
    { ...definition, filter: {} },
    { version: 1.5 },
    { ...future, filter: `${future.filter}a` },
  ]) {
    expect(ItemViewDefinition.safeParse(invalid).success).toBe(false);
  }
  expect(CreateItemViewRequest.safeParse({ name: "Later", definition: future }).success).toBe(false);
});

test("updates require a change and require a revision for a definition", () => {
  const definition = BUILT_IN_VIEWS[0].definition;
  for (const valid of [{ name: "New" }, { name: "New", revision: 1 }, { definition, revision: 2 }]) {
    expect(UpdateItemViewRequest.parse(valid)).toEqual(valid);
  }
  for (const invalid of [
    {},
    { revision: 1 },
    { definition },
    { definition, name: "New" },
    { definition, revision: 0 },
    { name: "New", search: "X" },
    { definition: { version: 2 }, revision: 1 },
  ]) {
    expect(UpdateItemViewRequest.safeParse(invalid).success).toBe(false);
  }
});

test("preferences bound each list of distinct built-in keys and saved UUIDs", () => {
  const ids = Array.from({ length: LIMITS.savedViews }, () => crypto.randomUUID());
  const keys = [...BUILT_IN_VIEWS.map(({ key }) => key), ...ids];
  const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  expect(ItemViewPreferences.parse({ order: keys, hidden: keys })).toEqual({ order: keys, hidden: keys });
  for (const field of ["order", "hidden"]) {
    for (const invalid of [[...keys, id], ["all", "all"], [id, id.toUpperCase()], ["other"]]) {
      expect(ItemViewPreferences.safeParse({ order: [], hidden: [], [field]: invalid }).success).toBe(false);
    }
  }
  expect(ItemViewPreferences.safeParse({ order: [] }).success).toBe(false);
  expect(ItemViewPreferences.safeParse({ order: [], hidden: [], extra: true }).success).toBe(false);
  expect(ItemViewList.safeParse({ views: Array(keys.length + 1).fill(BUILT_IN_VIEWS[0]) }).success).toBe(false);
});
