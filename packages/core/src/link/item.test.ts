import { LIMITS, type RenderedBlock, Target } from "@recense/contract";
import { expect, test } from "vitest";
import { DOWNLOAD_DIFF_LINES, itemDiffHunks } from "../render/download-diff.ts";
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
} from "./item.ts";

const block: RenderedBlock = {
  id: "overview-00000001",
  section: "overview",
  kind: "paragraph",
  html: "<p>Grow <em>seeds</em>.</p>",
  text: "Grow seeds.",
};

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
  );
  expect(content).not.toContain("Hidden");
  expect(content).toContain("### First \\*step\\*\nTopic: `seeds`\n\n[block overview-00000001]\nGrow *seeds*.");
  expect(itemWriteup({ sections: [] }, 1)).toBe("");
  expect(itemTopic({ slug: "seeds", title: "Care", summary: "## Threads" }, ["a.ts", "b`c.ts"])).toBe(
    "### Care\nTopic: `seeds`. Files: `a.ts`, ``b`c.ts``.\n\\## Threads",
  );
});

test("block text cannot create a fake threads heading and HTML uses passage text", () => {
  const markdown = itemMarkdownDoc("read_me.md", [
    { ...block, id: "doc-00000001-12345678", html: "<p>## Threads</p>" },
  ]);
  expect(markdown).toContain("### read\\_me.md (Markdown)");
  expect(markdown).toContain(
    "`doc-span` with `path` `read_me.md` and `blockId`.\n[block doc-00000001-12345678]\n\\## Threads",
  );
  const html = itemHtmlDoc("plan.html", "<p>dry <b>seeds</b> grow ``` &lt;/script&gt;</p><script>hidden</script>");
  expect(html).toContain(
    "Text from an HTML page can include parts the page hides.\n````\ndry seeds grow ``` </script>\n````",
  );
  expect(html).not.toContain("hidden");
});

test("source line numbers align and hostile text stays fenced", () => {
  const lines = ["```", "</script>", "## Threads", "4", "5", "6", "7", "8", "9", "10"].map((text) => [{ text }]);
  const source = itemSourceDoc("plan.ts", { language: "ts", lines });
  expect(source).toContain("````ts\n 1 | ```\n 2 | </script>\n 3 | ## Threads\n");
  expect(source).toMatch(/10 \| 10\n````$/);
});

test("diff hunks count each side independently and describe unavailable text", () => {
  const file = { path: "care.ts", oldPath: "seed.ts", topic: "care", status: "renamed", flag: null } as const;
  const diff = itemDiff(file, "one\ntwo\nthree\n", "one\n```\nthree\n");
  expect(diff).toBe(
    [
      "### care.ts (renamed; was seed.ts)",
      "Path: `care.ts`",
      "Old path: `seed.ts`",
      "Topic: `care`",
      "````diff",
      "@@ old 1 new 1 @@",
      "  1 1 | one",
      "- 2   | two",
      "+   2 | ```",
      "  3 3 | three",
      "````",
    ].join("\n"),
  );
  expect(itemDiff(file, null, null)).toContain("No text side");
  expect(itemDiff({ ...file, flag: "binary" }, null, null)).toContain("Binary file: no lines.");
  expect(itemDiff({ ...file, flag: "oversized" }, null, null)).toContain("Too large to show.");
});

const textFile = { path: "care.txt", oldPath: null, topic: null, flag: null };

test.each([null, ""])("a missing or empty side (%j) lists all 5000 added or deleted lines in one hunk", (empty) => {
  const lines = Array.from({ length: 5000 }, (_, i) => `line ${i + 1}`);
  const text = `${lines.join("\r\n")}\r\n`;
  const added = itemDiff({ ...textFile, status: "added" }, empty, text);
  const deleted = itemDiff({ ...textFile, status: "deleted" }, text, empty);
  expect(added.split("\n").slice(3, -1)).toEqual([
    "@@ old 0 new 1 @@",
    ...lines.map((line, i) => `+      ${String(i + 1).padStart(4)} | ${line}`),
  ]);
  expect(deleted.split("\n").slice(3, -1)).toEqual([
    "@@ old 1 new 0 @@",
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
  expect(diff).toContain("The diff is too long to show.");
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
  });
  expect(questions).toContain("`question` with `path` `ask.json` and `questionId`.");
  expect(questions).toContain("[block qs-00000001]\nGrow *seeds*.");
  expect(questions).toContain(
    "### `pick`: Choose \\*one\\*\nType: one.\n- `a`: \\[Alpha\\] (recommended)\n- `b`: Beta",
  );
  expect(questions).toContain("[block q-pick-00000001]");
  expect(questions).not.toMatch(/Open|Answered/);
  expect(
    itemQuestionStatus([
      { id: "pick", open: 1 },
      { id: "ready", open: 0 },
    ]),
  ).toBe("## Question status\n- `pick`: Open.\n- `ready`: Answered.");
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
  );
  expect(markdown).toContain("[block checked-00000001] (ran)");
  expect(markdown).toContain("[block checked-00000002] (ran)");
  expect(markdown).toContain("[block checked-00000003] (reasoned)");
  expect(markdown).toContain("[block needsYou-00000001] (decide)");
});

test("renames preserve exact paths in inline code even when headings trim them", () => {
  const file = { ...textFile, path: " care.txt ", oldPath: " seed.txt ", status: "renamed" } as const;
  expect(itemDiff(file, "old", "new")).toContain("Path: `  care.txt  `\nOld path: `  seed.txt  `");
});

test("flagged files explain the hidden side and number the retained side", () => {
  const file = { ...textFile, status: "modified" } as const;
  const old = itemDiff({ ...file, flag: "binary" }, "dry\n", null);
  expect(old).toContain("The new side is binary.\n```diff\n@@ old 1 new 0 @@\n- 1   | dry");
  const next = itemDiff({ ...file, flag: "oversized" }, null, "wet\n");
  expect(next).toContain("The old side is too large to show.\n```diff\n@@ old 0 new 1 @@\n+   1 | wet");
});

test.each(["source-lines", "lines"])("the printed fields and listing suffice for a %s target", (kind) => {
  const lines = ["dry", " wet ", "sun"];
  const markdown =
    kind === "source-lines"
      ? itemSourceDoc(textFile.path, { language: "text", lines: lines.map((text) => [{ text }]) })
      : `${ITEM_DIFF}\n\n${itemDiff({ ...textFile, status: "added" }, null, lines.join("\n"))}`;
  const guidance = markdown.split("\n").find((line) => line.startsWith("Comment on lines:"));
  expect(guidance).toContain(`up to ${LIMITS.diffContextLines} lines`);
  expect(guidance).toContain("empty arrays allowed");
  expect(guidance).toContain("exact text of lines start through end, inclusive");
  const row = markdown.match(/^([+]?)[ ]*(\d+) \| ( wet )$/m);
  if (!row) throw new Error("Missing numbered line");
  const selected = {
    kind,
    path: markdown.match(/(?:`path`|Path:) `([^`]+)`/)?.[1],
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
