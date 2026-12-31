import type { NeedsYouKind, ThreadView } from "@recense/contract";
import { isUnsentComment } from "./comments.ts";
import { plural } from "./count.ts";

export const carriedAnswerReason = "An answer with set-aside choices needs a choice or a note.";

type Comment = ThreadView["comments"][number];

export function isPickThread(thread: ThreadView) {
  return thread.target.kind === "question" && thread.comments.some((comment) => comment.pick);
}

export function answerTarget(thread: ThreadView) {
  return thread.target.kind === "question" && !isPickThread(thread) ? thread.target : undefined;
}

export function pickLabels({ choices }: NonNullable<Comment["pick"]>) {
  return choices.map(({ label }) => label).join(", ");
}

export function followedLabel({ stands }: NonNullable<Comment["pick"]>) {
  return stands ? "You followed this" : "You followed this earlier";
}

// A revision can show a set-aside choice as a pick, in its own option order.
// The write time distinguishes an actual change to that split from another view.
export function answerBaseline(comment: Comment) {
  const choices = [...(comment.answer?.choices ?? []), ...(comment.answer?.dropped ?? [])];
  const ids = new Set(choices.map((choice) => choice.id));
  return JSON.stringify([comment.body, comment.updatedAt ?? null, [...ids].sort()]);
}

export function answerText(comment: Comment, rowKind?: NeedsYouKind) {
  const dropped = comment.answer?.dropped;
  return [
    comment.answer?.choices.map((c) => c.label).join(", "),
    dropped?.length && `Set aside: ${dropped.map((c) => c.label).join(", ")}`,
    comment.body && (rowKind === "answer" ? comment.body : `Note: ${comment.body}`),
  ]
    .filter(Boolean)
    .join(" · ");
}

export function isDraftAnswer(comment: ThreadView["comments"][number]) {
  return isUnsentComment(comment) && !!comment.answer;
}

export function draftAnswer(thread?: ThreadView) {
  return thread?.comments.findLast(isDraftAnswer);
}

export function unsentFeedback(threads: ThreadView[]) {
  let total = 0;
  let answers = 0;
  for (const thread of threads) {
    for (const comment of thread.comments) {
      if (!isUnsentComment(comment)) continue;
      total++;
      if (comment.answer) answers++;
    }
  }
  return { total, answers };
}

export function feedbackCount(unsent: number, answers: number, status = false) {
  const comments = Math.max(0, unsent - answers);
  const adjective = status ? "unsent " : "";
  const parts: string[] = [];
  if (comments || !answers) parts.push(`${comments} ${adjective}${plural(comments, "comment")}`);
  if (answers) parts.push(`${answers} ${comments ? "" : adjective}${plural(answers, "answer")}`);
  return parts.join(" and ");
}

export function picksOnQuestions(count: number) {
  return `picks on ${count} ${plural(count, "question")}`;
}

export function sendLabel(unsent: number, answers: number, followedQuestions: number, empty: string) {
  if (!followedQuestions) return unsent ? `Send ${feedbackCount(unsent, answers)}` : empty;
  const first = unsent ? `Send ${feedbackCount(unsent, answers)},` : "Send and";
  return `${first} follow ${picksOnQuestions(followedQuestions)}`;
}
