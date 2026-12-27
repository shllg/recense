import { randomUUID } from "node:crypto";
import {
  ContributionResult,
  GrantIssued,
  InboxList,
  LEASE_SECONDS,
  LIMITS,
  PublishResponse,
  type Question,
  type ReviewEvent,
  ReviewView,
  RevisionView,
  TakePicksResult,
  ThreadCreated,
  WaitResult,
} from "@recense/contract";
import { and, eq } from "drizzle-orm";
import { beforeEach, expect, onTestFinished, test } from "vitest";
import { comments, grants, picks } from "../../db/schema.ts";
import { releaseUnreturnedDelivery } from "../mailbox/take.ts";
import { error, mailboxFixture, seedComments } from "../mailbox/test-support.ts";
import { executeWork } from "../publish/work.ts";
import { required } from "./import-test-support.ts";

let f: Awaited<ReturnType<typeof mailboxFixture>>;
let id: string;
const options = [
  { id: "apple", label: "Apple" },
  { id: "pear", label: "Pear" },
];
const questions: Question[] = [
  { id: "plant", type: "yes-no", prompt: "Plant now?" },
  { id: "first", type: "one", prompt: "First fruit?", options },
  { id: "fruit", type: "many", prompt: "Which fruit?", options },
  { id: "notes", type: "text", prompt: "Anything else?" },
];
async function publish(set = questions, path = "garden.json") {
  const newBlob = await f.deps.blobs.put(
    f.ownerId,
    Buffer.from(JSON.stringify({ version: 1, questions: set })),
    "application/json",
  );
  const response = await f.request(
    "/publish",
    "POST",
    {
      reviewKey: "c".repeat(64),
      repo: null,
      branch: null,
      title: "Garden",
      head: null,
      base: null,
      writeup: { overview: "", tldr: "", decisions: null, topics: {} },
      topics: [],
      files: [{ path, role: "questions", newBlob, oldBlob: null, oldPath: null, flag: null }],
    },
    "agent",
  );
  expect(response.status).toBe(200);
  return PublishResponse.parse(await response.json()).reviewId;
}
beforeEach(async () => {
  f = await mailboxFixture();
  onTestFinished(() => f.cleanup());
  id = await publish();
});

const path = (action: string) => `/reviews/${id}/${action}`;
const view = async (revision = 1) =>
  RevisionView.parse(await (await f.request(path(`revisions/${revision}`), "GET")).json());
async function viewPicks(revision = 1) {
  const { threads } = await view(revision);
  return threads.flatMap((thread) =>
    thread.comments.flatMap(({ id, pick }) =>
      pick ? [{ id, followed: !!pick.followed, stands: !!pick.stands, changed: !!pick.questionChanged }] : [],
    ),
  );
}
const inbox = async () =>
  InboxList.parse(await (await f.request("/reviews", "GET")).json()).items.find((row) => row.id === id);
const target = (questionId: string) => ({ kind: "question", questionId, path: "garden.json" });
const pick = (questionId = "plant", choices = ["yes"], body = "The **soil** is ready.") => ({
  target: target(questionId),
  body,
  pick: { choices },
});
async function grant(scopes = ["pick"]) {
  const response = await f.request(path("grants"), "POST", { scopes });
  expect(response.status).toBe(201);
  return GrantIssued.parse(await response.json());
}
const post = (body: unknown) => f.request(path("contributions"), "POST", body, "agent");
async function contribute(label: string, entries = [pick()], revision = 1, summary?: string) {
  const { code } = await grant(summary ? ["pick", "comment"] : ["pick"]);
  const response = await post({ code, revision, label, comments: entries, summary });
  expect(response.status).toBe(200);
  const result = ContributionResult.parse(await response.json());
  return { ...result, first: required(result.posted[0]) };
}
const go = (followPicks: string[], revision = 1) => ({ kind: "go", revision, followPicks });
const follow = (ids: string[], revision = 1) => f.request(path("sends"), "POST", go(ids, revision));
async function changed(ids: string[], revision = 1) {
  const response = await follow(ids, revision);
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({
    error: { code: "invalid_state", message: "The picks changed. Check them and try again." },
  });
}
async function answer(questionId = "plant", choices = ["no"]) {
  const response = await f.request(path("threads"), "POST", {
    revision: 1,
    target: target(questionId),
    answer: { choices },
    body: "",
  });
  expect(response.status).toBe(201);
  return ThreadCreated.parse(await response.json());
}
const take = (accepts: string[], maxBytes?: number) => f.request(path("take"), "POST", { accepts, maxBytes }, "agent");
async function delivery(accepts = ["picks", "contributor"], maxBytes?: number) {
  const response = await take(accepts, maxBytes);
  expect(response.status).toBe(200);
  const text = await response.text();
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(maxBytes ?? LIMITS.handoffBytes);
  const raw = JSON.parse(text);
  const result = WaitResult.parse(raw);
  expect(result).toEqual(raw);
  if (result.kind !== "go") throw new Error("Missing Go");
  return result;
}

