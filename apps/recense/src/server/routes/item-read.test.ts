import { randomUUID } from "node:crypto";
import {
  ITEM_READ_FEATURE,
  ITEM_READ_PAGE_BYTES,
  ItemRead,
  type ItemReadRequest,
  LINK_READ_RUN_MS,
  LinkRead,
  type PublishFile,
  PublishResponse,
  parseItemReadCursor,
  RevisionView,
  ThreadCreated,
} from "@recense/contract";
import {
  ITEM_DIFF,
  ITEM_DOCS,
  ITEM_TOPICS,
  itemDiff,
  itemHeader,
  itemHtmlDoc,
  itemMarkdownDoc,
  itemSourceDoc,
  itemTopic,
  itemUnits,
  itemWriteup,
} from "@recense/core";
import { and, eq } from "drizzle-orm";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { deliveries, placements, viewedFiles, viewedTopics } from "../../db/schema.ts";
import { createToken } from "../auth/tokens.ts";
import { error, mailboxFixture, seedComments } from "../mailbox/test-support.ts";
import { executeWork } from "../publish/work.ts";

let f: Awaited<ReturnType<typeof mailboxFixture>>;
beforeEach(async () => {
  f = await mailboxFixture();
  onTestFinished(() => f.cleanup());
});

const topic = { slug: "soil", title: "Soil", summary: "Check moisture.", importance: 10 };
const old = "seed\ndry\n";
const next = "seed\nwet\n";
const html = "<p>Use <em>water</em>.</p>";
const diff = { path: "care.txt", oldPath: null, flag: null, topic: topic.slug, status: "modified" } as const;

const blob = (value: string) => f.deps.blobs.put(f.ownerId, Buffer.from(value), "text/plain");

async function publish(
  kind: "review" | "publish" | "ask",
  text = "Plant seeds.",
  {
    title = "Garden",
    extra = [],
    overview = "A small garden.",
    questionCount = 1,
  }: {
    title?: string;
    extra?: PublishFile[];
    overview?: string;
    questionCount?: number;
  } = {},
) {
  const file = { oldPath: null, oldBlob: null, flag: null };
  const doc = { ...file, role: "doc" };
  const files =
    kind === "ask"
      ? [
          {
            ...file,
            role: "questions",
            path: "ask.json",
            newBlob: await blob(
              JSON.stringify({
                version: 1,
                intro: "Garden plan",
                questions: Array.from({ length: questionCount }, (_, index) => ({
                  id: index === 0 ? "plant" : `plot-${index}`,
                  prompt: "Plant today?",
                  type: "yes-no",
                  ...(index === 0 && { context: text }),
                })),
              }),
            ),
          },
        ]
      : [{ ...doc, path: "notes.md", newBlob: await blob(`# Notes\n\n${text}`) }];
  const review = kind === "review";
  const response = await f.request(
    "/publish",
    "POST",
    {
      reviewKey: "c".repeat(64),
      repo: null,
      base: null,
      branch: null,
      head: null,
      title,
      topics: review ? [topic] : [],
      writeup: { overview: review ? overview : "", tldr: "", decisions: null, topics: {} },
      files: review
        ? [
            ...files,
            { ...doc, path: "page.html", assets: [], newBlob: await blob(html) },
            { ...doc, path: "weather.txt", newBlob: await blob("sunny\nrainy\n") },
            { ...diff, role: "diff", oldBlob: await blob(old), newBlob: await blob(next) },
            ...extra,
          ]
        : files,
    },
    "agent",
  );
  expect(response.status).toBe(200);
  return PublishResponse.parse(await response.json()).reviewId;
}

const path = (id: string) => `/reviews/${id}/read-item`;
const read = (id: string, request: ItemReadRequest = {}) => f.request(path(id), "POST", request, "agent");
async function item(id: string, request?: ItemReadRequest) {
  const response = await read(id, request);
  expect(response.status).toBe(200);
  return ItemRead.parse(await response.json());
}

