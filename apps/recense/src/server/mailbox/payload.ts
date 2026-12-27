import {
  ANSWER_LINE_CHARS,
  type HandoffComment,
  type HandoffContributorComment,
  type HandoffPick,
  LIMITS,
  MODE_LABELS,
  newestPicks,
  type Placement,
  type Target,
  type UnplacedReason,
  type WaitResult,
} from "@recense/contract";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Queries } from "../../db/client.ts";
import { type ReviewPick, reviewPicks } from "../../db/repo/picks.ts";
import { comments } from "../../db/schema.ts";
import { ApiError } from "../http/errors.ts";

type Go = Extract<WaitResult, { kind: "go" }>;
type HistoryEntry = HandoffComment["history"][number];
export const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
const placeholder = "00000000-0000-4000-8000-000000000000";
// Reserve the largest envelope, including sequence growth on future revisions.
export const envelopeBytes = Math.max(
  ...Object.entries(MODE_LABELS).map(([mode, modeLabel]) =>
    jsonBytes({
      kind: "go",
      reviewId: placeholder,
      deliveryId: placeholder,
      revision: Number.MAX_SAFE_INTEGER,
      sentOn: Number.MAX_SAFE_INTEGER,
      mode,
      modeLabel,
      instructions: [],
      approvalSetAside: false,
      comments: [],
      picks: [],
    }),
  ),
);

function placementReserve(target: Target) {
  // Paths may grow on a later rename. Three UTF-8 bytes per UTF-16 unit bounds
  // permitted paths (controls and lone surrogates are rejected by the contract).
  const path = "界".repeat(LIMITS.pathChars);
  const blockId = "9".repeat(LIMITS.pathChars);
  const range = { start: Number.MAX_SAFE_INTEGER - 1, end: Number.MAX_SAFE_INTEGER };
  let location: unknown;
  switch (target.kind) {
    case "review":
      location = target;
      break;
    case "question":
      location = { ...target, path };
      break;
    case "topic":
      location = target.part ? { kind: "topic", slug: target.slug, part: "summary", ...range } : target;
      break;
    case "file":
      location = { kind: target.kind, path };
      break;
    case "pdf-page":
      location = target;
      break;
    case "lines":
      location = { kind: target.kind, path, side: target.side, ...range };
      break;
    case "writeup-span":
      location = { kind: target.kind, blockId, ...range };
      break;
    case "doc-span":
      location = { kind: target.kind, path, blockId, ...range };
      break;
    case "source-lines":
    case "html-span":
      location = { kind: target.kind, path, ...range };
      break;
  }
  return Math.max(jsonBytes({ status: "placed", location }), jsonBytes({ status: "unplaced", reason: "not-placed" }));
}

// JSON may escape each prompt character as six ASCII bytes. The question ID is stable across revisions.
const questionMetadataReserve = 6 * LIMITS.questionPromptChars + 128;
export function commentTargetReserve(target: Target) {
  return (
    jsonBytes({
      id: placeholder,
      threadId: placeholder,
      target,
      body: "",
      placement: null,
      history: [],
      historyTrimmed: true,
    }) -
    4 +
    placementReserve(target) +
    (target.kind === "question" ? questionMetadataReserve + target.questionId.length : 0) +
    1
  );
}

const maxLineBytes = 6 * ANSWER_LINE_CHARS + 10;
const lineOverhead = 64 + LIMITS.questionOptions * 26;

export function answerReserve(body: string, answer: unknown) {
  if (!answer) return 0;
  const storedBytes = jsonBytes(body) + jsonBytes(answer);
  return storedBytes + Math.min(maxLineBytes, storedBytes + lineOverhead);
}

export function commentReserve(target: Target, body: string) {
  return commentTargetReserve(target) + jsonBytes(body) - 2;
}

const trimmedFieldBytes = Buffer.byteLength(',"historyTrimmed":true');
const placementJson = sql`json(case when p.status = 'placed' and p.location is not null
  then json_object('status', 'placed', 'location', json(p.location))
  else json_object('status', 'unplaced', 'reason', coalesce(p.reason, 'not-placed')) end)`;
const contributorJson = sql`json_object('name', co.name, 'label', co.label)`;