test("a batch requires every scope, including the summary, through the write transaction", async () => {
  const comment = await grant(["comment"]);
  const only = await grant();
  const batch = { code: only.code, revision: 1, label: "Clay", comments: [pick()] };
  for (const patch of [
    { code: comment.code },
    { summary: "Check." },
    { comments: [pick(), { target: { kind: "file", path: "a" }, body: "Check." }] },
  ]) {
    const response = await post({ ...batch, ...patch });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      error: { code: "not_found", message: expect.stringContaining("The code is unknown") },
    });
  }
  f.deps.publishExecutor = async (work) => {
    await f.db.query((q) =>
      q
        .update(grants)
        .set({ scopes: ["comment"] })
        .where(and(eq(grants.ownerId, f.ownerId), eq(grants.id, only.grant.id))),
    );
    return executeWork(work);
  };
  await error(await post(batch), 404, "not_found");
  expect((await view()).threads).toEqual([]);
});

test("a code with both scopes cannot place a pick on an item without questions", async () => {
  const path = `/reviews/${f.reviewId}`;
  const scopes = ["comment", "pick"];
  const { code } = GrantIssued.parse(await (await f.request(`${path}/grants`, "POST", { scopes })).json());
  const batch = { code, revision: 1, label: "Clay", comments: [pick()] };
  const response = await f.request(`${path}/contributions`, "POST", batch, "agent");
  expect(ContributionResult.parse(await response.json())).toMatchObject({
    posted: [],
    refused: [{ at: 0, reason: "target-missing" }],
  });
});

test("validates options on the named revision and refuses only the invalid entries", async () => {
  await publish([{ id: "plant", type: "text", prompt: "Why?" }]);
  const result = await contribute("Clay", [
    pick(),
    pick("first", ["apple", "pear"]),
    pick("fruit", ["lime"]),
    pick("notes"),
    pick("unknown"),
  ]);
  expect(result.refused.map(({ reason }) => reason)).toEqual([
    "pick-invalid",
    "pick-invalid",
    "pick-invalid",
    "target-missing",
  ]);
  expect((await view(2)).threads[0]?.comments[0]?.pick).toMatchObject({ questionChanged: true });
  const { code } = await grant();
  const batch = { code, label: "Clay", revision: 1, comments: [pick("plant", ["yes", "no"])] };
  expect(ContributionResult.parse(await (await post(batch)).json()).refused[0]?.reason).toBe("pick-invalid");
  const wrongPath = { ...pick(), target: { ...target("plant"), path: "other.json" } };
  const response = await post({ ...batch, comments: [wrongPath] });
  expect(ContributionResult.parse(await response.json()).refused[0]).toMatchObject({
    reason: "target-missing",
    message: expect.stringContaining("file path"),
  });
  await changed([result.first.commentId], 2);
});

test("replaced picks still count toward the contributor comment limit", async () => {
  const { code } = await grant();
  const entries = [pick(), pick("first", ["apple"]), pick("fruit", ["pear"])];
  const batch = { code, revision: 1, label: "Clay", comments: entries };
  for (let i = 0; i < LIMITS.contributorComments; i += entries.length) expect((await post(batch)).status).toBe(200);
  await error(await post({ ...batch, comments: [pick()] }), 409, "invalid_state");
});

