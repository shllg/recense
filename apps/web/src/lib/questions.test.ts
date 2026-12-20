import type { QuestionSetView, ThreadView } from "@recense/contract";
import { expect, test } from "vitest";
import { firstUnsavedNote, questionDeck } from "./question-deck.ts";
import { feedbackCount, unsentFeedback } from "./questions.ts";

const set: QuestionSetView = {
  path: "ask.json",
  version: 1,
  questions: ["open", "draft", "sent", "changed"].map((id) => ({
    id,
    prompt: id,
    type: "yes-no",
    open: id === "open",
  })),
};
const answer = (id: string, sent: boolean): ThreadView["comments"][number] => ({
  id,
  sent,
  sentOn: sent ? 1 : null,
  body: "",
  author: "user",
  answer: { choices: [{ id: "yes", label: "Yes" }] },
});
function thread(id: string): ThreadView {
  return {
    id,
    createdOn: 1,
    state: "open",
    target: { kind: "question", path: set.path, questionId: id },
    placement: { status: "unplaced", reason: "not-placed" },
    comments: [answer(id, id !== "draft")],
  };
}
test("cards and answer history follow the set, keeping the latest sent answer and only its agent replies", () => {
  const threads = ["removed", "changed", "sent", "draft"].map(thread);
  const reply = { ...answer("reply", true), author: "agent" as const, answer: undefined, body: "Will do" };
  threads[1] = {
    ...thread("changed"),
    questionChanged: true,
    comments: [answer("first", true), reply, answer("second", true), reply],
  };
  const { deck, answered } = questionDeck(set, threads);
  expect(deck.map((c) => c.question.id)).toEqual(["open", "draft"]);
  expect(answered.map((entry) => entry.id)).toEqual(["sent", "changed", "removed"]);
  expect(answered[1]).toMatchObject({ changed: true, answer: { id: "second" }, replies: [reply] });
  expect(answered[2]?.question).toBeUndefined();
  expect(unsentFeedback(threads)).toEqual({ total: 1, answers: 1 });
});
test("one card and one removed row each keep every earlier draft in thread order", () => {
  const threads = ["draft", "removed"].map((id) => ({
    ...thread(id),
    comments: [
      answer("first", false),
      answer("sent", true),
      answer("second", false),
      { ...answer("reply", false), author: "agent" as const, answer: undefined },
      answer("newest", false),
    ],
  }));
  const { deck, removed } = questionDeck({ ...set, questions: set.questions.filter((q) => q.id === "draft") }, threads);
  const drafts = { draft: { id: "newest" }, earlier: [{ id: "first" }, { id: "second" }] };
  expect(deck).toMatchObject([drafts]);
  expect(removed).toMatchObject([drafts]);
});

test("feedback counts name comments and answers, including a stale total", () => {
  expect(feedbackCount(2, 0)).toBe("2 comments");
  expect(feedbackCount(11, 9)).toBe("2 comments and 9 answers");
  expect(feedbackCount(11, 9, true)).toBe("2 unsent comments and 9 answers");
  expect(feedbackCount(0, 9)).toBe("9 answers");
  expect(feedbackCount(1, 1, true)).toBe("1 unsent answer");
});

test("a renamed set keeps draft and history by question ID and prefers the newest thread", () => {
  const dropped = { ...answer("draft", false), answer: { choices: [], dropped: [{ id: "old", label: "Old choice" }] } };
  const threads = [
    thread("sent"),
    {
      ...thread("sent"),
      target: { kind: "question" as const, path: "other.json", questionId: "sent" },
      comments: [answer("previous", true), dropped],
    },
    {
      ...thread("review"),
      target: { kind: "review" as const },
      comments: [{ ...answer("note", false), answer: undefined }],
    },
  ];
  const { deck, answered } = questionDeck(set, threads);
  expect(deck.map((c) => c.question.id)).toEqual(["open", "sent"]);
  expect(deck[1]?.draft).toEqual(dropped);
  expect(answered.map((entry) => entry.answer.id)).toEqual(["previous"]);
  expect(unsentFeedback(threads)).toEqual({ total: 2, answers: 1 });
});

test("Show finds question notes in deck order and skips regular edits", () => {
  const { deck } = questionDeck(set, [thread("draft")]);
  const edit = { key: "edit", target: null, commentId: "draft" };
  const first = { key: "one", target: thread("open").target };
  const second = { key: "two", target: thread("draft").target };
  expect(firstUnsavedNote(deck, [second, first])).toEqual({ key: "one", index: 0, prompt: "open" });
  expect(firstUnsavedNote(deck, [edit, second])).toEqual({ key: "two", index: 1, prompt: "draft" });
  expect(firstUnsavedNote(deck, [edit])).toBeUndefined();
});
