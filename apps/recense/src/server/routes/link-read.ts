import { LinkReadRequest } from "@recense/contract";
import type { Hono } from "hono";
import type { AppDeps } from "../app.ts";
import type { AppEnv } from "../auth/principal.ts";
import { parseBody } from "../http/body.ts";
import { readReviewLink } from "../links/read.ts";

export function linkReadRoutes(app: Hono<AppEnv>, deps: AppDeps) {
  app.post("/api/v1/reviews/:id/read", async (c) => {
    const link = parseBody(c, LinkReadRequest);
    const ownerId = c.get("principal").ownerId;
    return c.json(
      await deps.db.read((q) => readReviewLink({ ownerId, q, blobs: deps.blobs }, c.req.param("id"), link)),
    );
  });
}
