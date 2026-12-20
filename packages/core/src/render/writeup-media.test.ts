import type { WriteupInput } from "@recense/contract";
import { expect, test } from "vitest";
import { type RenderEffects, renderDoc } from "./markdown.ts";
import { normalizeText } from "./normalize.ts";
import { renderWriteup } from "./writeup.ts";

const media = new Map([["media/listed.png", "a".repeat(64)]]);
const source = (overview: string): WriteupInput => ({ overview, tldr: "", decisions: "", topics: {} });

test.each([
  ['<pre><code class="language-js"><img src="missing.png">const x=1</code></pre>', "code"],
  ['<pre><code class="language-mermaid"><img src="missing.png">graph TD; A-->B</code></pre>', "diagram"],
  ["```mermaid\ngraph TD; A[\"<img src='missing.png'>\"]\n```", "diagram"],
])("does not report images removed from %j", async (overview, kind) => {
  const effects: RenderEffects = {};
  const input = source(overview);
  const rendered = await renderWriteup(input, [], { effects });
  expect([...(effects.unlistedMedia ?? [])]).toEqual([]);
  expect(rendered.sections[0]?.blocks).toHaveLength(1);
  expect(rendered.sections[0]?.blocks[0]?.kind).toBe(kind);
  expect(rendered.sections[0]?.blocks[0]?.html).not.toContain("<img");
  expect(rendered).toEqual(await renderWriteup(input, []));
});

test.each([
  ["media//x.png", "media//x.png"],
  ["media/./x.png", "media/./x.png"],
  ["%2e/media/x.png", "./media/x.png"],
])("reports malformed path %s even when the corrected path is listed", async (path, normalized) => {
  const effects: RenderEffects = {};
  const input = source(`Screenshot: ![Before](${path})`);
  const media = new Map([["media/x.png", "a".repeat(64)]]);
  const rendered = await renderWriteup(input, [], { media, effects });
  expect([...(effects.unlistedMedia ?? [])]).toEqual([normalized]);
  expect(rendered.sections[0]?.blocks[0]?.html).toBe('<p>Screenshot: <img alt="Before"></p>');
  expect(rendered).toEqual(await renderWriteup(input, [], { media }));
});

test.each([
  ["media/a%20b.png", "media/a b.png"],
  ["media/a.png?x=1#y", "media/a.png"],
  ["media/listed.png", "media/listed.png"],
])("resolves listed path %s with unchanged HTML", async (src, path) => {
  const effects: RenderEffects = {};
  const input = source(`Screenshot: ![Before](${src})`);
  const media = new Map([[path, "a".repeat(64)]]);
  const rendered = await renderWriteup(input, [], { media, effects });
  expect([...(effects.unlistedMedia ?? [])]).toEqual([]);
  expect(rendered.sections[0]?.blocks[0]?.html).toBe(
    '<p>Screenshot: <span class="recense-media"><img src="/api/v1/media/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" alt="Before" loading="lazy" decoding="async"><span class="recense-media-caption">Before</span></span></p>',
  );
  expect(rendered).toEqual(await renderWriteup(input, [], { media }));
});

test("keeps unlisted images in labelled topic example rows", async () => {
  const input: WriteupInput = {
    ...source(""),
    topics: { example: { why: "Synthetic example", example: "Before: ![Before](media/missing.png)\nAfter: fixed" } },
  };
  const topics = [{ slug: "example", title: "Example", summary: "Synthetic", importance: 10 }];
  const effects: RenderEffects = {};
  const rendered = await renderWriteup(input, topics, { effects });
  expect([...(effects.unlistedMedia ?? [])]).toEqual(["media/missing.png"]);
  expect(rendered.sections.find((section) => section.key === "t-example-example")?.blocks[0]?.html).toBe(
    '<p class="recense-example-rows"><span class="recense-example-row"><span class="recense-example-label">Before:</span><span class="recense-example-value"> <img alt="Before"></span></span>\n<span class="recense-example-row"><span class="recense-example-label">After:</span><span class="recense-example-value"> fixed</span></span></p>',
  );
  expect(rendered).toEqual(await renderWriteup(input, topics));
});

test("shares one ordered set across sections and subsequent renders", async () => {
  const paths = new Set<string>();
  const effects: RenderEffects = { unlistedMedia: paths };
  await renderWriteup({ ...source("![A](media/a.png)"), tldr: "![B](media/b.png)" }, [], { effects });
  await renderWriteup(source("![B](media/b.png) ![C](media/c.png)"), [], { effects });
  expect(effects.unlistedMedia).toBe(paths);
  expect([...paths]).toEqual(["media/a.png", "media/b.png", "media/c.png"]);
});