// Size only the required payload; history is loaded after the whole-Send claim.
// CROSS JOIN keeps selected Sends ahead of the indexed comment membership lookup.
export function pendingCommentSizes(ownerId: string, reviewId: string, revisionId: string) {
  const storedAnswerBytes = sql`length(cast(c.answer as blob)) + length(cast(json_quote(c.body) as blob))`;
  // The client adds one line. Allow for the removed-option prefixes, punctuation and field name.
  const lineBytes = sql`min(${maxLineBytes}, ${storedAnswerBytes} + ${lineOverhead})`;
  return sql`select c.rowid as insertion_order, c.thread_id, c.send_id, length(cast(json_object(
    'id', c.id, 'threadId', c.thread_id, 'target', json(t.target), 'body', c.body,
    'placement', ${placementJson},
    'history', json('[]')) as blob)) + 1 + ${trimmedFieldBytes}
      + case when c.answer is null then 0 else ${storedAnswerBytes} + ${lineBytes}
        + ${questionMetadataReserve} + length(t.question_id) end as bytes
    from sends s
    cross join comments c indexed by comments_owner_review_send_idx
      on c.owner_id = ${ownerId} and c.review_id = ${reviewId} and c.send_id = s.id
    join threads t on t.owner_id = ${ownerId} and t.review_id = ${reviewId} and t.id = c.thread_id
    left join placements p on p.owner_id = ${ownerId} and p.review_id = ${reviewId}
      and p.thread_id = c.thread_id and p.revision_id = ${revisionId}
    where s.owner_id = ${ownerId} and s.review_id = ${reviewId}
      and s.delivery_id is null and s.set_aside_at is null and c.author = 'user'`;
}

export function sendSizes(ownerId: string, reviewId: string) {
  // A followed pick stays required even if its question later changes. Reserve the longer
  // representation, including questionChanged, as in pickReserve. Only user comments count.
  return sql`select send_id, sum(comment_count) as comment_count, sum(bytes) as bytes from (
    select send_id, 1 as comment_count, bytes from pending_comments
    union all
    select k.send_id, 0, length(cast(json_object(
      'id', k.comment_id, 'threadId', pc.thread_id, 'questionId', k.question_id,
      'prompt', rq.prompt, 'type', rq.type, 'choices', json(k.choices), 'reasons', pc.body,
      'contributor', ${contributorJson}, 'stands', json('false'), 'questionChanged', json('true')) as blob)) + 1
    from picks k
    join sends ps on ps.owner_id = ${ownerId} and ps.review_id = ${reviewId} and ps.id = k.send_id
    join comments pc on pc.owner_id = ${ownerId} and pc.review_id = ${reviewId} and pc.id = k.comment_id
    join contributors co on co.owner_id = ${ownerId} and co.review_id = ${reviewId} and co.id = pc.contributor_id
    join threads pt on pt.owner_id = ${ownerId} and pt.review_id = ${reviewId} and pt.id = pc.thread_id
    join revision_questions rq on rq.owner_id = ${ownerId} and rq.review_id = ${reviewId}
      and rq.revision_id = pt.created_revision_id and rq.question_id = k.question_id
    where k.owner_id = ${ownerId} and k.review_id = ${reviewId} and k.send_id is not null
      and ps.delivery_id is null and ps.set_aside_at is null
  ) group by send_id`;
}

function handoffPick(row: ReviewPick, stands: boolean): HandoffPick {
  const { id, threadId, questionId, prompt, type, choices, contributor, questionChanged } = row;
  return {
    id,
    threadId,
    questionId,
    prompt,
    type,
    choices,
    contributor,
    reasons: "",
    stands: stands && !questionChanged,
    ...(questionChanged && { questionChanged: true }),
  };
}

export function pickReserve(row: ReviewPick) {
  return jsonBytes({ ...handoffPick(row, false), questionChanged: true }) + row.reasonBytes + 1;
}

async function fillReasons(ownerId: string, q: Queries, reviewId: string, entries: HandoffPick[]) {
  const rows = await q
    .select({ id: comments.id, body: comments.body })
    .from(comments)
    .where(
      and(
        eq(comments.ownerId, ownerId),
        eq(comments.reviewId, reviewId),
        inArray(
          comments.id,
          entries.map((entry) => entry.id),
        ),
      ),
    );
  const reasons = new Map(rows.map(({ id, body }) => [id, body]));
  for (const entry of entries) {
    const body = reasons.get(entry.id);
    if (!body) throw new Error("Missing pick reasons within transaction");
    entry.reasons = body;
  }
}

