import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  answerLine,
  CommentCreated,
  ContributionResult,
  GrantIssued,
  ImportBundle,
  InboxList,
  ItemQueryResult,
  ItemRead,
  LEASE_SECONDS,
  LIMITS,
  LinkRead,
  NEEDS_YOU_OPTIONS,
  NEEDS_YOU_PATH,
  type NeedsYouItem,
  PublishResponse,
  type Question,
  QuestionSetView,
  questionFingerprint,
  RenderedWriteup,
  RevisionView,
  SendCreated,
  type Target,
  ThreadCreated,
  type TopicMeta,
} from "@recense/contract";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { snapshot } from "../../cli/attach/bundle.ts";
import { blobs, comments, questionSets, revisionQuestions, sends, tokens, writeups } from "../../db/schema.ts";
import { createToken } from "../auth/tokens.ts";
import { publishReview, takeAs, takeClosed } from "../mailbox/lifecycle-support.ts";
import { answerReserve, commentReserve, envelopeBytes, jsonBytes } from "../mailbox/payload.ts";
import { error, mailboxFixture, nextWaiting, seedComments } from "../mailbox/test-support.ts";
import { executeWork } from "../publish/work.ts";
import { importFixture, required } from "./import-test-support.ts";

let f: Awaited<ReturnType<typeof mailboxFixture>>;
beforeEach(async () => {
  f = await mailboxFixture();
});
afterEach(async () => {
  await f.cleanup();
});

const options = [
  { id: "a", label: "Alpha" },
  { id: "b", label: "Beta" },
];
const fullOptions = Array.from({ length: LIMITS.questionOptions }, (_, i) => ({ id: `item-${i}`, label: `Item ${i}` }));
const questions: Question[] = [
  { id: "confirm", type: "yes-no", prompt: "Keep it?", context: "A **synthetic** detail." },
  { id: "pick", type: "one", prompt: "Choose one.", options },
  { id: "many", type: "many", prompt: "Choose any.", options },
  { id: "note", type: "text", prompt: "What else?" },
];
async function requestPublish(
  set = questions,
  path = "set.json",
  doc = false,
  intro = "A *short* introduction.",
  topics: TopicMeta[] = [],
  overview = "",
  needsYou?: NeedsYouItem[],
) {
  const hash = await f.deps.blobs.put(
    f.ownerId,
    Buffer.from(JSON.stringify({ version: 1, intro, questions: set })),
    "application/json",
  );
  const files = [{ path, role: "questions", newBlob: hash, oldBlob: null, oldPath: null, flag: null }];
  if (doc)
    files.push({
      path: "plan.md",
      role: "doc",
      newBlob: await f.deps.blobs.put(f.ownerId, Buffer.from("Synthetic plan"), "text/markdown"),
      oldBlob: null,
      oldPath: null,
      flag: null,
    });
  return f.request(
    "/publish",
    "POST",
    {
      reviewKey: "d".repeat(64),
      repo: null,
      branch: null,
      title: "Design questions",
      head: null,
      base: null,
      writeup: { overview, tldr: "", decisions: null, topics: {}, needsYou },
      topics,
      files,
    },
    "agent",
  );
}
async function publish(...args: Parameters<typeof requestPublish>) {
  const response = await requestPublish(...args);
  expect(response.status).toBe(200);
  return PublishResponse.parse(await response.json()).reviewId;
}
const create = (questionId: string, choices: string[], body = "") => ({
  revision: 1,
  target: { kind: "question", questionId, path: "set.json" },
  body,
  answer: { choices },
});
async function ask(id: string, questionId: string, choices: string[], body = "") {
  const response = await f.request(`/reviews/${id}/threads`, "POST", create(questionId, choices, body));
  expect(response.status).toBe(201);
  return ThreadCreated.parse(await response.json());
}
const inbox = async (id: string) =>
  InboxList.parse(await (await f.request("/reviews", "GET")).json()).items.find((row) => row.id === id);
const view = async (id: string, seq: number) =>
  RevisionView.parse(await (await f.request(`/reviews/${id}/revisions/${seq}`, "GET")).json());

const decide = { kind: "decide", text: "Group the samples by size." } as const;
const accept = { kind: "accept", text: "Keep one *sample* per tray." } as const;
const drift = { kind: "confirm-drift", text: "The seed count now excludes empty trays." } as const;
const written = { kind: "answer", text: "Which label goes on the tray?" } as const;
const rows = [decide, accept, drift, written];
const rowId = (row: NeedsYouItem) => `needs-you-${createHash("sha256").update(row.text).digest("hex").slice(0, 16)}`;
const rowTarget = (row: NeedsYouItem) => ({ kind: "question", path: NEEDS_YOU_PATH, questionId: rowId(row) });
const publishRows = async (needsYou: NeedsYouItem[] = rows) =>
  (
    await publishReview(f, {
      key: "d",
      writeup: { overview: "Tray layout", tldr: "", decisions: null, topics: {}, needsYou },
    })
  ).reviewId;
async function answerRow(id: string, row: NeedsYouItem, choices = ["yes"], body = "", revision = 1) {
  const response = await f.request(`/reviews/${id}/threads`, "POST", {
    revision,
    target: rowTarget(row),
    answer: { choices },
    body,
  });
  expect(response.status).toBe(201);
  return ThreadCreated.parse(await response.json());
}
const approve = (id: string, revision = 1) => f.request(`/reviews/${id}/sends`, "POST", { kind: "approve", revision });

const small = { id: "small", label: "Small trays" };
const large = { id: "yes-large", label: "Large trays" };
const bySize = { ...decide, options: [{ ...small, recommended: true as const }, large] };

const approveShowingOptions = (id: string, revision = 1) =>
  f.request(`/reviews/${id}/sends`, "POST", { kind: "approve", revision, optionsShown: true });
const trayRecommendation = { questionId: rowId(bySize), prompt: bySize.text, choice: small };

test("approval lists only shown recommendations on open rows and keeps later drafts private", async () => {
  const unmarked = { ...decide, text: "Which shelf?", options: [small, large] };
  const id = await publishRows([unmarked, bySize, accept, written]);
  expect((await approveShowingOptions(id)).status).toBe(201);
  await answerRow(id, bySize, [large.id]);
  await error(await f.request(`/reviews/${id}/take`, "POST", {}, "stranger"), 404, "unknown_review");
  const result = await takeClosed(f, id);
  expect(result.kind).toBe("approve");
  expect(result).not.toHaveProperty("answers");
  expect(result).toHaveProperty("openRecommendations", [trayRecommendation]);
});

test("approval from an older tab leaves an open recommendation undecided", async () => {
  const id = await publishRows([bySize]);
  expect((await approve(id)).status).toBe(201);
  const result = await takeClosed(f, id);
  expect(result.kind).toBe("approve");
  expect(result).not.toHaveProperty("openRecommendations");
});

test("an answer sent with approval appears only in answers", async () => {
  const id = await publishRows([bySize]);
  await answerRow(id, bySize, [small.id]);
  expect((await approveShowingOptions(id)).status).toBe(201);
  const result = await takeClosed(f, id);
  expect(result).toMatchObject({ kind: "approve", answers: [{ questionId: rowId(bySize), choices: [small] }] });
  expect(result).not.toHaveProperty("openRecommendations");
});

test("an earlier Go closes the row only on the revision it answered", async () => {
  const id = await publishRows([bySize]);
  await answerRow(id, bySize, [large.id]);
  expect((await f.request(`/reviews/${id}/sends`, "POST", { kind: "go", revision: 1 })).status).toBe(201);
  const go = await takeClosed(f, id);
  if (go.kind !== "go") throw new Error("Missing Go");
  expect((await f.request(`/deliveries/${go.deliveryId}/confirm`, "POST", undefined, "agent")).status).toBe(204);
  expect((await approveShowingOptions(id)).status).toBe(201);
  const first = await takeClosed(f, id);
  if (first.kind !== "approve") throw new Error("Missing approval");
  expect(first).not.toHaveProperty("openRecommendations");
  expect((await f.request(`/deliveries/${first.deliveryId}/confirm`, "POST", undefined, "agent")).status).toBe(204);
  await publishRows([bySize]);
  expect((await approveShowingOptions(id, 2)).status).toBe(201);
  expect(await takeClosed(f, id)).toMatchObject({
    kind: "approve",
    revision: 2,
    openRecommendations: [trayRecommendation],
  });
});

test("only the last approval in a delivery can attest to shown options", async () => {
  const id = await publishRows([bySize]);
  expect((await approveShowingOptions(id)).status).toBe(201);
  expect((await approve(id)).status).toBe(201);
  const result = await takeClosed(f, id);
  expect(result.kind).toBe("approve");
  expect(result).not.toHaveProperty("openRecommendations");
  expect((await takeClosed(f, id)).kind).toBe("pending");
});

test("a Go setting an approval aside carries no recommendations", async () => {
  const id = await publishRows([bySize]);
  expect((await approveShowingOptions(id)).status).toBe(201);
  const go = { kind: "go", revision: 1, instruction: "Count the trays first." };
  expect((await f.request(`/reviews/${id}/sends`, "POST", go)).status).toBe(201);
  const result = await takeAs(f, id, ["closed"]);
  expect(result.status).toBe(200);
  const body = await result.json();
  expect(body).toMatchObject({ kind: "go", approvalSetAside: true });
  expect(body).not.toHaveProperty("openRecommendations");
});

test.each([true, false])("a copied approval uses only options stored on the hub (options kept: %s)", async (kept) => {
  const id = await publishRows([bySize]);
  expect((await approveShowingOptions(id)).status).toBe(201);
  const { hub, data } = await bundleForHub(id);
  expect(data.sends).toMatchObject([{ kind: "approve", optionsShown: true }]);
  if (!kept) {
    // An older hub retained the prompt but dropped the options from the writeup.
    const source = { overview: "Tray layout", tldr: "", decisions: null, topics: {}, needsYou: [decide] };
    required(data.writeups[0]).sourceBlob = await hub.deps.blobs.put(
      hub.ownerId,
      Buffer.from(JSON.stringify(source)),
      "application/json",
    );
  }
  expect((await hub.importRequest("/import", data)).status).toBe(201);
  const result = await (await hub.importRequest(`/reviews/${id}/take`, {})).json();
  expect(result).toMatchObject({ kind: "approve" });
  if (kept) expect(result).toHaveProperty("openRecommendations", [trayRecommendation]);
  else expect(result).not.toHaveProperty("openRecommendations");
});

test("a decision stores and renders its options and sends the chosen id and label", async () => {
  const id = await publishRows([bySize, accept]);
  const stored = await f.db.read((q) =>
    q
      .select()
      .from(revisionQuestions)
      .where(
        and(
          eq(revisionQuestions.ownerId, f.ownerId),
          eq(revisionQuestions.reviewId, id),
          eq(revisionQuestions.questionId, rowId(bySize)),
        ),
      )
      .get(),
  );
  expect(stored).toMatchObject({
    type: "one",
    options: bySize.options,
    fingerprint: await questionFingerprint({
      id: rowId(bySize),
      prompt: bySize.text,
      type: "one",
      options: bySize.options,
    }),
  });
  expect((await view(id, 1)).writeup.needsYou?.[0]?.options).toEqual(bySize.options);
  await answerRow(id, bySize, [large.id]);
  expect((await f.request(`/reviews/${id}/sends`, "POST", { kind: "go", revision: 1 })).status).toBe(201);
  expect(await takeClosed(f, id)).toMatchObject({
    kind: "go",
    comments: [{ answer: { needsYou: "decide", type: "one", choices: [large] } }],
  });
});

test("approval takes the recommendation and import checks it on the approval revision", async () => {
  const id = await publishRows([{ ...decide, options: [small, { ...large, recommended: true }] }]);
  await answerRow(id, bySize, [small.id]);
  await publishRows([bySize]);
  expect((await approve(id, 2)).status).toBe(201);
  const { hub, data } = await bundleForHub(id);
  const comment = required(data.comments[0]);
  const changed = { ...comment, answer: { ...required(comment.answer), choices: [large] } };
  await error(await hub.importRequest("/import", { ...data, comments: [changed] }), 400, "invalid_request");
  expect((await hub.importRequest("/import", data)).status).toBe(201);
  const copy = RevisionView.parse(await (await hub.request(`/reviews/${id}/revisions/2`, "GET")).json());
  expect(copy.writeup.needsYou?.[0]?.options).toEqual(bySize.options);
  const approval = { kind: "approve", answers: [{ needsYou: "decide", type: "one", choices: [small] }] };
  expect(await (await hub.importRequest(`/reviews/${id}/take`, {})).json()).toMatchObject(approval);
});

test.each([
  {
    reason: "another pick",
    row: { ...decide, options: [...bySize.options, { id: "both", label: "Both" }] },
    pick: "both",
  },
  { reason: "an id beginning with yes", row: bySize, pick: large.id },
  { reason: "no recommendation", row: { ...decide, options: [small, large] }, pick: large.id },
  { reason: "a note", row: bySize, pick: small.id, note: "Count first." },
])("approval refuses a decision with $reason", async ({ row, pick, note }) => {
  const id = await publishRows([row]);
  await answerRow(id, row, [pick], note);
  await expectApprovalRefused(id, 1, 1);
});

test.each(["yes", "no"])("a stale thumb write of %s cannot select a decision option", async (thumb) => {
  const id = await publishRows([bySize]);
  const input = { revision: 1, target: rowTarget(bySize), answer: { choices: [thumb] }, body: "" };
  await error(await f.request(`/reviews/${id}/threads`, "POST", input), 400, "invalid_request");
  expect((await view(id, 1)).threads).toEqual([]);
});

test("a renamed row choice stays set aside through note edits and import", async () => {
  const id = await publishRows([bySize]);
  const { commentId } = await answerRow(id, bySize, [small.id]);
  const renamed = { ...small, label: "Short trays", recommended: true as const };
  await publishRows([{ ...decide, options: [renamed, large] }]);
  const dropped = { choices: [], dropped: [small] };
  expect((await view(id, 2)).threads).toMatchObject([{ questionChanged: true, comments: [{ answer: dropped }] }]);
  expect(await inbox(id)).toMatchObject({ needsYouCount: 1 });
  await expectApprovalRefused(id, 2, 1);
  expect((await view(id, 1)).threads[0]?.comments[0]?.answer).toEqual({ choices: [small] });
  const note = { revision: 2, body: "Count first.", answer: { choices: [] } };
  expect((await f.request(`/comments/${commentId}`, "PATCH", note)).status).toBe(204);
  expect((await view(id, 2)).threads[0]?.comments[0]).toMatchObject({ body: note.body, answer: dropped });
  await publishRows([{ ...decide, options: [renamed, large] }]);
  expect((await view(id, 3)).threads[0]?.comments[0]?.answer).toEqual(dropped);
  // A different pick can coexist with the old label. Only the pick counts toward the limit.
  const pick = { ...note, revision: 3, answer: { choices: [large.id] } };
  expect((await f.request(`/comments/${commentId}`, "PATCH", pick)).status).toBe(204);
  const { hub, data } = await bundleForHub(id);
  const comment = required(data.comments[0]);
  const wrong = {
    ...comment,
    answer: { ...required(comment.answer), dropped: [{ ...small, label: "Never offered" }] },
  };
  await error(await hub.importRequest("/import", { ...data, comments: [wrong] }), 400, "invalid_request");
  expect((await hub.importRequest("/import", data)).status).toBe(201);
  const copy = RevisionView.parse(await (await hub.request(`/reviews/${id}/revisions/3`, "GET")).json());
  expect(copy.threads[0]?.comments[0]).toMatchObject({
    body: note.body,
    answer: { choices: [large], dropped: [small] },
  });
});

test("a new pick replaces a set-aside label under the same row id", async () => {
  const id = await publishRows([bySize]);
  const { commentId } = await answerRow(id, bySize, [small.id]);
  const renamed = { ...small, label: "Stacked trays" };
  await publishRows([{ ...decide, options: [renamed, large] }]);
  const edit = { revision: 2, body: "", answer: { choices: [small.id] } };
  expect((await f.request(`/comments/${commentId}`, "PATCH", edit)).status).toBe(204);
  expect((await view(id, 2)).threads[0]?.comments[0]?.answer).toEqual({ choices: [renamed] });
  await publishRows([bySize]);
  expect((await view(id, 3)).threads[0]?.comments[0]?.answer).toEqual({ choices: [], dropped: [renamed] });
});

test("an Ask keeps a renamed choice by id, including a thumb id", async () => {
  const question = {
    id: "tray",
    prompt: "Which tray?",
    type: "one" as const,
    options: [
      { id: "yes", label: "Short" },
      { id: "no", label: "Tall" },
    ],
  };
  const id = await publish([question]);
  await ask(id, "tray", ["yes"]);
  await publish([{ ...question, options: [{ id: "yes", label: "Low" }, large] }]);
  expect((await view(id, 2)).threads).toMatchObject([
    { questionChanged: true, comments: [{ answer: { choices: [question.options[0]] } }] },
  ]);
});

