import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  answerLine,
  CommentCreated,
  ContributionResult,
  GrantIssued,
  ImportBundle,
  InboxList,
  ItemRead,
  LIMITS,
  LinkRead,
  PublishResponse,
  type Question,
  QuestionSetView,
  questionFingerprint,
  RevisionView,
  type Target,
  ThreadCreated,
  type TopicMeta,
} from "@recense/contract";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { snapshot } from "../../cli/attach/bundle.ts";
import { blobs, comments, questionSets } from "../../db/schema.ts";
import { takeClosed } from "../mailbox/lifecycle-support.ts";
import { answerReserve, commentReserve, envelopeBytes, jsonBytes } from "../mailbox/payload.ts";
import { error, mailboxFixture, seedComments } from "../mailbox/test-support.ts";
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
      writeup: { overview, tldr: "", decisions: null, topics: {} },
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
  expect(read.threads.find((t) => t.id === note.threadId)).toMatchObject({
    placement: { status: "unplaced", reason: "block-gone" },
  });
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
const copy = (id: string, supported: boolean) =>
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
    ),
  );

async function bundleForHub(id: string) {
  const result = await copy(id, true);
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

async function recommend(id: string, body: string, label = "Garden `beds` team", choice = "a") {
  const { code } = GrantIssued.parse(
    await (await f.request(`/reviews/${id}/grants`, "POST", { scopes: ["pick"] })).json(),
  );
  const target = { kind: "question", path: "set.json", questionId: "pick" };
  const batch = {
    code,
    revision: 1,
    label,
    comments: [{ target, body, pick: { choices: [choice] } }],
  };
  const result = await f.request(`/reviews/${id}/contributions`, "POST", batch, "agent");
  return required(ContributionResult.parse(await result.json()).posted[0]);
}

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
