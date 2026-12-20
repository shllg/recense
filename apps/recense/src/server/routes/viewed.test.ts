import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { LIMITS, OTHER_TOPIC, RevisionView, type WriteupInput } from "@recense/contract";
import { HIGHLIGHT_FENCE_BYTES, HIGHLIGHT_RENDER_BYTES, renderWriteup } from "@recense/core";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { snapshot } from "../../cli/attach/bundle.ts";
import { devices, files, reviews, revisions, topics, viewedFiles, viewedTopics, writeups } from "../../db/schema.ts";
import { createToken, SESSION_MS } from "../auth/tokens.ts";
import { error, mailboxFixture } from "../mailbox/test-support.ts";

let f: Awaited<ReturnType<typeof mailboxFixture>>;
let oldBlob: string, newBlob: string;
const emptyWriteup: WriteupInput = { overview: "", tldr: "", decisions: null, topics: {} };
beforeEach(async () => {
  f = await mailboxFixture();
  oldBlob = await f.deps.blobs.put(f.ownerId, Buffer.from("before\n"), "text/plain");
  newBlob = await f.deps.blobs.put(f.ownerId, Buffer.from("after\n"), "text/plain");
  await seed(f.revisionId);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await f.cleanup();
});
async function seed(revisionId: string, ownerId = f.ownerId, change: Partial<typeof files.$inferInsert> = {}) {
  const sourceBlob = await f.deps.blobs.put(ownerId, Buffer.from(JSON.stringify(emptyWriteup)), "application/json");
  const renderedBlob = await f.deps.blobs.put(ownerId, Buffer.from('{"sections":[]}'), "application/json");
  await f.db.query(async (q) => {
    await q.insert(writeups).values({ ownerId, revisionId, sourceBlob, renderedBlob });
    await q.insert(files).values({
      ownerId,
      revisionId,
      path: "src/a.ts",
      role: "diff",
      status: "modified",
      ord: 0,
      mediaType: "text/plain",
      oldBlob,
      newBlob,
      ...change,
    });
  });
}
const mark = (
  viewed = true,
  revision = 1,
  paths = ["src/a.ts"],
  who: "reviewer" | "foreign" | "agent" = "reviewer",
  reviewId = f.reviewId,
) => f.request(`/reviews/${reviewId}/viewed`, "PUT", { revision, paths, viewed }, who);
const view = async (seq = 1, reviewId = f.reviewId, who: "reviewer" | "foreign" = "reviewer") => {
  const response = await f.request(`/reviews/${reviewId}/revisions/${seq}`, "GET", undefined, who);
  expect(response.status).toBe(200);
  return RevisionView.parse(await response.json());
};
const marks = () =>
  f.db.read((q) =>
    q
      .select()
      .from(viewedFiles)
      .where(and(eq(viewedFiles.ownerId, f.ownerId), eq(viewedFiles.reviewId, f.reviewId))),
  );

test("mark, unmark and re-mark are idempotent", async () => {
  expect((await view()).files[0]?.viewed).toBeUndefined();
  expect((await mark(true, 1, ["src/a.ts", "src/a.ts"])).status).toBe(204);
  expect((await view()).files[0]).toMatchObject({ viewed: "viewed", viewedOn: 1 });
  const first = (await marks())[0];
  expect(first).toMatchObject({ revisionSeq: 1, oldBlob, newBlob });
  expect((await mark()).status).toBe(204);
  expect(await marks()).toHaveLength(1);
  expect((await marks())[0]?.id).toBe(first?.id);
  expect((await mark(false)).status).toBe(204);
  expect((await mark(false)).status).toBe(204);
  expect(await marks()).toEqual([]);
  expect((await view()).files[0]).not.toHaveProperty("viewedOn");
  expect((await mark()).status).toBe(204);
  expect((await view()).files[0]?.viewed).toBe("viewed");
});