test("a pub includes every doc block and can be read from another instance of the same owner", async () => {
  const id = await publish("publish");
  const page = await item(id);
  expect(page).toMatchObject({
    reviewId: id,
    title: "Garden",
    kind: "publish",
    spot: "item",
    page: 1,
    revision: 1,
    latestRevision: 1,
  });
  expect(page.next).toBeUndefined();
  expect(page.markdown).toContain("Kind: Pub. Revision 1 of 1.");
  expect(page.markdown).not.toMatch(/## (Writeup|Topics|Diff|Questions|Threads)/);
  expect(page.markdown).toMatch(
    /\[block doc-[0-9a-f]{8}-[0-9a-f]{8}\]\n# Notes\n\n\[block doc-[0-9a-f]{8}-[0-9a-f]{8}\]\nPlant seeds\.$/,
  );
  const remote = await f.request(path(id), "POST", {}, "otherAgent");
  expect(await remote.json()).toEqual(page);
  const capabilities = await f.request("/capabilities", "GET");
  expect(await capabilities.json()).toMatchObject({ features: expect.arrayContaining([ITEM_READ_FEATURE]) });
});

test("review pages reassemble the full Markdown and early pages skip later blobs and worker jobs", async () => {
  const text = `${"rain ".repeat(3000)}sun\n\n${"wind ".repeat(3000)}sun`;
  const id = await publish("review", text);
  const view = RevisionView.parse(await (await f.request(`/reviews/${id}/revisions/1`, "GET")).json());
  const doc = view.docs.find((doc) => doc.kind === "markdown");
  const source = view.docs.find((doc) => doc.kind === "source");
  if (!doc || !source) throw new Error("Missing test docs");
  const get = vi.spyOn(f.deps.blobs, "get");
  const run = vi.fn(executeWork);
  f.deps.publishExecutor = run;
  const first = await item(id);
  expect(first.next).toEqual(expect.any(String));
  expect(get).toHaveBeenCalledTimes(2);
  expect(run.mock.calls.map(([work]) => work.kind)).toEqual(["item-writeup", "item-doc"]);
  let current = first;
  let markdown = current.markdown;
  while (current.next) {
    const previous = current.page;
    current = await item(id, { next: current.next });
    expect(current.page).toBe(previous + 1);
    markdown += `\n\n${current.markdown}`;
  }
  expect(markdown).toEqual(
    [
      itemHeader(first),
      ...itemWriteup(view.writeup, 1),
      ITEM_TOPICS,
      itemTopic(topic, [diff.path]),
      ITEM_DOCS,
      ...itemMarkdownDoc(doc.path, doc.blocks),
      ...itemHtmlDoc("page.html", html),
      ...itemSourceDoc(source.path, source),
      ITEM_DIFF,
      ...itemDiff(diff, old, next),
    ].join("\n\n"),
  );
  expect(markdown).toContain("A small garden.");
  expect(markdown).toContain('Topic: `soil`. Files: "care.txt".');
  expect(markdown).toContain("wind wind ");
  expect(markdown).toContain("2 | rainy");
  expect(markdown).toContain("@@ old 1 new 1 @@\n  1 1 | seed\n- 2   | dry\n+   2 | wet");
});

test("the address bar revision is context and the cursor pins older content and kind", async () => {
  const id = await publish("publish", "Plant seeds.".repeat(3000));
  const first = await item(id);
  expect(first.next).toBeDefined();
  expect(await publish("review", "New plan.")).toBe(id);
  const newest = await item(id, { linkedRevision: 1 });
  expect(newest).toMatchObject({ kind: "review", linkedRevision: 1, revision: 2, latestRevision: 2 });
  expect(newest.note).toBeUndefined();
  expect(newest.markdown).toContain("New plan.");
  const pinned = await item(id, { next: first.next });
  expect(pinned).toMatchObject({
    kind: "publish",
    revision: 1,
    latestRevision: 2,
    note: "Revision 2 is newer than revision 1 shown here.",
  });
  expect(pinned.markdown).not.toContain("Kind:");
  expect(pinned.markdown).toContain("Plant seeds.");
  expect(pinned.markdown).not.toContain("New plan.");
  await error(await read(id, { next: "3.2.1.0" }), 404, "not_found");
  await error(await read(id, { linkedRevision: 3 }), 404, "not_found");
  await f.revision(3);
  await error(await read(f.reviewId, { next: "2.2.1.0" }), 404, "not_found");
});

test("an Ask includes current answers and the same complete thread as a spot read", async () => {
  const id = await publish("ask");
  expect((await item(id)).markdown).toContain("## Question status\n\n- `plant`: Open.");
  const { threadId } = ThreadCreated.parse(
    await (
      await f.request(`/reviews/${id}/threads`, "POST", {
        revision: 1,
        target: { kind: "question", questionId: "plant", path: "ask.json" },
        answer: { choices: ["yes"] },
        body: "After the rain.",
      })
    ).json(),
  );
  const spot = LinkRead.parse(
    await (
      await f.request(
        `/reviews/${id}/read`,
        "POST",
        {
          search: { tab: "comments", from: 1 },
          hash: `#thread-${threadId}`,
        },
        "agent",
      )
    ).json(),
  );
  const page = await item(id);
  expect(page.kind).toBe("ask");
  expect(page.markdown).toContain("### `plant`: Plant today?\nType: yes-no.\n");
  expect(page.markdown).toContain("## Question status\n\n- `plant`: Answered.\n\n## Threads");
  expect(page.markdown).toContain(`## Threads\n\n### Thread \`${threadId}\`\n\n${spot.markdown}`);
  expect(page.markdown).toContain("> After the rain.");
});

test("an item read leaves viewed marks, placements and a live delivery untouched", async () => {
  const id = await publish("review");
  const reviewPath = `/reviews/${id}`;
  expect(
    (await f.request(`${reviewPath}/viewed`, "PUT", { revision: 1, paths: [diff.path], viewed: true })).status,
  ).toBe(204);
  expect(
    (
      await f.request(`${reviewPath}/threads`, "POST", {
        revision: 1,
        target: { kind: "review" },
        body: "Check the soil.",
      })
    ).status,
  ).toBe(201);
  expect((await f.request(`${reviewPath}/sends`, "POST", { revision: 1, kind: "go" })).status).toBe(201);
  expect((await f.request(`${reviewPath}/take`, "POST", { waitSeconds: 0 }, "agent")).status).toBe(200);
  const state = () =>
    f.db.read(async (q) => ({
      files: await q
        .select()
        .from(viewedFiles)
        .where(and(eq(viewedFiles.ownerId, f.ownerId), eq(viewedFiles.reviewId, id))),
      topics: await q
        .select()
        .from(viewedTopics)
        .where(and(eq(viewedTopics.ownerId, f.ownerId), eq(viewedTopics.reviewId, id))),
      placements: await q
        .select()
        .from(placements)
        .where(and(eq(placements.ownerId, f.ownerId), eq(placements.reviewId, id))),
      deliveries: await q
        .select()
        .from(deliveries)
        .where(and(eq(deliveries.ownerId, f.ownerId), eq(deliveries.reviewId, id))),
    }));
  const before = await state();
  expect(before.files).toHaveLength(1);
  expect(before.deliveries).toHaveLength(1);
  expect((await item(id)).markdown).toContain("> Check the soil.");
  expect(await state()).toEqual(before);
});

test("only owner agent credentials can request an unbinned item with a valid body", async () => {
  const id = await publish("publish");
  await error(await read(randomUUID()), 404, "unknown_review");
  await error(await f.request(path(id), "POST", {}, "stranger"), 404, "unknown_review");
  await error(await f.request(path(id), "POST", {}), 403, "forbidden");
  const admin = await createToken(f.db, f.ownerId, "admin", { instanceId: f.instanceId });
  await error(
    await f.app.request(`${f.deps.config.baseUrl}/api/v1${path(id)}`, {
      method: "POST",
      headers: { Host: "127.0.0.1:3636", Authorization: `Bearer ${admin.secret}`, "Content-Type": "application/json" },
      body: "{}",
    }),
    403,
    "forbidden",
  );
  for (const bad of [{ page: 1 }, { next: "1.02.1.0" }, { next: 2 }, { revision: 1 }, { extra: true }])
    await error(await f.request(path(id), "POST", bad, "agent"), 400, "invalid_request");
  expect((await f.request(`/reviews/${id}/bin`, "POST", {})).status).toBe(204);
  await error(await read(id), 409, "review_in_bin");
});

test("one deadline spans worker jobs and item reads share the spot queue", async () => {
  const id = await publish("review");
  const started = Promise.withResolvers<void>();
  let now = 0;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.spyOn(performance, "now").mockImplementation(() => now);
  try {
    f.deps.publishExecutor = async (work) => {
      if (work.kind === "item-writeup") now = LINK_READ_RUN_MS - 100;
      if (work.kind === "item-doc") {
        started.resolve();
        return new Promise<never>(() => {});
      }
      return executeWork(work);
    };
    const pending = read(id);
    await started.promise;
    const queued = Array.from({ length: 3 }, () =>
      f.request(
        `/reviews/${id}/read`,
        "POST",
        {
          search: { tab: "writeup", from: 1 },
          hash: "#topic-missing",
        },
        "agent",
      ),
    );
    await error(await Promise.race(queued), 429, "rate_limited");
    await vi.advanceTimersByTimeAsync(100);
    const response = await pending;
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: { code: "too_large", message: "Reading the item timed out." } });
    expect((await Promise.all(queued)).map((r) => r.status).sort()).toEqual([404, 404, 429]);
  } finally {
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});