test.each([
  ["![Before](media/missing.png)", ["media/missing.png"]],
  ["![Before](./media/missing.png)", ["media/missing.png"]],
  ["![a][ref]\n\n[ref]: media/missing.png", ["media/missing.png"]],
  ['<img src="media/missing.png" alt="x">', ["media/missing.png"]],
  ["![a](media/missing.png) ![b](./media/missing.png)", ["media/missing.png"]],
  ["![a](media/z.png) ![b](media/a.png) ![c](media/z.png)", ["media/z.png", "media/a.png"]],
  ["![a](media/listed.png)", []],
  ["![a](./media/listed.png)", []],
  ["![a](https://example.com/a.png)", []],
  ["![a](http://example.com/a.png)", []],
  ["![a](data:image/png;base64,AAAA)", []],
  ["![a](../x.png)", []],
  ["<img src=x onerror=alert(1)>", ["x"]],
  ['<img src="javascript:alert(1)" alt="x">', []],
  ['<img src="media/\u001b[31m.png" alt="x">', []],
  ['<img src="media/\u0001.png" alt="x">', []],
  ["![a](media/%1b[31m.png)", []],
  ['<img src="media/\u009b31m.png" alt="x">', ["media/\u009b31m.png"]],
] satisfies [string, string[]][])("reports only unlisted local paths in %j", async (overview, expected) => {
  const effects: RenderEffects = {};
  const input = source(`Screenshot: ${overview}`);
  const rendered = await renderWriteup(input, [], { media, effects });
  expect([...(effects.unlistedMedia ?? [])]).toEqual(expected);
  expect(rendered).toEqual(await renderWriteup(input, [], { media }));
  const html = rendered.sections
    .flatMap((section) => section.blocks)
    .map((block) => block.html)
    .join("");
  expect(html).not.toMatch(/onerror|javascript:|data:|https?:/);
  for (const control of ["\u001b", "\u0001", "\u009b"]) expect(html).not.toContain(control);
  if (overview.includes("listed.png") && !overview.includes("missing.png")) {
    expect(html).toContain(`/api/v1/media/${"a".repeat(64)}`);
  } else {
    expect(html).not.toContain("src=");
    expect(html).toContain("<img");
  }
});

test("reports unlisted media when no media map is supplied", async () => {
  const effects: RenderEffects = {};
  const input = source("![Before](media/missing.png)");
  const rendered = await renderWriteup(input, [], { effects });
  expect([...(effects.unlistedMedia ?? [])]).toEqual(["media/missing.png"]);
  expect(rendered).toEqual(await renderWriteup(input, []));
  // An image-only paragraph without a resolved source has no visible block today.
  expect(rendered.sections[0]?.blocks).toEqual([]);
});

test.each([false, true])("collects every section and deduplicates across them (glossary list: %s)", async (list) => {
  const image = (name: string) => `![Before](media/${name}.png)`;
  const input: WriteupInput = {
    overview: image("overview"),
    tldr: image("tldr"),
    whyItMatters: image("whyItMatters"),
    // The verdict is accepted but never rendered, so its media is not collected.
    review: { level: "skim", reason: image("review") },
    checked: image("checked"),
    notChecked: image("notChecked"),
    outOfScope: image("outOfScope"),
    whereToLook: image("whereToLook"),
    context: image("context"),
    decisions: image("decisions"),
    glossary: list
      ? [{ term: "Screenshot", definition: `${image("glossary")} ${image("overview")}` }]
      : `${image("glossary")} ${image("overview")}`,
    topics: { example: { why: image("why"), example: image("example"), body: `${image("body")} ${image("why")}` } },
  };
  const topics = [{ slug: "example", title: "Example", summary: "Synthetic", importance: 10 }];
  const effects: RenderEffects = {};
  const rendered = await renderWriteup(input, topics, { effects });
  expect([...(effects.unlistedMedia ?? [])]).toEqual(
    [
      "tldr",
      "whyItMatters",
      "checked",
      "notChecked",
      "overview",
      "outOfScope",
      "whereToLook",
      "context",
      "decisions",
      "glossary",
      "why",
      "example",
      "body",
    ].map((name) => `media/${name}.png`),
  );
  expect(rendered).toEqual(await renderWriteup(input, topics));
});

