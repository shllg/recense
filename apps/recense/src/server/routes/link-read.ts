import { ItemReadRequest, LINK_READ_WAITING, LinkReadRequest } from "@recense/contract";
import type { Context, Hono } from "hono";
import type { AppDeps } from "../app.ts";
import type { AppEnv } from "../auth/principal.ts";
import { parseBody } from "../http/body.ts";
import { ApiError } from "../http/errors.ts";
import { ownerQueue } from "../http/owner-queue.ts";
import { readReviewItem } from "../links/item.ts";
import { boundedLinkRun, readReviewLink } from "../links/read.ts";
import type { ReadContext } from "../links/sources.ts";
import { type WorkerExecutor, workerExecutor } from "../publish/executor.ts";

const acquireRead = ownerQueue("link_read_busy", LINK_READ_WAITING);

async function queuedRead<T>(c: Context<AppEnv>, deps: AppDeps, read: (ctx: ReadContext) => Promise<T>) {
  const ownerId = c.get("principal").ownerId;
  const signal = c.req.raw.signal;
  const release = await acquireRead(ownerId, signal);
  let worker: WorkerExecutor | undefined;
  try {
    if (signal.aborted) throw new ApiError("invalid_request");
    const run: ReadContext["run"] = (work) => {
      if (signal.aborted) throw new ApiError("invalid_request");
      if (deps.publishExecutor) return deps.publishExecutor(work);
      worker ??= workerExecutor();
      return worker(work);
    };
    return await deps.db.read((q) => read({ ownerId, q, blobs: deps.blobs, run }));
  } finally {
    try {
      await worker?.close();
    } finally {
      release();
    }
  }
}

export function linkReadRoutes(app: Hono<AppEnv>, deps: AppDeps) {
  app.post("/api/v1/reviews/:id/read", async (c) => {
    const link = parseBody(c, LinkReadRequest);
    return c.json(
      await queuedRead(c, deps, ({ run, ...db }) => readReviewLink(db, c.req.param("id"), link, boundedLinkRun(run))),
    );
  });
  app.post("/api/v1/reviews/:id/read-item", async (c) => {
    const request = parseBody(c, ItemReadRequest);
    return c.json(await queuedRead(c, deps, ({ run, ...db }) => readReviewItem(db, c.req.param("id"), request, run)));
  });
}