test("reviewer-only, owner isolation, revision membership and atomic path validation", async () => {
  await error(await mark(true, 1, undefined, "agent"), 403, "forbidden");
  await error(await mark(true, 1, undefined, "foreign"), 404, "unknown_review");
  await error(await mark(true, 1, undefined, "reviewer", randomUUID()), 404, "unknown_review");
  const another = randomUUID();
  await f.db.query(async (q) => {
    await q.insert(reviews).values({
      id: another,
      ownerId: f.ownerId,
      originInstanceId: f.instanceId,
      reviewKey: "another",
      title: "Another",
    });
    await q.insert(revisions).values({ ownerId: f.ownerId, reviewId: another, seq: 2, contentKey: randomUUID() });
    await q.insert(files).values({
      ownerId: f.ownerId,
      revisionId: f.revisionId,
      role: "doc",
      path: "doc.md",
      ord: 1,
      mediaType: "text/markdown",
    });
  });
  await error(await mark(true, 2), 404, "not_found");
  for (const path of ["missing.ts", "doc.md"]) {
    await error(await mark(true, 1, ["src/a.ts", path]), 400, "invalid_request");
    expect(await marks()).toEqual([]);
  }
  expect((await mark()).status).toBe(204);
  await error(await mark(false, 1, undefined, "foreign"), 404, "unknown_review");
  await error(
    await f.request(`/reviews/${f.reviewId}/revisions/1`, "GET", undefined, "foreign"),
    404,
    "unknown_review",
  );
  const foreignReview = randomUUID(),
    foreignRevision = randomUUID();
  await f.db.query(async (q) => {
    await q.insert(reviews).values({
      id: foreignReview,
      ownerId: f.otherOwnerId,
      originInstanceId: f.instanceId,
      reviewKey: "foreign",
      title: "Foreign",
    });
    await q.insert(revisions).values({
      id: foreignRevision,
      ownerId: f.otherOwnerId,
      reviewId: foreignReview,
      seq: 1,
      contentKey: randomUUID(),
    });
  });
  await seed(foreignRevision, f.otherOwnerId, { oldBlob: null, newBlob: null });
  expect((await view(1, foreignReview, "foreign")).files[0]?.viewed).toBeUndefined();
  expect((await mark(true, 1, undefined, "foreign", foreignReview)).status).toBe(204);
  expect((await mark(false)).status).toBe(204);
  expect((await view(1, foreignReview, "foreign")).files[0]?.viewed).toBe("viewed");
});

test("guards reject admin and reviewer bearers, missing Origin and invalid or oversized PUT bodies", async () => {
  for (const kind of ["admin", "reviewer"] as const) {
    const token = await createToken(f.db, f.ownerId, kind);
    const response = await f.app.request(`${f.deps.config.baseUrl}/api/v1/reviews/${f.reviewId}/viewed`, {
      method: "PUT",
      headers: { Host: "127.0.0.1:3636", Authorization: `Bearer ${token.secret}`, "Content-Type": "application/json" },
      body: JSON.stringify({ revision: 1, paths: ["src/a.ts"], viewed: true }),
    });
    await error(response, kind === "admin" ? 403 : 401, kind === "admin" ? "forbidden" : "unauthorized");
  }
  await error(
    await f.app.request(`${f.deps.config.baseUrl}/api/v1/reviews/${f.reviewId}/viewed`, {
      method: "PUT",
      headers: { Host: "127.0.0.1:3636", Cookie: "recense_session=synthetic" },
      body: "{}",
    }),
    403,
    "bad_origin",
  );
  for (const body of [
    { revision: 0, paths: ["src/a.ts"], viewed: true },
    { revision: 1, paths: [], viewed: true },
    { revision: 1, paths: ["../a"], viewed: true },
  ]) {
    await error(await f.request(`/reviews/${f.reviewId}/viewed`, "PUT", body), 400, "invalid_request");
  }
  await error(
    await f.request(`/reviews/${f.reviewId}/viewed`, "PUT", { padding: "x".repeat(LIMITS.requestJsonBytes) }),
    413,
    "too_large",
  );
  expect(await marks()).toEqual([]);
});

