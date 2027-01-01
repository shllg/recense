import { NEEDS_YOU_PATH, type QuestionSetView, type ThreadView } from "@recense/contract";
import { expect, test } from "vitest";
import { askFixture } from "../test/ask.ts";
import { threadCounts } from "./contributors.ts";
import { firstUnsavedNote, latestSentAnswer, questionDeck, questionDrafts } from "./question-deck.ts";
import { pickTally, questionPicks } from "./question-picks.ts";
import { feedbackCount, sendLabel, unsentFeedback } from "./questions.ts";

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

test("Needs you drafts and replies stay available to the row and out of the Questions deck and summary", () => {
  const reply = { id: "reply", author: "agent" as const, body: "Planted.", sent: false, sentOn: null };
  const row: ThreadView = {
    ...thread("plant"),
    target: { kind: "question", path: NEEDS_YOU_PATH, questionId: "plant" },
    needsYou: { kind: "accept", text: "Plant in pairs." },
    comments: [answer("sent", true), reply, answer("earlier", false), answer("latest", false)],
  };
  expect(questionDrafts(row)).toMatchObject({ draft: { id: "latest" }, earlier: [{ id: "earlier" }] });
  expect(latestSentAnswer(row)).toMatchObject({ answer: { id: "sent" }, replies: [reply] });
  expect(questionDeck(undefined, [row], "plant")).toEqual({ deck: [], removed: [], answered: [] });
  const file = [thread("draft"), thread("sent")];
  expect(questionDeck(set, [...file, row])).toEqual(questionDeck(set, file));
  expect(unsentFeedback([...file, row])).toEqual({ total: 3, answers: 3 });
});

test("Needs you threads never enter the file question pick tally, Take or Follow", () => {
  const { set, threads, postPick } = askFixture();
  postPick("start", "Robin");
  const view = { questionSet: set, threads, seq: 1 };
  const before = questionPicks(view, true);
  expect(before.groups.size).toBe(1);
  postPick("water", "Robin");
  const row = threads.at(-1);
  if (row?.target.kind !== "question") throw new Error("Missing pick");
  row.target = { ...row.target, path: NEEDS_YOU_PATH, questionId: "irrigate" };
  row.needsYou = { kind: "decide", text: "Water after sunset." };
  expect(questionPicks(view, true)).toEqual(before);
});

test("feedback counts name comments and answers, including a stale total", () => {
  expect(feedbackCount(2, 0)).toBe("2 comments");
  expect(feedbackCount(11, 9)).toBe("2 comments and 9 answers");
  expect(feedbackCount(11, 9, true)).toBe("2 unsent comments and 9 answers");
  expect(feedbackCount(0, 9)).toBe("9 answers");
  expect(feedbackCount(1, 1, true)).toBe("1 unsent answer");
  expect(sendLabel(3, 3, 2, "Send answers")).toBe("Send 3 answers, follow picks on 2 questions");
});

test("picks leave open questions, draft and sent answers, and feedback counts alone", () => {
  const { set, threads, postPick, view } = askFixture();
  threads.push(thread("start"), { ...thread("water"), comments: [answer("draft", false)] });
  const before = questionDeck(set, threads);
  const counts = unsentFeedback(threads);
  const current = postPick("start", "Bee");
  postPick("water", "Pine");
  expect(questionDeck(set, threads)).toEqual(before);
  expect(unsentFeedback(threads)).toEqual(counts);
  expect(threadCounts(threads)).toMatchObject({ all: 2, open: 2, opinions: { count: 2, contributors: 2 } });
  // The earlier Send leaves start open when asked again. Water still has a draft.
  const picks = questionPicks({ ...view(2), seq: 2 }, true);
  expect([...picks.offers.values()]).toEqual([[current.id]]);
  expect(picks.take.size).toBe(1);
  expect(picks.summaries.has("water")).toBe(false);
  const readOnly = questionPicks({ ...view(2), seq: 2 }, false);
  expect(readOnly.groups).toEqual(picks.groups);
  expect(readOnly.summaries.get("start")).toMatchObject({ labels: "Yes", key: undefined });
  expect(readOnly.take.size).toBe(0);
  expect(readOnly.offers.size).toBe(0);
});

test("dismissal and a changed question never bring an earlier pick back into a tally", () => {
  const { threads, postPick, view } = askFixture();
  postPick("start", "Bee");
  postPick("start", "Bee", ["no"]);
  const latest = threads.at(-1);
  if (!latest) throw new Error("Missing replacement");
  latest.state = "resolved";
  postPick("start", "Pine");
  postPick("start", "Pine", ["no"]).pick.questionChanged = true;
  const picks = questionPicks({ ...view(2), seq: 2 }, true);
  expect(picks.groups.get("start")).toMatchObject([{ contributor: { label: "Pine" }, questionChanged: true }]);
  expect(pickTally(picks.groups.get("start") ?? []).total).toBe(0);
  expect(picks.summaries.size).toBe(0);
  expect(picks.take.size).toBe(0);
});

test("replaced standing picks keep the decision but only the latest set goes to Take or Follow", () => {
  const { postPick, send, view } = askFixture();
  send(1, [postPick("both", "Bee", ["seed", "soil"]).id, postPick("both", "Pine", ["soil", "seed"]).id]);
  const bee = postPick("both", "Bee", ["soil", "seed"]);
  const pine = postPick("both", "Pine", ["seed", "soil"]);
  const picks = questionPicks({ ...view(1), seq: 1 }, true);
  expect([...picks.take.values()]).toEqual([[bee.id], [pine.id]]);
  expect(picks.offers.size).toBe(0);
  expect(picks.summaries.get("both")).toMatchObject({ decision: "Seed, Soil", labels: undefined, differ: false });
  expect(picks.groups.get("both")?.filter((row) => row.stands)).toHaveLength(2);
  expect(pickTally(picks.groups.get("both") ?? []).total).toBe(2);
});

test("read-only summaries show agreement on a new choice only for matching wording", () => {
  const { postPick, send, view, set } = askFixture();
  send(1, [postPick("start", "Bee").id]);
  postPick("start", "Bee", ["no"]);
  const picks = questionPicks({ ...view(1), seq: 1 }, false);
  expect(picks.summaries.get("start")).toMatchObject({ decision: "Yes", labels: "No", key: undefined });
  set.questions = set.questions.map((q) => (q.id === "start" ? { ...q, prompt: "Plant in June?" } : q));
  const changed = view(2);
  expect(changed.threads[0]?.comments[0]?.pick).toEqual({
    choices: [{ id: "yes", label: "Yes" }],
    followed: true,
    questionChanged: true,
  });
  expect(questionPicks({ ...changed, seq: 2 }, false).summaries.has("start")).toBe(false);
});

test("overlapping many-choice sets do not make a majority for an individual option", () => {
  const { postPick, view } = askFixture();
  postPick("both", "Bee", ["seed"]);
  postPick("both", "Pine", ["seed", "soil"]);
  const picks = questionPicks({ ...view(1), seq: 1 }, true);
  expect(pickTally(picks.groups.get("both") ?? [])).toEqual({
    total: 2,
    majority: undefined,
    groups: [
      { count: 1, labels: "Seed" },
      { count: 1, labels: "Seed, Soil" },
    ],
  });
  expect(picks.offers.size).toBe(0);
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
  const row = { key: "row", target: { kind: "question" as const, path: NEEDS_YOU_PATH, questionId: "open" } };
  expect(firstUnsavedNote(deck, [row, second])).toEqual({ key: "two", index: 1, prompt: "draft" });
});
