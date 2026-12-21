import { z } from "zod";
import { LIMITS } from "./limits.ts";
import { AnswerInput } from "./questions.ts";
import { Target } from "./target.ts";

export const ThreadState = z.enum(["open", "sent", "answered", "resolved"]);
export type ThreadState = z.infer<typeof ThreadState>;

export const CommentAuthor = z.enum(["user", "agent", "contributor"]);
export type CommentAuthor = z.infer<typeof CommentAuthor>;

export const Outcome = z.enum(["fixed", "explained", "held", "declined"]);
export type Outcome = z.infer<typeof Outcome>;

export const CommentBody = z
  .string()
  .min(1)
  .max(LIMITS.commentBodyChars)
  .refine((body) => body.isWellFormed(), "comment body must be well-formed UTF-16")
  .refine((body) => /\S/.test(body), "comment body must not be blank");
export type CommentBody = z.infer<typeof CommentBody>;

export const ReplyRequest = z.object({ outcome: Outcome, body: CommentBody });
export type ReplyRequest = z.infer<typeof ReplyRequest>;

export const CommentText = z.union([CommentBody, z.literal("")]);

export function validateCommentText(
  comment: { body: string; author?: string; answer?: unknown },
  ctx: z.RefinementCtx,
) {
  if (comment.body === "" && comment.answer === undefined)
    ctx.addIssue({ code: "custom", path: ["body"], message: "comment body must not be blank" });
  if (comment.answer !== undefined && comment.author !== undefined && comment.author !== "user")
    ctx.addIssue({ code: "custom", path: ["answer"], message: "only user comments can carry answers" });
}

export function validateAnswerComment(
  comment: { body: string; author?: string; answer?: { choices: readonly unknown[]; dropped?: readonly unknown[] } },
  ctx: z.RefinementCtx,
) {
  validateCommentText(comment, ctx);
  const { answer, body } = comment;
  if (answer && !answer.choices.length && !answer.dropped?.length && !body.trim())
    ctx.addIssue({ code: "custom", path: ["answer"], message: "an answer requires a choice or a note" });
}

export const AddCommentRequest = z
  .object({ body: CommentText, answer: AnswerInput.optional(), revision: z.int().positive().optional() })
  .superRefine(validateAnswerComment)
  .refine(({ answer, revision }) => !answer || revision !== undefined, {
    path: ["revision"],
    message: "an answer requires its revision",
  });
export type AddCommentRequest = z.infer<typeof AddCommentRequest>;

export const CreateThreadRequest = AddCommentRequest.safeExtend({
  revision: z.int().positive(),
  target: Target,
}).refine(({ target, answer }) => (target.kind === "question") === (answer !== undefined), {
  path: ["answer"],
  message: "only question targets require an answer",
});
export type CreateThreadRequest = z.infer<typeof CreateThreadRequest>;
export const EditCommentRequest = AddCommentRequest;
export type EditCommentRequest = z.infer<typeof EditCommentRequest>;
export const ThreadCreated = z.object({ threadId: z.uuid(), commentId: z.uuid() });
export type ThreadCreated = z.infer<typeof ThreadCreated>;
export const CommentCreated = z.object({ commentId: z.uuid() });
export type CommentCreated = z.infer<typeof CommentCreated>;
export const ReplyCreated = z.object({ commentId: z.uuid(), threadId: z.uuid(), state: ThreadState });
export type ReplyCreated = z.infer<typeof ReplyCreated>;