test("hostile HTML and diagrams in the overview and glossary keep the same sanitized output", async () => {
  const hostile = [
    "<script>alert(1)</script>",
    "<img src=x onerror=alert(1)>",
    "[Unsafe](javascript:alert(1))",
    '<div onclick="alert(1)">Raw HTML</div>',
    '<svg onload="alert(1)"><circle /></svg>',
    '```mermaid\ngraph TD; A-->B; click A "javascript:alert(1)"\n```',
  ].join("\n\n");
  const input = { ...source(hostile), glossary: hostile };
  const effects: RenderEffects = {};
  const rendered = await renderWriteup(input, [], { effects });
  expect([...(effects.unlistedMedia ?? [])]).toEqual(["x"]);
  expect(rendered).toEqual(await renderWriteup(input, []));
  const blocks = rendered.sections.flatMap((section) => section.blocks);
  expect(blocks.map((block) => block.html).join("")).not.toMatch(/<(script|svg)|\son\w+=|javascript:/);
  expect(blocks.filter((block) => block.kind === "diagram")).toHaveLength(2);
});

test("Markdown docs may report the effect without changing their rendered output", async () => {
  const effects: RenderEffects = {};
  const markdown = "![Before](media/missing.png)";
  const rendered = await renderDoc(markdown, "doc.md", undefined, undefined, effects);
  expect([...(effects.unlistedMedia ?? [])]).toEqual(["media/missing.png"]);
  expect(rendered).toEqual(await renderDoc(markdown, "doc.md"));
});

const path = "media/listed.png";
const pair = "![Before](before.png) ![After](media/listed.png)";
const shots = new Map([...media, ["before.png", "b".repeat(64)], ["other.png", "c".repeat(64)]] as const);
const mediaSizes = new Map([...shots.values()].map((sha) => [sha, { width: 300, height: 200 }]));
const point = { x: 10, y: 30, note: "Title" };
const box = { x: 60, y: 150, width: 240, height: 50, note: "Save moved" };
const mediaPins = new Map([[path, [point, box]]]);

test("pins the After image, keeping Wipe, literal note text and paragraph structure", async () => {
  const overview = `${pair}\nThe button moved.`;
  const result = await renderWriteup(source(overview), [], { media: shots, mediaSizes, mediaPins });
  const block = result.sections[0]?.blocks[0];
  expect(result).not.toHaveProperty("mediaPins");
  expect(block?.html).toContain("recense-media-pair recense-media-wipe");
  expect(block?.html).toContain('recense-media-sized recense-media-pinned"');
  expect(block?.html).toContain(
    'height="200"><span class="recense-media-pins" aria-hidden="true"><span class="recense-media-pin" data-recense-pin="3.333 15 0 0" data-recense-pin-number="1"></span><span class="recense-media-pin" data-recense-pin="20 75 80 25" data-recense-pin-number="2"></span></span><span class="recense-media-caption">After',
  );
  expect(block?.html).toContain(
    'recense-media-effect">The button moved.</span> <span class="recense-media-pin-notes"><span class="recense-media-pin-note" data-recense-pin-number="1"><span class="recense-media-pin-number">1</span> <span class="recense-media-pin-text">Title</span>',
  );
  expect(block?.html).toMatch(/Save moved<\/span><\/span><\/span><\/p>$/);
  expect(block?.html).not.toContain("style=");
  expect(normalizeText(block?.text ?? "")).toBe("Before After The button moved. 1 Title 2 Save moved");
  expect((await renderDoc(overview, "plan.md", undefined, undefined, {}, shots, mediaSizes))[0]?.html).not.toContain(
    "recense-media-pin",
  );
});

test("each viewport keeps its notes, and unpaired images list theirs in image order", async () => {
  const views = ["wide", "small"]
    .map((name, i) => `![Before, ${name}](before.png) ![After, ${name}](${i ? "other.png" : path})`)
    .join("\n");
  const input = source(`${views}\nEffect.\n\n![One](other.png) ![Two](media/listed.png)`);
  const result = await renderWriteup(input, [], {
    media: shots,
    mediaSizes,
    mediaPins: new Map([
      [path, [point]],
      ["other.png", [box]],
    ]),
  });
  const [group, row] = result.sections[0]?.blocks ?? [];
  expect(normalizeText(group?.text ?? "")).toBe(
    "Before, wide After, wide 1 Title Before, small After, small 1 Save moved Effect.",
  );
  expect(normalizeText(row?.text ?? "")).toBe("One Two 1 Save moved 1 Title");
  expect(group?.html).toMatch(
    /data-recense-view="wide".*Title<\/span><\/span><\/span><\/span>\s*<span class="recense-media-view .*data-recense-view="small".*Save moved<\/span><\/span><\/span><\/span>\s*<span class="recense-media-effect">Effect\./s,
  );
  expect(row?.html).toMatch(/Two<\/span><\/span>.*Save moved.*Title/s);
});

