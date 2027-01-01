import { z } from "zod";
import { AgentNoteView } from "./agent-note.ts";
import { DiffImageView } from "./diff-image.ts";
import { DocHeadings, DocTitle, HtmlLookValue } from "./doc.ts";
import { FRAME_CHANGE_LEVELS } from "./frame-rules.ts";
import { InboxListGroup } from "./groups.ts";
import { SHOWN_WRITEUP_SECTION_KEYS } from "./hidden-writeup.ts";
import { LIMITS } from "./limits.ts";
import { IssueRefs, PublishLinks, RepoUrl } from "./links.ts";
import {
  CheckedKind,
  NeedsYouKind,
  NeedsYouPrompt,
  NewInRevisionSection,
  validateNeedsYouOptions,
  WriteupArea,
} from "./manifest.ts";
import { NEEDS_YOU_PATH } from "./needs-you.ts";
import { Placement } from "./placement.ts";
import { PublishRequest, Sha256 } from "./publish.ts";
import { QuestionOptionsView } from "./question-options.ts";
import { AnswerView, PickChoices, QuestionFields, QuestionSet, QuestionSlug, questionList } from "./questions.ts";
import { FileFlag, FilePath, FileRole, FileStatus, TopicMeta, TopicSlug } from "./review.ts";
import { Contributor } from "./second-opinion.ts";
import { ApprovedActiveHours, ApprovedActiveLimit } from "./settings.ts";
import { RevisionSourceContent } from "./source-doc-changes.ts";
import { AgentItemTags, ItemTag, TagName } from "./tags.ts";
import { BlockId, Target } from "./target.ts";
import { CommentAuthor, CommentText, Outcome, ThreadState, validateAnswerComment } from "./thread.ts";
import { WriteupSectionKey } from "./writeup-sections.ts";

export const AGENT_REVIEW_KEY_FEATURE = "agent-review-key";

/** A full commit object id: 40 (SHA-1) or 64 (SHA-256) lowercase hex characters. */
const commit = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
/** What a revision was published against: a commit, `worktree` (uncommitted state) or nothing. */
const revisionHead = z.union([commit, z.literal("worktree")]).nullable();

export const NewsJump = z.enum(["topic", "files", "section", "none"]);
export type NewsJump = z.infer<typeof NewsJump>;

export const UnmatchedQuote = z.object({
  index: z
    .int()
    .min(0)
    .max(LIMITS.newInRevisionItems - 1),
  jump: NewsJump,
});
export type UnmatchedQuote = z.infer<typeof UnmatchedQuote>;

export const MissedTarget = z.object({
  index: UnmatchedQuote.shape.index,
  target: z.enum(["doc", "thread"]),
  jump: NewsJump,
});
export type MissedTarget = z.infer<typeof MissedTarget>;

function newsNotices<T extends z.ZodType<{ index: number }>>(entry: T) {
  return z
    .array(entry)
    .min(1)
    .max(LIMITS.newInRevisionItems)
    .refine(
      (entries) => entries.every(({ index }, i) => index > (entries[i - 1]?.index ?? -1)),
      "indexes must strictly increase",
    )
    .optional()
    .catch(undefined);
}

export const DroppedPin = z.object({
  path: FilePath,
  pin: z.int().min(1).max(LIMITS.pinsPerImage),
  reason: z.enum(["outside", "unsized"]),
});
export type DroppedPin = z.infer<typeof DroppedPin>;