test("two recommendations remain separate from answers and only the reviewer can take or follow", async () => {
  const a = await contribute("Clay");
  const b = await contribute("Sand");
  const ids = [a.first.commentId, b.first.commentId];
  const shown = await view();
  expect(shown.threads.map((t) => t.comments[0])).toMatchObject(
    [a, b].map(({ contributor }) => ({
      author: "contributor",
      contributor,
      sent: false,
      sentOn: null,
      html: expect.stringContaining("<strong>soil</strong>"),
      pick: { choices: [{ id: "yes", label: "Yes" }] },
    })),
  );
  expect(shown.questionSet?.questions.every((q) => q.open)).toBe(true);
  expect(await inbox()).toMatchObject({ openQuestions: 4, unsentCount: 0 });
  await error(await follow([]), 400, "empty_send");
  const request = { ...a.contributor, revision: 1, picks: [a.first.commentId] };
  for (const [route, body] of [
    ["picks/take", request],
    ["sends", go(ids)],
  ] as const) {
    await error(await f.request(path(route), "POST", body, "agent"), 403, "forbidden");
    await error(await f.request(path(route), "POST", body, "foreign"), 404, "unknown_review");
  }
  await error(await f.request(path("picks/take"), "POST", { ...request, label: "Unknown" }), 404, "not_found");
  await error(
    await f.request(
      path("contributions"),
      "POST",
      { code: (await grant()).code, revision: 1, label: "Clay", comments: [pick()] },
      "stranger",
    ),
    404,
    "unknown_review",
  );
  await error(await f.request(path("take"), "POST", { accepts: ["picks"] }, "stranger"), 404, "unknown_review");
  await error(await f.request(path("contributors/clear"), "POST", a.contributor, "foreign"), 404, "unknown_review");
  await error(
    await f.request(`/threads/${a.first.threadId}/comments`, "POST", { body: "More" }, "foreign"),
    404,
    "not_found",
  );
  await error(await f.request(`/threads/${a.first.threadId}/comments`, "POST", { body: "More" }), 409, "invalid_state");
  await changed([a.first.commentId]);
  await changed([...ids, randomUUID()]);
  await error(await f.request(`/reviews/${f.reviewId}/sends`, "POST", go(ids)), 409, "invalid_state");
  expect((await f.request(`/threads/${b.first.threadId}/resolve`)).status).toBe(204);
  await changed(ids);
  expect((await f.request(`/threads/${b.first.threadId}/reopen`)).status).toBe(204);
  expect((await follow(ids)).status).toBe(201);
  await changed(ids);
  expect(await inbox()).toMatchObject({ openQuestions: 4, unsentCount: 0 });
  expect(ReviewView.parse(await (await f.request(`/reviews/${id}`, "GET")).json()).revisions[0]).toMatchObject({
    sends: 1,
    sentComments: 0,
  });
  expect((await view()).threads.map((row) => row.comments[0])).toMatchObject(
    ids.map(() => ({ sent: false, sentOn: null, pick: { followed: true, stands: true } })),
  );
});

test("following freezes dismissal in the resolve transaction but still allows reopening", async () => {
  const { first } = await contribute("Clay");
  const thread = `/threads/${first.threadId}`;
  expect((await follow([first.commentId])).status).toBe(201);
  await error(await f.request(`${thread}/resolve`, "POST", undefined, "foreign"), 404, "not_found");
  await error(await f.request(`${thread}/resolve`), 409, "comment_frozen");
  expect((await view()).threads[0]?.state).toBe("open");
  expect((await f.request(`${thread}/reopen`)).status).toBe(204);
  expect((await delivery()).picks).toMatchObject([{ id: first.commentId, stands: true }]);
});

test("take refuses an unseen batch or a swapped id without writing any drafts", async () => {
  const shown = await contribute("Clay");
  const takeShown = (picks: string[]) =>
    f.request(path("picks/take"), "POST", { revision: 1, ...shown.contributor, picks });
  const later = await contribute("Clay", [pick("plant", ["no"]), pick("first", ["pear"])]);
  const second = required(later.posted[1]).commentId;
  for (const ids of [[shown.first.commentId], [shown.first.commentId, second]]) {
    const response = await takeShown(ids);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: { code: "invalid_state", message: "The picks changed. Check them and try again." },
    });
  }
  expect((await view()).threads).toHaveLength(3);
  expect(await inbox()).toMatchObject({ unsentCount: 0, openQuestions: 4 });
  expect(await (await takeShown([second, later.first.commentId])).json()).toEqual({ taken: 2 });
});

