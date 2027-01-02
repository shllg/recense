import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { expect, test, vi } from "vitest";
import { openDb } from "./client.ts";
import { migrate } from "./migrate.ts";
import { MIGRATIONS } from "./migrations.gen.ts";

vi.mock("./migrations.gen.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./migrations.gen.ts")>();
  return { MIGRATIONS: [...actual.MIGRATIONS] };
});

// migrate() uses one transaction: foreign_keys is a no-op there, so table rebuilds fail with foreign-key children.
// Dedicated tests cover the childless tables rebuilt by 0001 (pairings), 0018, 0019 and 0032 (settings)
// and 0042 (comments).
test.each(
  MIGRATIONS.filter(
    ({ tag }) => tag.slice(0, 4) > "0001" && !["0018", "0019", "0032", "0042"].includes(tag.slice(0, 4)),
  ),
)("$tag avoids foreign_keys pragmas and table rebuilds", ({ statements }) => {
  const source = statements.join("\n");
  expect(source).not.toMatch(/\bPRAGMA\s+foreign_keys\b/i);
  expect(source).not.toMatch(/__new_/i);
});

test("the embedded migrations exactly match the generated journal and SQL", async () => {
  const root = new URL("../../drizzle/", import.meta.url);
  const journal = JSON.parse(await readFile(new URL("meta/_journal.json", root), "utf8")) as {
    entries: { tag: string; when: number }[];
  };
  const expected = await Promise.all(
    journal.entries.map(async ({ tag, when }) => {
      const source = await readFile(new URL(`${tag}.sql`, root), "utf8");
      return {
        tag,
        when,
        hash: createHash("sha256").update(source).digest("hex"),
        statements: source
          .split("--> statement-breakpoint")
          .map((part) => part.trim())
          .filter(Boolean),
      };
    }),
  );
  expect(MIGRATIONS).toEqual(expected);
});