export const PublishResponse = z
  .object({
    reviewId: z.uuid(),
    revision: z.int().positive(),
    url: z.url({ protocol: /^https?$/ }).max(LIMITS.pathChars),
    placed: z.int().nonnegative(),
    unplaced: z.int().nonnegative(),
    unrendered: z.array(FilePath).max(LIMITS.filesPerRevision).default([]),
    htmlLooks: z
      .array(z.object({ path: FilePath, look: HtmlLookValue, colorScheme: z.enum(["light"]).optional() }))
      .max(LIMITS.filesPerRevision)
      .optional(),
    /** Fallback jumps for missed quotes from revision 2, in request writeup.newInRevision order. */
    unmatchedQuotes: newsNotices(UnmatchedQuote),
    droppedPins: z
      .array(DroppedPin)
      .max(LIMITS.mediaPerRevision * LIMITS.pinsPerImage)
      .refine(
        (entries) => new Set(entries.map(({ path, pin }) => `${path}:${pin}`)).size === entries.length,
        "each dropped pin at most once",
      )
      .optional()
      .catch(undefined),
    missedTargets: newsNotices(MissedTarget),
  })
  .overwrite((response) => {
    if (response.droppedPins === undefined) delete response.droppedPins;
    if (response.unmatchedQuotes === undefined) delete response.unmatchedQuotes;
    if (response.missedTargets === undefined) delete response.missedTargets;
    return response;
  });
export type PublishResponse = z.infer<typeof PublishResponse>;
/** The response as it travels: look values are spelled as on the wire (`wireHtmlLook`). */
export type PublishResponseWire = z.input<typeof PublishResponse>;

export const ReviewState = z.enum(["open", "approved", "settled"]);
export type ReviewState = z.infer<typeof ReviewState>;

export const ReviewList = z.enum(["active", "snoozed", "done"]);
export type ReviewList = z.infer<typeof ReviewList>;

export const InboxItem = z.object({
  id: z.uuid(),
  title: PublishRequest.shape.title,
  origin: z.object({ id: z.uuid(), name: z.string() }),
  repo: Sha256.nullable(),
  project: z.string().min(1).max(LIMITS.titleChars).nullable().default(null),
  branch: PublishRequest.shape.branch,
  state: ReviewState,
  newestRevision: z.int().positive(),
  needsYouCount: z.int().nonnegative().max(LIMITS.needsYouItems).nullable().default(null).catch(null),
  // Older callers also construct inbox rows in memory. An omitted count parses to null.
  openQuestions: z.int().nonnegative().max(LIMITS.questionsPerSet).nullable().default(null).catch(null).optional(),
  unsentCount: z.int().nonnegative(),
  openThreads: z.int().nonnegative(),
  agentWaiting: z.boolean(),
  pendingSend: z.boolean(),
  updatedAt: z.iso.datetime(),
  createdAt: z.iso.datetime().nullable().default(null),
  movedTo: z.url({ protocol: /^https?$/ }).nullable(),
  list: ReviewList,
  groupId: z.uuid().nullable().default(null),
  tags: z.array(ItemTag).max(LIMITS.itemTags).default([]),
  pinnedAt: z.iso.datetime().nullable().default(null),
  pinOrder: z.int().nonnegative().nullable().default(null),
  snoozed: z.boolean(),
  snoozedUntil: z.iso.datetime().nullable(),
  activeUntil: z.iso.datetime().nullable(),
  releasedAt: z.iso.datetime().nullable(),
  pickedUpAt: z.iso.datetime().nullable(),
  kind: z.enum(["review", "publish", "ask"]),
});
export type InboxItem = z.infer<typeof InboxItem>;
export const RelatedReview = z.object({
  id: z.uuid(),
  role: z.enum(["intent", "code"]),
  title: InboxItem.shape.title,
  state: InboxItem.shape.state,
});
export type RelatedReview = z.infer<typeof RelatedReview>;
export const InboxList = z.object({
  groups: z.array(InboxListGroup).max(LIMITS.groups).default([]),
  approvedActiveHours: ApprovedActiveHours,
  approvedActiveLimit: ApprovedActiveLimit,
  items: z.array(InboxItem).max(LIMITS.inboxItems * (ReviewList.options.length + 1) + LIMITS.pins),
  serverTime: z.iso.datetime(),
});
export type InboxList = z.infer<typeof InboxList>;
/**
 * digest hashes sorted side lines valued by text blobs, image blobs or flags. hashDigest substitutes
 * recorded hashes for the sides in hashOnly, listed in the byte order of the resulting lines.
 */