test("unchanged blobs stay viewed; changed pairs go stale; current paths and nullable sides determine marks", async () => {
  expect((await mark()).status).toBe(204);
  await seed(await f.revision(2));
  expect((await view(2)).files[0]).toMatchObject({ viewed: "viewed", viewedOn: 1 });
  const revision3 = await f.revision(3);
  await seed(revision3, f.ownerId, { oldBlob: null });
  await f.db.query((q) =>
    q.insert(files).values({
      ownerId: f.ownerId,
      revisionId: revision3,
      path: "new.ts",
      oldPath: "src/a.ts",
      role: "diff",
      status: "renamed",
      ord: 1,
      mediaType: "text/plain",
      oldBlob,
      newBlob,
    }),
  );
  expect((await view(3)).files[0]).toMatchObject({ viewed: "stale", viewedOn: 1 });
  expect((await view(3)).files[1]).not.toHaveProperty("viewed");
  expect((await mark(true, 3)).status).toBe(204);
  expect((await view(3)).files[0]).toMatchObject({ viewed: "viewed", viewedOn: 3 });
  expect((await view(1)).files[0]).toMatchObject({ viewed: "stale", viewedOn: 3 });
  expect((await mark(true, 1)).status).toBe(204);
  expect((await view(1)).files[0]).toMatchObject({ viewed: "viewed", viewedOn: 1 });
});

test("topic batches span statement chunks", async () => {
  const rows = Array.from({ length: 501 }, (_, index) => ({
    ownerId: f.ownerId,
    revisionId: f.revisionId,
    path: `batch/${index}.ts`,
    role: "diff" as const,
    status: "mode-changed" as const,
    ord: index + 1,
    mediaType: "text/plain",
    oldBlob,
    newBlob,
  }));
  await f.db.query((q) => q.insert(files).values(rows));
  const paths = rows.map((row) => row.path);
  expect((await mark(true, 1, paths)).status).toBe(204);
  expect(await marks()).toHaveLength(paths.length);
  expect((await view()).files.filter((file) => file.viewed === "viewed")).toHaveLength(paths.length);
  expect((await mark(true, 1, paths)).status).toBe(204);
  expect(await marks()).toHaveLength(paths.length);
  expect((await mark(false, 1, paths)).status).toBe(204);
  expect(await marks()).toEqual([]);
});

test.each(["binary", "oversized"] as const)(
  "%s files are viewed only on their marked revision, even with equal nullable pairs",
  async (flag) => {
    const sides = { oldBlob: flag === "oversized" ? oldBlob : null, newBlob: null };
    await f.db.query((q) =>
      q
        .update(files)
        .set({ flag, ...sides })
        .where(and(eq(files.ownerId, f.ownerId), eq(files.revisionId, f.revisionId))),
    );
    await seed(await f.revision(2), f.ownerId, { flag, ...sides });
    // A flag in either revision is enough; removing the flag must not make an old mark trusted.
    await seed(await f.revision(3), f.ownerId, { flag: null, ...sides });
    expect((await mark()).status).toBe(204);
    expect((await view(1)).files[0]).toMatchObject({ viewed: "viewed", viewedOn: 1 });
    for (const seq of [2, 3]) expect((await view(seq)).files[0]).toMatchObject({ viewed: "stale", viewedOn: 1 });
    expect((await mark(true, 3)).status).toBe(204);
    expect((await view(3)).files[0]).toMatchObject({ viewed: "viewed", viewedOn: 3 });
    for (const seq of [1, 2]) expect((await view(seq)).files[0]).toMatchObject({ viewed: "stale", viewedOn: 3 });
  },
);

test("a deleted text file's absent new side stays viewed across unchanged revisions", async () => {
  await f.db.query((q) =>
    q
      .update(files)
      .set({ status: "deleted", newBlob: null })
      .where(and(eq(files.ownerId, f.ownerId), eq(files.revisionId, f.revisionId))),
  );
  await seed(await f.revision(2), f.ownerId, { status: "deleted", newBlob: null });
  expect((await mark()).status).toBe(204);
  for (const seq of [1, 2]) expect((await view(seq)).files[0]).toMatchObject({ viewed: "viewed", viewedOn: 1 });
});

test("a changed rename source makes equal blob pairs stale", async () => {
  await seed(await f.revision(2), f.ownerId, { status: "renamed", oldPath: "src/z.ts" });
  await seed(await f.revision(3), f.ownerId, { status: "renamed", oldPath: "src/other.ts" });
  expect((await mark()).status).toBe(204);
  expect((await view(1)).files[0]?.viewed).toBe("viewed");
  expect((await view(2)).files[0]?.viewed).toBe("stale");
  expect((await mark(true, 2)).status).toBe(204);
  expect((await view(2)).files[0]?.viewed).toBe("viewed");
  expect((await view(3)).files[0]?.viewed).toBe("stale");
  expect((await view(1)).files[0]?.viewed).toBe("stale");
});

