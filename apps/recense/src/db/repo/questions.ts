import type { AnswerInput, HandoffAnswer, StoredAnswer } from "@recense/contract";
import { and, desc, eq, isNotNull, isNull } from "drizzle-orm";
import { ApiError } from "../../server/http/errors.ts";
import type { Queries } from "../client.ts";
import { comments, questionSets, revisionQuestions, revisions, threads } from "../schema.ts";
import { newestRevision } from "./thread-access.ts";

export async function placementQuestions(ownerId: string, q: Queries, revisionId: string) {
  const rows = await q
    .select({ id: revisionQuestions.questionId, path: questionSets.path })
    .from(revisionQuestions)
    .innerJoin(
      questionSets,
      and(eq(questionSets.ownerId, ownerId), eq(questionSets.revisionId, revisionQuestions.revisionId)),
    )
    .where(and(eq(revisionQuestions.ownerId, ownerId), eq(revisionQuestions.revisionId, revisionId)));
  return new Map(rows.map((row) => [row.id, row.path]));
}

export function latestQuestion(ownerId: string, q: Queries, reviewId: string, questionId: string) {
  return q
    .select({
      questionId: revisionQuestions.questionId,
      prompt: revisionQuestions.prompt,
      type: revisionQuestions.type,
      options: revisionQuestions.options,
      fingerprint: revisionQuestions.fingerprint,
      revisionId: revisionQuestions.revisionId,
    })
    .from(revisionQuestions)
    .innerJoin(revisions, and(eq(revisions.ownerId, ownerId), eq(revisions.id, revisionQuestions.revisionId)))
    .where(
      and(
        eq(revisionQuestions.ownerId, ownerId),
        eq(revisionQuestions.reviewId, reviewId),
        eq(revisionQuestions.questionId, questionId),
      ),
    )
    .orderBy(desc(revisions.seq))
    .get();
}

export async function answerForWrite(
  ownerId: string,
  q: Queries,
  reviewId: string,
  questionId: string | null,
  input?: AnswerInput,
  newestId?: string,
): Promise<StoredAnswer | null> {
  if (!questionId && !input) return null;
  if (!questionId || !input) throw new ApiError("invalid_request");
  const question = await latestQuestion(ownerId, q, reviewId, questionId);
  if (!question) throw new ApiError("not_found");
  const current = newestId ?? (await newestRevision(ownerId, q, reviewId)).id;
  if (
    input.choices.length &&
    (question.revisionId !== current ||
      question.type === "text" ||
      (question.type !== "many" && input.choices.length > 1))
  )
    throw new ApiError("invalid_request");
  const choices = input.choices.map((id) => {
    const option = question.options.find((o) => o.id === id);
    if (!option) throw new ApiError("invalid_request");
    return { id, label: option.label };
  });
  return { choices, fingerprint: question.fingerprint };
}

export function publicAnswer({ choices, dropped }: StoredAnswer) {
  return { choices, ...(dropped && { dropped }) };
}

export function readHandoffAnswers(ownerId: string, q: Queries, reviewId: string) {
  const questions = new Map<string, Pick<HandoffAnswer, "prompt" | "type">>();
  return async (questionId: string, stored: StoredAnswer, note: string): Promise<HandoffAnswer> => {
    let question = questions.get(questionId);
    if (!question) {
      const row = await latestQuestion(ownerId, q, reviewId, questionId);
      if (!row) throw new Error("Missing question for stored answer");
      question = { prompt: row.prompt, type: row.type };
      questions.set(questionId, question);
    }
    return { questionId, ...question, ...publicAnswer(stored), note };
  };
}

export async function pruneDraftChoices(
  ownerId: string,
  q: Queries,
  reviewId: string,
  rows: Pick<typeof revisionQuestions.$inferSelect, "questionId" | "options" | "fingerprint">[],
) {
  const byId = new Map(rows.map((row) => [row.questionId, row]));
  const drafts = await q
    .select({ id: comments.id, answer: comments.answer, questionId: threads.questionId })
    .from(comments)
    .innerJoin(threads, and(eq(threads.ownerId, ownerId), eq(threads.id, comments.threadId)))
    .where(
      and(
        eq(comments.ownerId, ownerId),
        eq(comments.reviewId, reviewId),
        eq(comments.author, "user"),
        isNull(comments.sendId),
        isNotNull(comments.answer),
      ),
    );
  for (const { id, answer, questionId } of drafts) {
    const row = questionId && byId.get(questionId);
    if (!row || !answer || answer.fingerprint === row.fingerprint) continue;
    const ids = new Set(row.options.map((o) => o.id));
    const removed = answer.choices.filter((c) => !ids.has(c.id));
    if (removed.length)
      await q
        .update(comments)
        .set({
          answer: {
            ...answer,
            choices: answer.choices.filter((c) => ids.has(c.id)),
            dropped: [...(answer.dropped ?? []), ...removed],
          },
        })
        .where(and(eq(comments.ownerId, ownerId), eq(comments.id, id)));
  }
}