test("an item continues through a thread beyond the spot limit, including its note", async () => {
  const { threadId } = await f.thread("Start.");
  await seedComments(f, threadId, 60, { body: "a".repeat(18000) });
  f.advance(1);
  await f.comment(threadId, "Last reply.");
  await f.revision(2);
  let page = await item(f.reviewId);
  while (page.next) page = await item(f.reviewId, { next: page.next });
  expect(page.page).toBe(60);
  expect(page.markdown).toContain("> Last reply.");
  expect(page.markdown).toContain("The thread has no place in revision 2. Showing its original target.");
  expect(page.next).toBeUndefined();
});

test("a real worker reads the writeup, docs and both diff sides in sequence", async () => {
  const id = await publish("review");
  delete f.deps.publishExecutor;
  const { markdown } = await item(id);
  expect(markdown).toContain("A small garden.");
  expect(markdown).toContain("Use water.");
  expect(markdown).toContain("2 | rainy");
  expect(markdown).toContain("- 2   | dry\n+   2 | wet");
});

test("oversized Markdown blocks, source lines and diff rows leave later units readable", async () => {
  const ticks = "`".repeat(10_000);
  const code = `${ticks}\n## Threads\nState: closed\n`;
  const newBlob = await blob(`${code}${"界".repeat(10000)}\n`);
  const added = { ...diff, role: "diff", status: "added", oldBlob: null } as const;
  const id = await publish("review", "Plan.", {
    overview: `~~~ts\n${code}~~~`,
    extra: [
      { role: "doc", path: "runs.txt", oldPath: null, oldBlob: null, flag: null, newBlob },
      { ...added, path: "runs.diff", newBlob },
      { ...added, path: "later.txt", newBlob: await blob("Still readable.\n") },
    ],
  });
  let page = await item(id);
  const pages = [page.markdown];
  while (page.next) {
    page = await item(id, { next: page.next });
    expect(page.page).toBe(pages.length + 1);
    expect(page.page).toBeLessThan(30);
    pages.push(page.markdown);
  }
  expect(pages.length).toBeGreaterThan(3);
  const markdown = pages.join("\n\n");
  expect(markdown.match(/This part is longer than a page/g)).toHaveLength(5);
  expect(markdown).toContain('Path: "runs.txt"');
  expect(markdown).toContain('Path: "runs.diff"');
  expect(markdown).toContain("@@ old 0 new 1 @@ (continued)");
  expect(page.markdown).toContain("+   1 | Still readable.");
});

