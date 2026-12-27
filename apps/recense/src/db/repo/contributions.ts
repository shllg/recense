import { randomUUID } from "node:crypto";
import {
  type ClearContributorRequest,
  type ContributionRefusal,
  type ContributionRequest,
  type ContributionResult,
  type GrantScope,
  LIMITS,
  MachineName,
} from "@recense/contract";
import { and, count, eq, inArray, isNull, not, notInArray, sql } from "drizzle-orm";
import { machineDevice } from "../../server/auth/machines.ts";
import type { Principal } from "../../server/auth/principal.ts";
import { hashSecret, principalIsLive } from "../../server/auth/tokens.ts";
import { ApiError } from "../../server/http/errors.ts";
import { computeContributionPlacements, type PlacementDeps } from "../../server/mailbox/placement.ts";
import { type WorkerExecutor, workerExecutor } from "../../server/publish/executor.ts";
import { checkPublishSignal, contributionSlots, publishSlots } from "../../server/publish/lifecycle.ts";
import type { Db, Queries } from "../client.ts";
import { comments, contributors, instances, picks, placements, threads, tokens } from "../schema.ts";
import { requireGrant } from "./grants.ts";
import { choicesForWrite, pickQuestions } from "./questions.ts";
import { newestRevision, requireReview, threadHasComments } from "./thread-access.ts";
import { placementSnapshots } from "./threads.ts";

const messages: Record<ContributionRefusal, string> = {
  "quote-missing": "The quote does not match the named passage.",
  "quote-repeated": "The quote occurs more than once in the named passage.",
  "lines-mismatch": "The lines or their context do not match the named range.",
  "pick-invalid":
    "Use option ids from this revision. Pick a single option unless the question allows many. Skip text questions.",
  "target-missing": "The target does not exist on this revision.",
};

async function contributionMachine(ownerId: string, q: Queries, principal: Principal, now: number) {
  const local = await q
    .select({ name: instances.name })
    .from(tokens)
    .innerJoin(instances, and(eq(instances.id, tokens.instanceId), eq(instances.isSelf, true)))
    .where(
      and(
        eq(tokens.ownerId, ownerId),
        eq(tokens.id, principal.tokenId),
        eq(tokens.kind, "agent"),
        isNull(tokens.deviceId),
      ),
    )
    .get();
  if (!local) return machineDevice(ownerId, q, principal, now);
  if (!(await principalIsLive(q, principal, now))) throw new ApiError("unauthorized");
  return { name: MachineName.safeParse(local.name).data ?? "This server" };
}

async function prepareBatch(
  ownerId: string,
  request: ContributionRequest,
  snapshots: Awaited<ReturnType<typeof placementSnapshots>>,
  questions: Awaited<ReturnType<typeof pickQuestions>> | undefined,
  deps: PlacementDeps,
) {
  const inputs = request.comments.map((comment, at) => ({ at, ...comment }));
  const summary =
    request.summary === undefined
      ? []
      : [{ at: "summary" as const, target: { kind: "review" as const }, body: request.summary, pick: undefined }];
  const accepted = [];
  const refused: ContributionResult["refused"] = [];
  for (const { at, target, body, pick: input } of [...inputs, ...summary]) {
    const question = target.kind === "question" ? questions?.get(target.questionId) : undefined;
    if (target.kind === "question" && question?.path !== target.path) {
      refused.push({ at, reason: "target-missing", message: "Check the question id and file path on this revision." });
      continue;
    }
    const pick = question && input && choicesForWrite(question, input.choices);
    if (input && !pick) {
      refused.push({ at, reason: "pick-invalid", message: messages["pick-invalid"] });
      continue;
    }
    const threadId = randomUUID();
    const computed = await computeContributionPlacements(ownerId, threadId, target, snapshots, deps);
    if (typeof computed === "string") refused.push({ at, reason: computed, message: messages[computed] });
    else accepted.push({ at, threadId, commentId: randomUUID(), body, pick, ...computed });
  }
  return { accepted, refused };
}