test("a removed option leaves the note and a changed thread that blocks approval", async () => {
  const id = await publishRows([bySize]);
  await answerRow(id, bySize, [small.id], "Count first.");
  await publishRows([{ ...decide, options }]);
  expect((await view(id, 2)).threads).toMatchObject([
    {
      questionChanged: true,
      comments: [{ body: "Count first.", answer: { choices: [], dropped: [small] } }],
    },
  ]);
  await expectApprovalRefused(id, 2, 1);
});

test("a decision switching between thumbs and options keeps its id and restores only offered choices", async () => {
  const id = await publishRows([decide]);
  const { commentId } = await answerRow(id, decide);
  await publishRows([{ ...decide, options: [large, { id: "no-small", label: "No small trays" }] }]);
  expect((await view(id, 2)).threads).toMatchObject([
    {
      questionChanged: true,
      comments: [{ answer: { choices: [], dropped: [NEEDS_YOU_OPTIONS[0]] } }],
    },
  ]);
  expect(await inbox(id)).toMatchObject({ needsYouCount: 1 });
  expect((await view(id, 1)).writeup.needsYou?.[0]?.question?.open).toBe(false);
  await publishRows([decide]);
  expect(await inbox(id)).toMatchObject({ needsYouCount: 0 });
  const fingerprint = await questionFingerprint(
    { id: rowId(decide), prompt: decide.text, type: "yes-no" },
    NEEDS_YOU_OPTIONS,
  );
  // A matching draft can also carry set-aside options from a different version.
  await f.db.query((q) =>
    q
      .update(comments)
      .set({ answer: { choices: [], dropped: [{ id: "yes", label: "Another choice" }], fingerprint } })
      .where(and(eq(comments.ownerId, f.ownerId), eq(comments.id, commentId))),
  );
  expect(await inbox(id)).toMatchObject({ needsYouCount: 1 });
  expect((await view(id, 3)).writeup.needsYou?.[0]?.question?.open).toBe(true);
});

test("switching from decision options to thumbs sets the old choice aside", async () => {
  const id = await publishRows([bySize]);
  await answerRow(id, bySize, [large.id]);
  await publishRows([decide]);
  expect((await view(id, 2)).threads).toMatchObject([
    { questionChanged: true, comments: [{ answer: { choices: [], dropped: [large] } }] },
  ]);
  await expectApprovalRefused(id, 2, 1);
});

test("publishing the four Needs you kinds creates row questions without a question set", async () => {
  const id = await publishRows();
  const revision = await view(id, 1);
  expect(revision.questionSet).toBeUndefined();
  expect(
    await f.db.read((q) =>
      q
        .select()
        .from(questionSets)
        .where(and(eq(questionSets.ownerId, f.ownerId), eq(questionSets.reviewId, id))),
    ),
  ).toEqual([]);
  expect(revision.writeup.needsYou?.map((row) => row.question)).toEqual(
    rows.map((row) => ({ id: rowId(row), open: true })),
  );
  const stored = await f.db.read((q) =>
    q
      .select()
      .from(revisionQuestions)
      .where(and(eq(revisionQuestions.ownerId, f.ownerId), eq(revisionQuestions.reviewId, id)))
      .orderBy(revisionQuestions.position),
  );
  expect(stored).toMatchObject(
    rows.map((row, position) => ({
      questionId: rowId(row),
      position,
      prompt: row.text,
      needsYou: row.kind,
      type: row.kind === "answer" ? "text" : "yes-no",
      options: row.kind === "answer" ? [] : NEEDS_YOU_OPTIONS,
    })),
  );
  expect(stored[0]?.fingerprint).toBe(
    await questionFingerprint({ id: rowId(decide), prompt: decide.text, type: "yes-no" }, NEEDS_YOU_OPTIONS),
  );
  const writeup = await f.db.read((q) =>
    q
      .select()
      .from(writeups)
      .where(and(eq(writeups.ownerId, f.ownerId), eq(writeups.revisionId, required(stored[0]).revisionId)))
      .get(),
  );
  const bytes = await f.deps.blobs.get(f.ownerId, required(writeup).renderedBlob);
  if (!bytes) throw new Error("Missing rendered writeup");
  const rendered = RenderedWriteup.parse(JSON.parse(Buffer.from(bytes).toString()));
  for (const item of required(rendered.needsYou)) expect(item).not.toHaveProperty("question");
  expect(await inbox(id)).toMatchObject({ kind: "review", needsYouCount: 4, openQuestions: null });
  await error(
    await f.request(`/reviews/${id}/threads`, "POST", {
      revision: 1,
      target: rowTarget(written),
      body: "",
      answer: { choices: ["yes"] },
    }),
    400,
    "invalid_request",
  );
});

test("editing a row choice and note keeps a single draft and delivers the label, kind and text", async () => {
  const id = await publishRows();
  const { commentId } = await answerRow(id, decide);
  const checkDraft = async (choice: (typeof NEEDS_YOU_OPTIONS)[number], body: string) => {
    expect(await inbox(id)).toMatchObject({ needsYouCount: 3, unsentCount: 1 });
    const revision = await view(id, 1);
    expect(revision.writeup.needsYou?.[0]?.question?.open).toBe(false);
    expect(revision.threads).toMatchObject([
      { needsYou: decide, comments: [{ id: commentId, sent: false, body, answer: { choices: [choice] } }] },
    ]);
  };
  await checkDraft(NEEDS_YOU_OPTIONS[0], "");
  for (const body of ["", "Use color instead."]) {
    expect(
      (await f.request(`/comments/${commentId}`, "PATCH", { revision: 1, body, answer: { choices: ["no"] } })).status,
    ).toBe(204);
    await checkDraft(NEEDS_YOU_OPTIONS[1], body);
  }
  await answerRow(id, written, [], "Use the batch code.");
  expect(await inbox(id)).toMatchObject({ needsYouCount: 2, unsentCount: 2 });
  await answerRow(id, accept);
  expect(await inbox(id)).toMatchObject({ needsYouCount: 1, unsentCount: 3 });
  await answerRow(id, drift, [], "Recount the trays.");
  expect(await inbox(id)).toMatchObject({ needsYouCount: 0, unsentCount: 4 });
  expect((await f.request(`/reviews/${id}/sends`, "POST", { kind: "go", revision: 1 })).status).toBe(201);
  expect(await inbox(id)).toMatchObject({ needsYouCount: 0, openQuestions: null, unsentCount: 0 });
  expect(await takeClosed(f, id)).toMatchObject({
    kind: "go",
    comments: [
      {
        id: commentId,
        answer: {
          questionId: rowId(decide),
          needsYou: decide.kind,
          prompt: decide.text,
          type: "yes-no",
          choices: [NEEDS_YOU_OPTIONS[1]],
          note: "Use color instead.",
        },
      },
      {
        answer: {
          questionId: rowId(written),
          needsYou: written.kind,
          prompt: written.text,
          type: "text",
          choices: [],
          note: "Use the batch code.",
        },
      },
      {
        answer: {
          questionId: rowId(accept),
          needsYou: accept.kind,
          prompt: accept.text,
          type: "yes-no",
          choices: [NEEDS_YOU_OPTIONS[0]],
          note: "",
        },
      },
      {
        answer: {
          questionId: rowId(drift),
          needsYou: drift.kind,
          prompt: drift.text,
          type: "yes-no",
          choices: [],
          note: "Recount the trays.",
        },
      },
    ],
  });
});

test("row answers require a reviewer session and hide foreign and missing reviews", async () => {
  const id = await publishRows();
  const payload = { revision: 1, target: rowTarget(decide), answer: { choices: ["yes"] }, body: "" };
  await error(await f.request(`/reviews/${id}/threads`, "POST", payload, "agent"), 403, "forbidden");
  await error(await f.request(`/reviews/${id}/threads`, "POST", payload, "foreign"), 404, "unknown_review");
  await error(await f.request(`/reviews/${randomUUID()}/threads`, "POST", payload), 404, "unknown_review");
  const { commentId } = await answerRow(id, decide);
  const edit = { revision: 1, body: "", answer: { choices: ["no"] } };
  await error(await f.request(`/comments/${commentId}`, "PATCH", edit, "agent"), 403, "forbidden");
  await error(await f.request(`/comments/${commentId}`, "PATCH", edit, "foreign"), 404, "not_found");
  expect((await approve(id)).status).toBe(201);
  expect(await (await f.request("/reviews", "GET", undefined, "foreign")).json()).toMatchObject({ items: [] });
  await error(await f.request(`/reviews/${id}/revisions/1`, "GET", undefined, "foreign"), 404, "unknown_review");
  await error(await f.request(`/reviews/${id}/take`, "POST", {}, "stranger"), 404, "unknown_review");
  expect(await takeClosed(f, id)).toMatchObject({ kind: "approve", answers: [{ needsYou: "decide" }] });
});

test("matching row ids stay separate in each owner's counts, views and takes", async () => {
  const id = await publishRows([decide]);
  const other = { ...decide, kind: "confirm-drift" } as const;
  const published = await f.request(
    "/publish",
    "POST",
    {
      reviewKey: "d".repeat(64),
      repo: null,
      branch: null,
      title: "Another tray",
      base: null,
      head: null,
      topics: [],
      files: [],
      writeup: { overview: "Separate trays", tldr: "", decisions: null, topics: {}, needsYou: [other, written] },
    },
    "stranger",
  );
  const { reviewId } = PublishResponse.parse(await published.json());
  expect(reviewId).not.toBe(id);
  await answerRow(id, decide);
  expect((await approve(id)).status).toBe(201);
  const foreignInbox = async () =>
    InboxList.parse(await (await f.request("/reviews", "GET", undefined, "foreign")).json());
  expect((await foreignInbox()).items).toMatchObject([{ id: reviewId, needsYouCount: 2, unsentCount: 0 }]);
  const answer = { revision: 1, target: rowTarget(other), answer: { choices: ["no"] }, body: "Count separately." };
  expect((await f.request(`/reviews/${reviewId}/threads`, "POST", answer, "foreign")).status).toBe(201);
  expect((await f.request(`/reviews/${reviewId}/sends`, "POST", { revision: 1, kind: "go" }, "foreign")).status).toBe(
    201,
  );
  expect((await foreignInbox()).items).toMatchObject([{ id: reviewId, needsYouCount: 1 }]);
  expect(await inbox(id)).toMatchObject({ needsYouCount: 0 });
  expect(await inbox(reviewId)).toBeUndefined();
  const foreignView = await f.request(`/reviews/${reviewId}/revisions/1`, "GET", undefined, "foreign");
  expect(RevisionView.parse(await foreignView.json()).threads).toMatchObject([
    { needsYou: other, comments: [{ body: answer.body, answer: { choices: [NEEDS_YOU_OPTIONS[1]] } }] },
  ]);
  expect((await view(id, 1)).threads).toMatchObject([
    { needsYou: decide, comments: [{ body: "", answer: { choices: [NEEDS_YOU_OPTIONS[0]] } }] },
  ]);
  await error(await f.request(`/reviews/${reviewId}/take`, "POST", {}, "agent"), 404, "unknown_review");
  expect(await takeClosed(f, id)).toMatchObject({
    kind: "approve",
    answers: [{ needsYou: decide.kind, choices: [NEEDS_YOU_OPTIONS[0]] }],
  });
  expect(await (await f.request(`/reviews/${reviewId}/take`, "POST", {}, "stranger")).json()).toMatchObject({
    kind: "go",
    comments: [{ answer: { needsYou: other.kind, choices: [NEEDS_YOU_OPTIONS[1]], note: answer.body } }],
  });
});

const otherMarkdown = "holds Markdown other than text, emphasis, code spans and bare web addresses";
const invalidRows = [
  ["Keep it <!-- hidden -->", "contains raw HTML"],
  ["<!-- hidden -->", "contains raw HTML"],
  ["Press **<kbd>Enter</kbd>**", "contains raw HTML"],
  ["[sample]: https://example.com", otherMarkdown],
  ["![](image.png)", otherMarkdown],
  ["![Tray](image.png)", otherMarkdown],
  ["    sample", otherMarkdown],
  ["[^tray]: Sample", otherMarkdown],
  ["1. text", otherMarkdown],
  ["2026. Keep the old format", otherMarkdown],
  ["- text", otherMarkdown],
  ["# text", otherMarkdown],
  ["> text", otherMarkdown],
  ["[Plan](plan.md)", otherMarkdown],
  ["[Plan](<plan.md?Group the trays>)", otherMarkdown],
  ["[Plan](<plan.md#Group the trays>)", otherMarkdown],
  ["[Plan](<Group the trays/../plan.md>)", otherMarkdown],
  ["[Tray](https://example.com)", otherMarkdown],
  ['[Tray](https://example.com "Label")', otherMarkdown],
  ['[https://example.com](https://example.com "Label")', otherMarkdown],
  ["[https://example.com](https://example.org)", otherMarkdown],
  ["[plan.md](http://plan.md)", otherMarkdown],
  ['Keep [](https://example.com "Label")', otherMarkdown],
  ["Keep [](<https://example.com/Group the trays>)", otherMarkdown],
  ["[Tray](javascript:sample())", otherMarkdown],
  ["[Tray](missing.md)", otherMarkdown],
  ["[Tray](https://example.com/&#x200b;)", otherMarkdown],
  ["[](https://example.com)", otherMarkdown],
  ["Tray\u{e0061}", "contains invisible characters"],
  ["\u2800", "contains invisible characters"],
  ["\u{13441}", "contains invisible characters"],
  ["&#x200b;", "contains invisible characters"],
  ["[https://example.com/&#x200b;](https://example.com/&#x200b;)", "contains invisible characters"],
  ["&nbsp;", "has no visible text"],
  [decide.text, "repeats an earlier row"],
];

test.each(invalidRows)("publish names the invalid Needs you row for %s", async (text, reason) => {
  const response = await requestPublish(questions, "set.json", false, "", [], "Overview", [
    decide,
    { ...written, text },
  ]);
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({
    error: { code: "invalid_request", message: `writeup.needsYou.1.text ${reason}.` },
  });
});

test("publish accepts visible row Markdown, emoji and bare addresses", async () => {
  const items = [
    { ...decide, text: "**Bold** *italic* ~~removed~~ `code` \u2764\ufe0f" },
    { ...accept, text: "2026\\. Keep the old format" },
    { ...drift, text: "https://example.com/a and <https://example.com/b>" },
    { ...written, text: "www.example.com and desk@example.com" },
  ];
  const id = await publish(questions, "set.json", true, "", [], "Overview", items);
  const { writeup } = await view(id, 1);
  expect(writeup.needsYou?.map((row) => row.question?.id)).toEqual(items.map(rowId));
  const blocks = writeup.sections.find((section) => section.key === "needsYou")?.blocks;
  expect(blocks?.map((block) => block.text)).toEqual([
    "Bold italic removed code \u2764\ufe0f",
    "2026. Keep the old format",
    "https://example.com/a and https://example.com/b",
    "www.example.com and desk@example.com",
  ]);
});

test("row Markdown can show literal angle brackets in code or escaped text", async () => {
  const items = [
    { ...decide, text: "Use `<id>`." },
    { ...written, text: "Use \\<id>." },
  ];
  const id = await publishRows(items);
  expect((await view(id, 1)).writeup.needsYou?.map((row) => row.question?.id)).toEqual(items.map(rowId));
});

test("publish reserves the Needs you path and ids even without row questions", async () => {
  const collision = [{ ...required(questions[0]), id: rowId(decide) }];
  const response = await requestPublish(collision);
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({
    error: { code: "invalid_request", message: expect.stringContaining("questions.0.id") },
  });
  await error(await requestPublish(questions, NEEDS_YOU_PATH), 400, "invalid_request");
});

