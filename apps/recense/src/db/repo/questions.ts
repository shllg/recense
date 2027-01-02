import {
  type AnswerInput,
  type HandoffAnswer,
  LIMITS,
  NEEDS_YOU_PATH,
  offersChoice,
  restoreAnswerChoices,
  type StoredAnswer,
} from "@recense/contract";
import { and, desc, eq, isNotNull, isNull, lte, type SQL, sql } from "drizzle-orm";
import { ApiError } from "../../server/http/errors.ts";
import type { Queries } from "../client.ts";
import { comments, questionSets, revisionQuestions, revisions, threads } from "../schema.ts";
import { newestRevision } from "./thread-access.ts";

export async function placementQuestions(ownerId: string, q: Queries, revisionId: string) {
  const rows = await q
    .select({ id: revisionQuestions.questionId, path: questionSets.path, needsYou: revisionQuestions.needsYou })
    .from(revisionQuestions)
    .leftJoin(
      questionSets,
      and(eq(questionSets.ownerId, ownerId), eq(questionSets.revisionId, revisionQuestions.revisionId)),
    )
    .where(and(eq(revisionQuestions.ownerId, ownerId), eq(revisionQuestions.revisionId, revisionId)));
  const paths = new Map<string, string>();
  for (const row of rows) {
    if (row.needsYou) paths.set(row.id, NEEDS_YOU_PATH);
    else if (row.path) paths.set(row.id, row.path);
  }
  return paths;
}

const threadRow = sql`rq.owner_id=threads.owner_id and rq.review_id=threads.review_id and rq.revision_id=threads.created_revision_id`;
// The id is derived from the exact text, so the creation revision also labels a removed row.
export const needsYouText = sql<
  string | null
>`(select rq.prompt from revision_questions rq where ${threadRow} and rq.question_id=threads.question_id and rq.needs_you is not null)`;

function findQuestion(ownerId: string, q: Queries, reviewId: string, questionId: string, ...version: SQL[]) {
  return q
    .select({
      questionId: revisionQuestions.questionId,
      needsYou: revisionQuestions.needsYou,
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
        ...version,
      ),
    )
    .orderBy(desc(revisions.seq))
    .get();
}

type QuestionVersion = Pick<typeof revisionQuestions.$inferSelect, "fingerprint" | "options" | "type"> & {
  needsYou?: typeof revisionQuestions.$inferSelect.needsYou;
};

/** A pick batch checks all its choices against one immutable question set. */
export async function pickQuestions(ownerId: string, q: Queries, reviewId: string, revisionId: string) {
  const rows = await q
    .select({
      questionId: revisionQuestions.questionId,
      type: revisionQuestions.type,
      options: revisionQuestions.options,
      fingerprint: revisionQuestions.fingerprint,
      path: questionSets.path,
    })
    .from(revisionQuestions)
    .innerJoin(
      questionSets,
      and(eq(questionSets.ownerId, ownerId), eq(questionSets.revisionId, revisionQuestions.revisionId)),
    )
    .where(
      and(
        eq(revisionQuestions.ownerId, ownerId),
        eq(revisionQuestions.reviewId, reviewId),
        eq(revisionQuestions.revisionId, revisionId),
        isNull(revisionQuestions.needsYou),
      ),
    );
  return new Map(rows.map((row) => [row.questionId, row]));
}

function allowsChoices(type: QuestionVersion["type"], count: number) {
  return type === "many" || count <= (type === "text" ? 0 : 1);
}

export function choicesForWrite(question: QuestionVersion, ids: string[]) {
  if (!allowsChoices(question.type, ids.length)) return;
  const choices = [];
  for (const id of ids) {
    const option = question.options.find((o) => o.id === id);
    if (!option) return;
    choices.push({ id, label: option.label });
  }
  return { choices, fingerprint: question.fingerprint };
}