test("a screenshot separates its caption and numbered notes in block text", async () => {
  const result = await renderWriteup(source(`![Shot](${path})`), [], {
    media,
    mediaSizes,
    mediaPins: new Map([
      [
        path,
        [
          { ...point, note: "Limit increased to 10" },
          { ...box, note: "Keep changes" },
        ],
      ],
    ]),
  });
  expect(normalizeText(result.sections[0]?.blocks[0]?.text ?? "")).toBe("Shot 1 Limit increased to 10 2 Keep changes");
});

test("ignores pins in Before, Diff and running text, including unsized pins", async () => {
  const effects: RenderEffects = {};
  const input = source(`![Before](${path}) ![After](before.png) ![Diff](${path})\n\nSee ![Title](${path})`);
  const result = await renderWriteup(input, [], { media: shots, effects, mediaPins });
  expect(effects.droppedPins).toBeUndefined();
  expect(result).toEqual(await renderWriteup(input, [], { media: shots }));
});

test("reports outside and unsized pins once in first-seen order and preserves numbering", async () => {
  const effects: RenderEffects = {};
  const overview = `![One](${path})\n\n![Two](other.png)`;
  const input = { ...source(overview), tldr: overview };
  const result = await renderWriteup(input, [], {
    media: shots,
    effects,
    mediaSizes: new Map([["a".repeat(64), { width: 300, height: 200 }]]),
    mediaPins: new Map([
      ["other.png", [point, box]],
      [path, [{ ...box, x: 61 }, point, { ...point, y: 201 }]],
    ]),
  });
  const [one, two] = result.sections[0]?.blocks ?? [];
  expect(one?.html).toContain('data-recense-pin-number="2"');
  expect(one?.html).not.toContain('data-recense-pin-number="1"');
  expect(two?.html).not.toContain("recense-media-pin");
  expect(effects.droppedPins).toEqual([
    { path, pin: 1, reason: "outside" },
    { path, pin: 3, reason: "outside" },
    { path: "other.png", pin: 1, reason: "unsized" },
    { path: "other.png", pin: 2, reason: "unsized" },
  ]);
});

test("only kept pins affect a screenshot's identity", async () => {
  const id = async (pins?: (typeof point)[]) =>
    (
      await renderWriteup(source(`![Shot](${path})`), [], {
        media,
        mediaSizes,
        mediaPins: pins && new Map([[path, pins]]),
      })
    ).sections[0]?.blocks[0]?.id;
  const original = await id();
  expect(await id([{ ...point, x: 301 }])).toBe(original);
  const pinned = await id([point]);
  expect(pinned).not.toBe(original);
  expect(await id([{ ...point, x: 301 }, point])).not.toBe(pinned);
  expect(await id([point, { ...point, x: 301 }])).toBe(pinned);
  expect(await id([{ ...point, x: 11 }])).not.toBe(pinned);
  expect(await id([{ ...point, note: "Edit" }])).not.toBe(pinned);
});

test("raw HTML cannot forge pin layers, markers or notes in the writeup or glossary", async () => {
  const forged =
    '<span class="recense-media-pins"><span class="recense-media-pin" data-recense-pin="0 0 100 100" data-recense-pin-number="1"></span></span>' +
    '<span class="recense-media-pin-notes">Fake</span>';
  const result = await renderWriteup({ ...source(forged), glossary: forged }, [], { media, mediaSizes, mediaPins });
  for (const key of ["overview", "glossary"]) {
    const html = result.sections.find((section) => section.key === key)?.blocks[0]?.html;
    expect(html).toContain('<span class="user-content-recense-media-pins">');
    expect(html).toContain('<span class="user-content-recense-media-pin"></span>');
    expect(html).toContain('<span class="user-content-recense-media-pin-notes">Fake</span>');
    expect(html).not.toMatch(/data-recense-pin|recense-media-pinned|class="recense-media-pin/);
  }
});

test("pin notes stay plain text even with markup, glossary terms and issue references", async () => {
  const notes = [
    "<script>alert(1)</script>",
    "<img src=x onerror=alert(1)>",
    "[x](javascript:alert(1))",
    "**bold**",
    "<svg onload=alert(1)>",
    'click A "javascript:alert(1)"',
    "Save #42",
  ];
  const input = { ...source(`![Shot](${path})`), glossary: [{ term: "Save", definition: "An action" }] };
  const result = await renderWriteup(input, [], {
    media,
    mediaSizes,
    repoUrl: "https://example.com/team/app",
    mediaPins: new Map([[path, notes.map((note) => ({ ...point, note }))]]),
  });
  const block = result.sections[0]?.blocks[0];
  for (const note of notes) expect(block?.text).toContain(note);
  expect(block?.html?.match(/<img /g)).toHaveLength(1);
  expect(block?.html).not.toMatch(/<(script|svg|strong|a )|recense-term|style=/);
});
