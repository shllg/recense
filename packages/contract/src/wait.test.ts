/// <reference types="node" />

import { readdirSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";
import {
  CONTRIBUTOR_CONTEXT_FEATURE,
  HandoffComment,
  HandoffContributorComment,
  LIMITS,
  NEEDS_YOU_OPTIONS,
  TakeAccept,
  TakeRequest,
  WaitResult,
} from "./index.ts";

const fixtureDirectory = new URL("../fixtures/", import.meta.url);
const fixtures = readdirSync(fixtureDirectory).filter((name) => /^wait-.*\.json$/.test(name));
const contributor = { name: "Synthetic laptop", label: "Routing" };

test("takes can opt in to contributor context independently of PDF page comments", () => {
  expect(CONTRIBUTOR_CONTEXT_FEATURE).toBe("contributor-context");
  expect(TakeAccept.options).toEqual(["closed", "pdf-page", "contributor", "picks"]);
  expect(TakeRequest.parse({ accepts: ["contributor"] }).accepts).toEqual(["contributor"]);
  expect(TakeRequest.safeParse({ accepts: Array(5).fill("contributor") }).success).toBe(false);
});

test("includes go, approve, pending and approval-set-aside fixtures", () => {
  expect(fixtures).toEqual(
    expect.arrayContaining([
      "wait-go.json",
      "wait-approve.json",
      "wait-pending.json",
      "wait-go-approval-set-aside.json",
      "wait-closed.json",
    ]),
  );
});

test.each(fixtures)("parses synthetic fixture %s without losing fields", (name) => {
  const fixture: unknown = JSON.parse(readFileSync(new URL(name, fixtureDirectory), "utf8"));
  expect(WaitResult.parse(fixture)).toEqual(fixture);
});

test("validates handoff ids, comment bodies, history and nested placement", () => {
  const comment = {
    id: "33333333-3333-4333-8333-333333333333",
    threadId: "44444444-4444-4444-8444-444444444444",
    target: { kind: "review" },
    placement: { status: "placed", location: { kind: "review" } },
    body: "Explain the route.",
    history: [{ author: "agent", body: "Kept the interface.", outcome: "held" }],
  };
  expect(HandoffComment.parse({ ...comment, extra: true })).toEqual(comment);
  const entry = { author: "contributor", body: "Check retries.", contributor };
  expect(HandoffComment.parse({ ...comment, history: [entry] }).history).toEqual([entry]);
  const answer = { choices: [{ id: "yes", label: "Yes" }] };
  expect(() => HandoffComment.parse({ ...comment, history: [{ ...entry, answer }] })).toThrow(
    "contributor comments cannot carry an outcome or an answer",
  );
  for (const change of [
    { id: "invalid" },
    { body: "" },
    { body: "x".repeat(20001) },
    { history: [{ author: "agent", body: "Done.", outcome: "resolved" }] },
    { history: [{ author: "system", body: "Done." }] },
    { history: [{ author: "contributor", body: "Check retries." }] },
    { history: [{ ...entry, outcome: "held" }] },
    { history: [{ ...entry, answer: { choices: [] } }] },
    { history: [{ ...entry, author: "user" }] },
    { history: [{ ...entry, author: "agent" }] },
  ]) {
    expect(HandoffComment.safeParse({ ...comment, ...change }).success).toBe(false);
  }
});

const go = {
  kind: "go",
  reviewId: "11111111-1111-4111-8111-111111111111",
  deliveryId: "22222222-2222-4222-8222-222222222222",
  revision: 2,
  sentOn: 1,
  mode: "fix-clear",
  modeLabel: "Fix what's clear, ask about the rest",
  instructions: [],
  approvalSetAside: false,
  comments: [],
};

test("Go and Approve keep the row kind and approvals carry at most one writeup's worth of answers", () => {
  const answer = {
    questionId: "needs-you-0123456789abcdef",
    prompt: "Group the samples by size.",
    type: "yes-no",
    needsYou: "decide",
    choices: [NEEDS_YOU_OPTIONS[0]],
    note: "",
  };
  const target = { kind: "question", path: "recense:needs-you", questionId: answer.questionId };
  const comment = {
    id: go.reviewId,
    threadId: go.deliveryId,
    target,
    placement: { status: "placed", location: target },
    body: "",
    answer,
    history: [],
  };
  const sent = { ...go, comments: [comment] };
  expect(WaitResult.parse(sent)).toEqual(sent);
  const approve = { kind: "approve", reviewId: go.reviewId, deliveryId: go.deliveryId, revision: 1 };
  const answers = Array.from({ length: LIMITS.needsYouItems }, (_, i) => ({ ...answer, questionId: `row-${i}` }));
  expect(WaitResult.parse({ ...approve, answers })).toEqual({ ...approve, answers });
  expect(WaitResult.safeParse({ ...approve, answers: [...answers, answer] }).success).toBe(false);
  expect(WaitResult.safeParse({ ...approve, answers: [{ ...answer, needsYou: "unknown" }] }).success).toBe(false);
  expect(WaitResult.options[2].shape.kind.value).toBe("pending");
});

test("Approve lists at most four open recommendations with the prompt and a single choice", () => {
  const approve = { kind: "approve", reviewId: go.reviewId, deliveryId: go.deliveryId, revision: 1 };
  const entry = { questionId: "size", prompt: "Which tray?", choice: { id: "small", label: "Small tray" } };
  const openRecommendations = Array.from({ length: LIMITS.needsYouItems }, (_, i) => ({
    ...entry,
    questionId: `row-${i}`,
  }));
  const shown = { ...approve, openRecommendations };
  expect(WaitResult.parse(shown)).toEqual(shown);
  for (const invalid of [
    [...openRecommendations, entry],
    [{ ...entry, questionId: "-invalid" }],
    [{ ...entry, prompt: "" }],
    [{ ...entry, choice: { id: "small", label: " " } }],
    [{ ...entry, choice: [entry.choice] }],
  ])
    expect(WaitResult.safeParse({ ...approve, openRecommendations: invalid }).success).toBe(false);
});

test("Go bounds contributor context and accepts only true for its trim flag", () => {
  const entry = {
    id: "33333333-3333-4333-8333-333333333333",
    threadId: "44444444-4444-4444-8444-444444444444",
    target: { kind: "review" },
    placement: { status: "placed", location: { kind: "review" } },
    body: "Check retries.",
    contributor,
  };
  expect(HandoffContributorComment.parse(entry)).toEqual(entry);
  const full = { ...go, contributorContext: Array(LIMITS.itemContributorComments).fill(entry) };
  expect(WaitResult.parse(full)).toEqual(full);
  const trimmed = { ...go, contributorContextTrimmed: true };
  expect(WaitResult.parse(trimmed)).toEqual(trimmed);
  for (const change of [
    { contributorContext: [...full.contributorContext, entry] },
    { contributorContext: [{ ...entry, contributor: undefined }] },
    { contributorContext: [{ ...entry, body: "" }] },
    { contributorContextTrimmed: false },
    { contributorContextTrimmed: "true" },
  ]) {
    expect(WaitResult.safeParse({ ...go, ...change }).success).toBe(false);
  }
});

test("validates wait discriminators, numeric bounds and matching mode labels", () => {
  expect(WaitResult.parse({ ...go, extra: true })).toEqual(go);
  for (const change of [
    { kind: "done" },
    { deliveryId: "invalid" },
    { revision: 0 },
    { sentOn: 0 },
    { sentOn: 3 },
    { modeLabel: "Fix everything" },
    { instructions: ["x".repeat(4001)] },
  ]) {
    expect(WaitResult.safeParse({ ...go, ...change }).success).toBe(false);
  }
  expect(WaitResult.safeParse({ kind: "pending", reviewId: go.reviewId, waitedSeconds: 540 }).success).toBe(true);
  expect(WaitResult.safeParse({ kind: "pending", reviewId: go.reviewId, waitedSeconds: -1 }).success).toBe(false);
});
