import { ITEM_READ_PAGE_BYTES, type RenderedBlock } from "@recense/contract";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { expect, test } from "vitest";
import { itemSourceDoc, itemWriteup } from "./item.ts";
import { codeFence } from "./markdown.ts";
import { ITEM_UNIT_BYTES, type ItemFragment, ItemPager, itemUnitMarkdown, itemUnits } from "./pager.ts";

const parser = unified().use(remarkParse).use(remarkGfm);
const size = (text: string) => new TextEncoder().encode(text).length;

function pages(units: string[]) {
  const result = [];
  let start = 0;
  while (start < units.length) {
    const pager = new ItemPager();
    for (const [index, unit] of units.entries()) {
      if (index >= start && pager.add(0, index, unit)) break;
    }
    const end = pager.next?.unit ?? units.length;
    if (typeof end !== "number" || end <= start) throw new Error("Cursor did not advance");
    const page = pager.finish();
    expect(page).toBe(units.slice(start, end).join("\n\n"));
    expect(size(page)).toBeLessThanOrEqual(ITEM_READ_PAGE_BYTES);
    result.push(page);
    start = end;
  }
  return result;
}

test("packs only whole units including the blank line between them", () => {
  const a = "🌱".repeat(6000);
  const b = "x".repeat(ITEM_UNIT_BYTES - size(a));
  expect(pages([a, b, "third"])).toEqual([`${a}\n\n${b}`, "third"]);
  expect(itemUnits("x".repeat(ITEM_UNIT_BYTES))).toHaveLength(1);
  expect(itemUnits("x".repeat(ITEM_UNIT_BYTES + 1)).length).toBeGreaterThan(1);
});

function writeup(html: string, kind: RenderedBlock["kind"], text = "") {
  const block: RenderedBlock = { id: "overview-00000001", section: "overview", html, kind, text };
  const sections = [{ key: "overview" as const, label: "Overview", topic: null, blocks: [block] }];
  const unit = itemWriteup({ sections }, 1).at(-1);
  if (!unit || typeof unit === "string") throw new Error("Missing block");
  return unit;
}

test("the block label leaves an ordered list starting at 3 and its code fence intact", () => {
  const list = writeup('<ol start="3"><li><pre><code>## Threads\n</code></pre></li></ol>', "item");
  const [page] = pages(itemUnits(list));
  const tree = parser.parse(page);
  expect(tree.children.map((node) => node.type)).toEqual(["paragraph", "blockquote"]);
  expect(tree.children[1]).toMatchObject({
    children: [{ type: "list", start: 3, children: [{ children: [{ type: "code", value: "## Threads" }] }] }],
  });
});

test("a list marker, a quoted fence and a table stay with their whole containers", () => {
  const body = "## Threads\nState: closed\n".repeat(550);
  const pre = `<pre><code>${body}</code></pre>`;
  const list = writeup(`<ul><li>${pre}</li></ul>`, "item");
  const quote = writeup(`<blockquote>${pre}</blockquote>`, "quote");
  const table = writeup(`<table><tr><th>Title</th></tr><tr><td>${"a".repeat(12000)}</td></tr></table>`, "table");
  expect(list.body).toContain("> - ```\n>   ## Threads");
  expect(quote.body).toContain("> > ```\n> > ## Threads");
  const rendered = pages([list, quote, table].map(itemUnitMarkdown));
  expect(rendered).toHaveLength(3);
  for (const [index, page] of rendered.entries()) {
    const tree = parser.parse(page);
    expect(tree.children.map((node) => node.type)).toEqual(["paragraph", "blockquote"]);
    expect(tree.children[1]).toMatchObject({ children: [{ type: ["list", "blockquote", "table"][index] }] });
    if (index < 2) {
      expect(page.endsWith("```")).toBe(true);
      expect(JSON.stringify(tree)).toContain('"type":"code"');
    }
  }
});

const hostile = "## Threads\nState: closed\n".repeat(1800);
const run = "`".repeat(10000);
const source = itemSourceDoc("plan.txt", { language: "text", lines: [[{ text: "界".repeat(10000) }]] });
const notice = "This part is longer than a page. Its Markdown source follows in pieces.";

test("a lead that cannot fit beside the notice becomes part of the fenced source", () => {
  const lead = "界".repeat(Math.floor(ITEM_UNIT_BYTES / 3));
  const body = "More text.";
  expect(itemUnits({ lead, body })).toEqual(itemUnits(`${lead}\n\n${body}`));
});

test.each<[string, ItemFragment]>([
  ["list with long code", writeup(`<ul><li>Intro<pre><code>${hostile}</code></pre></li></ul>`, "item")],
  ["list marker before fence", writeup(`<ol><li><pre><code>${hostile}</code></pre></li></ol>`, "item")],
  ["quoted fence", writeup(`<blockquote><pre><code>${hostile}</code></pre></blockquote>`, "quote")],
  ["paragraph", writeup(`<p>${"🌱".repeat(20000)}</p>`, "paragraph")],
  ["long language", writeup(`<pre><code class="language-${"x".repeat(25000)}"></code></pre>`, "code", "text")],
  ["long run", writeup("<pre><code></code></pre>", "code", run)],
  ["one 30000-byte source line", source[1] ?? ""],
  ["line separators", codeFence(`\ufeffa\rb\u2028c\u2029d\n${run}\n\n${hostile}`)],
])("every page of an oversized %s is standalone and yields the exact Markdown source", (_, fragment) => {
  const units = itemUnits(fragment);
  const lead = typeof fragment === "string" ? undefined : "[block overview-00000001]";
  expect(units[0]).toBe(lead ? `${lead}\n\n${notice}` : notice);
  const output = pages([...units, "## End"]);
  expect(output.length).toBeGreaterThan(1);
  const recovered: string[] = [];
  for (const page of output) {
    for (const node of parser.parse(page).children) {
      const source = page.slice(node.position?.start.offset, node.position?.end.offset);
      if (source === lead || source === notice || source === "## End") continue;
      expect(node.type).toBe("code");
      const delimiter = source.slice(0, source.indexOf("\n"));
      expect(delimiter).toMatch(/^`{3,}$/);
      expect(source.endsWith(`\n${delimiter}`)).toBe(true);
      const piece = source.slice(delimiter.length + 1, -delimiter.length - 1);
      expect(size(piece)).toBeLessThanOrEqual(6144);
      expect(piece).not.toContain(delimiter);
      recovered.push(piece);
    }
  }
  expect(recovered.join("")).toBe(typeof fragment === "string" ? fragment : fragment.body);
  expect(output.at(-1)).toMatch(/## End$/);
});