export const AgentReviewDiff = z.object({
  files: z.int().nonnegative().max(LIMITS.filesPerRevision),
  digest: Sha256,
  hashDigest: Sha256.nullable().default(null),
  hashOnly: z
    .array(z.object({ path: FilePath, side: z.enum(["old", "new"]) }))
    .max(2 * LIMITS.filesPerRevision)
    .default([]),
});
export type AgentReviewDiff = z.infer<typeof AgentReviewDiff>;
/** A revision's number, published head and code diff summary. */
export const AgentReviewRevision = z.object({
  revision: z.int().positive(),
  head: revisionHead,
  diff: AgentReviewDiff.nullable().default(null),
});
export type AgentReviewRevision = z.infer<typeof AgentReviewRevision>;
export const AgentReviewTurn = z.enum(["reviewer", "agent"]);
export type AgentReviewTurn = z.infer<typeof AgentReviewTurn>;
/**
 * One row of the agent's own list: no comments, writeup, docs or other owners' ids.
 * `newest` is the review's newest revision, or null for a review without any revision.
 * `approved` is null while no revision is approved, else the approved revision.
 * On an open review, `turn` is `agent` when a Send that is not set aside was made on the newest
 * revision, else `reviewer`. It is null when approved, settled or without a revision.
 * `answerWaiting` says whether a Send awaits confirmation and has not been set aside.
 * An older revision's approval counts only while its delivery lease is live.
 * While an answer waits, `answerKind` is `go` if any waiting Send is a Go, else `approve`.
 * It is null when `answerWaiting` is false or null.
 * Each revision's `diff` summarizes its code diff, including an empty one. A `diff=0` query
 * skips that summary. A local copy moved to a hub reports null for `answerWaiting`, `answerKind` and `diff`.
 * The null defaults for `turn`, `answerWaiting`, `answerKind` and `diff` let clients read lists from older
 * servers or hubs that omit these fields.
 */
export const AgentReviewItem = z.object({
  tags: AgentItemTags.shape.tags.default([]),
  id: z.uuid(),
  title: PublishRequest.shape.title,
  branch: PublishRequest.shape.branch,
  state: ReviewState,
  turn: AgentReviewTurn.nullable().default(null),
  answerWaiting: z.boolean().nullable().default(null),
  answerKind: z.enum(["go", "approve"]).nullable().default(null),
  newest: AgentReviewRevision.nullable(),
  approved: AgentReviewRevision.nullable(),
  updatedAt: z.iso.datetime(),
  url: z.url({ protocol: /^https?$/ }).max(LIMITS.pathChars),
});
export type AgentReviewItem = z.infer<typeof AgentReviewItem>;
export const AgentReviewList = z.object({ items: z.array(AgentReviewItem).max(LIMITS.agentReviews) });
export type AgentReviewList = z.infer<typeof AgentReviewList>;
/**
 * Query of `GET /api/v1/agent/reviews`: `head` is a full commit object id, no prefix or `worktree`.
 * `key` is a stored review key: 64 lowercase hex characters, the `reviewKey` recense publish sends.
 * `diff=0` skips digest reads and returns null for each revision's diff.
 */
export const AgentReviewQuery = z.object({
  tag: TagName.optional(),
  head: commit.optional(),
  key: Sha256.optional(),
  diff: z.literal("0").optional(),
});
export type AgentReviewQuery = z.infer<typeof AgentReviewQuery>;
export const ReviewRevision = z.object({
  seq: z.int().positive(),
  createdAt: z.iso.datetime(),
  /** All go Sends on this revision, including any set aside. */
  sends: z.int().nonnegative().default(0),
  /** User comments carried by those Sends. */
  sentComments: z.int().nonnegative().default(0),
  /**
   * "approved" if any approval stands, "set-aside" if none stands, null if the revision had no approvals.
   * See GET /api/v1/reviews/:id in docs/api.md for the delivery and queue-order rules.
   */
  approval: z.enum(["approved", "set-aside"]).nullable().default(null),
});
export type ReviewRevision = z.infer<typeof ReviewRevision>;
export const ReviewView = InboxItem.extend({
  related: z
    .array(RelatedReview)
    .max(LIMITS.relatedReviews + 1)
    .default([]),
  importedAt: z.iso.datetime().nullable().default(null),
  revisions: z.array(ReviewRevision),
});
export type ReviewView = z.infer<typeof ReviewView>;

