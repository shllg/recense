import type { TopicMeta, WriteupInput } from "@recense/contract";
import { fromHtml } from "hast-util-from-html";
import { describe, expect, test, vi } from "vitest";
import { blockText, type HtmlElement, visitElements } from "./blocks.ts";
import { blockHash } from "./hash.ts";
import { renderMarkdownWithBudget } from "./markdown.ts";
import { mediaLabel } from "./media-view.ts";
import { normalizeText } from "./normalize.ts";
import { markRemovedMediaSources } from "./removed-media.ts";
import { renderWriteup } from "./writeup.ts";

vi.mock("hast-util-from-html", { spy: true });

const shaA = "a".repeat(64);
const shaB = "b".repeat(64);
const media = new Map([
  ["media/a.png", shaA],
  ["media/b.png", shaB],
  ["media/x.png", "c".repeat(64)],
  ["media/demo.mp4", shaB],
]);
const render = (md: string, map: ReadonlyMap<string, string> | null = media) =>
  renderMarkdownWithBudget(md, "overview", { highlightedBytes: 0 }, undefined, map ?? undefined);
const html = async (md: string) => (await render(md)).map((block) => block.html).join("\n");

describe("removed writeup media", () => {
  const image = `/api/v1/media/${shaA}`;
  const recording = `/api/v1/media/${shaB}`;
  const removed = new Set([shaA, shaB]);

  test("does not parse a block without an exact removed source", () => {
    vi.mocked(fromHtml).mockClear();
    const kept = `<span class="recense-media"><img src="${image}"></span> src="${recording}?x"`;
    expect(markRemovedMediaSources(kept, new Set([shaB]))).toBe(kept);
    expect(fromHtml).not.toHaveBeenCalled();
    expect(markRemovedMediaSources(kept, removed)).toContain(`data-removed="${shaA}"`);
    expect(fromHtml).toHaveBeenCalledOnce();
  });

  test("preserves both stored pre newlines and the quote text of the same list item", async () => {
    const [block] = await render("- Intro<pre>&#10;&#10;sample</pre> ![Shot](media/a.png)");
    if (!block) throw new Error("Missing list item");
    expect(block.html).toContain("<pre>\n\nsample</pre>");
    const after = markRemovedMediaSources(block.html, removed);
    expect(after).toBe(block.html.replace(`src="${image}"`, `data-removed="${shaA}"`));
    expect(blockText(after)).toBe(block.text);
    expect(normalizeText(blockText(after))).toBe("Intro sample Shot");
  });

  test("marks legacy media and leaves literal source text in a link title and body alone", () => {
    const other = `<a title='src="${image}"'>🖼 src="${image}"</a>`;
    const before = `${other}<span class="emend-media"><img alt="Shot"\nsrc="${image}"></span>`;
    const after = markRemovedMediaSources(before, removed);
    expect(after).toBe(`${other}<span class="emend-media"><img alt="Shot"\ndata-removed="${shaA}"></span>`);
    expect(after.length).toBeLessThan(before.length);
  });

  test("splices only wrapped media even with raw hostile HTML and source lookalikes nearby", () => {
    const raw = `<script>let s = 'src="${image}"'</script><img src="${image}" onerror=bad()>`;
    const link = `<a href='javascript:bad()'>src="${recording}"</a>`;
    const pair = (first: string, second: string) =>
      `${raw}<span class="recense-media"><img ${first}></span>${link}<span class="recense-media"><video ${second} controls></video></span>`;
    const before = pair(`src="${image}"`, `src="${recording}"`);
    expect(markRemovedMediaSources(before, removed)).toBe(pair(`data-removed="${shaA}"`, `data-removed="${shaB}"`));
  });

  test("keeps a link title, quoted source and code sample intact beside a removed image", async () => {
    const before = await html(
      `[Example](https://example.com "<img") " src="${image}" \`<video src="${recording}">\` ![Shot](media/a.png)`,
    );
    expect(before).toContain('title="<img"');
    expect(blockText(before)).toContain(`" src="${image}" <video src="${recording}">`);
    const after = markRemovedMediaSources(before, removed);
    expect(after).toBe(before.replace(`<img src="${image}"`, `<img data-removed="${shaA}"`));
    expect(blockText(after)).toBe(blockText(before));
  });

  test("changes only the two sources in sanitized HTML with hostile neighbours and captions", async () => {
    const before = await html(
      'Start <script>alert(1)</script><svg onload="bad()"></svg> [bad](javascript:alert(1)) ' +
        '<span class="recense-media" onclick="bad()"><img src="media/a.png" onerror="bad()" alt="&lt;script&gt;"></span> ' +
        '<img src="media/demo.mp4" alt="&quot; onerror=bad() &lt;svg&gt;" data-removed="fake"> ' +
        "![Kept](media/x.png) <strong>End</strong>",
    );
    visitElements(fromHtml(before, { fragment: true }), (node) => {
      expect(["script", "svg"]).not.toContain(node.tagName);
      expect(Object.keys(node.properties).some((key) => /^on/i.test(key))).toBe(false);
      expect(node.properties.href).toBeUndefined();
      expect(node.properties.dataRemoved).toBeUndefined();
    });
    expect(before).toContain(`<img src="${image}"`);
    expect(before).toContain(`<video src="${recording}"`);
    expect(before).toContain('class="user-content-recense-media"');
    const after = markRemovedMediaSources(before, removed);
    expect(after).toBe(
      before
        .replace(`src="${image}"`, `data-removed="${shaA}"`)
        .replace(`src="${recording}"`, `data-removed="${shaB}"`),
    );
    expect(blockText(after)).toBe(blockText(before));
    expect(after.length).toBeLessThan(before.length);
    expect(markRemovedMediaSources(after, removed)).toBe(after);
  });

  test("requires an exact URL and a direct recense-media span parent", () => {
    const other =
      `<img src="${image}"><div class="recense-media"><img src="${image}"></div>` +
      `<span class="recense-media"><em><img src="${image}"></em><img src="${image}?x"></span>`;
    const before = `${other}<span class="recense-media"><video src="${recording}"></video></span>`;
    expect(markRemovedMediaSources(before, removed)).toBe(
      `${other}<span class="recense-media"><video data-removed="${shaB}"></video></span>`,
    );
  });
});

