import { expect, test, vi } from "vitest";
import { markdownHeadings } from "../doc-headings.ts";
import { markdownTitle } from "../doc-title.ts";
import { headingLookups } from "../heading-lookups.ts";
import { makeSpan, placeTextSpan } from "../place/span.ts";
import { blockIdentity } from "./block-id.ts";
import type { HtmlRoot } from "./blocks.ts";
import { renderCommentHtml, renderDoc, renderMetadataBlocks } from "./markdown.ts";
import { hardenLinks } from "./sanitize.ts";
import { renderWriteup } from "./writeup.ts";

const docs = new Map([
  [
    "docs/b.md",
    new Map([
      ["part", "user-content-part"],
      ["thread-unsafe", "user-content-thread-unsafe"],
    ]),
  ],
  ["a b&c.html", new Map<string, string>()],
]);
const html = (blocks: { html: string }[]) => blocks.map((b) => b.html).join("");
test("doc links use only declared paths and heading ids, dropping queries and other fragments", async () => {
  const rendered = html(
    await renderDoc(
      "[ok](b.md#part) [query](b.md?rev=9#part) [unknown](b.md#thread-foreign) [outside](missing.md) [namespace](b.md#thread-unsafe)",
      "docs/a.md",
      undefined,
      docs,
    ),
  );
  expect(rendered).toContain('href="?tab=docs&#x26;doc=docs%2Fb.md#h-user-content-part"');
  expect(rendered.match(/#h-user-content-part/g)).toHaveLength(2);
  expect(rendered).toContain('href="?tab=docs&#x26;doc=docs%2Fb.md">unknown');
  expect(rendered).toContain("<a>outside</a>");
  expect(rendered).toContain("#h-user-content-thread-unsafe");
  expect(rendered).not.toContain("rev=9");
});
test("writeup links start at the root; comments receive no doc context", async () => {
  const rendered = await renderWriteup(
    { overview: "[doc](a%20b%26c.html#no)", tldr: "", decisions: null, topics: {} },
    [],
    { docs },
  );
  expect(html(rendered.sections.flatMap((s) => s.blocks))).toContain('href="?tab=docs&#x26;doc=a+b%26c.html"');
  expect(await renderCommentHtml("[doc](docs/b.md#part)")).toBe("<p><a>doc</a></p>");
});

test("only resolved doc images become PDF cards, with stable surrounding prose and folder-dependent misses", async () => {
  const resources = new Map([["docs/x.pdf", new Map<string, string>()]]);
  const source = "Read ![a](x.pdf?y=1#part) here. [plain](x.pdf)";
  const missed = {};
  const found = {};
  const before = await renderDoc(source, "docs/a.md");
  const after = await renderDoc(source, "docs/a.md", undefined, resources);
  expect(after[0]).toMatchObject({ text: before[0]?.text, id: before[0]?.id });
  expect(html(after)).toContain('<a class="recense-pdf-card" href="?tab=docs&#x26;doc=docs%2Fx.pdf"></a>');
  expect(html(after)).toContain('<a href="?tab=docs&#x26;doc=docs%2Fx.pdf">plain</a>');
  const cards = await renderDoc(
    "![a](x.pdf?y=1)\n\n<img src='x.pdf' onerror='evil()' data-path='bad'>",
    "docs/a.md",
    undefined,
    resources,
    found,
  );
  expect(found).toMatchObject({ docBaseUsed: true });
  expect(cards.map((block) => block.text.trim())).toEqual(["docs/x.pdf", "docs/x.pdf"]);
  expect(html(cards).match(/class="recense-pdf-card"/g)).toHaveLength(2);
  expect(html(cards)).not.toMatch(/onerror|evil|src=|data-path|y=1/);
  const caption = "![a](x.pdf)\n\n## docs/x.pdf";
  const [heading] = await renderDoc(caption, "docs/a.md");
  expect((await renderDoc(caption, "docs/a.md", undefined, resources))[1]).toEqual(heading);
  expect(await renderDoc("![a](x.pdf)", "elsewhere/a.md", undefined, resources, missed)).toEqual([]);
  expect(missed).toMatchObject({ docBaseUsed: true });
});

test("card-only blocks keep their kind, markup, path and identity while mixed prose gets no PDF marker", async () => {
  const resources = new Map([["docs/x.pdf", new Map<string, string>()]]);
  const source = "![a](x.pdf)\n\n- ![a](x.pdf)\n\n> ![a](x.pdf)\n\nSee ![a](x.pdf) here.";
  const render = () => renderDoc(source, "docs/a.md", undefined, resources);
  const first = await render();
  const link = '<a class="recense-pdf-card" href="?tab=docs&#x26;doc=docs%2Fx.pdf">';
  const card =
    link +
    '<span class="recense-pdf-details"><span class="recense-pdf-fallback" dir="auto">' +
    '<span class="recense-pdf-folder"><span class="recense-pdf-folder-text">docs/</span></span>' +
    '<span class="recense-pdf-file">x.pdf</span></span></span></a>';
  const id = "doc-5231f8a1-f86c540f";
  expect(first).toMatchObject([
    { id, kind: "paragraph", pdfCard: true, text: "docs/x.pdf", html: `<p>${card}</p>` },
    { id: `${id}-2`, kind: "item", pdfCard: true, text: "docs/x.pdf", html: `<ul><li>${card}</li></ul>` },
    {
      id: `${id}-3`,
      kind: "quote",
      pdfCard: true,
      text: "\ndocs/x.pdf\n",
      html: `<blockquote>\n<p>${card}</p>\n</blockquote>`,
    },
    { kind: "paragraph", text: "See  here.", html: `<p>See ${link}</a> here.</p>` },
  ]);
  expect(first[3]).not.toHaveProperty("pdfCard");
  expect(await render()).toEqual(first);
});

test("PDF paths differing only in spaces keep distinct card ids and quotes across renders", async () => {
  const paths = ["docs/A B.pdf", "docs/A  B.pdf"];
  const resources = new Map(paths.map((path) => [path, new Map<string, string>()]));
  const render = (source: string) => renderDoc(source, "docs/plan.md", undefined, resources);
  // Markdown requires angle brackets around destinations with literal spaces.
  const cards = await render("![](<A B.pdf>)\n\n![](<A  B.pdf>)");
  expect(cards).toMatchObject(paths.map((text) => ({ text, pdfCard: true })));
  const [first, second] = cards;
  if (!first || !second) throw new Error("Missing card");
  expect(blockIdentity(first.id)).not.toBe(blockIdentity(second.id));
  const quote = makeSpan(first, 0, first.text.length);
  const remaining = await render("![](<A  B.pdf>)");
  expect(remaining[0]?.id).toBe(second.id);
  expect(placeTextSpan(remaining, quote)).toEqual({ status: "unplaced", reason: "block-gone" });
  const renamed = await renderDoc("![](<A B.pdf>)", "docs/renamed.md", undefined, resources);
  expect(placeTextSpan(renamed, quote)).toMatchObject({ status: "placed", block: renamed[0] });
});

test("a removed PDF card's quote does not move to a same-named PDF in another folder", async () => {
  const paths = ["a/report.pdf", "b/report.pdf"];
  const resources = new Map(paths.map((path) => [path, new Map<string, string>()]));
  const cards = await renderDoc("![](a/report.pdf)\n\n![](b/report.pdf)", "plan.md", undefined, resources);
  expect(cards.map((block) => block.text)).toEqual(paths);
  const [first, ...remaining] = cards;
  if (!first) throw new Error("Missing first card");
  const quote = makeSpan(first, 0, first.text.length);
  expect(placeTextSpan(remaining, quote)).toEqual({ status: "unplaced", reason: "block-gone" });
});

test("only whole paths match PDF cards across block ids, while prose still accepts a card's quote", async () => {
  const paths = ["report.pdf", "archive/report.pdf"];
  const resources = new Map(paths.map((path) => [path, new Map<string, string>()]));
  const [card, nested, mention, moved, copy] = await renderDoc(
    "![](report.pdf)\n\n![](archive/report.pdf)\n\nSee report.pdf for details.\n\n> ![](report.pdf)\n\n- ![](report.pdf)",
    "plan.md",
    undefined,
    resources,
  );
  if (!card || !nested || !mention || !moved || !copy) throw new Error("Missing card or paragraph");
  const quote = makeSpan(card, 0, card.text.length);
  expect(placeTextSpan([nested], quote)).toEqual({ status: "unplaced", reason: "block-gone" });
  expect(placeTextSpan([nested, mention], quote)).toEqual({
    status: "placed",
    block: mention,
    range: { start: 4, end: 4 + card.text.length },
  });
  expect(placeTextSpan([nested, moved], quote)).toEqual({
    status: "placed",
    block: moved,
    range: { start: 0, end: card.text.length },
  });
  expect(placeTextSpan([moved, copy], quote)).toEqual({ status: "unplaced", reason: "ambiguous" });
  for (const partial of [makeSpan(card, 0, 6), makeSpan(card, 7, card.text.length)]) {
    expect(placeTextSpan([card], partial)).toMatchObject({ status: "placed", block: card });
    expect(placeTextSpan([moved], partial)).toEqual({ status: "unplaced", reason: "block-gone" });
  }
});

test.each([
  ["paragraph", ""],
  ["item", "- "],
])("a whole %s ending in .pdf still places after more words are added", async (kind, marker) => {
  const text = "Attach the signed contract.pdf";
  const [original] = await renderDoc(`${marker}${text}`, "plan.md");
  const [edited] = await renderDoc(`${marker}${text} before Friday`, "plan.md");
  if (!original || !edited) throw new Error("Missing text block");
  expect(original).toMatchObject({ kind, text });
  expect(edited).toMatchObject({ kind, text: `${text} before Friday` });
  expect(placeTextSpan([edited], makeSpan(original, 0, text.length))).toEqual({
    status: "placed",
    block: edited,
    range: { start: 0, end: text.length },
  });
});

test("a whole paragraph quote still follows its text inside an edited paragraph", async () => {
  const [original, edited] = await renderDoc("the report\n\nSee the report for details.", "plan.md");
  if (!original || !edited) throw new Error("Missing paragraph");
  expect(placeTextSpan([edited], makeSpan(original, 0, original.text.length))).toEqual({
    status: "placed",
    block: edited,
    range: { start: 4, end: 14 },
  });
});

test("markup in a PDF card's folder stays plain text in the server fallback", async () => {
  const path = "<img onerror=bad()>/report.pdf";
  const [card] = await renderDoc(`![](${encodeURI(path)})`, "plan.md", undefined, new Map([[path, new Map()]]));
  expect(card?.text).toBe(path);
  expect(card?.html).not.toContain("<img");
});

test.each(["#", "##"])("a PDF image alone in a %s heading contributes no heading or title", async (marker) => {
  const source = `${marker} ![Spec](report.pdf)\n\n![Spec](report.pdf)`;
  const metadata = await renderMetadataBlocks(source);
  const rendered = await renderDoc(source, "plan.md", undefined, new Map([["report.pdf", new Map()]]));
  expect(markdownHeadings(rendered)).toEqual(markdownHeadings(metadata));
  expect(markdownHeadings(metadata)).toEqual([]);
  expect(markdownTitle(rendered)).toBeUndefined();
  expect(markdownTitle(metadata)).toBeUndefined();
  expect(rendered).toMatchObject([{ kind: "paragraph", text: "report.pdf", pdfCard: true }]);
});

test("a heading keeps its text and title without turning a nested PDF image into a card", async () => {
  const source = "# Design **![Spec](report.pdf)**";
  const rendered = await renderDoc(source, "plan.md", undefined, new Map([["report.pdf", new Map()]]));
  expect(markdownTitle(rendered)).toBe("Design");
  expect(html(rendered)).toBe(html(await renderMetadataBlocks(source)));
  expect(html(rendered)).not.toContain("recense-pdf-card");
});

test.each(["h1", "h2"])("a PDF image sharing an id with an %s keeps the metadata heading id", async (tag) => {
  const source = `<img id="report" src="x.pdf">\n\n<${tag} id="report">Report</${tag}>`;
  const metadata = await renderMetadataBlocks(source);
  const rendered = await renderDoc(source, "a.md", undefined, new Map([["x.pdf", new Map()]]));
  expect(rendered[0]?.html).toContain('id="user-content-report"');
  const declared = metadata.find((block) => block.kind === "heading");
  expect(declared?.html).toContain('id="heading-');
  expect(rendered.find((block) => block.kind === "heading")?.html).toBe(declared?.html);
  expect(markdownHeadings(rendered)).toEqual(markdownHeadings(metadata));
});

test("author content cannot forge a PDF card or nest one in a link", async () => {
  const resources = new Map([["x.pdf", new Map<string, string>()], ...docs] as const);
  const source = [
    "Text ![a](javascript:alert(1)//x.pdf) ![a](../../../x.pdf) ![a](%2e%2e/x.pdf) ![a](docs/b.md)",
    '[outer **![a](x.pdf)**](x.pdf) <a href="x.pdf"><span><img src="x.pdf"></span></a>',
    '<span class="recense-pdf-card" data-doc="x.pdf">fake</span> <a class="recense-pdf-card" href="x.pdf">fake</a>',
    '<embed src="x.pdf"><object data="x.pdf"></object><iframe src="x.pdf"></iframe>',
  ].join("\n\n");
  const rendered = html(await renderDoc(source, "a.md", undefined, resources));
  expect(rendered).toContain('class="user-content-recense-pdf-card"');
  expect(rendered).toContain("outer <strong><img");
  expect(rendered).not.toMatch(/class="recense-pdf-card"|javascript:|src=|data-doc|<embed|<object|<iframe/);
  const overview = 'Keep ![a](x.pdf) <img src="x.pdf">.';
  const writeup = await renderWriteup({ overview, tldr: "", decisions: null, topics: {} }, [], { docs: resources });
  for (const result of [html(writeup.sections.flatMap((s) => s.blocks)), await renderCommentHtml(overview)]) {
    expect(result).toContain("<img");
    expect(result).not.toMatch(/recense-pdf-card|href=|src=/);
  }
});
test("doc context cannot bypass hostile content isolation, including glossary and diagrams", async () => {
  const source =
    '<script>evil()</script>\n\n<img src="x" onerror="evil()">\n\n[bad](javascript:evil) <svg><title>evil</title></svg> <a href="/docs/b.md" data-docs="x">root</a>\n\n```mermaid\ngraph TD; A-->B; click A "javascript:evil()"\n```';
  const rendered = await renderWriteup(
    { overview: source, glossary: source, tldr: "", decisions: null, topics: {} },
    [],
    { docs },
  );
  const blocks = rendered.sections.flatMap((s) => s.blocks);
  expect(html(blocks)).not.toMatch(/<script|<svg|onerror|javascript:|data-docs|href=|src=/i);
  expect(blocks.filter((b) => b.kind === "diagram")).toHaveLength(2);
  expect(blocks.filter((b) => b.kind === "diagram").every((b) => b.html === "")).toBe(true);
});

test("author fragments resolve only to declared sanitized headings", async () => {
  const target = await renderDoc('<h2 id="x">Author</h2>', "docs/b.md");
  const declared = new Map([["docs/b.md", headingLookups(markdownHeadings(target))]]);
  const rendered = html(await renderDoc("[yes](b.md#x) [no](b.md#absent)", "docs/a.md", undefined, declared));
  expect(rendered).toContain('href="?tab=docs&#x26;doc=docs%2Fb.md#h-user-content-x">yes');
  expect(rendered).toContain('href="?tab=docs&#x26;doc=docs%2Fb.md">no');
  expect(rendered).not.toMatch(/href="[^"]*#x"/);
});

test("HTML doc links discard fragments", async () => {
  expect(docs.get("a b&c.html")).toEqual(new Map());
  expect(html(await renderDoc("[html](a%20b%26c.html#author)", "a.md", undefined, docs))).toContain(
    'href="?tab=docs&#x26;doc=a+b%26c.html">html',
  );
});

test("author fragments map only to their own prefixed id, never generated heading ids", async () => {
  const target = await renderDoc('<h2 id="x">One</h2><h2 id="user-content-x">Two</h2>\n\n## Generated', "docs/b.md");
  const headings = markdownHeadings(target);
  expect(headings.slice(0, 2).map((heading) => heading.id)).toEqual(["user-content-x", "user-content-user-content-x"]);
  const generated = headings[2]?.id;
  expect(generated).toMatch(/^heading-/);
  const declared = new Map([["docs/b.md", headingLookups(headings)]]);
  const rendered = html(
    await renderDoc(
      `[one](b.md#x) [two](b.md#user-content-x) [generated](b.md#${generated})`,
      "docs/a.md",
      undefined,
      declared,
    ),
  );
  expect(rendered).toContain('href="?tab=docs&#x26;doc=docs%2Fb.md#h-user-content-x">one');
  expect(rendered).toContain('href="?tab=docs&#x26;doc=docs%2Fb.md#h-user-content-user-content-x">two');
  expect(rendered).toContain('href="?tab=docs&#x26;doc=docs%2Fb.md">generated');
});

test("rendering without links does no per-path work on the doc map", async () => {
  const declared = new Map(docs);
  const keys = vi.spyOn(declared, "keys");
  const entries = vi.spyOn(declared, Symbol.iterator);
  const has = vi.spyOn(declared, "has");
  const get = vi.spyOn(declared, "get");
  await renderDoc("# No links\n\nPlain text.", "docs/a.md", undefined, declared);
  expect(keys).not.toHaveBeenCalled();
  expect(entries).not.toHaveBeenCalled();
  expect(has).not.toHaveBeenCalled();
  expect(get).not.toHaveBeenCalled();
});

test("footnote markers and links with block children receive no doc rewrite", async () => {
  const declared = new Map([
    [
      "docs/a.md",
      new Map([
        ["fn-1", "user-content-fn-1"],
        ["fnref-1", "user-content-fnref-1"],
      ]),
    ],
    ["docs/b.md", new Map<string, string>()],
  ]);
  const rendered = html(
    await renderDoc(
      'Foot[^1].\n\n[^1]: note\n\n<div><a href="b.md"><p>Block link</p></a></div>',
      "docs/a.md",
      undefined,
      declared,
    ),
  );
  expect(rendered).not.toContain("href=");
});

test("nested docs and writeup resolve identical links against their own bases", async () => {
  const declared = new Map([
    ["target.md", new Map<string, string>()],
    ["docs/nested/target.md", new Map<string, string>()],
  ]);
  const writeup = await renderWriteup({ overview: "[go](target.md)", tldr: "", decisions: null, topics: {} }, [], {
    docs: declared,
  });
  expect(html(writeup.sections.flatMap((s) => s.blocks))).toContain('doc=target.md"');
  expect(html(await renderDoc("[go](target.md)", "docs/nested/start.md", undefined, declared))).toContain(
    'doc=docs%2Fnested%2Ftarget.md"',
  );
});

test("the hardener records path dependence in file data", () => {
  const tree: HtmlRoot = {
    type: "root",
    children: [
      { type: "element", tagName: "a", properties: { href: "b.md" }, children: [{ type: "text", value: "Go" }] },
    ],
  };
  const file = { data: { docs, docBase: "docs/a.md" } as Record<string, unknown> };
  hardenLinks()(tree, file);
  expect(file.data.docBaseUsed).toBe(true);
});

test("lookup keys never become emitted fragments, including hostile and noncanonical names", async () => {
  const blocks = await renderDoc('<h2 id="x">Author</h2>\n\n## Setup\n\n## Café', "target.md");
  const headings = markdownHeadings(blocks);
  const names = headingLookups(headings);
  const docs = new Map([["target.md", names]]);
  for (const fragment of [
    "constructor",
    "__proto__",
    headings[1]?.id ?? "",
    "user-content-x",
    "cafe\u0301",
    "setup\u200b",
  ]) {
    const rendered = html(
      await renderDoc(`[miss](target.md#${encodeURIComponent(fragment)})`, "start.md", undefined, docs),
    );
    expect(rendered).toBe('<p><a href="?tab=docs&#x26;doc=target.md">miss</a></p>');
  }
  const rendered = html(await renderDoc("[go](#setup)", "target.md", undefined, docs));
  expect(rendered).toContain(`#h-${headings[1]?.id}`);
  expect(rendered).not.toContain("#setup");
});

test("C3 the hardener never emits an author's view parameter", async () => {
  const rendered = html(
    await renderDoc("[doc](b.md?view=original#part) [plain](b.md#part)", "docs/a.md", undefined, docs),
  );
  expect(rendered).toContain('href="?tab=docs&#x26;doc=docs%2Fb.md#h-user-content-part"');
  expect(rendered).not.toContain("view=");
});
