import { LINK_READ_RUN_MS, type LinkRead, type ReviewLink } from "@recense/contract";
import { baseDocPath, linkedDocFile } from "@recense/core";
import { and, desc, eq } from "drizzle-orm";
import { requireReview } from "../../db/repo/thread-access.ts";
import { revisions } from "../../db/schema.ts";
import { ApiError } from "../http/errors.ts";
import { WorkTimeout } from "../publish/executor.ts";
import { blobBytes, docIndex, type ReadContext, type Revision, readTopic, writeupBytes } from "./sources.ts";
import { readThread } from "./thread.ts";
import { type LinkSource, limitMarkdown } from "./work.ts";

async function spotContent(ctx: ReadContext, reviewId: string, old: Revision, latest: Revision, link: ReviewLink) {
  const { search, hash } = link;
  if (search.tab === "comments") return limitMarkdown(await readThread(ctx, reviewId, latest, hash.slice(8)));
  let original: LinkSource | undefined;
  let newest: LinkSource | undefined;
  if (search.tab === "writeup") {
    const source = async (revision: Revision) => {
      const topic = hash.startsWith("#topic-") ? await readTopic(ctx, revision.id, hash.slice(7)) : undefined;
      if (hash.startsWith("#topic-") && !topic) return;
      const bytes = await writeupBytes(ctx, revision.id);
      return bytes && { bytes, topic };
    };
    original = await source(old);
    if (original && old.id !== latest.id) newest = await source(latest);
  } else {
    const mediaType = "span" in search ? "text/html" : "text/markdown";
    const originalIndex = await docIndex(ctx, old, search.doc);
    const doc = linkedDocFile(originalIndex, search.doc, mediaType);
    const source = async (file: typeof doc) => {
      if (!file || (mediaType === "text/markdown" && file.rendered === null)) return;
      const hash = "span" in search ? file.source : file.rendered;
      if (!hash) throw new ApiError("not_found");
      const bytes = await blobBytes(ctx, hash);
      return { path: file.path, bytes };
    };
    original = await source(doc);
    if (original && old.id !== latest.id) {
      const basePath = old.base === latest.base ? baseDocPath(originalIndex.files, search.doc) : undefined;
      const index = await docIndex(ctx, latest, search.doc, basePath);
      newest = await source(linkedDocFile(index, search.doc, mediaType, originalIndex));
    }
  }
  if (!original) return;
  const result = await ctx.run({ kind: "link-read", original, newest, link, latest: latest.seq });
  if (result.kind !== "link-read") throw new ApiError("internal");
  return result.content;
}

export async function readReviewLink(
  db: Omit<ReadContext, "run">,
  reviewId: string,
  link: ReviewLink,
  run: ReadContext["run"],
): Promise<LinkRead> {
  const ctx = { ...db, run };
  const { ownerId, q } = ctx;
  // This owner-wide read deliberately omits the origin restriction used by take and reply.
  const review = await requireReview(ownerId, q, reviewId, undefined, false);
  const owned = and(eq(revisions.ownerId, ownerId), eq(revisions.reviewId, reviewId));
  const fields = { id: revisions.id, seq: revisions.seq, base: revisions.base };
  const latest = await q.select(fields).from(revisions).where(owned).orderBy(desc(revisions.seq)).limit(1).get();
  const from = link.search.from;
  if (!latest || from > latest.seq) throw new ApiError("not_found");
  const old =
    latest.seq === from
      ? latest
      : await q
          .select(fields)
          .from(revisions)
          .where(and(owned, eq(revisions.seq, from)))
          .get();
  const content = old && (await spotContent(ctx, reviewId, old, latest, link));
  if (!content) throw new ApiError("not_found");
  return { reviewId, title: review.title, linkedRevision: from, latestRevision: latest.seq, ...content };
}

export function boundedLinkRun(execute: ReadContext["run"], deadline?: number): ReadContext["run"] {
  return async (work) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const remaining = deadline === undefined ? LINK_READ_RUN_MS : deadline - performance.now();
      if (remaining <= 0) throw new WorkTimeout();
      return await Promise.race([
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new WorkTimeout()), Math.ceil(remaining));
        }),
        execute(work),
      ]);
    } catch (error) {
      if (error instanceof WorkTimeout)
        throw new ApiError("too_large", deadline === undefined ? "link_read_timeout" : "item_read_timeout");
      throw error;
    } finally {
      clearTimeout(timer);
    }
  };
}