describe("writeup media", () => {
  test("resolves a declared image, wraps it with a caption and keeps lazy loading", async () => {
    const blocks = await render("![Before](media/a.png)");
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.html).toBe(
      `<p class="recense-media-row"><span class="recense-media"><img src="/api/v1/media/${shaA}" alt="Before" loading="lazy" decoding="async"><span class="recense-media-caption">Before</span></span></p>`,
    );
    expect(blocks[0]?.text).toBe("Before");
    expect(blocks[0]?.kind).toBe("paragraph");
  });

  test("uses the file name when the alt text is empty", async () => {
    const blocks = await render("![](media/a.png)");
    expect(blocks[0]?.html).toContain('<span class="recense-media-caption">a.png</span>');
    expect(blocks[0]?.text).toBe("a.png");
  });

  test("renders nothing as an image without a media map", async () => {
    const blocks = await render("![Before](media/a.png) text", null);
    expect(blocks.map((block) => block.html).join("")).toBe('<p><img alt="Before"> text</p>');
  });

  test.each([
    ["javascript: URL", "javascript:alert(1)"],
    ["data: URL", "data:image/png;base64,AAAA"],
    ["parent traversal", "../media/a.png"],
    ["leading slash", "/media/a.png"],
    ["encoded traversal", "media/%2e%2e/x.png"],
    ["encoded slash", "media%2Fa.png"],
    ["backslash", "media%5Ca.png"],
    ["invalid escape", "media/%zz.png"],
    ["encoded NUL", "media/a%00.png"],
    ["undeclared path", "media/c.png"],
    ["scheme-like path", "x:media/a.png"],
  ])("does not resolve %s", async (_name, src) => {
    const out = await html(`<img src="${src}" alt="x">\n\n![x](<${src}>)`);
    expect(out).not.toMatch(/src=/);
    expect(out).not.toContain("recense-media");
    expect(out).not.toContain("/api/v1/media/");
  });

  test.each(["media/a.png?x#y", "./media/a.png", "media/a.png#frag", "media/%61.png"])("resolves %s", async (src) => {
    expect(await html(`<img src="${src}" alt="x">`)).toContain(`src="/api/v1/media/${shaA}"`);
  });

  test("strips event handlers and other attributes but still resolves", async () => {
    const out = await html('<img src="media/a.png" alt="A" onerror="alert(1)" style="x:y" srcset="evil 2x">');
    expect(out).toContain(`src="/api/v1/media/${shaA}"`);
    expect(out).not.toMatch(/onerror|style=|srcset|alert/);
  });

  test("keeps author classes prefixed so they cannot forge the generated ones", async () => {
    const out = await html(
      '<img src="media/a.png" class="recense-media" alt="x">\n\n<span class="recense-media recense-media-row">raw</span>\n\n<p class="recense-media-row">text</p>',
    );
    expect(out).toContain('class="user-content-recense-media"');
    expect(out).toContain('<span class="user-content-recense-media user-content-recense-media-row">raw</span>');
    expect(out).toContain('<p class="user-content-recense-media-row">text</p>');
    expect(out.match(/class="recense-media"/g)).toHaveLength(1);
  });

  test("keeps hostile neighbours inert next to a media image", async () => {
    const out = await html(
      '<script>alert(1)</script>\n\n<svg onload="x"><circle/></svg>\n\n[bad](javascript:alert(1)) ![ok](media/a.png)',
    );
    expect(out).not.toMatch(/<script|<svg|javascript:|onload/i);
    expect(out).toContain(`src="/api/v1/media/${shaA}"`);
  });

  test("resolves an image in a link and keeps the link hardened", async () => {
    const out = await html("[![Shot](media/a.png)](https://example.com/page)");
    expect(out).toContain('<a href="https://example.com/page" rel="noopener noreferrer nofollow" target="_blank">');
    expect(out).toContain(`src="/api/v1/media/${shaA}"`);
  });

  test.each([
    "https://example.com/x.png",
    `http://127.0.0.1:3636/api/v1/media/${shaA}`,
    `https://example.com/api/v1/media/${shaA}`,
    `/api/v1/media/${shaA}`,
  ])("drops the absolute image source %s even with media declared", async (src) => {
    const out = await html(`see ![Remote](${src})\n\n<img src="${src}" alt="raw">`);
    expect(out).not.toContain("src=");
    expect(out).not.toContain("recense-media");
  });

  test("still resolves a declared relative path next to dropped absolute sources", async () => {
    const out = await html("![a](https://example.com/x.png) ![b](media/a.png)");
    expect(out.match(/src=/g)).toHaveLength(1);
    expect(out).toContain(`src="/api/v1/media/${shaA}"`);
  });

  test("marks a paragraph of only images as a row, but not one with text", async () => {
    const two = await html("![Before](media/a.png) ![After](media/b.png)");
    expect(two).toContain('<p class="recense-media-row recense-media-pair">');
    expect(two.match(/<span class="recense-media">/g)).toHaveLength(2);
    const mixed = await html("See ![Before](media/a.png) here");
    expect(mixed).not.toContain("recense-media-row");
    expect(mixed).toContain('<span class="recense-media">');
    expect(await html("See ![icon](media/a.png) here. ".repeat(4))).not.toContain("recense-media-row");
    const unresolved = await html("![Before](media/c.png)");
    expect(unresolved).not.toContain("recense-media-row");
  });

  test("changes the block id when the image hash changes and keeps it otherwise", async () => {
    const md = "![Before](media/a.png)";
    const first = (await render(md))[0]?.id;
    expect((await render(md))[0]?.id).toBe(first);
    const reshot = new Map(media).set("media/a.png", "d".repeat(64));
    expect((await render(md, reshot))[0]?.id).not.toBe(first);
    expect((await render("![After](media/a.png)"))[0]?.id).not.toBe(first);
    expect((await render("![Before](media/b.png)"))[0]?.id).not.toBe(first);
    expect(first).toMatch(/^overview-[0-9a-f]{8}$/);
  });
});

