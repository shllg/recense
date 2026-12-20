import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import { expect, test, vi } from "vitest";
import { changeAgentItemTags } from "../../db/repo/agent-item-tags.ts";
import { addItemTag, createTag } from "../../db/repo/tags.ts";
import { files, repos, reviews, revisions } from "../../db/schema.ts";
import { classicPdf } from "../../test/pdf.ts";
import { directFixture } from "../direct-test-support.ts";
import { checkBundleWriteups, snapshot } from "./bundle.ts";

test("the bundle check uses scanned target indices and reads uncovered sources", async () => {
  const f = await directFixture();
  const { reviewId } = (await f.publish()).result;
  const { db, ownerId, instance } = await f.reviewer();
  const snap = await db.transaction((q) =>
    snapshot(q, ownerId, instance.id, reviewId, `https://hub.example/r/${reviewId}`, Date.now(), false),
  );
  if (snap.kind !== "bundle") throw new Error("Missing bundle");
  const [writeup] = snap.bundle.writeups;
  if (!writeup) throw new Error("Missing writeup");
  const readBlob = vi.fn(async (_hash: string) => Buffer.from("{}"));
  const scanned = new Map([[writeup.sourceBlob, { newsIndex: 2, mediaPins: false }]]);
  await expect(checkBundleWriteups(snap.bundle, [], readBlob, scanned)).rejects.toThrow(
    "writeup.newInRevision.2: Update the hub and retry.",
  );
  expect(readBlob).not.toHaveBeenCalled();

  scanned.set(writeup.sourceBlob, { newsIndex: -1, mediaPins: false });
  await checkBundleWriteups(snap.bundle, [], readBlob, scanned);
  expect(readBlob).not.toHaveBeenCalled();
  scanned.clear();
  await checkBundleWriteups(snap.bundle, [], readBlob, scanned);
  expect(readBlob.mock.calls).toEqual([[writeup.sourceBlob]]);
});

test.each([false, true])("a hub without a bin never receives a binned snapshot (resend: %s)", async (resend) => {
  const fixture = await directFixture();
  const { result } = await fixture.publish();
  const server = await fixture.reviewer();
  const movedToUrl = `https://hub.example/r/${result.reviewId}`;
  const where = and(eq(reviews.ownerId, server.ownerId), eq(reviews.id, result.reviewId));
  await server.db.query((q) =>
    q
      .update(reviews)
      .set({ binnedAt: Date.now(), movedToUrl: resend ? movedToUrl : null })
      .where(where),
  );
  const before = await server.db.read((q) => q.select().from(reviews).where(where).get());
  const exported = await server.db.transaction((q) =>
    snapshot(q, server.ownerId, server.instance.id, result.reviewId, movedToUrl, Date.now(), false),
  );
  expect(exported).toEqual({ kind: "skipped" });
  expect(await server.db.read((q) => q.select().from(reviews).where(where).get())).toEqual(before);
});

test("attach omits the tag field for an item with only reviewer contributions", async () => {
  const fixture = await directFixture();
  const { result } = await fixture.publish();
  const { ownerId, db, instance } = await fixture.reviewer();
  const { tag } = await createTag(ownerId, db, "Synthetic local tag", Date.now());
  await addItemTag(ownerId, db, result.reviewId, tag.id, Date.now());
  const exported = await db.transaction((q) =>
    snapshot(q, ownerId, instance.id, result.reviewId, `https://hub.example/r/${result.reviewId}`, Date.now(), false),
  );
  if (exported.kind !== "bundle") throw new Error("Missing bundle");
  expect(exported.json).not.toContain(tag.id);
  expect(exported.json).not.toContain(tag.name);
  expect(JSON.parse(exported.json)).not.toHaveProperty("agentTags");
  expect(exported.bundle).not.toHaveProperty("tags");
  expect(exported.bundle.review).not.toHaveProperty("tags");
});

test("attach exports agent contributions by name in key order and checks support again on resend", async () => {
  const fixture = await directFixture();
  const { result } = await fixture.publish();
  const { ownerId, db, instance } = await fixture.reviewer();
  const id = result.reviewId;
  const now = Date.now();
  const { tag: shared } = await createTag(ownerId, db, "Zebra", now);
  await addItemTag(ownerId, db, id, shared.id, now);
  await db.transaction((q) =>
    changeAgentItemTags(ownerId, q, instance.id, id, { add: ["zebra", "apple"], remove: [] }, now),
  );
  const movedToUrl = `https://hub.example/r/${id}`;
  const capture = (supported: boolean) =>
    db.transaction((q) => snapshot(q, ownerId, instance.id, id, movedToUrl, now, false, false, supported));
  const exported = await capture(true);
  if (exported.kind !== "bundle") throw new Error("Missing bundle");
  expect(JSON.parse(exported.json).agentTags).toEqual(["apple", "Zebra"]);
  expect(exported.json).not.toContain(shared.id);
  expect(await capture(false)).toEqual({ kind: "unsupportedAgentTags" });
  expect(await capture(true)).toMatchObject({ kind: "bundle", resend: true });
});

