import { randomBytes, randomUUID } from "node:crypto";
import {
  type GrantIssued,
  type GrantList,
  type GrantScope,
  type GrantView,
  type IssueGrantRequest,
  LIMITS,
} from "@recense/contract";
import { and, count, desc, eq, gt, isNull } from "drizzle-orm";
import { hashSecret } from "../../server/auth/tokens.ts";
import { ApiError } from "../../server/http/errors.ts";
import type { Db, Queries } from "../client.ts";
import { contributors, grants } from "../schema.ts";
import { requireReview } from "./thread-access.ts";

function active(ownerId: string, reviewId: string, now: number) {
  return and(
    eq(grants.ownerId, ownerId),
    eq(grants.reviewId, reviewId),
    isNull(grants.revokedAt),
    gt(grants.expiresAt, now),
  );
}

function view(
  row: Pick<typeof grants.$inferSelect, "id" | "scopes" | "createdAt" | "expiresAt">,
  contributors: number,
): GrantView {
  return {
    id: row.id,
    scopes: row.scopes,
    createdAt: new Date(row.createdAt).toISOString(),
    expiresAt: new Date(row.expiresAt).toISOString(),
    contributors,
  };
}

export function issueGrant(
  ownerId: string,
  db: Db,
  reviewId: string,
  createdBy: string,
  request: IssueGrantRequest,
  now: () => number,
): Promise<GrantIssued> {
  return db.transaction(async (q) => {
    await requireReview(ownerId, q, reviewId);
    const createdAt = now();
    const total = await q
      .select({ n: count() })
      .from(grants)
      .where(active(ownerId, reviewId, createdAt))
      .get();
    if ((total?.n ?? 0) >= LIMITS.activeGrantsPerItem) throw new ApiError("invalid_state", "grant_limit");
    const code = `op_${randomBytes(32).toString("base64url")}`;
    const row = { id: randomUUID(), scopes: request.scopes, createdAt, expiresAt: createdAt + LIMITS.grantMs };
    await q.insert(grants).values({ ...row, ownerId, reviewId, createdBy, codeHash: hashSecret(code) });
    return { grant: view(row, 0), code };
  });
}

export function listGrants(ownerId: string, db: Db, reviewId: string, now: () => number): Promise<GrantList> {
  return db.readSnapshot(async (q) => {
    await requireReview(ownerId, q, reviewId, undefined, true, false, true);
    const rows = await q
      .select({
        id: grants.id,
        scopes: grants.scopes,
        createdAt: grants.createdAt,
        expiresAt: grants.expiresAt,
        contributors: count(contributors.id),
      })
      .from(grants)
      .leftJoin(
        contributors,
        and(
          eq(contributors.ownerId, ownerId),
          eq(contributors.reviewId, reviewId),
          eq(contributors.grantId, grants.id),
        ),
      )
      .where(active(ownerId, reviewId, now()))
      .groupBy(grants.id)
      .orderBy(desc(grants.createdAt), desc(grants.id));
    return { grants: rows.map((row) => view(row, row.contributors)) };
  });
}

export function revokeGrants(ownerId: string, db: Db, reviewId: string, now: () => number) {
  return db.transaction(async (q) => {
    await requireReview(ownerId, q, reviewId, undefined, true, false, true);
    const revokedAt = now();
    await q
      .update(grants)
      .set({ revokedAt })
      .where(active(ownerId, reviewId, revokedAt));
  });
}

export async function requireGrant(
  ownerId: string,
  q: Queries,
  reviewId: string,
  codeHash: string,
  required: ReadonlySet<GrantScope>,
  now: number,
) {
  const grant = await q
    .select({ id: grants.id, scopes: grants.scopes, expiresAt: grants.expiresAt })
    .from(grants)
    .where(and(active(ownerId, reviewId, now), eq(grants.codeHash, codeHash)))
    .get();
  if (!grant || ![...required].every((scope) => grant.scopes.includes(scope)))
    throw new ApiError("not_found", "invalid_code");
  return grant;
}
