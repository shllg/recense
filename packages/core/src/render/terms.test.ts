import { LIMITS, normalizeGlossaryForm, WriteupInput } from "@recense/contract";
import { expect, test } from "vitest";
import { DOC_TERM_MATCH_STEP_BUDGET, docTermMatcher, scanDocTerms } from "./doc-terms.ts";
import { renderCommentHtml, renderDoc, renderMarkdownWithBudget, renderMetadataBlocks } from "./markdown.ts";
import { sanitizeSchema } from "./sanitize.ts";
import { phrasing, runBreaks } from "./terms.ts";
import { renderWriteup } from "./writeup.ts";

async function html(
  source: string,
  entries: { term: string; aliases?: string[] }[],
  matcher = docTermMatcher(entries, DOC_TERM_MATCH_STEP_BUDGET),
  section = "overview",
) {
  const blocks = await renderMarkdownWithBudget(
    source,
    section,
    { highlightedBytes: 0 },
    "https://github.com/example/project",
    new Map([["shot.png", "a".repeat(64)]]),
    undefined,
    "",
    undefined,
    undefined,
    matcher,
  );
  return blocks.map((block) => block.html).join("");
}
const mark = (text: string, index = 0) => `<span class="recense-term" data-recense-term="${index}">${text}</span>`;

test.each([
  ["budgeting _budget budget2 ébudget budgeté budget\u0301 BUDGET budget", "BUDGET"],
  ["budgets budget", "budgets"],
  ["budgetes budget", "budgetes"],
])("marks whole words and simple plurals once: %s", async (source, match) => {
  const rendered = await html(source, [{ term: "budget" }]);
  expect(rendered).toContain(mark(match));
  expect(rendered.match(/data-recense-term=/g)).toHaveLength(1);
});

test.each([
  ["**budget**ing budget", "budget", `<p><strong>budget</strong>ing ${mark("budget")}</p>`],
  ["re*try* retry", "retry", `<p>re<em>try</em> ${mark("retry")}</p>`],
  ["re*try* try", "try", `<p>re<em>try</em> ${mark("try")}</p>`],
  ["**re**try try", "try", `<p><strong>re</strong>try ${mark("try")}</p>`],
  ["**API**s API", "API", `<p><strong>API</strong>s ${mark("API")}</p>`],
])("rejects word fragments across inline formatting: %s", async (source, term, expected) => {
  expect(await html(source, [{ term }])).toBe(expected);
});

test.each(["tt", "strike"])("keeps <%s> inside an inline run", async (tag) => {
  expect(await html(`<${tag}>budget</${tag}>ing budget`, [{ term: "budget" }])).toBe(
    `<p><${tag}>budget</${tag}>ing ${mark("budget")}</p>`,
  );
});

test("classifies every sanitized tag as phrasing or a run break, never both", () => {
  expect(sanitizeSchema.tagNames?.length).toBeGreaterThan(0);
  for (const tag of sanitizeSchema.tagNames ?? []) {
    expect(Number(phrasing.has(tag)) + Number(runBreaks.has(tag)), tag).toBe(1);
  }
});

test.each([
  ["**budget** is set", `<p><strong>${mark("budget")}</strong> is set</p>`],
  ["the *budget*.", `<p>the <em>${mark("budget")}</em>.</p>`],
])("accepts whole words inside inline formatting: %s", async (source, expected) => {
  expect(await html(source, [{ term: "budget" }])).toBe(expected);
});

test.each([
  ["`x`budget budget", `<p><code>x</code>budget ${mark("budget")}</p>`],
  ["`.`budget", `<p><code>.</code>${mark("budget")}</p>`],
  ["budget`x` budget", `<p>budget<code>x</code> ${mark("budget")}</p>`],
  ["budget`.`", `<p>${mark("budget")}<code>.</code></p>`],
])("counts inline code as a word-boundary neighbour: %s", async (source, expected) => {
  expect(await html(source, [{ term: "budget" }])).toBe(expected);
});

