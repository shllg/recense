import { expect, test } from "vitest";
import {
  InboxItem,
  ItemTag,
  ItemTagsChange,
  LIMITS,
  ReviewEvent,
  ReviewEventName,
  ReviewView,
  TagList,
  TagName,
  TagRequest,
  TagView,
  tagNameKey,
} from "./index.ts";

const id = "11111111-1111-4111-8111-111111111111";

test("tag names normalize Unicode and whitespace while preserving case", () => {
  expect(TagName.parse("  Later  ")).toBe("Later");
  expect(TagName.parse("  Cafe\u0301\t \n  No.2_A-B  ")).toBe("Caf\u00e9 No.2_A-B");
  expect(TagName.parse("cafe\u0301")).toBe(TagName.parse("caf\u00e9"));
  expect(TagName.parse("\u0928\u092f\u093e")).toBe("\u0928\u092f\u093e");
  expect(TagName.parse("follow-up_2.0")).toBe("follow-up_2.0");
});

test.each([
  ["Later", "later"],
  ["evening", "Evening "],
  ["CAFE\u0301", "caf\u00e9"],
  ["Stra\u00dfe", "STRASSE"],
  ["\u1e9e", "\u00df"],
  ["\u1e9e", "ss"],
  ["\u0130", "i\u0307"],
  ["\ufb03", "ffi"],
  ["\u03c2", "\u03c3"],
])("normalized names %j and %j share a key", (a, b) => {
  expect(tagNameKey(TagName.parse(a))).toBe(tagNameKey(TagName.parse(b)));
});

test("dotless i has its own tag name key", () => {
  for (const name of ["i", "I"]) expect(tagNameKey("\u0131")).not.toBe(tagNameKey(name));
});

test("requests and responses bound names by code points", () => {
  const name = "\u{10400}".repeat(LIMITS.tagNameChars);
  expect(TagName.parse(`  ${name}  `)).toBe(name);
  expect(ItemTag.parse({ id, name }).name).toBe(name);
  for (const invalid of ["", `${name}a`]) {
    expect(TagName.safeParse(invalid).success).toBe(false);
    expect(ItemTag.safeParse({ id, name: invalid }).success).toBe(false);
  }
});

test.each(["   ", "a🙂b", "a/b", "a\0b", "a\u007fb", "a\u202eb", "a\u2067b"])("refuses tag name %j", (name) => {
  expect(TagName.safeParse(name).success).toBe(false);
});

test.each([
  "later\ufe0f",
  "\u3164",
  "a\u034fb",
  "a\ufeffb",
  "a\u200db",
  "\u0301\u0301",
  "\u0301a",
  "a \u0301",
  "a.\u0301",
  "a_\u0301",
  "a-\u0301",
  "---",
])("refuses invisible or unanchored characters on write in %j", (name) => {
  expect(() => TagName.parse(name)).toThrow("Use letters, numbers, spaces, - _ and .");
  expect(ItemTag.parse({ id, name }).name).toBe(name);
});

test("create and rename accept only a tag name", () => {
  expect(TagRequest.parse({ name: " x  y " })).toEqual({ name: "x y" });
  for (const body of [{}, { name: 1 }, { name: "x", ownerId: id }]) {
    expect(TagRequest.safeParse(body).success).toBe(false);
  }
});

test("item tag changes require two bounded, disjoint lists of unique tag ids", () => {
  const add = Array.from({ length: LIMITS.itemTags }, () => crypto.randomUUID());
  const remove = Array.from({ length: LIMITS.tags }, () => crypto.randomUUID());
  expect(ItemTagsChange.parse({ add, remove })).toEqual({ add, remove });
  expect(ItemTagsChange.parse({ add: [], remove: [] })).toEqual({ add: [], remove: [] });
  for (const body of [
    { add: [...add, id], remove: [] },
    { add: [], remove: [...remove, id] },
    { add: [id, id], remove: [] },
    { add: [], remove: [id, id] },
    { add: [id], remove: [id] },
    { add: ["bad"], remove: [] },
    { add: [], remove: ["bad"] },
    { add: [] },
    { remove: [] },
    { add: [], remove: [], ownerId: id },
  ])
    expect(ItemTagsChange.safeParse(body).success).toBe(false);
});

test("tag views preserve the stored name and require a nonnegative integer count", () => {
  const tag = { id, name: "Cafe\u0301" };
  expect(ItemTag.parse(tag)).toEqual(tag);
  expect(ItemTag.safeParse({ ...tag, id: "invalid" }).success).toBe(false);
  expect(TagView.parse({ ...tag, items: 0 })).toEqual({ ...tag, items: 0 });
  for (const items of [undefined, -1, 0.5, "1"]) expect(TagView.safeParse({ ...tag, items }).success).toBe(false);
});

test("tag lists and item views bound their arrays and older item views default to empty tags", () => {
  const tags = Array.from({ length: LIMITS.tags + 1 }, (_, index) => ({
    id: crypto.randomUUID(),
    name: String(index).padStart(3, "0"),
    items: 0,
  }));
  expect(TagList.safeParse({ tags: tags.slice(0, LIMITS.tags) }).success).toBe(true);
  expect(TagList.safeParse({ tags }).success).toBe(false);
  const itemTags = tags.slice(0, LIMITS.itemTags).map(({ id, name }) => ({ id, name }));
  for (const schema of [InboxItem, ReviewView]) {
    expect(schema.shape.tags.parse(undefined)).toEqual([]);
    expect(schema.shape.tags.parse(itemTags)).toEqual(itemTags);
    expect(schema.shape.tags.safeParse([...itemTags, { id, name: "extra" }]).success).toBe(false);
  }
});

test("tags events optionally name the item and omit tag content", () => {
  expect(ReviewEventName.options).toContain("tags");
  expect(ReviewEvent.parse({ type: "tags", name: "later" })).toEqual({ type: "tags" });
  expect(ReviewEvent.parse({ type: "tags", reviewId: id })).toEqual({ type: "tags", reviewId: id });
  expect(ReviewEvent.safeParse({ type: "tags", reviewId: "invalid" }).success).toBe(false);
});
