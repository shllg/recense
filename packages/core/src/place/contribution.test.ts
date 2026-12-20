import { expect, test } from "vitest";
import { blocksToMarkdown } from "../link/markdown.ts";
import type { Block } from "../render/blocks.ts";
import { renderDoc } from "../render/markdown.ts";
import { contributionAnchor } from "./contribution.ts";
import type { PlaceContext } from "./place.ts";

const context: PlaceContext = {
  writeup: [],
  docs: new Map(),
  files: new Map(),
  renamedFrom: new Map(),
  topics: new Set(["soil"]),
  topicText: new Map([["soil", { title: "Soil", summary: "Check moisture." }]]),
  last: null,
};
const span = { prefix: "", suffix: "" };

function anchor(kind: Block["kind"], text: string, quote: string) {
  const block = { kind, id: "overview-1234abcd", section: "overview", html: "", text };
  return contributionAnchor(
    { kind: "writeup-span", blockId: block.id, quote, ...span },
    { ...context, writeup: [block] },
  );
}

test.each([
  ["code", "Map<Value>", "Map<Key>"],
  ["code", "x", "**x**"],
  ["diagram", "x", "**x**"],
  ["chart", "x", "**x**"],
  ["paragraph", "Map<Value>", "Map<Key>"],
  ["paragraph", "x", "**x![seed](seed.png)**"],
  ["paragraph", "x", "<em>x</em>"],
  ["paragraph", "a|b", "`a\\|b`"],
] as const)("refuses a missing quote in %s (%s, %s)", (kind, text, quote) => {
  expect(anchor(kind, text, quote)).toBe("quote-missing");
});

test.each(["title", "summary"] as const)("topic %s accepts only literal text", (part) => {
  const quote = part === "title" ? "Soil" : "moisture";
  const target = { kind: "topic", slug: "soil", part, quote, ...span } as const;
  expect(contributionAnchor(target, context)).toMatchObject({ quote });
  expect(contributionAnchor({ ...target, quote: `**${quote}**` }, context)).toBe("quote-missing");
});

test("a table cell's inline code round-trips through the item read", async () => {
  const path = "notes.md";
  const quote = "`a\\|b`";
  const blocks = await renderDoc(`| Value |\n| --- |\n| ${quote} |`, path);
  const [table] = blocks;
  if (table?.kind !== "table") throw new Error("Expected a table");
  expect(blocksToMarkdown(blocks)).toContain(quote);
  const target = { kind: "doc-span", path, blockId: table.id, quote, ...span } as const;
  const docs = new Map([[path, { kind: "markdown" as const, blocks }]]);
  expect(contributionAnchor(target, { ...context, docs })).toMatchObject({ quote: "a|b" });
});

test("prose and HTML accept inline formatting after a literal miss", () => {
  const quote = "**Plant** `seeds` [here](https://example.com)";
  const text = "Plant seeds here";
  for (const kind of ["heading", "paragraph", "item", "table", "quote"] as const)
    expect(anchor(kind, text, quote)).toMatchObject({ quote: text });
  const path = "notes.html";
  const docs = new Map([[path, { kind: "html" as const, text }]]);
  expect(contributionAnchor({ kind: "html-span", path, quote, ...span }, { ...context, docs })).toMatchObject({
    quote: text,
  });
});