const encoder = new TextEncoder();
const renderedText = z
  .string()
  .max(LIMITS.renderedBytesPerRevision)
  .refine(
    (text) =>
      text.length <= LIMITS.renderedBytesPerRevision &&
      encoder.encode(text).byteLength <= LIMITS.renderedBytesPerRevision,
    "rendered text exceeds the UTF-8 byte budget",
  );
const renderedBytes = (value: unknown) => encoder.encode(JSON.stringify(value)).byteLength;
const sectionKey = z.union([
  WriteupSectionKey,
  z.templateLiteral(["t-", TopicSlug, "-", z.enum(["why", "example", "body"])]),
]);

/** The single list of rendered block kinds, also used by core's Block type. */
export const RenderedBlockKind = z.enum(["heading", "paragraph", "item", "code", "table", "quote", "diagram", "chart"]);
export type RenderedBlockKind = z.infer<typeof RenderedBlockKind>;

/** Wire representation of core's server-rendered Markdown blocks. */
export const RenderedBlock = z.object({
  id: BlockId,
  section: z.union([
    sectionKey,
    z.string().regex(/^doc-[0-9a-f]{8}$/),
    z.literal("qs"),
    z.templateLiteral(["q-", QuestionSlug]),
  ]),
  kind: RenderedBlockKind,
  html: renderedText,
  text: renderedText,
  source: renderedText.optional(),
  pdfCard: z.literal(true).optional(),
});
export type RenderedBlock = z.infer<typeof RenderedBlock>;
const questionBlocks = z.array(RenderedBlock).max(LIMITS.blocksPerRevision);
export const QuestionSetView = z.object({
  path: FilePath,
  version: QuestionSet.shape.version,
  intro: questionBlocks.optional(),
  questions: questionList(QuestionFields.safeExtend({ context: questionBlocks.optional(), open: z.boolean() })),
});
export type QuestionSetView = z.infer<typeof QuestionSetView>;

export const GlossaryTerm = z.object({
  term: z.string().min(1).max(LIMITS.glossaryTermChars),
  definition: z.string().max(LIMITS.glossaryDefinitionChars),
  blockId: BlockId,
});
export type GlossaryTerm = z.infer<typeof GlossaryTerm>;
export const RenderedWriteup = z
  .object({
    area: WriteupArea.optional().catch(undefined),
    newInRevision: z
      .array(
        z.object({
          topic: TopicSlug.optional(),
          section: NewInRevisionSection.optional(),
          thread: z.uuid().optional(),
          blockId: BlockId.refine((id) => !id.startsWith("newInRevision-")).optional(),
          blockIds: z.array(BlockId.refine((id) => id.startsWith("newInRevision-"))).max(LIMITS.blocksPerRevision),
        }),
      )
      .min(1)
      .max(LIMITS.newInRevisionItems)
      .optional()
      .catch(undefined),
    needsYou: z
      .array(
        z
          .object({
            kind: NeedsYouKind,
            options: QuestionOptionsView,
            topic: TopicSlug.optional(),
            blockIds: z.array(BlockId.refine((id) => id.startsWith("needsYou-"))).max(LIMITS.blocksPerRevision),
            // Added when reading a revision, never part of the stored rendering.
            question: z.object({ id: QuestionSlug, open: z.boolean() }).optional(),
          })
          .superRefine(validateNeedsYouOptions),
      )
      .max(LIMITS.needsYouItems)
      .optional()
      .catch(undefined),
    checked: z
      .array(
        z.object({
          kind: CheckedKind,
          blockIds: z.array(BlockId.refine((id) => id.startsWith("checked-"))).max(LIMITS.blocksPerRevision),
        }),
      )
      .min(1)
      .max(LIMITS.checkedItems)
      .optional()
      .catch(undefined),
    terms: z.array(GlossaryTerm).max(LIMITS.glossaryTerms).optional(),
    sections: z
      .array(
        z.object({
          key: sectionKey,
          label: z.string().max(LIMITS.titleChars + " — Example".length),
          topic: TopicSlug.nullable(),
          blocks: z.array(RenderedBlock).max(LIMITS.blocksPerRevision),
        }),
      )
      .max(SHOWN_WRITEUP_SECTION_KEYS.length + 3 * LIMITS.topicsPerReview),
  })
  .refine(
    (writeup) =>
      writeup.sections.reduce((total, section) => total + section.blocks.length, 0) <= LIMITS.blocksPerRevision,
    "writeup exceeds the rendered block count budget",
  )
  .refine(
    (writeup) => renderedBytes(writeup) <= LIMITS.renderedBytesPerRevision,
    "writeup exceeds the rendered JSON byte budget",
  );