test.each(["[x](https://example.com)budget budget", "budget[x](https://example.com) budget"])(
  "counts skipped links as word-boundary neighbours: %s",
  async (source) => {
    const rendered = await html(source, [{ term: "budget" }]);
    expect(rendered).toContain(` ${mark("budget")}</p>`);
    expect(rendered.match(/data-recense-term=/g)).toHaveLength(1);
  },
);

test.each(["x\n\nbudget", "budget\n\nx", "- x\n- budget", "- budget\n- x"])(
  "ends inline runs at block boundaries: %s",
  async (source) => {
    expect(await html(source, [{ term: "budget" }])).toContain(mark("budget"));
  },
);

test("matches aliases, normalized forms, whitespace runs and literal regex syntax", async () => {
  expect(await html("Allowance budget", [{ term: "budget", aliases: ["allowance"] }])).toContain(mark("Allowance"));
  expect(await html("Café\n  budget", [{ term: "  Cafe\u0301   budget " }])).toContain(mark("Café\nbudget"));
  expect(await html("aXbc a.b(c)", [{ term: "a.b(c)" }])).toContain(mark("a.b(c)"));
  expect(await html("cost-benefit", [{ term: "cost-benefit" }])).toContain(mark("cost-benefit"));
});

test("acronyms require exact case and allow simple plurals", async () => {
  expect(await html("pr Pr PRs PR", [{ term: "PR" }])).toContain(mark("PRs"));
  expect(await html("mcp Mcp MCPes MCP", [{ term: "MCP" }])).toContain(mark("MCPes"));
  expect(await html("pr budget PR", [{ term: "PR BUDGET" }, { term: "pr" }])).toContain(mark("pr", 1));
});

test.each([
  ["Café", "Cafe\u0301"],
  ["Cafe\u0301", "Café"],
  ["Cafe\u0301", "Cafe\u0301"],
  ["Cafe\u0301 résumé", "Café re\u0301sume\u0301"],
  ["Café re\u0301sume\u0301", "Cafe\u0301 résumé"],
])("matches term %s against prose %s without changing the prose characters", async (term, prose) => {
  const rendered = await html(`Before ${prose} after.`, [{ term }]);
  expect(rendered).toBe(`<p>Before ${mark(prose)} after.</p>`);
});

test("normalization keeps one form per term or alias", async () => {
  const entries = [{ term: "Café résumé", aliases: ["Resume\u0301"] }, { term: "Budget" }];
  const matcher = docTermMatcher(entries, DOC_TERM_MATCH_STEP_BUDGET);
  expect(matcher.forms).toHaveLength(3);
  expect(await html("Café résumé", entries, matcher)).toBe(`<p>${mark("Café résumé")}</p>`);
});

test("matcher forms use the contract's normalized terms and aliases", () => {
  const term = "  Cafe\u0301   budget ";
  const forms = [term, "\u0344"];
  const matcher = docTermMatcher([{ term, aliases: forms.slice(1) }], DOC_TERM_MATCH_STEP_BUDGET);
  expect(matcher.forms.map(({ codes }) => String.fromCodePoint(...codes))).toEqual(forms.map(normalizeGlossaryForm));
});

test("normalized offsets preserve text before, between and after multiple marks", async () => {
  const prose = "Préface\u0301: Cafe\u0301 and re\u0301sume\u0301. Après.";
  expect(await html(prose, [{ term: "Café" }, { term: "résumé" }])).toBe(
    `<p>Préface\u0301: ${mark("Cafe\u0301")} and ${mark("re\u0301sume\u0301", 1)}. Après.</p>`,
  );
});

test("rejects matches inside a normalized grapheme and resumes at the next code point", async () => {
  const prose = "Cafe\u0301 👩‍👧 then 👧.";
  expect(await html(prose, [{ term: "👩" }, { term: "👧" }])).toBe(`<p>Cafe\u0301 👩‍👧 then ${mark("👧", 1)}.</p>`);
});