function carryAnswer(answer: StoredAnswer, current?: QuestionVersion): StoredAnswer {
  if (!current) return answer;
  if (answer.fingerprint === current.fingerprint) {
    const restored = restoreAnswerChoices(answer, current.options, !!current.needsYou);
    return restored === answer ? answer : { fingerprint: answer.fingerprint, ...restored };
  }
  const remaining = answer.choices.filter((choice) => offersChoice(current.options, choice, !!current.needsYou));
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
  setAside?: StoredAnswer["dropped"],
): Promise<StoredAnswer | null> {
  if (!questionId && !input) return null;
  if (!questionId || !input || !revision) throw new ApiError("invalid_request");
  const question = await findQuestion(ownerId, q, reviewId, questionId, eq(revisions.seq, revision));
  const selected = question && choicesForWrite(question, input.choices);
  if (!question || !selected) throw new ApiError("invalid_request");
  let answer: StoredAnswer = selected;
  const newest = await newestRevision(ownerId, q, reviewId);
  if (newest.seq !== revision)
    answer = carryAnswer(answer, await findQuestion(ownerId, q, reviewId, questionId, eq(revisions.id, newest.id)));
  // A note keeps an old row label. Explicitly picking the reused id replaces it,
  // so an answer never contains two versions of the same id.
  const kept = setAside?.filter(
    (choice) => !input.choices.includes(choice.id) && !offersChoice(question.options, choice, !!question.needsYou),
  );
  if (!kept?.length) return answer;
  // Reserve room for every pick, even one just set aside by the carry.
  const room = LIMITS.questionOptions - selected.choices.length;
  if (!room) return answer;
  return { ...answer, dropped: [...kept.slice(-room), ...(answer.dropped ?? [])] };
}

export function publicAnswer({ choices, dropped, fingerprint }: StoredAnswer, viewed?: Omit<QuestionVersion, "type">) {
  const answer = { choices, ...(dropped && { dropped }) };
  return viewed?.fingerprint === fingerprint ? restoreAnswerChoices(answer, viewed.options, !!viewed.needsYou) : answer;
}

export function readHandoffAnswers(ownerId: string, q: Queries, reviewId: string) {
  const questions = new Map<string, Pick<HandoffAnswer, "prompt" | "type" | "needsYou" | "questionChanged">>();
  return async (questionId: string, stored: StoredAnswer, note: string, revisionId: string): Promise<HandoffAnswer> => {
    const key = JSON.stringify([questionId, stored.fingerprint, revisionId]);
    let question = questions.get(key);
    if (!question) {
      const sent = await findQuestion(ownerId, q, reviewId, questionId, eq(revisionQuestions.revisionId, revisionId));
      const changed = sent?.fingerprint !== stored.fingerprint;
      let row = sent;
      if (changed) {
        const sentSeq = q
          .select({ seq: revisions.seq })
          .from(revisions)
          .where(and(eq(revisions.ownerId, ownerId), eq(revisions.reviewId, reviewId), eq(revisions.id, revisionId)));
        row =
          (await findQuestion(
            ownerId,
            q,
            reviewId,
            questionId,
            eq(revisionQuestions.fingerprint, stored.fingerprint),
            lte(revisions.seq, sentSeq),
          )) ?? sent;
      }
      if (!row) throw new Error("Missing question for stored answer");
      question = {
        prompt: row.prompt,
        type: row.type,
        ...(row.needsYou && { needsYou: row.needsYou }),
        ...(changed && { questionChanged: true }),
      };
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
  const updatedAt = Date.now();
  for (const { id, answer, questionId } of drafts) {
    const row = questionId && byId.get(questionId);
    if (!row || !answer) continue;
    const carried = carryAnswer(answer, row);
    if (carried !== answer)
      await q
        .update(comments)
        .set({ answer: carried, updatedAt })
        .where(and(eq(comments.ownerId, ownerId), eq(comments.id, id)));
  }
}