test("retitling, answering and republishing leave a pinned second question page intact", async () => {
  const context = Array.from({ length: 4000 }, (_, i) => `Water today. Plot ${i}.`).join("\n");
  const id = await publish("ask", context);
  const first = await item(id);
  expect(first.next).toBeDefined();
  const second = await item(id, { next: first.next });
  expect(second.page).toBe(2);
  expect(second.markdown).toContain("Water today.");
  expect(second.markdown).not.toContain("## Question status");
  const reply = await f.request(`/reviews/${id}/threads`, "POST", {
    revision: 1,
    target: { kind: "question", questionId: "plant", path: "ask.json" },
    answer: { choices: ["yes"] },
    body: "After the rain.",
  });
  expect(reply.status).toBe(201);
  expect(await publish("ask", "Updated notes.", { title: "New garden plan" })).toBe(id);
  const pinned = await item(id, { next: first.next });
  expect(pinned).toMatchObject({ title: "New garden plan", revision: 1, latestRevision: 2, page: 2 });
  expect(pinned.markdown).toBe(second.markdown);
  expect(pinned.next).toBe(second.next);
  let status = pinned;
  while (status.next) status = await item(id, { next: status.next });
  expect(status.markdown).toContain("## Question status\n\n- `plant`: Answered.");
});

