import { PublishRequest } from "@recense/contract";
import type { Hono } from "hono";
import type { AppDeps } from "../app.ts";
import type { AppEnv } from "../auth/principal.ts";
import { parseBody } from "../http/body.ts";
import { ApiError } from "../http/errors.ts";
import { ingest } from "../publish/ingest.ts";

export function publishRoutes(app: Hono<AppEnv>, deps: AppDeps) {
  app.post("/api/v1/publish", async (c) => {
    const principal = c.get("principal");
    if (!principal.instanceId) throw new ApiError("forbidden");
    const request = parseBody(c, PublishRequest);
    const { released, ...result } = await ingest(principal.ownerId, principal.instanceId, request, {
      db: deps.db,
      blobs: deps.blobs,
      baseUrl: deps.config.baseUrl,
      executor: deps.publishExecutor,
      signal: c.req.raw.signal,
    });
    const { reviewId, revision } = result;
    deps.events?.emit(principal.ownerId, { type: "publish", reviewId, revision });
    if (released) deps.events?.emit(principal.ownerId, { type: "claimed", reviewId, revision });
    if (request.tags?.length) deps.events?.emit(principal.ownerId, { type: "tags", reviewId });
    return c.json(result);
  });
}
