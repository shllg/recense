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
  topicText: new Map([["soil", { title: "Soil user_id", summary: "Check moisture." }]]),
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
  ["diagram", "x", "**x**"],
  ["chart", "x", "**x**"],
  ["paragraph", "Map<Value>", "Map<Key>"],
  ["paragraph", "x", "**x![seed](seed.png)**"],
  ["paragraph", "x", "<em>x</em>"],
  ["paragraph", "a|b", "`a\\|b`"],
] as const)("refuses a missing quote in %s (%s, %s)", (kind, text, quote) => {
  expect(anchor(kind, text, quote)).toBe("quote-missing");
});

test.each([
  ["title", "user_id", "user\\_id"],
  ["summary", "moisture", "**moisture**"],
] as const)("topic %s accepts only literal text", (part, quote, marked) => {
  const target = { kind: "topic", slug: "soil", part, quote, ...span } as const;
  expect(contributionAnchor(target, context)).toMatchObject({ quote });
  expect(contributionAnchor({ ...target, quote: marked }, context)).toBe("quote-missing");
});

test("a table cell matches the literal pipe in its code, without the item read's escaping", async () => {
  const path = "notes.md";
  const quote = "`a\\|b`";
  const blocks = await renderDoc(`| Value |\n| --- |\n| ${quote} |`, path);
  const [table] = blocks;
  if (table?.kind !== "table") throw new Error("Expected a table");
  expect(blocksToMarkdown(blocks)).toContain(quote);
  const target = { kind: "doc-span", path, blockId: table.id, quote, ...span } as const;
  const docs = new Map([[path, { kind: "markdown" as const, blocks }]]);
  expect(contributionAnchor(target, { ...context, docs })).toBe("quote-missing");
  expect(contributionAnchor({ ...target, quote: "a|b" }, { ...context, docs })).toMatchObject({ quote: "a|b" });
});

function expectPlainQuotes(match: (quote: string) => ReturnType<typeof contributionAnchor>) {
  for (const quote of ["**x**", "`x`", "[x](https://example.com)", "user\\_id"])
    expect(match(quote), quote).toBe("quote-missing");
  for (const quote of ["x", "user_id"]) expect(match(quote), quote).toMatchObject({ quote });
}

test.each([
  ["heading", "# x user_id"],
  ["paragraph", "**x** user_id"],
  ["quote", "> x user_id"],
  ["code", "```\nx user_id\n```"],
  ["item", "- Sample\n\n  ```\n  x user_id\n  ```"],
  ["table", "| Field |\n| --- |\n| `x` user_id |"],
] as const)("%s matches only the passage's plain words", async (kind, markdown) => {
  const path = "notes.md";
  const blocks = await renderDoc(markdown, path);
  const [block] = blocks;
  if (block?.kind !== kind) throw new Error(`Expected a ${kind} block`);
  const docs = new Map([[path, { kind: "markdown" as const, blocks }]]);
  expectPlainQuotes((quote) =>
    contributionAnchor({ kind: "doc-span", path, blockId: block.id, quote, ...span }, { ...context, docs }),
  );
});

test("HTML matches only the passage's plain words", () => {
  const path = "notes.html";
  const docs = new Map([[path, { kind: "html" as const, text: "x user_id" }]]);
  expectPlainQuotes((quote) => contributionAnchor({ kind: "html-span", path, quote, ...span }, { ...context, docs }));
});

test("matching and stored context use normalized text", () => {
  expect(anchor("paragraph", "A café   menu today", "  cafe\u0301\nmenu\t")).toMatchObject({
    quote: "café menu",
    prefix: "A ",
    suffix: " today",
  });
});