test("a question file and rows count separately, and only file questions accept picks or appear in item status", async () => {
  const id = await publish(questions, "set.json", false, "", [], "", [decide, drift]);
  const stored = await f.db.read((q) =>
    q
      .select()
      .from(revisionQuestions)
      .where(and(eq(revisionQuestions.ownerId, f.ownerId), eq(revisionQuestions.reviewId, id)))
      .orderBy(revisionQuestions.position),
  );
  expect(stored.filter((row) => row.needsYou === null).map((row) => row.questionId)).toEqual(
    questions.map((q) => q.id),
  );
  expect(await inbox(id)).toMatchObject({ openQuestions: 4, needsYouCount: 2 });
  const { code } = GrantIssued.parse(
    await (await f.request(`/reviews/${id}/grants`, "POST", { scopes: ["pick"] })).json(),
  );
  const proposed = { body: "Prefer larger groups.", pick: { choices: ["yes"] } };
  const batch = {
    code,
    revision: 1,
    label: "Trays",
    comments: [
      { ...proposed, target: rowTarget(decide) },
      { ...proposed, target: { ...rowTarget(drift), path: "set.json" } },
    ],
  };
  const response = await f.request(`/reviews/${id}/contributions`, "POST", batch, "agent");
  expect(ContributionResult.parse(await response.json())).toMatchObject({
    posted: [],
    refused: [{ reason: "target-missing" }, { reason: "target-missing" }],
  });
  await error(
    await f.request(`/reviews/${id}/threads`, "POST", create(rowId(decide), ["yes"])),
    400,
    "invalid_request",
  );
  const { threadId } = await answerRow(id, decide);
  expect(await inbox(id)).toMatchObject({ openQuestions: 4, needsYouCount: 1 });
  await ask(id, "confirm", ["yes"]);
  await error(await approve(id), 409, "unsent_comments");
  expect(await inbox(id)).toMatchObject({ openQuestions: 3, needsYouCount: 1 });
  expect(await (await f.request(`/reviews/${id}`, "GET")).json()).toMatchObject({ openQuestions: 3, needsYouCount: 1 });
  const query = await f.request("/items/query", "POST", { definition: { version: 1, sort: "updated", limit: null } });
  expect(ItemQueryResult.parse(await query.json()).items.find((item) => item.id === id)).toMatchObject({
    openQuestions: 3,
    needsYouCount: 1,
  });
  const revision = await view(id, 1);
  expect(revision.questionSet?.questions.map((q) => q.id)).toEqual(questions.map((q) => q.id));
  expect(revision.questionSet?.questions[0]?.open).toBe(false);
  expect((await f.request(`/reviews/${id}/sends`, "POST", { kind: "go", revision: 1 })).status).toBe(201);
  const link = { search: { tab: "comments", from: 1 }, hash: `#thread-${threadId}` };
  const spot = LinkRead.parse(await (await f.request(`/reviews/${id}/read`, "POST", link, "agent")).json());
  const item = ItemRead.parse(await (await f.request(`/reviews/${id}/read-item`, "POST", {}, "agent")).json());
  expect(item.markdown).toContain("- `confirm`: Answered.");
  expect(item.markdown).toContain("- `pick`: Open.");
  const html = await (await f.request(`/reviews/${id}/revisions/1/download?comments=1`, "GET")).text();
  for (const text of [item.markdown, spot.markdown, html]) {
    expect(text).toContain(`Needs you: ${decide.text}`);
    expect(text).not.toContain(rowId(decide));
    expect(text).not.toContain(rowId(drift));
  }
  const go = await takeClosed(f, id);
  if (go.kind !== "go") throw new Error("Missing feedback");
  expect(go).toMatchObject({
    comments: [
      { answer: { needsYou: "decide", choices: [NEEDS_YOU_OPTIONS[0]] } },
      { answer: { choices: [{ id: "yes", label: "Yes" }] } },
    ],
  });
  expect(go.comments[1]?.answer).not.toHaveProperty("needsYou");
});

test("downloads escape the original text of a removed row", async () => {
  const row = { ...decide, text: "Keep `<script>sample</script>`?" };
  const id = await publishRows([row]);
  await answerRow(id, row);
  expect((await approve(id)).status).toBe(201);
  const delivery = await takeClosed(f, id);
  if (delivery.kind !== "approve") throw new Error("Expected an approval");
  expect((await f.request(`/deliveries/${delivery.deliveryId}/confirm`, "POST", undefined, "agent")).status).toBe(204);
  await publishRows([]);
  const html = await (await f.request(`/reviews/${id}/revisions/2/download?comments=1`, "GET")).text();
  expect(html).toContain("Needs you: Keep `&#x3C;script>sample&#x3C;/script>`?");
  expect(html).not.toContain("<script>");
  expect(html).not.toContain(rowId(row));
});

test("a row follows its text, restores viewed choices and retains its latest kind when gone", async () => {
  const id = await publishRows([decide]);
  await answerRow(id, decide);
  await publishRows([accept, decide]);
  const reordered = await view(id, 2);
  expect(reordered.writeup.needsYou?.map((row) => row.question)).toEqual([
    { id: rowId(accept), open: true },
    { id: rowId(decide), open: false },
  ]);
  expect(reordered.threads[0]).not.toHaveProperty("questionChanged");
  expect(reordered.threads).toMatchObject([
    {
      needsYou: decide,
      placement: { location: rowTarget(decide) },
      comments: [{ sent: false, answer: { choices: [NEEDS_YOU_OPTIONS[0]] } }],
    },
  ]);
  expect(await inbox(id)).toMatchObject({ needsYouCount: 1 });
  const changed = { ...decide, kind: "answer" } as const;
  await publishRows([changed, accept]);
  await answerRow(id, accept, ["yes"], "", 3);
  const current = await view(id, 3);
  expect(current.threads[0]).toMatchObject({
    needsYou: changed,
    questionChanged: true,
    comments: [{ answer: { choices: [], dropped: [NEEDS_YOU_OPTIONS[0]] } }],
  });
  await error(await approve(id, 3), 409, "unsent_comments");
  await publishRows([{ ...decide, text: "Group by date." }]);
  const earlier = await view(id, 1);
  expect(earlier.threads[0]).toMatchObject({
    needsYou: decide,
    comments: [{ answer: { choices: [NEEDS_YOU_OPTIONS[0]] } }],
  });
  expect(earlier.threads[1]?.needsYou).toEqual(accept);
  const gone = await view(id, 4);
  expect(gone.threads.map((thread) => thread.needsYou)).toEqual([changed, accept]);
  for (const thread of gone.threads) {
    expect(thread.placement).toEqual({ status: "unplaced", reason: "block-gone" });
    expect(thread).not.toHaveProperty("questionChanged");
  }
  await error(await approve(id, 4), 409, "unsent_comments");
  expect((await f.request(`/reviews/${id}/sends`, "POST", { kind: "go", revision: 4 })).status).toBe(201);
  await publishRows([decide]);
  expect((await view(id, 4)).threads[0]?.needsYou).toEqual(changed);
  expect(await takeClosed(f, id)).toMatchObject({
    comments: [
      { answer: { needsYou: "decide", questionChanged: true, dropped: [NEEDS_YOU_OPTIONS[0]] } },
      { answer: { needsYou: "accept", questionChanged: true } },
    ],
  });
});

test("a row restored after Send cannot change the kind of the answer already sent", async () => {
  const id = await publishRows([decide]);
  await answerRow(id, decide);
  await publishRows([]);
  expect((await f.request(`/reviews/${id}/sends`, "POST", { kind: "go", revision: 2 })).status).toBe(201);
  await publishRows([{ ...decide, kind: "confirm-drift" }]);
  expect(await takeClosed(f, id)).toMatchObject({
    kind: "go",
    sentOn: 2,
    revision: 3,
    comments: [{ answer: { needsYou: "decide", prompt: decide.text, questionChanged: true } }],
  });
});

async function expectApprovalRefused(id: string, revision: number, unsentCount: number) {
  const before = await view(id, revision);
  await error(await approve(id, revision), 409, "unsent_comments");
  expect(await inbox(id)).toMatchObject({ state: "open", unsentCount, pendingSend: false });
  expect((await view(id, revision)).threads).toEqual(before.threads);
  expect(await takeClosed(f, id)).toMatchObject({ kind: "pending" });
}

test.each([
  { change: "changes text", replacement: [{ ...decide, text: "Group by date." }] },
  { change: "becomes a written question", replacement: [{ ...decide, kind: "answer" as const }] },
  { change: "is removed", replacement: [] },
])("revision two marks the draft and refuses Approve when its row $change", async ({ replacement }) => {
  const id = await publishRows([decide]);
  const { commentId } = await answerRow(id, decide);
  await publishRows(replacement);
  const current = await view(id, 2);
  const changedType = replacement[0]?.kind === "answer";
  expect(current.writeup.needsYou?.map((row) => row.question)).toEqual(
    replacement.map((row) => ({ id: rowId(row), open: true })),
  );
  expect(current.threads).toMatchObject([
    {
      needsYou: changedType ? replacement[0] : decide,
      placement: changedType ? { location: rowTarget(decide) } : { status: "unplaced", reason: "block-gone" },
      comments: [
        {
          id: commentId,
          sent: false,
          answer: changedType ? { choices: [], dropped: [NEEDS_YOU_OPTIONS[0]] } : { choices: [NEEDS_YOU_OPTIONS[0]] },
        },
      ],
    },
  ]);
  if (changedType) expect(current.threads[0]?.questionChanged).toBe(true);
  else expect(current.threads[0]).not.toHaveProperty("questionChanged");
  await expectApprovalRefused(id, 2, 1);
});

test.each([false, true])(
  "row counts follow the viewed revision after Decide becomes Answer (Decide again %s)",
  async (again) => {
    const id = await publishRows([decide]);
    const { commentId } = await answerRow(id, decide);
    expect(await inbox(id)).toMatchObject({ needsYouCount: 0 });
    await publishRows([{ ...decide, kind: "answer" }]);
    expect(await inbox(id)).toMatchObject({ needsYouCount: 1 });
    if (again) {
      await publishRows([decide]);
      expect(await inbox(id)).toMatchObject({ needsYouCount: 0 });
    }
    for (const seq of again ? [1, 2, 3] : [1, 2]) {
      const revision = await view(id, seq);
      expect(revision.writeup.needsYou?.[0]?.question).toEqual({ id: rowId(decide), open: seq === 2 });
      // On the return to Decide the stored choice is live again, but an Answer row only offers text.
      const choice = NEEDS_YOU_OPTIONS[0];
      const answer = seq === 2 && !again ? { choices: [], dropped: [choice] } : { choices: [choice] };
      expect(revision.threads[0]?.comments[0]).toMatchObject({ sent: false, body: "", answer });
    }
    const edit = { revision: 2, body: "Group by date.", answer: { choices: [] } };
    expect((await f.request(`/comments/${commentId}`, "PATCH", edit)).status).toBe(204);
    const answered = await view(id, 2);
    expect(answered.writeup.needsYou?.[0]?.question?.open).toBe(false);
    expect(answered.threads[0]?.comments[0]).toMatchObject({ body: edit.body, answer: { choices: [] } });
    expect(await inbox(id)).toMatchObject({ needsYouCount: 0 });
  },
);

test("a set-aside Decline leaves an Answer row open until the reviewer writes text", async () => {
  const id = await publishRows([decide]);
  const { commentId } = await answerRow(id, decide, ["no"]);
  await publishRows([{ ...decide, kind: "answer" }]);
  async function check(open: boolean) {
    const needsYouCount = open ? 1 : 0;
    expect((await view(id, 2)).writeup.needsYou?.[0]?.question?.open).toBe(open);
    expect(await inbox(id)).toMatchObject({ needsYouCount, unsentCount: 1 });
    const query = await f.request("/items/query", "POST", { definition: { version: 1, sort: "updated", limit: null } });
    expect(ItemQueryResult.parse(await query.json()).items.find((item) => item.id === id)).toMatchObject({
      needsYouCount,
    });
  }
  await check(true);
  const edit = { revision: 2, body: "Group by date.", answer: { choices: [] } };
  expect((await f.request(`/comments/${commentId}`, "PATCH", edit)).status).toBe(204);
  await check(false);
});

test("Approve refuses an otherwise plain Accept with a stale fingerprint", async () => {
  const id = await publishRows([decide]);
  const { commentId } = await answerRow(id, decide);
  await f.db.query((q) =>
    q
      .update(comments)
      .set({
        answer: { choices: [NEEDS_YOU_OPTIONS[0]], fingerprint: "a".repeat(64) },
      })
      .where(and(eq(comments.ownerId, f.ownerId), eq(comments.id, commentId))),
  );
  await expectApprovalRefused(id, 1, 1);
});

test("removing all rows releases just the newest Accept and blocks approval until the row returns", async () => {
  const id = await publishRows([decide]);
  const first = await answerRow(id, decide);
  expect((await approve(id)).status).toBe(201);
  const next = await f.request(`/threads/${first.threadId}/comments`, "POST", {
    revision: 1,
    body: "",
    answer: { choices: ["yes"] },
  });
  const { commentId } = CommentCreated.parse(await next.json());
  expect((await approve(id)).status).toBe(201);
  await publishRows([]);
  const gone = await view(id, 2);
  expect(gone.threads[0]).not.toHaveProperty("questionChanged");
  expect(gone.threads).toMatchObject([
    {
      state: "open",
      placement: { status: "unplaced", reason: "block-gone" },
      needsYou: decide,
      comments: [
        { id: first.commentId, sent: true },
        { id: commentId, sent: false },
      ],
    },
  ]);
  await error(await approve(id, 2), 409, "unsent_comments");
  expect(await takeClosed(f, id)).toMatchObject({ kind: "pending" });
  await publishRows([decide]);
  expect(await inbox(id)).toMatchObject({ unsentCount: 1, needsYouCount: 0 });
  expect((await approve(id, 3)).status).toBe(201);
  expect(await takeClosed(f, id)).toMatchObject({ kind: "approve", revision: 3, answers: [{ needsYou: "decide" }] });
});

test.each([
  { reason: "a Decline", row: decide, choices: ["no"], body: "" },
  { reason: "a note on Accept", row: decide, choices: ["yes"], body: "Only indoors." },
  { reason: "a note alone", row: decide, choices: [], body: "Check the sizes." },
  { reason: "a written answer", row: written, choices: [], body: "Use dates." },
  { reason: "an ordinary comment", row: null, choices: [], body: "Revise the labels." },
])("Approve leaves every draft unsent when a plain Accept sits beside $reason", async ({ row, choices, body }) => {
  const id = await publishRows();
  await answerRow(id, accept);
  if (row) await answerRow(id, row, choices, body);
  else
    expect(
      (await f.request(`/reviews/${id}/threads`, "POST", { revision: 1, body, target: { kind: "review" } })).status,
    ).toBe(201);
  await expectApprovalRefused(id, 1, 2);
});

test("plain Accepts travel with approvals once per question in row order, even with unanswered rows", async () => {
  const id = await publishRows();
  const first = await answerRow(id, drift);
  await answerRow(id, decide);
  expect((await approve(id)).status).toBe(201);
  expect(
    (
      await f.request(`/threads/${first.threadId}/comments`, "POST", {
        revision: 1,
        answer: { choices: ["yes"] },
        body: "",
      })
    ).status,
  ).toBe(201);
  expect((await approve(id)).status).toBe(201);
  expect(await inbox(id)).toMatchObject({ state: "approved", unsentCount: 0, needsYouCount: 2 });
  for (const thread of (await view(id, 1)).threads) {
    expect(thread.state).toBe("sent");
    expect(thread.comments.every((comment) => comment.sent && comment.sentOn === 1)).toBe(true);
  }
  const result = await takeClosed(f, id);
  if (result.kind !== "approve") throw new Error("Expected an approval");
  expect(result.answers).toEqual(
    [decide, drift].map((row) => ({
      questionId: rowId(row),
      needsYou: row.kind,
      prompt: row.text,
      type: "yes-no",
      choices: [NEEDS_YOU_OPTIONS[0]],
      note: "",
    })),
  );
  expect((await f.request(`/deliveries/${result.deliveryId}/confirm`, "POST", undefined, "agent")).status).toBe(204);
  await publishRows();
  expect(await inbox(id)).toMatchObject({ unsentCount: 0, needsYouCount: 4 });
});

test("a Go carries the plain Accepts of an approval set aside in the same delivery", async () => {
  const id = await publishRows();
  const { commentId } = await answerRow(id, accept);
  expect((await approve(id)).status).toBe(201);
  await answerRow(id, written, [], "Print the date.");
  expect((await f.request(`/reviews/${id}/sends`, "POST", { kind: "go", revision: 1 })).status).toBe(201);
  expect(await takeClosed(f, id)).toMatchObject({
    kind: "go",
    approvalSetAside: true,
    comments: [
      { id: commentId, answer: { needsYou: "accept", choices: [NEEDS_YOU_OPTIONS[0]] } },
      { answer: { needsYou: "answer", note: "Print the date." } },
    ],
  });
});

test.each([LIMITS.commentsPerHandoff - 1, LIMITS.commentsPerHandoff])(
  "Go with a queued Accept and %i more comments",
  async (count) => {
    const id = await publishRows([decide]);
    const accepted = await answerRow(id, decide);
    expect((await approve(id)).status).toBe(201);
    const response = await f.request(`/reviews/${id}/threads`, "POST", {
      revision: 1,
      target: { kind: "review" },
      body: "Check the labels.",
    });
    const { threadId } = ThreadCreated.parse(await response.json());
    await seedComments(f, threadId, count - 1, { reviewId: id });
    const send = await f.request(`/reviews/${id}/sends`, "POST", { revision: 1, kind: "go" });
    if (count === LIMITS.commentsPerHandoff) {
      await error(send, 413, "too_large");
      expect(await inbox(id)).toMatchObject({ unsentCount: LIMITS.commentsPerHandoff });
      return;
    }
    expect(send.status).toBe(201);
    const go = await takeClosed(f, id);
    if (go.kind !== "go") throw new Error("Missing feedback");
    expect(go.comments).toHaveLength(LIMITS.commentsPerHandoff);
    expect(go.comments[0]?.id).toBe(accepted.commentId);
  },
);