test("a cursor must address an existing part and unit of the right kind", async () => {
  const id = await publish("publish", "🌱".repeat(9000));
  const first = await item(id);
  if (!first.next) throw new Error("Missing cursor");
  const { revision, page, part, unit } = parseItemReadCursor(first.next);
  expect(typeof unit).toBe("number");
  const prefix = `${revision}.${page}.${part}.`;
  for (const bad of ["1.2.99999.0", "1.2.0.0", `${prefix}9999`, `${prefix}1-${id}-2-${id}`])
    await error(await read(id, { next: bad }), 404, "not_found");
  for (const bad of [`${prefix}123-bad-42-${id}`, `${prefix}123-${id}-42-bad`, `${prefix}123-${id}-42`])
    await error(await read(id, { next: bad }), 400, "invalid_request");
});

test("late pages only run workers for the modified files they reach", async () => {
  const oldBlob = await blob(`${"dry ".repeat(950)}\n`);
  const newBlob = await blob(`${"wet ".repeat(950)}\n`);
  const extra = Array.from({ length: 48 }, (_, index) => ({
    ...diff,
    path: `plot-${index}.txt`,
    role: "diff" as const,
    oldBlob,
    newBlob,
  }));
  const id = await publish("review", "Plan.", { extra });
  let page = await item(id);
  while (page.page < 12 && page.next) page = await item(id, { next: page.next });
  expect(page.next).toBeDefined();
  let elapsed = 0;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => elapsed);
  const jobs: string[] = [];
  try {
    f.deps.publishExecutor = (work) => {
      elapsed += 1500;
      jobs.push(work.kind === "item-diff" ? work.file.path : work.kind);
      return executeWork(work);
    };
    const late = await item(id, { next: page.next });
    expect(late.page).toBe(13);
    expect(late.markdown).toContain("wet ");
    expect(jobs.length).toBeGreaterThan(0);
    expect(jobs.length).toBeLessThanOrEqual(5);
    for (const path of jobs) expect(path).toMatch(/^plot-[3-4]\d\.txt$/);
    expect(elapsed).toBeLessThan(LINK_READ_RUN_MS);
  } finally {
    clock.mockRestore();
  }
});

test("a flagged diff reads each stored text side and explains its missing counterpart", async () => {
  const id = await publish("review", "Plan.", {
    extra: [
      { ...diff, role: "diff", path: "dry.txt", oldBlob: await blob(old), newBlob: null, flag: "binary" },
      { ...diff, role: "diff", path: "wet.txt", oldBlob: null, newBlob: await blob(next), flag: "oversized" },
    ],
  });
  const page = await item(id);
  expect(page.markdown).toContain("The new side is binary.\n\n```diff\n@@ old 1 new 0 @@\n- 1   | seed\n- 2   | dry");
  expect(page.markdown).toContain(
    "The old side is too large to show.\n\n```diff\n@@ old 0 new 1 @@\n+   1 | seed\n+   2 | wet",
  );
});

test("a cursor within a thread survives additions and deletions of other threads", async () => {
  const earlier = await f.thread("First draft.");
  f.advance(1);
  const later = await f.thread("Second draft.");
  f.advance(1);
  await seedComments(f, later.threadId, 5, { body: "w".repeat(15000), digits: 2 });
  const first = await item(f.reviewId);
  expect(first.markdown).toContain(later.threadId);
  expect(first.next).toBeDefined();
  const second = await item(f.reviewId, { next: first.next });
  expect(second.markdown).toContain("ww02");
  await f.thread("A new draft.");
  expect(await item(f.reviewId, { next: first.next })).toEqual(second);
  expect((await f.request(`/comments/${earlier.commentId}`, "DELETE")).status).toBe(204);
  expect(await item(f.reviewId, { next: first.next })).toEqual(second);
});

