import { LIMITS, type RenderedBlock, Target } from "@recense/contract";
import { fromHtml } from "hast-util-from-html";
import { toString as hastText } from "hast-util-to-string";
import { expect, test } from "vitest";
import { visitElements } from "../render/blocks.ts";
import { DOWNLOAD_DIFF_LINES, itemDiffHunks } from "../render/download-diff.ts";
import { renderCommentHtml } from "../render/markdown.ts";
import {
  ITEM_DIFF,
  itemDiff,
  itemHeader,
  itemHtmlDoc,
  itemMarkdownDoc,
  itemQuestionStatus,
  itemQuestions,
  itemSourceDoc,
  itemTopic,
  itemWriteup,
  quotedOptionLabel,
} from "./item.ts";
import { itemUnitMarkdown } from "./pager.ts";

const block: RenderedBlock = {
  id: "overview-00000001",
  section: "overview",
  kind: "paragraph",
  html: "<p>Grow <em>seeds</em>.</p>",
  text: "Grow seeds.",
};

test.each([
  "Tray &#49;",
  "&amp;",
  "https://trays.example/plan",
  "tray@example.test",
  "Two `small` trays",
  "`Small`",
  "*stars* _and_ [brackets](x)",
  "<b>tags</b>",
])("an option copied into a comment renders literally without a link: %s", async (label) => {
  const quote = quotedOptionLabel({ id: "two", label });
  const html = await renderCommentHtml(
    `Reviewer's choice, in the agent's words:\n${quote}\n\nReviewer's note:\nCount again.`,
  );
  const labels: string[] = [];
  visitElements(fromHtml(html, { fragment: true }), (element) => {
    expect(element.tagName).not.toBe("a");
    if (element.tagName === "code") labels.push(hastText(element));
  });
  expect(labels).toEqual([label]);
});

test("shows only visible writeup sections, with one marker per block and safe labels", () => {
  expect(itemHeader({ title: "Care\n## Threads <x>", kind: "review", revision: 1, latestRevision: 2 })).toContain(
    "# Care ## Threads \\<x\\>\n\nKind: Review. Revision 1; the newest is 2.",
  );
  const content = itemWriteup(
    {
      sections: [
        { key: "review", label: "Hidden", topic: null, blocks: [block] },
        { key: "newInRevision", label: "Hidden", topic: null, blocks: [block] },
        { key: "overview", label: "First\r\n*step*", topic: "seeds", blocks: [block] },
      ],
    },
    1,
  )
    .map(itemUnitMarkdown)
    .join("\n\n");
  expect(content).not.toContain("Hidden");
  expect(content).toContain("### First \\*step\\*\nTopic: `seeds`\n\n[block overview-00000001]\n\n> Grow *seeds*.");
  expect(itemWriteup({ sections: [] }, 1)).toEqual([]);
  const topic = itemTopic({ slug: "seeds", title: "Care", summary: "## Threads" }, ["a.ts", "b`c.ts"]);
  expect(itemUnitMarkdown(topic)).toBe('### Care\n\nTopic: `seeds`. Files: "a.ts", "b`c.ts".\n\n> ## Threads');
});

test("block text cannot create a fake threads heading and HTML uses passage text", () => {
  const markdown = itemMarkdownDoc("read_me.md", [{ ...block, id: "doc-00000001-12345678", html: "<p>## Threads</p>" }])
    .map(itemUnitMarkdown)
    .join("\n\n");
  expect(markdown).toContain("### read\\_me.md (Markdown)");
  expect(markdown).toContain(
    'Path: "read_me.md"\nComment on a block: `doc-span` with `path` and `blockId`.\n\n[block doc-00000001-12345678]\n\n> \\## Threads',
  );
  const html = itemHtmlDoc("plan.html", "<p>dry <b>seeds</b> grow ``` &lt;/script&gt;</p><script>hidden</script>").join(
    "\n\n",
  );
  expect(html).toContain(
    "Text from an HTML page can include parts the page hides.\n\n````\ndry seeds grow ``` </script>\n````",
  );
  expect(html).not.toContain("hidden");
});