export type RenderedWriteup = z.infer<typeof RenderedWriteup>;
export const FileView = z
  .object({
    view: z.literal("source").optional(),
    id: z.uuid(),
    path: FilePath,
    oldPath: FilePath.nullable(),
    role: FileRole.exclude(["questions"]),
    status: FileStatus.nullable(),
    topic: TopicSlug.nullable(),
    order: z
      .int()
      .min(0)
      .max(LIMITS.filesPerRevision - 1),
    mediaType: z.string(),
    flag: FileFlag.nullable(),
    hasOld: z.boolean(),
    hasNew: z.boolean(),
    counts: z
      .object({
        additions: z.int().min(0).max(LIMITS.diffSideBytes),
        deletions: z.int().min(0).max(LIMITS.diffSideBytes),
      })
      .optional(),
    viewed: z.enum(["viewed", "stale"]).optional(),
    viewedOn: z.int().positive().optional(),
    notes: z.array(AgentNoteView).max(LIMITS.agentNotesPerFile).optional(),
    image: DiffImageView.optional(),
  })
  .refine((file) => !file.image || file.role === "diff", "only diff files have image sides")
  .refine(
    (file) => file.view === undefined || (file.role === "doc" && file.mediaType === "text/plain"),
    "only source doc rows have a view",
  );