/** Bind the required picks before sizing history. Keep only metadata for optional context. */
export async function loadPicks(ownerId: string, q: Queries, result: Go, revisionId: string, claimed: Set<string>) {
  const rows = await reviewPicks(ownerId, q, result.reviewId, revisionId);
  const required = rows.filter((row) => row.sendId !== null && claimed.has(row.sendId));
  if (required.length) {
    const { reviewId, deliveryId } = result;
    // Only a later Send overrides a decision. Picks followed together stand together.
    const overrides = await q.values<[string]>(sql`
      select k.comment_id from picks k
      join sends ps on ps.owner_id = ${ownerId} and ps.review_id = ${reviewId} and ps.id = k.send_id
      where k.owner_id = ${ownerId} and k.review_id = ${reviewId} and ps.delivery_id = ${deliveryId}
        and exists (
          select 1 from threads t
          join comments c on c.owner_id = ${ownerId} and c.review_id = ${reviewId} and c.thread_id = t.id
          join sends s on s.owner_id = ${ownerId} and s.review_id = ${reviewId} and s.id = c.send_id
          where t.owner_id = ${ownerId} and t.review_id = ${reviewId}
            and t.question_id = k.question_id and c.author = 'user' and s.rowid > ps.rowid
          union all
          select 1 from picks p
          join sends s on s.owner_id = ${ownerId} and s.review_id = ${reviewId} and s.id = p.send_id
          where p.owner_id = ${ownerId} and p.review_id = ${reviewId}
            and p.question_id = k.question_id and s.rowid > ps.rowid
        )`);
    const overridden = new Set(overrides.map(([id]) => id));
    result.picks = required.map((row) => handoffPick(row, !overridden.has(row.id)));
    await fillReasons(ownerId, q, result.reviewId, result.picks);
  }
  return newestPicks(rows).filter((row) => row.sendId === null);
}

const picksTrimmedBytes = Buffer.byteLength(',"picksTrimmed":true');
export async function loadPickContext(ownerId: string, q: Queries, result: Go, rows: ReviewPick[], available: number) {
  if (!rows.length || available < picksTrimmedBytes) return { used: 0, field: 0 };
  const kept: HandoffPick[] = [];
  let field = result.picks ? 0 : Buffer.byteLength(',"picks":[]');
  for (const row of rows) {
    const entry = handoffPick(row, false);
    const next = field + jsonBytes(entry) + row.reasonBytes + (result.picks || kept.length ? 1 : 0);
    const flag = kept.length + 1 < rows.length ? picksTrimmedBytes : 0;
    if (next > LIMITS.contributorContextBytes || next + flag > available) break;
    kept.push(entry);
    field = next;
  }
  if (kept.length < rows.length) result.picksTrimmed = true;
  if (kept.length) {
    await fillReasons(ownerId, q, result.reviewId, kept);
    result.picks = [...(result.picks ?? []), ...kept];
  } else field = 0;
  return { used: field + (result.picksTrimmed ? picksTrimmedBytes : 0), field };
}

export function placementOrMissing(
  status: Placement["status"] | null,
  location: string | null,
  reason: UnplacedReason | null,
): Placement {
  if (status === "placed" && location) return { status, location: JSON.parse(location) };
  if (status === "unplaced" && reason) return { status, reason };
  return { status: "unplaced", reason: "not-placed" };
}

