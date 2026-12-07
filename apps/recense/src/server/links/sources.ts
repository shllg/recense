import { RenderedBlock, RenderedWriteup } from "@recense/contract";
import { and, eq, inArray, isNull, ne, or } from "drizzle-orm";
import type { Queries } from "../../db/client.ts";
import { files, type revisions, topics, writeups } from "../../db/schema.ts";
import type { BlobStore } from "../../store/blobs.ts";
import { ApiError } from "../http/errors.ts";

export type ReadContext = { ownerId: string; q: Queries; blobs: BlobStore };
export type Revision = Pick<typeof revisions.$inferSelect, "id" | "seq" | "base">;

export async function blobText({ ownerId, q, blobs }: ReadContext, hash: string | null | undefined) {
  const bytes = hash && (await blobs.get(ownerId, hash, q));
  if (!bytes) throw new ApiError("not_found");
  return new TextDecoder().decode(bytes);
}

export async function readWriteup(ctx: ReadContext, revisionId: string) {
  const row = await ctx.q
    .select({ hash: writeups.renderedBlob })
    .from(writeups)
    .where(and(eq(writeups.ownerId, ctx.ownerId), eq(writeups.revisionId, revisionId)))
    .get();
  return RenderedWriteup.parse(JSON.parse(await blobText(ctx, row?.hash)));
}

export function readTopic({ q, ownerId }: ReadContext, revisionId: string, slug: string) {
  return q
    .select({ title: topics.title, summary: topics.summary })
    .from(topics)
    .where(and(eq(topics.ownerId, ownerId), eq(topics.revisionId, revisionId), eq(topics.slug, slug)))
    .get();
}

export async function docIndex({ q, ownerId }: ReadContext, revision: Revision, path: string, basePath?: string) {
  const owned = and(eq(files.ownerId, ownerId), eq(files.revisionId, revision.id), ne(files.role, "asset"));
  // A rename can live on a diff row beside the doc row that holds the content.
  const renamed =
    basePath === undefined
      ? undefined
      : q
          .select({ path: files.path })
          .from(files)
          .where(and(owned, or(eq(files.oldPath, basePath), and(isNull(files.oldPath), eq(files.path, basePath)))))
          .orderBy(files.ord)
          .limit(1);
  const rows = await q
    .select({
      path: files.path,
      oldPath: files.oldPath,
      role: files.role,
      mediaType: files.mediaType,
      rendered: files.renderedBlob,
      source: files.newBlob,
    })
    .from(files)
    .where(and(owned, or(eq(files.path, path), renamed && inArray(files.path, renamed))))
    .orderBy(files.ord);
  return { base: revision.base, files: rows };
}

export async function docBlocks(ctx: ReadContext, doc?: { path: string; rendered: string | null }) {
  if (!doc?.rendered) return [];
  return [
    {
      where: { area: "doc" as const, path: doc.path },
      blocks: RenderedBlock.array().parse(JSON.parse(await blobText(ctx, doc.rendered))),
    },
  ];
}