test("the marks plan starts within the review and looks up files by revision and path", async () => {
  expect((await mark()).status).toBe(204);
  const prepare = DatabaseSync.prototype.prepare;
  const plan: string[] = [];
  vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (this: DatabaseSync, query: string) {
    const statement = prepare.call(this, query);
    if (query.includes('from "viewed_files"') && query.includes('join "files"')) {
      const all = statement.all.bind(statement);
      vi.spyOn(statement, "all").mockImplementation((...params) => {
        plan.push(
          ...prepare
            .call(this, `EXPLAIN QUERY PLAN ${query}`)
            .all(...params)
            .map((row) => String(row.detail)),
        );
        return all(...params);
      });
    }
    return statement;
  });
  await view();
  expect(plan[0]).toContain("viewed_files_owner_review_path_unique (owner_id=? AND review_id=?)");
  expect(
    plan.some((step) => step.includes("files_owner_revision_path_idx (owner_id=? AND revision_id=? AND path=?)")),
  ).toBe(true);
  expect(plan.join("\n")).not.toContain("files_owner_idx");
  expect(plan.join("\n")).not.toContain("SCAN");
});

test("viewed events reach only the owner's bus after commit, and refused PUTs emit nothing", async () => {
  const events = f.deps.events;
  if (!events) throw new Error("Missing events");
  const committed: Promise<number>[] = [];
  const owner = vi.fn(() => {
    committed.push(marks().then((rows) => rows.length));
  });
  const review = vi.fn(),
    foreign = vi.fn(),
    otherReview = vi.fn();
  const stops = [
    events.subscribe(f.ownerId, null, owner),
    events.subscribe(f.ownerId, f.reviewId, review),
    events.subscribe(f.otherOwnerId, null, foreign),
    events.subscribe(f.ownerId, randomUUID(), otherReview),
  ];
  try {
    expect((await mark()).status).toBe(204);
    expect((await mark(false)).status).toBe(204);
    expect(await Promise.all(committed)).toEqual([1, 0]);
    const event = { type: "viewed", reviewId: f.reviewId };
    expect(owner.mock.calls).toEqual([[event], [event]]);
    expect(review.mock.calls).toEqual([[event], [event]]);
    expect(foreign).not.toHaveBeenCalled();
    expect(otherReview).not.toHaveBeenCalled();
    await error(await mark(true, 1, ["missing.ts"]), 400, "invalid_request");
    await error(await mark(true, 1, undefined, "foreign"), 404, "unknown_review");
    await error(await mark(true, 1, undefined, "agent"), 403, "forbidden");
    expect(owner).toHaveBeenCalledTimes(2);
    expect(foreign).not.toHaveBeenCalled();
  } finally {
    for (const stop of stops) stop();
  }
});

const topicMark = (
  slugs = ["first"],
  viewed = true,
  revision = 1,
  who: "reviewer" | "foreign" | "agent" = "reviewer",
) => f.request(`/reviews/${f.reviewId}/viewed`, "PUT", { revision, topics: slugs, viewed }, who);

