import { LINK_READ_WAITING, LinkReadRequest } from "@recense/contract";
import type { Hono } from "hono";
import type { AppDeps } from "../app.ts";
import type { AppEnv } from "../auth/principal.ts";
import { parseBody } from "../http/body.ts";
import { ApiError } from "../http/errors.ts";
import { ownerQueue } from "../http/owner-queue.ts";
import { boundedLinkRun, readReviewLink } from "../links/read.ts";
import { type WorkerExecutor, workerExecutor } from "../publish/executor.ts";

const acquireRead = ownerQueue("link_read_busy", LINK_READ_WAITING);

export function linkReadRoutes(app: Hono<AppEnv>, deps: AppDeps) {
  app.post("/api/v1/reviews/:id/read", async (c) => {
    const link = parseBody(c, LinkReadRequest);
    const ownerId = c.get("principal").ownerId;
    const signal = c.req.raw.signal;
    const release = await acquireRead(ownerId, signal);
    let worker: WorkerExecutor | undefined;
    try {
      if (signal.aborted) throw new ApiError("invalid_request");
      const run = boundedLinkRun((work) => {
        if (signal.aborted) throw new ApiError("invalid_request");
        if (deps.publishExecutor) return deps.publishExecutor(work);
        worker ??= workerExecutor();
        return worker(work);
      });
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
