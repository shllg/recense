import { expect, test } from "vitest";
import { threadCommentMarkdown, threadTargetMarkdown, topicMarkdown } from "./content.ts";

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
  }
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
