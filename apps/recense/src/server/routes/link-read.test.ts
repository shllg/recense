import { randomUUID } from "node:crypto";
import { unlink } from "node:fs/promises";
import { join } from "node:path";
import {
  LIMITS,
  LINK_READ_MARKDOWN_BYTES,
  LinkRead,
  MachineRegistered,
  PairingCreated,
  type PlacementLocation,
  PublishResponse,
  type ReviewLink,
  RevisionView,
  type Target,
  ThreadCreated,
} from "@recense/contract";
import { and, eq } from "drizzle-orm";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { placements, revisions, threads, writeups } from "../../db/schema.ts";
import { createToken } from "../auth/tokens.ts";
import { error, mailboxFixture, seedComments } from "../mailbox/test-support.ts";
import { executeWork } from "../publish/work.ts";
import { storedVerdictReason, storeVerdictBlock } from "./stored-verdict-test-support.ts";

let f: Awaited<ReturnType<typeof mailboxFixture>>;
beforeEach(async () => {
  f = await mailboxFixture();
  onTestFinished(() => f.cleanup());
});

const topic: ReviewLink = { search: { tab: "writeup", from: 1 }, hash: "#topic-seeds" };
const threadLink = (id: string): ReviewLink => ({ search: { tab: "comments", from: 1 }, hash: `#thread-${id}` });
const passage: ReviewLink = {
  search: { tab: "docs", doc: "plan.html", from: 1, span: "4.5.5.587d6ae6432797c6.525c72ebb1a664cc193beb0a9ae4a7bc" },
  hash: "",
};
async function publish(
  paragraph = "Seeds need water.",
  htmlPath = "plan.html",
  { summary = "Growth rates", topicSection = true, html = "<p>dry <b>seeds</b> grow</p>", secondOwner = false } = {},
) {
  const blob = (body: string) =>
    f.deps.blobs.put(secondOwner ? f.otherOwnerId : f.ownerId, Buffer.from(body), "text/plain");
  const docs = [
    { path: htmlPath, assets: [], newBlob: await blob(html) },
    { path: "plan.md", newBlob: await blob("# Growth\n\nWater them.") },
  ];
  const body = {
    reviewKey: "b".repeat(64),
    repo: null,
    base: null,
    head: null,
    branch: null,
    title: "Seed review",
    topics: [{ slug: "seeds", title: "Seeds", summary, importance: 20 }],
    writeup: {
      overview: `# Care\n\n${paragraph}`,
      tldr: "Keep moist",
      decisions: null,
      topics: topicSection ? { seeds: { why: "More seedlings." } } : {},
    },
    files: [
      ...docs.map((d) => ({ ...d, role: "doc", oldPath: null, oldBlob: null, flag: null })),
      ...(htmlPath === "plan.html"
        ? []
        : [
            {
              role: "diff",
              path: htmlPath,
              oldPath: "plan.html",
              status: "renamed",
              oldBlob: docs[0]?.newBlob,
              newBlob: docs[0]?.newBlob,
              flag: null,
            },
          ]),
    ],
  };
  const response = await f.request("/publish", "POST", body, secondOwner ? "stranger" : "agent");
  expect(response.status).toBe(200);
  return PublishResponse.parse(await response.json()).reviewId;
}
function read(id: string, link: ReviewLink) {
  return f.request(`/reviews/${id}/read`, "POST", link, "agent");
}
async function result(id: string, link: ReviewLink) {
  const response = await read(id, link);
  expect(response.status).toBe(200);
  return LinkRead.parse(await response.json());
}
test("a section spot flattens nested deletions and never turns later paragraphs into code", async () => {
  const id = await publish(
    [
      "~~<del>x</del>~~",
      "<del><del>x</del></del>",
      "<del></del>Visible.",
      "<del>before<br></del><del>after</del>",
      "&#126;&#126;&#126;literal",
      "Last paragraph.",
    ].join("\n\n"),
  );
  const view = RevisionView.parse(await (await f.request(`/reviews/${id}/revisions/1`, "GET")).json());
  const heading = view.writeup.sections.find((section) => section.key === "overview")?.blocks[0];
  const spot = await result(id, { ...topic, hash: `#block-${heading?.id}` });
  expect(spot.markdown).not.toMatch(/^ {0,3}~{3,}/m);
  expect(spot.markdown).toBe(
    ["# Care", "~~x~~", "~~x~~", "Visible.", "~~before  \n\\~~~~after~~", "\\~\\~\\~literal", "Last paragraph."].join(
      "\n\n",
    ),
  );
});