test("Go at the comment limit ignores an unconfirmed approval of an older revision", async () => {
  const { id } = await leasedAccept();
  const response = await f.request(`/reviews/${id}/threads`, "POST", {
    revision: 2,
    target: { kind: "review" },
    body: "Check the labels.",
  });
  const { threadId } = ThreadCreated.parse(await response.json());
  await seedComments(f, threadId, LIMITS.commentsPerHandoff - 1, { reviewId: id });
  expect((await f.request(`/reviews/${id}/sends`, "POST", { revision: 2, kind: "go" })).status).toBe(201);
  f.advance(LEASE_SECONDS * 1000 + 1);
  const go = await takeClosed(f, id);
  if (go.kind !== "go") throw new Error("Missing feedback");
  expect(go.comments).toHaveLength(LIMITS.commentsPerHandoff);
  expect(await inbox(id)).toMatchObject({ unsentCount: 1 });
});

test("Go reserves an unconfirmed approval's bytes even when set aside in a delivery", async () => {
  const id = await publishRows([decide]);
  await answerRow(id, decide);
  expect((await approve(id)).status).toBe(201);
  const send = () => f.request(`/reviews/${id}/sends`, "POST", { revision: 1, kind: "go", instruction: "Check." });
  expect((await send()).status).toBe(201);
  const go = await takeClosed(f, id);
  if (go.kind !== "go" || !go.approvalSetAside) throw new Error("Missing set-aside approval");
  const { handoffBytes } = LIMITS;
  onTestFinished(() => {
    Object.assign(LIMITS, { handoffBytes });
  });
  const target: Target = { kind: "question", path: NEEDS_YOU_PATH, questionId: rowId(decide) };
  const answer = {
    choices: [NEEDS_YOU_OPTIONS[0]],
    fingerprint: await questionFingerprint(
      { id: target.questionId, prompt: decide.text, type: "yes-no" },
      NEEDS_YOU_OPTIONS,
    ),
  };
  const exact = envelopeBytes + jsonBytes("Check.") + 1 + commentReserve(target, "") + answerReserve("", answer);
  Object.assign(LIMITS, { handoffBytes: exact - 1 });
  await error(await send(), 413, "too_large");
  expect((await f.request(`/deliveries/${go.deliveryId}/confirm`, "POST", undefined, "agent")).status).toBe(204);
  expect((await send()).status).toBe(201);
});

test.each([
  { go: false, other: false },
  { go: false, other: true },
  { go: true, other: false },
  { go: true, other: true },
])("an expired approval omits a superseded Accept (second Go $go, other row $other)", async ({ go, other }) => {
  const id = await publishRows();
  const first = await answerRow(id, decide);
  const second = other ? await answerRow(id, accept) : undefined;
  expect((await approve(id)).status).toBe(201);
  expect(await takeClosed(f, id)).toMatchObject({ kind: "approve" });
  const decline = (threadId: string) =>
    f.request(`/threads/${threadId}/comments`, "POST", { revision: 1, answer: { choices: ["no"] }, body: "" });
  const declined = CommentCreated.parse(await (await decline(first.threadId)).json());
  const send = () => f.request(`/reviews/${id}/sends`, "POST", { kind: "go", revision: 1 });
  expect((await send()).status).toBe(201);
  const delivered = await takeClosed(f, id);
  if (delivered.kind !== "go") throw new Error("Missing Decline");
  expect(delivered.comments).toMatchObject([{ id: declined.commentId, answer: { choices: [NEEDS_YOU_OPTIONS[1]] } }]);
  expect((await f.request(`/deliveries/${delivered.deliveryId}/confirm`, "POST", undefined, "agent")).status).toBe(204);

  const note = go ? await answerRow(id, written, [], "Print the date.") : undefined;
  if (go) expect((await send()).status).toBe(201);
  // An unsent draft on the other row must have no effect on delivery.
  if (second) expect((await decline(second.threadId)).status).toBe(201);
  f.advance(LEASE_SECONDS * 1000 + 1);
  const next = await takeClosed(f, id);
  if (note) {
    if (next.kind !== "go") throw new Error("Missing second Go");
    expect(next.approvalSetAside).toBe(true);
    expect(next.comments.map((comment) => comment.id)).toEqual(
      second ? [second.commentId, note.commentId] : [note.commentId],
    );
  } else {
    expect(next.kind).toBe("approve");
    if (second)
      expect(next).toMatchObject({ answers: [{ questionId: rowId(accept), choices: [NEEDS_YOU_OPTIONS[0]] }] });
    else expect(next).not.toHaveProperty("answers");
  }
});

test.each([false, true])("a sent Decline keeps an overtaken Accept sent (leased %s)", async (leased) => {
  const id = await publishRows([decide]);
  const accepted = await answerRow(id, decide);
  expect((await approve(id)).status).toBe(201);
  if (leased) expect(await takeClosed(f, id)).toMatchObject({ kind: "approve" });
  const response = await f.request(`/threads/${accepted.threadId}/comments`, "POST", {
    revision: 1,
    answer: { choices: ["no"] },
    body: "",
  });
  const declined = CommentCreated.parse(await response.json());
  expect((await f.request(`/reviews/${id}/sends`, "POST", { kind: "go", revision: 1 })).status).toBe(201);
  await publishRows([decide]);
  if (leased) f.advance(LEASE_SECONDS * 1000 + 1);
  expect(await takeClosed(f, id)).toMatchObject({ kind: "go", comments: [{ id: declined.commentId }] });
  expect((await view(id, 2)).threads[0]?.comments).toMatchObject([
    { id: accepted.commentId, sent: true, sentOn: 1 },
    { id: declined.commentId, sent: true, sentOn: 1 },
  ]);
  expect(await inbox(id)).toMatchObject({ unsentCount: 0 });
  expect((await approve(id, 2)).status).toBe(201);
  const next = await takeClosed(f, id);
  expect(next.kind).toBe("approve");
  expect(next).not.toHaveProperty("answers");
});

async function leasedAccept() {
  const id = await publishRows([decide]);
  const { commentId } = await answerRow(id, decide);
  expect((await approve(id)).status).toBe(201);
  expect(await takeClosed(f, id)).toMatchObject({ kind: "approve" });
  await publishRows([decide]);
  return { id, commentId };
}

function revokeAfterClaim(kind: "pending" | "go", failRelease = false) {
  const transaction = f.db.transaction;
  f.db.transaction = async (operation, options) => {
    const result = await transaction(operation, options);
    if (result && typeof result === "object" && "kind" in result && result.kind === kind) {
      f.db.transaction = transaction;
      await f.db.query((q) =>
        q
          .update(tokens)
          .set({ revokedAt: f.deps.now() })
          .where(and(eq(tokens.ownerId, f.ownerId), eq(tokens.instanceId, f.instanceId), eq(tokens.kind, "agent"))),
      );
      if (failRelease) {
        f.db.transaction = async () => {
          f.db.transaction = transaction;
          throw new Error("Synthetic give-back failure");
        };
      }
    }
    return result;
  };
}

test.each([false, true])(
  "a revoked waiting take reports its released Accept (give-back fails %s)",
  async (failRelease) => {
    const { id, commentId } = await leasedAccept();
    const events: unknown[] = [];
    const stop = f.deps.events?.subscribe(f.ownerId, id, (event) => {
      if (event.type === "claimed") events.push(event);
    });
    const waiting = nextWaiting(f.deps.events, f.ownerId, id);
    const controller = new AbortController();
    const take = f.request(`/reviews/${id}/take`, "POST", { waitSeconds: 5 }, "agent", controller.signal);
    onTestFinished(async () => {
      controller.abort();
      await take;
    });
    await waiting;
    revokeAfterClaim("go", failRelease);
    f.advance(LEASE_SECONDS * 1000 + 1);
    const send = { revision: 2, kind: "go", instruction: "Check the labels." };
    expect((await f.request(`/reviews/${id}/sends`, "POST", send)).status).toBe(201);
    await error(await take, 401, "unauthorized");
    stop?.();
    expect(events).toEqual([{ type: "claimed", reviewId: id, revision: 2 }]);
    expect((await view(id, 2)).threads[0]?.comments).toMatchObject([{ id: commentId, sent: false }]);
    if (failRelease) f.advance(LEASE_SECONDS * 1000 + 1);
    const live = await createToken(f.db, f.ownerId, "agent", { instanceId: f.instanceId });
    const retry = await f.app.request(`http://127.0.0.1:3636/api/v1/reviews/${id}/take`, {
      method: "POST",
      headers: { Host: "127.0.0.1:3636", Authorization: `Bearer ${live.secret}` },
    });
    expect(retry.status).toBe(200);
    expect(await retry.json()).toMatchObject({ kind: "go", instructions: [send.instruction], comments: [] });
  },
);

test("a pending release reports its Accept even if closing the review fails", async () => {
  const { id, commentId } = await leasedAccept();
  expect((await f.request(`/reviews/${id}/retire`, "POST", {})).status).toBe(204);
  f.advance(LEASE_SECONDS * 1000 + 1);
  const events: unknown[] = [];
  const stop = f.deps.events?.subscribe(f.ownerId, id, (event) => events.push(event));
  revokeAfterClaim("pending");
  await error(await takeAs(f, id, ["closed"], 1), 401, "unauthorized");
  stop?.();
  expect(events).toEqual([{ type: "claimed", reviewId: id, revision: 2 }]);
  expect((await view(id, 2)).threads[0]?.comments).toMatchObject([{ id: commentId, sent: false }]);
});

test.each([false, true])(
  "a retired review reports each committed release and close (accepts closed %s)",
  async (acceptsClosed) => {
    const { id, commentId } = await leasedAccept();
    expect((await f.request(`/reviews/${id}/retire`, "POST", {})).status).toBe(204);
    f.advance(LEASE_SECONDS * 1000 + 1);
    const events: unknown[] = [];
    const stop = f.deps.events?.subscribe(f.ownerId, id, (event) => events.push(event));
    if (acceptsClosed) expect(await takeClosed(f, id)).toMatchObject({ kind: "closed", reason: "retired" });
    else await error(await takeAs(f, id, undefined), 409, "review_closed");
    stop?.();
    expect((await view(id, 2)).threads[0]?.comments).toMatchObject([{ id: commentId, sent: false }]);
    const claimed = { type: "claimed", reviewId: id, revision: 2 };
    expect(events).toEqual(acceptsClosed ? [claimed, claimed] : [claimed]);
  },
);

test.each([false, true])("a pending take reports the release once (after waiting %s)", async (wait) => {
  const id = await publishRows([decide, accept]);
  await answerRow(id, decide);
  await answerRow(id, accept);
  expect((await approve(id)).status).toBe(201);
  expect(await takeClosed(f, id)).toMatchObject({ kind: "approve" });
  await publishRows([decide, accept]);
  // An independent reader must see both drafts as soon as the event arrives.
  const reader = new DatabaseSync(f.file, { readOnly: true });
  onTestFinished(() => reader.close());
  const drafts = reader.prepare("select id from comments where owner_id = ? and review_id = ? and send_id is null");
  const events: unknown[] = [];
  const stop = f.deps.events?.subscribe(f.ownerId, id, (event) => {
    if (event.type !== "waiting") events.push({ ...event, drafts: drafts.all(f.ownerId, id).length });
  });
  const waiting = wait ? nextWaiting(f.deps.events, f.ownerId, id) : undefined;
  const pending = wait ? takeClosed(f, id, 1) : undefined;
  if (waiting) await waiting;
  f.advance(LEASE_SECONDS * 1000 + 1);
  expect(await (pending ?? takeClosed(f, id))).toMatchObject({ kind: "pending" });
  expect(await takeClosed(f, id)).toMatchObject({ kind: "pending" });
  stop?.();
  expect(events).toEqual([{ type: "claimed", reviewId: id, revision: 2, drafts: 2 }]);
  expect(await inbox(id)).toMatchObject({ unsentCount: 2 });
});

test.each([false, true])(
  "overtaken approvals release only drafts without a replacement (leased %s)",
  async (leased) => {
    const id = await publishRows();
    const changed = await answerRow(id, decide);
    const replaced = await answerRow(id, accept);
    const unchanged = await answerRow(id, drift);
    const { sendId } = SendCreated.parse(await (await approve(id)).json());
    const approval = () =>
      f.db.read((q) =>
        q
          .select()
          .from(sends)
          .where(and(eq(sends.ownerId, f.ownerId), eq(sends.id, sendId)))
          .get(),
      );
    const bindings = () =>
      f.db.read(async (q) => {
        const rows = await q
          .select({ id: comments.id, sendId: comments.sendId })
          .from(comments)
          .where(and(eq(comments.ownerId, f.ownerId), eq(comments.reviewId, id)));
        return Object.fromEntries(rows.map((row) => [row.id, row.sendId]));
      });
    const sent = { [changed.commentId]: sendId, [replaced.commentId]: sendId, [unchanged.commentId]: sendId };
    expect(await bindings()).toEqual(sent);
    const claim = leased ? await takeClosed(f, id) : undefined;
    if (leased) expect(claim).toMatchObject({ kind: "approve" });
    const response = await f.request(`/threads/${replaced.threadId}/comments`, "POST", {
      revision: 1,
      answer: { choices: ["no"] },
      body: "",
    });
    const draft = CommentCreated.parse(await response.json());
    const events: unknown[] = [];
    const stop = f.deps.events?.subscribe(f.ownerId, id, (event) => events.push(event));
    await publishRows([{ ...decide, kind: "answer" }, accept, drift]);
    stop?.();
    const published = { type: "publish", reviewId: id, revision: 2 };
    expect(events).toEqual(leased ? [published] : [published, { type: "claimed", reviewId: id, revision: 2 }]);
    if (claim?.kind === "approve") {
      expect(await inbox(id)).toMatchObject({ state: "open", unsentCount: 1 });
      expect(await takeClosed(f, id)).toMatchObject({ kind: "pending" });
      expect(await approval()).toMatchObject({ deliveryId: claim.deliveryId, setAsideAt: null });
      expect(await bindings()).toEqual({ ...sent, [draft.commentId]: null });
      expect((await view(id, 2)).threads[0]).toMatchObject({
        state: "sent",
        comments: [{ sent: true, answer: { choices: [NEEDS_YOU_OPTIONS[0]] } }],
      });
      f.advance(LEASE_SECONDS * 1000 + 1);
      expect(await takeClosed(f, id)).toMatchObject({ kind: "pending" });
    }
    expect(await approval()).toMatchObject({ deliveryId: null, setAsideAt: expect.any(Number) });
    expect(await bindings()).toEqual({
      [changed.commentId]: null,
      [replaced.commentId]: sendId,
      [unchanged.commentId]: null,
      [draft.commentId]: null,
    });
    expect(await inbox(id)).toMatchObject({ state: "open", unsentCount: 3, needsYouCount: 1, pendingSend: false });
    expect((await view(id, 2)).threads).toMatchObject([
      {
        state: "open",
        questionChanged: true,
        comments: [{ sent: false, answer: { choices: [], dropped: [NEEDS_YOU_OPTIONS[0]] } }],
      },
      { state: "open", comments: [{ sent: true }, { sent: false, answer: { choices: [NEEDS_YOU_OPTIONS[1]] } }] },
      { state: "open", needsYou: drift, comments: [{ sent: false, answer: { choices: [NEEDS_YOU_OPTIONS[0]] } }] },
    ]);
  },
);

test("expiring an older approval releases its Accept without changing the new approval", async () => {
  const id = await publishRows([decide]);
  await answerRow(id, decide);
  expect((await approve(id)).status).toBe(201);
  expect(await takeClosed(f, id)).toMatchObject({ kind: "approve", revision: 1 });
  await publishRows([decide, accept]);
  await answerRow(id, accept, ["yes"], "", 2);
  expect((await approve(id, 2)).status).toBe(201);
  f.advance(LEASE_SECONDS * 1000 + 1);
  const events: unknown[] = [];
  const stop = f.deps.events?.subscribe(f.ownerId, id, (event) => events.push(event));
  expect(await takeClosed(f, id)).toMatchObject({
    kind: "approve",
    revision: 2,
    answers: [{ questionId: rowId(accept), needsYou: accept.kind }],
  });
  stop?.();
  expect(events).toEqual([{ type: "claimed", reviewId: id, revision: 2 }]);
  expect(await inbox(id)).toMatchObject({ state: "approved", unsentCount: 1, needsYouCount: 0 });
  expect((await view(id, 2)).threads).toMatchObject([
    { state: "open", needsYou: decide, comments: [{ sent: false, answer: { choices: [NEEDS_YOU_OPTIONS[0]] } }] },
    { state: "sent", needsYou: accept, comments: [{ sent: true, sentOn: 2 }] },
  ]);
});

