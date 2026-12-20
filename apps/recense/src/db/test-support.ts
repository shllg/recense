import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { openDb } from "./client.ts";
import { migrate } from "./migrate.ts";
import { instances, owners } from "./schema.ts";

export async function testDb() {
  const dir = await mkdtemp(join(tmpdir(), "recense-db-"));
  const file = join(dir, "state", "recense.db");
  const db = openDb(file);
  const ownerId = randomUUID();
  const otherOwnerId = randomUUID();
  const instanceId = randomUUID();
  await migrate(db);
  await db.query(async (q) => {
    await q.insert(owners).values([{ id: ownerId }, { id: otherOwnerId }]);
    await q.insert(instances).values({ id: instanceId, name: "Synthetic instance", isSelf: true });
  });
  return {
    db,
    dir,
    file,
    ownerId,
    otherOwnerId,
    instanceId,
    async cleanup() {
      await db.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

// Compare older DDL across migrate() while accounting for the additions in 0039 and 0040.
export const schemaBeforeQuestions = sql`(select name, tbl_name,
  case name when 'comments' then replace(sql, ', \`answer\` text', '')
    when 'files' then replace(sql, ', \`removed_at\` integer, \`removed_blob\` text', '')
    when 'threads' then replace(sql, ', \`question_id\` text', '')
    else sql end as sql
  from sqlite_master where tbl_name not in ('revision_questions', 'question_sets')
    and name <> 'threads_owner_review_question_unique')`;