test("source line numbers align and hostile text stays fenced", () => {
  const lines = ["```", "</script>", "## Threads", "4", "5", "6", "7", "8", "9", "10"].map((text) => [{ text }]);
  const source = itemSourceDoc("plan.ts", { language: "ts", lines }).join("\n\n");
  expect(source).toContain("````ts\n 1 | ```\n 2 | </script>\n 3 | ## Threads\n");
  expect(source).toMatch(/10 \| 10\n````$/);
});

test("diff hunks count each side independently and describe unavailable text", () => {
  const file = { path: "care.ts", oldPath: "seed.ts", topic: "care", status: "renamed", flag: null } as const;
  const diff = itemDiff(file, "one\ntwo\nthree\n", "one\n```\nthree\n");
  expect(diff.join("\n\n")).toBe(
    [
      "### care.ts (renamed; was seed.ts)",
      'Path: "care.ts"',
      'Old path: "seed.ts"',
      "Topic: `care`",
      "",
      "````diff",
      "@@ old 1 new 1 @@",
      "  1 1 | one",
      "- 2   | two",
      "+   2 | ```",
      "  3 3 | three",
      "````",
    ].join("\n"),
  );
  expect(itemDiff(file, null, null).join("\n\n")).toContain("No text side");
  expect(itemDiff({ ...file, flag: "binary" }, null, null).join("\n\n")).toContain("Binary file: no lines.");
  expect(itemDiff({ ...file, flag: "oversized" }, null, null).join("\n\n")).toContain("Too large to show.");
});

const textFile = { path: "care.txt", oldPath: null, topic: null, flag: null };

test.each([null, ""])("a missing or empty side (%j) lists all 5000 added or deleted lines in one hunk", (empty) => {
  const lines = Array.from({ length: 5000 }, (_, i) => `line ${i + 1}`);
  const text = `${lines.join("\r\n")}\r\n`;
  const added = itemDiff({ ...textFile, status: "added" }, empty, text);
  const deleted = itemDiff({ ...textFile, status: "deleted" }, text, empty);
  function rows(units: string[], header: string) {
    expect(units.length).toBeGreaterThan(2);
    return units.slice(1).flatMap((chunk, index) => {
      const lines = chunk.split("\n");
      expect(lines[0]).toBe("```diff");
      expect(lines[1]).toBe(index ? `${header} (continued)` : header);
      expect(lines.at(-1)).toBe("```");
      return lines.slice(2, -1);
    });
  }
  expect(rows(added, "@@ old 0 new 1 @@")).toEqual([
    ...lines.map((line, i) => `+      ${String(i + 1).padStart(4)} | ${line}`),
  ]);
  expect(rows(deleted, "@@ old 1 new 0 @@")).toEqual([
    ...lines.map((line, i) => `- ${String(i + 1).padStart(4)}      | ${line}`),
  ]);
});

test("one-sided hunks preserve blank lines and count the missing newline marker toward the line cap", () => {
  expect(itemDiffHunks("", "first\r\n\nlast")).toEqual([
    { oldStart: 0, newStart: 1, lines: ["+first", "+", "+last", "\\ No newline at end of file"] },
  ]);
  expect(itemDiffHunks("", "")).toEqual([]);
  const atLimit = "x\n".repeat(DOWNLOAD_DIFF_LINES);
  expect(itemDiffHunks(atLimit, null)?.[0]?.lines).toHaveLength(DOWNLOAD_DIFF_LINES);
  expect(itemDiffHunks(atLimit.slice(0, -1), null)).toBeNull();
  expect(itemDiffHunks(null, `${atLimit}x\n`)).toBeNull();
});