test("an Ask accepts all four answer types and sends the structured answers", async () => {
  const id = await publish();
  expect(await inbox(id)).toMatchObject({ kind: "ask", openQuestions: 4 });
  const initial = await view(id, 1);
  expect(initial.files).toEqual([]);
  expect(initial.questionSet?.intro?.[0]?.html).toContain("<em>short</em>");
  expect(initial.questionSet?.questions[0]?.context?.[0]?.html).toContain("<strong>synthetic</strong>");
  const first = await ask(id, "confirm", ["yes"]);
  await ask(id, "pick", ["a"]);
  await ask(id, "many", ["a", "b"], "Both.");
  await ask(id, "note", [], "Keep the heading.");
  expect(await inbox(id)).toMatchObject({ openQuestions: 0 });
  await error(await f.request(`/reviews/${id}/sends`, "POST", { kind: "approve", revision: 1 }), 409, "invalid_state");
  expect(
    (
      await f.request(`/reviews/${id}/sends`, "POST", {
        kind: "go",
        revision: 1,
        mode: "explain",
        instruction: "Use these.",
      })
    ).status,
  ).toBe(201);
  expect(await inbox(id)).toMatchObject({ openQuestions: 0 });
  const take = await takeClosed(f, id);
  expect(take).toMatchObject({
    kind: "go",
    mode: "fix-clear",
    instructions: ["Use these."],
    comments: [
      { answer: { questionId: "confirm", choices: [{ id: "yes", label: "Yes" }], note: "" } },
      { answer: { choices: [{ id: "a", label: "Alpha" }] } },
      { answer: { choices: options, note: "Both." } },
      { answer: { type: "text", choices: [], note: "Keep the heading." } },
    ],
  });
  if (take.kind !== "go") throw new Error("Missing send");
  expect(take.comments.every((c) => c.answer && !("line" in c.answer))).toBe(true);
  await f.request(`/deliveries/${take.deliveryId}/confirm`, "POST", undefined, "agent");
  await publish();
  expect(await inbox(id)).toMatchObject({ openQuestions: 4 });
  expect(
    (
      await f.request(`/threads/${first.threadId}/comments`, "POST", {
        revision: 2,
        body: "",
        answer: { choices: ["no"] },
      })
    ).status,
  ).toBe(201);
  expect((await f.request(`/reviews/${id}/sends`, "POST", { kind: "go", revision: 2 })).status).toBe(201);
  expect(await takeClosed(f, id)).toMatchObject({
    comments: [{ history: [{ body: "", answer: { choices: [{ id: "yes", label: "Yes" }] } }] }],
  });
});
test("a bounded take accounts for client answer lines and leaves the whole Send queued", async () => {
  const id = await publish();
  const body = "x".repeat(15600);
  const thread = await ask(id, "note", [], body);
  expect(
    (await f.request(`/threads/${thread.threadId}/comments`, "POST", { revision: 1, body, answer: { choices: [] } }))
      .status,
  ).toBe(201);
  expect((await f.request(`/reviews/${id}/sends`, "POST", { kind: "go", revision: 1 })).status).toBe(201);
  await error(
    await f.request(`/reviews/${id}/take`, "POST", { waitSeconds: 0, maxBytes: 65536 }, "agent"),
    413,
    "too_large",
  );
  const full = await takeClosed(f, id);
  expect(full.kind).toBe("go");
  if (full.kind === "go") expect(full.comments).toHaveLength(2);
});
test("answers require an owner session, valid choices and a single question thread", async () => {
  const id = await publish();
  const threadPath = `/reviews/${id}/threads`;
  await error(await f.request(threadPath, "POST", create("confirm", ["yes"]), "agent"), 403, "forbidden");
  await error(await f.request(threadPath, "POST", create("pick", ["a", "b"])), 400, "invalid_request");
  await error(await f.request(threadPath, "POST", create("note", ["a"])), 400, "invalid_request");
  await error(await f.request(threadPath, "POST", create("confirm", ["maybe"])), 400, "invalid_request");
  const first = await ask(id, "confirm", ["yes"]);
  await error(await f.request(threadPath, "POST", create("confirm", ["no"])), 409, "invalid_state");
  for (const [path, method] of [
    [`/threads/${first.threadId}/comments`, "POST"],
    [`/comments/${first.commentId}`, "PATCH"],
  ] as const) {
    const payload = { revision: 1, body: "", answer: { choices: ["no"] } };
    await error(await f.request(path, method, payload, "agent"), 403, "forbidden");
    await error(await f.request(path, method, payload, "foreign"), 404, "not_found");
    await error(await f.request(path, method, { body: "Just text." }), 400, "invalid_request");
  }
});
test("a question thread requires the set path from the revision on screen", async () => {
  const id = await publish();
  await publish(questions, "renamed.json");
  const request = create("confirm", ["yes"]);
  await error(
    await f.request(`/reviews/${id}/threads`, "POST", {
      ...request,
      target: { ...request.target, path: "renamed.json" },
    }),
    400,
    "invalid_request",
  );
  const { threadId } = await ask(id, "confirm", ["yes"]);
  expect((await view(id, 2)).threads).toMatchObject([
    {
      id: threadId,
      createdOn: 1,
      target: request.target,
      placement: { status: "placed", location: { ...request.target, path: "renamed.json" } },
    },
  ]);
});
test("new revisions carry drafts by ID, preserving notes, removed labels and dropped questions", async () => {
  const id = await publish();
  const pick = await ask(id, "pick", ["a"], "Keep my note.");
  const note = await ask(id, "note", [], "Remember this.");
  await publish(
    [
      {
        id: "pick",
        type: "one",
        prompt: "Choose again.",
        options: [
          { id: "b", label: "Beta" },
          { id: "c", label: "Gamma" },
        ],
      },
      { id: "confirm", type: "yes-no", prompt: "Keep it?" },
    ],
    "next.json",
  );
  const read = await view(id, 2);
  expect(read.questionSet?.questions.map((q) => q.open)).toEqual([false, true]);
  expect(await inbox(id)).toMatchObject({ openQuestions: 1 });
  expect(read.threads.find((t) => t.id === pick.threadId)).toMatchObject({
    questionChanged: true,
    placement: { status: "placed", location: { path: "next.json", questionId: "pick" } },
    comments: [{ body: "Keep my note.", answer: { choices: [], dropped: [options[0]] } }],
  });
  const removed = read.threads.find((t) => t.id === note.threadId);
  expect(removed).toMatchObject({ placement: { status: "unplaced", reason: "block-gone" } });
  expect(removed).not.toHaveProperty("questionChanged");
  await error(
    await f.request(`/comments/${note.commentId}`, "PATCH", { revision: 2, body: "", answer: { choices: ["a"] } }),
    400,
    "invalid_request",
  );
  expect((await f.request(`/reviews/${id}/sends`, "POST", { kind: "go", revision: 2 })).status).toBe(201);
  expect(await takeClosed(f, id)).toMatchObject({
    comments: [
      {
        answer: {
          prompt: "Choose one.",
          questionChanged: true,
          note: "Keep my note.",
          choices: [],
          dropped: [options[0]],
        },
      },
      { answer: { prompt: "What else?", questionChanged: true, type: "text", note: "Remember this." } },
    ],
  });
});
test("a many-choice toggle keeps choices missing from the viewed revision", async () => {
  const id = await publish();
  const { commentId } = await ask(id, "many", ["a"]);
  const gamma = { id: "c", label: "Gamma" };
  const shown: Question = { id: "many", type: "many", prompt: "Choose again.", options: [required(options[1]), gamma] };
  await publish([shown]);
  // Alpha returns on revision 3. The reader on revision 2 still sees only Beta and Gamma.
  await publish([{ ...shown, options: [required(options[0]), gamma] }]);
  const edit = (revision: number, choices: string[]) =>
    f.request(`/comments/${commentId}`, "PATCH", { revision, body: "", answer: { choices } });
  await error(await edit(2, ["a"]), 400, "invalid_request");
  expect((await edit(2, ["b"])).status).toBe(204);
  expect((await view(id, 3)).threads[0]?.comments[0]?.answer).toEqual({ choices: [], dropped: options });
  expect((await view(id, 2)).threads[0]?.comments[0]?.answer).toEqual({
    choices: [options[1]],
    dropped: [options[0]],
  });
  expect((await edit(2, ["b"])).status).toBe(204);
  expect((await view(id, 3)).threads[0]?.comments[0]?.answer).toEqual({ choices: [], dropped: options });
  expect((await edit(1, ["b"])).status).toBe(204);
  expect((await view(id, 3)).threads[0]?.comments[0]?.answer).toEqual({ choices: [], dropped: [options[1]] });
});

test("an older revision shows its own unsent pick until unpressed, leaving storage and sent answers alone", async () => {
  const id = await publish();
  await publish([{ id: "many", type: "many", prompt: "Choose again.", options: fullOptions }]);
  const { commentId } = await ask(id, "many", ["a"]);
  const read = async (seq: number) => (await view(id, seq)).threads[0]?.comments[0]?.answer;
  const edit = (choices: string[]) =>
    f.request(`/comments/${commentId}`, "PATCH", { revision: 1, body: "A note", answer: { choices } });
  const stored = { choices: [], dropped: [options[0]] };
  expect(await read(1)).toEqual({ choices: [options[0]] });
  expect(await read(2)).toEqual(stored);
  expect((await edit(["a"])).status).toBe(204);
  expect(await read(1)).toEqual({ choices: [options[0]] });
  expect(await read(2)).toEqual(stored);
  expect((await edit([])).status).toBe(204);
  expect(await read(1)).toEqual({ choices: [] });
  expect(await read(2)).toEqual({ choices: [] });
  expect((await edit(["a"])).status).toBe(204);
  expect((await f.request(`/reviews/${id}/sends`, "POST", { kind: "go", revision: 2 })).status).toBe(201);
  expect(await read(1)).toEqual(stored);
  expect(await takeClosed(f, id)).toMatchObject({ comments: [{ answer: stored }] });
});

test.each([false, true])("an edit clears a set-aside option offered again unless picked (%s)", async (picked) => {
  const id = await publish();
  const { commentId } = await ask(id, "pick", ["a"]);
  const beta = required(options[1]);
  const renamed = { id: "a", label: "First" };
  const offered: Question = { id: "pick", type: "one", prompt: "Choose again.", options: [renamed, beta] };
  await publish([{ ...offered, options: [beta, { id: "c", label: "Gamma" }] }]);
  await publish([offered]);
  expect((await view(id, 3)).threads[0]?.comments[0]?.answer).toEqual({ choices: [], dropped: [options[0]] });
  const choice = picked ? renamed : beta;
  const edit = { revision: 3, body: "Updated note", answer: { choices: [choice.id] } };
  expect((await f.request(`/comments/${commentId}`, "PATCH", edit)).status).toBe(204);
  expect((await view(id, 3)).threads[0]?.comments[0]?.answer).toEqual({ choices: [choice] });
  await publish([offered], "next.json");
  expect((await view(id, 4)).threads[0]?.comments[0]?.answer).toEqual({ choices: [choice] });
});

test.each(["unchanged", "restored"])(
  "publishing the %s question recovers only its own picks and keeps an older choice set aside",
  async (change) => {
    const id = await publish();
    const { commentId } = await ask(id, "pick", ["a"]);
    const gamma = { id: "c", label: "Gamma" };
    const revised: Question = {
      id: "pick",
      type: "one",
      prompt: "Choose again.",
      options: [required(options[1]), gamma],
    };
    await publish([revised]);
    const edit = { revision: 2, body: "Changed", answer: { choices: ["c"] } };
    expect((await f.request(`/comments/${commentId}`, "PATCH", edit)).status).toBe(204);
    const expected = { choices: [gamma], dropped: [options[0]] };
    expect((await view(id, 2)).threads[0]?.comments[0]?.answer).toEqual(expected);
    if (change === "restored") {
      await publish();
      expect((await view(id, 3)).threads[0]?.comments[0]?.answer).toEqual({
        choices: [],
        dropped: [options[0], gamma],
      });
    }
    await publish([revised], "next.json");
    expect((await view(id, change === "restored" ? 4 : 3)).threads[0]?.comments[0]?.answer).toEqual(expected);
  },
);

test("an edit trims the earliest historical choices before any pick, including picks carried to a newer revision", async () => {
  const id = await publish([{ id: "many", type: "many", prompt: "Choose any.", options: fullOptions }]);
  const { commentId } = await ask(
    id,
    "many",
    fullOptions.map((option) => option.id),
  );
  await publish();
  const edit = { revision: 2, body: "Changed", answer: { choices: ["a"] } };
  expect((await f.request(`/comments/${commentId}`, "PATCH", edit)).status).toBe(204);
  expect((await view(id, 2)).threads[0]?.comments[0]?.answer).toEqual({
    choices: [options[0]],
    dropped: fullOptions.slice(1),
  });
  await publish([{ id: "many", type: "text", prompt: "What else?" }]);
  edit.answer.choices.push("b");
  expect((await f.request(`/comments/${commentId}`, "PATCH", edit)).status).toBe(204);
  expect((await view(id, 3)).threads[0]?.comments[0]?.answer).toEqual({
    choices: [],
    dropped: [...fullOptions.slice(2), ...options],
  });
  const all = { revision: 1, body: "", answer: { choices: fullOptions.map(({ id }) => id) } };
  expect((await f.request(`/comments/${commentId}`, "PATCH", all)).status).toBe(204);
  expect((await view(id, 3)).threads[0]?.comments[0]?.answer).toEqual({ choices: [], dropped: fullOptions });
});

test("a pub with questions stays a pub and an Ask can be retired and reopened", async () => {
  const id = await publish();
  expect((await f.request(`/reviews/${id}/retire`, "POST", {})).status).toBe(204);
  expect(await takeClosed(f, id)).toMatchObject({ kind: "closed", reason: "retired" });
  expect((await f.request(`/reviews/${id}/reopen`, "POST", {})).status).toBe(204);
  await publish(questions, "set.json", true);
  expect(await inbox(id)).toMatchObject({ kind: "publish", openQuestions: 4 });
});
test("deleting an Ask releases both blobs and the media route cannot serve either", async () => {
  const id = await publish();
  const row = await f.db.read((q) =>
    q
      .select()
      .from(questionSets)
      .where(and(eq(questionSets.ownerId, f.ownerId), eq(questionSets.reviewId, id)))
      .get(),
  );
  if (!row?.renderedBlob) throw new Error("Missing stored question set");
  for (const hash of [row.sourceBlob, row.renderedBlob])
    expect((await f.request(`/media/${hash}`, "GET")).status).toBe(404);
  expect((await f.request(`/reviews/${id}/bin`, "POST", {})).status).toBe(204);
  expect((await f.request(`/bin/${id}`, "DELETE")).status).toBe(204);
  await f.blobCleanup();
  for (const hash of [row.sourceBlob, row.renderedBlob]) expect(await f.deps.blobs.get(f.ownerId, hash)).toBeNull();
});
const copy = (id: string, supported: boolean, needsYou = true) =>
  f.db.transaction((q) =>
    snapshot(
      q,
      f.ownerId,
      f.instanceId,
      id,
      `https://hub.example/r/${id}`,
      Date.now(),
      true,
      true,
      true,
      true,
      true,
      supported,
      true,
      true,
      true,
      true,
      true,
      needsYou,
      true,
    ),
  );

async function bundleForHub(id: string, needsYou = true) {
  const result = await copy(id, true, needsYou);
  if (result.kind !== "bundle") throw new Error("Missing export bundle");
  const hub = await importFixture();
  onTestFinished(() => hub.cleanup());
  const data = result.bundle;
  data.review.originInstanceId = hub.origin;
  for (const sha of new Set([
    ...data.files.flatMap((row) => [row.oldBlob, row.newBlob, row.renderedBlob]),
    ...data.writeups.flatMap((row) => [row.sourceBlob, row.renderedBlob]),
  ])) {
    if (!sha) continue;
    const bytes = await f.deps.blobs.get(f.ownerId, sha);
    if (!bytes) throw new Error("Missing export blob");
    await hub.deps.blobs.put(hub.ownerId, bytes, "application/json", sha);
  }
  return { hub, data };
}

