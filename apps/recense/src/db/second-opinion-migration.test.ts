import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { expect, test } from "vitest";
import { openDb } from "./client.ts";
import { migrate } from "./migrate.ts";
import { MIGRATIONS } from "./migrations.gen.ts";
import { comments, contributors, grants, reviews, revisions, threads, tokens } from "./schema.ts";
import { testDb } from "./test-support.ts";

test("the second-opinion rebuild preserves all comment fields and insertion order", async () => {
  const dir = await mkdtemp(join(tmpdir(), "recense-second-opinion-"));
  const db = openDb(join(dir, "test.db"));
  try {
    await db.transaction(async (q) => {
      await q.exec(
        "CREATE TABLE __recense_migrations (hash text primary key, tag text not null, applied_at integer not null)",
      );
      // The first generated migration adds the nullable column so the rebuild can copy it.
      for (const migration of MIGRATIONS.filter((m) => m.tag < "0042")) {
        for (const statement of migration.statements) await q.exec(statement);
        await q.run(sql`INSERT INTO __recense_migrations VALUES (${migration.hash}, ${migration.tag}, 0)`);
      }
      await q.exec(`INSERT INTO owners VALUES ('owner');
        INSERT INTO instances (id, name) VALUES ('origin', 'Synthetic');
        INSERT INTO reviews (id, owner_id, origin_instance_id, review_key, title, created_at, updated_at)
          VALUES ('item', 'owner', 'origin', 'key', 'Synthetic', 1, 1);
        INSERT INTO revisions (id, owner_id, review_id, seq, content_key, created_at)
          VALUES ('revision', 'owner', 'item', 1, 'key', 1);
        INSERT INTO threads (id, owner_id, review_id, created_revision_id, target, question_id, created_at, updated_at)
          VALUES ('thread', 'owner', 'item', 'revision', '{"kind":"question","path":"ask.json","questionId":"pick"}', 'pick', 1, 1);
        INSERT INTO sends (id, owner_id, review_id, revision_id, kind, mode, created_at)
          VALUES ('send', 'owner', 'item', 'revision', 'go', 'fix-clear', 5);`);
      const answer = JSON.stringify({ choices: [{ id: "blue", label: "Blue" }], fingerprint: "a".repeat(64) });
      await q.run(sql`INSERT INTO comments
        (id, owner_id, review_id, thread_id, author, body, answer, outcome, send_id, created_at, updated_at)
        VALUES ('sent', 'owner', 'item', 'thread', 'user', '', ${answer}, null, 'send', 3, 4),
               ('reply', 'owner', 'item', 'thread', 'agent', 'Kept blue.', null, 'held', null, 6, 6),
               ('draft', 'owner', 'item', 'thread', 'user', '  Still blue.  ', ${answer}, null, null, 2, 8)`);
    });
    const snapshot = () =>
      db.read((q) =>
        q.values(sql`
      SELECT id, owner_id, review_id, thread_id, author, body, answer, outcome, send_id, created_at, updated_at
      FROM comments WHERE owner_id = 'owner' ORDER BY rowid`),
      );
    const before = await snapshot();
    expect(before).toHaveLength(3);
    expect(await migrate(db)).toBe(MIGRATIONS.filter((m) => m.tag >= "0042").length);
    expect(await migrate(db)).toBe(0);
    expect(await snapshot()).toEqual(before);
    await db.query(async (q) => {
      expect(await q.values(sql`SELECT contributor_id FROM comments WHERE owner_id = 'owner'`)).toEqual([
        [null],
        [null],
        [null],
      ]);
      expect(await q.values(sql`PRAGMA foreign_keys`)).toEqual([[1]]);
      expect(await q.values(sql`PRAGMA foreign_key_check`)).toEqual([]);
    });
  } finally {
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

const foreignKey = { cause: { message: expect.stringContaining("FOREIGN KEY constraint failed") } };
const unique = { cause: { message: expect.stringContaining("UNIQUE constraint failed") } };
const contributorCheck = {
  cause: { message: expect.stringContaining("CHECK constraint failed: comments_contributor_check") },
};

test("grant, contributor and comment references stay within the owner and item", async () => {
  const ctx = await testDb();
  const { ownerId, otherOwnerId, instanceId } = ctx;
  const reviewId = randomUUID(),
    otherReviewId = randomUUID(),
    revisionId = randomUUID(),
    threadId = randomUUID();
  const createdBy = randomUUID(),
    tokenId = randomUUID(),
    foreignToken = randomUUID();
  try {
    await ctx.db.query(async (q) => {
      await q.insert(reviews).values(
        [reviewId, otherReviewId].map((id) => ({
          id,
          ownerId,
          originInstanceId: instanceId,
          reviewKey: id,
          title: "Synthetic",
        })),
      );
      await q.insert(revisions).values({ id: revisionId, ownerId, reviewId, seq: 1, contentKey: randomUUID() });
      await q
        .insert(threads)
        .values({ id: threadId, ownerId, reviewId, target: { kind: "review" }, createdRevisionId: revisionId });
      await q.insert(tokens).values([
        { id: createdBy, ownerId, kind: "reviewer", name: "Browser", secretHash: "a".repeat(64) },
        { id: foreignToken, ownerId: otherOwnerId, kind: "reviewer", name: "Other", secretHash: "b".repeat(64) },
        { id: tokenId, ownerId, kind: "agent", name: "Laptop", secretHash: "c".repeat(64), instanceId },
      ]);
      const grant: typeof grants.$inferInsert = {
        ownerId,
        reviewId,
        createdBy,
        codeHash: "d".repeat(64),
        scopes: ["comment"],
        expiresAt: 100,
      };
      await expect(
        q
          .insert(grants)
          .values({ ...grant, createdBy: foreignToken })
          .run(),
      ).rejects.toMatchObject(foreignKey);
      await expect(
        q
          .insert(grants)
          .values({ ...grant, ownerId: otherOwnerId, createdBy: foreignToken })
          .run(),
      ).rejects.toMatchObject(foreignKey);
      const grantId = randomUUID();
      await q.insert(grants).values({ ...grant, id: grantId });
      await expect(q.insert(grants).values(grant).run()).rejects.toMatchObject(unique);

      const imported = { ownerId, reviewId, name: "Laptop", label: "Routing" };
      const contributor = { ...imported, grantId, tokenId };
      const contributorId = randomUUID(),
        otherId = randomUUID();
      await q.insert(contributors).values({ ...contributor, id: contributorId });
      await expect(q.insert(contributors).values(contributor).run()).rejects.toMatchObject(unique);
      await expect(
        q
          .insert(contributors)
          .values({ ...contributor, reviewId: otherReviewId, label: "Other" })
          .run(),
      ).rejects.toMatchObject(foreignKey);
      await expect(
        q
          .insert(contributors)
          .values({ ...imported, ownerId: otherOwnerId })
          .run(),
      ).rejects.toMatchObject(foreignKey);
      await q.insert(contributors).values([imported, imported, { ...imported, id: otherId, reviewId: otherReviewId }]);

      const base = { ownerId, reviewId, threadId, body: "Check retries." };
      const comment = { ...base, author: "contributor" as const };
      await expect(q.insert(comments).values(comment).run()).rejects.toMatchObject(contributorCheck);
      for (const author of ["user", "agent"] as const)
        await expect(
          q
            .insert(comments)
            .values({ ...base, author, contributorId })
            .run(),
        ).rejects.toMatchObject(contributorCheck);
      for (const invalid of [randomUUID(), otherId])
        await expect(
          q
            .insert(comments)
            .values({ ...comment, contributorId: invalid })
            .run(),
        ).rejects.toMatchObject(foreignKey);
      await q.insert(comments).values({ ...comment, contributorId });
      expect(await q.values(sql`PRAGMA foreign_key_check`)).toEqual([]);
    });
  } finally {
    await ctx.cleanup();
  }
});