test("a modified file still stops at the edit limit", () => {
  const diff = itemDiff({ ...textFile, status: "modified" }, "keep\n", `keep\n${"line\n".repeat(4097)}`);
  expect(diff.join("\n\n")).toContain("The diff is too long to show.");
});

test("question sets give intro, context and choice ids separately from live status", () => {
  const questions = itemQuestions({
    path: "ask.json",
    version: 1,
    intro: [{ ...block, id: "qs-00000001" }],
    questions: [
      {
        id: "pick",
        prompt: "Choose *one*",
        open: true,
        type: "one",
        options: [
          { id: "a", label: "[Alpha]", recommended: true },
          { id: "b", label: "Beta" },
        ],
        context: [{ ...block, id: "q-pick-00000001" }],
      },
      { id: "ready", prompt: "Ready?", open: false, type: "yes-no" },
    ],
  })
    .map(itemUnitMarkdown)
    .join("\n\n");
  expect(questions).toContain('Path: "ask.json"\nComment on a question: `question` with `path` and `questionId`.');
  expect(questions).toContain("[block qs-00000001]\n\n> Grow *seeds*.");
  expect(questions).toContain(
    "### `pick`: Choose \\*one\\*\n\nType: one.\n- `a`: \\[Alpha\\] (recommended)\n- `b`: Beta",
  );
  expect(questions).toContain("[block q-pick-00000001]\n\n> Grow *seeds*.");
  expect(questions).not.toMatch(/Open|Answered/);
  expect(
    itemQuestionStatus([
      { id: "pick", open: 1 },
      { id: "ready", open: 0 },
    ]),
  ).toEqual(["- `pick`: Open.", "- `ready`: Answered."]);
  expect(questions).toContain("Type: yes-no.\n- `yes`: Yes\n- `no`: No");
});

test("writeup block markers distinguish kinds even when the text is identical", () => {
  const ran = { ...block, id: "checked-00000001" };
  const alsoRan = { ...block, id: "checked-00000002" };
  const reasoned = { ...block, id: "checked-00000003" };
  const decide = { ...block, id: "needsYou-00000001" };
  const markdown = itemWriteup(
    {
      sections: [
        { key: "checked", label: "Checked", topic: null, blocks: [ran, alsoRan, reasoned] },
        { key: "needsYou", label: "Needs you", topic: null, blocks: [decide] },
      ],
      checked: [
        { kind: "ran", blockIds: [ran.id, alsoRan.id] },
        { kind: "reasoned", blockIds: [reasoned.id] },
      ],
      needsYou: [{ kind: "decide", blockIds: [decide.id] }],
    },
    1,
  )
    .map(itemUnitMarkdown)
    .join("\n\n");
  expect(markdown).toContain("[block checked-00000001] (ran)\n\n> Grow *seeds*.");
  expect(markdown).toContain("[block checked-00000002] (ran)");
  expect(markdown).toContain("[block checked-00000003] (reasoned)");
  expect(markdown).toContain("[block needsYou-00000001] (decide)");
});

test("decision options follow the last block once, escaping labels like question options", () => {
  const first = { ...block, id: "needsYou-00000001" };
  const last = { ...block, id: "needsYou-00000002" };
  const markdown = itemWriteup(
    {
      sections: [{ key: "needsYou", label: "Needs you", topic: null, blocks: [first, last] }],
      needsYou: [
        {
          kind: "decide",
          blockIds: [first.id, last.id],
          options: [
            { id: "a", label: "<script><img onerror>", recommended: true },
            { id: "b", label: "[x](javascript:run()) `code`" },
          ],
        },
      ],
    },
    1,
  )
    .map(itemUnitMarkdown)
    .join("\n\n");
  expect(markdown.indexOf("- `a`")).toBeGreaterThan(markdown.indexOf(last.id));
  expect(markdown).toContain(
    "> Grow *seeds*.\n>\n> - `a`: \\<script\\>\\<img onerror\\> (recommended)\n> - `b`: \\[x\\](javascript:run()) \\`code\\`",
  );
});