describe("renderWriteup media", () => {
  const topics: TopicMeta[] = [{ slug: "ui", title: "UI", importance: 1, summary: "UI." }];
  const writeup = {
    overview: "![Overview shot](media/a.png)",
    tldr: "No image.",
    decisions: null,
    glossary: "![Glossary shot](media/b.png)",
    topics: { ui: { why: "![Before](media/a.png) ![After](media/b.png)" } },
  } as WriteupInput;

  test("resolves images in every section, including the glossary", async () => {
    const rendered = await renderWriteup(writeup, topics, { media });
    const byKey = Object.fromEntries(rendered.sections.map((s) => [s.key, s.blocks.map((b) => b.html).join("")]));
    expect(byKey.overview).toContain(`/api/v1/media/${shaA}`);
    expect(byKey.glossary).toContain(`/api/v1/media/${shaB}`);
    expect(byKey["t-ui-why"]).toContain("recense-media-row");
    expect(byKey.tldr).not.toContain("<img");
  });

  test("renders a declared MP4 with native controls and anchors its caption to the recording", async () => {
    const input = { ...writeup, overview: "![Walkthrough](media/demo.mp4?preview#t=1)" };
    const overview = async (map: Map<string, string>) =>
      (await renderWriteup(input, topics, { media: map })).sections.find((s) => s.key === "overview")?.blocks[0];
    const block = await overview(media);
    expect(block?.html).toBe(
      `<p class="recense-media-row"><span class="recense-media recense-media-recording"><video src="/api/v1/media/${shaB}" controls preload="metadata" playsinline aria-label="Walkthrough"></video><span class="recense-media-caption">Walkthrough</span></span></p>`,
    );
    expect(block?.text).toBe("Walkthrough");
    const rerecorded = await overview(new Map(media).set("media/demo.mp4", shaA));
    expect(rerecorded?.text).toBe(block?.text);
    expect(rerecorded?.id).not.toBe(block?.id);
  });

  test("strips author video and source elements and hardens raw markup around a recording", async () => {
    const out = await html(
      [
        '<video src="media/demo.mp4" autoplay></video>',
        '<video><source src="https://example.com/other.mp4"></video>',
        "<script>bad()</script>",
        '<img src="absent.png" onerror="bad()"> [link](javascript:bad())',
        '<span onclick="bad()" data-recense-unplayable>![Clip](media/demo.mp4)</span>',
      ].join("\n\n"),
    );
    expect(out.match(/<video\b/g)).toHaveLength(1);
    expect(out).toContain(`src="/api/v1/media/${shaB}"`);
    expect(out).not.toMatch(
      /<source|<script|onerror|onclick|javascript:|data-recense-unplayable|autoplay|loop|muted|poster|bad\(\)|example\.com/,
    );
  });

  test.each([
    "[![Clip](media/demo.mp4)](https://example.com/)",
    '<a href="https://example.com/"><img src="media/demo.mp4" alt="Clip"></a>',
  ])("drops the link and keeps the recording player: %s", async (source) => {
    const [block] = await render(source);
    const [plain] = await render("![Clip](media/demo.mp4)");
    expect(block?.html).not.toContain("<a");
    expect(block?.html).toContain('<span class="recense-media recense-media-recording"><video');
    expect(block?.html).toContain(`src="/api/v1/media/${shaB}"`);
    expect(block?.html).toContain('<p class="recense-media-row">');
    expect(block).toMatchObject({ text: plain?.text, id: plain?.id });
  });

  test("a glossary recording stays playable beside SVG and a Mermaid click directive", async () => {
    const diagram = 'graph TD\nA-->B\nclick A "javascript:bad()"';
    const definition = [
      '<svg onload="bad()"><circle/></svg>',
      "![Clip](media/demo.mp4)",
      `\`\`\`mermaid\n${diagram}\n\`\`\``,
    ].join("\n\n");
    const rendered = await renderWriteup({ ...writeup, glossary: [{ term: "Flow", definition }] }, topics, { media });
    const blocks = rendered.sections.find((s) => s.key === "glossary")?.blocks ?? [];
    const out = blocks.map((block) => block.html).join("");
    expect(out).toContain(`<video src="/api/v1/media/${shaB}" controls`);
    expect(out).not.toMatch(/<svg|onload|javascript:|bad\(\)/i);
    expect(blocks.find((block) => block.kind === "diagram")).toMatchObject({ html: "", source: diagram });
  });

  test.each(["media/missing.mp4", "https://example.com/demo.mp4"])("drops recording source %s", async (path) => {
    expect(await html(`See ![Clip](${path})`)).toBe('<p>See <img alt="Clip"></p>');
  });

  test.each([
    "![Before](media/a.png) ![After](media/demo.mp4)",
    "![Before](media/a.png) ![After](media/b.png) ![Diff](media/demo.mp4)",
  ])("keeps images and recordings in a plain media row: %s", async (source) => {
    const out = await html(source);
    expect(out).toContain('<p class="recense-media-row">');
    expect(out).toContain(
      `<span class="recense-media"><img src="/api/v1/media/${shaA}" alt="Before" loading="lazy" decoding="async">`,
    );
    expect(out).toContain('<span class="recense-media recense-media-recording"><video');
    expect(out).not.toMatch(/recense-media-pair|recense-media-diff/);
  });

  test("a recording nested in the effect also keeps the paragraph out of pair mode", async () => {
    const out = await html("![Before](media/a.png) ![After](media/b.png)\nSee **![Clip](media/demo.mp4)**.");
    expect(out).toContain("<video ");
    expect(out).not.toMatch(/recense-media-pair|recense-media-effect/);
  });

  test("resolves nothing without a media map", async () => {
    const rendered = await renderWriteup(writeup, topics);
    expect(JSON.stringify(rendered)).not.toContain("<img");
  });
});

