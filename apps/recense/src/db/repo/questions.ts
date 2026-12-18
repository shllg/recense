import type { AnswerInput, HandoffAnswer, StoredAnswer } from "@recense/contract";
import { and, desc, eq, isNotNull, isNull, type SQL } from "drizzle-orm";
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

function findQuestion(ownerId: string, q: Queries, reviewId: string, questionId: string, version: SQL) {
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
        version,
      ),
    )
    .orderBy(desc(revisions.seq))
    .get();
}

type QuestionVersion = Pick<typeof revisionQuestions.$inferSelect, "fingerprint" | "options" | "type">;

function allowsChoices(type: QuestionVersion["type"], count: number) {
  return type === "many" || count <= (type === "text" ? 0 : 1);
}

function carryAnswer(answer: StoredAnswer, current?: QuestionVersion): StoredAnswer {
  if (!current) return answer;
  if (answer.fingerprint === current.fingerprint) {
    if (!answer.dropped?.length) return answer;
    const restored = answer.dropped.filter((choice) => current.options.some((option) => option.id === choice.id));
    return { fingerprint: answer.fingerprint, choices: [...answer.choices, ...restored] };
  }
  const ids = new Set(current.options.map((option) => option.id));
  const remaining = answer.choices.filter((choice) => ids.has(choice.id));
  const keep = allowsChoices(current.type, remaining.length) ? remaining : [];
  const removed = answer.choices.filter((choice) => !keep.includes(choice));
  return removed.length ? { ...answer, choices: keep, dropped: [...(answer.dropped ?? []), ...removed] } : answer;
}

export async function answerForWrite(
  ownerId: string,
  q: Queries,
  reviewId: string,
  questionId: string | null,
  input?: AnswerInput,
  revision?: number,
): Promise<StoredAnswer | null> {
  if (!questionId && !input) return null;
  if (!questionId || !input || !revision) throw new ApiError("invalid_request");
  const question = await findQuestion(ownerId, q, reviewId, questionId, eq(revisions.seq, revision));
  if (!question || !allowsChoices(question.type, input.choices.length)) throw new ApiError("invalid_request");
  const choices = input.choices.map((id) => {
    const option = question.options.find((o) => o.id === id);
    if (!option) throw new ApiError("invalid_request");
    return { id, label: option.label };
  });
  const answer = { choices, fingerprint: question.fingerprint };
  const newest = await newestRevision(ownerId, q, reviewId);
  if (newest.seq === revision) return answer;
  return carryAnswer(answer, await findQuestion(ownerId, q, reviewId, questionId, eq(revisions.id, newest.id)));
}

export function publicAnswer({ choices, dropped }: StoredAnswer) {
  return { choices, ...(dropped && { dropped }) };
}

export function readHandoffAnswers(ownerId: string, q: Queries, reviewId: string) {
  const questions = new Map<string, Pick<HandoffAnswer, "prompt" | "type" | "questionChanged">>();
  return async (questionId: string, stored: StoredAnswer, note: string, revisionId: string): Promise<HandoffAnswer> => {
    const key = JSON.stringify([questionId, stored.fingerprint, revisionId]);
    let question = questions.get(key);
    if (!question) {
      const sent = await findQuestion(ownerId, q, reviewId, questionId, eq(revisionQuestions.revisionId, revisionId));
      const changed = sent?.fingerprint !== stored.fingerprint;
      const row = changed
        ? ((await findQuestion(
            ownerId,
            q,
            reviewId,
            questionId,
            eq(revisionQuestions.fingerprint, stored.fingerprint),
          )) ?? sent)
        : sent;
      if (!row) throw new Error("Missing question for stored answer");
      question = { prompt: row.prompt, type: row.type, ...(changed && { questionChanged: true }) };
      questions.set(key, question);
    }
    return { questionId, ...question, ...publicAnswer(stored), note };
  };
}

export async function pruneDraftChoices(
  ownerId: string,
  q: Queries,
  reviewId: string,
  rows: (QuestionVersion & { questionId: string })[],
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
    if (!row || !answer) continue;
    const carried = carryAnswer(answer, row);
    if (carried !== answer)
      await q
        .update(comments)
        .set({ answer: carried })
        .where(and(eq(comments.ownerId, ownerId), eq(comments.id, id)));
  }
}