test.each(["", "Cafe\u0301 "])("protects joined emoji independently of unrelated normalization: %j", async (prefix) => {
  expect(await html(`${prefix}👩‍👧 then 👧.`, [{ term: "👧" }])).toBe(`<p>${prefix}👩‍👧 then ${mark("👧")}.</p>`);
});

test.each(["\u200d", "\u200c"])("rejects a term followed by a grapheme joiner: %j", async (joiner) => {
  for (const prefix of ["", "Cafe\u0301 "]) {
    expect(await html(`${prefix}budget${joiner} then budget.`, [{ term: "budget" }])).toBe(
      `<p>${prefix}budget${joiner} then ${mark("budget")}.</p>`,
    );
  }
});

test("acronym fallback resumes after the shorter match instead of the rejected longer form", async () => {
  const entries = ["PR BUDGET", "pr", "budget"].map((term) => ({ term }));
  expect(await html("pr budget PR BUDGET", entries)).toBe(
    `<p>${mark("pr", 1)} ${mark("budget", 2)} ${mark("PR BUDGET")}</p>`,
  );
});

test("a rejected acronym still lets a later word inside its span match", async () => {
  const entries = ["PR BUDGET", "budget"].map((term) => ({ term }));
  expect(await html("pr budget", entries)).toBe(`<p>pr ${mark("budget", 1)}</p>`);
});

test("retries a shorter form at the same position after an inline-edge refusal", async () => {
  const entries = [{ term: "retry" }, { term: "retry budget" }];
  expect(await html("retry budget**ing**", entries)).toBe(`<p>${mark("retry")} budget<strong>ing</strong></p>`);
});

test.each(["", "Cafe\u0301 "])("retries a shorter form after a grapheme-boundary refusal: %j", async (prefix) => {
  const entries = [{ term: "retry" }, { term: "retry budget" }];
  expect(await html(`${prefix}retry budget\u200d then`, entries)).toBe(
    `<p>${prefix}${mark("retry")} budget\u200d then</p>`,
  );
});

test("an already-marked longer form keeps its position ahead of a shorter form", async () => {
  const entries = [{ term: "retry" }, { term: "retry budget" }];
  expect(await html("retry budget retry budget", entries)).toBe(`<p>${mark("retry budget", 1)} retry budget</p>`);
});

test("an inline-edge refusal marks the shorter form only when the entire node fits", async () => {
  const entries = [{ term: "retry" }, { term: "retry budget" }];
  const source = "retry budget**ing**";
  // 313 steps: 8 starts, 13 tree lookups, 1 space consumed, 2 form ends, 1 suffix check,
  // and 9 first lookups at 32 each (fold space and classify the 8 distinct word-boundary characters).
  const short = docTermMatcher(entries, 312); // One step short, even though the shorter form was found.
  expect(await html(source, entries, short)).toBe(await html(source, []));
  expect(await html("retry", entries, short, "tldr")).toBe(await html("retry", []));
  expect(await html(source, entries, docTermMatcher(entries, 313))).toBe(
    `<p>${mark("retry")} budget<strong>ing</strong></p>`,
  );
});

test("the longest form wins and matches never cross text nodes", async () => {
  const rendered = await html("retry budget budget retry budget", [{ term: "budget" }, { term: "retry budget" }]);
  expect(rendered).toContain(`${mark("retry budget", 1)} ${mark("budget")} retry budget`);
  expect(await html("retry **budget**", [{ term: "retry budget" }])).not.toContain("recense-term");
});

test("skips headings, code, links, generated issue links, media and diagrams", async () => {
  const rendered = await html(
    [
      "# Budget",
      "`Budget`",
      "```text\nBudget\n```",
      "<kbd>Budget</kbd> <samp>Budget</samp>",
      "[Budget](https://example.com)",
      "#123",
      "![Budget](shot.png)",
      "```mermaid\ngraph TD; Budget-->B\n```",
      "Budget 123",
    ].join("\n\n"),
    [{ term: "Budget" }, { term: "123" }],
  );
  expect(rendered).toContain(`${mark("Budget")} ${mark("123", 1)}`);
  expect(rendered.match(/data-recense-term=/g)).toHaveLength(2);
  expect(rendered).toContain('class="recense-media-caption">Budget');
});