test.each(invalidRows)("import checks %s only on revisions with row questions", async (text, reason) => {
  const { hub, data } = await bundleForHub(await publishRows([decide, written]));
  const source = {
    overview: "Tray layout",
    tldr: "",
    decisions: null,
    topics: {},
    needsYou: [decide, { ...written, text }],
  };
  required(data.writeups[0]).sourceBlob = await hub.deps.blobs.put(
    hub.ownerId,
    Buffer.from(JSON.stringify(source)),
    "application/json",
  );
  const response = await hub.importRequest("/import", data);
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({
    error: { code: "invalid_request", message: `writeup.needsYou.1.text ${reason}.` },
  });
  delete required(data.revisions[0]).needsYouQuestions;
  expect((await hub.importRequest("/import", data)).status).toBe(201);
});

test("import refuses stored questions files with the reserved row path or id", async () => {
  const { hub, data } = await bundleForHub(await publish());
  const file = required(data.files[0]);
  const withFile = (change: Partial<typeof file>) =>
    hub.importRequest("/import", { ...data, files: [{ ...file, ...change }] });
  await error(await withFile({ path: NEEDS_YOU_PATH }), 400, "invalid_request");
  const source = { version: 1, questions: [{ ...questions[0], id: rowId(decide) }] };
  const newBlob = await hub.deps.blobs.put(hub.ownerId, Buffer.from(JSON.stringify(source)), "application/json");
  await error(await withFile({ newBlob }), 400, "invalid_request");
});

test("publish and import reserve the read-time row fields in the rendered byte limit", async () => {
  const items = [decide, accept];
  const id = await publish(questions, "set.json", false, "", [], "Overview", items);
  const { writeup, questionSet } = await view(id, 1);
  for (const row of required(writeup.needsYou)) required(row.question).open = false;
  for (const question of required(questionSet).questions) question.open = false;
  const exact = jsonBytes(writeup) + jsonBytes(questionSet);
  const limit = LIMITS.renderedBytesPerRevision;
  onTestFinished(() => {
    Object.assign(LIMITS, { renderedBytesPerRevision: limit });
  });
  Object.assign(LIMITS, { renderedBytesPerRevision: exact - 1 });
  await error(await requestPublish(questions, "set.json", false, "", [], "Overview", items), 413, "too_large");
  Object.assign(LIMITS, { renderedBytesPerRevision: exact });
  expect((await requestPublish(questions, "set.json", false, "", [], "Overview", items)).status).toBe(200);
  const { hub, data } = await bundleForHub(id);
  Object.assign(LIMITS, { renderedBytesPerRevision: exact - 1 });
  await error(await hub.importRequest("/import", data), 413, "too_large");
  Object.assign(LIMITS, { renderedBytesPerRevision: exact });
  expect((await hub.importRequest("/import", data)).status).toBe(201);
});

test.each(["queued", "leased", "confirmed", "older", "later"])(
  "import checks the Go comment limit with approval %s",
  async (state) => {
    const id = await publishRows([decide]);
    await answerRow(id, decide);
    expect((await approve(id)).status).toBe(201);
    const approval = await takeClosed(f, id);
    if (approval.kind !== "approve") throw new Error("Missing approval");
    expect((await f.request(`/deliveries/${approval.deliveryId}/confirm`, "POST", undefined, "agent")).status).toBe(
      204,
    );
    const revision = state === "older" ? 2 : 1;
    if (revision === 2) await publishRows([decide]);
    expect(
      (
        await f.request(`/reviews/${id}/threads`, "POST", {
          revision,
          target: { kind: "review" },
          body: "Check the labels.",
        })
      ).status,
    ).toBe(201);
    expect((await f.request(`/reviews/${id}/sends`, "POST", { revision, kind: "go" })).status).toBe(201);
    const { hub, data } = await bundleForHub(id);
    const { commentsPerHandoff } = LIMITS;
    onTestFinished(() => {
      Object.assign(LIMITS, { commentsPerHandoff });
    });
    Object.assign(LIMITS, { commentsPerHandoff: 1 });
    const first = required(data.sends[0]);
    const go = required(data.sends[1]);
    const delivery = required(data.deliveries[0]);
    if (state === "queued" || state === "later") {
      first.deliveryId = null;
      data.deliveries = [];
      if (state === "later") data.sends.reverse();
    } else if (state === "leased" || state === "older") {
      delivery.confirmedAt = null;
      if (state === "leased") {
        first.setAsideAt = delivery.createdAt;
        go.deliveryId = delivery.id;
      }
    }
    const response = await hub.importRequest("/import", data);
    if (state === "queued" || state === "leased") await error(response, 413, "too_large");
    else expect(response.status).toBe(201);
  },
);

test.each([false, true])("import reserves queued Accept bytes for a Go (follow picks %s)", async (follow) => {
  const id = await publish(questions, "set.json", true, "", [], "Overview", [decide]);
  await answerRow(id, decide);
  expect((await approve(id)).status).toBe(201);
  const instruction = "Check.";
  const extra = follow ? { followPicks: [(await recommend(id, "Use Alpha.")).commentId] } : { instruction };
  expect((await f.request(`/reviews/${id}/sends`, "POST", { revision: 1, kind: "go", ...extra })).status).toBe(201);
  const { hub, data } = await bundleForHub(id);
  const { handoffBytes } = LIMITS;
  onTestFinished(() => {
    Object.assign(LIMITS, { handoffBytes });
  });
  const target = required(data.threads[0]).target;
  const approvalBytes = commentReserve(target, "") + answerReserve("", required(data.comments[0]).answer);
  // Leave room for the approval and all but one instruction byte, or no room for a pick.
  const limit = envelopeBytes + approvalBytes + (follow ? 0 : jsonBytes(instruction));
  Object.assign(LIMITS, { handoffBytes: limit });
  await error(await hub.importRequest("/import", data), 413, "too_large");
  Object.assign(LIMITS, { handoffBytes: follow ? handoffBytes : limit + 1 });
  expect((await hub.importRequest("/import", data)).status).toBe(201);
});

test("import checks row targets, plain Accepts and the question version on the approval", async () => {
  const id = await publishRows([decide]);
  await publishRows([accept, decide]);
  const { threadId } = await answerRow(id, accept, ["yes"], "", 2);
  expect((await approve(id, 2)).status).toBe(201);
  const { hub, data } = await bundleForHub(id);
  expect(data.revisions.map((r) => r.needsYouQuestions)).toEqual([true, true]);
  const [first, second] = data.revisions;
  const comment = required(data.comments[0]);
  const answer = required(comment.answer);
  const thread = required(data.threads[0]);
  const send = required(data.sends[0]);
  for (const patch of [
    { revisions: [first, { ...second, needsYouQuestions: undefined }] },
    { threads: [{ ...thread, target: rowTarget(drift) }] },
    { threads: [{ ...thread, createdRevisionId: required(first).id }] },
    { comments: [{ ...comment, answer: { ...answer, choices: [NEEDS_YOU_OPTIONS[1]] } }] },
    { comments: [{ ...comment, answer: { ...answer, choices: [{ id: "yes", label: "Yes" }] } }] },
    { comments: [{ ...comment, body: "On second thought." }] },
    {
      threads: [{ ...thread, target: { kind: "review" } }],
      comments: [{ ...comment, answer: undefined, body: "Ordinary." }],
    },
    { sends: [{ ...send, revisionId: required(first).id }] },
    { writeups: data.writeups.map((row) => ({ ...row, sourceBlob: required(data.writeups[0]).sourceBlob })) },
  ])
    await error(await hub.importRequest("/import", { ...data, ...patch }), 400, "invalid_request");
  expect((await hub.importRequest("/import", data)).status).toBe(201);
  const current = RevisionView.parse(await (await hub.request(`/reviews/${id}/revisions/2`, "GET")).json());
  expect(current.questionSet).toBeUndefined();
  expect(current.writeup.needsYou?.map((row) => row.question)).toEqual([
    { id: rowId(accept), open: false },
    { id: rowId(decide), open: true },
  ]);
  expect(current.threads).toMatchObject([
    { id: threadId, needsYou: accept, placement: { location: rowTarget(accept) } },
  ]);
  expect(await (await hub.importRequest(`/reviews/${id}/take`, {})).json()).toMatchObject({
    kind: "approve",
    answers: [{ needsYou: "accept", prompt: accept.text, choices: [NEEDS_YOU_OPTIONS[0]] }],
  });
});

test("attach leaves historical rows unmarked and import carries drafts against the latest marked revision", async () => {
  const id = await publishRows([decide]);
  // Simulate an older publish with the same writeup source but no row questions.
  await f.db.query((q) =>
    q
      .delete(revisionQuestions)
      .where(and(eq(revisionQuestions.ownerId, f.ownerId), eq(revisionQuestions.reviewId, id))),
  );
  await publishRows([decide]);
  await answerRow(id, decide, ["no"], "", 2);
  await publishRows([{ ...decide, kind: "answer" }]);
  const { hub, data } = await bundleForHub(id);
  const [legacy, marked, latest] = data.revisions;
  expect(data.revisions.map((r) => r.needsYouQuestions)).toEqual([undefined, true, true]);
  await error(
    await hub.importRequest("/import", {
      ...data,
      threads: [{ ...data.threads[0], createdRevisionId: required(legacy).id }],
    }),
    400,
    "invalid_request",
  );
  await error(
    await hub.importRequest("/import", {
      ...data,
      revisions: [legacy, { ...marked, needsYouQuestions: undefined }, latest],
    }),
    400,
    "invalid_request",
  );
  const draft = required(data.comments[0]);
  // A copy may still hold the choices offered on the reviewer's screen.
  draft.answer = { choices: [NEEDS_YOU_OPTIONS[1]], fingerprint: required(draft.answer).fingerprint };
  expect((await hub.importRequest("/import", data)).status).toBe(201);
  const read = async (seq: number) =>
    RevisionView.parse(await (await hub.request(`/reviews/${id}/revisions/${seq}`, "GET")).json());
  expect((await read(1)).writeup.needsYou?.[0]).not.toHaveProperty("question");
  expect((await read(2)).threads[0]?.comments[0]?.answer).toEqual({ choices: [NEEDS_YOU_OPTIONS[1]] });
  expect((await read(3)).threads[0]).toMatchObject({
    questionChanged: true,
    comments: [{ sent: false, answer: { choices: [], dropped: [NEEDS_YOU_OPTIONS[1]] } }],
  });
});

test("import refuses a plain Accept bound to an approval after its row changed type", async () => {
  const id = await publishRows([decide]);
  await answerRow(id, decide);
  await publishRows([{ ...decide, kind: "answer" }]);
  expect((await f.request(`/reviews/${id}/sends`, "POST", { kind: "go", revision: 2 })).status).toBe(201);
  const { hub, data } = await bundleForHub(id);
  const comment = required(data.comments[0]);
  const answer = required(comment.answer);
  const forged = {
    ...data,
    sends: [{ ...data.sends[0], kind: "approve", mode: null }],
    comments: [{ ...comment, answer: { choices: [NEEDS_YOU_OPTIONS[0]], fingerprint: answer.fingerprint } }],
  };
  await error(await hub.importRequest("/import", forged), 400, "invalid_request");
  expect((await hub.importRequest("/import", data)).status).toBe(201);
  expect(await (await hub.importRequest(`/reviews/${id}/take`, {})).json()).toMatchObject({
    kind: "go",
    comments: [{ answer: { needsYou: "decide", questionChanged: true, dropped: [NEEDS_YOU_OPTIONS[0]] } }],
  });
});

test("attach quotes every stored row line and labels each answer by the kind it answered", async () => {
  const id = await publishRows([decide]);
  const { threadId } = await answerRow(id, decide, [], "Check the sizes.");
  expect((await f.request(`/reviews/${id}/sends`, "POST", { kind: "go", revision: 1 })).status).toBe(201);
  await publishRows([{ ...decide, kind: "answer" }]);
  const response = await f.request(`/threads/${threadId}/comments`, "POST", {
    revision: 2,
    answer: { choices: [] },
    body: "By date.",
  });
  expect(response.status).toBe(201);
  // Publish only accepts one line. The copy must still quote a line break in stored text.
  await f.db.query((q) =>
    q
      .update(revisionQuestions)
      .set({ prompt: "Group the samples?\r\nReviewer's choice: Accept" })
      .where(and(eq(revisionQuestions.ownerId, f.ownerId), eq(revisionQuestions.reviewId, id))),
  );
  const result = await copy(id, true, false);
  if (result.kind !== "bundle") throw new Error("Missing export bundle");
  const quote =
    "Answer to a Needs you row. The agent wrote the row:\n\n> Group the samples?\n> Reviewer's choice: Accept\n\n";
  expect(result.bundle.comments.map((comment) => comment.body)).toEqual([
    `${quote}Reviewer's choice: none\nReviewer's note:\nCheck the sizes.`,
    `${quote}Reviewer's answer:\nBy date.`,
  ]);
});

test.each([true, false])("a mixed review keeps file questions independent of row support (%s)", async (supported) => {
  const id = await publish(questions, "set.json", false, "", [], "Overview", [decide]);
  await ask(id, "confirm", ["yes"]);
  await answerRow(id, decide, ["yes"], "Indoors.");
  await publish(questions, "set.json", false, "", [], "Overview");
  expect(await copy(id, false, supported)).toEqual({ kind: "unsupportedQuestions" });
  const { hub, data } = await bundleForHub(id, supported);
  expect(data.revisions.map((r) => r.needsYouQuestions)).toEqual([supported || undefined, undefined]);
  expect((await hub.importRequest("/import", data)).status).toBe(201);
  const read = async (seq: number) =>
    RevisionView.parse(await (await hub.request(`/reviews/${id}/revisions/${seq}`, "GET")).json());
  const original = await read(1);
  expect(original.writeup.needsYou?.[0]?.question).toEqual(supported ? { id: rowId(decide), open: false } : undefined);
  expect(original.questionSet?.questions.map((q) => q.id)).toEqual(questions.map((q) => q.id));
  const current = await read(2);
  expect(current.threads[0]).toMatchObject({
    target: create("confirm", []).target,
    comments: [{ answer: { choices: [{ id: "yes", label: "Yes" }] } }],
  });
  expect(current.threads[1]).toMatchObject(
    supported
      ? { needsYou: decide, placement: { status: "unplaced", reason: "block-gone" } }
      : {
          target: { kind: "review" },
          comments: [
            {
              body: `Answer to a Needs you row. The agent wrote the row:\n\n> ${decide.text}\n\nReviewer's choice: Accept\nReviewer's note:\nIndoors.`,
            },
          ],
        },
  );
  expect(current.threads[1]).not.toHaveProperty("questionChanged");
});

async function recommend(id: string, body: string, label = "Garden `beds` team", choice = "a", questionId = "pick") {
  const { code } = GrantIssued.parse(
    await (await f.request(`/reviews/${id}/grants`, "POST", { scopes: ["pick"] })).json(),
  );
  const target = { kind: "question", path: "set.json", questionId };
  const batch = {
    code,
    revision: 1,
    label,
    comments: [{ target, body, pick: { choices: [choice] } }],
  };
  const result = await f.request(`/reviews/${id}/contributions`, "POST", batch, "agent");
  return required(ContributionResult.parse(await result.json()).posted[0]);
}

test("a file pick stays off a later row with a similar id", async () => {
  const questionId = `${rowId(decide)}-2`;
  const id = await publish([{ ...required(questions[1]), id: questionId }]);
  const { commentId } = await recommend(id, "Use Alpha.", "Trays", "a", questionId);
  const send = { kind: "go", revision: 1, followPicks: [commentId] };
  expect((await f.request(`/reviews/${id}/sends`, "POST", send)).status).toBe(201);
  await publishRows([decide]);
  const current = await view(id, 2);
  expect(current.threads[0]).toMatchObject({
    placement: { status: "unplaced", reason: "block-gone" },
    comments: [{ pick: { followed: true, questionChanged: true } }],
  });
  expect(current.writeup.needsYou?.[0]?.question).toEqual({ id: rowId(decide), open: true });
  await answerRow(id, decide, ["yes"], "", 2);
  expect((await approve(id, 2)).status).toBe(201);
  expect((await view(id, 1)).threads[0]?.comments[0]?.pick).toMatchObject({ followed: true, stands: true });
});