async function checkContributionLimits(
  ownerId: string,
  q: Queries,
  reviewId: string,
  grantId: string,
  tokenId: string,
  label: string,
  added: number,
) {
  const people = await q
    .select({ id: contributors.id, tokenId: contributors.tokenId, label: contributors.label, name: contributors.name })
    .from(contributors)
    .where(
      and(eq(contributors.ownerId, ownerId), eq(contributors.reviewId, reviewId), eq(contributors.grantId, grantId)),
    );
  const existing = people.find((row) => row.tokenId === tokenId && row.label === label);
  if (!existing && people.length >= LIMITS.contributorsPerGrant)
    throw new ApiError("invalid_state", "contributor_count_limit");
  const totals = await q
    .select({
      person: count(sql`case when ${comments.contributorId} = ${existing?.id ?? null} then 1 end`),
      item: count(),
    })
    .from(comments)
    .where(and(eq(comments.ownerId, ownerId), eq(comments.reviewId, reviewId), eq(comments.author, "contributor")))
    .get();
  if ((totals?.person ?? 0) + added > LIMITS.contributorComments)
    throw new ApiError("invalid_state", "contributor_limit");
  if ((totals?.item ?? 0) + added > LIMITS.itemContributorComments)
    throw new ApiError("invalid_state", "item_contribution_limit");
  return existing;
}

// One counter per server. A restart resets the counts, including batches with no stored comments.
export function grantBatchCounter() {
  const batches = new Map<string, { count: number; expiresAt: number }>();
  return (grant: { id: string; expiresAt: number }, now: number) => {
    for (const [id, entry] of batches) if (entry.expiresAt <= now) batches.delete(id);
    const count = batches.get(grant.id)?.count ?? 0;
    if (count >= LIMITS.grantBatches) throw new ApiError("invalid_state", "grant_batch_limit");
    batches.set(grant.id, { count: count + 1, expiresAt: grant.expiresAt });
  };
}

export function clearContributor(ownerId: string, db: Db, reviewId: string, { name, label }: ClearContributorRequest) {
  return db.transaction(async (q) => {
    await requireReview(ownerId, q, reviewId);
    const matching = q
      .select({ id: contributors.id })
      .from(contributors)
      .where(
        and(
          eq(contributors.ownerId, ownerId),
          eq(contributors.reviewId, reviewId),
          eq(contributors.name, name),
          eq(contributors.label, label),
        ),
      );
    const byContributor = and(
      eq(comments.ownerId, ownerId),
      eq(comments.reviewId, reviewId),
      eq(comments.author, "contributor"),
      inArray(comments.contributorId, matching),
    );
    const scopedPicks = and(eq(picks.ownerId, ownerId), eq(picks.reviewId, reviewId));
    await q
      .delete(picks)
      .where(
        and(
          scopedPicks,
          isNull(picks.sendId),
          inArray(picks.commentId, q.select({ id: comments.id }).from(comments).where(byContributor)),
        ),
      );
    const remaining = q.select({ id: picks.commentId }).from(picks).where(scopedPicks);
    const deleted = await q
      .delete(comments)
      .where(and(byContributor, notInArray(comments.id, remaining)))
      .returning({ threadId: comments.threadId });
    const first = deleted[0];
    if (!first) {
      if (await q.select({ id: comments.id }).from(comments).where(byContributor).get())
        throw new ApiError("comment_frozen");
      throw new ApiError("not_found");
    }
    const touched = deleted.map((row) => row.threadId);
    const empty = and(
      eq(threads.ownerId, ownerId),
      eq(threads.reviewId, reviewId),
      inArray(threads.id, touched),
      not(threadHasComments(ownerId, q)),
    );
    const emptyIds = q.select({ id: threads.id }).from(threads).where(empty);
    await q
      .delete(placements)
      .where(
        and(eq(placements.ownerId, ownerId), eq(placements.reviewId, reviewId), inArray(placements.threadId, emptyIds)),
      );
    await q.delete(threads).where(empty);
    return {
      deleted: deleted.length,
      threadId: first.threadId,
      newest: (await newestRevision(ownerId, q, reviewId)).seq,
    };
  });
}

