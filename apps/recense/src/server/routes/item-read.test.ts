import { randomUUID } from "node:crypto";
import {
  ITEM_READ_FEATURE,
  ItemRead,
  type ItemReadRequest,
  LINK_READ_RUN_MS,
  LinkRead,
  PublishResponse,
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

async function publish(kind: "review" | "publish" | "ask", text = "Plant seeds.") {
  const blob = (value: string) => f.deps.blobs.put(f.ownerId, Buffer.from(value), "text/plain");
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
                questions: [{ id: "plant", prompt: "Plant today?", type: "yes-no" }],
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
      title: "Garden",
      topics: review ? [topic] : [],
      writeup: { overview: review ? "A small garden." : "", tldr: "", decisions: null, topics: {} },
      files: review
        ? [
            ...files,
            { ...doc, path: "page.html", assets: [], newBlob: await blob(html) },
            { ...doc, path: "weather.txt", newBlob: await blob("sunny\nrainy\n") },
            { ...diff, role: "diff", oldBlob: await blob(old), newBlob: await blob(next) },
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
  const text = `${"rain ".repeat(6000)}sun`;
  const id = await publish("review", text);
  const view = RevisionView.parse(await (await f.request(`/reviews/${id}/revisions/1`, "GET")).json());
  const doc = view.docs.find((doc) => doc.kind === "markdown");
  const source = view.docs.find((doc) => doc.kind === "source");
  if (!doc || !source) throw new Error("Missing test docs");
  const get = vi.spyOn(f.deps.blobs, "get");
  const run = vi.fn(executeWork);
  f.deps.publishExecutor = run;
  const first = await item(id);
  expect(first.next).toBe(2);
  expect(get).toHaveBeenCalledTimes(2);
  expect(run.mock.calls.map(([work]) => work.kind)).toEqual(["item-writeup", "item-doc"]);
  let current = first;
  let markdown = current.markdown;
  while (current.next) {
    expect(current.next).toBe(current.page + 1);
    current = await item(id, { page: current.next, revision: first.revision });
    markdown += current.markdown;
  }
  expect(markdown).toEqual(
    [
      itemHeader(first),
      itemWriteup(view.writeup, 1),
      ITEM_TOPICS,
      itemTopic(topic, [diff.path]),
      ITEM_DOCS,
      itemMarkdownDoc(doc.path, doc.blocks),
      itemHtmlDoc("page.html", html),
      itemSourceDoc(source.path, source),
      ITEM_DIFF,
      itemDiff(diff, old, next),
    ].join("\n\n"),
  );
  expect(markdown).toContain("A small garden.");
  expect(markdown).toContain("Topic: `soil`. Files: `care.txt`.");
  expect(markdown).toContain(text);
  expect(markdown).toContain("2 | rainy");
  expect(markdown).toContain("@@ old 1 new 1 @@\n  1 1 | seed\n- 2   | dry\n+   2 | wet");
  await error(await read(id, { page: current.page + 1 }), 404, "not_found");
});

test("the address bar revision is context and an explicit revision pins the older content and kind", async () => {
  const id = await publish("publish");
  expect(await publish("review", "New plan.")).toBe(id);
  const newest = await item(id, { linkedRevision: 1 });
  expect(newest).toMatchObject({ kind: "review", linkedRevision: 1, revision: 2, latestRevision: 2 });
  expect(newest.note).toBeUndefined();
  expect(newest.markdown).toContain("New plan.");
  const pinned = await item(id, { revision: 1 });
  expect(pinned).toMatchObject({
    kind: "publish",
    revision: 1,
    latestRevision: 2,
    note: "Revision 2 is newer than revision 1 shown here.",
  });
  expect(pinned.markdown).toContain("Kind: Pub. Revision 1; the newest is 2.");
  expect(pinned.markdown).toContain("Plant seeds.");
  expect(pinned.markdown).not.toContain("New plan.");
  await error(await read(id, { revision: 3 }), 404, "not_found");
  await error(await read(id, { linkedRevision: 3 }), 404, "not_found");
  await f.revision(3);
  await error(await read(f.reviewId, { revision: 2 }), 404, "not_found");
});

test("an Ask includes current answers and the same complete thread as a spot read", async () => {
  const id = await publish("ask");
  expect((await item(id)).markdown).toContain("Type: yes-no. Open.");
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
  expect(page.markdown).toContain("### `plant`: Plant today?\nType: yes-no. Answered.");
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
  for (const bad of [{ page: 0 }, { page: 1025 }, { revision: 0 }, { extra: true }])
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
  await f.comment(threadId, "Last reply.");
  await f.revision(2);
  // One 18k comment fits on each page. The last reply still fits after the 60th.
  const page = await item(f.reviewId, { page: 60 });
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
