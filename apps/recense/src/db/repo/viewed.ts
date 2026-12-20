import { OTHER_TOPIC, PublishRequest, type TopicMeta, type ViewedRequest } from "@recense/contract";
import { type TopicContent, type TopicMedia, topicDigest } from "@recense/core";
import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { ApiError } from "../../server/http/errors.ts";
import type { BlobStore } from "../../store/blobs.ts";
import type { Db, Queries } from "../client.ts";
import { files, revisions, topics, viewedFiles, viewedTopics, writeups } from "../schema.ts";
import { topicView } from "./reviews.ts";
import { requireReview } from "./thread-access.ts";

type Topic = Omit<TopicMeta, "importance">;

type TopicSources = Record<string, TopicContent>;

/**
 * Reads only the topic Markdown and image pins the digest needs. A source that is not JSON or has no
 * readable topics gives no content for any topic, the same on the writer and the reader path.
 */
export async function readTopicSources(
  ownerId: string,
  q: Queries,
  blobs: BlobStore,
  sourceBlob: string,
): Promise<TopicSources> {
  const bytes = await blobs.get(ownerId, sourceBlob, q);
  if (!bytes) throw new ApiError("not_found");
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return {};
  }
  const source = parsed as { topics?: unknown; mediaPins?: unknown } | null;
  const raw = source?.topics;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const entries = PublishRequest.shape.mediaPins.safeParse(source?.mediaPins).data;
  const mediaPins = entries?.length ? new Map(entries.map(({ path, pins }) => [path, pins])) : undefined;
  const sources: TopicSources = Object.create(null);
  for (const [slug, value] of Object.entries(raw)) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
    const entry: TopicSources[string] = {};
    if (mediaPins) entry.mediaPins = mediaPins;
    for (const key of ["why", "example", "body"] as const) {
      const text = (value as Record<string, unknown>)[key];
      if (text === undefined) continue;
      if (typeof text !== "string") return {};
      entry[key] = text;
    }
    sources[slug] = entry;
  }
  return sources;
}

/** The revision's declared writeup images: assets without a parent doc, as [path, sha] pairs. */
export async function readTopicMedia(ownerId: string, q: Queries, revisionId: string): Promise<TopicMedia[]> {
  const rows = await q
    .select({ path: files.path, sha: sql<string | null>`coalesce(${files.newBlob}, ${files.removedBlob})` })
    .from(files)
    .where(
      and(
        eq(files.ownerId, ownerId),
        eq(files.revisionId, revisionId),
        eq(files.role, "asset"),
        isNull(files.parentDocId),
        ne(files.mediaType, "application/pdf"),
      ),
    );
  return rows.flatMap((row) => (row.sha ? [[row.path, row.sha] as const] : []));
}

/** Diff paths without a declared topic belong to Other changes, including in older revisions. */
export function viewedGroups<File extends { topic: string | null; path: string }>(
  topicRows: Topic[],
  diffFiles: File[],
) {
  const groups = new Map<string, { topic: Topic; files: File[] }>();
  for (const topic of topicRows) groups.set(topic.slug, { topic, files: [] });
  const other = groups.get(OTHER_TOPIC.slug) ?? { topic: { ...OTHER_TOPIC, summary: "" }, files: [] };
  for (const file of diffFiles) (groups.get(file.topic ?? "") ?? other).files.push(file);
  if (other.files.length) groups.set(OTHER_TOPIC.slug, other);
  return groups;
}

