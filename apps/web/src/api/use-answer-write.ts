import {
  effectiveQuestionOptions,
  type QuestionTarget,
  type RevisionView,
  type Target,
  type ThreadView,
} from "@recense/contract";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, use, useSyncExternalStore } from "react";
import {
  answerEditBaseline,
  editDraftKey,
  hasDraft,
  isReviewDraftSaving,
  isReviewSending,
  loadDraft,
  saveDraft,
  subscribeDrafts,
  trackReviewDraftSave,
} from "../lib/drafts.ts";
import { draftAnswer, isDraftAnswer } from "../lib/questions.ts";
import { ApiError } from "./client.ts";
import { mutationMessage, useReviewMutation } from "./mutations.ts";
import { revisionQuery } from "./queries.ts";

export const AnswerControls = createContext<{
  view?: RevisionView;
  ready?: number;
  waiting?: boolean;
  retry?: () => void;
  openQuestion?: (id: string, key?: string) => void;
}>({});

function busy(reviewId: string) {
  return isReviewDraftSaving(reviewId) || isReviewSending(reviewId);
}

export function useReviewBusy(reviewId: string) {
  return useSyncExternalStore(subscribeDrafts, () => busy(reviewId));
}

export function useAnswerLocked(enabled = true) {
  const { waiting, retry } = use(AnswerControls);
  return enabled && (!!waiting || !!retry);
}

type Comment = ThreadView["comments"][number];
export type AnswerEdit = {
  target: QuestionTarget;
  threadId?: string;
  comment?: Comment;
  // Comments acts on a specific row or adds a reply. The card edits the newest draft.
  source?: "comments";
};
type Answer = { body: string; choices: string[] };
type Draft = { key: string; text: string };

export function answerRequest(
  reviewId: string,
  revision: number,
  edit: AnswerEdit,
  answer: Answer | "delete",
  draft?: Draft,
) {
  const { target, threadId, comment } = edit;
  const body = answer !== "delete" && { revision, body: answer.body, answer: { choices: answer.choices } };
  if (comment) {
    const path = `/api/v1/comments/${encodeURIComponent(comment.id)}`;
    return body ? { path, method: "PATCH" as const, body, draft } : { path, method: "DELETE" as const, draft };
  }
  if (!body) throw new Error("Missing answer");
  return threadId
    ? { path: `/api/v1/threads/${encodeURIComponent(threadId)}/comments`, body, draft }
    : { path: `/api/v1/reviews/${encodeURIComponent(reviewId)}/threads`, body: { ...body, target }, draft };
}

export function answerBaseline(comment?: Comment, body = comment?.body) {
  const answer = comment?.answer;
  return JSON.stringify([body, answer?.choices.map((c) => c.id), answer?.dropped?.map((c) => c.id)]);
}

function unchanged(view: RevisionView, { target, threadId, comment, source }: AnswerEdit, baseline?: string) {
  const thread = view.threads.findLast(
    (t) => t.target.kind === "question" && t.target.questionId === target.questionId,
  );
  if (thread?.id !== threadId) return false;
  const current =
    source === "comments"
      ? thread?.comments.find((c) => c.id === comment?.id && isDraftAnswer(c))
      : draftAnswer(thread);
  return current?.id === comment?.id && answerBaseline(current) === (baseline || answerBaseline(comment));
}

function acceptsChoices(view: RevisionView, questionId: string, choices: string[]) {
  const question = view.questionSet?.questions.find((q) => q.id === questionId);
  if (!question || (question.type !== "many" && choices.length > 1)) return false;
  const options = effectiveQuestionOptions(question);
  return choices.every((id) => options.some((o) => o.id === id));
}

export function useAnswerProblem(reviewId: string, target: Target, choices: string[]) {
  const { view, ready, waiting } = use(AnswerControls);
  const id =
    target.kind === "question" && view && !acceptsChoices(view, target.questionId, choices)
      ? target.questionId
      : undefined;
  const check = !!id && !!ready && ready !== view?.seq && !waiting;
  const newest = useQuery({ ...revisionQuery(reviewId, ready ?? 0), enabled: check, subscribed: check });
  if (!id) return;
  if (ready !== view?.seq) {
    if (newest.isError) return "Could not check the newest revision.";
    if (!newest.data) return "Checking the newest revision…";
    if (acceptsChoices(newest.data, id, choices)) return `Open revision ${ready} to change this answer.`;
  }
  return "This question is no longer asked in the newest revision.";
}

export function useAnswerWrite(reviewId: string, revision: number, draftKey?: string, enabled = true) {
  const client = useQueryClient();
  const mutation = useReviewMutation(reviewId, draftKey);
  const locked = useAnswerLocked(enabled);
  const key = ["revision", reviewId, revision];
  const conflict = "This answer changed elsewhere. Check it and try again.";
  async function write(edit: AnswerEdit, answer: Answer | "delete", draft?: Draft) {
    const read = client.getQueryState<RevisionView>(key);
    if (locked || busy(reviewId) || !read?.data || read.isInvalidated || read.status !== "success")
      return { error: "Wait for the latest feedback." };
    const editKey = edit.source === "comments" && edit.comment ? draft?.key : undefined;
    if (!unchanged(read.data, edit, editKey && answerEditBaseline(editKey))) return { error: conflict, conflict: true };
    if (answer === "delete") {
      if (!draftKey && edit.comment && hasDraft(editDraftKey(reviewId, edit.comment.id)))
        return { error: "Save or discard the edit in Comments first." };
    } else if (!acceptsChoices(read.data, edit.target.questionId, answer.choices))
      return { error: "This revision cannot save this answer." };
    const finish = trackReviewDraftSave(reviewId);
    try {
      await mutation.mutateAsync({
        ...answerRequest(reviewId, revision, edit, answer, draft),
        refresh: "answer",
        deleteDraft: answer === "delete" ? draftKey : undefined,
      });
      // Invalidation can settle after a failed, cancelled or skipped read.
      const result = client.getQueryState<RevisionView>(key);
      // Only this editor's own successful save advances a still-typed draft.
      if (editKey && hasDraft(editKey) && answer !== "delete") {
        const saved = result?.data?.threads
          .find((thread) => thread.id === edit.threadId)
          ?.comments.find((comment) => comment.id === edit.comment?.id && isDraftAnswer(comment));
        // A failed or skipped read still leaves the submitted note on the server.
        // A different note seen on a later read must still cause a conflict.
        const baseline =
          saved?.body === answer.body ? answerBaseline(saved) : answerBaseline(edit.comment, answer.body);
        const text = loadDraft(editKey);
        saveDraft(editKey, text, text === answer.body ? "" : baseline);
      }
      return { refreshed: result?.status === "success" && !result.isInvalidated };
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) return { error: conflict, conflict: true };
      return { error: mutationMessage(error as Error) };
    } finally {
      finish();
    }
  }
  return { mutation, locked, write };
}
