import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { expect, onTestFinished, test } from "vitest";
import { migrate } from "./migrate.ts";
import { MIGRATIONS } from "./migrations.gen.ts";
import { comments, contributors, picks, reviews, revisions, sends, threads } from "./schema.ts";
import { testDb } from "./test-support.ts";

test("the picks migration only adds a table and indexes and keeps comment and Send references scoped", async () => {
  const migration = MIGRATIONS.find(({ tag }) => tag.startsWith("0044_"));
  expect(migration?.statements.map((s) => s.split(" ").slice(0, 2).join(" "))).toEqual([
    "CREATE TABLE",
    "CREATE INDEX",
    "CREATE INDEX",
  ]);
  const f = await testDb();
  onTestFinished(() => f.cleanup());
  expect(await migrate(f.db)).toBe(0);
  const { ownerId, otherOwnerId, instanceId } = f;
  const reviewId = randomUUID(),
    revisionId = randomUUID(),
    threadId = randomUUID(),
    commentId = randomUUID(),
    contributorId = randomUUID(),
    sendId = randomUUID();
  const scope = { ownerId, reviewId };
  const questionId = "fruit";
  const foreignKey = { cause: { message: expect.stringContaining("FOREIGN KEY constraint failed") } };
  await f.db.query(async (q) => {
    await q
      .insert(reviews)
      .values({ id: reviewId, ownerId, originInstanceId: instanceId, reviewKey: reviewId, title: "Garden" });
    await q.insert(revisions).values({ ...scope, id: revisionId, seq: 1, contentKey: randomUUID() });
    await q.insert(threads).values({
      ...scope,
      id: threadId,
      target: { kind: "question", questionId, path: "fruit.json" },
      createdRevisionId: revisionId,
    });
    await q.insert(contributors).values({ ...scope, id: contributorId, name: "Synthetic tablet", label: "Garden" });
    await q
      .insert(comments)
      .values({ ...scope, id: commentId, threadId, author: "contributor", contributorId, body: "In season." });
    await q.insert(sends).values({ ...scope, id: sendId, revisionId, kind: "go", mode: "explain" });
    const row = {
      ...scope,
      commentId,
      questionId,
      choices: [{ id: "pear", label: "Pear" }],
      fingerprint: "a".repeat(64),
      sendId,
    };
    for (const patch of [{ ownerId: otherOwnerId, sendId: null }, { reviewId: randomUUID() }, { sendId: randomUUID() }])
      await expect(
        q
          .insert(picks)
          .values({ ...row, ...patch })
          .run(),
      ).rejects.toMatchObject(foreignKey);
    await q.insert(picks).values(row);
    await expect(q.insert(picks).values(row).run()).rejects.toMatchObject({
      cause: { message: expect.stringContaining("UNIQUE constraint failed") },
    });
    expect(await q.values(sql`PRAGMA foreign_key_check`)).toEqual([]);
  });
});