async function topicRevision(
  seq: number,
  {
    change = "",
    otherPaths = ["c.ts"],
    writeup,
  }: { change?: string; otherPaths?: string[]; writeup?: WriteupInput } = {},
) {
  const ownerId = f.ownerId;
  const revisionId = seq === 1 ? f.revisionId : await f.revision(seq);
  if (seq !== 1) await seed(revisionId, ownerId, { newBlob: change === "file" ? oldBlob : newBlob });
  const text = change === "word" ? "Read this" : "Read that";
  const source = writeup ?? {
    ...emptyWriteup,
    topics: { first: { why: `[${text}](https://example.test/${change === "link target" ? "two" : "one"})` } },
  };
  const topic = {
    slug: "first",
    title: change === "title" ? "Changed title" : "First",
    importance: 1,
    summary: change === "summary" ? "Changed summary" : "Summary",
  };
  const rendered = await renderWriteup(source, [topic]);
  const sourceBlob = await f.deps.blobs.put(ownerId, Buffer.from(JSON.stringify(source)), "application/json");
  const renderedBlob = await f.deps.blobs.put(ownerId, Buffer.from(JSON.stringify(rendered)), "application/json");
  await f.db.query(async (q) => {
    await q
      .update(writeups)
      .set({ sourceBlob, renderedBlob })
      .where(and(eq(writeups.ownerId, ownerId), eq(writeups.revisionId, revisionId)));
    await q.insert(topics).values({
      ownerId,
      revisionId,
      ...topic,
      attention: "review",
      door: "two-way",
      blastScope: "app",
      blastNote: "One service",
    });
    await q
      .update(files)
      .set({ topicSlug: "first" })
      .where(and(eq(files.ownerId, ownerId), eq(files.revisionId, revisionId)));
    await q.insert(files).values(
      ["b.ts", ...otherPaths].map((path, i) => ({
        ownerId,
        revisionId,
        path,
        topicSlug: (path === "b.ts" ? change !== "leave" : path === "c.ts" && change === "join") ? "first" : null,
        role: "diff" as const,
        ord: i + 1,
        mediaType: "text/plain",
        status: "modified" as const,
        oldBlob,
        newBlob: path === "c.ts" && change === "other file" ? oldBlob : newBlob,
      })),
    );
  });
  return { revisionId, sourceBlob };
}

test.each(["unchanged", "word", "link target", "title", "summary", "file", "join", "leave"])(
  "topic progress follows %s across revisions while each file keeps its own mark",
  async (change) => {
    await topicRevision(1);
    expect((await topicMark(["first", "first"])).status).toBe(204);
    await topicRevision(2, { change });
    const revision = await view(2);
    expect(revision.viewedTopics).toEqual([
      { slug: "first", viewedOn: 1, viewed: change === "unchanged" ? "viewed" : "stale" },
    ]);
    expect(revision.files.map((file) => file.viewed)).toEqual([
      change === "file" ? "stale" : "viewed",
      "viewed",
      undefined,
    ]);
  },
);

test("unchanged topic code stays viewed when an earlier section spends the highlighting budget", async () => {
  const writeup = { ...emptyWriteup, topics: { first: { why: "```ts\nconst value = 42;\n```" } } };
  const codeHtml = (revision: RevisionView) =>
    revision.writeup.sections.find((section) => section.key === "t-first-why")?.blocks[0]?.html;
  await topicRevision(1, { writeup });
  expect(codeHtml(await view())).toContain("shiki");
  expect((await topicMark()).status).toBe(204);

  // The renderer includes the trailing newline in each fence's byte count.
  const fence = ["```ts", "x".repeat(HIGHLIGHT_FENCE_BYTES - 1), "```"].join("\n");
  const overview = Array(HIGHLIGHT_RENDER_BYTES / HIGHLIGHT_FENCE_BYTES)
    .fill(fence)
    .join("\n\n");
  await topicRevision(2, { writeup: { ...writeup, overview } });
  const revision = await view(2);
  expect(codeHtml(revision)).toContain("<pre><code>");
  expect(revision.viewedTopics).toEqual([{ slug: "first", viewed: "viewed", viewedOn: 1 }]);
});

test("a revision without a writeup row is not_found for the view and for a topic mark", async () => {
  await topicRevision(1);
  expect((await topicMark()).status).toBe(204);
  await f.db.query((q) =>
    q.delete(writeups).where(and(eq(writeups.ownerId, f.ownerId), eq(writeups.revisionId, f.revisionId))),
  );
  expect((await f.request(`/reviews/${f.reviewId}/revisions/1`, "GET")).status).toBe(404);
  expect((await topicMark()).status).toBe(404);
});

test("an omitted topic entry counts as empty topic content", async () => {
  await topicRevision(1, { writeup: emptyWriteup });
  expect((await topicMark()).status).toBe(204);
  await topicRevision(2, { writeup: emptyWriteup });
  for (const seq of [1, 2])
    expect((await view(seq)).viewedTopics).toEqual([{ slug: "first", viewed: "viewed", viewedOn: 1 }]);
});

