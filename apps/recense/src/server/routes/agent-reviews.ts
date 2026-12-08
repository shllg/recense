import { AgentItemTagsChange, AgentReviewItem, AgentReviewQuery } from "@recense/contract";
import type { Hono } from "hono";
import type { Queries } from "../../db/client.ts";
import { changeAgentItemTags } from "../../db/repo/agent-item-tags.ts";
import { listAgentReviews } from "../../db/repo/agent-reviews.ts";
import type { AppDeps } from "../app.ts";
import type { AppEnv } from "../auth/principal.ts";
import { parseBody } from "../http/body.ts";
import { ApiError } from "../http/errors.ts";

export function agentReviewRoutes(app: Hono<AppEnv>, deps: AppDeps) {
  app.get("/api/v1/agent/reviews", async (c) => {
    const params = c.req.queries();
    const single = (name: keyof AgentReviewQuery) => {
      const values = params[name];
      if (values && values.length > 1) throw new ApiError("invalid_request");
      return values?.[0];
    };
    const query = AgentReviewQuery.safeParse({
      head: single("head"),
      key: single("key"),
      diff: single("diff"),
      tag: single("tag"),
    });
    if (!query.success) throw new ApiError("invalid_request");
    return c.json(
      await listAgentReviews(deps.db, c.get("principal"), deps.config.baseUrl, query.data, {
        now: deps.now(),
        signal: c.req.raw.signal,
      }),
    );
  });

  app.on(["GET", "PATCH"], "/api/v1/agent/reviews/:id/tags", async (c) => {
    const { ownerId, instanceId } = c.get("principal");
    const id = AgentReviewItem.shape.id.safeParse(c.req.param("id"));
    if (!id.success) throw new ApiError("unknown_review");
    const change = c.req.method === "PATCH" ? parseBody(c, AgentItemTagsChange) : null;
    const run = (q: Queries) => changeAgentItemTags(ownerId, q, instanceId, id.data, change, deps.now());
    const result = change ? await deps.db.transaction(run) : await deps.db.readSnapshot(run);
    if (change) deps.events?.emit(ownerId, { type: "tags", reviewId: id.data });
    return c.json(result);
  });
}
