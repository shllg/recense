import { randomUUID } from "node:crypto";
import { type ItemQueryNode, type ItemQueryRequest, ItemQueryResult } from "@recense/contract";
import { sql } from "drizzle-orm";
import { expect, test } from "vitest";
import { createItemQuery } from "../../db/repo/items.ts";
import { instances, reviewGroups, tags } from "../../db/schema.ts";
import { testDb } from "../../db/test-support.ts";
import { emitBench } from "../bench-support.ts";

async function seedHub(f: Awaited<ReturnType<typeof testDb>>, now: number) {
  const machines = [f.instanceId, randomUUID(), randomUUID()];
  const tagIds = Array.from({ length: 200 }, () => randomUUID());
  const groupIds = Array.from({ length: 50 }, () => randomUUID());
  await f.db.transaction(async (q) => {
    await q.insert(instances).values(machines.slice(1).map((id, i) => ({ id, name: `Station ${i + 2}` })));
    await q.insert(tags).values(
      tagIds.map((id, i) => ({
        id,
        ownerId: i < 160 ? f.ownerId : f.otherOwnerId,
        name: `Tag ${i}`,
        nameKey: `tag ${i}`,
        createdBy: "reviewer" as const,
      })),
    );
    await q.insert(reviewGroups).values(
      groupIds.map((id, i) => ({
        id,
        ownerId: i < 40 ? f.ownerId : f.otherOwnerId,
        name: `Group ${i}`,
      })),
    );
    await q.run(sql`create temp table bench_items as
      with recursive numbers(n) as (select 1 union all select n + 1 from numbers where n < 25000)
      select n, ${randomUUID().slice(0, 24)} || printf('%012x', n) as id,
        case when n <= 20000 then ${f.ownerId} else ${f.otherOwnerId} end as owner,
        case when n <= 500 then 100 when n <= 18000 and n % 5 = 0 then 4 else 1 + (n-1) % 5 end as revision_count
      from numbers`);
    await q.run(sql`insert into reviews (id, owner_id, review_key, origin_instance_id, title, branch, project, created_at, updated_at)
      select id, owner, id, json_extract(${JSON.stringify(machines)}, '$[' || (n % 3) || ']'),
        'Release notes ' || n, 'branch-' || n, 'Project ' || (n % 30), ${now} - n, ${now} - n from bench_items`);
    await q.run(sql`insert into review_group_members (owner_id, review_id, group_id, created_at)
      select owner, id, json_extract(${JSON.stringify(groupIds)},
        '$[' || (case when n <= 20000 then n % 40 else 40 + n % 10 end) || ']'), ${now}
      from bench_items where n % 7 = 0`);
    await q.run(sql`insert into item_tags (owner_id, item_id, tag_id, added_by, created_at)
      select owner, id, json_extract(${JSON.stringify(tagIds)},
        '$[' || (case when n <= 20000 then (n + offset) % 160 else 160 + (n + offset) % 40 end) || ']'),
        'reviewer', ${now}
      from bench_items cross join (select 0 as offset union all select 1 union all select 2)`);
    const revisionPrefix = randomUUID().slice(0, 24);
    await q.run(sql`with recursive seqs(seq) as (select 1 union all select seq + 1 from seqs where seq < 100)
      insert into revisions (id, owner_id, review_id, seq, content_key, writeup_empty, created_at)
      select ${revisionPrefix} || printf('%012x', n * 100 + seq), owner, id, seq,
        printf('content-%d-%d', n, seq), n % 4 = 0, ${now} - n from bench_items join seqs on seq <= revision_count`);
  });
  const firstTag = tagIds[0];
  if (!firstTag) throw new Error("Missing benchmark tag");
  return firstTag;
}

test("item queries over a large hub", async () => {
  const f = await testDb();
  const now = Date.now();
  try {
    const tag = await seedHub(f, now);
    const all = { version: 1, sort: "updated", limit: null } as const;
    const tagged = { field: "tag", op: "is", values: [tag] } satisfies ItemQueryNode;
    const cases: { bench: string; request: ItemQueryRequest; expected: number }[] = [
      {
        bench: "items-broad-text",
        request: { definition: { ...all, where: { field: "text", op: "matches", value: "a e" } } },
        expected: 20000,
      },
      {
        bench: "items-negation",
        request: {
          definition: {
            ...all,
            where: { all: [{ not: tagged }, { field: "kind", op: "isNot", values: ["publish"] }] },
          },
        },
        expected: 14750,
      },
      { bench: "items-tag", request: { definition: { ...all, where: tagged } }, expected: 375 },
      { bench: "items-limited-search", request: { definition: { ...all, limit: 500 }, search: "a e" }, expected: 500 },
    ];
    for (const { bench, request, expected } of cases) {
      const elapsedMs = [];
      for (let run = 0; run < 3; run++) {
        const start = performance.now();
        // Each run measures a cold evaluation.
        const result = await createItemQuery(f.db)(f.ownerId, request, async () => ({
          now,
          approvedActiveHours: 12,
          approvedActiveLimit: 5,
        }));
        elapsedMs.push(Math.round((performance.now() - start) * 100) / 100);
        expect(ItemQueryResult.parse(result).total).toBe(expected);
      }
      emitBench({ bench, ownerItems: 20000, otherItems: 5000, revisions: 120000, elapsedMs });
    }
  } finally {
    await f.cleanup();
  }
});
