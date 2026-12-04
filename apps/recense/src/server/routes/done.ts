import { DoneQuery } from "@recense/contract";
import type { Hono } from "hono";
import { listDone } from "../../db/repo/done.ts";
import type { AppDeps } from "../app.ts";
import type { AppEnv } from "../auth/principal.ts";
import { ApiError } from "../http/errors.ts";

export function doneRoutes(app: Hono<AppEnv>, deps: AppDeps) {
  app.get("/api/v1/done", async (c) => {
    const query = DoneQuery.safeParse(c.req.query());
    if (!query.success) throw new ApiError("invalid_request");
    return c.json(await listDone(c.get("principal").ownerId, deps.db, query.data));
  });
}