async function storeSource(revisionId: string, bytes: string) {
  const sourceBlob = await f.deps.blobs.put(f.ownerId, Buffer.from(bytes), "application/json");
  await f.db.query((q) =>
    q
      .update(writeups)
      .set({ sourceBlob })
      .where(and(eq(writeups.ownerId, f.ownerId), eq(writeups.revisionId, revisionId))),
  );
}

test("a stored source that fails the full schema but has readable topics still marks and views", async () => {
  await topicRevision(1);
  await storeSource(f.revisionId, JSON.stringify({ topics: { first: { why: "Read that" } } }));
  expect((await topicMark()).status).toBe(204);
  expect((await view()).viewedTopics).toEqual([{ slug: "first", viewed: "viewed", viewedOn: 1 }]);
  await storeSource(f.revisionId, JSON.stringify({ topics: { first: { why: "Read other" } } }));
  expect((await view()).viewedTopics).toEqual([{ slug: "first", viewed: "stale", viewedOn: 1 }]);
});

test("a stored source that is not JSON gives a view and a mark with absent topic content", async () => {
  await topicRevision(1);
  await storeSource(f.revisionId, "not json");
  expect((await topicMark()).status).toBe(204);
  expect((await view()).viewedTopics).toEqual([{ slug: "first", viewed: "viewed", viewedOn: 1 }]);
});

async function addMedia(revisionId: string, sha: string, path = "media/x.png", parentDocId: string | null = null) {
  await f.db.query((q) =>
    q.insert(files).values({
      ownerId: f.ownerId,
      revisionId,
      path,
      role: "asset",
      ord: 90,
      mediaType: "image/png",
      status: "added",
      newBlob: sha,
      parentDocId,
    }),
  );
}

test("a topic image in a highlighted code block keeps the topic viewed when only the highlight budget changes", async () => {
  const image = await f.deps.blobs.put(f.ownerId, Buffer.from("png-1"), "image/png");
  const writeup = {
    ...emptyWriteup,
    topics: { first: { why: '<pre><code class="language-js"><img src="media/x.png">const x = 1;</code></pre>' } },
  };
  await topicRevision(1, { writeup });
  await addMedia(f.revisionId, image);
  expect((await topicMark()).status).toBe(204);
  const fence = ["```ts", "x".repeat(HIGHLIGHT_FENCE_BYTES - 1), "```"].join("\n");
  const overview = Array(HIGHLIGHT_RENDER_BYTES / HIGHLIGHT_FENCE_BYTES)
    .fill(fence)
    .join("\n\n");
  const second = { ...writeup, overview };
  await topicRevision(2, { writeup: second });
  const revisionTwo = await f.db.read((q) =>
    q
      .select({ id: revisions.id })
      .from(revisions)
      .where(and(eq(revisions.ownerId, f.ownerId), eq(revisions.seq, 2)))
      .get(),
  );
  await addMedia(revisionTwo?.id ?? "", image);
  expect((await view(2)).viewedTopics).toEqual([{ slug: "first", viewed: "viewed", viewedOn: 1 }]);
});

test("new bytes behind a media path the topic names make it stale; a path it does not name do not", async () => {
  const one = await f.deps.blobs.put(f.ownerId, Buffer.from("png-1"), "image/png");
  const two = await f.deps.blobs.put(f.ownerId, Buffer.from("png-2"), "image/png");
  const writeup = { ...emptyWriteup, topics: { first: { why: "![Shot](media/x.png)" } } };
  await topicRevision(1, { writeup });
  await addMedia(f.revisionId, one);
  await addMedia(f.revisionId, one, "media/unused.png");
  expect((await topicMark()).status).toBe(204);
  const { revisionId } = await topicRevision(2, { writeup });
  await addMedia(revisionId, one);
  await addMedia(revisionId, two, "media/unused.png");
  expect((await view(2)).viewedTopics).toEqual([{ slug: "first", viewed: "viewed", viewedOn: 1 }]);
  const third = await topicRevision(3, { writeup });
  await addMedia(third.revisionId, two);
  await addMedia(third.revisionId, one, "media/unused.png");
  expect((await view(3)).viewedTopics).toEqual([{ slug: "first", viewed: "stale", viewedOn: 1 }]);
});

