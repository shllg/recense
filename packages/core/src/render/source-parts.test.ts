import { RenderedBlockKind } from "@recense/contract";
import { expect, test } from "vitest";
import { markdownSourceParts, type SourcePart } from "../source-parts.ts";
import { blocksFromTree } from "./blocks.ts";
import { hostileChartSource } from "./fixtures/chart.ts";
import { blockHash } from "./hash.ts";
import { markdownProcessor, renderDoc } from "./markdown.ts";
import { sourcePartCollector } from "./source-positions.ts";

test("a changed paragraph owns exactly its published source lines", async () => {
  const source = "# Keep\r\n\r\nFirst line\r\nsecond line.\r\n\r\nLast.\r\n";
  const before = await markdownSourceParts(source, "notes.md");
  const after = await markdownSourceParts(source.replace("second", "edited"), "notes.md");
  const known = new Set(before.map((part) => part.hash));
  expect(after.filter((part) => !known.has(part.hash))).toEqual([
    { start: 3, end: 4, hash: await blockHash("First line edited line.") },
  ]);
});

test("source parts have every rendered block's identity with media, links and a glossary", async () => {
  const path = "docs/guide.markdown";
  const docs = new Map([["docs/next.md", new Map([["next", "heading-next"]])]]);
  const media = new Map([["plot.png", "a".repeat(64)]]);
  const source = [
    "# Guide",
    '<h2 id="author">Authored</h2>',
    "A Seed with a [link](next.md#next) and a note[^a].",
    "Again.",
    "Again.",
    "- First\n  - Nested\n- Next",
    "| A | B |\n| - | - |\n| x | y |",
    "```ts\nconst n = 1;\n```",
    "```mermaid\ngraph TD\nA-->B\n```",
    `\`\`\`chart\n${hostileChartSource}\n\`\`\``,
    "![Plot](plot.png)",
    "<details><summary>More</summary><p>Detail</p></details>",
    "> [!NOTE]\n> A callout.",
    '<div><script>void 0</script><img src="x" onerror="bad()"><p>Raw <a href="javascript:bad()">text</a></p></div>',
    "## Glossary",
    "- **Seed**: a synthetic value.",
    "[^a]: A definition.",
  ].join("\n\n");
  const blocks = await renderDoc(source, path, undefined, docs, undefined, media);
  const parts = await markdownSourceParts(source, path, { docs, media });
  expect(await renderDoc(source, path, undefined, docs, undefined, media)).toEqual(blocks);
  const prefix = `doc-${await blockHash(path)}-`;
  expect(new Set(blocks.map((b) => b.kind))).toEqual(new Set(RenderedBlockKind.options));
  expect(parts.map((part) => prefix + part.hash)).toEqual(blocks.map((block) => block.id));
  const lines = source.split("\n");
  const range = (text: string) => parts[blocks.findIndex((b) => b.text.includes(text))];
  const firstItem = lines.indexOf("- First") + 1;
  expect(range("Nested")).toMatchObject({ start: firstItem, end: firstItem + 1 });
  const fence = lines.indexOf("```ts") + 1;
  expect(range("const n")).toMatchObject({ start: fence, end: fence + 2 });
  expect(range("Footnotes")).toMatchObject({ start: lines.length, end: lines.length });
});

test("source parts follow the sanitized doc and a Mermaid click directive stays in diagram text", async () => {
  const path = "guide.md";
  const diagram = 'graph TD\nA-->B\nclick A "https://example.com"';
  const source = [
    '<div style="color:red"><script>void 0</script><img src="x" onerror="bad()"><p>Raw <a href="javascript:bad()">text</a></p></div>',
    "<p>Figure <svg><title>Hidden</title></svg></p>",
    [
      "- Before",
      "  ```mermaid",
      ...diagram.split("\n").map((line) => `  ${line}`),
      "  ```",
      "  <!-- <script>hidden()</script> -->",
      "  After <span onclick='bad()'>the fence</span>",
      "- Next",
    ].join("\n"),
    "## Glossary",
    '- **Seed**: a <span onclick="bad()" style="color:red">synthetic</span> value.',
  ].join("\n\n");
  const blocks = await renderDoc(source, path);
  const html = blocks.map((block) => block.html).join("\n");
  expect(html).toContain("synthetic");
  expect(html).toContain("the fence");
  expect(html).not.toContain("hidden()");
  expect(html).not.toMatch(/<script|<svg|\son[^\s=]*\s*=|javascript:|\sstyle\s*=/i);
  expect(blocks.find((block) => block.kind === "diagram")).toMatchObject({ html: "", text: diagram, source: diagram });
  const parts = await markdownSourceParts(source, path);
  const prefix = `doc-${await blockHash(path)}-`;
  expect(parts.map((part) => prefix + part.hash)).toEqual(blocks.map((block) => block.id));
});

