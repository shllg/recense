import type { RenderedBlock } from "@recense/contract";
import { expect, test } from "vitest";
import { DOWNLOAD_DIFF_LINES, itemDiffHunks } from "../render/download-diff.ts";
import {
  itemDiff,
  itemHeader,
  itemHtmlDoc,
  itemMarkdownDoc,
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
  expect(added.split("\n").slice(2, -1)).toEqual([
    "@@ old 0 new 1 @@",
    ...lines.map((line, i) => `+      ${String(i + 1).padStart(4)} | ${line}`),
  ]);
  expect(deleted.split("\n").slice(2, -1)).toEqual([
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

test("question sets give intro, context, status, explicit and built-in choice ids", () => {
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
    "### `pick`: Choose \\*one\\*\nType: one. Open.\n- `a`: \\[Alpha\\] (recommended)\n- `b`: Beta",
  );
  expect(questions).toContain("[block q-pick-00000001]");
  expect(questions).toContain("Type: yes-no. Answered.\n- `yes`: Yes\n- `no`: No");
});
