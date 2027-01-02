import {
  ImportBundle,
  importRowCount,
  isPdfPath,
  LIMITS,
  MEDIA_PINS_FEATURE,
  NEEDS_YOU_OPTIONS,
  NEEDS_YOU_PATH,
  NEWS_TARGETS_FEATURE,
  offersChoice,
  type QuestionOption,
  wireHtmlLook,
} from "@recense/contract";
import { quotedOptionLabel } from "@recense/core";
import { and, asc, eq, gt, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { Db, Queries } from "../../db/client.ts";
import {
  agentNotes,
  comments,
  contributors,
  deliveries,
  diffImages,
  docAssets,
  files,
  itemTags,
  picks,
  questionSets,
  repos,
  reviews,
  revisionQuestions,
  revisions,
  sends,
  tags,
  threads,
  topics,
  writeups,
} from "../../db/schema.ts";
import { noteView } from "../../server/publish/notes.ts";
import { CliError } from "../http.ts";

const iso = (time: number) => new Date(time).toISOString();
const dates = <T extends { createdAt: number; updatedAt: number }>(row: T) => ({
  ...row,
  createdAt: iso(row.createdAt),
  updatedAt: iso(row.updatedAt),
});

/** Count and serialize exactly what will be sent, before uploading any blobs. */
export function prepareBundle(input: ImportBundle): { bundle: ImportBundle; json: string } {
  if (
    input.revisions.length > LIMITS.importRevisions ||
    input.threads.length > LIMITS.importThreads ||
    input.comments.length > LIMITS.importComments ||
    input.sends.length > LIMITS.importSends ||
    input.deliveries.length > LIMITS.importDeliveries ||
    importRowCount(input) > LIMITS.importRows
  )
    throw new CliError("too large");
  const bundle = ImportBundle.parse(input);
  // The hub may be a 0.17 one: the wire spells the recense look as it was before the rename.
  const json = JSON.stringify({
    ...bundle,
    files: bundle.files.map((file) => (file.look ? { ...file, look: wireHtmlLook(file.look) } : file)),
  });
  if (Buffer.byteLength(json, "utf8") > LIMITS.publishJsonBytes) throw new CliError("too large");
  return { bundle, json };
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function newsTargetIndex(source: unknown): number {
  if (!isJsonObject(source) || !Array.isArray(source.newInRevision)) return -1;
  return source.newInRevision.findIndex(
    (item: unknown) =>
      isJsonObject(item) &&
      ((Object.hasOwn(item, "doc") && item.doc !== undefined) ||
        (Object.hasOwn(item, "thread") && item.thread !== undefined)),
  );
}

// Earlier revisions were validated against the writeup schema in use at publish time.
function writeupFeatures(bytes: Uint8Array) {
  const source: unknown = JSON.parse(new TextDecoder().decode(bytes));
  return {
    newsIndex: newsTargetIndex(source),
    mediaPins: isJsonObject(source) && Array.isArray(source.mediaPins) && source.mediaPins.length > 0,
  };
}
type WriteupFeatures = ReturnType<typeof writeupFeatures>;

function needsWriteupCheck(
  features: readonly string[],
  files?: readonly { role: string; parentDocId: string | null }[],
) {
  return (
    !features.includes(NEWS_TARGETS_FEATURE) ||
    (!features.includes(MEDIA_PINS_FEATURE) &&
      (!files || files.some((file) => file.role === "asset" && file.parentDocId === null)))
  );
}

function reviewRevisionIds(q: Queries, ownerId: string, reviewId: string) {
  return q
    .select({ id: revisions.id })
    .from(revisions)
    .where(and(eq(revisions.ownerId, ownerId), eq(revisions.reviewId, reviewId)));
}

interface CopyGateOptions {
  ownerId: string;
  instanceId: string;
  reviewId: string;
  movedToUrl: string;
  hubHasBin: boolean;
  hubHasAgentTags: boolean;
  hubHasResources: boolean;
  hubHasPdfPage: boolean;
  hubHasSecondOpinion: boolean;
  hubHasPicks: boolean;
  hubHasQuestions?: boolean;
  hubHasRemovedMedia?: boolean;
  hubHasFlaggedTextSide: boolean;
}

async function copyGate(
  q: Queries,
  {
    ownerId,
    instanceId,
    reviewId,
    movedToUrl,
    hubHasBin,
    hubHasAgentTags,
    hubHasResources,
    hubHasPdfPage,
    hubHasSecondOpinion,
    hubHasPicks,
    hubHasQuestions,
    hubHasRemovedMedia,
    hubHasFlaggedTextSide,
  }: CopyGateOptions,
  now: number,
) {
  const where = and(eq(reviews.ownerId, ownerId), eq(reviews.originInstanceId, instanceId), eq(reviews.id, reviewId));
  const review = await q.select().from(reviews).where(where).get();
  if (!review || (review.movedToUrl && review.movedToUrl !== movedToUrl)) return { kind: "skipped" as const };
  if (!hubHasBin && review.binnedAt !== null) return { kind: "skipped" as const };
  const revisionIds = reviewRevisionIds(q, ownerId, reviewId);
  const fileRows = await q
    .select()
    .from(files)
    .where(and(eq(files.ownerId, ownerId), inArray(files.revisionId, revisionIds)))
    .orderBy(sql`${files}.rowid`);
  const sets = await q
    .select()
    .from(questionSets)
    .where(and(eq(questionSets.ownerId, ownerId), eq(questionSets.reviewId, reviewId)));
  const pickRows = sets.length
    ? await q
        .select({
          commentId: picks.commentId,
          questionId: picks.questionId,
          choices: picks.choices,
          fingerprint: picks.fingerprint,
          sendId: picks.sendId,
        })
        .from(picks)
        .where(and(eq(picks.ownerId, ownerId), eq(picks.reviewId, reviewId)))
        .orderBy(sql`${picks}.rowid`)
    : [];
  if (!hubHasPicks && pickRows.length) return { kind: "unsupportedPicks" as const };
  if (!hubHasRemovedMedia && fileRows.some((file) => file.removedBlob !== null))
    return { kind: "unsupportedRemovedMedia" as const };
  if (!hubHasQuestions && sets.length) return { kind: "unsupportedQuestions" as const };
  if (!hubHasResources && fileRows.some((file) => file.role === "asset" && isPdfPath(file.path)))
    return { kind: "unsupportedResources" as const };
  if (!hubHasPdfPage) {
    const pageThread = await q
      .select({ id: threads.id })
      .from(threads)
      .where(
        and(
          eq(threads.ownerId, ownerId),
          eq(threads.reviewId, reviewId),
          sql`json_extract(${threads.target}, '$.kind') = 'pdf-page'`,
        ),
      )
      .limit(1)
      .get();
    if (pageThread) return { kind: "unsupportedPdfPage" as const };
  }
  if (!hubHasSecondOpinion) {
    const opinion = await q
      .select({ id: comments.id })
      .from(comments)
      .where(and(eq(comments.ownerId, ownerId), eq(comments.reviewId, reviewId), eq(comments.author, "contributor")))
      .limit(1)
      .get();
    if (opinion) return { kind: "unsupportedSecondOpinion" as const };
  }
  if (
    !hubHasFlaggedTextSide &&
    fileRows.some(
      (file) => file.role === "diff" && file.flag !== null && (file.oldBlob !== null || file.newBlob !== null),
    )
  )
    return { kind: "unsupportedFlaggedTextSides" as const };
  const agentTags = await q
    .select({ name: tags.name })
    .from(itemTags)
    .innerJoin(tags, and(eq(tags.ownerId, ownerId), eq(tags.id, itemTags.tagId)))
    .where(and(eq(itemTags.ownerId, ownerId), eq(itemTags.itemId, reviewId), eq(itemTags.addedBy, "agent")))
    .orderBy(asc(tags.nameKey));
  if (agentTags.length && !hubHasAgentTags) return { kind: "unsupportedAgentTags" as const };
  const live = await q
    .select({ id: deliveries.id })
    .from(deliveries)
    .where(
      and(
        eq(deliveries.ownerId, ownerId),
        eq(deliveries.reviewId, reviewId),
        isNull(deliveries.confirmedAt),
        gt(deliveries.leaseUntil, now),
      ),
    )
    .get();
  if (live) return { kind: "live" as const };
  return { kind: "ready" as const, review, fileRows, sets, pickRows, agentTags, where, revisionIds };
}

/** The scan skips reviews the copy gate turns away. The transaction checks every source the scan missed. */
export async function scanWriteupFeatures(
  db: Db,
  options: CopyGateOptions,
  features: readonly string[],
  readBlob: (hash: string) => Promise<Uint8Array | null>,
  signal: AbortSignal,
): Promise<ReadonlyMap<string, WriteupFeatures>> {
  const scanned = new Map<string, WriteupFeatures>();
  if (!needsWriteupCheck(features)) return scanned;
  signal.throwIfAborted();
  let rows: { sourceBlob: string }[];
  try {
    rows = await db.read(async (q) => {
      const gate = await copyGate(q, options, Date.now());
      if (gate.kind !== "ready" || !needsWriteupCheck(features, gate.fileRows)) return [];
      return q
        .selectDistinct({ sourceBlob: writeups.sourceBlob })
        .from(writeups)
        .where(and(eq(writeups.ownerId, options.ownerId), inArray(writeups.revisionId, gate.revisionIds)));
    });
  } catch {
    signal.throwIfAborted();
    return scanned;
  }
  for (const { sourceBlob } of rows) {
    signal.throwIfAborted();
    try {
      const bytes = await readBlob(sourceBlob);
      if (bytes) scanned.set(sourceBlob, writeupFeatures(bytes));
    } catch {
      // Leave unreadable sources for the transaction to retry if the snapshot includes them.
    }
  }
  signal.throwIfAborted();
  return scanned;
}

export async function checkBundleWriteups(
  bundle: ImportBundle,
  features: readonly string[],
  readBlob: (hash: string) => Promise<Uint8Array | null>,
  scanned: ReadonlyMap<string, WriteupFeatures> = new Map(),
) {
  if (!needsWriteupCheck(features, bundle.files)) return;
  let hasMediaPins = false;
  for (const hash of new Set(bundle.writeups.map((row) => row.sourceBlob))) {
    let found = scanned.get(hash);
    if (!found) {
      const bytes = await readBlob(hash);
      if (!bytes) throw new CliError("A required blob is missing");
      found = writeupFeatures(bytes);
    }
    if (found.newsIndex >= 0 && !features.includes(NEWS_TARGETS_FEATURE))
      throw new CliError(`writeup.newInRevision.${found.newsIndex}: Update the hub and retry.`);
    hasMediaPins ||= found.mediaPins;
  }
  if (hasMediaPins && !features.includes(MEDIA_PINS_FEATURE)) return { kind: "unsupportedMediaPins" as const };
}

function isThumb(choice: QuestionOption) {
  return NEEDS_YOU_OPTIONS.some((thumb) => thumb.id === choice.id && thumb.label === choice.label);
}

function rowComment(prompt: string, comment: typeof comments.$inferSelect, written: boolean) {
  const choice = comment.answer?.choices[0];
  const dropped = comment.answer?.dropped ?? [];
  const quote = prompt.replace(/\r\n|[\r\n\u2028\u2029]/gu, "\n> ");
  const lines = ["Answer to a Needs you row. The agent wrote the row:", "", `> ${quote}`, ""];
  if (choice && !isThumb(choice)) lines.push("Reviewer's choice, in the agent's words:", quotedOptionLabel(choice), "");
  else if (!written) lines.push(`Reviewer's choice: ${choice?.label ?? "none"}`);
  const thumbs = dropped.filter(isThumb);
  if (thumbs.length) lines.push(`Set aside: ${thumbs.map((option) => option.label).join(", ")}`);
  const labels = dropped.filter((option) => !isThumb(option));
  if (labels.length) lines.push("Set aside, in the agent's words:");
  for (const label of labels) lines.push(quotedOptionLabel(label), "");
  if (comment.body) lines.push(written ? "Reviewer's answer:" : "Reviewer's note:", comment.body);
  const text = lines.join("\n");
  return text.slice(0, LIMITS.commentBodyChars).replace(/[\uD800-\uDBFF]$/u, "");
}

export async function snapshot(
  q: Queries,
  ownerId: string,
  instanceId: string,
  reviewId: string,
  movedToUrl: string,
  now: number,
  hubHasBin: boolean,
  hubHasImages = false,
  hubHasAgentTags = false,
  hubHasResources = false,
  hubHasFlaggedTextSide = false,
  hubHasQuestions = false,
  hubHasHistoricalChoices = false,
  hubHasPdfPage = false,
  hubHasRemovedMedia = false,
  hubHasSecondOpinion = false,
  hubHasPicks = false,
  hubHasNeedsYou = false,
  hubHasNeedsYouOptions = false,
  checkWriteups?: (bundle: ImportBundle) => ReturnType<typeof checkBundleWriteups>,
) {
  // Recheck under the writer lock: binning can race registration and earlier copies, even on a resend.
  const gate = await copyGate(
    q,
    {
      ownerId,
      instanceId,
      reviewId,
      movedToUrl,
      hubHasBin,
      hubHasAgentTags,
      hubHasResources,
      hubHasPdfPage,
      hubHasSecondOpinion,
      hubHasPicks,
      hubHasFlaggedTextSide,
      hubHasQuestions,
      hubHasRemovedMedia,
    },
    now,
  );
  if (gate.kind !== "ready") return gate;
  const { review, fileRows, agentTags, where, revisionIds } = gate;
  const resend = review.movedToUrl === movedToUrl;
  const repo = review.repoId
    ? await q
        .select({ key: repos.key, name: repos.name })
        .from(repos)
        .where(and(eq(repos.ownerId, ownerId), eq(repos.id, review.repoId)))
        .get()
    : null;
  const revisionRows = await q
    .select()
    .from(revisions)
    .where(and(eq(revisions.ownerId, ownerId), eq(revisions.reviewId, reviewId)))
    .orderBy(asc(revisions.seq));
  const rowQuestions = await q
    .select({
      revisionId: revisionQuestions.revisionId,
      id: revisionQuestions.questionId,
      text: revisionQuestions.prompt,
      type: revisionQuestions.type,
      fingerprint: revisionQuestions.fingerprint,
    })
    .from(revisionQuestions)
    .where(
      and(
        eq(revisionQuestions.ownerId, ownerId),
        eq(revisionQuestions.reviewId, reviewId),
        isNotNull(revisionQuestions.needsYou),
      ),
    );
  const marked = new Set(hubHasNeedsYou ? rowQuestions.map((row) => row.revisionId) : []);
  const topicRows = await q
    .select()
    .from(topics)
    .where(and(eq(topics.ownerId, ownerId), inArray(topics.revisionId, revisionIds)))
    .orderBy(sql`${topics}.rowid`);
  // Export every revision of this review, probing notes only for those revisions' file IDs.
  const fileIds = q
    .select({ id: files.id })
    .from(files)
    .where(and(eq(files.ownerId, ownerId), inArray(files.revisionId, revisionIds)));
  const imageRows = hubHasImages
    ? await q
        .select({ fileId: diffImages.fileId, side: diffImages.side, blob: diffImages.blob, flag: diffImages.flag })
        .from(diffImages)
        .where(and(eq(diffImages.ownerId, ownerId), inArray(diffImages.fileId, fileIds)))
        .orderBy(diffImages.fileId, diffImages.side)
    : [];
  const noteRows = await q
    .select({ note: agentNotes })
    .from(agentNotes)
    .where(and(eq(agentNotes.ownerId, ownerId), inArray(agentNotes.fileId, fileIds)))
    .orderBy(agentNotes.fileId, agentNotes.ord);
  const assetRows = await q
    .select()
    .from(docAssets)
    .where(and(eq(docAssets.ownerId, ownerId), inArray(docAssets.revisionId, revisionIds)))
    .orderBy(sql`${docAssets}.rowid`);
  const writeupRows = await q
    .select()
    .from(writeups)
    .where(and(eq(writeups.ownerId, ownerId), inArray(writeups.revisionId, revisionIds)))
    .orderBy(sql`${writeups}.rowid`);
  const threadRows = await q
    .select()
    .from(threads)
    .where(and(eq(threads.ownerId, ownerId), eq(threads.reviewId, reviewId)))
    .orderBy(sql`${threads}.rowid`);
  // Clears keep grant identities locally. Only contributors referenced by comments travel.
  const referenced = q
    .select({ id: comments.contributorId })
    .from(comments)
    .where(and(eq(comments.ownerId, ownerId), eq(comments.reviewId, reviewId)));
  const contributorRows = await q
    .select({
      id: contributors.id,
      reviewId: contributors.reviewId,
      name: contributors.name,
      label: contributors.label,
      createdAt: contributors.createdAt,
    })
    .from(contributors)
    .where(
      and(eq(contributors.ownerId, ownerId), eq(contributors.reviewId, reviewId), inArray(contributors.id, referenced)),
    )
    .orderBy(sql`${contributors}.rowid`);
  const commentRows = await q
    .select()
    .from(comments)
    .where(and(eq(comments.ownerId, ownerId), eq(comments.reviewId, reviewId)))
    .orderBy(sql`${comments}.rowid`);
  // The fingerprint covers the type and all effective options. Older hubs
  // check every set-aside choice against this version, including sent answers.
  const versions =
    !hubHasHistoricalChoices && commentRows.some((row) => row.answer?.dropped?.length)
      ? await q
          .selectDistinct({
            fingerprint: revisionQuestions.fingerprint,
            type: revisionQuestions.type,
            needsYou: revisionQuestions.needsYou,
            options: revisionQuestions.options,
          })
          .from(revisionQuestions)
          .where(and(eq(revisionQuestions.ownerId, ownerId), eq(revisionQuestions.reviewId, reviewId)))
      : [];
  const byFingerprint = new Map(versions.map((row) => [row.fingerprint, row]));
  function copyAnswer(answer: typeof comments.$inferSelect.answer) {
    if (!answer || hubHasHistoricalChoices || !answer.dropped?.length) return answer ?? undefined;
    const { choices, fingerprint } = answer;
    const version = byFingerprint.get(fingerprint);
    if (!version) throw new CliError("Missing question for stored answer");
    const offered = answer.dropped.filter((choice) => offersChoice(version.options, choice, !!version.needsYou));
    const dropped = version.type === "many" ? offered : offered.slice(0, Math.max(0, 1 - choices.length));
    return { choices, fingerprint, ...(dropped.length && { dropped }) };
  }
  const sendRows = await q
    .select()
    .from(sends)
    .where(and(eq(sends.ownerId, ownerId), eq(sends.reviewId, reviewId)))
    .orderBy(sql`${sends}.rowid`);
  // Only the copy changes. An old hub cannot represent row answers or comments bound to approvals.
  const convert = new Map<string, string>();
  const writtenAnswers = new Set<string>();
  let omittedOptions = false;
  if (!hubHasNeedsYou || !hubHasNeedsYouOptions) {
    // A thread spans revisions. Even one option list makes that row incompatible with a yes-no hub.
    const optionRows = new Set(rowQuestions.filter((row) => row.type === "one").map((row) => row.id));
    omittedOptions = optionRows.size > 0;
    // The same thread can switch between a choice and a written answer across revisions.
    for (const row of rowQuestions) if (row.type === "text") writtenAnswers.add(row.fingerprint);
    const prompts = new Map(rowQuestions.map((row) => [`${row.revisionId}:${row.id}`, row.text]));
    for (const thread of threadRows) {
      if (thread.target.kind !== "question" || thread.target.path !== NEEDS_YOU_PATH) continue;
      if (hubHasNeedsYou && !optionRows.has(thread.target.questionId)) continue;
      const text = prompts.get(`${thread.createdRevisionId}:${thread.target.questionId}`);
      if (!text) throw new CliError("Missing question for stored answer");
      convert.set(thread.id, text);
    }
  }
  const approvals = new Set(sendRows.filter((send) => send.kind === "approve").map((send) => send.id));
  const kept = new Set<string>();
  let omittedAnswers = 0;
  const copiedComments: ImportBundle["comments"] = [];
  for (const row of commentRows) {
    const prompt = convert.get(row.threadId);
    // Approve has already checked the choice against that revision's recommendation.
    if (prompt && row.sendId && approvals.has(row.sendId)) {
      omittedAnswers++;
      continue;
    }
    if (prompt) kept.add(row.threadId);
    const convertAnswer = prompt && row.author === "user";
    copiedComments.push({
      ...dates(row),
      contributorId: row.contributorId ?? undefined,
      body: convertAnswer
        ? rowComment(prompt, row, !!row.answer && writtenAnswers.has(row.answer.fingerprint))
        : row.body,
      answer: convertAnswer ? undefined : copyAnswer(row.answer),
    });
  }
  const deliveryRows = await q
    .select()
    .from(deliveries)
    .where(and(eq(deliveries.ownerId, ownerId), eq(deliveries.reviewId, reviewId)))
    .orderBy(sql`${deliveries}.rowid`);
  const occupied = Map.groupBy(fileRows, (file) => file.revisionId);
  const questionFiles = gate.sets.map((set) => {
    const orders = new Set(occupied.get(set.revisionId)?.map((file) => file.ord));
    let ord = 0;
    while (orders.has(ord)) ord++;
    return {
      id: crypto.randomUUID(),
      revisionId: set.revisionId,
      path: set.path,
      role: "questions" as const,
      ord,
      newBlob: set.sourceBlob,
      renderedBlob: null,
      oldBlob: null,
      oldPath: null,
      status: null,
      topicSlug: null,
      parentDocId: null,
      flag: null,
    };
  });
  const prepared = prepareBundle({
    ...(agentTags.length ? { agentTags: agentTags.map(({ name }) => name) } : {}),
    review: {
      ...dates(review),
      repo: repo ?? null,
      project: review.project,
      intentReviewId: review.intentReviewId,
      binnedAt: review.binnedAt === null ? null : iso(review.binnedAt),
    },
    revisions: revisionRows.map((r) => ({
      ...r,
      createdAt: iso(r.createdAt),
      ...(marked.has(r.id) && { needsYouQuestions: true as const }),
    })),
    topics: topicRows.map((t) => ({
      ...t,
      attention: t.attention ?? undefined,
      door: t.door ?? undefined,
      blastRadius:
        t.blastScope === null || t.blastNote === null ? undefined : { scope: t.blastScope, note: t.blastNote },
    })),
    files: [
      ...questionFiles,
      ...fileRows.map(({ headings: _headings, terms: _terms, oldHash, newHash, removedAt, removedBlob, ...file }) => ({
        ...file,
        ...(removedAt !== null && removedBlob !== null ? { removedAt, removedBlob } : {}),
        title: file.role === "doc" ? file.title : null,
        ...(file.flag ? { oldHash, newHash } : {}),
        ...(file.role === "doc" && file.mediaType === "text/plain" ? { view: "source" as const } : {}),
      })),
    ],
    agentNotes: noteRows.map(({ note }) => ({ ...noteView(note), fileId: note.fileId, ord: note.ord })),
    docAssets: assetRows,
    ...(imageRows.length ? { diffImages: imageRows } : {}),
    writeups: writeupRows,
    threads: threadRows
      .filter((row) => !convert.has(row.id) || kept.has(row.id))
      .map((row) => ({ ...dates(row), target: kept.has(row.id) ? { kind: "review" as const } : row.target })),
    ...(gate.pickRows.length && { picks: gate.pickRows }),
    ...(contributorRows.length && {
      contributors: contributorRows.map((row) => ({ ...row, createdAt: iso(row.createdAt) })),
    }),
    comments: copiedComments,
    sends: sendRows.map((s) => ({
      ...s,
      createdAt: iso(s.createdAt),
      setAsideAt: s.setAsideAt === null ? null : iso(s.setAsideAt),
    })),
    // A closed delivery has no Send, and the import contract refuses a delivery without one.
    deliveries: deliveryRows
      .filter((d) => sendRows.some((s) => s.deliveryId === d.id))
      .map((d) => ({
        ...d,
        createdAt: iso(d.createdAt),
        leaseUntil: iso(d.leaseUntil),
        confirmedAt: d.confirmedAt === null ? null : iso(d.confirmedAt),
      })),
  });
  // Still under the writer lock, check any source the scan missed before marking the review moved.
  const unsupported = await checkWriteups?.(prepared.bundle);
  if (unsupported) return unsupported;
  if (!resend) await q.update(reviews).set({ movedToUrl }).where(where);
  return { kind: "bundle" as const, resend, convertedThreads: kept.size, omittedAnswers, omittedOptions, ...prepared };
}