async function prepareViewedTopics(
  ownerId: string,
  q: Queries,
  blobs: BlobStore,
  reviewId: string,
  revisionId: string,
  request: ViewedRequest,
  diffFiles: { topic: string | null; path: string }[],
  now: number,
) {
  const paths = new Set(request.paths);
  const slugs = new Set(request.topics);
  if (!slugs.size && request.viewed) return { paths, remove: [], upsert: [] };

  const topicRows = await q
    .select()
    .from(topics)
    .where(and(eq(topics.ownerId, ownerId), eq(topics.revisionId, revisionId)));
  const groups = viewedGroups(topicRows.map(topicView), diffFiles);
  const selected = [...slugs].map((slug) => {
    const group = groups.get(slug);
    if (!group) throw new ApiError("invalid_request");
    for (const file of group.files) paths.add(file.path);
    return group;
  });
  if (!request.viewed) {
    for (const { topic, files } of groups.values())
      if (files.some((file) => paths.has(file.path))) slugs.add(topic.slug);
    return { paths, remove: [...slugs], upsert: [] };
  }

  let sources: Awaited<ReturnType<typeof readTopicSources>> | undefined;
  let media: TopicMedia[] = [];
  const row = await q
    .select({ source: writeups.sourceBlob })
    .from(writeups)
    .where(and(eq(writeups.ownerId, ownerId), eq(writeups.revisionId, revisionId)))
    .get();
  if (!row) throw new ApiError("not_found");
  if (selected.some(({ topic }) => topic.slug !== OTHER_TOPIC.slug)) {
    sources = await readTopicSources(ownerId, q, blobs, row.source);
    media = await readTopicMedia(ownerId, q, revisionId);
  }
  const values = await Promise.all(
    selected.map(async ({ topic, files }) => ({
      ownerId,
      reviewId,
      slug: topic.slug,
      revisionSeq: request.revision,
      createdAt: now,
      digest: await topicDigest(
        topic,
        sources?.[topic.slug],
        media,
        files.map((file) => file.path),
      ),
    })),
  );
  return { paths, remove: [], upsert: values };
}

export async function setViewed(
  ownerId: string,
  db: Db,
  blobs: BlobStore,
  reviewId: string,
  request: ViewedRequest,
  now: number,
) {
  const { paths, selected, remove, upsert } = await db.read(async (q) => {
    await requireReview(ownerId, q, reviewId);
    const revision = await q
      .select({ id: revisions.id })
      .from(revisions)
      .where(and(eq(revisions.ownerId, ownerId), eq(revisions.reviewId, reviewId), eq(revisions.seq, request.revision)))
      .get();
    if (!revision) throw new ApiError("not_found");
    const rows = await q
      .select({ topic: files.topicSlug, path: files.path, oldBlob: files.oldBlob, newBlob: files.newBlob })
      .from(files)
      .where(and(eq(files.ownerId, ownerId), eq(files.revisionId, revision.id), eq(files.role, "diff")));
    const byPath = new Map(rows.map((file) => [file.path, file]));
    const { paths, remove, upsert } = await prepareViewedTopics(
      ownerId,
      q,
      blobs,
      reviewId,
      revision.id,
      request,
      rows,
      now,
    );
    const selected = [...paths].map((path) => {
      const file = byPath.get(path);
      if (!file) throw new ApiError("invalid_request");
      return {
        path,
        oldBlob: file.oldBlob,
        newBlob: file.newBlob,
        ownerId,
        reviewId,
        revisionSeq: request.revision,
        createdAt: now,
      };
    });
    return { paths: [...paths], selected, remove, upsert };
  });
  return db.transaction(
    async (q) => {
      // The revision is immutable, but the review can move or be binned during preparation.
      await requireReview(ownerId, q, reviewId);
      const scope = and(eq(viewedTopics.ownerId, ownerId), eq(viewedTopics.reviewId, reviewId));
      if (remove.length) await q.delete(viewedTopics).where(and(scope, inArray(viewedTopics.slug, remove)));
      if (upsert.length)
        await q
          .insert(viewedTopics)
          .values(upsert)
          .onConflictDoUpdate({
            target: [viewedTopics.ownerId, viewedTopics.reviewId, viewedTopics.slug],
            set: { revisionSeq: request.revision, createdAt: now, digest: sql`excluded.digest` },
            setWhere: scope,
          });
      // Bound statement parameters even for a whole topic at the revision file limit.
      for (let start = 0; start < paths.length; start += 500) {
        if (request.viewed) {
          await q
            .insert(viewedFiles)
            .values(selected.slice(start, start + 500))
            .onConflictDoUpdate({
              target: [viewedFiles.ownerId, viewedFiles.reviewId, viewedFiles.path],
              set: {
                revisionSeq: sql`excluded.revision_seq`,
                oldBlob: sql`excluded.old_blob`,
                newBlob: sql`excluded.new_blob`,
                createdAt: sql`excluded.created_at`,
              },
              setWhere: and(eq(viewedFiles.ownerId, ownerId), eq(viewedFiles.reviewId, reviewId)),
            });
        } else {
          await q
            .delete(viewedFiles)
            .where(
              and(
                eq(viewedFiles.ownerId, ownerId),
                eq(viewedFiles.reviewId, reviewId),
                inArray(viewedFiles.path, paths.slice(start, start + 500)),
              ),
            );
        }
      }
    },
    { offThread: true },
  );
}
