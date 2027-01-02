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

// The 0042 rebuild quotes the table name differently and moves 0039's answer into the column list.
// Undo only those changes and the exact contributor additions when comparing pre-0039 DDL.
const originalComments = [
  ['CREATE TABLE "comments"', "CREATE TABLE `comments`"],
  [", `answer` text", ""],
  ["\n\t`answer` text,", ""],
  ["\n\t`contributor_id` text,", ""],
  [
    "\n\tFOREIGN KEY (`owner_id`,`review_id`,`contributor_id`) REFERENCES `contributors`(`owner_id`,`review_id`,`id`) ON UPDATE no action ON DELETE no action,",
    "",
  ],
  ["('user', 'agent', 'contributor')", "('user', 'agent')"],
  [
    `\n\tCONSTRAINT "comments_contributor_check" CHECK(("comments"."author" = 'contributor') = ("comments"."contributor_id" is not null)),`,
    "",
  ],
].reduce((ddl, [from, to]) => sql`replace(${ddl}, ${from}, ${to})`, sql`sql`);

export const schemaBeforeQuestions = sql`(select name, tbl_name,
  case name when 'comments' then ${originalComments}
    when 'files' then replace(sql, ', \`removed_at\` integer, \`removed_blob\` text', '')
    when 'threads' then replace(sql, ', \`question_id\` text', '')
    when 'sends' then replace(sql, ', \`options_shown\` integer', '')
    else sql end as sql
  from sqlite_master where tbl_name not in ('revision_questions', 'question_sets', 'grants', 'contributors', 'picks')
    and name not in ('threads_owner_review_question_unique', 'comments_owner_review_contributor_idx'))`;