test("take writes one batch of newest answer drafts, reuses an empty thread and skips existing answers", async () => {
  const { contributor, posted } = await contribute("Clay", [
    pick(),
    pick("first", ["pear"]),
    pick("fruit", ["apple", "pear"]),
  ]);
  await answer();
  const empty = await answer("first", ["apple"]);
  await f.db.query((q) =>
    q.delete(comments).where(and(eq(comments.ownerId, f.ownerId), eq(comments.id, empty.commentId))),
  );
  await publish(questions, "new.json");
  const ids = posted.map((p) => p.commentId);
  const request = (revision: number, picks = ids) =>
    f.request(path("picks/take"), "POST", { revision, ...contributor, picks });
  await error(await request(1), 409, "stale_revision");
  await error(await request(2, ids.slice(1)), 409, "invalid_state");
  const events: ReviewEvent[] = [];
  f.deps.events?.subscribe(f.ownerId, id, (event) => events.push(event));
  for (const taken of [2, 0]) {
    const response = await request(2);
    expect(response.status).toBe(200);
    expect(TakePicksResult.parse(await response.json())).toEqual({ taken });
  }
  expect(events).toMatchObject([{ type: "thread", revision: 2 }]);
  const draftThreads = (await view(2)).threads.filter((row) => row.comments.some((c) => c.author === "user"));
  expect(draftThreads).toMatchObject([
    { comments: [{ answer: { choices: [{ id: "no" }] } }] },
    { id: empty.threadId, comments: [{ body: "", answer: { choices: [options[1]] } }] },
    {
      createdOn: 2,
      target: { path: "new.json" },
      placement: { location: { path: "new.json" } },
      comments: [{ author: "user", body: "", sent: false, answer: { choices: options } }],
    },
  ]);
  expect(await inbox()).toMatchObject({ openQuestions: 1, unsentCount: 3 });
  await changed(
    posted.map((p) => p.commentId),
    2,
  );
  expect((await follow([], 2)).status).toBe(201);
  await changed([required(posted[0]).commentId], 2);
  expect(await (await request(2)).json()).toEqual({ taken: 0 });
});

test("a replacement recommendation leaves the followed pick standing in the view and hand-off", async () => {
  const yes = await contribute("Clay");
  expect((await follow([yes.first.commentId])).status).toBe(201);
  const no = await contribute("Clay", [pick("plant", ["no"])]);
  expect(await viewPicks()).toMatchObject([
    { id: yes.first.commentId, followed: true, stands: true },
    { id: no.first.commentId, followed: false, stands: false },
  ]);
  expect((await delivery()).picks).toMatchObject([
    { id: yes.first.commentId, stands: true },
    { id: no.first.commentId, stands: false },
  ]);
});

test("clearing a dismissed replacement cannot revive an earlier decision in the view or hand-off", async () => {
  const yes = await contribute("Clay");
  expect((await follow([yes.first.commentId])).status).toBe(201);
  const dismissed = await contribute("Clay", [pick("plant", ["no"])]);
  expect((await f.request(`/threads/${dismissed.first.threadId}/resolve`)).status).toBe(204);
  const no = await contribute("Sand", [pick("plant", ["no"])]);
  expect((await follow([no.first.commentId])).status).toBe(201);
  expect(await (await f.request(path("contributors/clear"), "POST", yes.contributor)).json()).toEqual({ deleted: 1 });
  expect(await viewPicks()).toMatchObject([
    { id: yes.first.commentId, followed: true, stands: false },
    { id: no.first.commentId, followed: true, stands: true },
  ]);
  expect((await delivery()).picks).toMatchObject([
    { id: yes.first.commentId, stands: false },
    { id: no.first.commentId, stands: true },
  ]);
});

