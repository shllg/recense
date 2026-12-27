import { z } from "zod";
import { MachineName } from "./api.ts";
import { LIMITS } from "./limits.ts";
import { AnswerInput } from "./questions.ts";
import { PickIds } from "./send.ts";
import {
  DocSpanTarget,
  FileTarget,
  HtmlSpanTarget,
  LinesTarget,
  QuestionTarget,
  SourceLinesTarget,
  TopicTarget,
  WriteupSpanTarget,
} from "./target.ts";
import { CommentBody } from "./thread.ts";

export const SECOND_OPINION_FEATURE = "second-opinion";
export const CONTRIBUTOR_PICKS_FEATURE = "contributor-picks";

export const GrantScope = z.enum(["comment", "pick"]);
export type GrantScope = z.infer<typeof GrantScope>;
export const GrantCode = z.string().regex(/^op_[A-Za-z0-9_-]{43}$/);
export type GrantCode = z.infer<typeof GrantCode>;

// Unlike terminal escaping in apps/recense/src/cli/escape.ts, keep U+200C and U+200D for
// script shaping and emoji sequences, and U+FE00–U+FE0F for presentation variants.
// Bodies and summaries allow tabs and line breaks. Labels reject all controls below.
export const HIDDEN_CONTRIBUTOR_CHAR =
  /(?![\t\n\r])\p{Cc}|[\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb\u{e0000}-\u{e007f}]|[\u{e0100}-\u{e01ef}]/u;

const ContributorBody = CommentBody.refine(
  (body) => !HIDDEN_CONTRIBUTOR_CHAR.test(body),
  "comment body must not contain hidden characters",
);

export const ContributorLabel = z
  .string()
  .min(1)
  .max(LIMITS.contributorLabelChars)
  .refine((label) => label.isWellFormed(), "label must be well-formed UTF-16")
  .refine((label) => label === label.trim(), "label must be trimmed")
  .refine((label) => !/[\p{Cc}\u2028\u2029]/u.test(label), "label must be single-line text")
  .refine((label) => !HIDDEN_CONTRIBUTOR_CHAR.test(label), "label must not contain hidden characters");
export type ContributorLabel = z.infer<typeof ContributorLabel>;
export const Contributor = z.object({
  name: MachineName,
  label: ContributorLabel,
});
export type Contributor = z.infer<typeof Contributor>;

export const TakePicksRequest = Contributor.extend({ revision: z.int().positive(), picks: PickIds.min(1) }).strict();
export type TakePicksRequest = z.infer<typeof TakePicksRequest>;
export const TakePicksResult = z.strictObject({ taken: z.int().nonnegative() });
export type TakePicksResult = z.infer<typeof TakePicksResult>;

export const ClearContributorRequest = Contributor.strict();
export type ClearContributorRequest = z.infer<typeof ClearContributorRequest>;
export const ClearContributorResult = z.strictObject({ deleted: z.int().positive() });
export type ClearContributorResult = z.infer<typeof ClearContributorResult>;

// Only the server supplies context, after it has found a unique match.
const context = { prefix: true, suffix: true } as const;
export const ContributorTarget = z.discriminatedUnion("kind", [
  WriteupSpanTarget.omit(context).strict(),
  DocSpanTarget.omit(context).strict(),
  HtmlSpanTarget.omit(context).strict(),
  LinesTarget,
  SourceLinesTarget,
  FileTarget,
  QuestionTarget.strict(),
  z
    .strictObject({
      kind: TopicTarget.shape.kind,
      slug: TopicTarget.shape.slug,
      part: TopicTarget.shape.part,
      quote: TopicTarget.shape.quote,
    })
    .refine(({ part, quote }) => (part === undefined) === (quote === undefined), "part and quote must go together"),
]);
export type ContributorTarget = z.infer<typeof ContributorTarget>;

export const ContributorComment = z
  .strictObject({
    target: ContributorTarget,
    body: ContributorBody,
    pick: z.strictObject({ choices: AnswerInput.shape.choices.min(1) }).optional(),
  })
  .refine(({ target, pick }) => (target.kind === "question") === (pick !== undefined), {
    path: ["pick"],
    message: "only question targets require a pick",
  });
export type ContributorComment = z.infer<typeof ContributorComment>;
export const ContributionBatch = z
  .strictObject({
    revision: z.int().positive(),
    label: ContributorLabel,
    summary: ContributorBody.optional(),
    comments: z.array(ContributorComment).max(LIMITS.contributionComments),
  })
  .refine(({ comments }) => {
    const ids = comments.flatMap(({ target }) => (target.kind === "question" ? [target.questionId] : []));
    return new Set(ids).size === ids.length;
  }, "pick at most once per question")
  .refine(({ summary, comments }) => summary !== undefined || comments.length > 0, "include a summary or a comment")
  .refine(
    ({ summary, comments }) =>
      comments.reduce((total, comment) => total + comment.body.length, summary?.length ?? 0) <=
      LIMITS.contributionBodyChars,
    "comment bodies and summary exceed the combined character limit",
  );
export type ContributionBatch = z.infer<typeof ContributionBatch>;
export const ContributionRequest = ContributionBatch.safeExtend({ code: GrantCode }).refine(
  ({ label, code }) => !label.includes(code),
  "label must not contain the code",
);
export type ContributionRequest = z.infer<typeof ContributionRequest>;

export const ContributionRefusal = z.enum([
  "quote-missing",
  "quote-repeated",
  "lines-mismatch",
  "target-missing",
  "pick-invalid",
]);
export type ContributionRefusal = z.infer<typeof ContributionRefusal>;
const at = z.union([
  z
    .int()
    .min(0)
    .max(LIMITS.contributionComments - 1),
  z.literal("summary"),
]);
export const ContributionResult = z.strictObject({
  reviewId: z.uuid(),
  revision: z.int().positive(),
  contributor: Contributor,
  posted: z.array(z.strictObject({ at, threadId: z.uuid(), commentId: z.uuid() })).max(LIMITS.contributionComments + 1),
  refused: z
    .array(
      z.strictObject({
        at,
        reason: ContributionRefusal,
        message: z.string().max(LIMITS.errorMessageChars),
      }),
    )
    .max(LIMITS.contributionComments),
});
export type ContributionResult = z.infer<typeof ContributionResult>;

const scopes = z
  .array(GrantScope)
  .min(1)
  .refine((values) => new Set(values).size === values.length, "duplicate scope");
export const IssueGrantRequest = z.strictObject({ scopes });
export type IssueGrantRequest = z.infer<typeof IssueGrantRequest>;
export const GrantView = z.strictObject({
  id: z.uuid(),
  scopes,
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  contributors: z.int().nonnegative().max(LIMITS.contributorsPerGrant),
});
export type GrantView = z.infer<typeof GrantView>;
export const GrantIssued = z.strictObject({ grant: GrantView, code: GrantCode });
export type GrantIssued = z.infer<typeof GrantIssued>;
export const GrantList = z.strictObject({ grants: z.array(GrantView).max(LIMITS.activeGrantsPerItem) });
export type GrantList = z.infer<typeof GrantList>;
