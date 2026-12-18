import { ITEM_READ_MAX_PAGE, ITEM_READ_PAGE_BYTES as size, ITEM_READ_TOTAL_BYTES as total } from "@recense/contract";
import { expect, test } from "vitest";
import { ItemPager } from "./pager.ts";

function read(page: number, ...parts: string[]) {
  const pager = new ItemPager(page);
  for (const part of parts) if (pager.add(part)) break;
  return pager.finish();
}

test("prefers complete lines, independent of how parts arrive", () => {
  const line = `${"x".repeat(size - 5)}\n`;
  const rest = "short\nlast";
  expect(read(1, line, "sh", "ort", "\nlast")).toEqual({ page: 1, markdown: line, next: 2 });
  expect(read(2, line + rest)).toEqual({ page: 2, markdown: rest });
  expect(read(3, line, rest)).toBeUndefined();
});

test("a full page needs one more byte for next", () => {
  const pager = new ItemPager(1);
  const markdown = `${"y".repeat(size - 1)}\n`;
  expect(pager.add(markdown)).toBe(false);
  expect(read(1, markdown)).toEqual({ page: 1, markdown });
  expect(pager.add("!")).toBe(true);
  expect(pager.finish()).toEqual({ page: 1, markdown, next: 2 });
});

test("splits a long line only between code points, keeping a leading BOM", () => {
  const first = "x".repeat(size - 2);
  const rest = "🌱\n\ufeffmore";
  expect(read(1, first + rest)).toEqual({ page: 1, markdown: first, next: 2 });
  expect(read(2, first, rest)).toEqual({ page: 2, markdown: rest });
  expect(read(2, "x".repeat(size), "\ufeff")).toEqual({ page: 2, markdown: "\ufeff" });
});

test("the 16 MiB ceiling includes a notice on only the final page", () => {
  const last = Math.ceil(total / size);
  const text = "🌱".repeat(total / 4);
  expect(read(last, text)).toEqual({ page: last, markdown: "🌱".repeat((total % size) / 4) });
  expect(read(last - 1, text, "!")).toEqual({ page: last - 1, next: last, markdown: "🌱".repeat(size / 4) });
  const result = read(last, text, "!");
  expect(result).toMatchObject({ page: last, truncated: true });
  expect(result?.next).toBeUndefined();
  expect(result?.markdown).toMatch(/^🌱+\nThe rest of this item is left out: it passes 16 MiB\.\n$/u);
  expect(new TextEncoder().encode(result?.markdown ?? "").length).toBeLessThanOrEqual(total % size);
  expect(read(last + 1, text, "!")).toBeUndefined();
});

test("lines just over half a page never produce an unreachable next page", () => {
  const line = `${"x".repeat(size / 2)}\n`;
  const text = line.repeat(ITEM_READ_MAX_PAGE + 1);
  expect(text.length).toBeLessThan(total);
  const last = read(ITEM_READ_MAX_PAGE, text);
  expect(last?.next).toBeUndefined();
  expect(last?.truncated).toBe(true);
  expect(last?.markdown).toContain("it passes 1024 pages.");
});

test("reserves a complete final notice even if just one byte would be on the last page", () => {
  const prefix = `${"a".repeat((total % size) - 2)}\n`;
  const text = prefix + "x".repeat(total - prefix.length + 1);
  const last = Math.ceil(total / size) + 1;
  const previous = read(last - 1, text);
  const final = read(last, text);
  expect(previous?.next).toBe(last);
  expect(previous?.truncated).toBeUndefined();
  expect(final?.truncated).toBe(true);
  expect(final?.markdown).toBe("The rest of this item is left out: it passes 16 MiB.\n");
});