test("one take delivers both followed picks but only the later Send stands", async () => {
  const yes = await contribute("Clay");
  expect((await follow([yes.first.commentId])).status).toBe(201);
  const no = await contribute("Clay", [pick("plant", ["no"])]);
  expect((await follow([no.first.commentId])).status).toBe(201);
  expect(await viewPicks()).toMatchObject([
    { id: yes.first.commentId, followed: true, stands: false },
    { id: no.first.commentId, followed: true, stands: true },
  ]);
  expect((await delivery()).picks).toMatchObject([
    { id: yes.first.commentId, choices: [{ id: "yes" }], stands: false },
    { id: no.first.commentId, choices: [{ id: "no" }], stands: true },
  ]);
});

test("one take delivers an earlier revision's answer and the newer standing pick", async () => {
  const no = await answer();
  expect((await follow([])).status).toBe(201);
  await publish();
  const yes = await contribute("Clay", [pick()], 2);
  expect((await follow([yes.first.commentId], 2)).status).toBe(201);
  const result = await delivery();
  expect(result.comments).toMatchObject([{ id: no.commentId, answer: { choices: [{ id: "no" }] } }]);
  expect(result.picks).toMatchObject([{ id: yes.first.commentId, choices: [{ id: "yes" }], stands: true }]);
});

test("a reviewer answer overrides only picks followed before its Send, even with identical timestamps", async () => {
  const earlier = await contribute("Clay");
  expect((await follow([earlier.first.commentId])).status).toBe(201);
  const original = await answer();
  expect((await follow([])).status).toBe(201);
  await publish();
  await changed([earlier.first.commentId], 2);
  const later = await contribute("Clay", [pick()], 2);
  expect((await follow([later.first.commentId], 2)).status).toBe(201);
  const result = await delivery();
  expect(result.comments).toMatchObject([{ id: original.commentId }]);
  expect(result.picks).toMatchObject([
    { id: earlier.first.commentId, stands: false },
    { id: later.first.commentId, stands: true },
  ]);
});

test("taking a pick on a re-asked question reopens its thread and keeps the previous answer", async () => {
  const original = await answer();
  expect((await follow([])).status).toBe(201);
  await publish();
  const { contributor, first } = await contribute("Clay", [pick()], 2);
  const takeDrafts = async () => {
    const response = await f.request(path("picks/take"), "POST", {
      ...contributor,
      revision: 2,
      picks: [first.commentId],
    });
    expect(response.status).toBe(200);
    return TakePicksResult.parse(await response.json()).taken;
  };
  expect(await takeDrafts()).toBe(1);
  expect((await view(2)).threads.find((thread) => thread.id === original.threadId)).toMatchObject({
    state: "open",
    comments: [
      { id: original.commentId, sentOn: 1, answer: { choices: [{ id: "no" }] } },
      { author: "user", body: "", sent: false, answer: { choices: [{ id: "yes", label: "Yes" }] } },
    ],
  });
  // Both the draft and its subsequent Send on revision 2 close the question.
  await changed([first.commentId], 2);
  expect(await takeDrafts()).toBe(0);
  expect((await follow([], 2)).status).toBe(201);
  await changed([first.commentId], 2);
  expect(await takeDrafts()).toBe(0);
});

test("changed or missing questions supersede old picks until a new pick on the new version", async () => {
  const old = await contribute("Clay", [pick(), pick("fruit", ["pear"])]);
  await publish([{ id: "plant", type: "yes-no", prompt: "Plant tomorrow?" }]);
  expect((await view(2)).threads.every((t) => t.comments[0]?.pick?.questionChanged)).toBe(true);
  await changed([old.first.commentId], 2);
  await error(
    await f.request(path("picks/take"), "POST", { ...old.contributor, revision: 2, picks: [old.first.commentId] }),
    409,
    "invalid_state",
  );
  const replacement = await contribute("Clay", [pick("plant", ["no"])], 2);
  const flags = async (revision: number) =>
    (await view(revision)).threads.map((t) => t.comments[0]?.pick?.questionChanged);
  expect(await flags(1)).toEqual([undefined, undefined, true]);
  expect(await flags(2)).toEqual([true, true, undefined]);
  expect((await follow([replacement.first.commentId], 2)).status).toBe(201);
  const result = await delivery();
  expect(result.picks).toMatchObject([
    { id: replacement.first.commentId, stands: true, prompt: "Plant tomorrow?" },
    { questionId: "fruit", stands: false, questionChanged: true },
  ]);
});