/** Fill the comments' history and return the serialized size of the Go so far. */
export async function loadHistory(
  ownerId: string,
  q: Queries,
  result: Go,
  commentOrders: Map<string, number>,
  maxBytes: number,
  withContributors: boolean,
): Promise<number> {
  const { reviewId } = result;
  const contributorJoin = sql`left join contributors co on co.owner_id = ${ownerId}
    and co.review_id = ${reviewId} and co.id = comments.contributor_id`;
  const contributorEligible = withContributors ? sql`or author = 'contributor'` : sql.empty();
  type Carrier = { comment: HandoffComment; count: number };
  const carriers = new Map<number, Carrier>();
  const byThread = new Map<string, number[]>();
  for (const comment of result.comments) {
    const order = commentOrders.get(comment.id);
    if (order === undefined) throw new Error("Missing delivered comment within transaction");
    carriers.set(order, { comment, count: 0 });
    const orders = byThread.get(comment.threadId) ?? [];
    orders.push(order);
    byThread.set(comment.threadId, orders);
  }
  const entries = new Map<number, { order: number; bytes: number; carriers: Carrier[] }>();
  for (const [threadId, orders] of byThread) {
    // Delivered comments arrive in insertion order. One descending cursor per thread
    // reuses overlapping windows and passes each same-handoff comment at most once.
    let cursor = Number.MAX_SAFE_INTEGER;
    let nextSelected = 0;
    let exhausted = false;
    let window: [number, number][] = [];
    for (const order of orders.reverse()) {
      const carrier = carriers.get(order);
      if (!carrier) throw new Error("Missing delivered comment within transaction");
      window = window.filter(([rowid]) => rowid < order);
      while (window.length <= LIMITS.historyPerComment && !exhausted) {
        cursor = Math.min(cursor, order);
        // Contiguous delivered rows cannot contain eligible history. Skip them
        // from the known rowids without fetching or sizing them again in SQLite.
        while (nextSelected < orders.length) {
          const selected = orders[nextSelected];
          if (selected === undefined || selected < cursor - 1) break;
          if (selected === cursor - 1) cursor--;
          nextSelected++;
        }
        const limit = LIMITS.historyPerComment + 1 - window.length;
        const rows = await q.values<[number, number]>(sql`
          select comments.rowid, length(cast(case when outcome is null
            then json_object('author', author, 'body', body)
            else json_object('author', author, 'body', body, 'outcome', outcome) end as blob))
            + case when answer is null then 0 else
              length(cast(json_object('answer', json_remove(answer, '$.fingerprint')) as blob)) - 1 end
            + case when author = 'contributor' then
              length(cast(json_object('contributor', ${contributorJson}) as blob)) - 1 else 0 end
          from comments indexed by comments_owner_review_thread_idx
          ${contributorJoin}
          where comments.owner_id = ${ownerId} and comments.review_id = ${reviewId} and thread_id = ${threadId}
            and comments.rowid < ${cursor}
            and (author = 'agent' or (author = 'user' and send_id is not null) ${contributorEligible})
          order by comments.rowid desc limit ${limit}
        `);
        exhausted = rows.length < limit;
        cursor = rows.at(-1)?.[0] ?? cursor;
        for (const row of rows) if (!carriers.has(row[0])) window.push(row);
      }
      if (window.length > LIMITS.historyPerComment) carrier.comment.historyTrimmed = true;
      // The extra row is only a sentinel. Shared entry sizes and bodies are retained once.
      for (const [rowid, bytes] of window.slice(0, LIMITS.historyPerComment)) {
        const entry = entries.get(rowid) ?? { order: rowid, bytes, carriers: [] };
        entry.carriers.push(carrier);
        entries.set(rowid, entry);
        carrier.count++;
      }
    }
  }
  const ordered = [...entries.values()].sort((a, b) => a.order - b.order);
  let bytes =
    jsonBytes({ ...result, comments: [], instructions: [] }) +
    result.instructions.reduce(
      (sum, instruction) => sum + jsonBytes(instruction),
      Math.max(0, result.instructions.length - 1),
    ) +
    Math.max(0, result.comments.length - 1);
  for (const carrier of carriers.values()) bytes += jsonBytes(carrier.comment) + Math.max(0, carrier.count - 1);
  for (const entry of ordered) bytes += entry.bytes * entry.carriers.length;
  let dropped = 0;
  for (const entry of ordered) {
    if (bytes <= maxBytes) break;
    for (const carrier of entry.carriers) {
      bytes -= entry.bytes + (carrier.count > 1 ? 1 : 0);
      carrier.count--;
      if (!carrier.comment.historyTrimmed) {
        carrier.comment.historyTrimmed = true;
        bytes += trimmedFieldBytes;
      }
    }
    dropped++;
  }
  if (bytes > maxBytes) throw new ApiError("too_large");

  const kept = ordered.slice(dropped);
  // Bound SQL parameters as well as bodies. Shared entries are loaded just once.
  for (let offset = 0; offset < kept.length; offset += LIMITS.historyPerComment) {
    const batch = kept.slice(offset, offset + LIMITS.historyPerComment);
    const bodies = await q.values<
      [number, HistoryEntry["author"], string, HistoryEntry["outcome"] | null, string | null, string | null]
    >(sql`
      select comments.rowid, author, body, outcome, json_remove(answer, '$.fingerprint'),
        case when author = 'contributor' then ${contributorJson} end
      from comments not indexed
      ${contributorJoin}
      where comments.owner_id = ${ownerId} and comments.review_id = ${reviewId}
        and comments.rowid in (${sql.join(
          batch.map(({ order }) => sql`${order}`),
          sql`, `,
        )})
    `);
    const loaded = new Map(
      bodies.map(([order, author, body, outcome, stored, contributor]) => [
        order,
        {
          author,
          body,
          ...(stored && { answer: JSON.parse(stored) }),
          ...(outcome ? { outcome } : {}),
          ...(contributor && { contributor: JSON.parse(contributor) }),
        },
      ]),
    );
    for (const entry of batch) {
      const body = loaded.get(entry.order);
      if (!body) throw new Error("History entry disappeared within transaction");
      for (const carrier of entry.carriers) carrier.comment.history.push(body);
    }
  }
  return bytes;
}