test("migrations apply to an empty file and a second run applies nothing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "recense-migrations-"));
  const db = openDb(join(dir, "recense.db"));
  try {
    expect(await migrate(db)).toBe(MIGRATIONS.length);
    expect(await migrate(db)).toBe(0);
    expect(await db.query((q) => q.values(sql`select count(*) from __recense_migrations`))).toEqual([
      [MIGRATIONS.length],
    ]);
    const tables = await db.query((q) =>
      q.values<string[]>(
        sql`select name from sqlite_schema where type = 'table' and name not like 'sqlite_%' order by name`,
      ),
    );
    expect(tables.flat()).toEqual([
      "__recense_migrations",
      "agent_notes",
      "agent_waiters",
      "blob_cleanups",
      "blobs",
      "changed_blocks",
      "comments",
      "contributors",
      "deliveries",
      "devices",
      "diff_images",
      "doc_assets",
      "files",
      "grants",
      "instances",
      "item_tags",
      "item_view_preferences",
      "item_views",
      "owners",
      "pairings",
      "picks",
      "placements",
      "question_sets",
      "repos",
      "review_group_members",
      "review_groups",
      "review_pins",
      "review_tombstones",
      "reviews",
      "revision_questions",
      "revisions",
      "sends",
      "settings",
      "tags",
      "threads",
      "tokens",
      "topics",
      "viewed_files",
      "viewed_topics",
      "writeups",
    ]);
  } finally {
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("the questions migration preserves existing threads and comments", async () => {
  const dir = await mkdtemp(join(tmpdir(), "recense-question-migration-"));
  const db = openDb(join(dir, "state.db"));
  try {
    await db.transaction(async (q) => {
      await q.exec(
        "create table __recense_migrations (hash text primary key, tag text not null, applied_at integer not null)",
      );
      for (const migration of MIGRATIONS.filter((m) => m.tag < "0039")) {
        for (const statement of migration.statements) await q.exec(statement);
        await q.run(sql`insert into __recense_migrations values (${migration.hash},${migration.tag},1)`);
      }
      await q.exec(`insert into owners(id) values ('owner');
        insert into instances(id,name) values ('origin','Synthetic');
        insert into reviews(id,owner_id,origin_instance_id,review_key,title,created_at,updated_at) values ('review','owner','origin','key','Synthetic',1,1);
        insert into revisions(id,owner_id,review_id,seq,content_key,created_at) values ('rev','owner','review',1,'key',1);
        insert into threads(id,owner_id,review_id,created_revision_id,target,created_at,updated_at) values ('thread','owner','review','rev','{"kind":"review"}',1,1);
        insert into comments(id,owner_id,review_id,thread_id,author,body,created_at,updated_at) values ('comment','owner','review','thread','user','Keep this note.',1,1)`);
    });
    await migrate(db);
    expect(
      await db.read((q) =>
        q.values(
          sql`select c.body,c.answer,t.question_id from comments c join threads t on t.owner_id=c.owner_id and t.id=c.thread_id where c.owner_id='owner'`,
        ),
      ),
    ).toEqual([["Keep this note.", null, null]]);
    expect(
      await db.read((q) =>
        q.values(
          sql`select (select count(*) from question_sets where owner_id='owner'),(select count(*) from revision_questions where owner_id='owner')`,
        ),
      ),
    ).toEqual([[0, 0]]);
    expect(await db.read((q) => q.values(sql`pragma foreign_key_check`))).toEqual([]);
  } finally {
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("0046 leaves an existing approval without evidence that options were shown", async () => {
  const dir = await mkdtemp(join(tmpdir(), "recense-send-migration-"));
  const db = openDb(join(dir, "state.db"));
  try {
    await db.transaction(async (q) => {
      await q.exec(
        "create table __recense_migrations (hash text primary key, tag text not null, applied_at integer not null)",
      );
      for (const migration of MIGRATIONS.filter((m) => m.tag < "0046")) {
        for (const statement of migration.statements) await q.exec(statement);
        await q.run(sql`insert into __recense_migrations values (${migration.hash},${migration.tag},1)`);
      }
      await q.exec(`insert into owners(id) values ('owner');
        insert into instances(id,name) values ('origin','Synthetic');
        insert into reviews(id,owner_id,origin_instance_id,review_key,title,created_at,updated_at) values ('review','owner','origin','key','Synthetic',1,1);
        insert into revisions(id,owner_id,review_id,seq,content_key,created_at) values ('rev','owner','review',1,'key',1);
        insert into sends(id,owner_id,review_id,revision_id,kind,created_at) values ('send','owner','review','rev','approve',1)`);
    });
    await migrate(db);
    expect(await db.read((q) => q.values(sql`select id, options_shown from sends where owner_id='owner'`))).toEqual([
      ["send", null],
    ]);
  } finally {
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a migration failure rolls back DDL and ledger, allowing a clean retry", async () => {
  const dir = await mkdtemp(join(tmpdir(), "recense-migration-rollback-"));
  const db = openDb(join(dir, "recense.db"));
  const migrations = MIGRATIONS as { tag: string; when: number; hash: string; statements: string[] }[];
  migrations.push({
    tag: "synthetic_failure",
    when: Number.MAX_SAFE_INTEGER,
    hash: "synthetic",
    statements: ["CREATE TABLE synthetic_probe (id text)", "INVALID SQL"],
  });
  try {
    await expect(migrate(db)).rejects.toThrow();
    expect(await db.query((q) => q.values(sql`select name from sqlite_schema where type = 'table'`))).toEqual([]);
  } finally {
    migrations.pop();
  }
  try {
    expect(await migrate(db)).toBe(MIGRATIONS.length);
  } finally {
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("runtime migrations execute every statement in a supplied chunk", async () => {
  const dir = await mkdtemp(join(tmpdir(), "recense-migration-chunk-"));
  const db = openDb(join(dir, "recense.db"));
  const migrations = MIGRATIONS as { tag: string; when: number; hash: string; statements: string[] }[];
  migrations.push({
    tag: "synthetic_chunk",
    when: Number.MAX_SAFE_INTEGER,
    hash: "synthetic-chunk",
    statements: ["CREATE TABLE synthetic_one (id text); CREATE TABLE synthetic_two (id text);"],
  });
  try {
    await migrate(db);
    expect(
      await db.query((q) =>
        q.values(sql`select name from sqlite_schema where name in ('synthetic_one', 'synthetic_two') order by name`),
      ),
    ).toEqual([["synthetic_one"], ["synthetic_two"]]);
  } finally {
    migrations.pop();
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("an unknown applied hash refuses before any pending migration can write", async () => {
  const dir = await mkdtemp(join(tmpdir(), "recense-migration-future-"));
  const db = openDb(join(dir, "recense.db"));
  try {
    await db.query(async (q) => {
      await q.exec(
        "CREATE TABLE __recense_migrations (hash text primary key, tag text not null, applied_at integer not null)",
      );
      await q.run(sql`insert into __recense_migrations values ('synthetic-future', 'future', 1)`);
    });
    const before = await db.read((q) => q.values(sql`select * from sqlite_schema`));
    await expect(migrate(db)).rejects.toMatchObject({
      name: "NewerDatabaseError",
      message: "The recense database is newer than this recense. Update recense, then try again.",
    });
    expect(await db.read((q) => q.values(sql`select * from sqlite_schema`))).toEqual(before);
    expect(await db.read((q) => q.values(sql`select * from __recense_migrations`))).toEqual([
      ["synthetic-future", "future", 1],
    ]);
  } finally {
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});