test("a callout marks the first visible glossary mention instead of its hidden marker", async () => {
  const source = "> [!NOTE]\n> A note about parcels.";
  const rendered = await html(source, [{ term: "note" }]);
  expect(rendered).toContain('<span class="recense-callout-marker">[!NOTE]</span>');
  expect(rendered).toContain(`A ${mark("note")} about parcels.`);
  expect(rendered.match(/data-recense-term=/g)).toHaveLength(1);
  expect(rendered.replace(mark("note"), "note")).toBe(await html(source, []));
});

test("docs, comments and metadata never gain marks", async () => {
  expect(JSON.stringify(await renderDoc("Budget", "guide.md"))).not.toContain("recense-term");
  expect(await renderCommentHtml("Budget")).not.toContain("recense-term");
  expect(JSON.stringify(await renderMetadataBlocks("Budget"))).not.toContain("recense-term");
});

test("a shared work budget stops at the first oversized node and preserves later sections byte for byte", async () => {
  const entries = [{ term: "budget" }, { term: "a" }];
  // "Budget" takes 1 start + 6 tree lookups + 1 end + 2 first lookups (fold B, classify t) = 72.
  // The paragraph separator takes 1 start + 1 lookup + 32 to classify it. The next node needs
  // 256 + 32 * 6 for segmentation, 6 starts, 2 tree lookups, 1 end and 6 first lookups = 649.
  const matcher = docTermMatcher(entries, 754); // 72 + 34 + 649 - 1.
  const source = "Budget\n\nCafe\u0301 a\n\na";
  const rendered = await html(source, entries, matcher);
  expect(rendered).toBe(`<p>${mark("Budget")}</p><p>Cafe\u0301 a</p><p>a</p>`);
  expect(rendered.replace(mark("Budget"), "Budget")).toBe(await html(source, []));
  expect(await html("a", entries, matcher, "tldr")).toBe(await html("a", []));
  expect(await html("Budget a", entries, matcher, "decisions")).toBe(await html("Budget a", []));
});

test("acronym fallback spends the shared work budget on repeated wrong-case hits", async () => {
  const entries = [{ term: "budget" }, { term: "PR" }];
  const source = "budget\n\npr pr PR";
  // "budget": 1 start + 6 tree lookups + 1 end + 32 to classify t = 40. The newline costs 1 + 1 + 32.
  // "pr pr PR": 7 starts + 8 tree lookups + 3 ends + 4 exact checks (1 + 1 + 2) + 6 first lookups * 32 = 214.
  const matcher = docTermMatcher(entries, 287); // 40 + 34 + 214 - 1.
  const rendered = await html(source, entries, matcher);
  expect(rendered).toBe(`<p>${mark("budget")}</p><p>pr pr PR</p>`);
  expect(rendered.replace(mark("budget"), "budget")).toBe(await html(source, []));
  expect(await html("PR", entries, matcher, "tldr")).toBe("<p>PR</p>");
  // All 288 steps fit, including both refused acronyms.
  expect(await html(source, entries, docTermMatcher(entries, 288))).toBe(
    `<p>${mark("budget")}</p><p>pr pr ${mark("PR", 1)}</p>`,
  );
});

