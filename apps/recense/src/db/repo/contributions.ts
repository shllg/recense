import { randomUUID } from "node:crypto";
import {
  type ContributionRefusal,
  type ContributionRequest,
  type ContributionResult,
  LIMITS,
  MachineName,
} from "@recense/contract";
import { and, count, eq, isNull, sql } from "drizzle-orm";
import { machineDevice } from "../../server/auth/machines.ts";
import type { Principal } from "../../server/auth/principal.ts";
import { hashSecret, principalIsLive } from "../../server/auth/tokens.ts";
import { ApiError } from "../../server/http/errors.ts";
import { computeContributionPlacements, type PlacementDeps } from "../../server/mailbox/placement.ts";
import { type WorkerExecutor, workerExecutor } from "../../server/publish/executor.ts";
import { checkPublishSignal, contributionSlots, publishSlots } from "../../server/publish/lifecycle.ts";
import type { Db, Queries } from "../client.ts";
import { comments, contributors, instances, placements, threads, tokens } from "../schema.ts";
import { requireCommentGrant } from "./grants.ts";
import { newestRevision, requireReview } from "./thread-access.ts";
import { placementSnapshots } from "./threads.ts";

const messages: Record<ContributionRefusal, string> = {
  "quote-missing": "The quote does not match the named passage.",
  "quote-repeated": "The quote occurs more than once in the named passage.",
  "lines-mismatch": "The lines or their context do not match the named range.",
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
  deps: PlacementDeps,
) {
  const inputs = request.comments.map(({ target, body }, at) => ({ at, target, body }));
  const summary =
    request.summary === undefined
      ? []
      : [{ at: "summary" as const, target: { kind: "review" as const }, body: request.summary }];
  const accepted = [];
  const refused: ContributionResult["refused"] = [];
  for (const { at, target, body } of [...inputs, ...summary]) {
    const threadId = randomUUID();
    const computed = await computeContributionPlacements(ownerId, threadId, target, snapshots, deps);
    if (typeof computed === "string") refused.push({ at, reason: computed, message: messages[computed] });
    else accepted.push({ at, threadId, commentId: randomUUID(), body, ...computed });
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

export async function contribute(
  ownerId: string,
  db: Db,
  reviewId: string,
  principal: Principal,
  request: ContributionRequest,
  deps: PlacementDeps,
  now: () => number,
) {
  const codeHash = hashSecret(request.code);
  const { revision, label } = request;
  const targets = request.comments.map(({ target }) => target);
  async function checkAccess(q: Queries) {
    // The grant admits a paired machine from any instance of this owner.
    await requireReview(ownerId, q, reviewId);
    await contributionMachine(ownerId, q, principal, now());
    return requireCommentGrant(ownerId, q, reviewId, codeHash, now());
  }
  const releaseBatch = await contributionSlots.acquire(deps.signal);
  let releasePublish: (() => void) | undefined;
  let worker: WorkerExecutor | undefined;
  try {
    // Check after any preceding batch commits, before competing with owner threads for a publish slot.
    await db.read(async (q) => {
      const grantId = await checkAccess(q);
      const size = targets.length + (request.summary === undefined ? 0 : 1);
      await checkContributionLimits(ownerId, q, reviewId, grantId, principal.tokenId, label, size);
    });
    releasePublish = await publishSlots.acquire(deps.signal);
    if (!deps.executor) worker = workerExecutor();
    for (let attempt = 0; attempt < 3; attempt++) {
      const snapshots = await db.query(async (q) => {
        await checkAccess(q);
        return placementSnapshots(ownerId, q, reviewId, revision, targets);
      });
      const createdRevisionId = snapshots[0]?.revision.id;
      if (!createdRevisionId) throw new ApiError("invalid_target");
      const { accepted, refused } = await prepareBatch(ownerId, request, snapshots, {
        ...deps,
        executor: deps.executor ?? worker,
      });
      const committed = await db.transaction(async (q) => {
        checkPublishSignal(deps.signal);
        await requireReview(ownerId, q, reviewId);
        const time = now();
        const grantId = await requireCommentGrant(ownerId, q, reviewId, codeHash, time);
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
          for (const { at, threadId, commentId, target, body, rows } of accepted) {
            const scope = { ownerId, reviewId, createdAt: time, updatedAt: time };
            await q.insert(threads).values({ ...scope, id: threadId, target, createdRevisionId });
            await q
              .insert(comments)
              .values({ ...scope, id: commentId, threadId, author: "contributor", contributorId, body });
            for (const row of rows) await q.insert(placements).values({ ownerId, reviewId, threadId, ...row });
            result.posted.push({ at, threadId, commentId });
          }
        }
        return { result, newest: newest.seq };
      });
      if (committed) return committed;
    }
    throw new ApiError("publish_conflict");
  } finally {
    try {
      await worker?.close();
    } finally {
      releasePublish?.();
      releaseBatch();
    }
  }
}