describe("writeup media sizes", () => {
  const sizes = new Map([[shaA, { width: 640, height: 480 }]]);
  const withSizes = (md: string, map: ReadonlyMap<string, { width: number; height: number }> = sizes) =>
    renderMarkdownWithBudget(
      md,
      "overview",
      { highlightedBytes: 0 },
      undefined,
      media,
      undefined,
      "",
      undefined,
      map,
    ).then((blocks) => blocks.map((block) => block.html).join("\n"));

  test("emits the server's size after the other attributes", async () => {
    expect(await withSizes("![Before](media/a.png)")).toBe(
      `<p class="recense-media-row"><span class="recense-media recense-media-sized"><img src="/api/v1/media/${shaA}" alt="Before" loading="lazy" decoding="async" width="640" height="480"><span class="recense-media-caption">Before</span></span></p>`,
    );
  });

  test("marks only wrappers of images with a valid server size", async () => {
    const sized = await withSizes("![Before](media/a.png)");
    expect(sized).toContain('class="recense-media recense-media-sized"');
    const unread = await withSizes("![Other](media/b.png)");
    expect(unread).toContain('class="recense-media"');
    expect(unread).not.toContain("recense-media-sized");
    const invalid = await renderMarkdownWithBudget(
      "![Before](media/a.png)",
      "overview",
      { highlightedBytes: 0 },
      undefined,
      media,
      undefined,
      "",
      undefined,
      new Map([[shaA, { width: 0, height: 10 }]]),
    ).then((blocks) => blocks.map((block) => block.html).join("\n"));
    expect(invalid).toContain('class="recense-media"');
    expect(invalid).not.toContain("recense-media-sized");
  });

  test("an author cannot forge the sized marker", async () => {
    const out = await withSizes(
      '<span class="recense-media recense-media-sized"><img src="media/a.png" width="9" height="9"></span>\n\n<img class="recense-media-sized" src="media/b.png" width="9" height="9">\n\n<span class="recense-media-sized">raw</span>',
    );
    expect(out).toContain("user-content-recense-media-sized");
    expect(out.match(/class="recense-media-sized"/g)).toBeNull();
    // The only unprefixed marker is on the wrapper the server made for the image it has a size for.
    expect(out.match(/(?<![-\w])recense-media-sized/g)?.length ?? 0).toBe(
      out.match(/class="recense-media recense-media-sized"/g)?.length ?? 0,
    );
    expect(out).not.toMatch(/<span class="recense-media-sized"/);
  });

  test("emits no size for an image the server could not read", async () => {
    const out = await withSizes("![Other](media/b.png)");
    expect(out).toContain("<img");
    expect(out).not.toMatch(/width|height/);
    expect(await html("![Before](media/a.png)")).not.toMatch(/width|height/);
  });

  test("drops author width and height, with and without server sizes", async () => {
    for (const md of [
      '<img src="media/a.png" width="9999" height="1">',
      '![x](media/a.png "t")\n\n<img src="media/a.png" height="7">',
    ]) {
      const plain = await html(md);
      expect(plain).not.toMatch(/width|height/);
      const sized = await withSizes(md);
      expect(sized.match(/width="640" height="480"/g)?.length).toBeGreaterThan(0);
      expect(sized).not.toMatch(/9999|height="1"|height="7"/);
    }
  });

  test.each([0, -1, 1.5, Number.NaN, 70000])("does not emit an invalid server size %s", async (side) => {
    const out = await withSizes("![x](media/a.png)", new Map([[shaA, { width: side, height: 10 }]]));
    expect(out).toContain("<img");
    expect(out).not.toMatch(/width|height/);
  });

  test("a non-media image keeps no source and gets no server size", async () => {
    const out = await withSizes(
      '<img src="media/c.png" alt="x" width="5">\n\n<img src="https://example.com/x.png" alt="y">',
    );
    expect(out).not.toMatch(/src=|height="480"|width="640"/);
  });

  test("hostile input stays inert while the declared image keeps its size", async () => {
    const hostile = [
      "<script>alert(1)</script>",
      '<img src="x" onerror="alert(1)">',
      "[bad](javascript:alert(1))",
      '<svg onload="x"><circle/></svg>',
      '<div style="x:y" onclick="z()">raw</div>',
    ].join("\n\n");
    const rendered = await renderWriteup(
      {
        overview: `${hostile}\n\n![Shot](media/a.png)`,
        tldr: "t",
        decisions: null,
        glossary: `${hostile}\n\n![Glossary](media/a.png)`,
        topics: {
          ui: {
            why: '```mermaid\nflowchart TD\n  A --> B\n  click A href "javascript:alert(1)"\n```\n\n![Why](media/a.png)',
          },
        },
      } as WriteupInput,
      [{ slug: "ui", title: "UI", importance: 1, summary: "UI." }],
      { media, mediaSizes: sizes },
    );
    for (const section of rendered.sections) {
      const out = section.blocks.map((b) => b.html).join("");
      expect(out).not.toMatch(/<script|<svg|\son\w+=|javascript:\s*alert/i);
      for (const style of out.matchAll(/ style="([^"]*)"/g))
        expect(style[1]).toMatch(/^(--shiki-[a-z]+:#?[\w(),. %-]+;?)+$/i);
    }
    const sized = rendered.sections.filter((s) => s.blocks.some((b) => b.html.includes("recense-media")));
    expect(sized.map((s) => s.key)).toEqual(expect.arrayContaining(["overview", "glossary"]));
    for (const section of sized)
      expect(section.blocks.map((b) => b.html).join("")).toContain('width="640" height="480"');
  });
});

describe("Markdown doc media", () => {
  const docMedia = new Map([
    ["shots/a.png", shaA],
    ["shots/tour.WEBM", shaB],
  ]);
  const doc = async (source: string) => {
    const { renderDoc } = await import("./markdown.ts");
    return renderDoc(
      source,
      "docs/plan.md",
      undefined,
      undefined,
      undefined,
      docMedia,
      new Map([[shaA, { width: 640, height: 480 }]]),
    );
  };
  test("uses doc-relative image paths, captions, rows and server sizes", async () => {
    const blocks = await doc('![Before](shots/a.png)\n\n<img src="shots/a.png" alt="After" onerror="bad()" width="9">');
    expect(blocks[0]?.html).toBe(
      `<p class="recense-media-row"><span class="recense-media recense-media-sized"><img src="/api/v1/media/${shaA}" alt="Before" loading="lazy" decoding="async" width="640" height="480"><span class="recense-media-caption">Before</span></span></p>`,
    );
    expect(blocks[1]?.html).toContain('width="640" height="480"');
    expect(blocks[1]?.html).not.toMatch(/onerror|bad\(\)|width="9"/);
  });
  test("uses the recording file name for an empty caption and accessible label", async () => {
    const [block] = await doc("![](shots/tour.WEBM)");
    expect(block?.html).toBe(
      `<p class="recense-media-row"><span class="recense-media recense-media-recording"><video src="/api/v1/media/${shaB}" controls preload="metadata" playsinline aria-label="tour.WEBM"></video><span class="recense-media-caption">tour.WEBM</span></span></p>`,
    );
    expect(block?.text).toBe("tour.WEBM");
  });
  test.each([
    "https://example.com/a.png",
    "//example.com/a.png",
    "../x.png",
    "/abs.png",
    "shots%2Fa.png",
    "javascript:alert(1)",
    "data:image/png;base64,AAAA",
  ])("drops unsafe or remote source %s", async (src) => {
    const blocks = await doc(`<img src="${src}" alt="x">`);
    expect(blocks.map((block) => block.html).join("")).not.toContain("src=");
  });
  test("keeps hostile HTML and Mermaid handling unchanged beside doc images", async () => {
    const blocks = await doc(
      '<script>bad()</script>\n\n<svg onload="bad()"><circle/></svg>\n\n<div onclick="bad()" style="color:red">Raw HTML</div>\n\n[bad](javascript:alert)\n\n![Before](shots/a.png)\n\n```mermaid\ngraph TD; A-->B; click A callback\n```',
    );
    const out = blocks.map((block) => block.html).join("");
    expect(out).not.toMatch(/<script|<svg|onload|onclick|style=|javascript:/);
    expect(out).toContain("Raw HTML");
    expect(blocks.at(-1)).toMatchObject({ kind: "diagram", html: "", source: "graph TD; A-->B; click A callback" });
  });
});

const pairMarkdown = "![Before](media/a.png) ![After](media/b.png)";
const diffPairMarkdown = `${pairMarkdown} ![Diff](media/x.png)`;

test.each([
  ["", ""],
  ["\nThe seed bed fits.", "The seed bed fits."],
  ["  \nThe seed bed fits.", "The seed bed fits."],
  [
    "\n  The `seed` **fits** [here](https://example.com).",
    'The <code>seed</code> <strong>fits</strong> <a href="https://example.com"',
  ],
  ["<br> \nThe seed bed fits.", "The seed bed fits."],
])("pairs screenshots and preserves the effect after %j", async (suffix, effect) => {
  const [block] = await render(pairMarkdown + suffix);
  expect(block?.html).toContain('class="recense-media-row recense-media-pair"');
  expect(block?.html).not.toMatch(/recense-media-pair-diff|recense-media-diff/);
  if (effect) expect(block?.html).toContain(`<span class="recense-media-effect">${effect}`);
  else expect(block?.html).not.toContain("recense-media-effect");
  expect(blockText(block?.html ?? "")).toBe(block?.text);
});

test("two-image pair markup stays unchanged", async () => {
  expect(await html(`${pairMarkdown}\nThe seed bed fits.`)).toBe(
    `<p class="recense-media-row recense-media-pair"><span class="recense-media"><img src="/api/v1/media/${shaA}" alt="Before" loading="lazy" decoding="async"><span class="recense-media-caption">Before</span></span> <span class="recense-media"><img src="/api/v1/media/${shaB}" alt="After" loading="lazy" decoding="async"><span class="recense-media-caption">After</span></span>\n<span class="recense-media-effect">The seed bed fits.</span></p>`,
  );
});

test.each([
  ["", ""],
  ["\nThe seed bed fits.", "The seed bed fits."],
  ["  \nThe seed bed fits.", "The seed bed fits."],
  [
    "\n  The `seed` **fits** [here](https://example.com).",
    'The <code>seed</code> <strong>fits</strong> <a href="https://example.com"',
  ],
  ["<br> \nThe seed bed fits.", "The seed bed fits."],
])("pairs three screenshots and preserves the effect after %j", async (suffix, effect) => {
  const [block] = await render(diffPairMarkdown + suffix);
  const out = block?.html ?? "";
  expect(out).toContain('<p class="recense-media-row recense-media-pair recense-media-pair-diff">');
  expect(out).toContain(`<span class="recense-media recense-media-diff"><img src="/api/v1/media/${"c".repeat(64)}"`);
  const paragraph = fromHtml(out, { fragment: true }).children[0];
  if (paragraph?.type !== "element") throw new Error("Missing screenshot paragraph");
  expect(
    paragraph.children
      .filter((node) => node.type === "element" && node.tagName === "span")
      .map((node) => node.type === "element" && node.properties.className),
  ).toEqual([
    ["recense-media"],
    ["recense-media"],
    ["recense-media", "recense-media-diff"],
    ...(effect ? [["recense-media-effect"]] : []),
  ]);
  if (effect) expect(out).toContain(`<span class="recense-media-effect">${effect}`);
  else expect(out).not.toContain("recense-media-effect");
  expect(blockText(out)).toBe(block?.text);
});

test("matches trimmed Before/After/Diff alts with extra words case-insensitively", async () => {
  expect(
    await html("![ before change ](media/a.png) ![ AFTER change ](media/b.png) ![ dIfF of the header ](media/x.png)"),
  ).toContain('class="recense-media-row recense-media-pair recense-media-pair-diff"');
});

test("a diff image keeps its server-provided sized marker", async () => {
  const [block] = await renderMarkdownWithBudget(
    diffPairMarkdown,
    "overview",
    { highlightedBytes: 0 },
    undefined,
    media,
    undefined,
    "",
    undefined,
    new Map([["c".repeat(64), { width: 640, height: 480 }]]),
  );
  expect(block?.html).toContain(
    `<span class="recense-media recense-media-sized recense-media-diff"><img src="/api/v1/media/${"c".repeat(64)}" alt="Diff" loading="lazy" decoding="async" width="640" height="480">`,
  );
});

test.each([
  ["![After](media/b.png) ![Before](media/a.png)", true],
  [`${pairMarkdown} ![Third](media/x.png)`, true],
  [`See ${pairMarkdown}`, false],
  [`${pairMarkdown} Same line.\nLater line.`, false],
  ["![Before](media/a.png) text ![After](media/b.png)", false],
  ["![Beforehand](media/a.png) ![After](media/b.png)", true],
  ["![Before](media/a.png)<br>![After](media/b.png)", false],
  [`${pairMarkdown} ![Other](media/x.png)`, true],
  ["![Before](media/a.png) ![Diff](media/x.png)", true],
  [`![Diff](media/x.png) ${pairMarkdown}`, true],
  ["![After](media/b.png) ![Before](media/a.png) ![Diff](media/x.png)", true],
  [`${diffPairMarkdown} ![Diff](media/x.png)`, true],
  [`${pairMarkdown} text ![Diff](media/x.png)`, false],
  [`${diffPairMarkdown} Same line.\nLater line.`, false],
  [`See ${diffPairMarkdown}`, false],
  ["![Before](media/a.png) text ![After](media/b.png) ![Diff](media/x.png)", false],
  [`${pairMarkdown}<br>![Diff](media/x.png)`, false],
  [`${pairMarkdown} ![Diffusion](media/x.png)`, true],
])("keeps non-pair behavior for %s", async (md, row) => {
  const out = await html(md);
  expect(out).not.toContain("recense-media-pair");
  expect(out).not.toContain("recense-media-diff");
  expect(out).not.toContain("recense-media-effect");
  expect(out.includes("recense-media-row")).toBe(row);
});

test("matches trimmed Before/After alts case-insensitively", async () => {
  expect(await html("![ before change ](media/a.png) ![ AFTER change ](media/b.png)")).toContain("recense-media-pair");
});

test.each([
  ["", ""],
  ["\nThe `seed` **fits**.", "\nThe seed fits."],
  ["  \nThe seed fits.", "\nThe seed fits."],
])("pair wrappers preserve legacy block text and identity for %j", async (suffix, effectText) => {
  const md = pairMarkdown + suffix;
  const identity = `\u0000media${JSON.stringify(["Before", "media/a.png", shaA])} \u0000media${JSON.stringify(["After", "media/b.png", shaB])}${effectText}`;
  const expectedId = `overview-${await blockHash(normalizeText(identity))}`;
  const expectedText = `Before After${effectText}`;
  const [block] = await render(md);
  expect(block?.text).toBe(expectedText);
  expect(block?.id).toBe(expectedId);
  expect(blockText(block?.html ?? "")).toBe(expectedText);
});

test.each([
  ["", ""],
  ["\nThe `seed` **fits**.", "\nThe seed fits."],
  ["  \nThe seed fits.", "\nThe seed fits."],
])("diff pair wrappers preserve legacy block text and identity for %j", async (suffix, effectText) => {
  const identity = `\u0000media${JSON.stringify(["Before", "media/a.png", shaA])} \u0000media${JSON.stringify(["After", "media/b.png", shaB])} \u0000media${JSON.stringify(["Diff", "media/x.png", "c".repeat(64)])}${effectText}`;
  const expectedId = `overview-${await blockHash(normalizeText(identity))}`;
  const expectedText = `Before After Diff${effectText}`;
  const [block] = await render(diffPairMarkdown + suffix);
  expect(block?.text).toBe(expectedText);
  expect(block?.id).toBe(expectedId);
  expect(blockText(block?.html ?? "")).toBe(expectedText);
});

test.each([pairMarkdown, diffPairMarkdown])(
  "effect markup stays sanitized and author classes cannot forge %s",
  async (md) => {
    const out = await html(
      `${md}\nEffect: <script>bad()</script><img src=x onerror=bad()> <svg onload=bad()></svg> [bad](javascript:bad()) <strong>safe</strong>\n\n<p class="recense-media-pair">Plain</p>\n\n<span class="recense-media-effect">Plain</span>\n\n<p class="recense-media-pair-diff">Plain</p>\n\n<span class="recense-media-diff">Plain</span>`,
    );
    expect(out).toContain('<span class="recense-media-effect">Effect: ');
    expect(out).toContain('class="user-content-recense-media-pair"');
    expect(out).toContain('class="user-content-recense-media-effect"');
    expect(out).toContain('<p class="user-content-recense-media-pair-diff">Plain</p>');
    expect(out).toContain('<span class="user-content-recense-media-diff">Plain</span>');
    expect(out.match(/(?<![-\w])recense-media-pair-diff/g) ?? []).toHaveLength(md === diffPairMarkdown ? 1 : 0);
    expect(out.match(/(?<![-\w])recense-media-diff/g) ?? []).toHaveLength(md === diffPairMarkdown ? 1 : 0);
    expect(out).not.toMatch(/<script|<svg|onerror|onload|javascript:/i);
    expect(out).toContain("<strong>safe</strong>");
  },
);

test.each([
  ["string", pairMarkdown, 2],
  ["array", pairMarkdown, 2],
  ["string", diffPairMarkdown, 3],
  ["array", diffPairMarkdown, 3],
] as const)("hostile effects stay inert in a %s glossary with %s", async (kind, md, count) => {
  const source = 'graph TD; A-->B\nclick A "javascript:bad()"';
  const markdown = `A synthetic comparison.\n\n${md}\nEffect: <script>bad()</script><img src=x onerror=bad()> [bad](javascript:bad()) <svg onload=bad()><circle/></svg> <strong>safe</strong>\n\n<p class="recense-media-pair">A forged pair.</p>\n\n<p class="recense-media-pair-diff">A forged diff pair.</p>\n\n<span class="recense-media-diff">A forged diff.</span>\n\n\`\`\`mermaid\n${source}\n\`\`\``;
  const writeup = await renderWriteup(
    {
      overview: "",
      tldr: "",
      decisions: null,
      topics: {},
      glossary: kind === "string" ? markdown : [{ term: "Comparison", definition: markdown }],
    },
    [],
    { media },
  );
  const blocks = writeup.sections.find((section) => section.key === "glossary")?.blocks ?? [];
  const pairs: HtmlElement[] = [];
  for (const block of blocks) {
    expect(block.html).not.toMatch(/<script|<svg|onerror|onload|javascript:/i);
    visitElements(fromHtml(block.html, { fragment: true }), (element) => {
      if (Array.isArray(element.properties.className) && element.properties.className.includes("recense-media-pair"))
        pairs.push(element);
    });
  }
  expect(blocks.find((block) => block.kind === "diagram")).toMatchObject({ html: "", source });
  expect(pairs).toHaveLength(1);
  expect(pairs[0]?.tagName).toBe("p");
  expect(
    pairs[0]?.children.filter(
      (node) => node.type === "element" && node.properties.className?.includes("recense-media"),
    ),
  ).toHaveLength(count);
  expect(pairs[0]?.properties.className?.includes("recense-media-pair-diff")).toBe(count === 3);
  expect(
    pairs[0]?.children.filter(
      (node) => node.type === "element" && node.properties.className?.includes("recense-media-diff"),
    ),
  ).toHaveLength(count === 3 ? 1 : 0);
  expect(
    pairs[0]?.children.some(
      (node) => node.type === "element" && node.properties.className?.includes("recense-media-effect"),
    ),
  ).toBe(true);
  expect(blocks.map((block) => block.html).join("")).toContain('class="user-content-recense-media-pair"');
  expect(blocks.map((block) => block.html).join("")).toContain('class="user-content-recense-media-pair-diff"');
  expect(blocks.map((block) => block.html).join("")).toContain('class="user-content-recense-media-diff"');
});

describe("screenshot viewports", () => {
  const desktop = "![Before, Desktop](media/a.png) ![After: desktop](media/b.png)";
  const phone = "![Before (Phone)](media/a.png) ![After—phone](media/b.png) ![Diff, phone](media/x.png)";
  const views = `${desktop}\n${phone}`;
  const size = { width: 640, height: 480 };
  const sized = async (md: string, after = size) => {
    const [block] = await renderMarkdownWithBudget(
      md,
      "overview",
      { highlightedBytes: 0 },
      undefined,
      media,
      undefined,
      "",
      undefined,
      new Map([
        [shaA, size],
        [shaB, after],
      ]),
    );
    return block?.html;
  };

  test.each([
    [" Before, :; -–—( Phone   Dark ) ) ", "before", "Phone Dark )", "phone dark )"],
    ["Before, phone (dark)", "before", "phone (dark)", "phone (dark)"],
    ["After (phone)", "after", "phone", "phone"],
    ["Before (phone, dark)", "before", "phone, dark", "phone, dark"],
    ["Before: phone)", "before", "phone)", "phone)"],
    ["AFTER:Tablet-1", "after", "Tablet-1", "tablet-1"],
    ["Diff (wide\tscreen)", "diff", "wide screen", "wide screen"],
    ["Before, Ph\u202eone", "before", "Phone", "phone"],
    ["After: Des\u200bktop", "after", "Desktop", "desktop"],
    [" dIfF ", "diff", "", ""],
  ])("reads the role, spelling and key from %j", (alt, kind, name, key) => {
    expect(mediaLabel(alt)).toEqual({ kind, name, key });
  });
  test.each(["Beforehand", "After2", "Diff_small", "See Before", ""])("rejects %j", (alt) => {
    expect(mediaLabel(alt)).toBeUndefined();
  });

  test("uses the cleaned Before name for the viewport attribute and comparison", async () => {
    const out = await html(views.replace("Desktop", "Des\u202ektop"));
    expect(out).toContain('data-recense-view="Desktop"');
  });

  test("caps the viewport name at 40 characters before grouping and display", async () => {
    const name = "x".repeat(40);
    const out = await html(views.replace("Desktop", "x".repeat(60)).replace("desktop", name));
    expect(out).toContain(`data-recense-view="${name}"`);
  });

  test("groups spans without moving whitespace, changing the text or changing the block id", async () => {
    const [block] = await render(`${views}\nThe **bar** moved.`);
    const marker = (alt: string, path: string) => `\u0000media${JSON.stringify([alt, path, media.get(path)])}`;
    const identity = [
      `${marker("Before, Desktop", "media/a.png")} ${marker("After: desktop", "media/b.png")}`,
      `${marker("Before (Phone)", "media/a.png")} ${marker("After—phone", "media/b.png")} ${marker("Diff, phone", "media/x.png")}`,
      "The bar moved.",
    ].join("\n");
    expect(block?.id).toBe(`overview-${await blockHash(normalizeText(identity))}`);
    expect(block?.text).toBe("Before, Desktop After: desktop\nBefore (Phone) After—phone Diff, phone\nThe bar moved.");
    const out = block?.html ?? "";
    expect(out).toContain(
      '<p class="recense-media-row recense-media-pair recense-media-views"><span class="recense-media-view" data-recense-view="Desktop">',
    );
    expect(out).toContain(
      '</span></span>\n<span class="recense-media-view recense-media-view-diff" data-recense-view="Phone">',
    );
    expect(out).toContain(
      '</span></span>\n<span class="recense-media-effect">The <strong>bar</strong> moved.</span></p>',
    );
    expect(out.match(/class="recense-media recense-media-diff"/g)).toHaveLength(1);
    expect(out).not.toMatch(/recense-media-pair-diff|recense-media-wipe/);
    expect(await html(`${views}<br>Moved.`)).toContain('<br><span class="recense-media-effect">Moved.</span>');
  });

  const viewSet = (count: number, template: string) =>
    Array.from({ length: count }, (_, i) => template.replace(/phone|desktop/gi, `View ${i}`)).join("\n");
  test("accepts six viewports with a Diff each", async () => {
    expect((await html(viewSet(6, phone))).match(/recense-media-view-diff/g)).toHaveLength(6);
  });
  test.each([
    ["missing name", `${pairMarkdown}\n${phone}`],
    ["invisible name", views.replace(/desktop/gi, "\u202e\u200b")],
    ["duplicate after cleaning", `${desktop}\n${desktop.replaceAll("esk", "e\u200bsk")}`],
    ["missing Diff name", views.replace("Diff, phone", "Diff")],
    ["different After", views.replace("After—phone", "After—wide")],
    ["different Diff", views.replace("Diff, phone", "Diff, wide")],
    ["duplicate", `${desktop.replace(/desktop/gi, "Phone  dark")}\n${phone.replace(/phone/gi, "phone DARK")}`],
    ["seven groups", viewSet(7, desktop)],
    ["recording", views.replace("b.png", "demo.mp4")],
    ["out of order", views.replace("After—phone", "Before—phone")],
    ["extra image", `${views} ![Before, tablet](media/a.png)`],
  ])("keeps every item in a plain row for %s", async (_, source) => {
    const out = await sized(source);
    expect(out).toContain('<p class="recense-media-row">');
    expect(out).not.toMatch(/recense-media-(pair|view|diff|effect|wipe)/);
    expect(out?.match(/<(?:img|video) /g)).toHaveLength(source.match(/!\[/g)?.length ?? 0);
  });

  test.each([
    ["text between images", views.replace("\n", " text ")],
    ["same-line effect", `${views} Moved.`],
    ["leading text", `See ${views}`],
    ["hard break", views.replace("\n", "<br>")],
    ["mismatched names and an effect line", `${views.replace("After—phone", "After—wide")}\nThe bar moved.`],
  ])("keeps all images in an ordinary paragraph for %s", async (_, source) => {
    const out = await sized(source);
    expect(out).toMatch(/^<p>/);
    expect(out).not.toMatch(/recense-media-(row|pair|view|diff|effect|wipe)/);
    expect(out?.match(/<img /g)).toHaveLength(5);
  });

  test("Wipe compares only the server sizes of Before and After in each group", async () => {
    const out = await sized(views.replace("After—phone](media/b", "After—phone](media/x"));
    expect(out).toContain('class="recense-media-view recense-media-wipe" data-recense-view="Desktop"');
    expect(out).toContain('class="recense-media-view recense-media-view-diff" data-recense-view="Phone"');
    expect(await sized(views)).toContain('class="recense-media-view recense-media-view-diff recense-media-wipe"');
    expect(await sized(views, { ...size, width: 641 })).not.toContain("recense-media-wipe");
    expect(await sized(pairMarkdown, { ...size, height: 481 })).not.toContain("recense-media-wipe");
    expect(await html(pairMarkdown)).not.toContain("recense-media-wipe");
    expect(await sized(pairMarkdown.replace("b.png", "demo.mp4"))).not.toContain("recense-media-wipe");
  });

  test("a single pair still ignores names and gets only the extra Wipe class", async () => {
    const md = `${desktop.replace("After: desktop", "After: wide")} ![Diff](media/x.png)`;
    const out = await sized(md);
    const plain = out
      ?.replace(" recense-media-wipe", "")
      .replaceAll(" recense-media-sized", "")
      .replaceAll(' width="640" height="480"', "");
    expect(out).toContain(
      '<p class="recense-media-row recense-media-pair recense-media-pair-diff recense-media-wipe">',
    );
    expect(plain).toBe(await html(md));
  });

  test("glossary viewports keep raw HTML inert beside a Mermaid click directive", async () => {
    const source = 'graph TD; A-->B\nclick A "javascript:bad()"';
    const glossary = [
      views,
      '<span class="recense-media-wipe" data-recense-view="fake">Fake<img src=x onerror=bad()></span>',
      "<script>bad()</script>",
      '<svg onload="bad()"></svg>',
      "[bad](javascript:bad())",
      `\`\`\`mermaid\n${source}\n\`\`\``,
    ].join("\n\n");
    const rendered = await renderWriteup({ overview: "", tldr: "", decisions: null, topics: {}, glossary }, [], {
      media,
    });
    const blocks = rendered.sections.find((section) => section.key === "glossary")?.blocks ?? [];
    const out = blocks.map((block) => block.html).join("");
    expect(out).toContain("recense-media-views");
    expect(out).toContain('class="user-content-recense-media-wipe"');
    expect(out).not.toMatch(/data-recense-view="fake"|<script|<svg|onerror|onload|javascript:/i);
    for (const block of blocks)
      expect(markRemovedMediaSources(block.html, new Set([shaA]))).toBe(
        block.html.replaceAll(`src="/api/v1/media/${shaA}"`, `data-removed="${shaA}"`),
      );
    expect(blocks.find((block) => block.kind === "diagram")).toMatchObject({ html: "", source });
  });

  test("escapes viewport attributes and drops forged data and untrusted markup", async () => {
    const source = views.replace(/desktop/gi, '"Small" < 600');
    const out = await html(
      [
        `${source}\nMoved. <script>bad()</script><img src=x onerror=bad()> <svg onload=bad()></svg> [bad](javascript:bad())`,
        '<p class="recense-media-views recense-media-wipe"><span class="recense-media-view recense-media-view-diff" data-recense-view="fake" data-recense-active>Fake</span></p>',
      ].join("\n\n"),
    );
    expect(out).toContain('data-recense-view="&#x22;Small&#x22; < 600"');
    const paragraph = fromHtml(out, { fragment: true }).children[0];
    const view = paragraph?.type === "element" ? paragraph.children[0] : undefined;
    if (view?.type !== "element") throw new Error("Missing viewport");
    expect(view.properties).toEqual({ className: ["recense-media-view"], dataRecenseView: '"Small" < 600' });
    expect(view.children.filter((child) => child.type === "element")).toHaveLength(2);
    expect(out).toContain('class="user-content-recense-media-views user-content-recense-media-wipe"');
    expect(out).toContain('class="user-content-recense-media-view user-content-recense-media-view-diff">Fake');
    expect(out).not.toMatch(/data-recense-active|data-recense-view="fake"|<script|<svg|onerror|onload|javascript:/i);
  });
});