test("a re-pick across grants replaces disagreement and standing picks survive release and lease expiry", async () => {
  const a = await contribute("Clay", [pick("fruit", ["apple", "pear"])]);
  const b = await contribute("Sand", [pick("fruit", ["pear"])]);
  await changed([a.first.commentId, b.first.commentId]);
  const next = await contribute("Sand", [pick("fruit", ["pear", "apple"])]);
  await changed([a.first.commentId, b.first.commentId]);
  expect((await follow([next.first.commentId, a.first.commentId])).status).toBe(201);
  await error(await take(["contributor"]), 426, "client_outdated");
  const result = await delivery(["picks"]);
  expect(result.comments).toEqual([]);
  expect(result.picks).toMatchObject(
    [a, next].map(({ first, contributor }) => ({
      id: first.commentId,
      threadId: first.threadId,
      questionId: "fruit",
      prompt: "Which fruit?",
      type: "many",
      reasons: pick().body,
      contributor,
      stands: true,
    })),
  );
  await releaseUnreturnedDelivery(
    f.db,
    { ownerId: f.ownerId, tokenId: randomUUID(), instanceId: f.instanceId, scopes: ["take"], kind: "agent" },
    result.deliveryId,
  );
  expect((await delivery()).picks).toEqual(result.picks);
  f.advance(LEASE_SECONDS * 1000 + 1);
  expect((await delivery()).picks).toEqual(result.picks);
});

test("clearing preserves followed picks, and a later sent answer wins at delivery", async () => {
  const a = await contribute("Clay", [pick(), pick("first", ["apple"])], 1, "Garden notes.");
  expect((await follow([a.first.commentId])).status).toBe(201);
  const clear = () => f.request(path("contributors/clear"), "POST", a.contributor);
  expect(await (await clear()).json()).toEqual({ deleted: 2 });
  await error(await clear(), 409, "comment_frozen");
  expect((await view()).threads).toMatchObject([{ id: a.first.threadId, comments: [{ pick: { stands: true } }] }]);
  await answer();
  expect(await viewPicks()).toMatchObject([{ id: a.first.commentId, followed: true, stands: true }]);
  expect((await follow([])).status).toBe(201);
  expect(await viewPicks()).toMatchObject([{ id: a.first.commentId, followed: true, stands: false }]);
  const result = await delivery();
  expect(result.picks).toMatchObject([{ id: a.first.commentId, stands: false }]);
  expect(result.comments).toMatchObject([{ answer: { choices: [{ id: "no" }] } }]);
  expect(result.contributorContext).toBeUndefined();
  expect((await f.request(`/deliveries/${result.deliveryId}/confirm`, "POST", undefined, "agent")).status).toBe(204);
  expect((await f.request(path("bin"))).status).toBe(204);
  expect((await f.request(`/bin/${id}`, "DELETE")).status).toBe(204);
  await f.blobCleanup();
  expect(await f.db.read((q) => q.select().from(picks).where(eq(picks.ownerId, f.ownerId)))).toEqual([]);
});

test("a followed pick delivers its original question as context after a change", async () => {
  const a = await contribute("Clay");
  expect((await follow([a.first.commentId])).status).toBe(201);
  await publish([{ id: "plant", type: "yes-no", prompt: "Plant in June?" }]);
  expect(await viewPicks(1)).toEqual([{ id: a.first.commentId, followed: true, stands: true, changed: false }]);
  expect(await viewPicks(2)).toEqual([{ id: a.first.commentId, followed: true, stands: false, changed: true }]);
  await error(await take([]), 426, "client_outdated");
  expect((await delivery()).picks).toMatchObject([
    { id: a.first.commentId, prompt: "Plant now?", stands: false, questionChanged: true },
  ]);
});