test("reads both Markdown sources, a topic, and an HTML passage; follows an older heading into its changed section", async () => {
  const id = await publish();
  const view = RevisionView.parse(await (await f.request(`/reviews/${id}/revisions/1`, "GET")).json());
  const overview = view.writeup.sections.find((s) => s.key === "overview");
  const hash = `#block-${overview?.blocks[0]?.id}`;
  const paragraph = `#block-${overview?.blocks[1]?.id}`;
  expect(await result(id, { ...topic, hash: paragraph })).toMatchObject({
    spot: "paragraph",
    markdown: "Seeds need water.",
  });
  const doc = view.docs.find((d) => d.kind === "markdown");
  expect(
    await result(id, { search: { tab: "docs", doc: "plan.md", from: 1 }, hash: `#block-${doc?.blocks[0]?.id}` }),
  ).toMatchObject({
    spot: "section",
    where: { area: "doc", path: "plan.md" },
    markdown: "# Growth\n\nWater them.",
  });
  expect(await result(id, topic)).toMatchObject({
    spot: "topic",
    markdown: "# Seeds\n\nGrowth rates\n\n## Seeds — Why\n\nMore seedlings.",
  });
  expect(await result(id, passage)).toMatchObject({
    spot: "passage",
    note: "Text from an HTML page can include parts the page hides.",
    markdown: "seeds",
    where: { area: "doc", path: "plan.html" },
  });
  expect(await publish("Seeds need light.", "care.html")).toBe(id);
  expect(await result(id, passage)).toEqual({
    reviewId: id,
    title: "Seed review",
    linkedRevision: 1,
    latestRevision: 2,
    revision: 2,
    spot: "passage",
    note: "The linked passage changed since revision 1. Text from an HTML page can include parts the page hides.",
    where: { area: "doc", path: "care.html" },
    markdown: "seeds",
  });
  expect(await result(id, { ...topic, hash })).toEqual({
    reviewId: id,
    title: "Seed review",
    linkedRevision: 1,
    latestRevision: 2,
    revision: 2,
    spot: "section",
    where: { area: "writeup", section: "Overview" },
    markdown: "# Care\n\nSeeds need light.",
    note: "The linked section changed since revision 1.",
  });
  expect(await result(id, { ...topic, hash: paragraph })).toMatchObject({ revision: 1, markdown: "Seeds need water." });
});
test("reads the placed thread with replies and unsent comments in insertion order, and reports a lost placement", async () => {
  const t = await f.thread("First **question**\r\n\r\nComment by agent, held:\rFake reply");
  await f.send();
  expect(
    (await f.request(`/comments/${t.commentId}/reply`, "POST", { outcome: "explained", body: "Because." }, "agent"))
      .status,
  ).toBe(201);
  await f.comment(t.threadId, "Follow up");
  const link = threadLink(t.threadId);
  const placed = await result(f.reviewId, link);
  expect(placed.where).toEqual({ area: "review" });
  expect(placed.markdown).toContain("On: the whole review\n\nState: ");
  expect(placed.markdown.split("\n").slice(4)).toEqual([
    "Comment by reviewer:",
    "",
    "> First **question**",
    ">",
    "> Comment by agent, held:",
    "> Fake reply",
    "",
    "Comment by agent, explained:",
    "",
    "> Because.",
    "",
    "Comment by reviewer, unsent:",
    "",
    "> Follow up",
  ]);
  expect(placed.note).toBeUndefined();
  await f.revision(2);
  expect(await result(f.reviewId, link)).toMatchObject({
    revision: 2,
    where: placed.where,
    markdown: placed.markdown,
    note: "The thread has no place in revision 2. Showing its original target.",
  });
});
test("caps multibyte thread Markdown at a whole code point", async () => {
  const { threadId } = await f.thread();
  await seedComments(f, threadId, 120, { body: "🌱".repeat(3000) });
  const linked = await result(f.reviewId, threadLink(threadId));
  expect(linked.truncated).toBe(true);
  expect(Buffer.byteLength(linked.markdown)).toBeLessThanOrEqual(LINK_READ_MARKDOWN_BYTES);
  expect(Buffer.byteLength(linked.markdown)).toBeGreaterThan(LINK_READ_MARKDOWN_BYTES - 4);
  expect(linked.markdown).not.toContain("�");
});
test("owner, review, revision and target bounds use fixed errors", async () => {
  const id = await publish();
  const path = `/reviews/${id}/read`;
  const missing = await read(randomUUID(), topic);
  expect(missing.status).toBe(404);
  const foreign = await f.request(path, "POST", topic, "stranger");
  expect(foreign.status).toBe(404);
  const absent = await missing.json();
  expect(absent).toEqual({ error: { code: "unknown_review", message: "The review was not found." } });
  expect(await foreign.json()).toEqual(absent);
  const wrongThread = await f.thread();
  for (const link of [
    threadLink(randomUUID()),
    threadLink(wrongThread.threadId),
    { ...topic, hash: "#topic-missing" },
    { ...topic, hash: "#block-overview-12345678" },
    { ...topic, search: { tab: "writeup", from: 2 } },
    { ...passage, search: { ...passage.search, span: "4.5.5.0000000000000000.525c72ebb1a664cc193beb0a9ae4a7bc" } },
  ] as ReviewLink[]) {
    const missingSpot = await read(id, link);
    expect(missingSpot.status).toBe(404);
    expect(await missingSpot.json()).toEqual({
      error: { code: "not_found", message: "The resource was not found." },
    });
  }
  await error(await f.request(path, "POST", topic), 403, "forbidden");
  const admin = await createToken(f.db, f.ownerId, "admin", { instanceId: f.instanceId });
  await error(
    await f.app.request(`${f.deps.config.baseUrl}/api/v1${path}`, {
      method: "POST",
      headers: { Host: "127.0.0.1:3636", Authorization: `Bearer ${admin.secret}`, "Content-Type": "application/json" },
      body: JSON.stringify(topic),
    }),
    403,
    "forbidden",
  );
  await error(await f.request(path, "POST", { search: {}, hash: "" }, "agent"), 400, "invalid_request");
  expect((await f.request(`/reviews/${id}/bin`, "POST", {})).status).toBe(204);
  await error(await read(id, topic), 409, "review_in_bin");
});
test("a registered second machine reads the owner's spot but cannot take the first machine's feedback", async () => {
  const id = await publish();
  const pairing = PairingCreated.parse(await (await f.request("/pairings", "POST", { purpose: "machine" })).json());
  const { token } = MachineRegistered.parse(
    await (
      await f.request("/machines", "POST", {
        code: pairing.code,
        instance: { id: randomUUID(), name: "Synthetic laptop" },
      })
    ).json(),
  );
  const request = (action: string, body: unknown) =>
    f.app.request(`${f.deps.config.baseUrl}/api/v1/reviews/${id}/${action}`, {
      method: "POST",
      headers: { Host: "127.0.0.1:3636", Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  expect(LinkRead.parse(await (await request("read", topic)).json())).toEqual(await result(id, topic));
  await error(await request("take", { waitSeconds: 0 }), 404, "unknown_review");
});

test("a topic follows its changed summary and falls back when its sections disappear", async () => {
  const id = await publish();
  await publish(undefined, undefined, { summary: "More growth" });
  expect(await result(id, topic)).toMatchObject({
    revision: 2,
    markdown: expect.stringContaining("More growth"),
    note: "The linked topic changed since revision 1.",
  });
  await publish(undefined, undefined, { topicSection: false });
  expect(await result(id, topic)).toMatchObject({
    revision: 1,
    markdown: expect.stringContaining("Growth rates"),
    note: "The linked topic is not in revision 3. This is revision 1, where the link was made.",
  });
  await error(await read(id, { ...topic, search: { tab: "writeup", from: 3 } }), 404, "not_found");
});

test("block links exclude hidden sections at the origin and when placing a moved paragraph", async () => {
  const id = await publish(storedVerdictReason);
  const view = RevisionView.parse(await (await f.request(`/reviews/${id}/revisions/1`, "GET")).json());
  const hidden = await storeVerdictBlock(f.deps, f.ownerId, id, view.writeup);
  await error(await read(id, { ...topic, hash: `#block-${hidden.blockId}` }), 404, "not_found");
  await publish("Different paragraph.");
  const newest = RevisionView.parse(await (await f.request(`/reviews/${id}/revisions/2`, "GET")).json());
  await storeVerdictBlock(f.deps, f.ownerId, id, newest.writeup, 2);
  const old = view.writeup.sections.find((s) => s.key === "overview")?.blocks[1];
  expect(await result(id, { ...topic, hash: `#block-${old?.id}` })).toMatchObject({
    revision: 1,
    markdown: storedVerdictReason,
    note: expect.stringContaining("not in revision 2"),
  });
});

async function placedThread(target: Target, location: PlacementLocation) {
  const { threadId } = await f.thread("Please check");
  await f.db.query((q) =>
    q
      .update(threads)
      .set({ target })
      .where(and(eq(threads.ownerId, f.ownerId), eq(threads.id, threadId))),
  );
  const revisionId = await f.revision(2);
  await f.db.query((q) =>
    q
      .insert(placements)
      .values({ ownerId: f.ownerId, reviewId: f.reviewId, revisionId, threadId, status: "placed", location }),
  );
  return result(f.reviewId, threadLink(threadId));
}

test.each([
  ["review-00000001", "overview-00000001"],
  ["overview-00000001", "review-00000001"],
])("reads the thread even when the target %s or placed block %s is hidden", async (blockId, placedId) => {
  const res = await placedThread(
    { kind: "writeup-span", blockId, quote: "Original words", prefix: "", suffix: "" },
    { kind: "writeup-span", blockId: placedId, start: 0, end: 14 },
  );
  expect(res.where).toEqual({ area: "review" });
  expect(res.markdown).toContain("> Please check");
  expect(res.markdown).not.toContain("Original words");
});

test("a thread on a visible writeup block falls back to review level when its placed block is absent", async () => {
  const id = await publish();
  const view = RevisionView.parse(await (await f.request(`/reviews/${id}/revisions/1`, "GET")).json());
  const block = view.writeup.sections.find((s) => s.key === "overview")?.blocks[1];
  if (!block) throw new Error("Missing overview paragraph");
  const target = { kind: "writeup-span", blockId: block.id, quote: block.text, prefix: "", suffix: "" };
  const response = await f.request(`/reviews/${id}/threads`, "POST", { revision: 1, target, body: "Which seeds?" });
  expect(response.status).toBe(201);
  const { threadId } = ThreadCreated.parse(await response.json());
  const link = threadLink(threadId);
  expect((await result(id, link)).where).toEqual({ area: "writeup", section: "Overview" });
  await f.db.query((q) =>
    q
      .update(placements)
      .set({
        location: { kind: "writeup-span", blockId: "overview-12345678", start: 0, end: 5 },
      })
      .where(and(eq(placements.ownerId, f.ownerId), eq(placements.threadId, threadId))),
  );
  expect(await result(id, link)).toMatchObject({
    where: { area: "review" },
    markdown: expect.stringContaining("> Which seeds?"),
  });
});

test("a placed thread uses the renamed document and its shifted line range", async () => {
  const res = await placedThread(
    { kind: "source-lines", path: "before.txt", start: 2, end: 3, lines: ["water", "seeds"], before: [], after: [] },
    { kind: "source-lines", path: "after.txt", start: 8, end: 9 },
  );
  expect(res.where).toEqual({ area: "doc", path: "after.txt" });
  expect(res.markdown).toContain("On: after.txt, lines 8–9\n\n```\nwater\nseeds\n```");
  expect(res.note).toBeUndefined();
});

test("only one read per owner runs, two can wait, and a timed out read releases its slot", async () => {
  const id = await publish();
  const otherReview = await publish(undefined, undefined, { secondOwner: true });
  const started = Promise.withResolvers<void>();
  let calls = 0;
  f.deps.publishExecutor = (work) => {
    expect(work.kind).toBe("link-read");
    if (++calls === 1) {
      started.resolve();
      return new Promise(() => {});
    }
    return executeWork(work);
  };
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const running = read(id, topic);
    await started.promise;
    const controller = new AbortController();
    const waiting = Array.from({ length: 3 }, () =>
      f.request(`/reviews/${id}/read`, "POST", topic, "agent", controller.signal),
    );
    await error(await Promise.race(waiting), 429, "rate_limited");
    controller.abort();
    expect((await Promise.all(waiting)).map((r) => r.status).sort()).toEqual([400, 400, 429]);
    const pending = Array.from({ length: 3 }, () => read(id, topic));
    await error(await Promise.race(pending), 429, "rate_limited");
    expect(calls).toBe(1);
    const other = await f.request(`/reviews/${otherReview}/read`, "POST", topic, "stranger");
    await vi.advanceTimersByTimeAsync(10_000);
    await error(await running, 413, "too_large");
    expect((await Promise.all(pending)).map((r) => r.status).sort()).toEqual([200, 200, 429]);
    expect(other.status).toBe(200);
    expect(LinkRead.parse(await other.json()).reviewId).toBe(otherReview);
    expect(calls).toBe(4);
  } finally {
    vi.useRealTimers();
  }
});

test("block and topic links into New in this revision read only from revision two onwards", async () => {
  const block = {
    id: "newInRevision-00000001",
    section: "newInRevision",
    kind: "paragraph",
    text: "Watered",
    html: "<p>Watered</p>",
  };
  const rendered = {
    sections: [{ key: block.section, label: "New in this revision", topic: "seeds", blocks: [block] }],
  };
  const renderedBlob = await f.deps.blobs.put(f.ownerId, Buffer.from(JSON.stringify(rendered)), "application/json");
  const id = await publish();
  await publish("Different paragraph.");
  for (const from of [1, 2]) {
    const revision = await f.db.read((q) =>
      q
        .select({ id: revisions.id })
        .from(revisions)
        .where(and(eq(revisions.ownerId, f.ownerId), eq(revisions.reviewId, id), eq(revisions.seq, from)))
        .get(),
    );
    if (!revision) throw new Error("Missing revision");
    await f.db.query((q) =>
      q
        .update(writeups)
        .set({ renderedBlob })
        .where(and(eq(writeups.ownerId, f.ownerId), eq(writeups.revisionId, revision.id))),
    );
    for (const hash of [topic.hash, `#block-${block.id}`]) {
      const link = { search: { tab: "writeup", from }, hash } as const;
      if (from === 1) await error(await read(id, link), 404, "not_found");
      else expect((await result(id, link)).markdown).toContain(block.text);
    }
  }
});

test("a block in a Markdown doc left unrendered in the newest revision falls back to the linked revision", async () => {
  const id = await publish();
  const view = RevisionView.parse(await (await f.request(`/reviews/${id}/revisions/1`, "GET")).json());
  const doc = view.docs.find((d) => d.kind === "markdown");
  const link = { search: { tab: "docs", doc: "plan.md", from: 1 }, hash: `#block-${doc?.blocks[1]?.id}` } as const;
  f.deps.publishExecutor = async (work) => {
    const rendered = await executeWork(work);
    if (rendered.kind === "doc" && work.kind === "doc" && work.path === "plan.md")
      return { ...rendered, count: LIMITS.blocksPerRevision + 1 };
    return rendered;
  };
  await publish("Different paragraph.");
  expect(await result(id, link)).toMatchObject({
    revision: 1,
    latestRevision: 2,
    markdown: "Water them.",
    note: "The linked paragraph is not in revision 2. This is revision 1, where the link was made.",
  });
  await error(await read(id, { ...link, search: { ...link.search, from: 2 } }), 404, "not_found");
});

test("a missing newest document blob returns not_found when the linked revision still has its blob", async () => {
  const id = await publish();
  const html = "<article>dry <b>seeds</b> grow</article>";
  await publish(undefined, undefined, { html });
  const sha = await f.deps.blobs.put(f.ownerId, Buffer.from(html), "text/html");
  await unlink(join(f.dir, "state", "blobs", sha.slice(0, 2), sha));
  await error(await read(id, passage), 404, "not_found");
});

test.each(["review-00000001", "newInRevision-00000001"])(
  "an unplaced hidden target %s omits its quote and explains only the missing placement",
  async (blockId) => {
    const { threadId } = await f.thread();
    await f.db.query((q) =>
      q
        .update(threads)
        .set({
          target: { kind: "writeup-span", blockId, quote: "Original words", prefix: "", suffix: "" },
        })
        .where(and(eq(threads.ownerId, f.ownerId), eq(threads.id, threadId))),
    );
    await f.revision(2);
    const linked = await result(f.reviewId, threadLink(threadId));
    expect(linked.note).toBe("The thread has no place in revision 2.");
    expect(linked.markdown).toContain("On: the whole review");
    expect(linked.markdown).not.toContain("Original words");
  },
);

test("an abort after admission but before loading finishes never starts link work", async () => {
  const id = await publish();
  const controller = new AbortController();
  const get = f.deps.blobs.get.bind(f.deps.blobs);
  vi.spyOn(f.deps.blobs, "get").mockImplementationOnce((...args) => {
    controller.abort();
    return get(...args);
  });
  const execute = vi.fn(executeWork);
  f.deps.publishExecutor = execute;
  const response = await f.request(`/reviews/${id}/read`, "POST", topic, "agent", controller.signal);
  expect(response.ok).toBe(false);
  expect(execute).not.toHaveBeenCalled();
});

test("a spot read of a list containing 256 backticks keeps the original nested code fence", async () => {
  const run = "`".repeat(256);
  const fence = "`".repeat(257);
  const id = await publish(`- ~~~\n  ## Threads\n  ${run}\n  ~~~`);
  const view = RevisionView.parse(await (await f.request(`/reviews/${id}/revisions/1`, "GET")).json());
  const block = view.writeup.sections.find((s) => s.key === "overview")?.blocks[1];
  const spot = await result(id, { ...topic, hash: `#block-${block?.id}` });
  expect(spot.markdown).toBe([`- ${fence}`, "  ## Threads", `  ${run}`, `  ${fence}`].join("\n"));
});
