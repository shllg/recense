import { LinkReadRequest } from "@recense/contract";
import type { Hono } from "hono";
import type { AppDeps } from "../app.ts";
import type { AppEnv } from "../auth/principal.ts";
import { parseBody } from "../http/body.ts";
import { ApiError } from "../http/errors.ts";
import { ownerQueue } from "../http/owner-queue.ts";
import { readReviewLink } from "../links/read.ts";
import type { LinkWork } from "../links/work.ts";
import { type WorkerExecutor, WorkTimeout, workerExecutor } from "../publish/executor.ts";

const LINK_RENDER_MS = 10_000;
const acquireRead = ownerQueue("link_read_busy");

export function linkReadRoutes(app: Hono<AppEnv>, deps: AppDeps) {
  app.post("/api/v1/reviews/:id/read", async (c) => {
    const link = parseBody(c, LinkReadRequest);
    const ownerId = c.get("principal").ownerId;
    const release = await acquireRead(ownerId);
    let worker: WorkerExecutor | undefined;
    const run = async (work: LinkWork) => {
      if (!deps.publishExecutor && !worker) worker = workerExecutor();
      const execute = deps.publishExecutor ?? worker;
      if (!execute) throw new ApiError("internal");
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          execute(work),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new WorkTimeout()), LINK_RENDER_MS);
          }),
        ]);
      } catch (error) {
        if (error instanceof WorkTimeout) throw new ApiError("too_large", "link_read_timeout");
        throw error;
      } finally {
        clearTimeout(timer);
      }
    };
    try {
      return c.json(
        await deps.db.read((q) => readReviewLink({ ownerId, q, blobs: deps.blobs }, c.req.param("id"), link, run)),
      );
    } finally {
      try {
        await worker?.close();
      } finally {
        release();
      }
    }
  });
}