export async function contribute(
  ownerId: string,
  db: Db,
  reviewId: string,
  principal: Principal,
  request: ContributionRequest,
  deps: PlacementDeps & { countBatch: ReturnType<typeof grantBatchCounter>; contributionMs?: number },
  now: () => number,
) {
  const timeoutMs = deps.contributionMs ?? LIMITS.contributionMs;
  const expiresAt = performance.now() + timeoutMs;
  const deadline = AbortSignal.timeout(timeoutMs);
  const signal = deps.signal ? AbortSignal.any([deps.signal, deadline]) : deadline;
  const codeHash = hashSecret(request.code);
  const { revision, label } = request;
  const targets = request.comments.map(({ target }) => target);
  const required = new Set<GrantScope>(request.comments.map(({ pick }) => (pick ? "pick" : "comment")));
  if (request.summary !== undefined) required.add("comment");
  async function checkAccess(q: Queries) {
    // The grant admits a paired machine or the server's own machine, across this owner's instances.
    await requireReview(ownerId, q, reviewId);
    await contributionMachine(ownerId, q, principal, now());
    return requireGrant(ownerId, q, reviewId, codeHash, required, now());
  }
  let releaseBatch: (() => void) | undefined;
  let releasePublish: (() => void) | undefined;
  let worker: WorkerExecutor | undefined;
  try {
    releaseBatch = await contributionSlots.acquire(signal);
    // Check after any preceding batch commits, before competing with owner threads for a publish slot.
    await db.read(async (q) => {
      const grant = await checkAccess(q);
      const size = targets.length + (request.summary === undefined ? 0 : 1);
      await checkContributionLimits(ownerId, q, reviewId, grant.id, principal.tokenId, label, size);
      deps.countBatch(grant, now());
    });
    releasePublish = await publishSlots.acquire(signal);
    if (!deps.executor) worker = workerExecutor();
    for (let attempt = 0; attempt < 3; attempt++) {
      const { snapshots, createdRevisionId, questions } = await db.query(async (q) => {
        await checkAccess(q);
        const snapshots = await placementSnapshots(ownerId, q, reviewId, revision, targets);
        const createdRevisionId = snapshots[0]?.revision.id;
        if (!createdRevisionId) throw new ApiError("invalid_target");
        const questions = required.has("pick")
          ? await pickQuestions(ownerId, q, reviewId, createdRevisionId)
          : undefined;
        return { snapshots, createdRevisionId, questions };
      });
      const { accepted, refused } = await prepareBatch(ownerId, request, snapshots, questions, {
        blobs: deps.blobs,
        signal,
        executor: deps.executor ?? worker,
      });
      const committed = await db.transaction(async (q) => {
        checkPublishSignal(signal);
        await requireReview(ownerId, q, reviewId);
        const time = now();
        const { id: grantId } = await requireGrant(ownerId, q, reviewId, codeHash, required, time);
        const machine = await contributionMachine(ownerId, q, principal, time);
        const newest = await newestRevision(ownerId, q, reviewId);
        if (newest.id !== snapshots.at(-1)?.revision.id) return null;
        const result: ContributionResult = {
          reviewId,
          revision,
          contributor: { name: machine.name, label },
          posted: [],
          refused,
        };
        if (accepted.length) {
          const existing = await checkContributionLimits(
            ownerId,
            q,
            reviewId,
            grantId,
            principal.tokenId,
            label,
            accepted.length,
          );
          const contributorId = existing?.id ?? randomUUID();
          if (existing) result.contributor.name = existing.name;
          else
            await q.insert(contributors).values({
              id: contributorId,
              ownerId,
              reviewId,
              grantId,
              tokenId: principal.tokenId,
              ...result.contributor,
              createdAt: time,
            });
          for (const { at, threadId, commentId, target, body, rows, pick } of accepted) {
            const scope = { ownerId, reviewId, createdAt: time, updatedAt: time };
            await q.insert(threads).values({ ...scope, id: threadId, target, createdRevisionId });
            await q
              .insert(comments)
              .values({ ...scope, id: commentId, threadId, author: "contributor", contributorId, body });
            if (pick && target.kind === "question")
              await q.insert(picks).values({ ownerId, reviewId, commentId, questionId: target.questionId, ...pick });
            for (const row of rows) await q.insert(placements).values({ ownerId, reviewId, threadId, ...row });
            result.posted.push({ at, threadId, commentId });
          }
        }
        checkPublishSignal(signal);
        // Synchronous SQLite work can run past the deadline before the timer gets a turn.
        if (performance.now() >= expiresAt) throw new ApiError("too_large", "contribution_timeout");
        return { result, newest: newest.seq };
      });
      if (committed) return committed;
    }
    throw new ApiError("publish_conflict");
  } catch (error) {
    if (deadline.aborted && signal.reason === deadline.reason) throw new ApiError("too_large", "contribution_timeout");
    throw error;
  } finally {
    try {
      await worker?.close();
    } finally {
      releasePublish?.();
      releaseBatch?.();
    }
  }
}