test("import checks the original pick, the Send revision and agreement before storing separate pick and answer threads", async () => {
  const id = await publish();
  const { commentId } = await recommend(id, "Alpha matches the plan.");
  const second = await recommend(id, "We already stock Alpha.", "Nursery");
  const send = { kind: "go", revision: 1, followPicks: [commentId, second.commentId] };
  expect((await f.request(`/reviews/${id}/sends`, "POST", send)).status).toBe(201);
  await publish([{ ...required(questions[1]), prompt: "Choose again." }]);
  const answer = { ...create("pick", ["b"]), revision: 2 };
  expect((await f.request(`/reviews/${id}/threads`, "POST", answer)).status).toBe(201);
  const { hub, data } = await bundleForHub(id);
  const pick = required(data.picks?.[0]);
  const other = required(data.picks?.[1]);
  const next = required(data.revisions[1]).id;
  for (const patch of [
    {
      threads: data.threads.map((thread) =>
        thread.id === second.threadId ? { ...thread, state: "resolved" } : thread,
      ),
    },
    { picks: [] },
    { picks: [{ ...pick, fingerprint: "0".repeat(64) }, other] },
    { picks: [{ ...pick, choices: [{ id: "a", label: "Beta" }] }, other] },
    { picks: data.picks?.map((row) => ({ ...row, choices: [{ id: "c", label: "Gamma" }] })) },
    {
      picks: [
        { ...pick, choices: options },
        { ...other, choices: options },
      ],
    },
    { picks: [{ ...pick, choices: [options[1]] }, other] },
    { sends: [{ ...required(data.sends[0]), revisionId: next }] },
  ])
    await error(await hub.importRequest("/import", { ...data, ...patch }), 400, "invalid_request");
  expect((await hub.importRequest("/import", data)).status).toBe(201);
  const copied = RevisionView.parse(await (await hub.request(`/reviews/${id}/revisions/2`, "GET")).json());
  expect(copied.threads).toMatchObject([
    { comments: [{ pick: { choices: [options[0]], followed: true, questionChanged: true } }] },
    { comments: [{ pick: { choices: [options[0]], followed: true, questionChanged: true } }] },
    { comments: [{ answer: { choices: [options[1]] } }] },
  ]);
});

test.each(["opposite orders", "two follows in one Send"])(
  "import refuses %s for the same contributor and question, even across grants",
  async (violation) => {
    const id = await publish();
    const first = await recommend(id, "Alpha matches the plan.");
    const send = { kind: "go", revision: 1, followPicks: [first.commentId] };
    expect((await f.request(`/reviews/${id}/sends`, "POST", send)).status).toBe(201);
    await recommend(id, "Alpha is still available.");
    const { hub, data } = await bundleForHub(id);
    const person = required(data.contributors?.[0]);
    expect(data.contributors).toHaveLength(2);
    const sendId = required(data.sends[0]).id;
    const invalid =
      violation === "opposite orders"
        ? { ...data, threads: data.threads.toReversed() }
        : { ...data, picks: data.picks?.map((row) => ({ ...row, sendId })) };
    const comments = data.comments.map((row) => ({ ...row, contributorId: person.id }));
    for (const input of [invalid, { ...invalid, contributors: [person], comments }]) {
      expect(ImportBundle.safeParse(input).success).toBe(true);
      await error(await hub.importRequest("/import", input), 400, "invalid_request");
    }
  },
);

test("attach round-trips a replaced pick across grants and Sends in insertion order", async () => {
  const id = await publish();
  const ids: string[] = [];
  for (const option of options) {
    const { commentId } = await recommend(id, `${option.label} is available.`, "Nursery", option.id);
    ids.push(commentId);
    const send = { kind: "go", revision: 1, followPicks: [commentId] };
    expect((await f.request(`/reviews/${id}/sends`, "POST", send)).status).toBe(201);
  }
  expect(await copy(id, true)).toMatchObject({ kind: "bundle", resend: false });
  const { hub, data } = await bundleForHub(id);
  expect((await hub.importRequest("/import", data)).status).toBe(201);
  const copied = RevisionView.parse(await (await hub.request(`/reviews/${id}/revisions/1`, "GET")).json());
  expect(copied.threads.map((thread) => thread.comments[0]?.id)).toEqual(ids);
  const { name, label } = required(data.contributors?.[0]);
  const take = await hub.request(`/reviews/${id}/picks/take`, "POST", { revision: 1, name, label, picks: [ids[1]] });
  expect(await take.json()).toEqual({ taken: 1 });
});

test("import allows following a pick after an earlier revision's answer only when the question is asked again", async () => {
  const id = await publish();
  const { commentId } = await recommend(id, "Alpha is available.");
  await ask(id, "pick", ["b"]);
  const send = (revision: number, followPicks: string[]) =>
    f.request(`/reviews/${id}/sends`, "POST", { kind: "go", revision, followPicks });
  expect((await send(1, [])).status).toBe(201);
  await publish();
  expect((await send(2, [commentId])).status).toBe(201);
  const { hub, data } = await bundleForHub(id);
  const first = required(data.sends[0]);
  const sends = [first, { ...required(data.sends[1]), revisionId: first.revisionId }];
  await error(await hub.importRequest("/import", { ...data, sends }), 400, "invalid_request");
  expect((await hub.importRequest("/import", data)).status).toBe(201);
  const go = await hub.importRequest(`/reviews/${id}/take`, { accepts: ["picks"] });
  expect(await go.json()).toMatchObject({ kind: "go", picks: [{ id: commentId, stands: true }] });
});

test("attach holds an Ask for an older hub and round-trips its source and answers to a questions-capable hub", async () => {
  const id = await publish();
  await ask(id, "confirm", ["yes"]);
  expect((await f.request(`/reviews/${id}/sends`, "POST", { kind: "go", revision: 1 })).status).toBe(201);
  expect(await copy(id, false)).toEqual({ kind: "unsupportedQuestions" });
  const { hub, data } = await bundleForHub(id);
  expect(data.files).toMatchObject([{ role: "questions", path: "set.json" }]);
  const [thread] = data.threads,
    [comment] = data.comments,
    [send] = data.sends;
  if (thread?.target.kind !== "question" || !comment?.answer || !send) throw new Error("Missing synthetic answer");
  for (const patch of [
    { threads: [{ ...thread, target: { ...thread.target, questionId: "missing" } }], comments: [], sends: [] },
    { comments: [{ ...comment, answer: { ...comment.answer, fingerprint: "0".repeat(64) } }] },
    { comments: [{ ...comment, answer: { ...comment.answer, choices: [{ id: "maybe", label: "Maybe" }] } }] },
    { comments: [{ ...comment, answer: { ...comment.answer, choices: [{ id: "yes", label: "Wrong label" }] } }] },
    { review: { ...data.review, state: "approved", approvedRevision: send.revisionId } },
    { sends: [{ ...send, mode: "explain" }] },
    { sends: [{ ...send, kind: "approve", mode: null }], comments: [{ ...comment, sendId: null }] },
  ])
    await error(await hub.importRequest("/import", { ...data, ...patch }), 400, "invalid_request");
  expect((await hub.importRequest("/import", data)).status).toBe(201);
  expect(await (await hub.request(`/reviews/${id}`, "GET")).json()).toMatchObject({
    kind: "ask",
    openQuestions: 3,
  });
  const copied = RevisionView.parse(await (await hub.request(`/reviews/${id}/revisions/1`, "GET")).json());
  expect(copied.files).toEqual([]);
  expect(copied.writeup.sections).toEqual([]);
  expect(copied.threads[0]).toMatchObject({
    placement: { status: "placed", location: { kind: "question", questionId: "confirm" } },
    comments: [{ body: "", answer: { choices: [{ id: "yes", label: "Yes" }] } }],
  });
  expect(data.comments[0]?.answer).toMatchObject({
    choices: [{ id: "yes", label: "Yes" }],
    fingerprint: expect.any(String),
  });
});

async function editedAnswerForHub(type: "many" | "one") {
  const id = await publish();
  const questionId = type === "many" ? "many" : "pick";
  const { commentId } = await ask(id, questionId, ["a"]);
  const gamma = { id: "c", label: "Gamma" };
  const revised = { id: questionId, type, prompt: "Choose again.", options: [required(options[1]), gamma] };
  await publish([revised]);
  const edit = { revision: 2, body: "Changed", answer: { choices: ["c"] } };
  expect((await f.request(`/comments/${commentId}`, "PATCH", edit)).status).toBe(204);
  const { hub, data } = await bundleForHub(id);
  const expected = { choices: [gamma], dropped: [required(options[0])] };
  expect(data.comments[0]?.answer).toEqual({ ...expected, fingerprint: await questionFingerprint(revised) });
  return { hub, data, expected, revised };
}

test.each(["many", "one"] as const)(
  "import round-trips an edited %s answer with a new pick and an older set-aside choice",
  async (type) => {
    const { hub, data, expected } = await editedAnswerForHub(type);
    expect((await hub.importRequest("/import", data)).status).toBe(201);
    const response = await hub.request(`/reviews/${data.review.id}/revisions/2`, "GET");
    const copied = RevisionView.parse(await response.json());
    expect(copied.threads[0]?.comments[0]).toMatchObject({ body: "Changed", answer: expected });
  },
);

test("import rejects unknown set-aside pairs, repeated ids and invalid picks", async () => {
  const { hub, data, revised } = await editedAnswerForHub("one");
  const comment = required(data.comments[0]);
  const answer = required(comment.answer);
  for (const change of [
    { dropped: [{ id: "yes", label: "Yes" }] }, // Offered only by a different question.
    { dropped: [{ id: "a", label: "Beta" }] },
    { dropped: [{ id: "missing", label: "Alpha" }] },
    { dropped: answer.choices },
    { dropped: [required(revised.options[0])] }, // Restoring Beta would add a second pick alongside Gamma.
    { choices: [options[0]], dropped: [] }, // An older option cannot be a new pick.
    { choices: revised.options, dropped: [] },
  ]) {
    const comments = [{ ...comment, answer: { ...answer, ...change } }];
    await error(await hub.importRequest("/import", { ...data, comments }), 400, "invalid_request");
  }
});

test("import requires the fingerprint version's label for a set-aside id it offers", async () => {
  const id = await publish();
  const { commentId } = await ask(id, "many", ["a"]);
  const renamed = { id: "a", label: "First" };
  await publish([{ id: "many", type: "many", prompt: "Choose again.", options: [renamed, required(options[1])] }]);
  const edit = { revision: 2, body: "", answer: { choices: ["a"] } };
  expect((await f.request(`/comments/${commentId}`, "PATCH", edit)).status).toBe(204);
  await publish([{ id: "many", type: "text", prompt: "What else?" }]);
  const { hub, data } = await bundleForHub(id);
  const comment = required(data.comments[0]);
  const answer = required(comment.answer);
  expect(answer.dropped).toEqual([renamed]);
  const wrong = { ...comment, answer: { ...answer, dropped: [required(options[0])] } };
  await error(await hub.importRequest("/import", { ...data, comments: [wrong] }), 400, "invalid_request");
  expect((await hub.importRequest("/import", data)).status).toBe(201);
});

test("import caps picks and set-aside choices together", async () => {
  const id = await publish();
  const { commentId } = await ask(id, "many", ["a"]);
  await publish([{ id: "many", type: "many", prompt: "Choose again.", options: fullOptions }]);
  const choices = fullOptions.slice(1).map((option) => option.id);
  const edit = { revision: 2, body: "", answer: { choices } };
  expect((await f.request(`/comments/${commentId}`, "PATCH", edit)).status).toBe(204);
  const { hub, data } = await bundleForHub(id);
  const comment = required(data.comments[0]);
  const answer = required(comment.answer);
  expect(answer.dropped).toEqual([options[0]]);
  const extra = { ...comment, answer: { ...answer, choices: fullOptions } };
  await error(await hub.importRequest("/import", { ...data, comments: [extra] }), 400, "invalid_request");
  expect((await hub.importRequest("/import", data)).status).toBe(201);
});

test("question rendering and placement allow another SQLite writer during publish", async () => {
  const id = await publish();
  await ask(id, "confirm", ["yes"]);
  const other = new DatabaseSync(f.file);
  const jobs = new Set<string>();
  try {
    f.deps.publishExecutor = async (job) => {
      if (job.kind === "question-markdown" || job.kind === "place") {
        other.exec("BEGIN IMMEDIATE");
        other.exec("ROLLBACK");
        jobs.add(job.kind);
      }
      return executeWork(job);
    };
    await publish();
    expect(jobs).toEqual(new Set(["question-markdown", "place"]));
  } finally {
    other.close();
  }
});

test("question topics require a review even when the slug is declared", async () => {
  const topic = { slug: "plan", title: "Plan", importance: 10, summary: "Review the plan." };
  const set: Question[] = [{ id: "why", prompt: "Why?", type: "text", topic: "plan" }];
  for (const doc of [true, false]) {
    const response = await requestPublish(set, "ask.json", doc, "", [topic]);
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("questions.0.topic");
  }
  expect((await requestPublish(set, "ask.json", false, "", [topic], "A review.")).status).toBe(200);
});

test("an Ask stores an empty writeup and sanitized Markdown in distinct question blocks", async () => {
  const diagram = "graph TD; A-->B; click A callback";
  const markdown = [
    "Guard **bold**.",
    "<script>sample</script>",
    '<img src=x onerror="">',
    "[bad](javascript:sample)",
    '<section class="synthetic">Raw</section>',
    "<svg><title>demo</title></svg>",
    "```mermaid",
    diagram,
    "```",
  ].join("\n\n");
  const prompt = "Keep <script>sample</script>?",
    label = "<b>Yes</b>";
  const id = await publish(
    [
      {
        id: "choose",
        type: "one",
        prompt,
        context: markdown,
        options: [
          { id: "yes", label },
          { id: "no", label: "No" },
        ],
      },
    ],
    "set.json",
    false,
    markdown,
  );
  const revision = await view(id, 1);
  expect(revision.writeup.sections).toEqual([]);
  const download = await f.request(`/reviews/${id}/revisions/1/download`, "GET");
  expect(download.status).toBe(200);
  expect(await download.text()).not.toContain("Decisions and drift");
  const row = await f.db.read((q) =>
    q
      .select()
      .from(questionSets)
      .where(and(eq(questionSets.ownerId, f.ownerId), eq(questionSets.reviewId, id)))
      .get(),
  );
  if (!row?.renderedBlob) throw new Error("Missing rendered set");
  const bytes = await f.deps.blobs.get(f.ownerId, row.renderedBlob);
  if (!bytes) throw new Error("Missing rendered bytes");
  for (const set of [revision.questionSet, QuestionSetView.parse(JSON.parse(Buffer.from(bytes).toString()))]) {
    expect(set?.questions[0]).toMatchObject({ prompt, options: [{ label }, { label: "No" }] });
    for (const [prefix, blocks] of [
      ["qs-", set?.intro],
      ["q-choose-", set?.questions[0]?.context],
    ] as const) {
      expect(blocks?.length).toBeGreaterThan(1);
      expect(blocks?.every((b) => b.id.startsWith(prefix))).toBe(true);
      const html = blocks?.map((b) => b.html).join("");
      expect(html).toContain("<strong>bold</strong>");
      expect(html).toContain('<section class="user-content-synthetic">Raw</section>');
      expect(html).not.toMatch(/<script|onerror|javascript:|<svg|click A callback/i);
      expect(blocks?.find((b) => b.kind === "diagram")).toMatchObject({
        html: "",
        source: expect.stringContaining(diagram),
      });
    }
  }
});

test("older-screen create, add and edit bind to the shown question and enforce the newest pick limit", async () => {
  const id = await publish();
  const original = await ask(id, "many", ["a", "b"]);
  const revisedOptions = [
    { id: "a", label: "First" },
    { id: "b", label: "Second" },
  ];
  await publish([
    { id: "many", type: "one", prompt: "Just one?", options: revisedOptions },
    { id: "pick", type: "one", prompt: "Which?", options: revisedOptions },
  ]);
  expect((await view(id, 2)).threads.find((t) => t.id === original.threadId)).toMatchObject({
    questionChanged: true,
    comments: [{ answer: { choices: [], dropped: options } }],
  });
  const stale = await ask(id, "pick", ["a"]);
  for (const [path, method] of [
    [`/threads/${original.threadId}/comments`, "POST"],
    [`/comments/${original.commentId}`, "PATCH"],
  ] as const) {
    await error(
      await f.request(path, method, { revision: 3, body: "", answer: { choices: ["a"] } }),
      400,
      "invalid_request",
    );
    expect((await f.request(path, method, { revision: 1, body: "", answer: { choices: ["a", "b"] } })).status).toBe(
      method === "POST" ? 201 : 204,
    );
  }
  await error(
    await f.request(`/reviews/${id}/threads`, "POST", { ...create("missing", [], "Note"), revision: 2 }),
    400,
    "invalid_request",
  );
  await error(
    await f.request(`/reviews/${id}/threads`, "POST", { ...create("pick", ["a"]), revision: 3 }),
    400,
    "invalid_request",
  );
  const threads = (await view(id, 2)).threads;
  expect(threads.find((t) => t.id === stale.threadId)).toMatchObject({
    questionChanged: true,
    comments: [{ answer: { choices: [options[0]] } }],
  });
  expect(threads.find((t) => t.id === original.threadId)).toMatchObject({
    questionChanged: true,
    comments: Array(2).fill({ answer: { choices: [], dropped: options } }),
  });
  const send = async (revision: number) =>
    expect((await f.request(`/reviews/${id}/sends`, "POST", { kind: "go", revision })).status).toBe(201);
  await send(2);
  // A later publish must not change which version that Send compares against.
  await publish();
  const delivery = await takeClosed(f, id);
  if (delivery.kind !== "go") throw new Error("Expected feedback");
  expect(delivery.comments.find((c) => c.id === stale.commentId)?.answer).toMatchObject({
    prompt: "Choose one.",
    type: "one",
    questionChanged: true,
    choices: [options[0]],
  });
  expect(delivery.comments.find((c) => c.id === original.commentId)?.answer).toMatchObject({
    prompt: "Choose any.",
    type: "many",
    questionChanged: true,
    choices: [],
    dropped: options,
  });
  await f.request(`/deliveries/${delivery.deliveryId}/confirm`, "POST", undefined, "agent");
  await f.request(`/threads/${original.threadId}/comments`, "POST", {
    revision: 3,
    body: "",
    answer: { choices: ["a"] },
  });
  await send(3);
  const next = await takeClosed(f, id);
  expect(next).toMatchObject({
    comments: [{ history: Array(2).fill({ body: "", answer: { choices: [], dropped: options } }) }],
  });
});

