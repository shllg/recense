import {
  type DiffImageView,
  diffImageType,
  docViewOf,
  type HtmlDocChanges,
  InboxList,
  LIMITS,
  OTHER_TOPIC,
  PublishMeta,
  type ReviewRevision,
  ReviewView,
  RevisionView,
  SourceContent,
  type ThreadView,
  wireHtmlLook,
} from "@recense/contract";
import { blockHash, topicDigest } from "@recense/core";
import {
  and,
  asc,
  count,
  desc,
  eq,
  getTableColumns,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  max,
  ne,
  not,
  notInArray,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import type { Hono } from "hono";
import type { Queries } from "../../db/client.ts";
import { listGroups } from "../../db/repo/groups.ts";
import { topicView } from "../../db/repo/reviews.ts";
import { snoozeInEffect } from "../../db/repo/snooze.ts";
import { readTopicMedia, readTopicSources, viewedGroups } from "../../db/repo/viewed.ts";
import {
  agentNotes,
  agentWaiters,
  changedBlocks,
  comments,
  deliveries,
  diffImages,
  docAssets,
  files,
  instances,
  placements,
  repos,
  reviewGroupMembers,
  reviewPins,
  reviews,
  revisions,
  sends,
  threads,
  topics,
  viewedFiles,
  viewedTopics,
  writeups,
} from "../../db/schema.ts";
import type { AppDeps } from "../app.ts";
import type { AppEnv } from "../auth/principal.ts";
import { ApiError } from "../http/errors.ts";
import { MEDIA_TYPES } from "../media.ts";
import { noteView } from "../publish/notes.ts";
import { sourceChanges, sourceIdPrefix, storedSourceParts } from "../publish/source-parts.ts";
import { type FileSetting, readFileSetting, readSettings } from "../settings.ts";
import { commentHtml } from "./comment-html.ts";

export function publishMeta(rendered: unknown) {
  const meta = PublishMeta.safeParse(rendered);
  // Invalid stored values are dropped, never shown.
  return meta.success
    ? { links: meta.data.links ?? [], repoUrl: meta.data.repoUrl ?? null, issueRefs: meta.data.issueRefs ?? [] }
    : {};
}

/** Counts use one grouped query per kind, independent of the number of inbox rows. */
async function inbox(ownerId: string, q: Queries, deps: AppDeps, file: FileSetting, reviewId?: string) {
  const latest = q
    .select({ reviewId: revisions.reviewId, seq: max(revisions.seq).as("newest_seq") })
    .from(revisions)
    .where(eq(revisions.ownerId, ownerId))
    .groupBy(revisions.reviewId)
    .as("latest");
  const now = deps.now();
  const serverTime = new Date(now).toISOString();
  const settings = await readSettings(ownerId, q, file);
  const approvedActiveHours = settings.approvedActiveHours.value;
  const approvedActiveLimit = settings.approvedActiveLimit.value;
  const doneDays = settings.doneDays.value;
  const inDoneWindow = doneDays > 0 ? gt(reviews.updatedAt, now - doneDays * 86_400_000) : undefined;
  const livePin = and(isNotNull(reviewPins.reviewId), isNull(reviews.movedToUrl));
  const approvedWindow = approvedActiveHours * 3_600_000;
  const cutoff = now - approvedWindow;
  const select = (where: SQL | undefined, order: SQL[], limit: number) =>
    q
      .select({
        review: reviews,
        groupId: reviewGroupMembers.groupId,
        pinnedAt: reviewPins.createdAt,
        pinOrder: reviewPins.position,
        origin: { id: instances.id, name: instances.name },
        repo: repos.key,
        repoName: repos.name,
        newestRevision: latest.seq,
      })
      .from(reviews)
      .leftJoin(
        reviewGroupMembers,
        and(eq(reviewGroupMembers.ownerId, ownerId), eq(reviewGroupMembers.reviewId, reviews.id)),
      )
      .innerJoin(latest, eq(latest.reviewId, reviews.id))
      .leftJoin(reviewPins, and(eq(reviewPins.ownerId, ownerId), eq(reviewPins.reviewId, reviews.id)))
      .innerJoin(instances, eq(instances.id, reviews.originInstanceId))
      .leftJoin(repos, and(eq(repos.ownerId, ownerId), eq(repos.id, reviews.repoId)))
      .where(
        and(
          eq(reviews.ownerId, ownerId),
          reviewId === undefined
            ? isNull(reviews.binnedAt)
            : or(isNull(reviews.binnedAt), isNotNull(reviews.movedToUrl)),
          where,
        ),
      )
      .orderBy(...order)
      .limit(limit)
      .all();
  let remainingPins: number = LIMITS.pins;
  const selectBlock = async (where: SQL | undefined, order: SQL[]) => {
    const rows = await select(where, order, LIMITS.inboxItems);
    if (remainingPins === 0 || rows.length < LIMITS.inboxItems) return rows;
    const listed = new Set(rows.map(({ review }) => review.id));
    const pinned = await select(
      and(where, livePin, listed.size ? notInArray(reviews.id, [...listed]) : undefined),
      order,
      remainingPins,
    );
    const overflow = pinned.filter(({ review }) => !listed.has(review.id));
    remainingPins -= overflow.length;
    return [...rows, ...overflow];
  };
  const asleep = and(isNotNull(reviews.snoozedAt), or(isNull(reviews.snoozedUntil), gt(reviews.snoozedUntil, now)));
  const isOpen = eq(reviews.state, "open");
  const recentlyApproved = and(
    sql`${approvedActiveHours} > 0`,
    eq(reviews.state, "approved"),
    isNotNull(reviews.approvedAt),
    gt(reviews.approvedAt, cutoff),
  );
  const activity = (review: typeof reviews.$inferSelect) =>
    review.state === "open" ? Math.max(review.updatedAt, review.snoozedUntil ?? 0) : review.updatedAt;
  const active =
    reviewId === undefined
      ? await selectBlock(and(isNull(reviewGroupMembers.groupId), isOpen, not(asleep as SQL)), [
          sql`max(${reviews.updatedAt}, coalesce(${reviews.snoozedUntil}, 0)) desc`,
          asc(reviews.id),
        ])
      : [];
  const places = Math.min(approvedActiveLimit, LIMITS.inboxItems - active.length);
  if (reviewId === undefined && approvedActiveHours > 0 && places > 0)
    active.push(
      ...(await select(
        and(isNull(reviewGroupMembers.groupId), recentlyApproved),
        [desc(reviews.approvedAt), asc(reviews.id)],
        places,
      )),
    );
  const activeApprovedIds = new Set(
    active.filter(({ review }) => review.state === "approved").map(({ review }) => review.id),
  );
  const rows =
    reviewId === undefined
      ? [
          ...active,
          ...(await selectBlock(and(isNull(reviewGroupMembers.groupId), isOpen, asleep), [
            asc(sql`${reviews.snoozedUntil} is null`),
            asc(reviews.snoozedUntil),
            asc(reviews.id),
          ])),
          ...(await selectBlock(isNotNull(reviewGroupMembers.groupId), [
            sql`case when ${reviews.state} = 'open' and ${reviews.snoozedUntil} <= ${now}
              then max(${reviews.updatedAt}, ${reviews.snoozedUntil}) else ${reviews.updatedAt} end desc`,
            asc(reviews.id),
          ])),
          ...(await selectBlock(
            and(
              isNull(reviewGroupMembers.groupId),
              ne(reviews.state, "open"),
              or(inDoneWindow, livePin),
              activeApprovedIds.size ? notInArray(reviews.id, [...activeApprovedIds]) : undefined,
            ),
            [desc(reviews.updatedAt), asc(reviews.id)],
          )),
        ]
      : await select(eq(reviews.id, reviewId), [asc(reviews.id)], 1);
  const groups = reviewId === undefined ? await listGroups(ownerId, q) : [];
  if (!rows.length) return { items: [], groups, serverTime, approvedActiveHours, approvedActiveLimit };
  const ids = rows.map((row) => row.review.id);
  const drafts = await q
    .select({ id: comments.reviewId, count: count() })
    .from(comments)
    .where(
      and(
        eq(comments.ownerId, ownerId),
        inArray(comments.reviewId, ids),
        eq(comments.author, "user"),
        isNull(comments.sendId),
      ),
    )
    .groupBy(comments.reviewId)
    .all();
  const open = await q
    .select({ id: threads.reviewId, count: count() })
    .from(threads)
    .where(and(eq(threads.ownerId, ownerId), inArray(threads.reviewId, ids), ne(threads.state, "resolved")))
    .groupBy(threads.reviewId)
    .all();
  const pending = await q
    .select({ id: sends.reviewId, count: count() })
    .from(sends)
    .leftJoin(
      deliveries,
      and(
        eq(deliveries.ownerId, ownerId),
        eq(deliveries.reviewId, sends.reviewId),
        eq(deliveries.id, sends.deliveryId),
      ),
    )
    .where(
      and(
        eq(sends.ownerId, ownerId),
        inArray(sends.reviewId, ids),
        isNull(sends.setAsideAt),
        isNull(deliveries.confirmedAt),
      ),
    )
    .groupBy(sends.reviewId)
    .all();
  const answered =
    reviewId === undefined
      ? await q
          .select({ id: sends.reviewId })
          .from(sends)
          .innerJoin(
            revisions,
            and(
              eq(revisions.ownerId, ownerId),
              eq(revisions.reviewId, sends.reviewId),
              eq(revisions.id, sends.revisionId),
            ),
          )
          .innerJoin(latest, and(eq(latest.reviewId, sends.reviewId), eq(latest.seq, revisions.seq)))
          .where(and(eq(sends.ownerId, ownerId), inArray(sends.reviewId, ids), isNull(sends.setAsideAt)))
          .groupBy(sends.reviewId)
          .all()
      : [];
  const answeredIds = new Set(answered.map((row) => row.id));
  // Latest confirmed delivery that carried a live Send made on the review's newest revision.
  const confirmed = await q
    .select({ id: sends.reviewId, seq: revisions.seq, at: max(deliveries.confirmedAt) })
    .from(sends)
    .innerJoin(
      deliveries,
      and(
        eq(deliveries.ownerId, ownerId),
        eq(deliveries.reviewId, sends.reviewId),
        eq(deliveries.id, sends.deliveryId),
      ),
    )
    .innerJoin(revisions, and(eq(revisions.ownerId, ownerId), eq(revisions.id, sends.revisionId)))
    .where(
      and(
        eq(sends.ownerId, ownerId),
        inArray(sends.reviewId, ids),
        isNull(sends.setAsideAt),
        isNotNull(deliveries.confirmedAt),
      ),
    )
    .groupBy(sends.reviewId, revisions.seq)
    .all();
  const newestSeq = new Map(rows.map(({ review, newestRevision }) => [review.id, newestRevision]));
  // A published document has an empty writeup and no diff base on its newest revision.
  const shapes = await q
    .select({ id: revisions.reviewId, seq: revisions.seq, empty: revisions.writeupEmpty, base: revisions.base })
    .from(revisions)
    .where(and(eq(revisions.ownerId, ownerId), inArray(revisions.reviewId, ids)))
    .all();
  const publishIds = new Set(
    shapes.filter((row) => row.seq === newestSeq.get(row.id) && row.empty && row.base === null).map((row) => row.id),
  );
  const pickedUp = new Map<string, number>();
  for (const row of confirmed) if (row.at !== null && row.seq === newestSeq.get(row.id)) pickedUp.set(row.id, row.at);
  const draftCounts = new Map(drafts.map((row) => [row.id, row.count]));
  const openCounts = new Map(open.map((row) => [row.id, row.count]));
  const pendingIds = new Set(pending.map((row) => row.id));
  const directWaits = await q
    .select({ reviewId: agentWaiters.reviewId })
    .from(agentWaiters)
    .where(
      and(
        eq(agentWaiters.ownerId, ownerId),
        inArray(agentWaiters.reviewId, ids),
        gt(agentWaiters.expiresAt, deps.now()),
      ),
    )
    .groupBy(agentWaiters.reviewId);
  const waitingIds = new Set(directWaits.map((row) => row.reviewId));
  const items = rows.map(({ review, origin, repo, repoName, newestRevision, groupId, pinnedAt, pinOrder }) => {
    const snoozed = review.state === "open" && snoozeInEffect(review, now);
    const activeUntil =
      approvedActiveHours > 0 &&
      review.state === "approved" &&
      review.approvedAt !== null &&
      (reviewId === undefined && groupId === null ? activeApprovedIds.has(review.id) : review.approvedAt > cutoff)
        ? new Date(review.approvedAt + approvedWindow).toISOString()
        : null;
    return {
      id: review.id,
      groupId,
      pinnedAt: pinnedAt === null || review.movedToUrl !== null ? null : new Date(pinnedAt).toISOString(),
      pinOrder: pinnedAt === null || review.movedToUrl !== null ? null : pinOrder,
      title: review.title,
      origin,
      repo,
      project: review.project ?? (repoName !== ".git" ? repoName : null),
      branch: review.branch,
      state: review.state,
      newestRevision,
      unsentCount: draftCounts.get(review.id) ?? 0,
      openThreads: openCounts.get(review.id) ?? 0,
      pendingSend: pendingIds.has(review.id),
      agentWaiting: (deps.events?.agentWaiting(ownerId, review.id) ?? false) || waitingIds.has(review.id),
      updatedAt: new Date(review.updatedAt).toISOString(),
      movedTo: review.movedToUrl,
      importedAt: review.importedAt === null ? null : new Date(review.importedAt).toISOString(),
      list:
        review.state === "settled" || (review.state === "approved" && activeUntil === null)
          ? ("done" as const)
          : snoozed
            ? ("snoozed" as const)
            : ("active" as const),
      snoozed,
      activeUntil,
      snoozedUntil: snoozed && review.snoozedUntil !== null ? new Date(review.snoozedUntil).toISOString() : null,
      releasedAt: review.releasedAt === null ? null : new Date(review.releasedAt).toISOString(),
      kind: publishIds.has(review.id) ? ("publish" as const) : ("review" as const),
      pickedUpAt: pickedUp.has(review.id) ? new Date(pickedUp.get(review.id) as number).toISOString() : null,
    };
  });
  const group = (item: (typeof items)[number]) => {
    if (item.state === "approved") return 4;
    if (item.agentWaiting) return 0;
    if (item.unsentCount > 0) return 1;
    // A pub is a document to read, so a Send on it does not move it to Answered.
    return item.kind === "review" && answeredIds.has(item.id) ? 3 : 2;
  };
  const activities = new Map(rows.map(({ review }) => [review.id, activity(review)]));
  return {
    groups,
    serverTime,
    approvedActiveHours,
    approvedActiveLimit,
    items:
      reviewId === undefined
        ? [
            ...items
              .filter((item) => item.groupId === null && item.list === "active")
              .sort(
                (a, b) =>
                  group(a) - group(b) ||
                  (activities.get(b.id) ?? 0) - (activities.get(a.id) ?? 0) ||
                  (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
              ),
            ...items.filter((item) => item.groupId !== null || item.list !== "active"),
          ]
        : items,
  };
}

async function revisionView(ownerId: string, q: Queries, deps: AppDeps, reviewId: string, seq: number) {
  const revision = await q
    .select()
    .from(revisions)
    .where(and(eq(revisions.ownerId, ownerId), eq(revisions.reviewId, reviewId), eq(revisions.seq, seq)))
    .get();
  if (!revision) throw new ApiError("not_found");
  const revisionId = revision.id;
  const marks = await q
    .select({ ...getTableColumns(viewedFiles), fileId: files.id, flag: files.flag, oldPath: files.oldPath })
    .from(viewedFiles)
    // LEFT JOIN preserves the mark-first query plan: other reviews' files are never scanned.
    .leftJoin(
      revisions,
      and(eq(revisions.ownerId, ownerId), eq(revisions.reviewId, reviewId), eq(revisions.seq, viewedFiles.revisionSeq)),
    )
    .leftJoin(
      files,
      and(
        eq(files.ownerId, ownerId),
        eq(files.revisionId, revisions.id),
        eq(files.path, viewedFiles.path),
        eq(files.role, "diff"),
      ),
    )
    .where(and(eq(viewedFiles.ownerId, ownerId), eq(viewedFiles.reviewId, reviewId)));
  const marksByPath = new Map(marks.filter((mark) => mark.fileId !== null).map((mark) => [mark.path, mark]));
  const fileRows = await q
    .select()
    .from(files)
    .where(and(eq(files.ownerId, ownerId), eq(files.revisionId, revisionId), ne(files.role, "asset")))
    .orderBy(files.ord, files.id)
    .all();
  const fileIds = q
    .select({ id: files.id })
    .from(files)
    .where(and(eq(files.ownerId, ownerId), eq(files.revisionId, revisionId)));
  const imageSides = await q
    .select()
    .from(diffImages)
    .where(and(eq(diffImages.ownerId, ownerId), inArray(diffImages.fileId, fileIds)));
  const sidesByFile = Map.groupBy(imageSides, (row) => row.fileId);
  function fileImage(file: typeof files.$inferSelect): DiffImageView | undefined {
    const rows = sidesByFile.get(file.id);
    if (file.role !== "diff" || !rows) return undefined;
    const image: DiffImageView = { old: null, new: null };
    let previousHash: string | null = null;
    for (const row of rows) {
      const mediaType = diffImageType(row.side === "old" ? (file.oldPath ?? file.path) : file.path);
      if (!mediaType) return undefined;
      image[row.side] = { mediaType, flag: row.flag };
      if (row.blob && previousHash === row.blob) image.unchanged = true;
      previousHash = row.blob;
    }
    return image;
  }
  const noteRows = await q
    .select({ note: agentNotes })
    .from(agentNotes)
    .where(and(eq(agentNotes.ownerId, ownerId), inArray(agentNotes.fileId, fileIds)))
    .orderBy(agentNotes.fileId, agentNotes.ord);
  const notesByFile = new Map<string, ReturnType<typeof noteView>[]>();
  for (const { note } of noteRows) {
    const notes = notesByFile.get(note.fileId) ?? [];
    notes.push(noteView(note));
    notesByFile.set(note.fileId, notes);
  }
  const topicRows = await q
    .select()
    .from(topics)
    .where(and(eq(topics.ownerId, ownerId), eq(topics.revisionId, revisionId)))
    .orderBy(topics.importance, sql`${topics}.rowid`)
    .all();
  const topicMarks = await q
    .select({ slug: viewedTopics.slug, digest: viewedTopics.digest, revisionSeq: viewedTopics.revisionSeq })
    .from(viewedTopics)
    .where(
      and(
        eq(viewedTopics.ownerId, ownerId),
        eq(viewedTopics.reviewId, reviewId),
        inArray(viewedTopics.slug, [...topicRows.map((row) => row.slug), OTHER_TOPIC.slug]),
      ),
    );
  const writeup = await q
    .select({ source: writeups.sourceBlob, rendered: writeups.renderedBlob })
    .from(writeups)
    .where(and(eq(writeups.ownerId, ownerId), eq(writeups.revisionId, revisionId)))
    .get();
  const readJson = async (hash: string): Promise<unknown> => {
    const bytes = await deps.blobs.get(ownerId, hash, q);
    if (!bytes) throw new ApiError("not_found");
    return JSON.parse(new TextDecoder().decode(bytes));
  };
  if (!writeup) throw new ApiError("not_found");
  const rendered = await readJson(writeup.rendered);
  const htmlDocIds = fileRows
    .filter((file) => file.role === "doc" && file.mediaType === "text/html")
    .map((file) => file.id);
  const imageRows = htmlDocIds.length
    ? await q
        .select({ docId: docAssets.docId, path: files.path })
        .from(docAssets)
        .innerJoin(
          files,
          and(eq(files.ownerId, ownerId), eq(files.revisionId, revisionId), eq(files.id, docAssets.assetId)),
        )
        .where(
          and(
            eq(docAssets.ownerId, ownerId),
            eq(docAssets.revisionId, revisionId),
            inArray(docAssets.docId, htmlDocIds),
            eq(files.role, "asset"),
            inArray(files.mediaType, MEDIA_TYPES),
          ),
        )
        .all()
    : [];
  const imagesByDoc = new Map<string, string[]>();
  for (const { docId, path } of imageRows) {
    const images = imagesByDoc.get(docId) ?? [];
    images.push(path);
    imagesByDoc.set(docId, images);
  }
  for (const images of imagesByDoc.values()) images.sort();
  const lastSend = await q
    .select({ seq: revisions.seq })
    .from(sends)
    .innerJoin(
      revisions,
      and(eq(revisions.ownerId, ownerId), eq(revisions.reviewId, reviewId), eq(revisions.id, sends.revisionId)),
    )
    .where(and(eq(sends.ownerId, ownerId), eq(sends.reviewId, reviewId)))
    .orderBy(desc(sql`${sends}.rowid`))
    .limit(1)
    .get();
  const changedSince = Math.max(lastSend?.seq ?? 0, 1);
  const reviewWindow = and(
    eq(revisions.ownerId, ownerId),
    eq(revisions.reviewId, reviewId),
    gt(revisions.seq, changedSince),
    lte(revisions.seq, seq),
  );
  const changed = await q
    .select({ blockId: changedBlocks.blockId, revision: max(revisions.seq) })
    .from(changedBlocks)
    .innerJoin(revisions, and(reviewWindow, eq(revisions.id, changedBlocks.revisionId)))
    .where(eq(changedBlocks.ownerId, ownerId))
    .groupBy(changedBlocks.blockId)
    .orderBy(changedBlocks.blockId)
    .all();
  // The change window can include source paths that have since been removed.
  const sourcePrefixes = new Set<string>();
  if (changed.some(({ blockId }) => blockId.startsWith("doc-"))) {
    const paths = await q
      .selectDistinct({ path: files.path })
      .from(files)
      .innerJoin(revisions, and(reviewWindow, eq(revisions.id, files.revisionId)))
      .where(and(eq(files.ownerId, ownerId), eq(files.role, "doc"), eq(files.mediaType, "text/plain")));
    for (const { path } of paths)
      if (docViewOf({ path }) === "rendered") sourcePrefixes.add(await sourceIdPrefix(path));
  }
  const changedById = new Map(changed.map(({ blockId, revision }) => [blockId, revision]));
  const docs = [];
  for (const file of fileRows) {
    if (file.role !== "doc") continue;
    const metadata = {
      ...(file.title !== null ? { title: file.title } : {}),
      ...(file.headings !== null ? { headings: file.headings } : {}),
    };
    if (file.mediaType === "text/plain") {
      const stored = file.renderedBlob ? await readJson(file.renderedBlob).catch(() => undefined) : undefined;
      const content = SourceContent.safeParse(stored);
      const parts =
        content.success && docViewOf({ path: file.path }) === "rendered" ? storedSourceParts(stored) : undefined;
      docs.push({
        path: file.path,
        kind: "source",
        ...(file.title ? { title: file.title } : {}),
        language: content.success ? content.data.language : "text",
        lines: content.success ? content.data.lines : [],
        ...(parts ? { changes: sourceChanges(parts, await sourceIdPrefix(file.path), changedById) } : {}),
        ...(!content.success ? { unrendered: true } : {}),
      });
    } else if (file.mediaType === "text/html") {
      let changes: HtmlDocChanges | undefined;
      if (file.parts !== null) {
        const prefix = `doc-${await blockHash(file.path)}-`;
        const marks: HtmlDocChanges["marks"] = [];
        for (const [index, hash] of file.parts.entries()) {
          const revision = changedById.get(prefix + hash);
          if (revision !== undefined && revision !== null) marks.push({ index, revision });
        }
        changes = { parts: file.parts.length, marks };
      }
      docs.push({
        ...metadata,
        path: file.path,
        kind: "html",
        changes,
        images: imagesByDoc.get(file.id) ?? [],
        ...(file.look !== null ? { look: file.look } : {}),
        ...(file.colorScheme !== null ? { colorScheme: file.colorScheme } : {}),
        contentUrl: `/content/${revision.contentKey}${file.id.replaceAll("-", "")}/${file.path.split("/").map(encodeURIComponent).join("/")}`,
      });
    } else {
      docs.push({
        path: file.path,
        kind: "markdown",
        ...metadata,
        ...(file.terms !== null && file.renderedBlob ? { terms: file.terms } : {}),
        blocks: file.renderedBlob ? await readJson(file.renderedBlob) : [],
      });
    }
  }
  const threadRows = await q
    .select({ thread: threads, createdOn: revisions.seq, placement: placements })
    .from(threads)
    .innerJoin(
      revisions,
      and(
        eq(revisions.ownerId, ownerId),
        eq(revisions.reviewId, reviewId),
        eq(revisions.id, threads.createdRevisionId),
      ),
    )
    .leftJoin(
      placements,
      and(
        eq(placements.ownerId, ownerId),
        eq(placements.reviewId, reviewId),
        eq(placements.threadId, threads.id),
        eq(placements.revisionId, revisionId),
      ),
    )
    .where(and(eq(threads.ownerId, ownerId), eq(threads.reviewId, reviewId)))
    .orderBy(sql`${threads}.rowid`)
    .all();
  const commentRows = await q
    .select({ comment: comments, sentOn: revisions.seq })
    .from(comments)
    .leftJoin(sends, and(eq(sends.ownerId, ownerId), eq(sends.reviewId, reviewId), eq(sends.id, comments.sendId)))
    .leftJoin(
      revisions,
      and(eq(revisions.ownerId, ownerId), eq(revisions.reviewId, reviewId), eq(revisions.id, sends.revisionId)),
    )
    .where(and(eq(comments.ownerId, ownerId), eq(comments.reviewId, reviewId)))
    .orderBy(sql`${comments}.rowid`)
    .all();
  const byThread = new Map<string, ThreadView["comments"]>();
  for (const { comment, sentOn } of commentRows) {
    const list = byThread.get(comment.threadId) ?? [];
    list.push({
      id: comment.id,
      author: comment.author,
      body: comment.body,
      sent: comment.sendId !== null,
      sentOn: comment.author === "user" ? sentOn : null,
      ...(comment.outcome === null ? {} : { outcome: comment.outcome }),
    });
    byThread.set(comment.threadId, list);
  }
  // Comment Markdown renders on read, never stored; null leaves the comment as plain text.
  const meta = publishMeta(rendered);
  const everyComment = [...byThread.values()].flat();
  const htmls = await commentHtml(
    deps,
    ownerId,
    everyComment.map((comment) => comment.body),
    "repoUrl" in meta && meta.repoUrl ? meta.repoUrl : undefined,
  );
  everyComment.forEach((comment, index) => {
    comment.html = htmls[index] ?? null;
  });
  const view = RevisionView.parse({
    seq,
    base: revision.base,
    head: revision.head,
    main: revision.main,
    writeupEmpty: revision.writeupEmpty,
    topics: topicRows.map(topicView),
    files: fileRows.map((file) => {
      const mark = file.role === "diff" ? marksByPath.get(file.path) : undefined;
      const image = fileImage(file);
      return {
        ...(image && { image }),
        id: file.id,
        path: file.path,
        oldPath: file.oldPath,
        role: file.role,
        status: file.status,
        topic: file.topicSlug,
        order: file.ord,
        mediaType: file.mediaType,
        ...(file.role === "doc" && file.mediaType === "text/plain" ? { view: "source" } : {}),
        flag: file.flag,
        hasOld: file.oldBlob !== null,
        hasNew: file.newBlob !== null,
        ...(file.role === "diff" && file.additions !== null && file.deletions !== null
          ? { counts: { additions: file.additions, deletions: file.deletions } }
          : {}),
        ...(notesByFile.has(file.id) ? { notes: notesByFile.get(file.id) } : {}),
        ...(mark
          ? {
              viewed: (
                mark.flag !== null || file.flag !== null
                  ? mark.revisionSeq === seq
                  : mark.oldBlob === file.oldBlob && mark.newBlob === file.newBlob && mark.oldPath === file.oldPath
              )
                ? "viewed"
                : "stale",
              viewedOn: mark.revisionSeq,
            }
          : {}),
      };
    }),
    writeup: rendered,
    // The rendered blob carries the publish-level fields beside its sections; RenderedWriteup strips them.
    ...meta,
    docs,
    threads: threadRows.map(({ thread, createdOn, placement }) => ({
      id: thread.id,
      target: thread.target,
      state: thread.state,
      createdOn,
      comments: byThread.get(thread.id) ?? [],
      placement:
        placement?.status === "placed"
          ? { status: "placed", location: placement.location }
          : { status: "unplaced", reason: placement?.reason ?? "not-placed" },
    })),
    changedBlocks: changed.filter(({ blockId }) => !sourcePrefixes.has(blockId.slice(0, "doc-00000000-".length))),
    changedSince,
  });
  if (topicMarks.length) {
    const declared = topicMarks.some((mark) => mark.slug !== OTHER_TOPIC.slug);
    const sources = declared ? await readTopicSources(ownerId, q, deps.blobs, writeup.source) : undefined;
    const media = declared ? await readTopicMedia(ownerId, q, revisionId) : [];
    const groups = viewedGroups(
      view.topics,
      view.files.filter((file) => file.role === "diff"),
    );
    for (const mark of topicMarks) {
      const group = groups.get(mark.slug);
      if (!group) continue;
      const digest = await topicDigest(
        group.topic,
        sources?.[mark.slug],
        media,
        group.files.map((file) => file.path),
      );
      const stale = digest !== mark.digest || group.files.some((file) => file.viewed === "stale");
      if (stale || group.files.every((file) => file.viewed === "viewed"))
        view.viewedTopics.push({ slug: mark.slug, viewed: stale ? "stale" : "viewed", viewedOn: mark.revisionSeq });
    }
  }
  return view;
}

/** A direct read refuses a binned review unless it is a moved copy. */
async function refuseBinned(ownerId: string, q: Queries, reviewId: string) {
  const review = await q
    .select({ binnedAt: reviews.binnedAt, movedToUrl: reviews.movedToUrl })
    .from(reviews)
    .where(and(eq(reviews.ownerId, ownerId), eq(reviews.id, reviewId)))
    .get();
  if (review && review.binnedAt !== null && review.movedToUrl === null) throw new ApiError("review_in_bin");
}

async function reviewRevisions(ownerId: string, q: Queries, reviewId: string, now: number): Promise<ReviewRevision[]> {
  const rows = await q
    .select({ id: revisions.id, seq: revisions.seq, createdAt: revisions.createdAt })
    .from(revisions)
    .where(and(eq(revisions.ownerId, ownerId), eq(revisions.reviewId, reviewId)))
    .orderBy(revisions.seq);
  const newest = rows.at(-1);
  if (!newest) return [];
  const reviewSends = and(eq(sends.ownerId, ownerId), eq(sends.reviewId, reviewId));
  const delivery = and(
    eq(deliveries.ownerId, ownerId),
    eq(deliveries.reviewId, reviewId),
    eq(deliveries.id, sends.deliveryId),
  );
  const claimed = or(isNotNull(deliveries.confirmedAt), gte(deliveries.leaseUntil, now));
  const expired = and(isNotNull(sends.deliveryId), isNull(deliveries.confirmedAt), lt(deliveries.leaseUntil, now));
  // Releasing an expired claim clears both deliveryId and setAsideAt before take decides again.
  const waiting = or(and(isNull(sends.deliveryId), isNull(sends.setAsideAt)), expired);
  const sendOrder = sql<number>`${sends}.rowid`;
  // Unary + prevents the max(rowid) shortcut from walking the owner's Sends in rowid order.
  const lastQueuedGo = q
    .select({ order: sql<number>`coalesce(max(+${sendOrder}), 0)` })
    .from(sends)
    .leftJoin(deliveries, delivery)
    .where(and(reviewSends, eq(sends.kind, "go"), waiting));
  // take cannot deliver a waiting approval ahead of a queued go. An earlier queued go can still share its claim and set it aside; the next take decides.
  const stands = or(
    and(claimed, isNull(sends.setAsideAt)),
    and(waiting, eq(sends.revisionId, newest.id), gt(sendOrder, lastQueuedGo)),
  );
  const activity = await q
    .select({
      revisionId: sends.revisionId,
      sends: sql<number>`count(*) filter (where ${sends.kind} = 'go')`,
      approval: sql<ReviewRevision["approval"]>`case
        when count(*) filter (where ${sends.kind} = 'approve' and ${stands}) > 0 then 'approved'
        when count(*) filter (where ${sends.kind} = 'approve') > 0 then 'set-aside'
        end`,
    })
    .from(sends)
    .leftJoin(deliveries, delivery)
    .where(reviewSends)
    .groupBy(sends.revisionId);
  const sentComments = await q
    .select({ revisionId: sends.revisionId, count: count() })
    .from(sends)
    // Keep the review's Sends first, then look up each Send's comments by send_id.
    .crossJoin(comments)
    .where(
      and(
        reviewSends,
        eq(sends.kind, "go"),
        eq(comments.ownerId, ownerId),
        eq(comments.reviewId, reviewId),
        eq(comments.sendId, sends.id),
        eq(comments.author, "user"),
      ),
    )
    .groupBy(sends.revisionId);
  const byRevision = new Map(activity.map((row) => [row.revisionId, row]));
  const commentCounts = new Map(sentComments.map((row) => [row.revisionId, row.count]));
  return rows.map(({ id, seq, createdAt }) => {
    const activity = byRevision.get(id);
    return {
      seq,
      createdAt: new Date(createdAt).toISOString(),
      sends: activity?.sends ?? 0,
      sentComments: commentCounts.get(id) ?? 0,
      approval: activity?.approval ?? null,
    };
  });
}

export function reviewRoutes(app: Hono<AppEnv>, deps: AppDeps) {
  app.get("/api/v1/reviews", async (c) => {
    const ownerId = c.get("principal").ownerId;
    const file = await readFileSetting(deps.configFile);
    const list = await deps.db.read((q) => inbox(ownerId, q, deps, file));
    return c.json(InboxList.parse(list));
  });
  app.get("/api/v1/reviews/:id", async (c) => {
    const ownerId = c.get("principal").ownerId;
    const reviewId = c.req.param("id");
    const file = await readFileSetting(deps.configFile);
    const view = await deps.db.read(async (q) => {
      await refuseBinned(ownerId, q, reviewId);
      const {
        items: [item],
      } = await inbox(ownerId, q, deps, file, reviewId);
      if (!item) throw new ApiError("unknown_review");
      const review = await q
        .select({ intentReviewId: reviews.intentReviewId, originInstanceId: reviews.originInstanceId })
        .from(reviews)
        .where(and(eq(reviews.ownerId, ownerId), eq(reviews.id, reviewId)))
        .get();
      if (!review) throw new ApiError("unknown_review");
      const relatedFields = { id: reviews.id, title: reviews.title, state: reviews.state };
      const intent = review.intentReviewId
        ? await q
            .select(relatedFields)
            .from(reviews)
            .where(
              and(
                eq(reviews.ownerId, ownerId),
                eq(reviews.id, review.intentReviewId),
                eq(reviews.originInstanceId, review.originInstanceId),
                isNull(reviews.binnedAt),
                isNull(reviews.movedToUrl),
                ne(reviews.id, reviewId),
              ),
            )
            .get()
        : undefined;
      const code = await q
        .select(relatedFields)
        .from(reviews)
        .where(
          and(
            eq(reviews.ownerId, ownerId),
            eq(reviews.intentReviewId, reviewId),
            eq(reviews.originInstanceId, review.originInstanceId),
            isNull(reviews.binnedAt),
            isNull(reviews.movedToUrl),
            ne(reviews.id, reviewId),
          ),
        )
        .orderBy(desc(reviews.updatedAt), asc(reviews.id))
        .limit(LIMITS.relatedReviews)
        .all();
      return ReviewView.parse({
        ...item,
        related: [
          ...(intent ? [{ ...intent, role: "intent" }] : []),
          ...code.map((entry) => ({ ...entry, role: "code" })),
        ],
        revisions: await reviewRevisions(ownerId, q, reviewId, deps.now()),
      });
    });
    return c.json(view);
  });
  app.get("/api/v1/reviews/:id/revisions/:seq", async (c) => {
    const ownerId = c.get("principal").ownerId;
    const reviewId = c.req.param("id");
    const view = await deps.db.read(async (q) => {
      const review = await q
        .select({ id: reviews.id, binnedAt: reviews.binnedAt, movedToUrl: reviews.movedToUrl })
        .from(reviews)
        .where(and(eq(reviews.ownerId, ownerId), eq(reviews.id, reviewId)))
        .get();
      if (!review) throw new ApiError("unknown_review");
      if (review.binnedAt !== null && review.movedToUrl === null) throw new ApiError("review_in_bin");
      const seq = Number(c.req.param("seq"));
      if (!/^[1-9]\d*$/.test(c.req.param("seq")) || !Number.isSafeInteger(seq)) throw new ApiError("not_found");
      return revisionView(ownerId, q, deps, reviewId, seq);
    });
    // The wire spells the recense look as it was before the rename, so a 0.17 browser bundle still reads it.
    return c.json({
      ...view,
      docs: view.docs.map((doc) => (doc.kind === "html" && doc.look ? { ...doc, look: wireHtmlLook(doc.look) } : doc)),
    });
  });
}
