import { z } from "zod";
import { AgentNoteView, validateAgentNotes } from "./agent-note.ts";
import type { DiffImage } from "./diff-image.ts";
import { DocTitle, DocView, HtmlLookValue, isRenderedHtmlDoc, isRenderedMarkdownDoc, validateDocView } from "./doc.ts";
import { indexImportBundle } from "./import-index.ts";
import { LIMITS } from "./limits.ts";
import { filledPublishMeta, type PublishMeta } from "./links.ts";
import { hasMediaExtension, isBareRecordingPath } from "./manifest.ts";
import type { MediaPinsEntry } from "./media-pins.ts";
import { bareChoiceId, NEEDS_YOU_PATH } from "./needs-you.ts";
import { PublishRequest, Sha256 } from "./publish.ts";
import { PickChoices, QuestionSlug, StoredAnswer } from "./questions.ts";
import { FileFlag, FilePath, FileRole, FileStatus, TopicMeta, TopicSlug } from "./review.ts";
import { Contributor } from "./second-opinion.ts";
import { GoMode, SendRequest } from "./send.ts";
import { PublishTags } from "./tags.ts";
import { Target } from "./target.ts";
import { CommentAuthor, CommentText, Outcome, ThreadState, validateAnswerComment } from "./thread.ts";

const id = z.uuid();
const time = z.iso.datetime();
const row = { id };
const revisionRow = { ...row, revisionId: id };
const reviewRow = { ...row, reviewId: id };
const dates = { createdAt: time, updatedAt: time };

export const ImportRevision = z.object({
  ...reviewRow,
  seq: z.int().positive(),
  base: PublishRequest.shape.base,
  head: PublishRequest.shape.head,
  main: z.union([z.literal("writeup"), FilePath]).nullable(),
  writeupEmpty: z.boolean(),
  needsYouQuestions: z.literal(true).optional(),
  createdAt: time,
});
export type ImportRevision = z.infer<typeof ImportRevision>;