test.each(["Orchard", ".git", null])(
  "export preserves the review's project %s separately from its repo",
  async (project) => {
    const fixture = await directFixture();
    const { result } = await fixture.publish();
    const server = await fixture.reviewer();
    await server.db.query(async (q) => {
      const repo = await q
        .insert(repos)
        .values({ ownerId: server.ownerId, key: "b".repeat(64), name: "Original" })
        .returning()
        .get();
      if (!repo) throw new Error("missing repo");
      await q
        .update(reviews)
        .set({ project, repoId: repo.id })
        .where(and(eq(reviews.ownerId, server.ownerId), eq(reviews.id, result.reviewId)));
    });
    const exported = await server.db.transaction((q) =>
      snapshot(
        q,
        server.ownerId,
        server.instance.id,
        result.reviewId,
        `https://hub.example/r/${result.reviewId}`,
        Date.now(),
        false,
      ),
    );
    if (exported.kind !== "bundle") throw new Error("missing bundle");
    expect(exported.bundle.review).toMatchObject({ project, repo: { name: "Original" } });
    expect(JSON.parse(exported.json).review.project).toBe(project);
  },
);

test("attach serializes side hashes only on flagged files", async () => {
  const fixture = await directFixture();
  const { result } = await fixture.publish();
  const { db, ownerId, instance } = await fixture.reviewer();
  const oldHash = "a".repeat(64);
  const newHash = "b".repeat(64);
  const exported = await db.transaction(async (q) => {
    const revision = await q
      .select({ id: revisions.id })
      .from(revisions)
      .where(
        and(
          eq(revisions.ownerId, ownerId),
          eq(revisions.reviewId, result.reviewId),
          eq(revisions.seq, result.revision),
        ),
      )
      .get();
    if (!revision) throw new Error("Missing revision");
    await q.insert(files).values({
      ownerId,
      revisionId: revision.id,
      role: "diff",
      status: "modified",
      ord: 1,
      mediaType: "text/plain",
      path: "data.bin",
      flag: "binary",
      oldHash,
      newHash,
    });
    return snapshot(
      q,
      ownerId,
      instance.id,
      result.reviewId,
      `https://hub.example/r/${result.reviewId}`,
      Date.now(),
      false,
    );
  });
  if (exported.kind !== "bundle") throw new Error("Missing bundle");
  const [doc, flagged] = JSON.parse(exported.json).files;
  expect(doc).toMatchObject({ role: "doc", flag: null });
  expect(doc).not.toHaveProperty("oldHash");
  expect(doc).not.toHaveProperty("newHash");
  expect(flagged).toMatchObject({ path: "data.bin", oldHash, newHash });
});

test("export rows keep doc titles but omit recomputable headings", async () => {
  const fixture = await directFixture();
  await writeFile(join(fixture.source, "plan.md"), "# Named\n\n## Part\n\n## Glossary\n\n- **Part:** A piece.\n");
  const { result } = await fixture.publish();
  const server = await fixture.reviewer();
  expect(
    (await server.request(`/reviews/${result.reviewId}/sends`, { kind: "approve", revision: result.revision })).status,
  ).toBe(201);
  const exported = await server.db.transaction((q) =>
    snapshot(
      q,
      server.ownerId,
      server.instance.id,
      result.reviewId,
      `https://hub.example/r/${result.reviewId}`,
      Date.now(),
      false,
    ),
  );
  if (exported.kind !== "bundle") throw new Error("missing bundle");
  expect(exported.bundle.review).not.toHaveProperty("approvedAt");
  expect(JSON.parse(exported.json).review).not.toHaveProperty("approvedAt");
  expect(exported.bundle.files[0]?.title).toBe("Named");
  expect(exported.bundle.files[0]).not.toHaveProperty("headings");
  expect(JSON.parse(exported.json).files[0]).not.toHaveProperty("headings");
  // Glossary terms are recomputed on import too, so they never travel in the bundle.
  expect(exported.bundle.files[0]).not.toHaveProperty("terms");
  expect(JSON.parse(exported.json).files[0]).not.toHaveProperty("terms");
});

