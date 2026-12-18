import type { RenderedBlock } from "@recense/contract";
import { expect, test } from "vitest";
import { blocksToMarkdown } from "./markdown.ts";

function block(html: string, extra: Partial<RenderedBlock> = {}): RenderedBlock {
  return { id: "overview-00000001", section: "overview", kind: "paragraph", text: "", html, ...extra };
}
test("writes Markdown from sanitized elements, keeping only absolute web and mail links", () => {
  const html =
    '<p><a href="https://example.com/doc">site</a> <a href="mailto:a@example.com">mail</a> <a href="/r/private">path</a> <a href="javascript:void(0)">other</a><br><img src="local.png" alt="image"> <b>bold</b> <i>em</i> <del>old</del></p>';
  expect(blocksToMarkdown([block(html)])).toBe(
    "[site](https://example.com/doc) [mail](mailto:a@example.com) path other  \n[image] **bold** *em* ~~old~~",
  );
  expect(blocksToMarkdown([block("<p>&lt;script&gt; <mark>marked</mark></p>"), block("<hr>")])).toBe(
    "\\<script\\> marked\n\n---",
  );
});
test("chooses fences outside source runs and keeps highlighted code and diagram source", () => {
  const code = block('<pre><code class="language-ts"><span>highlighted</span></code></pre>', {
    kind: "code",
    text: "```",
  });
  const diagram = block("", { kind: "diagram", source: "graph LR" });
  expect(blocksToMarkdown([code, diagram, block("<code>`x</code>")])).toBe(
    "````ts\n```\n````\n\n```mermaid\ngraph LR\n```\n\n`` `x ``",
  );
  expect(blocksToMarkdown([block("", { kind: "chart", source: "{}" })])).toBe("```chart\n{}\n```");
});

test("a list keeps the complete fence around a 256-backtick run in a spot read", () => {
  const ticks = "`".repeat(256);
  const fence = "`".repeat(257);
  const html = `<ul><li><pre><code class="language-ts">## Threads\n${ticks}</code></pre></li></ul>`;
  expect(blocksToMarkdown([block(html, { kind: "item" })])).toBe(
    [`- ${fence}ts`, "  ## Threads", `  ${ticks}`, `  ${fence}`].join("\n"),
  );
});

test("numbers nested lists, quotes lines and preserves table cells", () => {
  expect(blocksToMarkdown([block('<ol start="4"><li>Outer<ul><li>inner</li></ul></li><li>next</li></ol>')])).toBe(
    "4. Outer\n   - inner\n5. next",
  );
  expect(blocksToMarkdown([block("<blockquote><p>First<br>second</p></blockquote>")])).toBe("> First  \n> second");
  expect(
    blocksToMarkdown([block("<table><tr><th>A</th><th>B</th></tr><tr><td>1|2</td><td><em>ok</em></td></tr></table>")]),
  ).toBe("| A | B |\n| --- | --- |\n| 1\\|2 | *ok* |");
});

test("preserves checked and unchecked task list items", () => {
  expect(
    blocksToMarkdown([
      block(
        '<ul><li><input type="checkbox" checked disabled> Done</li><li><input type="checkbox" disabled> Pending</li></ul>',
      ),
    ]),
  ).toBe("- [x] Done\n- [ ] Pending");
});

test.each([
  ["# Heading", "\\# Heading"],
  ["### Heading", "\\### Heading"],
  ["> Quote", "\\> Quote"],
  ["- Item", "\\- Item"],
  ["+ Item", "\\+ Item"],
  ["* Item", "\\* Item"],
  ["1. Item", "1\\. Item"],
  ["23) Item", "23\\) Item"],
  ["===", "\\==="],
  ["---", "\\---"],
  ["- - -", "\\- - -"],
  ["-- -", "\\-- -"],
  ["* * *", "\\* \\* \\*"],
  ["_ _ _", "\\_ \\_ \\_"],
  ["| col |", "\\| col |"],
])("escapes literal %s at the beginning of a paragraph or line", (text, escaped) => {
  expect(blocksToMarkdown([block(`<p>${text}\n${text}<br>${text}</p>`)])).toBe(`${escaped}\n${escaped}  \n${escaped}`);
});

test("escapes a marker split across inline nodes and keeps a literal marker inside inline code", () => {
  expect(blocksToMarkdown([block("<p><span>10</span>. item <code>a\n# b</code></p>")])).toBe("10\\. item `a # b`");
});

test("only the outer nonempty deletion contributes strikethrough markers", () => {
  const html = "<p><del></del><del><del>x</del> <em><del>y</del></em></del> <del><del></del></del>end</p>";
  expect(blocksToMarkdown([block(html)])).toBe("~~x *y*~~ end");
});

test.each(["", " ", "  ", "   "])("escapes tilde fences formed by adjacent deletions after %j", (indent) => {
  const html = `<p><del>first\n${indent}</del><del>second</del></p>`;
  expect(blocksToMarkdown([block(html)])).toBe(`~~first\n${indent}\\~~~~second~~`);
});

test("bare inline deletions cannot open a fence and preformatted tildes stay intact", () => {
  const inline = "<del>first<br></del><del></del><del>second</del>";
  const html = `<ul><li>${inline}\n<pre><code>~~~\n</code></pre></li></ul>`;
  expect(blocksToMarkdown([block(html)])).toBe("- ~~first  \n  \\~~~~second~~\n  ```\n  ~~~\n  ```");
  expect(blocksToMarkdown([block(`<h2>${inline}</h2>`)])).toBe("## ~~first  \n\\~~~~second~~");
});

test.each([
  ['<ol start="4"><li><input type="checkbox" checked> Done</li></ol>', "4. [x] Done"],
  ['<ul><li>  <p>  <input type="checkbox"> Waiting</p></li></ul>', "- [ ] Waiting"],
  ['<ul><li>Plain <input type="checkbox" checked>text</li></ul>', "- Plain text"],
  ['<ul><li><p>Plain <input type="checkbox">text</p></li></ul>', "- Plain text"],
])("only a leading checkbox adds a task marker to its list item", (html, expected) => {
  expect(blocksToMarkdown([block(html)])).toBe(expected);
});