const ImportRows = z.object({
  review: z.object({
    ...row,
    originInstanceId: id,
    reviewKey: Sha256,
    repo: PublishRequest.shape.repo,
    project: z.string().min(1).max(LIMITS.titleChars).nullable().optional(),
    branch: PublishRequest.shape.branch,
    title: PublishRequest.shape.title,
    state: z.enum(["open", "approved", "settled"]),
    approvedRevision: id.nullable(),
    intentReviewId: id.nullable().optional(),
    binnedAt: time.nullable().optional(),
    ...dates,
  }),
  agentTags: PublishTags.optional(),
  revisions: z.array(ImportRevision).min(1),
  topics: z.array(TopicMeta.extend(revisionRow)),
  files: z.array(
    z
      .object({
        ...revisionRow,
        path: FilePath,
        oldPath: FilePath.nullable(),
        role: FileRole,
        status: FileStatus.nullable(),
        topicSlug: TopicSlug.nullable(),
        ord: z
          .int()
          .min(0)
          .max(LIMITS.filesPerRevision - 1),
        oldBlob: Sha256.nullable(),
        newBlob: Sha256.nullable(),
        removedBlob: Sha256.optional(),
        removedAt: z.int().nonnegative().optional(),
        oldHash: Sha256.nullable().optional(),
        newHash: Sha256.nullable().optional(),
        renderedBlob: Sha256.nullable(),
        title: DocTitle.nullable().optional(),
        view: DocView.optional(),
        look: HtmlLookValue.nullable().optional(),
        colorScheme: z.enum(["light"]).nullable().optional(),
        flag: FileFlag.nullable(),
        parentDocId: id.nullable(),
      })
      .superRefine(validateDocView)
      .refine(
        (file) =>
          file.removedBlob === undefined
            ? file.removedAt === undefined
            : file.removedAt !== undefined &&
              file.role === "asset" &&
              file.newBlob === null &&
              file.parentDocId === null &&
              hasMediaExtension(file.path),
        "only removed writeup media carry a removal hash and time",
      ),
  ),
  docAssets: z.array(z.object({ revisionId: id, docId: id, assetId: id })),
  diffImages: z
    .array(
      z
        .object({
          fileId: id,
          side: z.enum(["old", "new"]),
          blob: Sha256.nullable(),
          flag: z.literal("oversized").nullable(),
        })
        .refine((row) => (row.blob === null) !== (row.flag === null), "image side requires exactly one blob or flag"),
    )
    .max(2 * LIMITS.filesPerRevision * LIMITS.importRevisions)
    .optional(),
  agentNotes: z
    .array(
      AgentNoteView.safeExtend({
        fileId: id,
        ord: z
          .int()
          .min(0)
          .max(LIMITS.agentNotesPerFile - 1),
      }),
    )
    .max(LIMITS.importRevisions * LIMITS.agentNotesPerRevision)
    .optional(),
  writeups: z.array(z.object({ ...revisionRow, sourceBlob: Sha256, renderedBlob: Sha256 })),
  threads: z.array(z.object({ ...reviewRow, target: Target, state: ThreadState, createdRevisionId: id, ...dates })),
  contributors: z
    .array(Contributor.extend({ ...reviewRow, createdAt: time }))
    .max(LIMITS.itemContributorComments)
    .optional(),
  picks: z
    .array(
      z.object({
        commentId: id,
        questionId: QuestionSlug,
        choices: PickChoices,
        fingerprint: StoredAnswer.shape.fingerprint,
        sendId: id.nullable(),
      }),
    )
    .max(LIMITS.itemContributorComments)
    .optional(),
  comments: z.array(
    z
      .object({
        ...reviewRow,
        threadId: id,
        author: CommentAuthor,
        contributorId: id.optional(),
        body: CommentText,
        answer: StoredAnswer.optional(),
        outcome: Outcome.nullable(),
        sendId: id.nullable(),
        ...dates,
      })
      .superRefine(validateAnswerComment)
      .refine((c) => (c.author === "contributor") === (c.contributorId !== undefined), {
        path: ["contributorId"],
        message: "only contributor comments require a contributor id",
      })
      .refine((c) => (c.author === "agent") === (c.outcome !== null), "only agent replies require an outcome")
      .refine((c) => c.author === "user" || c.sendId === null, "only user comments can be sent"),
  ),
  sends: z.array(
    z
      .object({
        ...reviewRow,
        revisionId: id,
        kind: z.enum(["go", "approve"]),
        mode: GoMode.nullable(),
        instruction: SendRequest.options[0].shape.instruction.unwrap().nullable(),
        optionsShown: z.boolean().nullable().optional(),
        deliveryId: id.nullable(),
        setAsideAt: time.nullable(),
        createdAt: time,
      })
      .refine((s) =>
        s.kind === "go" ? s.mode !== null && s.optionsShown == null : s.mode === null && s.instruction === null,
      ),
  ),
  deliveries: z.array(z.object({ ...reviewRow, leaseUntil: time, confirmedAt: time.nullable(), createdAt: time })),
});
const BundleRows = ImportRows.extend({
  revisions: ImportRows.shape.revisions.max(LIMITS.importRevisions),
  threads: ImportRows.shape.threads.max(LIMITS.importThreads),
  comments: ImportRows.shape.comments.max(LIMITS.importComments),
  sends: ImportRows.shape.sends.max(LIMITS.importSends),
  deliveries: ImportRows.shape.deliveries.max(LIMITS.importDeliveries),
  writeups: ImportRows.shape.writeups.max(LIMITS.importRevisions),
});
export type ImportBundle = z.infer<typeof BundleRows>;
export const ImportBundle = BundleRows.superRefine((bundle, ctx) => {
  const issue = (message: string) => ctx.addIssue({ code: "custom", message });
  if (bundle.review.intentReviewId === bundle.review.id) issue("a review cannot be its own intent review");
  const all = [
    bundle.review,
    ...bundle.revisions,
    ...bundle.topics,
    ...bundle.files,
    ...(bundle.agentNotes ?? []),
    ...bundle.writeups,
    ...bundle.threads,
    ...(bundle.contributors ?? []),
    ...bundle.comments,
    ...bundle.sends,
    ...bundle.deliveries,
  ];
  if (new Set(all.map((r) => r.id)).size !== all.length) issue("duplicate row id");
  const index = indexImportBundle(bundle);
  const { revisions, threads, files, sends, deliveries } = index;
  for (const [fileId, images] of index.imagesByFile) {
    if (files.get(fileId)?.role !== "diff") issue("image must reference a diff file");
    if (new Set(images.map((row) => row.side)).size !== images.length) issue("duplicate image side");
  }
  for (const note of bundle.agentNotes ?? [])
    if (files.get(note.fileId)?.role !== "diff") issue("agent note must reference a diff file");
  for (const [fileId, notes] of index.notesByFile) {
    if (notes.length > LIMITS.agentNotesPerFile) issue("too many agent notes in file");
    if (new Set(notes.map((note) => note.ord)).size !== notes.length) issue("duplicate agent note order");
    if (!files.has(fileId)) issue("missing agent note file");
  }
  for (const r of [
    ...bundle.revisions,
    ...bundle.threads,
    ...(bundle.contributors ?? []),
    ...bundle.comments,
    ...bundle.sends,
    ...bundle.deliveries,
  ])
    if (r.reviewId !== bundle.review.id) issue("foreign review reference");
  for (const r of [...bundle.files, ...bundle.topics, ...bundle.writeups, ...bundle.sends, ...bundle.docAssets])
    if (!revisions.has(r.revisionId)) issue("missing revision");
  const { picksByComment, picksBySend } = index;
  if (picksByComment.size !== (bundle.picks?.length ?? 0)) issue("duplicate comment pick");
  for (const sendId of picksBySend.keys()) if (sends.get(sendId)?.kind !== "go") issue("missing pick Go");
  const pickThreads = new Set<string>();
  let pickCount = 0;
  for (const comment of bundle.comments) {
    const thread = threads.get(comment.threadId);
    const target = thread?.target;
    const pick = picksByComment.get(comment.id);
    if (comment.author === "contributor" && target?.kind === "question") {
      if (pick?.questionId !== target.questionId) issue("missing or mismatched question pick");
      if (pick?.sendId && thread?.state === "resolved") issue("followed pick cannot be dismissed");
      pickThreads.add(comment.threadId);
      pickCount++;
    } else if (pick) issue("pick requires a contributor comment on a question");
  }
  if (pickCount !== picksByComment.size) issue("missing pick comment");
  const asked = new Set<string>();
  const rowThreads = new Set<string>();
  for (const thread of bundle.threads) {
    const revision = revisions.get(thread.createdRevisionId);
    if (!revision) issue("missing thread creation revision");
    if (thread.target.kind === "question") {
      if (thread.target.path === NEEDS_YOU_PATH) {
        if (!revision?.row.needsYouQuestions || pickThreads.has(thread.id)) issue("invalid Needs you thread");
        rowThreads.add(thread.id);
      } else if (!revision?.questionPaths.has(thread.target.path)) issue("missing thread questions file");
      if (pickThreads.has(thread.id)) continue;
      if (asked.has(thread.target.questionId)) issue("duplicate question thread");
      asked.add(thread.target.questionId);
    }
  }
  for (const c of bundle.comments) {
    if (c.contributorId !== undefined && !index.contributors.has(c.contributorId)) issue("missing comment contributor");
    const thread = threads.get(c.threadId);
    if (pickThreads.has(c.threadId) && c.author !== "contributor") issue("pick threads cannot have replies");
    if (!thread) issue("missing comment thread");
    else if ((thread.target.kind === "question" && c.author === "user") !== (c.answer !== undefined))
      issue("only user comments on question threads require answers");
    if (c.sendId !== null) {
      const send = sends.get(c.sendId);
      if (!send) issue("missing comment Send");
      else if (
        send.kind === "approve" &&
        (!rowThreads.has(c.threadId) || !revisions.get(send.revisionId)?.row.needsYouQuestions || !bareChoiceId(c))
      )
        issue("only single choices without notes or set-aside choices on Needs you rows can accompany an approval");
    }
  }
  for (const s of bundle.sends) {
    if (s.deliveryId !== null && !deliveries.has(s.deliveryId)) issue("missing delivery");
    const comments = index.commentsBySend.get(s.id) ?? [];
    if (comments.length > LIMITS.commentsPerHandoff) issue("too many comments in Send");
    if (s.kind === "go" && !comments.length && !picksBySend.has(s.id) && !s.instruction?.trim()) issue("empty Send");
    for (const c of comments)
      if (
        (revisions.get(threads.get(c.threadId)?.createdRevisionId ?? "")?.row.seq ?? 0) >
        (revisions.get(s.revisionId)?.row.seq ?? 0)
      )
        issue("Send precedes thread");
  }
  for (const d of bundle.deliveries) if (!index.sendsByDelivery.has(d.id)) issue("delivery has no Send");
  if (bundle.review.approvedRevision !== null && !revisions.has(bundle.review.approvedRevision))
    issue("missing approved revision");
  if ((bundle.review.state === "approved") !== (bundle.review.approvedRevision !== null))
    issue("inconsistent approval");
  const unique = (keys: string[]) => {
    if (new Set(keys).size !== keys.length) issue("duplicate relationship");
  };
  unique(bundle.docAssets.map((a) => `${a.docId}:${a.assetId}`));
  for (const a of bundle.docAssets) {
    const doc = files.get(a.docId),
      asset = files.get(a.assetId);
    if (
      doc?.revisionId !== a.revisionId ||
      asset?.revisionId !== a.revisionId ||
      doc?.role !== "doc" ||
      (!isRenderedHtmlDoc(doc) && !isRenderedMarkdownDoc(doc)) ||
      asset?.role !== "asset" ||
      asset.removedBlob !== undefined ||
      (isRenderedMarkdownDoc(doc) && !hasMediaExtension(asset.path))
    )
      issue("invalid doc asset association");
  }
  for (const f of bundle.files) {
    if ((f.oldHash || f.newHash) && (f.role !== "diff" || f.flag === null))
      issue("only flagged diff files carry side hashes");
    const parent = f.parentDocId === null ? undefined : files.get(f.parentDocId);
    if (f.role === "asset" && f.parentDocId === null && isBareRecordingPath(f.path))
      issue("media must be a visible image or recording (MP4 or WebM)");
    if (
      f.parentDocId !== null &&
      (f.role !== "asset" ||
        parent?.role !== "doc" ||
        parent.revisionId !== f.revisionId ||
        (!isRenderedHtmlDoc(parent) && !isRenderedMarkdownDoc(parent)) ||
        (isRenderedMarkdownDoc(parent) && !hasMediaExtension(f.path)))
    )
      issue("invalid parent doc");
  }
  for (const [offset, revision] of bundle.revisions.entries()) {
    if (revision.seq !== offset + 1) issue("revisions must be complete and in sequence order");
    const rows = revisions.get(revision.id);
    if (!rows) continue;
    validateAgentNotes(
      rows.files.map((file) => ({
        path: file.path,
        topic: file.topicSlug ?? undefined,
        notes: index.notesByFile.get(file.id),
      })),
      ctx,
    );
    unique(rows.files.map((f) => String(f.ord)));
    if (rows.files.filter((file) => file.role === "questions").length > 1)
      issue("at most one questions file per revision");
    if (rows.files.length > LIMITS.filesPerRevision) issue("too many files");
    if (rows.topics.length > LIMITS.topicsPerReview + 1) issue("too many topics");
    if (rows.writeups.length !== 1) issue("revision requires one writeup");
  }
});