test("export carries stored HTML appearance and explicit nulls for every other file row", async () => {
  const fixture = await directFixture();
  const appearances = [
    { path: "custom.html", look: "custom", colorScheme: null },
    { path: "unclassified.html", look: null, colorScheme: null },
    { path: "light.html", look: "recense", colorScheme: "light" },
    { path: "auto.html", look: "recense", colorScheme: null },
    { path: "plan.md", look: null, colorScheme: null },
    { path: "source.html", look: null, colorScheme: null },
  ] as const;
  for (const { path } of appearances)
    await writeFile(join(fixture.source, path), "<style>p{color:#222}</style><p>Synthetic plan</p>");
  await writeFile(
    fixture.manifest,
    JSON.stringify({
      version: 1,
      title: "Synthetic appearance export",
      topics: [],
      files: appearances.map(({ path }) => ({
        path,
        role: "doc",
        ...(path === "source.html" ? { view: "source" } : {}),
      })),
      writeup: { overview: "", tldr: "", decisions: null, topics: {} },
    }),
  );
  const { result } = await fixture.publish();
  const server = await fixture.reviewer();
  // Simulate stored looks from before the default changed, without marks in the source.
  for (const { path, look, colorScheme } of appearances)
    if (path !== "plan.md" && path !== "source.html")
      await server.db.query((q) =>
        q
          .update(files)
          .set({ look, colorScheme })
          .where(and(eq(files.ownerId, server.ownerId), eq(files.path, path))),
      );
  const exported = await server.db.transaction((q) =>
    snapshot(
      q,
      server.ownerId,
      server.instance.id,
      result.reviewId,
      `https://hub.example/r/${result.reviewId}`,
      Date.now(),
      false,
    ),
  );
  if (exported.kind !== "bundle") throw new Error("missing bundle");
  const appearance = ({ path, look, colorScheme }: (typeof exported.bundle.files)[number]) => ({
    path,
    look,
    colorScheme,
  });
  expect(exported.bundle.files.map(appearance)).toEqual(appearances);
  // What goes to the hub spells the recense look as 0.17 hubs read it.
  expect(JSON.parse(exported.json).files.map(appearance)).toEqual(
    appearances.map((entry) => ({ ...entry, look: entry.look === "recense" ? "emend" : entry.look })),
  );
});

test.each([
  [false, null],
  [true, "2026-11-04T10:00:00.000Z"],
])("export carries binnedAt of a binned review (binned: %s)", async (binned, expected) => {
  const fixture = await directFixture();
  const { result } = await fixture.publish();
  const server = await fixture.reviewer();
  if (binned)
    await server.db.query((q) =>
      q
        .update(reviews)
        .set({ binnedAt: Date.parse("2026-11-04T10:00:00.000Z") })
        .where(and(eq(reviews.ownerId, server.ownerId), eq(reviews.id, result.reviewId))),
    );
  const exported = await server.db.transaction((q) =>
    snapshot(
      q,
      server.ownerId,
      server.instance.id,
      result.reviewId,
      `https://hub.example/r/${result.reviewId}`,
      Date.now(),
      true,
    ),
  );
  if (exported.kind !== "bundle") throw new Error("missing bundle");
  expect(exported.bundle.review.binnedAt).toBe(expected);
  expect(JSON.parse(exported.json).review.binnedAt).toBe(expected);
});

test("attach carries the stored intent review id even before the intent review is copied", async () => {
  const fixture = await directFixture();
  const { result } = await fixture.publish();
  const server = await fixture.reviewer();
  const intentReviewId = randomUUID();
  await server.db.query((q) =>
    q
      .update(reviews)
      .set({ intentReviewId })
      .where(and(eq(reviews.ownerId, server.ownerId), eq(reviews.id, result.reviewId))),
  );
  const exported = await server.db.transaction((q) =>
    snapshot(
      q,
      server.ownerId,
      server.instance.id,
      result.reviewId,
      `https://hub.example/r/${result.reviewId}`,
      Date.now(),
      false,
    ),
  );
  if (exported.kind !== "bundle") throw new Error("missing bundle");
  expect(exported.bundle.review.intentReviewId).toBe(intentReviewId);
  expect(JSON.parse(exported.json).review.intentReviewId).toBe(intentReviewId);
});

test("attach includes PDF rows and blob references only for a hub that carries resources", async () => {
  const f = await directFixture();
  await writeFile(join(f.source, "spec.pdf"), classicPdf());
  await writeFile(join(f.source, "plan.md"), "[Spec](spec.pdf)");
  const { result } = await f.publish();
  const { db, ownerId, instance } = await f.reviewer();
  const exportFor = (supported: boolean) =>
    db.transaction((q) =>
      snapshot(
        q,
        ownerId,
        instance.id,
        result.reviewId,
        `https://hub.example/r/${result.reviewId}`,
        Date.now(),
        true,
        true,
        true,
        supported,
      ),
    );
  expect(await exportFor(false)).toEqual({ kind: "unsupportedResources" });
  const current = await exportFor(true);
  if (current.kind !== "bundle") throw new Error("Missing bundle");
  expect(current.resend).toBe(false);
  expect(current.bundle.files.map((file) => file.path)).toEqual(["plan.md", "spec.pdf"]);
  expect(current.bundle.files[1]?.newBlob).toBeTruthy();
});
