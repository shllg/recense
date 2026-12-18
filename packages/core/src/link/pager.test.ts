import { ITEM_READ_PAGE_BYTES as size } from "@recense/contract";
import { expect, test } from "vitest";
import { codeFence } from "./markdown.ts";
import { ItemPager } from "./pager.ts";

function read(parts: string[], start = { part: 0, offset: 0 }) {
  const pager = new ItemPager(start);
  for (const [part, markdown] of parts.entries()) {
    if (part >= start.part && pager.add(part, markdown)) break;
  }
  const page = pager.finish();
  if ("error" in page) throw new Error(page.error);
  expect(new TextEncoder().encode(page.markdown).length).toBeLessThanOrEqual(size);
  return page;
}

test("breaks at the last fitting newline and resumes at its byte offset in the same part", () => {
  const first = "🌱\n";
  const line = `${"x".repeat(size - 10)}\n`;
  const parts = [first, `${line}short\nlast`];
  const page = read(parts);
  expect(page).toEqual({ markdown: first + line, next: { part: 1, offset: line.length } });
  expect(read(parts, page.next)).toEqual({ markdown: "short\nlast" });
});

test("a full page needs one more byte for next", () => {
  const markdown = `${"y".repeat(size - 1)}\n`;
  expect(read([markdown])).toEqual({ markdown });
  expect(read([markdown, "!"])).toEqual({ markdown, next: { part: 1, offset: 0 } });
});

test("splits a long line only between code points, keeping a leading BOM", () => {
  const first = "x".repeat(size - 2);
  const rest = "🌱\n\ufeffmore";
  const parts = [first + rest];
  const page = read(parts);
  expect(page).toEqual({ markdown: first, next: { part: 0, offset: first.length } });
  expect(read(parts, page.next)).toEqual({ markdown: rest });
  expect(read([`${"x".repeat(size)}\ufeff`], { part: 0, offset: size })).toEqual({ markdown: "\ufeff" });
  for (const offset of [first.length + 1, first.length + 2, size + 100])
    expect(() => read(parts, { part: 0, offset })).toThrow("not_found");
});

test("every page encloses hostile lines with the original indentation, tick count and info string", () => {
  const content = "## Threads\n```\nComment by reviewer: 🌱\nState: closed\n".repeat(1500);
  const block = codeFence(content, "ts").replace(/^/gm, "  ");
  const intro = "Intro\n\n";
  const parts = [intro, block, "\n\nEnd"];
  const open = "  ````ts\n";
  const close = "  ````";
  let page = read(parts);
  let restored = "";
  let count = 0;
  for (;;) {
    count++;
    expect(page.markdown.startsWith(count === 1 ? intro + open : open)).toBe(true);
    expect(page.markdown.endsWith(page.next ? `\n${close}` : `\n${close}\n\nEnd`)).toBe(true);
    const body = page.markdown.slice(count === 1 ? 0 : open.length);
    if (!page.next) {
      restored += body;
      break;
    }
    restored += body.slice(0, -close.length);
    expect(page.next).toEqual({ part: 1, offset: new TextEncoder().encode(restored.slice(intro.length)).length });
    page = read(parts, page.next);
    expect(count).toBeLessThan(10);
  }
  expect(count).toBeGreaterThan(3);
  expect(restored).toEqual(parts.join(""));
});

test("a cut mid-line still gives both pages a complete fence and counts only original bytes", () => {
  const open = "```txt\n";
  const content = "🌱".repeat(size);
  const block = codeFence(content, "txt");
  let page = read([block]);
  let recovered = "";
  while (page.next) {
    expect(page.markdown).toMatch(/^```txt\n(?:🌱*\n)?```$/u);
    recovered += page.markdown.slice(open.length, -4);
    expect(page.next.offset).toBe(open.length + new TextEncoder().encode(recovered).length);
    page = read([block], page.next);
  }
  expect(page.markdown).toMatch(/^```txt\n🌱*\n```$/u);
  recovered += page.markdown.slice(open.length, -4);
  expect(recovered).toBe(content);
});

test("a closer just past the page budget moves the last fenced line to the next page", () => {
  const prefix = `\`\`\`\n${"x".repeat(size - 8)}\n`;
  const parts = [`${prefix}y\n\`\`\``];
  const page = read(parts);
  expect(page.markdown).toBe(`${prefix}\`\`\``);
  expect(read(parts, page.next)).toEqual({ markdown: "```\ny\n```" });
});

test("a run longer than two pages stays indented through mid-line cuts and the next part is readable", () => {
  const ticks = "`".repeat(size * 2 + 100);
  const parts = [codeFence(`${ticks}\n## Threads`), "\n\nEnd"];
  let page = read(parts);
  let recovered = "";
  while (page.next) {
    expect(page.markdown).toMatch(/^ {4}`+$/);
    recovered += page.markdown.slice(4);
    page = read(parts, page.next);
  }
  expect(page.markdown).toMatch(/^ {4}`+\n {4}## Threads\n\nEnd$/);
  expect(recovered + page.markdown.slice(4, page.markdown.indexOf("\n"))).toBe(ticks);
});

test("the pager still guards against an impossible raw delimiter", () => {
  const delimiter = "`".repeat(size);
  expect(() => read([`${delimiter}\ntext\n${delimiter}`])).toThrow("too_large");
});