test("a pin edit makes a viewed topic stale only for an image in its Markdown", async () => {
  const image = await f.deps.blobs.put(f.ownerId, Buffer.from("same bytes"), "image/png");
  const revision = async (seq: number, title: string, unused: string) => {
    const writeup = {
      ...emptyWriteup,
      topics: { first: { why: "![Shot](media/x.png)" } },
      mediaPins: [
        { path: "media/x.png", pins: [{ x: 1, y: 2, note: title }] },
        { path: "media/unused.png", pins: [{ x: 1, y: 2, note: unused }] },
      ],
    };
    const { revisionId } = await topicRevision(seq, { writeup });
    await addMedia(revisionId, image);
    await addMedia(revisionId, image, "media/unused.png");
  };
  await revision(1, "Save", "Close");
  expect((await topicMark()).status).toBe(204);
  await revision(2, "Save", "Cancel");
  expect((await view(2)).viewedTopics).toEqual([{ slug: "first", viewed: "viewed", viewedOn: 1 }]);
  await revision(3, "Apply", "Cancel");
  expect((await view(3)).viewedTopics).toEqual([{ slug: "first", viewed: "stale", viewedOn: 1 }]);
});

test("the revision reads the writeup source only when comparing a declared topic mark", async () => {
  const { sourceBlob } = await topicRevision(1);
  const get = vi.spyOn(f.deps.blobs, "get");
  await view();
  expect(get).not.toHaveBeenCalledWith(f.ownerId, sourceBlob, expect.anything());
  expect((await topicMark()).status).toBe(204);
  get.mockClear();
  await view();
  expect(get).toHaveBeenCalledWith(f.ownerId, sourceBlob, expect.anything());
});

test("a summary change alone makes Other changes stale while its files stay viewed", async () => {
  for (const seq of [1, 2]) {
    const { revisionId } = await topicRevision(seq);
    await f.db.query((q) =>
      q.insert(topics).values({
        ...OTHER_TOPIC,
        ownerId: f.ownerId,
        revisionId,
        importance: 100,
        summary: seq === 1 ? "Original" : "Updated",
      }),
    );
    if (seq === 1) {
      expect((await topicMark(["other"])).status).toBe(204);
      expect((await view()).viewedTopics).toEqual([{ slug: "other", viewed: "viewed", viewedOn: 1 }]);
    }
  }
  const revision = await view(2);
  expect(revision.viewedTopics).toEqual([{ slug: "other", viewed: "stale", viewedOn: 1 }]);
  expect(revision.files.find((file) => file.path === "c.ts")?.viewed).toBe("viewed");
});

test.each(["other file", "add", "join"])("Other changes goes stale after %s", async (change) => {
  await topicRevision(1, { otherPaths: ["c.ts", "d.ts"] });
  expect((await topicMark(["other"])).status).toBe(204);
  await topicRevision(2, { change, otherPaths: change === "add" ? ["c.ts", "d.ts", "e.ts"] : ["c.ts", "d.ts"] });
  const revision = await view(2);
  expect(revision.viewedTopics).toEqual([{ slug: "other", viewed: "stale", viewedOn: 1 }]);
  const other = revision.files.filter((file) => file.topic !== "first");
  expect(other.map(({ path, viewed }) => [path, viewed])).toEqual([
    ...(change === "join" ? [] : [["c.ts", change === "other file" ? "stale" : "viewed"]]),
    ["d.ts", "viewed"],
    ...(change === "add" ? [["e.ts", undefined]] : []),
  ]);
});

test("a review binned while its topic writeup is being read refuses the prepared marks", async () => {
  await topicRevision(1);
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const get = f.deps.blobs.get.bind(f.deps.blobs);
  vi.spyOn(f.deps.blobs, "get").mockImplementationOnce(async (...args) => {
    started.resolve();
    await resume.promise;
    return get(...args);
  });
  const transaction = vi.spyOn(f.db, "transaction");
  const pending = topicMark();
  try {
    await started.promise;
    expect(transaction).not.toHaveBeenCalled();
    await f.db.transaction((q) =>
      q
        .update(reviews)
        .set({ binnedAt: f.deps.now() })
        .where(and(eq(reviews.ownerId, f.ownerId), eq(reviews.id, f.reviewId))),
    );
  } finally {
    resume.resolve();
    await pending;
  }
  await error(await pending, 409, "review_in_bin");
  expect(await marks()).toEqual([]);
});

