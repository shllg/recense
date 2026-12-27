import {
  ClearContributorRequest,
  ClearContributorResult,
  ContributionRequest,
  IssueGrantRequest,
  TakePicksRequest,
  TakePicksResult,
} from "@recense/contract";
import type { Hono } from "hono";
import { clearContributor, contribute, grantBatchCounter } from "../../db/repo/contributions.ts";
import { issueGrant, listGrants, revokeGrants } from "../../db/repo/grants.ts";
import { takePicks } from "../../db/repo/threads.ts";
import type { AppDeps } from "../app.ts";
import type { AppEnv } from "../auth/principal.ts";
import { parseBody } from "../http/body.ts";

export function secondOpinionRoutes(app: Hono<AppEnv>, deps: AppDeps) {
  const countBatch = grantBatchCounter();
  app.post("/api/v1/reviews/:id/grants", async (c) => {
    const { ownerId, tokenId } = c.get("principal");
    const request = parseBody(c, IssueGrantRequest);
    return c.json(await issueGrant(ownerId, deps.db, c.req.param("id"), tokenId, request, deps.now), 201);
  });
  app.get("/api/v1/reviews/:id/grants", async (c) => {
    return c.json(await listGrants(c.get("principal").ownerId, deps.db, c.req.param("id"), deps.now));
  });
  app.delete("/api/v1/reviews/:id/grants", async (c) => {
    await revokeGrants(c.get("principal").ownerId, deps.db, c.req.param("id"), deps.now);
    return c.body(null, 204);
  });
  app.post("/api/v1/reviews/:id/picks/take", async (c) => {
    const { ownerId } = c.get("principal");
    const reviewId = c.req.param("id");
    const request = parseBody(c, TakePicksRequest);
    const { taken, threadId } = await takePicks(ownerId, deps.db, reviewId, request, deps.now());
    if (threadId) deps.events?.emit(ownerId, { type: "thread", reviewId, revision: request.revision, threadId });
    return c.json(TakePicksResult.parse({ taken }));
  });
  app.post("/api/v1/reviews/:id/contributors/clear", async (c) => {
    const { ownerId } = c.get("principal");
    const reviewId = c.req.param("id");
    const request = parseBody(c, ClearContributorRequest);
    const { deleted, newest, threadId } = await clearContributor(ownerId, deps.db, reviewId, request);
    // One thread event refreshes the whole review without filling the stream's queue.
    deps.events?.emit(ownerId, { type: "thread", reviewId, revision: newest, threadId });
    return c.json(ClearContributorResult.parse({ deleted }));
  });
  app.post("/api/v1/reviews/:id/contributions", async (c) => {
    const principal = c.get("principal");
    const reviewId = c.req.param("id");
    const { result, newest } = await contribute(
      principal.ownerId,
      deps.db,
      reviewId,
      principal,
      parseBody(c, ContributionRequest),
      {
        blobs: deps.blobs,
        executor: deps.publishExecutor,
        signal: c.req.raw.signal,
        contributionMs: deps.contributionMs,
        countBatch,
      },
      deps.now,
    );
    for (const { threadId, commentId } of result.posted)
      deps.events?.emit(principal.ownerId, { type: "thread", reviewId, revision: newest, threadId, commentId });
    return c.json(result);
  });
}