test("repeated matches of an already-marked entry spend the budget without changing text", async () => {
  const entries = [{ term: "☀" }, { term: "☁" }];
  const repeated = "☀".repeat(20);
  const source = `☀\n\n${repeated}\n\n☁`;
  // First sun: 1 start + 1 tree lookup + 1 end + 32 to classify it = 35. The newline costs 1 + 1 + 32.
  // The 20 repeats need 256 + 32 * 20 to segment, 20 starts, 39 tree lookups, 20 ends and 19 suffix checks.
  const matcher = docTermMatcher(entries, 1062); // 35 + 34 + 994 - 1.
  const rendered = await html(source, entries, matcher);
  expect(rendered).toBe(`<p>${mark("☀")}</p><p>${repeated}</p><p>☁</p>`);
  expect(rendered.replace(mark("☀"), "☀")).toBe(await html(source, []));
  expect(matcher.remaining).toBe(0);
  expect(await html("☁", entries, matcher, "tldr")).toBe("<p>☁</p>");
});

test("a typical twelve-term glossary fits the maximum writeup budget and marks its last section", async () => {
  const glossary = [
    "budget",
    "retry",
    "queue",
    "cache",
    "worker",
    "lease",
    "route",
    "token",
    "scope",
    "batch",
    "entry",
    "limit",
  ].map((term) => ({ term, definition: "A synthetic definition." }));
  const prose = "This section explains the proposed change. ".repeat(40);
  const fullText = prose.repeat(Math.ceil(LIMITS.writeupBytes / prose.length)).slice(0, LIMITS.writeupBytes);
  const matcher = docTermMatcher(glossary, DOC_TERM_MATCH_STEP_BUDGET);
  expect(
    scanDocTerms(
      matcher,
      fullText,
      (start, length) => ({ start, finish: start + length }),
      new Set(),
      () => false,
      () => {},
      false,
    ),
  ).toBe(true);
  const rendered = await renderWriteup(
    WriteupInput.parse({
      overview: prose,
      tldr: prose,
      decisions: "",
      topics: { final: { why: "budget" } },
      glossary,
    }),
    [{ slug: "final", title: "Final", importance: 10, summary: "Last section." }],
  );
  expect(rendered.sections.at(-1)?.key).toBe("t-final-why");
  expect(rendered.sections.at(-1)?.blocks[0]?.html).toBe(`<p>${mark("budget")}</p>`);
});

test("writeup skips a node with 31 consecutive combining marks and still marks a run of 30", async () => {
  const run = `x${"\u0316".repeat(15)}${"\u0301".repeat(15)}`;
  const overview = `budget ${run}\u0301`;
  const tldr = `${run} budget`;
  const rendered = await renderWriteup(
    {
      overview,
      tldr,
      decisions: "",
      topics: {},
      glossary: [{ term: "budget", definition: "A synthetic definition." }],
    },
    [],
  );
  expect(rendered.sections.find((section) => section.key === "overview")?.blocks[0]?.html).toBe(`<p>${overview}</p>`);
  expect(rendered.sections.find((section) => section.key === "tldr")?.blocks[0]?.html).toBe(
    `<p>${run} ${mark("budget")}</p>`,
  );
});

test("450 forms with a common symbol prefix exhaust the writeup budget in the overview", async () => {
  const symbol = "⊕";
  const prefix = symbol.repeat(99);
  const form = (index: number) => prefix + String.fromCharCode(0x2500 + index);
  const glossary = Array.from({ length: 50 }, (_, index) => ({
    term: form(index * 9),
    aliases: Array.from({ length: 8 }, (_, alias) => form(index * 9 + alias + 1)),
    definition: "A synthetic definition.",
  }));
  // Each position with at least 100 symbols left takes 1 start and 100 tree lookups.
  const source = { overview: symbol.repeat(100_000), tldr: form(0), decisions: "", topics: {} };
  expect(await html(source.tldr, glossary)).toBe(`<p>${mark(source.tldr)}</p>`);
  const baseline = await renderWriteup(source, []);
  const rendered = await renderWriteup(WriteupInput.parse({ ...source, glossary }), []);
  const tldr = baseline.sections.find((section) => section.key === "tldr");
  expect(tldr?.blocks[0]?.html).toBe(`<p>${source.tldr}</p>`);
  expect(rendered.sections.find((section) => section.key === "tldr")).toEqual(tldr);
});