test("topic marks are shared with a second reviewer device and unmark atomically with files", async () => {
  await topicRevision(1);
  expect((await topicMark()).status).toBe(204);
  const deviceId = randomUUID();
  await f.db.query((q) =>
    q.insert(devices).values({ id: deviceId, ownerId: f.ownerId, kind: "browser", name: "Second" }),
  );
  const now = f.deps.now();
  const token = await createToken(f.db, f.ownerId, "reviewer", { deviceId, now, expiresAt: now + SESSION_MS });
  const response = await f.app.request(`${f.deps.config.baseUrl}/api/v1/reviews/${f.reviewId}/revisions/1`, {
    headers: { Host: "127.0.0.1:3636", Cookie: `recense_session=${token.secret}` },
  });
  const seen = RevisionView.parse(await response.json());
  expect(seen.viewedTopics).toEqual([{ slug: "first", viewed: "viewed", viewedOn: 1 }]);
  expect(seen.files.map((file) => file.viewed)).toEqual(["viewed", "viewed", undefined]);
  expect((await mark(false)).status).toBe(204);
  expect((await view()).viewedTopics).toEqual([]);
  expect((await mark()).status).toBe(204);
  expect((await view()).viewedTopics).toEqual([]);
  expect((await topicMark(["first", "other"])).status).toBe(204);
  expect((await topicMark(["first"], false)).status).toBe(204);
  const other = await view();
  expect(other.viewedTopics).toEqual([{ slug: "other", viewed: "viewed", viewedOn: 1 }]);
  expect(other.files.map((file) => file.viewed)).toEqual([undefined, undefined, "viewed"]);
});

test("invalid or unauthorized topic writes refuse the entire batch", async () => {
  await error(await topicMark(["other", "missing"]), 400, "invalid_request");
  await error(await topicMark(["other"], true, 1, "foreign"), 404, "unknown_review");
  await error(await topicMark(["other"], true, 1, "agent"), 403, "forbidden");
  await error(
    await f.request(`/reviews/${f.reviewId}/viewed`, "PUT", {
      topics: ["other"],
      paths: ["missing"],
      revision: 1,
      viewed: true,
    }),
    400,
    "invalid_request",
  );
  expect((await view()).viewedTopics).toEqual([]);
  expect(await marks()).toEqual([]);
});

test("review deletion removes topic marks", async () => {
  expect((await topicMark(["other"])).status).toBe(204);
  expect((await view()).viewedTopics).toHaveLength(1);
  expect((await f.request(`/reviews/${f.reviewId}`, "DELETE")).status).toBe(204);
  expect(
    await f.db.read((q) =>
      q
        .select()
        .from(viewedTopics)
        .where(and(eq(viewedTopics.ownerId, f.ownerId), eq(viewedTopics.reviewId, f.reviewId))),
    ),
  ).toEqual([]);
  await f.blobCleanup();
});

test("export omits reviewer marks", async () => {
  expect((await topicMark(["other"])).status).toBe(204);
  const bundle = await f.db.transaction((q) =>
    snapshot(q, f.ownerId, f.instanceId, f.reviewId, "https://example.test", f.deps.now(), true),
  );
  expect(bundle.kind).toBe("bundle");
  if (bundle.kind === "bundle") expect(bundle.json).not.toMatch(/viewed|digest/);
});

test("Other and an empty declared topic mark independently", async () => {
  await topicRevision(1);
  await f.db.query((q) =>
    q.insert(topics).values({
      ownerId: f.ownerId,
      revisionId: f.revisionId,
      slug: "empty",
      title: "Empty",
      importance: 2,
      summary: "",
    }),
  );
  expect((await topicMark(["other", "empty"])).status).toBe(204);
  const marked = await view();
  expect(marked.viewedTopics.map(({ slug, viewed }) => [slug, viewed]).sort()).toEqual([
    ["empty", "viewed"],
    ["other", "viewed"],
  ]);
  expect(marked.files.map((file) => file.viewed)).toEqual([undefined, undefined, "viewed"]);
  await topicRevision(2);
  expect((await view(2)).viewedTopics).toEqual([{ slug: "other", viewed: "viewed", viewedOn: 1 }]);
});