/** Reuse publish's file, topic, path and writeup validators for each copied revision. */
export function importPublishInput(
  bundle: ImportBundle,
  revisionId: string,
  writeup: unknown,
  meta: PublishMeta = {},
  mediaPins?: MediaPinsEntry[],
): unknown {
  const index = indexImportBundle(bundle);
  const rows = index.revisions.get(revisionId);
  const revision = rows?.row;
  const files = [...(rows?.files ?? [])].sort((a, b) => a.ord - b.ord);
  return {
    reviewKey: bundle.review.reviewKey,
    repo: bundle.review.repo,
    branch: bundle.review.branch,
    title: bundle.review.title,
    base: revision?.base,
    head: revision?.head,
    main: revision?.main ?? undefined,
    topics: rows?.topics ?? [],
    writeup,
    ...filledPublishMeta(meta),
    ...(mediaPins?.length ? { mediaPins } : {}),
    files: files.map((f) => ({
      ...f,
      // Validate and render the original declaration. The bundle itself holds no live reference.
      newBlob: f.removedBlob ?? f.newBlob,
      status: f.status ?? undefined,
      title: f.title ?? undefined,
      topic: f.topicSlug ?? undefined,
      notes: index.notesByFile.get(f.id)?.toSorted((a, b) => a.ord - b.ord),
      image: index.imagesByFile.get(f.id)?.reduce<DiffImage>(
        (image, row) => {
          image[row.side] = row.blob !== null ? { blob: row.blob } : { flag: "oversized" };
          return image;
        },
        { old: null, new: null },
      ),
      parent: f.parentDocId === null ? undefined : index.files.get(f.parentDocId)?.path,
      assets:
        isRenderedHtmlDoc(f) || (isRenderedMarkdownDoc(f) && index.assetsByDoc.has(f.id))
          ? (index.assetsByDoc.get(f.id) ?? []).map((a) => index.files.get(a.assetId)?.path)
          : undefined,
    })),
  };
}
export const ImportResult = z.object({ skipped: z.boolean(), deleted: z.boolean().optional() });
export type ImportResult = z.infer<typeof ImportResult>;
