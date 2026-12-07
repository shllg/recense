import { expect, test } from "vitest";
import {
  InboxItem,
  ItemTag,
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
  expect(TagName.parse("  Cafe\u0301\t \n  No.2_A-B  ")).toBe("Café No.2_A-B");
  expect(TagName.parse("cafe\u0301")).toBe(TagName.parse("café"));
  expect(TagName.parse("नया")).toBe("नया");
  expect(tagNameKey("Later")).toBe(tagNameKey("later"));
  expect(tagNameKey("CAFE\u0301")).toBe(tagNameKey("café"));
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

test("create and rename accept only a tag name", () => {
  expect(TagRequest.parse({ name: " x  y " })).toEqual({ name: "x y" });
  for (const body of [{}, { name: 1 }, { name: "x", ownerId: id }]) {
    expect(TagRequest.safeParse(body).success).toBe(false);
  }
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