test("an instruction-only Go skips picks for older clients and shares the context cap with the newest undismissed picks", async () => {
  await contribute("Clay");
  const dismissed = await contribute("Clay", [pick("plant", ["no"])]);
  expect((await f.request(`/threads/${dismissed.first.threadId}/resolve`)).status).toBe(204);
  const body = "界".repeat(20000);
  const current = await contribute(
    "Sand",
    [pick("plant", ["yes"], body), pick("first", ["apple"], body), pick("fruit", ["pear"], body)],
    1,
    body,
  );
  const send = () =>
    f.request(path("sends"), "POST", { kind: "go", revision: 1, instruction: "Consider the options." });
  expect((await send()).status).toBe(201);
  const old = await delivery(["contributor"]);
  expect(old.picks).toBeUndefined();
  expect(old.contributorContext?.map((row) => row.target.kind)).toEqual(["review"]);
  expect((await send()).status).toBe(201);
  const result = await delivery();
  expect(result.picks?.[0]).toMatchObject({ id: current.first.commentId, stands: false });
  expect(result.picksTrimmed).toBe(true);
  expect(result.contributorContextTrimmed).toBe(true);
  const bytes =
    Buffer.byteLength(JSON.stringify({ picks: result.picks, contributorContext: result.contributorContext })) - 1;
  expect(bytes).toBeLessThanOrEqual(LIMITS.contributorContextBytes);
});

test("history fits before optional picks and an unsent draft does not override a followed pick", async () => {
  const body = "界".repeat(20000);
  const a = await contribute("Clay", [pick(), pick("first", ["pear"], body)]);
  const note = ThreadCreated.parse(
    await (
      await f.request(path("threads"), "POST", {
        revision: 1,
        target: { kind: "review" },
        body,
      })
    ).json(),
  );
  expect((await follow([])).status).toBe(201);
  const previous = await delivery([]);
  expect((await f.request(`/deliveries/${previous.deliveryId}/confirm`, "POST", undefined, "agent")).status).toBe(204);
  await f.comment(note.threadId, "A shorter note.");
  expect((await follow([a.first.commentId])).status).toBe(201);
  await answer();
  const result = await delivery(["picks"], 65536);
  expect(result.comments).toMatchObject([{ history: [{ body }] }]);
  expect(result.picks).toMatchObject([{ id: a.first.commentId, stands: true }]);
  expect(result.picksTrimmed).toBe(true);
});

test("standing pick bytes split the FIFO window, including for a client that cannot read the next Send", async () => {
  const body = "界".repeat(20000);
  const a = await contribute("Clay", [pick("plant", ["yes"], body), pick("first", ["apple"], body)]);
  expect(
    (await f.request(path("sends"), "POST", { kind: "go", revision: 1, instruction: "界".repeat(2000) })).status,
  ).toBe(201);
  for (const { commentId } of a.posted) expect((await follow([commentId])).status).toBe(201);
  expect((await delivery([], 65536)).instructions).toHaveLength(1);
  await error(await take([], 65536), 426, "client_outdated");
  for (const { commentId } of a.posted)
    expect((await delivery(["picks"], 65536)).picks).toMatchObject([{ id: commentId, stands: true }]);
});

test("an oversized picks-only delivery rolls back the claim and remains queued", async () => {
  const body = "界".repeat(20000);
  const a = await contribute("Clay", [pick("plant", ["yes"], body), pick("first", ["apple"], body)]);
  expect((await follow(a.posted.map((p) => p.commentId))).status).toBe(201);
  await error(await take(["picks"], 65536), 413, "too_large");
  expect((await delivery()).picks).toHaveLength(2);
});

test("a Send reserves standing picks alongside user comments before binding either", async () => {
  const a = await contribute("Clay", [pick("plant", ["yes"], "界".repeat(20000))]);
  const thread = ThreadCreated.parse(
    await (
      await f.request(path("threads"), "POST", { revision: 1, target: { kind: "review" }, body: "Review." })
    ).json(),
  );
  await seedComments(f, thread.threadId, 278, { reviewId: id, body: "界".repeat(20000) });
  await error(await follow([a.first.commentId]), 413, "too_large");
  expect((await follow([])).status).toBe(201);
  expect((await follow([a.first.commentId])).status).toBe(201);
});
