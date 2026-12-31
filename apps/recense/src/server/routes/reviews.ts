import {
  type DiffImageView,
  diffImageType,
  docViewOf,
  type HtmlDocChanges,
  InboxList,
  LIMITS,
  NEEDS_YOU_PATH,
  OTHER_TOPIC,
  PublishMeta,
  QuestionSetView,
  RenderedWriteup,
  type ReviewRevision,
  ReviewView,
  type RevisionPublishMeta,
  RevisionView,
  SourceContent,
  type ThreadView,
  wireHtmlLook,
} from "@recense/contract";
import { MEDIA_URL_PREFIX, markRemovedMediaSources, topicDigest } from "@recense/core";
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
  notInArray,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import type { Hono } from "hono";
import type { Queries } from "../../db/client.ts";
import { overriddenPicks } from "../../db/repo/agent-reviews.ts";
import { listGroups } from "../../db/repo/groups.ts";
import { inboxRows, inboxSelection, isQuestionOpen } from "../../db/repo/items.ts";
import { publicAnswer } from "../../db/repo/questions.ts";
import { topicView } from "../../db/repo/reviews.ts";
import {
  addressedThreads,
  commentContributor,
  contributorFields,
  newestRevision,
} from "../../db/repo/thread-access.ts";
import { readTopicMedia, readTopicSources, viewedGroups } from "../../db/repo/viewed.ts";
import {
  agentNotes,
  blobs,
  changedBlocks,
  comments,
  contributors,
  deliveries,
  diffImages,
  docAssets,
  files,
  picks,
  placements,
  questionSets,
  reviewGroupMembers,
  reviewPins,
  reviews,
  revisionQuestions,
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
import { IMAGE_TYPES } from "../media.ts";
import { noteView } from "../publish/notes.ts";
import { divergentSourcePaths, docChangePrefix, sourceChanges, storedSourceParts } from "../publish/source-parts.ts";
import { type FileSetting, readFileSetting, readSettings } from "../settings.ts";
import { commentHtml } from "./comment-html.ts";

// What a revision view shows for a field its revision never stored.
const defaultPublishMeta = { links: [], repoUrl: null, issueRefs: [] } satisfies RevisionPublishMeta;

export function publishMeta(rendered: unknown): RevisionPublishMeta {
  const meta = PublishMeta.safeParse(rendered);
  // Invalid stored values are dropped, never shown.
  return meta.success ? { ...defaultPublishMeta, ...meta.data } : {};
}

/** Counts use one grouped query per kind, independent of the number of inbox rows. */
async function inbox(ownerId: string, q: Queries, deps: AppDeps, file: FileSetting, reviewId?: string) {
  const now = deps.now();
  const serverTime = new Date(now).toISOString();
  const settings = await readSettings(ownerId, q, file);
  const approvedActiveHours = settings.approvedActiveHours.value;
  const approvedActiveLimit = settings.approvedActiveLimit.value;
  const doneDays = settings.doneDays.value;
  const inDoneWindow = doneDays > 0 ? gt(reviews.updatedAt, now - doneDays * 86_400_000) : undefined;
  const livePin = and(isNotNull(reviewPins.reviewId), isNull(reviews.movedToUrl));
  const { select, asleep, openActive, activeApprovals } = inboxSelection(ownerId, q, now, reviewId);
  let remainingPins: number = LIMITS.pins;
  const selectBlock = async (where: SQL | undefined, order: SQL[]) => {
    const rows = await select(where, order, LIMITS.inboxItems);
    if (remainingPins === 0 || rows.length < LIMITS.inboxItems) return rows;
    const listed = new Set(rows.map((row) => row.id));
    const pinned = await select(
      and(where, livePin, listed.size ? notInArray(reviews.id, [...listed]) : undefined),
      order,
      remainingPins,
    );
    const overflow = pinned.filter((row) => !listed.has(row.id));
    remainingPins -= overflow.length;
    return [...rows, ...overflow];
  };
  const isOpen = eq(reviews.state, "open");
  const activity = (review: Pick<typeof reviews.$inferSelect, "state" | "updatedAt" | "snoozedUntil">) =>
    review.state === "open" ? Math.max(review.updatedAt, review.snoozedUntil ?? 0) : review.updatedAt;
  const active =
    reviewId === undefined
      ? await selectBlock(openActive, [
          sql`max(${reviews.updatedAt}, coalesce(${reviews.snoozedUntil}, 0)) desc`,
          asc(reviews.id),
        ])
      : [];
  const approvals =
    reviewId === undefined ? await activeApprovals(approvedActiveHours, approvedActiveLimit, active.length) : [];
  active.push(...approvals);
  const activeApprovedIds = new Set(approvals.map((row) => row.id));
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
  const { items, answeredIds } = await inboxRows(
    ownerId,
    q,
    rows.map((row) => row.id),
    {
      now,
      approvedActiveHours,
      activeApprovedIds: reviewId === undefined ? activeApprovedIds : undefined,
      agentWaiting: deps.events?.agentWaiting.bind(deps.events),
    },
  );
  const group = (item: (typeof items)[number]) => {
    if (item.state === "approved") return 4;
    if (item.agentWaiting) return 0;
    if (item.unsentCount > 0) return 1;
    // A pub is a document to read, so a Send on it does not move it to Answered.
    return item.kind !== "publish" && answeredIds.has(item.id) ? 3 : 2;
  };
  const activities = new Map(rows.map((review) => [review.id, activity(review)]));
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
            inArray(files.mediaType, IMAGE_TYPES),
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
  const changedById = new Map(changed.map(({ blockId, revision }) => [blockId, revision]));
  const divergent = divergentSourcePaths(fileRows);
  const removed = await q
    .select({ hash: files.removedBlob, at: files.removedAt })
    .from(files)
    .where(
      and(
        eq(files.ownerId, ownerId),
        eq(files.revisionId, revisionId),
        eq(files.role, "asset"),
        isNotNull(files.removedAt),
      ),
    )
    .orderBy(files.ord);
  const resources = await q
    .select({
      path: files.path,
      title: files.title,
      pages: files.pages,
      bytes: blobs.size,
      url: sql<string>`'/api/v1/media/' || ${blobs.sha256}`,
    })
    .from(files)
    .innerJoin(blobs, and(eq(blobs.ownerId, ownerId), eq(blobs.sha256, files.newBlob)))
    .where(
      and(
        eq(files.ownerId, ownerId),
        eq(files.revisionId, revisionId),
        eq(files.role, "asset"),
        isNull(files.parentDocId),
        eq(files.mediaType, "application/pdf"),
      ),
    )
    .orderBy(files.path);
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
      const lines = content.success ? content.data.lines : [];
      const parts =
        content.success && docViewOf({ path: file.path }) === "rendered" ? storedSourceParts(stored) : undefined;
      const changes = parts
        ? sourceChanges(parts, await docChangePrefix(file.path, divergent.has(file.path)), changedById, lines)
        : undefined;
      docs.push({
        path: file.path,
        kind: "source",
        ...(file.title ? { title: file.title } : {}),
        language: content.success ? content.data.language : "text",
        lines,
        ...(changes ? { changes } : {}),
        ...(!content.success ? { unrendered: true } : {}),
      });
    } else if (file.mediaType === "text/html") {
      let changes: HtmlDocChanges | undefined;
      if (file.parts !== null) {
        const prefix = await docChangePrefix(file.path);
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
    .select({ comment: comments, sentOn: revisions.seq, contributor: contributorFields, pick: picks })
    .from(comments)
    .leftJoin(contributors, commentContributor(ownerId, reviewId))
    .leftJoin(picks, and(eq(picks.ownerId, ownerId), eq(picks.reviewId, reviewId), eq(picks.commentId, comments.id)))
    .leftJoin(sends, and(eq(sends.ownerId, ownerId), eq(sends.reviewId, reviewId), eq(sends.id, comments.sendId)))
    .leftJoin(
      revisions,
      and(eq(revisions.ownerId, ownerId), eq(revisions.reviewId, reviewId), eq(revisions.id, sends.revisionId)),
    )
    .where(and(eq(comments.ownerId, ownerId), eq(comments.reviewId, reviewId)))
    .orderBy(sql`${comments}.rowid`)
    .all();
  const set = await q
    .select()
    .from(questionSets)
    .where(and(eq(questionSets.ownerId, ownerId), eq(questionSets.revisionId, revisionId)))
    .get();
  let questionSet: QuestionSetView | undefined;
  const states = await q
    .select({
      id: revisionQuestions.questionId,
      position: revisionQuestions.position,
      needsYou: revisionQuestions.needsYou,
      prompt: revisionQuestions.prompt,
      open: isQuestionOpen,
      fingerprint: revisionQuestions.fingerprint,
      options: revisionQuestions.options,
    })
    .from(revisionQuestions)
    .where(and(eq(revisionQuestions.ownerId, ownerId), eq(revisionQuestions.revisionId, revisionId)));
  const byId = new Map(states.map((row) => [row.id, row]));
  if (set?.renderedBlob) {
    questionSet = QuestionSetView.parse(await readJson(set.renderedBlob));
    for (const question of questionSet.questions) question.open = !!byId.get(question.id)?.open;
  }
  const viewedByThread = new Map<string, (typeof states)[number]>();
  const rowLabels = new Map<string, NonNullable<ThreadView["needsYou"]>>();
  const missing = new Set<string>();
  for (const {
    thread: { id, target },
  } of threadRows) {
    if (target.kind !== "question") continue;
    const row = byId.get(target.questionId);
    const isRow = target.path === NEEDS_YOU_PATH;
    if (row && !!row.needsYou === isRow) viewedByThread.set(id, row);
    if (!isRow) continue;
    if (row?.needsYou) rowLabels.set(row.id, { kind: row.needsYou, text: row.prompt });
    else missing.add(target.questionId);
  }
  if (missing.size) {
    // Prefer the last version at or before this revision, then the newest later one.
    const history = await q
      .select({ id: revisionQuestions.questionId, kind: revisionQuestions.needsYou, text: revisionQuestions.prompt })
      .from(revisionQuestions)
      .innerJoin(revisions, and(eq(revisions.ownerId, ownerId), eq(revisions.id, revisionQuestions.revisionId)))
      .where(
        and(
          eq(revisionQuestions.ownerId, ownerId),
          eq(revisionQuestions.reviewId, reviewId),
          isNotNull(revisionQuestions.needsYou),
          sql`${revisionQuestions.questionId} in (select value from json_each(${JSON.stringify([...missing])}))`,
        ),
      )
      .orderBy(desc(lte(revisions.seq, seq)), desc(revisions.seq));
    for (const { id, kind, text } of history) if (kind && missing.delete(id)) rowLabels.set(id, { kind, text });
  }
  const fingerprints = new Map<string, string>();
  if (commentRows.some(({ comment }) => comment.answer)) {
    const newest = await newestRevision(ownerId, q, reviewId);
    for (const row of await q
      .select({ id: revisionQuestions.questionId, fingerprint: revisionQuestions.fingerprint })
      .from(revisionQuestions)
      .where(and(eq(revisionQuestions.ownerId, ownerId), eq(revisionQuestions.revisionId, newest.id))))
      fingerprints.set(row.id, row.fingerprint);
  }
  const overridden = commentRows.some(({ pick }) => pick?.sendId)
    ? await overriddenPicks(ownerId, q, reviewId)
    : undefined;
  const latestAnswers = new Map<string, string>();
  const addressed = await addressedThreads(
    ownerId,
    q,
    reviewId,
    seq,
    threadRows,
    commentRows.map((row) => row.comment),
  );
  const byThread = new Map<string, ThreadView["comments"]>();
  for (const { comment, sentOn, contributor, pick } of commentRows) {
    const list = byThread.get(comment.threadId) ?? [];
    if (comment.answer) latestAnswers.set(comment.threadId, comment.answer.fingerprint);
    const viewed =
      comment.author === "user" && comment.sendId === null ? viewedByThread.get(comment.threadId) : undefined;
    const changed = pick && viewedByThread.get(comment.threadId)?.fingerprint !== pick.fingerprint;
    list.push({
      ...(comment.answer && { answer: publicAnswer(comment.answer, viewed) }),
      id: comment.id,
      author: comment.author,
      ...(contributor && { contributor }),
      ...(pick && {
        pick: {
          choices: pick.choices,
          ...(changed && { questionChanged: true }),
          ...(pick.sendId && { followed: true }),
          ...(pick.sendId && !changed && !overridden?.has(comment.id) && { stands: true }),
        },
      }),
      body: comment.body,
      updatedAt: new Date(comment.updatedAt).toISOString(),
      sent: comment.author === "user" && comment.sendId !== null,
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
  const hashes = new Set<string>();
  const removedMedia = removed.flatMap(({ hash, at }) => {
    if (!hash || at === null) return [];
    hashes.add(hash);
    return [{ url: MEDIA_URL_PREFIX + hash, removedAt: new Date(at).toISOString() }];
  });
  let visibleWriteup = rendered;
  if (hashes.size) {
    const marked = RenderedWriteup.parse(rendered);
    for (const section of marked.sections)
      for (const block of section.blocks) block.html = markRemovedMediaSources(block.html, hashes);
    visibleWriteup = marked;
  }
  const view = RevisionView.parse({
    questionSet,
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
    writeup: visibleWriteup,
    // The rendered blob carries the publish-level fields beside its sections; RenderedWriteup strips them.
    ...meta,
    removedMedia,
    resources,
    docs,
    threads: threadRows.map(({ thread, createdOn, placement }) => ({
      id: thread.id,
      target: thread.target,
      ...(thread.target.kind === "question" &&
        thread.target.path === NEEDS_YOU_PATH && { needsYou: rowLabels.get(thread.target.questionId) }),
      ...(thread.questionId &&
        latestAnswers.has(thread.id) &&
        fingerprints.has(thread.questionId) &&
        latestAnswers.get(thread.id) !== fingerprints.get(thread.questionId) && { questionChanged: true }),
      state: thread.state,
      createdOn,
      addressedIn: addressed.get(thread.id),
      comments: byThread.get(thread.id) ?? [],
      placement:
        placement?.status === "placed"
          ? { status: "placed", location: placement.location }
          : { status: "unplaced", reason: placement?.reason ?? "not-placed" },
    })),
    changedBlocks: changed,
    changedSince,
  });
  for (const row of states) {
    const item = row.needsYou && view.writeup.needsYou?.[row.position];
    if (item) item.question = { id: row.id, open: !!row.open };
  }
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