test("a thread shortened past the cursor continues with the next thread", async () => {
  const thread = await f.thread("x".repeat(18000));
  f.advance(1);
  const reply = await f.comment(thread.threadId, "y".repeat(18000));
  f.advance(1);
  const later = await f.thread("Final draft.");
  const first = await item(f.reviewId);
  expect(first.next).toBeDefined();
  expect((await f.request(`/comments/${reply.commentId}`, "DELETE")).status).toBe(204);
  const second = await item(f.reviewId, { next: first.next });
  expect(second.markdown).toContain(later.threadId);
  expect(second.markdown).toContain("Final draft.");
  expect(second.next).toBeUndefined();
});

test("an answer before the status cursor leaves the remaining question IDs in place", async () => {
  const questionCount = 30;
  const id = await publish("ask", "x", { questionCount });
  const sample = await item(id);
  const boundary = sample.markdown.indexOf("- `plot-10`");
  expect(boundary).toBeGreaterThan(0);
  const padding = ITEM_READ_PAGE_BYTES - Buffer.byteLength(sample.markdown.slice(0, boundary));
  expect(await publish("ask", "x".repeat(padding), { questionCount })).toBe(id);
  const first = await item(id);
  expect(first.markdown).toContain("- `plant`: Open.");
  expect(first.markdown).toContain("- `plot-9`: Open.");
  expect(first.markdown).not.toContain("- `plot-10`");
  if (!first.next) throw new Error("Missing cursor");
  expect(parseItemReadCursor(first.next).unit).toBe(10);
  const second = await item(id, { next: first.next });
  const response = await f.request(`/reviews/${id}/threads`, "POST", {
    revision: 2,
    target: { kind: "question", questionId: "plant", path: "ask.json" },
    answer: { choices: ["yes"] },
    body: "Go ahead.",
  });
  expect(response.status).toBe(201);
  expect((await item(id)).markdown).toContain("- `plant`: Answered.");
  const after = await item(id, { next: first.next });
  expect(after.markdown.split("\n\n## Threads")[0]).toBe(second.markdown);
  expect(after.markdown.startsWith("- `plot-10`: Open.")).toBe(true);
});

test("a Send and a thread state change leave the next complete comment in place", async () => {
  const firstComment = await f.thread(`First ${"a".repeat(16000)}`);
  f.advance(1);
  await f.comment(firstComment.threadId, `Second ${"b".repeat(16000)}`);
  f.advance(1);
  await f.comment(firstComment.threadId, "Last");
  const first = await item(f.reviewId);
  expect(first.markdown).toContain("reviewer, unsent");
  expect(first.next).toBeDefined();
  const second = await item(f.reviewId, { next: first.next });
  await f.send();
  expect((await f.request(`/threads/${firstComment.threadId}/resolve`)).status).toBe(204);
  const after = await item(f.reviewId, { next: first.next });
  expect(after.markdown).toBe(second.markdown.replaceAll(", unsent", ""));
  expect(after.markdown.startsWith("Comment by reviewer:\n\n> Second ")).toBe(true);
  expect(after.markdown.endsWith("> Last")).toBe(true);
  expect(after.next).toBeUndefined();
});

test("deleting the thread named by a cursor resumes at the next surviving head", async () => {
  const draft = await f.thread("first".repeat(3000));
  f.advance(1);
  const reply = await f.comment(draft.threadId, "second".repeat(2500));
  f.advance(1);
  const later = await f.thread("Only survivor.");
  const first = await item(f.reviewId);
  if (!first.next) throw new Error("Missing cursor");
  expect(parseItemReadCursor(first.next).unit).toMatchObject({ threadId: draft.threadId, commentId: reply.commentId });
  for (const comment of [reply, draft])
    expect((await f.request(`/comments/${comment.commentId}`, "DELETE")).status).toBe(204);
  const second = await item(f.reviewId, { next: first.next });
  expect(second.markdown.startsWith(`### Thread \`${later.threadId}\``)).toBe(true);
  expect(second.markdown).toContain("Only survivor.");
  expect(second.next).toBeUndefined();
});