test("renames preserve exact JSON paths even when headings trim them", () => {
  const file = { ...textFile, path: " care.txt ", oldPath: " seed.txt ", status: "renamed" } as const;
  expect(itemDiff(file, "old", "new")[0]).toContain('Path: " care.txt "\nOld path: " seed.txt "');
});

test("flagged files explain the hidden side and number the retained side", () => {
  const file = { ...textFile, status: "modified" } as const;
  const old = itemDiff({ ...file, flag: "binary" }, "dry\n", null);
  expect(old.join("\n\n")).toContain("The new side is binary.\n\n```diff\n@@ old 1 new 0 @@\n- 1   | dry");
  const next = itemDiff({ ...file, flag: "oversized" }, null, "wet\n");
  expect(next.join("\n\n")).toContain("The old side is too large to show.\n\n```diff\n@@ old 0 new 1 @@\n+   1 | wet");
});

test.each(["source-lines", "lines"])("the printed fields and listing suffice for a %s target", (kind) => {
  const lines = ["dry", " wet ", "sun"];
  const markdown =
    kind === "source-lines"
      ? itemSourceDoc(textFile.path, { language: "text", lines: lines.map((text) => [{ text }]) }).join("\n\n")
      : [ITEM_DIFF, ...itemDiff({ ...textFile, status: "added" }, null, lines.join("\n"))].join("\n\n");
  const guidance = markdown.split("\n").find((line) => line.startsWith("Comment on lines:"));
  expect(guidance).toContain(`up to ${LIMITS.diffContextLines} lines`);
  expect(guidance).toContain("empty arrays allowed");
  expect(guidance).toContain("exact text of lines start through end, inclusive");
  const row = markdown.match(/^([+]?)[ ]*(\d+) \| ( wet )$/m);
  if (!row) throw new Error("Missing numbered line");
  const selected = {
    kind,
    path: JSON.parse(markdown.match(/^Path: (.+)$/m)?.[1] ?? "null"),
    ...(row[1] && { side: "new" }),
    start: Number(row[2]),
    end: Number(row[2]),
    lines: [row[3]],
    before: [],
    after: [],
  };
  for (const field of Object.keys(selected)) expect(guidance).toContain(`\`${field === "kind" ? kind : field}\``);
  expect(Target.parse(selected)).toMatchObject({ kind, path: textFile.path, start: 2, end: 2, lines: [" wet "] });
});

test("every target path is a copyable JSON string with escaped line separators", () => {
  const path = ' a"b\u2028c\u2029d.txt ';
  const value = '" a\\"b\\u2028c\\u2029d.txt "';
  expect(JSON.parse(value)).toBe(path);
  const docs = [itemSourceDoc(path, null), itemMarkdownDoc(path, null), itemHtmlDoc(path, "<p>text</p>")];
  const questions = itemQuestions({
    path,
    version: 1,
    questions: [{ id: "pick", prompt: "Ready?", open: true, type: "yes-no" }],
  });
  const diff = itemDiff({ ...textFile, status: "renamed", path, oldPath: path }, "dry", "wet");
  for (const [heading] of [...docs, questions, diff]) {
    expect(heading).toContain(`Path: ${value}`);
    expect(heading).not.toMatch(/[\u2028\u2029]/);
  }
  expect(diff[0]).toContain(`Old path: ${value}`);
  expect(itemTopic({ slug: "grow", title: "Grow", summary: "" }, [path]).body).toContain(`Files: ${value}`);
});

test("source chunks pack whole rows with the exact fence budget and preserve separators", () => {
  const first = `${"x".repeat(24553)}\r\u2028\u2029`;
  const lines = [first, "after"].map((text) => [{ text }]);
  const [, chunk, last] = itemSourceDoc("plan.ts", { language: "ts", lines });
  expect(chunk).toBe(`\`\`\`ts\n1 | ${first}\n\`\`\``);
  expect(last).toBe("```ts\n2 | after\n```");
});
