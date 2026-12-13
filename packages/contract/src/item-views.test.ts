import { expect, test } from "vitest";
import {
  BUILT_IN_VIEWS,
  CreateItemViewRequest,
  ItemView,
  ItemViewDefinition,
  ItemViewList,
  ItemViewPreferenceChange,
  isRunnableDefinition,
  UpdateItemViewRequest,
  ViewName,
} from "./item-views.ts";
import { LIMITS } from "./limits.ts";

test("the built-in views have stable keys in display order and valid definitions", () => {
  expect(BUILT_IN_VIEWS.map((view) => view.key)).toEqual(["all", "reviews", "pubs"]);
  for (const view of BUILT_IN_VIEWS) {
    expect(view.key).toMatch(/^[a-z]+$/);
    expect(view.definition.version).toBe(1);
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

test("versions 1 and 2 run and newer definitions retain unknown fields within the byte cap", () => {
  const definition = BUILT_IN_VIEWS[1].definition;
  expect(isRunnableDefinition(ItemViewDefinition.parse(definition))).toBe(true);
  expect(isRunnableDefinition(ItemViewDefinition.parse({ ...definition, version: 2 }))).toBe(true);
  const future = { version: 3, filter: "📦" };
  const bytes = new TextEncoder().encode(JSON.stringify(future)).byteLength;
  future.filter += "x".repeat(LIMITS.itemQueryBytes - bytes);
  expect(ItemViewDefinition.parse(future)).toEqual(future);
  expect(isRunnableDefinition(future)).toBe(false);
  for (const invalid of [
    { version: 1 },
    { version: 2 },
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
    { definition: { version: 3 }, revision: 1 },
  ]) {
    expect(UpdateItemViewRequest.safeParse(invalid).success).toBe(false);
  }
});

test("preference changes address one move, visibility or both", () => {
  for (const change of [{ move: "up" }, { hidden: false }, { move: "down", hidden: true }]) {
    expect(ItemViewPreferenceChange.parse(change)).toEqual(change);
  }
  for (const change of [{}, { move: "first" }, { hidden: [] }, { hidden: true, order: [] }]) {
    expect(ItemViewPreferenceChange.safeParse(change).success).toBe(false);
  }
  const tooMany = Array(BUILT_IN_VIEWS.length + LIMITS.savedViews + 1).fill(BUILT_IN_VIEWS[0]);
  expect(ItemViewList.safeParse({ views: tooMany }).success).toBe(false);
});