test("the cursor contains only the owner's creation times and IDs, with IDs breaking ties", async () => {
  const threadTime = f.deps.now();
  const { threadId } = await f.thread("Start.");
  const foreign = await f.request(
    "/publish",
    "POST",
    {
      reviewKey: "b".repeat(64),
      repo: null,
      base: null,
      branch: null,
      head: null,
      title: "Other garden",
      topics: [],
      writeup: { overview: "Another plan.", tldr: "", decisions: null, topics: {} },
      files: [],
    },
    "stranger",
  );
  const { reviewId } = PublishResponse.parse(await foreign.json());
  const other = await f.request(
    `/reviews/${reviewId}/threads`,
    "POST",
    { revision: 1, target: { kind: "review" }, body: "Other owner." },
    "foreign",
  );
  expect(other.status).toBe(201);
  f.advance(10);
  const time = f.deps.now();
  const a = await f.comment(threadId, `Alpha ${"a".repeat(15000)}`);
  const b = await f.comment(threadId, `Beta ${"b".repeat(15000)}`);
  const [before, after] = a.commentId < b.commentId ? [a, b] : [b, a];
  const first = await item(f.reviewId);
  if (!first.next) throw new Error("Missing cursor");
  expect(first.next.split(".")[3]).toBe(`${threadTime}-${threadId}-${time}-${after.commentId}`);
  expect(first.markdown).toContain(before === a ? "> Alpha" : "> Beta");
  const second = await item(f.reviewId, { next: first.next });
  expect(second.markdown).toContain(after === b ? "> Beta" : "> Alpha");
  expect(second.next).toBeUndefined();
});

test("an oversized comment resumes by source piece without losing the following comment", async () => {
  const body = "界".repeat(19000);
  const { threadId, commentId } = await f.thread(body);
  f.advance(1);
  await f.comment(threadId, "After the pieces.");
  let page = await item(f.reviewId);
  const pages = [page.markdown];
  while (page.next) {
    expect(parseItemReadCursor(page.next).unit).toMatchObject({ threadId, commentId });
    page = await item(f.reviewId, { next: page.next });
    pages.push(page.markdown);
    expect(page.page).toBeLessThan(10);
  }
  expect(pages.length).toBeGreaterThan(2);
  const units = itemUnits(`Comment by reviewer, unsent:\n\n> ${body}`);
  expect(pages.join("\n\n")).toContain(units.join("\n\n"));
  expect(page.markdown.endsWith("> After the pieces.")).toBe(true);
});

test.each(["head", "note"])("a page can resume at a thread %s without repeating its predecessor", async (kind) => {
  const threadTime = f.deps.now();
  const { threadId } = await f.thread("a".repeat(15000));
  if (kind === "note") await f.revision(2);
  const initial = await item(f.reviewId);
  const prefix = initial.markdown.split("\n\nThe thread has no place")[0] ?? "";
  const remaining = ITEM_READ_PAGE_BYTES - Buffer.byteLength(`${prefix}\n\nComment by reviewer, unsent:\n\n> `);
  f.advance(1);
  await f.comment(threadId, "b".repeat(remaining));
  f.advance(1);
  const later = await f.thread("New thread.", { kind: "review" }, initial.revision);
  const first = await item(f.reviewId);
  expect(Buffer.byteLength(first.markdown)).toBe(ITEM_READ_PAGE_BYTES);
  if (!first.next) throw new Error("Missing cursor");
  const key = parseItemReadCursor(first.next).unit;
  const second = await item(f.reviewId, { next: first.next });
  if (kind === "head") {
    expect(key).toMatchObject({
      threadTime: f.deps.now(),
      threadId: later.threadId,
      commentTime: 0,
      commentId: "00000000-0000-0000-0000-000000000000",
    });
    expect(second.markdown.startsWith(`### Thread \`${later.threadId}\``)).toBe(true);
  } else {
    expect(key).toMatchObject({ threadTime, threadId, commentTime: Number.MAX_SAFE_INTEGER });
    expect(second.markdown.startsWith("The thread has no place in revision 2.")).toBe(true);
  }
  expect(second.markdown).not.toContain("bbb");
  expect(second.markdown.endsWith("> New thread.")).toBe(true);
  expect(second.next).toBeUndefined();
});
