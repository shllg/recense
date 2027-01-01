import { NEEDS_YOU_PATH, type QuestionSetView, type ThreadView } from "@recense/contract";
import type { SavedDraft } from "./drafts.ts";
import { answerTarget, isDraftAnswer } from "./questions.ts";

export type QuestionView = QuestionSetView["questions"][number];
export type QuestionCardData = { question: QuestionView; thread?: ThreadView } & ReturnType<typeof questionDrafts>;

export function questionDrafts(thread?: ThreadView) {
  const earlier = thread?.comments.filter(isDraftAnswer) ?? [];
  const draft = earlier.pop();
  return { draft, earlier };
}

export function latestSentAnswer(thread?: ThreadView) {
  if (!thread) return;
  const index = thread.comments.findLastIndex((c) => c.author === "user" && c.sent && c.answer);
  const answer = thread.comments[index];
  if (!answer) return;
  return { answer, replies: thread.comments.slice(index + 1).filter((c) => c.author === "agent") };
}

export function questionDeck(set: QuestionSetView | undefined, threads: ThreadView[], requested?: string) {
  const byQuestion = new Map<string, ThreadView>();
  for (const thread of threads) {
    if (thread.needsYou) continue;
    const target = answerTarget(thread);
    if (!target) continue;
    // The server returns threads (and their comments) in insertion order.
    byQuestion.set(target.questionId, thread);
  }
  const questions = new Map(set?.questions.map((q) => [q.id, q]));
  const deck: QuestionCardData[] = [];
  for (const question of questions.values()) {
    const thread = byQuestion.get(question.id);
    const answers = questionDrafts(thread);
    if (question.open || answers.draft || question.id === requested) deck.push({ question, thread, ...answers });
  }
  const removed = [...byQuestion].flatMap(([id, thread]) => {
    if (questions.has(id)) return [];
    const { draft, earlier } = questionDrafts(thread);
    return draft ? [{ id, thread, draft, earlier }] : [];
  });
  const ordered = new Set([...questions.keys(), ...byQuestion.keys()]);
  const answered = [...ordered].flatMap((id) => {
    const thread = byQuestion.get(id);
    const sent = latestSentAnswer(thread);
    return sent ? [{ id, question: questions.get(id), changed: !!thread?.questionChanged, ...sent }] : [];
  });
  return { deck, removed, answered };
}

export function firstUnsavedNote(deck: QuestionCardData[], drafts: SavedDraft[]) {
  const notes = new Map<string, string>();
  for (const { target, threadId, key } of drafts) {
    if (target?.kind === "question" && target.path !== NEEDS_YOU_PATH && !threadId) notes.set(target.questionId, key);
  }
  for (const [index, { question }] of deck.entries()) {
    const key = notes.get(question.id);
    if (key) return { index, key, prompt: question.prompt };
  }
}
