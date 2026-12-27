import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import {
  CONTRIBUTOR_PICKS_FEATURE,
  ContributionBatch,
  currentPicks,
  HandoffPick,
  IssueGrantRequest,
  LIMITS,
  newestPicks,
  SendRequest,
  TakePicksRequest,
  TakePicksResult,
  TakeRequest,
  ThreadView,
  tallyPicks,
} from "./index.ts";

const contributor = { name: "Synthetic tablet", label: "Garden" };
const target = { kind: "question", questionId: "fruit", path: "garden.json" };
const body = "Both grow here.";
const choices = [
  { id: "apple", label: "Apple" },
  { id: "pear", label: "Pear" },
];
const pick = { choices: ["apple", "pear"] };
const batch = { revision: 1, label: contributor.label, comments: [{ target, body, pick }] };

test("a question requires one strict pick with distinct choices and reasons", () => {
  expect(CONTRIBUTOR_PICKS_FEATURE).toBe("contributor-picks");
  for (const scopes of [["pick"], ["pick", "comment"]]) expect(IssueGrantRequest.parse({ scopes })).toEqual({ scopes });
  expect(ContributionBatch.parse(batch)).toEqual(batch);
  for (const patch of [
    { pick: undefined },
    { pick: { choices: [] } },
    { pick: { choices: ["pear", "pear"] } },
    { pick: { choices: Array.from({ length: LIMITS.questionOptions + 1 }, (_, i) => `fruit-${i}`) } },
    { pick: { ...pick, stands: true } },
    { target: { ...target, extra: true } },
    { body: " " },
    { target: { kind: "file", path: "garden.ts" } },
  ])
    expect(ContributionBatch.safeParse({ ...batch, comments: [{ target, body, pick, ...patch }] }).success).toBe(false);
  expect(ContributionBatch.safeParse({ ...batch, comments: [...batch.comments, ...batch.comments] }).success).toBe(
    false,
  );
});

const id = randomUUID();
const threadId = randomUUID();
test("only contributor comments on questions carry pick metadata", () => {
  const comment = {
    id,
    author: "contributor",
    contributor,
    body,
    sent: false,
    sentOn: null,
    pick: { choices, followed: true, questionChanged: true },
  };
  const thread = {
    id: threadId,
    target,
    createdOn: 1,
    placement: { status: "placed", location: target },
    state: "open",
    comments: [comment],
  };
  expect(ThreadView.parse(thread)).toEqual(thread);
  const withPick = (flags: object) => ({ ...thread, comments: [{ ...comment, pick: { choices, ...flags } }] });
  const standing = withPick({ followed: true, stands: true });
  expect(ThreadView.parse(standing)).toEqual(standing);
  expect(ThreadView.safeParse(withPick({ stands: true })).success).toBe(false);
  expect(ThreadView.safeParse(withPick({ followed: true, stands: true, questionChanged: true })).success).toBe(false);
  expect(ThreadView.safeParse({ ...thread, target: { kind: "review" } }).success).toBe(false);
  for (const patch of [{ pick: undefined }, { author: "agent", contributor: undefined }, { pick: { choices: [] } }])
    expect(ThreadView.safeParse({ ...thread, comments: [{ ...comment, ...patch }] }).success).toBe(false);
});

test("only a Go can follow distinct pick ids and only unchanged decisions can stand in feedback", () => {
  const go = { kind: "go", revision: 1, followPicks: [id] };
  expect(SendRequest.parse(go)).toEqual(go);
  expect(SendRequest.safeParse({ ...go, kind: "approve" }).success).toBe(false);
  const request = { ...contributor, revision: 1, picks: [id] };
  for (const followPicks of [
    [id, id],
    ["fruit"],
    Array.from({ length: LIMITS.itemContributorComments + 1 }, () => randomUUID()),
  ]) {
    expect(SendRequest.safeParse({ ...go, followPicks }).success).toBe(false);
    expect(TakePicksRequest.safeParse({ ...request, picks: followPicks }).success).toBe(false);
  }
  for (const picks of [undefined, []]) expect(TakePicksRequest.safeParse({ ...request, picks }).success).toBe(false);
  expect(TakePicksRequest.parse(request)).toEqual(request);
  expect(TakePicksRequest.safeParse({ ...request, choices }).success).toBe(false);
  expect(TakePicksResult.parse({ taken: 0 })).toEqual({ taken: 0 });
  expect(TakePicksResult.safeParse({ taken: -1 }).success).toBe(false);
  const accepts = ["closed", "pdf-page", "contributor", "picks"];
  expect(TakeRequest.parse({ accepts }).accepts).toEqual(accepts);
  const handoff = {
    id,
    threadId,
    questionId: target.questionId,
    prompt: "What grows?",
    type: "many",
    choices,
    contributor,
    stands: true,
    reasons: body,
  };
  expect(HandoffPick.parse(handoff)).toEqual(handoff);
  expect(HandoffPick.safeParse({ ...handoff, questionChanged: true }).success).toBe(false);
});

test("the newest pick supersedes even when dismissed or changed, and agreement compares sets", () => {
  const a = { contributor, questionId: "fruit", state: "open", choices };
  const b = { ...a, contributor: { ...contributor, name: "Synthetic phone" }, choices: choices.toReversed() };
  const c = { ...a, contributor: { ...contributor, label: "Weather" }, choices: choices.slice(0, 1) };
  const changed = { ...c, questionChanged: true };
  const rows = [a, b, c, { ...a, state: "resolved" }, changed, { ...a, questionId: "tree" }];
  expect(newestPicks(rows)).toEqual([b, changed, rows[5]]);
  expect(currentPicks(rows).get("fruit")).toEqual([b]);
  expect(tallyPicks([a, b])).toEqual({
    total: 2,
    counts: new Map([
      ["apple", 2],
      ["pear", 2],
    ]),
    agreed: ["apple", "pear"],
  });
  expect(tallyPicks([a, b, c]).agreed).toBeUndefined();
  expect(tallyPicks([]).agreed).toBeUndefined();
});
