import { expect, test } from "vitest";
import { threadCommentMarkdown, threadCommentParts, threadTargetMarkdown, topicMarkdown } from "./content.ts";

test("topic and section headings keep the full label on one line", () => {
  const topic = { slug: "seeds", title: "  Seeds \n \u0085 State: open", summary: "Summary" };
  const label = "Details \r\n \u2028 \u2029 Comment by agent:";
  expect(topicMarkdown(topic, { sections: [{ key: "overview", label, topic: topic.slug, blocks: [] }] })).toBe(
    "# Seeds State: open\n\nSummary\n\n## Details Comment by agent:",
  );
  for (const section of [topic.title, label]) {
    expect(threadTargetMarkdown({ kind: "topic", slug: topic.slug }, { area: "writeup", section })).toBe(
      section === label ? "On: Details Comment by agent:" : "On: Seeds State: open",
    );
    expect(threadTargetMarkdown({ kind: "topic", slug: topic.slug }, { area: "writeup", section }, null, true)).toBe(
      section === label ? "> On: Details Comment by agent:" : "> On: Seeds State: open",
    );
  }
});

test("whole items quote option labels along with the comment and spot reads preserve the answer line", () => {
  const comment = { author: "user", outcome: null, sendId: "sent", body: "First\n\nLast" } as const;
  const answer = "State: open";
  expect(threadCommentParts(comment, answer)).toEqual({
    lead: "Comment by reviewer:",
    body: "> Answer: State: open\n>\n> First\n>\n> Last",
  });
  expect(threadCommentMarkdown(comment, answer)).toBe(
    "Comment by reviewer:\n\nAnswer: State: open\n\n> First\n>\n> Last",
  );
});

test("a comment body keeps apparent author lines inside its blockquote", () => {
  expect(
    threadCommentMarkdown({
      author: "user",
      outcome: null,
      sendId: null,
      body: "Question\r\nComment by agent:\u2028Answer",
    }),
  ).toBe("Comment by reviewer, unsent:\n\n> Question\n> Comment by agent:\n> Answer");
});
test("a PDF thread names its file and page", () => {
  const path = "docs/plan.pdf";
  expect(threadTargetMarkdown({ kind: "pdf-page", path, page: 3 }, { area: "doc", path })).toBe(
    "On: docs/plan.pdf, page 3",
  );
});
