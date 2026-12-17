import { InboxList, PublishResponse, type Question, RevisionView, ThreadCreated } from "@recense/contract";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, test } from "vitest";
import { snapshot } from "../../cli/attach/bundle.ts";
import { questionSets } from "../../db/schema.ts";
import { takeClosed } from "../mailbox/lifecycle-support.ts";
import { error, mailboxFixture } from "../mailbox/test-support.ts";
import { importFixture } from "./import-test-support.ts";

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
const questions: Question[] = [
  { id: "confirm", type: "yes-no", prompt: "Keep it?", context: "A **synthetic** detail." },
  { id: "pick", type: "one", prompt: "Choose one.", options },
  { id: "many", type: "many", prompt: "Choose any.", options },
  { id: "note", type: "text", prompt: "What else?" },
];
async function publish(set = questions, path = "set.json", doc = false) {
  const hash = await f.deps.blobs.put(
    f.ownerId,
    Buffer.from(JSON.stringify({ version: 1, intro: "A *short* introduction.", questions: set })),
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
  const response = await f.request(
    "/publish",
    "POST",
    {
      reviewKey: "d".repeat(64),
      repo: null,
      branch: null,
      title: "Design questions",
      head: null,
      base: null,
      writeup: { overview: "", tldr: "", decisions: null, topics: {} },
      topics: [],
      files,
    },
    "agent",
  );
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
    (await f.request(`/threads/${first.threadId}/comments`, "POST", { body: "", answer: { choices: ["no"] } })).status,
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
    (await f.request(`/threads/${thread.threadId}/comments`, "POST", { body, answer: { choices: [] } })).status,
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
    const payload = { body: "", answer: { choices: ["no"] } };
    await error(await f.request(path, method, payload, "agent"), 403, "forbidden");
    await error(await f.request(path, method, payload, "foreign"), 404, "not_found");
    await error(await f.request(path, method, { body: "Just text." }), 400, "invalid_request");
  }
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
    await f.request(`/comments/${note.commentId}`, "PATCH", { body: "", answer: { choices: ["a"] } }),
    400,
    "invalid_request",
  );
  expect((await f.request(`/reviews/${id}/sends`, "POST", { kind: "go", revision: 2 })).status).toBe(201);
  expect(await takeClosed(f, id)).toMatchObject({
    comments: [
      { answer: { prompt: "Choose again.", note: "Keep my note.", choices: [], dropped: [options[0]] } },
      { answer: { prompt: "What else?", type: "text", note: "Remember this." } },
    ],
  });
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
test("attach holds an Ask for an older hub and round-trips its source and answers to a questions-capable hub", async () => {
  const id = await publish();
  await ask(id, "confirm", ["yes"]);
  const copy = (supported: boolean) =>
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
      ),
    );
  expect(await copy(false)).toEqual({ kind: "unsupportedQuestions" });
  const result = await copy(true);
  expect(result.kind).toBe("bundle");
  if (result.kind === "bundle") {
    expect(result.bundle.files).toMatchObject([{ role: "questions", path: "set.json" }]);
    const hub = await importFixture();
    try {
      const data = result.bundle;
      data.review.originInstanceId = hub.origin;
      for (const sha of new Set([
        ...data.files.map((row) => row.newBlob),
        ...data.writeups.flatMap((row) => [row.sourceBlob, row.renderedBlob]),
      ])) {
        if (!sha) continue;
        const bytes = await f.deps.blobs.get(f.ownerId, sha);
        if (!bytes) throw new Error("Missing export blob");
        await hub.deps.blobs.put(hub.ownerId, bytes, "application/json", sha);
      }
      expect((await hub.importRequest("/import", data)).status).toBe(201);
      expect(await (await hub.request(`/reviews/${id}`, "GET")).json()).toMatchObject({
        kind: "ask",
        openQuestions: 3,
      });
      const copied = RevisionView.parse(await (await hub.request(`/reviews/${id}/revisions/1`, "GET")).json());
      expect(copied.files).toEqual([]);
      expect(copied.threads[0]).toMatchObject({
        placement: { status: "placed", location: { kind: "question", questionId: "confirm" } },
        comments: [{ body: "", answer: { choices: [{ id: "yes", label: "Yes" }] } }],
      });
    } finally {
      await hub.cleanup();
    }
    expect(result.bundle.comments[0]?.answer).toMatchObject({
      choices: [{ id: "yes", label: "Yes" }],
      fingerprint: expect.any(String),
    });
  }
});