test("pieces of a tight list item stop at each side of its Mermaid fence", async () => {
  const path = "steps.md";
  const source = "- Before\n  ```mermaid\n  graph TD\n  A-->B\n  ```\n  After\n- Next";
  const blocks = await renderDoc(source, path);
  const parts = await markdownSourceParts(source, path);
  expect(parts.map(({ start, end }) => [start, end])).toEqual([
    [1, 1],
    [2, 5],
    [6, 6],
    [7, 7],
  ]);
  const prefix = `doc-${await blockHash(path)}-`;
  expect(parts.map((part) => prefix + part.hash)).toEqual(blocks.map((block) => block.id));
});

test.each(["tight", "loose"])("the %s list piece after a Mermaid fence includes its leading text", async (list) => {
  const item = "- Before\n  ```mermaid\n  graph TD\n  A-->B\n  ```\n  After\n  with *emph* here\n- Next";
  const parts = await markdownSourceParts(list === "loose" ? `${item}\n\n- Last` : item, "steps.md");
  expect(parts.map(({ start, end }) => [start, end])).toEqual([
    [1, 1],
    [2, 5],
    [6, 7],
    [8, 8],
    ...(list === "loose" ? [[10, 10]] : []),
  ]);
});

test.each([
  ["tight", "[label]: /url"],
  ["loose", "[label]: /url"],
  ["tight", "<!-- comment -->"],
  ["loose", "<!-- comment -->"],
])("a %s list excludes %s before the paragraph following a Mermaid fence", async (list, hidden) => {
  const item = `- Before\n  \`\`\`mermaid\n  graph TD\n  A-->B\n  \`\`\`\n  ${hidden}\n  After\n  with *emph* here\n- Next`;
  const source = list === "loose" ? `${item}\n\n- Last` : item;
  const parts = await markdownSourceParts(source, "steps.md");
  expect(parts[2]).toEqual({ hash: await blockHash("After with emph here"), start: 7, end: 8 });
});

test("a footnote ending in an indented Mermaid fence keeps its back-reference on the closing line", async () => {
  const path = "notes.md";
  const source = [
    "Read[^a].",
    "",
    "[^a]: Intro.",
    "",
    "    ```mermaid",
    "    graph TD",
    '    click A "https://example.test"',
    "    ```",
    "",
    "After.",
  ].join("\n");
  const parts = await markdownSourceParts(source, path);
  const blocks = await renderDoc(source, path);
  const prefix = `doc-${await blockHash(path)}-`;
  expect(parts.map((part) => prefix + part.hash)).toEqual(blocks.map((block) => block.id));
  expect(blocks.at(-1)?.text.trim()).toBe("↩");
  expect(parts.map(({ start, end }) => [start, end])).toEqual([
    [1, 1],
    [10, 10],
    [3, 8],
    [3, 3],
    [5, 8],
    [8, 8],
  ]);
});

test("a block missing its position leaves the other source parts and duplicate IDs intact", async () => {
  const source = "Same.\n\nSame.\n\nSame.";
  const path = "notes.md";
  const processor = await markdownProcessor();
  const tree = await processor.run(processor.parse(source), { value: source });
  const middle = tree.children.filter((node) => node.type === "element")[1];
  if (!middle) throw new Error("Missing paragraph");
  delete middle.position;
  for (const child of middle.children) delete child.position;
  const section = `doc-${await blockHash(path)}`;
  const parts: SourcePart[] = [];
  const output = { parts, count: 0, maxCount: 2 };
  await blocksFromTree(
    tree,
    section,
    (node) => processor.stringify(node.type === "root" ? node : { type: "root", children: [node] }),
    undefined,
    sourcePartCollector(output, source, []),
  );
  expect(output.count).toBe(2);
  const rendered = await renderDoc(source, path);
  expect(parts.map(({ hash }) => `${section}-${hash}`)).toEqual([rendered[0]?.id, rendered[2]?.id]);
  expect(parts.map(({ start, end }) => [start, end])).toEqual([
    [1, 1],
    [5, 5],
  ]);
});

test("a raw HTML text part excludes leading and trailing whitespace lines", async () => {
  const parts = await markdownSourceParts("<div>\n<p>Fixed.</p>\nTrailing text.\n</div>", "notes.md");
  expect(parts).toEqual([
    { hash: await blockHash("Fixed."), start: 2, end: 2 },
    { hash: await blockHash("Trailing text."), start: 3, end: 3 },
  ]);
});

test("a collapsed large table and the following block keep their original lines", async () => {
  const table = [`${"|x".repeat(1000)}|`, `${"|-".repeat(1000)}|`, ...Array<string>(101).fill("x")];
  const source = ["Before", "", ...table, "", "After"].join("\n");
  const parts = await markdownSourceParts(source, "tables.md");
  expect(parts.map(({ start, end }) => [start, end])).toEqual([
    [1, 1],
    [3, 105],
    [107, 107],
  ]);
});
