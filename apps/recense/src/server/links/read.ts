import { LINK_READ_MARKDOWN_BYTES, type LinkRead, type ReviewLink } from "@recense/contract";
import {
  baseDocPath,
  type LinkContent,
  linkedDocFile,
  linkedPassage,
  resolveLinkedBlock,
  resolveLinkedContent,
  topicMarkdown,
} from "@recense/core";
import { and, desc, eq } from "drizzle-orm";
import { requireReview } from "../../db/repo/thread-access.ts";
import { revisions } from "../../db/schema.ts";
import { ApiError } from "../http/errors.ts";
import { blobText, docBlocks, docIndex, type ReadContext, type Revision, readTopic, readWriteup } from "./sources.ts";
import { readThread } from "./thread.ts";

async function writeupSources(ctx: ReadContext, revision: Revision) {
  const { sections } = await readWriteup(ctx, revision.id);
  return sections.map(({ blocks, label }) => ({ blocks, where: { area: "writeup" as const, section: label } }));
}

async function topicContent(ctx: ReadContext, revision: Revision, slug: string): Promise<LinkContent | undefined> {
  const topic = await readTopic(ctx, revision.id, slug);
  if (!topic) return;
  const writeup = await readWriteup(ctx, revision.id);
  return {
    spot: "topic",
    where: { area: "writeup", section: topic.title },
    revision: revision.seq,
    markdown: topicMarkdown({ ...topic, slug }, writeup),
  };
}

async function spotContent(
  ctx: ReadContext,
  reviewId: string,
  old: Revision,
  latest: Revision,
  { search, hash }: ReviewLink,
) {
  const same = old.id === latest.id;
  const id = hash.slice(7);
  if (search.tab === "comments") return readThread(ctx, reviewId, latest, hash.slice(8));
  if (search.tab === "writeup") {
    if (hash.startsWith("#topic-")) {
      const original = await topicContent(ctx, old, id);
      if (!original || same) return original;
      return resolveLinkedContent(old.seq, original, latest.seq, await topicContent(ctx, latest, id));
    }
    const original = await writeupSources(ctx, old);
    return resolveLinkedBlock(id, old.seq, original, latest.seq, same ? original : await writeupSources(ctx, latest));
  }

  const mediaType = "span" in search ? "text/html" : "text/markdown";
  const originalIndex = await docIndex(ctx, old, search.doc);
  const original = linkedDocFile(originalIndex, search.doc, mediaType);
  if (!original) return;
  const basePath = old.base === latest.base ? baseDocPath(originalIndex.files, search.doc) : undefined;
  const newest = same
    ? original
    : linkedDocFile(await docIndex(ctx, latest, search.doc, basePath), search.doc, mediaType, originalIndex);
  if ("span" in search) {
    const passage = async (doc: typeof newest, revision: Revision): Promise<LinkContent | undefined> => {
      if (!doc?.source) return;
      const markdown = linkedPassage(await blobText(ctx, doc.source), search.span);
      if (markdown !== undefined)
        return { spot: "passage", where: { area: "doc", path: doc.path }, revision: revision.seq, markdown };
    };
    const linked = await passage(original, old);
    if (!linked || same) return linked;
    return resolveLinkedContent(old.seq, linked, latest.seq, await passage(newest, latest));
  }
  const sources = await docBlocks(ctx, original);
  return resolveLinkedBlock(id, old.seq, sources, latest.seq, same ? sources : await docBlocks(ctx, newest));
}

export async function readReviewLink(ctx: ReadContext, reviewId: string, link: ReviewLink): Promise<LinkRead> {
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
  const result = { reviewId, title: review.title, linkedRevision: from, latestRevision: latest.seq, ...content };
  if (Buffer.byteLength(content.markdown) <= LINK_READ_MARKDOWN_BYTES) return result;
  const bytes = new Uint8Array(LINK_READ_MARKDOWN_BYTES);
  const { written } = new TextEncoder().encodeInto(content.markdown, bytes);
  return {
    ...result,
    markdown: new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes.subarray(0, written)),
    truncated: true,
  };
}