export type FileView = z.infer<typeof FileView>;
export const ThreadView = z
  .object({
    id: z.uuid(),
    target: Target,
    state: ThreadState,
    placement: Placement,
    createdOn: z.int().positive(),
    addressedIn: z.int().positive().optional(),
    questionChanged: z.literal(true).optional(),
    needsYou: NeedsYouPrompt.optional(),
    comments: z.array(
      z
        .object({
          id: z.uuid(),
          author: CommentAuthor,
          contributor: Contributor.optional(),
          pick: z
            .object({
              choices: PickChoices,
              questionChanged: z.literal(true).optional(),
              followed: z.literal(true).optional(),
              stands: z.literal(true).optional(),
            })
            .refine((pick) => !pick.stands || pick.followed, "only a followed pick can stand")
            .refine((pick) => !pick.stands || !pick.questionChanged, "a changed pick cannot stand")
            .optional(),
          body: CommentText,
          answer: AnswerView.optional(),
          // The body as server-rendered, sanitized HTML; null (or absent) means show `body` as plain text.
          html: z.string().nullable().optional(),
          outcome: Outcome.optional(),
          sent: z.boolean(),
          sentOn: z.int().positive().nullable(),
          // Last write time. Changes on every edit and when a new revision carries an unsent answer.
          updatedAt: z.iso.datetime().optional(),
        })
        .superRefine(validateAnswerComment)
        .refine((c) => (c.author === "contributor") === (c.contributor !== undefined), {
          path: ["contributor"],
          message: "only contributor comments require a contributor",
        })
        .refine(
          (c) => c.author !== "contributor" || (c.outcome === undefined && !c.sent && c.sentOn === null),
          "contributor comments cannot carry an outcome or be sent",
        ),
    ),
  })
  .superRefine((thread, ctx) => {
    if (thread.addressedIn !== undefined && thread.placement.status !== "unplaced")
      ctx.addIssue({ code: "custom", path: ["addressedIn"], message: "only unplaced threads can be addressed" });
    const { target } = thread;
    const isQuestion = target.kind === "question";
    if (thread.needsYou && (!isQuestion || target.path !== NEEDS_YOU_PATH))
      ctx.addIssue({ code: "custom", path: ["needsYou"], message: "only Needs you threads carry a row" });
    if (!isQuestion && thread.questionChanged)
      ctx.addIssue({
        code: "custom",
        path: ["questionChanged"],
        message: "only question threads can mark a changed question",
      });
    for (const [index, comment] of thread.comments.entries()) {
      if ((comment.author === "contributor" && isQuestion) !== (comment.pick !== undefined))
        ctx.addIssue({
          code: "custom",
          path: ["comments", index, "pick"],
          message: "picks belong to contributor comments on questions",
        });
      if (comment.author === "user" && isQuestion !== (comment.answer !== undefined))
        ctx.addIssue({
          code: "custom",
          path: ["comments", index, "answer"],
          message: "answers belong to question threads",
        });
    }
  });
export type ThreadView = z.infer<typeof ThreadView>;
const contentUrl = z.string().refine((url) => {
  const match = /^\/content\/[A-Za-z0-9_-]+\/(.+)$/.exec(url);
  if (!match?.[1]) return false;
  try {
    const path = match[1].split("/").map(decodeURIComponent).join("/");
    return FilePath.safeParse(path).success && path.split("/").map(encodeURIComponent).join("/") === match[1];
  } catch {
    return false;
  }
}, "expected a percent-encoded content path");
/** Per-device presentation sent to an HTML doc alongside its revision marks. */
export const ChangeLevel = z.enum(FRAME_CHANGE_LEVELS);
export type ChangeLevel = z.infer<typeof ChangeLevel>;

export const HtmlDocChanges = z
  .object({
    parts: z.int().nonnegative().max(LIMITS.htmlPartsPerDoc),
    marks: z
      .array(z.object({ index: z.int().nonnegative(), revision: z.int().positive() }))
      .max(LIMITS.htmlPartsPerDoc),
  })
  .refine(
    ({ parts, marks }) =>
      marks.every((mark, index) => mark.index < parts && mark.index > (marks[index - 1]?.index ?? -1)),
    "mark indexes must be within parts and strictly increasing",
  );
export type HtmlDocChanges = z.infer<typeof HtmlDocChanges>;

export { SourceDocChanges } from "./source-doc-changes.ts";

export const ViewedTopic = z.object({
  slug: TopicSlug,
  viewed: FileView.shape.viewed.unwrap(),
  viewedOn: z.int().positive(),
});
export type ViewedTopic = z.infer<typeof ViewedTopic>;