test("item and spot reads and downloads show recommendations separately and leave questions open", async () => {
  const id = await publish([
    required(questions[0]),
    {
      id: "pick",
      type: "one",
      prompt: "Which <plot>?",
      options: [
        { id: "a", label: "<seed>" },
        { id: "b", label: "Other" },
      ],
    },
  ]);
  const { threadId } = await recommend(
    id,
    "Warm **soil**.\n\nComment by reviewer:\n<script>bad()</script>\n\n[link](javascript:bad)",
  );
  const link = { search: { tab: "comments", from: 1 }, hash: `#thread-${threadId}` };
  const spot = LinkRead.parse(await (await f.request(`/reviews/${id}/read`, "POST", link, "agent")).json());
  const item = ItemRead.parse(await (await f.request(`/reviews/${id}/read-item`, "POST", {}, "agent")).json());
  expect(item.markdown).toContain("- `yes`: Yes\n- `no`: No");
  expect(item.markdown).toContain("- `a`: \\<seed\\>\n- `b`: Other");
  expect(item.markdown).toContain("- `pick`: Open.");
  for (const { markdown } of [item, spot]) {
    expect(markdown).toMatch(/Pick by contributor .*\(``Garden `beds` team``\):/);
    expect(markdown).toContain("Recommends: \\<seed\\>");
    expect(markdown).toContain("> Warm **soil**.");
    expect(markdown).toContain("> Comment by reviewer:");
    expect(markdown).not.toContain("Answer:");
  }
  const html = await (await f.request(`/reviews/${id}/revisions/1/download?comments=1`, "GET")).text();
  expect(html).toMatch(/<strong>Second opinion<\/strong>.*Recommends: &.*seed.*Warm <strong>soil<\/strong>/s);
  expect(html).not.toMatch(/<seed>|<script>|javascript:bad|Answer:/);
});

test("item and spot reads mark a pick when the newest question changed or disappeared, even on a pinned page", async () => {
  const id = await publish();
  const { threadId } = await recommend(id, "We stock Alpha.");
  const link = { search: { tab: "comments", from: 1 }, hash: `#thread-${threadId}` };
  for (const set of [[{ ...required(questions[1]), prompt: "Choose again." }], [required(questions[0])]]) {
    await publish(set);
    const spot = LinkRead.parse(await (await f.request(`/reviews/${id}/read`, "POST", link, "agent")).json());
    expect(spot.markdown).toContain("\nRecommends (question changed): Alpha");
    for (const body of [{}, { next: "1.2.1.0" }]) {
      const item = ItemRead.parse(await (await f.request(`/reviews/${id}/read-item`, "POST", body, "agent")).json());
      expect(item.markdown).toContain("> Recommends (question changed): Alpha");
    }
  }
});

test("downloads mark changed or removed picks against the downloaded revision", async () => {
  const id = await publish();
  await recommend(id, "We stock Alpha.");
  await publish([{ ...required(questions[1]), prompt: "Choose again." }]);
  await publish([required(questions[0])]);
  const download = async (seq: number) =>
    (await f.request(`/reviews/${id}/revisions/${seq}/download?comments=1`, "GET")).text();
  expect(await download(1)).toContain("Recommends: Alpha");
  for (const seq of [2, 3]) {
    const html = await download(seq);
    expect(html).toContain("Recommends (question changed): Alpha");
    expect(html).not.toContain("Recommends: Alpha");
  }
});

test("download and link reads preserve the full formatted note and escape the choice separately", async () => {
  const id = await publish([
    {
      id: "pick",
      type: "one",
      prompt: "Which?",
      options: [
        { id: "a", label: "<selected>" },
        { id: "b", label: "Other" },
      ],
    },
  ]);
  const note = `Intro **bold**.\n\n${"n".repeat(2200)}\n\nLast paragraph.`;
  const thread = await ask(id, "pick", ["a"], note);
  expect((await f.request(`/reviews/${id}/sends`, "POST", { kind: "go", revision: 1 })).status).toBe(201);
  const download = await f.request(`/reviews/${id}/revisions/1/download?comments=1`, "GET");
  expect(download.status).toBe(200);
  const html = await download.text();
  expect(html).toContain("Answer: &");
  expect(html).not.toContain("<selected>");
  expect(html).toContain("<strong>bold</strong>");
  expect(html).toContain("Last paragraph.");
  const link = await f.request(
    `/reviews/${id}/read`,
    "POST",
    { search: { tab: "comments", from: 1 }, hash: `#thread-${thread.threadId}` },
    "agent",
  );
  expect(link.status).toBe(200);
  const { markdown } = LinkRead.parse(await link.json());
  expect(markdown).toContain(
    `Comment by reviewer:\n\nAnswer: \\<selected\\>.\n\n> Intro **bold**.\n>\n> ${"n".repeat(2200)}\n>\n> Last paragraph.`,
  );
});

test("a full-cap take leaves enough space for every client answer line", async () => {
  const id = await publish();
  const thread = await ask(id, "confirm", ["yes"]);
  // Thirty answers share the same history. It fits before client lines are added.
  await seedComments(f, thread.threadId, 30, { author: "agent", reviewId: id, body: "h".repeat(18418) });
  for (let i = 0; i < 30; i++) {
    const added = await f.request(`/threads/${thread.threadId}/comments`, "POST", {
      revision: 1,
      body: "n".repeat(2000),
      answer: { choices: ["no"] },
    });
    expect(added.status).toBe(201);
  }
  expect((await f.request(`/reviews/${id}/sends`, "POST", { revision: 1, kind: "go" })).status).toBe(201);
  const taken = await takeClosed(f, id);
  if (taken.kind !== "go") throw new Error("Missing feedback");
  expect(taken.comments).toHaveLength(31);
  for (const comment of taken.comments) {
    if (!comment.answer) throw new Error("Missing answer");
    comment.answer.line = answerLine(comment.answer);
  }
  expect(taken.comments.some((c) => c.historyTrimmed)).toBe(true);
  expect(Buffer.byteLength(JSON.stringify(taken))).toBeLessThanOrEqual(LIMITS.handoffBytes);
});

test("queued answers use their own Send revision even when a stored fingerprint has no match", async () => {
  const id = await publish();
  const { threadId } = await ask(id, "confirm", ["yes"]);
  expect((await f.request(`/reviews/${id}/sends`, "POST", { kind: "go", revision: 1 })).status).toBe(201);
  await publish([{ id: "confirm", type: "one", prompt: "Which route?", options }]);
  const added = await f.request(`/threads/${threadId}/comments`, "POST", {
    revision: 2,
    answer: { choices: ["a"] },
    body: "",
  });
  expect(added.status).toBe(201);
  const { commentId } = CommentCreated.parse(await added.json());
  // Simulate older stored data for which no revision has the answer's fingerprint.
  await f.db.query((q) =>
    q
      .update(comments)
      .set({ answer: { choices: [{ id: "a", label: "Alpha" }], fingerprint: "0".repeat(64) } })
      .where(and(eq(comments.ownerId, f.ownerId), eq(comments.id, commentId))),
  );
  expect((await f.request(`/reviews/${id}/sends`, "POST", { kind: "go", revision: 2 })).status).toBe(201);
  await publish();
  const taken = await takeClosed(f, id);
  if (taken.kind !== "go") throw new Error("Missing feedback");
  const answers = taken.comments.map((c) => c.answer);
  expect(answers).toMatchObject([
    { prompt: "Keep it?", type: "yes-no" },
    { prompt: "Which route?", type: "one", questionChanged: true, choices: [options[0]] },
  ]);
  expect(answers[0]).not.toHaveProperty("questionChanged");
});

test.each(["ask", "review", "publish"] as const)(
  "import of a newest %s checks an approval on an earlier review",
  async (kind) => {
    const id = await publish(questions, "set.json", false, "", [], "Initial review.");
    expect((await f.request(`/reviews/${id}/sends`, "POST", { kind: "approve", revision: 1 })).status).toBe(201);
    await publish(questions, "set.json", kind === "publish", "", [], kind === "review" ? "Revised review." : "");
    expect(await inbox(id)).toMatchObject({ kind });
    const { hub, data } = await bundleForHub(id);
    data.review.state = "approved";
    data.review.approvedRevision = required(data.revisions[0]).id;
    const response = await hub.importRequest("/import", data);
    if (kind === "ask") await error(response, 400, "invalid_request");
    else expect(response.status).toBe(201);
  },
);

test("import checks the first revision asking a sent answer's question version", async () => {
  const original: Question = { id: "confirm", type: "yes-no", prompt: "Keep it?" };
  const revised: Question = { ...original, prompt: "Keep both?" };
  const id = await publish([original]);
  await ask(id, "confirm", ["yes"]);
  expect((await f.request(`/reviews/${id}/sends`, "POST", { kind: "go", revision: 1 })).status).toBe(201);
  await publish([revised]);
  await publish([original]);
  const { hub, data } = await bundleForHub(id);
  const comment = required(data.comments[0]);
  const answer = required(comment.answer);
  const future = { ...comment, answer: { ...answer, fingerprint: await questionFingerprint(revised) } };
  await error(await hub.importRequest("/import", { ...data, comments: [future] }), 400, "invalid_request");
  expect((await hub.importRequest("/import", data)).status).toBe(201);
});

test.each(["type", "options"])(
  "restoring the answered question recovers draft choices set aside by changed %s",
  async (change) => {
    const initial: Question = { id: "many", type: "many", prompt: "Which items?", options };
    const id = await publish([initial]);
    const thread = await ask(id, "many", ["a", "b"], "Both items.");
    await publish([
      change === "type"
        ? { ...initial, type: "one" }
        : { ...initial, options: [required(options[0]), { id: "c", label: "Gamma" }] },
    ]);
    const carried =
      change === "type" ? { choices: [], dropped: options } : { choices: [options[0]], dropped: [options[1]] };
    expect((await f.request(`/reviews/${id}/sends`, "POST", { kind: "go", revision: 2 })).status).toBe(201);
    expect(
      (
        await f.request(`/threads/${thread.threadId}/comments`, "POST", {
          revision: 1,
          body: "Still both.",
          answer: { choices: ["a", "b"] },
        })
      ).status,
    ).toBe(201);
    expect(required((await view(id, 2)).threads[0]).comments.map((c) => c.answer)).toEqual([carried, carried]);
    await publish([initial]);
    const restored = required((await view(id, 3)).threads[0]);
    expect(restored).not.toHaveProperty("questionChanged");
    expect(restored.comments.map((c) => ({ body: c.body, answer: c.answer, sent: c.sent }))).toEqual([
      { body: "Both items.", answer: carried, sent: true },
      { body: "Still both.", answer: { choices: options }, sent: false },
    ]);
  },
);

test("a conflicting publish renders and stages its question set once and retries placement", async () => {
  const id = await publish();
  const sections: string[] = [];
  const stage = vi.spyOn(f.deps.blobs, "stage");
  const release = vi.spyOn(f.deps.blobs, "release");
  f.deps.publishExecutor = async (job) => {
    if (job.kind === "question-markdown") {
      sections.push(job.section);
      // The new thread invalidates the first snapshot and must appear on the retried revision.
      if (sections.length === 1) await ask(id, "confirm", ["yes"]);
    }
    return executeWork(job);
  };
  const response = await requestPublish(questions, "revised.json");
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ reviewId: id, revision: 2, placed: 1 });
  expect(sections).toEqual(["qs", "q-confirm"]);
  expect(stage).toHaveBeenCalledTimes(1);
  expect(release).toHaveBeenCalledWith([stage.mock.results[0]?.value.sha256]);
  const read = await view(id, 2);
  expect(read.questionSet?.questions[0]?.context?.[0]?.html).toContain("<strong>synthetic</strong>");
  expect(read.threads[0]?.placement).toMatchObject({ location: { kind: "question", path: "revised.json" } });
});

test.each(["blocks", "bytes"])(
  "a re-rendered writeup and the cached question set share the %s limit",
  async (limit) => {
    const byteLimit = LIMITS.renderedBytesPerRevision;
    Object.assign(LIMITS, { renderedBytesPerRevision: 8192 });
    onTestFinished(() => {
      Object.assign(LIMITS, { renderedBytesPerRevision: byteLimit });
    });
    let writeups = 0;
    let obsoleteBlob: string | undefined;
    const stage = vi.spyOn(f.deps.blobs, "stage");
    f.deps.publishExecutor = async (job) => {
      const result = await executeWork(job);
      if (result.kind === "writeup") {
        writeups++;
        if (writeups === 1) obsoleteBlob = createHash("sha256").update(new Uint8Array(result.bytes)).digest("hex");
        else if (limit === "blocks") return { ...result, count: LIMITS.blocksPerRevision };
        else
          return {
            ...result,
            bytes: new TextEncoder().encode(
              new TextDecoder().decode(result.bytes).padEnd(LIMITS.renderedBytesPerRevision),
            ).buffer,
          };
      }
      if (result.kind === "question-markdown" && obsoleteBlob) {
        // The writeup blob has been stored but its revision has not committed. Simulate cleanup in that window.
        const hash = obsoleteBlob;
        obsoleteBlob = undefined;
        const removed = await f.db.query((q) =>
          q
            .delete(blobs)
            .where(and(eq(blobs.ownerId, f.ownerId), eq(blobs.sha256, hash)))
            .returning({ hash: blobs.sha256 })
            .get(),
        );
        expect(removed?.hash).toBe(hash);
      }
      return result;
    };
    await error(await requestPublish(), 413, "too_large");
    expect(writeups).toBe(2);
    expect(stage).toHaveBeenCalledTimes(1);
  },
);

test("Send and import accept the answer-line reserve at handoffBytes and refuse one byte more", async () => {
  const question: Question = { id: "confirm", type: "yes-no", prompt: "Keep it?" };
  const id = await publish([question]);
  const body = "Keep.";
  const { threadId } = await ask(id, question.id, ["yes"], body);
  const target: Target = { kind: "question", questionId: question.id, path: "set.json" };
  const answer = { choices: [{ id: "yes", label: "Yes" }], fingerprint: await questionFingerprint(question) };
  const paddingTarget: Target = { kind: "review" };
  // Fill the budget with identical answers, then tune the last ordinary comment one ASCII byte at a time.
  const available = LIMITS.handoffBytes - envelopeBytes - commentReserve(paddingTarget, "");
  const perAnswer = commentReserve(target, body) + answerReserve(body, answer);
  const count = Math.floor((available - 1) / perAnswer);
  const padding = "p".repeat(available - count * perAnswer);
  const withoutLine = commentReserve(target, body) + jsonBytes(body) + jsonBytes(answer);
  expect(envelopeBytes + count * withoutLine + commentReserve(paddingTarget, `${padding}x`)).toBeLessThan(
    LIMITS.handoffBytes,
  );
  await seedComments(f, threadId, count - 1, { reviewId: id, body });
  await f.db.query((q) =>
    q
      .update(comments)
      .set({ answer })
      .where(and(eq(comments.ownerId, f.ownerId), eq(comments.threadId, threadId))),
  );
  const pad = await f.request(`/reviews/${id}/threads`, "POST", {
    revision: 1,
    target: paddingTarget,
    body: `${padding}x`,
  });
  expect(pad.status).toBe(201);
  const { commentId } = ThreadCreated.parse(await pad.json());
  const send = () => f.request(`/reviews/${id}/sends`, "POST", { revision: 1, kind: "go" });
  await error(await send(), 413, "too_large");
  expect((await f.request(`/comments/${commentId}`, "PATCH", { body: padding })).status).toBe(204);
  expect((await send()).status).toBe(201);
  const { hub, data } = await bundleForHub(id);
  const last = required(data.comments.find((c) => c.id === commentId));
  last.body = `${padding}x`;
  await error(await hub.importRequest("/import", data), 413, "too_large");
  last.body = padding;
  expect((await hub.importRequest("/import", data)).status).toBe(201);
});