const contextArrayBytes = Buffer.byteLength(',"contributorContext":[]');
const contextTrimmedBytes = Buffer.byteLength(',"contributorContextTrimmed":true');

export async function loadContributorContext(
  ownerId: string,
  q: Queries,
  result: Go,
  revisionId: string,
  available: number,
  withPdfPages: boolean,
  cap: number = LIMITS.contributorContextBytes,
) {
  // Even the trim flag must fit without displacing feedback or retained history.
  if (available < contextTrimmedBytes) return;
  const { reviewId } = result;
  const pageFilter = withPdfPages ? sql.empty() : sql`and json_extract(t.target, '$.kind') <> 'pdf-page'`;
  const joins = sql`
    join contributors co on co.owner_id = ${ownerId} and co.review_id = ${reviewId} and co.id = c.contributor_id
    join threads t on t.owner_id = ${ownerId} and t.review_id = ${reviewId} and t.id = c.thread_id
    left join placements p on p.owner_id = ${ownerId} and p.review_id = ${reviewId}
      and p.thread_id = c.thread_id and p.revision_id = ${revisionId}`;
  // The partial index gives only contributor comments in insertion order, skipping agent replies.
  const sizes = await q.values<[number, number]>(sql`
    select c.rowid, length(cast(json_object(
      'id', c.id, 'threadId', c.thread_id, 'target', json(t.target), 'placement', ${placementJson},
      'body', c.body, 'contributor', ${contributorJson}) as blob))
    from comments c indexed by comments_owner_review_contributor_idx
    ${joins}
    where c.owner_id = ${ownerId} and c.review_id = ${reviewId}
      and c.author = 'contributor' and t.state <> 'resolved' ${pageFilter}
      and json_extract(t.target, '$.kind') <> 'question'
      and not exists (
        select 1 from comments u where u.owner_id = ${ownerId} and u.review_id = ${reviewId}
          and u.thread_id = c.thread_id and u.author = 'user')
    order by c.rowid limit ${LIMITS.itemContributorComments + 1}
  `);
  if (!sizes.length) return;
  const kept: number[] = [];
  let fieldBytes = contextArrayBytes;
  for (const [order, bytes] of sizes) {
    const nextBytes = fieldBytes + bytes + (kept.length ? 1 : 0);
    // The trim flag counts against the take budget only. The last candidate needs no flag.
    const flag = kept.length + 1 < sizes.length ? contextTrimmedBytes : 0;
    if (kept.length === LIMITS.itemContributorComments || nextBytes > cap || nextBytes + flag > available) break;
    kept.push(order);
    fieldBytes = nextBytes;
  }
  if (kept.length < sizes.length) result.contributorContextTrimmed = true;
  if (!kept.length) return;
  const context: HandoffContributorComment[] = [];
  for (let offset = 0; offset < kept.length; offset += LIMITS.historyPerComment) {
    const batch = kept.slice(offset, offset + LIMITS.historyPerComment);
    const rows = await q.values<
      [string, string, string, Placement["status"] | null, string | null, UnplacedReason | null, string, string, string]
    >(sql`
      select c.id, c.thread_id, t.target, p.status, p.location, p.reason, c.body, co.name, co.label
      from comments c not indexed
      ${joins}
      where c.owner_id = ${ownerId} and c.review_id = ${reviewId}
        and c.rowid in (${sql.join(
          batch.map((order) => sql`${order}`),
          sql`, `,
        )})
      order by c.rowid
    `);
    if (rows.length !== batch.length) throw new Error("Contributor comment disappeared within transaction");
    for (const [id, threadId, target, status, location, reason, body, name, label] of rows) {
      context.push({
        id,
        threadId,
        target: JSON.parse(target),
        placement: placementOrMissing(status, location, reason),
        body,
        contributor: { name, label },
      });
    }
  }
  result.contributorContext = context;
}