export const RevisionView = z
  .object({
    seq: z.int().positive(),
    base: commit.nullable(),
    head: revisionHead,
    main: z.union([z.literal("writeup"), FilePath]).nullable(),
    writeupEmpty: z.boolean(),
    viewedTopics: z
      .array(ViewedTopic)
      .max(LIMITS.topicsPerReview + 1)
      .default([]),
    topics: z.array(TopicMeta).max(LIMITS.topicsPerReview + 1),
    files: z.array(FileView).max(LIMITS.filesPerRevision),
    writeup: RenderedWriteup,
    questionSet: QuestionSetView.optional(),
    // Absent on revisions published before these fields existed.
    links: PublishLinks.optional(),
    issueRefs: IssueRefs.optional(),
    repoUrl: RepoUrl.nullable().optional(),
    // Older clients also construct views in memory. Parsing an omitted field supplies the default.
    removedMedia: z
      .array(z.object({ url: z.string().regex(/^\/api\/v1\/media\/[0-9a-f]{64}$/), removedAt: z.iso.datetime() }))
      .max(LIMITS.mediaPerRevision)
      .default([])
      .optional(),
    resources: z
      .array(
        z.object({
          path: FilePath,
          title: DocTitle.nullable(),
          bytes: z.int().min(0).max(LIMITS.assetBytes),
          pages: z.int().min(1).max(100000).nullable(),
          url: z.string().regex(/^\/api\/v1\/media\/[0-9a-f]{64}$/),
        }),
      )
      .max(LIMITS.resourcesPerRevision)
      .default([])
      .optional(),
    docs: z
      .array(
        z.discriminatedUnion("kind", [
          RevisionSourceContent.safeExtend({
            path: FilePath,
            kind: z.literal("source"),
            title: DocTitle.optional(),
            unrendered: z.literal(true).optional(),
          }),
          z.object({
            path: FilePath,
            kind: z.literal("markdown"),
            title: DocTitle.optional(),
            headings: DocHeadings.optional(),
            terms: z.array(GlossaryTerm).max(LIMITS.glossaryTerms).optional(),
            blocks: z
              .array(RenderedBlock)
              .max(LIMITS.blocksPerRevision)
              .refine(
                (blocks) => renderedBytes(blocks) <= LIMITS.renderedBytesPerRevision,
                "doc exceeds the rendered JSON byte budget",
              ),
          }),
          z.object({
            path: FilePath,
            kind: z.literal("html"),
            contentUrl,
            // Absent on revisions published before parts were stored.
            changes: HtmlDocChanges.optional(),
            images: z.array(FilePath).max(LIMITS.filesPerRevision).optional(),
            look: HtmlLookValue.optional(),
            colorScheme: z.enum(["light"]).optional(),
            title: DocTitle.optional(),
            headings: DocHeadings.optional(),
          }),
        ]),
      )
      .max(LIMITS.filesPerRevision),
    threads: z.array(ThreadView),
    changedSince: z.int().positive().optional(),
    changedBlocks: z.array(z.object({ blockId: BlockId, revision: z.int().positive() })),
  })
  .refine(
    (view) =>
      (view.questionSet?.intro?.length ?? 0) +
        (view.questionSet?.questions.reduce((sum, question) => sum + (question.context?.length ?? 0), 0) ?? 0) +
        view.writeup.sections.reduce((total, section) => total + section.blocks.length, 0) +
        view.docs.reduce((total, doc) => total + (doc.kind === "markdown" ? doc.blocks.length : 0), 0) <=
      LIMITS.blocksPerRevision,
    "revision exceeds the rendered block count budget",
  )
  .refine((view) => {
    let bytes = renderedBytes(view.writeup);
    if (view.questionSet) bytes += renderedBytes(view.questionSet);
    for (const doc of view.docs) {
      if (doc.title !== undefined || ("headings" in doc && doc.headings !== undefined))
        bytes += renderedBytes({ title: doc.title, headings: "headings" in doc ? doc.headings : undefined });
      // An empty array also represents an unrendered doc, which has no stored JSON bytes.
      if (doc.kind === "markdown" && doc.blocks.length) bytes += renderedBytes(doc.blocks);
      if (doc.kind === "source" && doc.lines.length)
        bytes += renderedBytes({ language: doc.language, lines: doc.lines });
      if (bytes > LIMITS.renderedBytesPerRevision) return false;
    }
    return bytes <= LIMITS.renderedBytesPerRevision;
  }, "revision exceeds the rendered JSON byte budget");
export type RevisionView = z.infer<typeof RevisionView>;

/** The publish-level fields of a revision view; see PublishMeta. */
export type RevisionPublishMeta = Pick<RevisionView, "links" | "issueRefs" | "repoUrl">;
