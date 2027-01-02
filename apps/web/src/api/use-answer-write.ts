import {
  type Contributor,
  effectiveQuestionOptions,
  NEEDS_YOU_PATH,
  needsYouOptions,
  type QuestionTarget,
  type RevisionView,
  type TakePicksRequest,
  TakePicksResult,
  type Target,
  type ThreadView,
} from "@recense/contract";
import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, use, useState, useSyncExternalStore } from "react";
import {
  answerEditBaseline,
  editDraftKey,
  hasDraft,
  isReviewDraftSaving,
  isReviewSending,
  listDrafts,
  loadDraft,
  saveDraft,
  subscribeDrafts,
  trackReviewDraftSave,
} from "../lib/drafts.ts";
import { answerBaseline, answerTarget, draftAnswer, isDraftAnswer } from "../lib/questions.ts";
import { ApiError } from "./client.ts";
import { mutationMessage, useReviewMutation } from "./mutations.ts";
import { revisionQuery } from "./queries.ts";

export const AnswerControls = createContext<{
  view?: RevisionView;
  ready?: number;
  waiting?: boolean;
  retry?: () => void;
  openQuestion?: (id: string, key?: string) => void;
  removedRowNote?: { id: string; key: string };
  takeRowFocus?: (key: string) => boolean;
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

function latestFeedback(client: QueryClient, reviewId: string, revision: number) {
  const read = client.getQueryState<RevisionView>(["revision", reviewId, revision]);
  return read?.status === "success" && !read.isInvalidated ? read.data : undefined;
}

const waitForFeedback = "Wait for the latest feedback.";
const answerConflict = "This answer changed elsewhere. Check it and try again.";

export function useTakePicks(reviewId: string, revision: number) {
  const client = useQueryClient();
  const mutation = useReviewMutation(reviewId, undefined, TakePicksResult);
  const locked = useAnswerLocked();
  const [error, setError] = useState<string>();
  const take = async (contributor: Contributor, picks: string[]) => {
    if (listDrafts(reviewId).some(({ target }) => target?.kind === "question" && target.path !== NEEDS_YOU_PATH)) {
      setError("Save or discard your notes on the questions first.");
      return;
    }
    if (locked || busy(reviewId) || !latestFeedback(client, reviewId, revision)) {
      setError(waitForFeedback);
      return;
    }
    const finish = trackReviewDraftSave(reviewId);
    try {
      await mutation.mutateAsync({
        path: `/api/v1/reviews/${encodeURIComponent(reviewId)}/picks/take`,
        body: { revision, ...contributor, picks } satisfies TakePicksRequest,
        refresh: "answer",
      });
      setError(undefined);
    } catch (error) {
      setError(mutationMessage(error as Error));
    } finally {
      finish();
    }
  };
  return { take, locked, pending: mutation.isPending, taken: mutation.data?.taken, error };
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
type WriteResult = { error?: string; conflict?: boolean; current?: Comment | null; refreshed?: boolean };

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

// A new answer has no comment yet. A different thread or row is never a retry target.
function currentAnswer(view: RevisionView, { target, threadId, comment, source }: AnswerEdit) {
  const thread = view.threads.findLast((t) => answerTarget(t)?.questionId === target.questionId);
  if (thread?.id !== threadId) return null;
  const current =
    source === "comments"
      ? thread?.comments.find((c) => c.id === comment?.id && isDraftAnswer(c))
      : draftAnswer(thread);
  return current?.id === comment?.id ? current : null;
}

function acceptsChoices(
  view: RevisionView,
  { path, questionId }: QuestionTarget,
  choices: string[],
  savedLabel?: string,
) {
  if (path === NEEDS_YOU_PATH) {
    const row = view.writeup.needsYou?.find((item) => item.question?.id === questionId);
    if (!row || choices.length > 1) return false;
    return (
      !choices.length ||
      needsYouOptions(row).some(
        (option) => option.id === choices[0] && (savedLabel === undefined || option.label === savedLabel),
      )
    );
  }
  // A questions file can be renamed between revisions.
  const question = view.questionSet?.questions.find((q) => q.id === questionId);
  if (!question || (question.type !== "many" && choices.length > 1)) return false;
  const options = effectiveQuestionOptions(question);
  return choices.every((id) => options.some((o) => o.id === id));
}

export function useAnswerProblem(reviewId: string, target: Target, choices: string[], savedLabel?: string) {
  const { view, ready, waiting } = use(AnswerControls);
  const missing = target.kind === "question" && view && !acceptsChoices(view, target, choices, savedLabel);
  const check = !!missing && !!ready && ready !== view?.seq && !waiting;
  const newest = useQuery({ ...revisionQuery(reviewId, ready ?? 0), enabled: check, subscribed: check });
  if (!missing) return;
  if (ready !== view?.seq) {
    if (newest.isError) return "Could not check the newest revision.";
    if (!newest.data) return "Checking the newest revision…";
    if (acceptsChoices(newest.data, target, choices, savedLabel))
      return `Open revision ${ready} to change this answer.`;
  }
  return "This question is no longer asked in the newest revision.";
}

export function useAnswerWrite(reviewId: string, revision: number, draftKey?: string, enabled = true) {
  const client = useQueryClient();
  const mutation = useReviewMutation(reviewId, draftKey);
  const locked = useAnswerLocked(enabled);
  async function write(edit: AnswerEdit, answer: Answer | "delete", draft?: Draft): Promise<WriteResult> {
    const view = latestFeedback(client, reviewId, revision);
    if (locked || busy(reviewId) || !view) return { error: waitForFeedback };
    const editKey = edit.source === "comments" && edit.comment ? draft?.key : undefined;
    const refuse = (current?: Comment | null) => {
      if (editKey && current && hasDraft(editKey)) saveDraft(editKey, loadDraft(editKey), answerBaseline(current));
      return { error: answerConflict, conflict: true, current };
    };
    const current = currentAnswer(view, edit);
    const baseline = editKey ? answerEditBaseline(editKey) : edit.comment && answerBaseline(edit.comment);
    if (current === null || (current && answerBaseline(current) !== baseline)) return refuse(current);
    if (answer === "delete") {
      if (!draftKey && edit.comment && hasDraft(editDraftKey(reviewId, edit.comment.id)))
        return { error: "Save or discard the edit in Comments first." };
    } else {
      // A note resubmits the saved ids. Only a button press picks a new label.
      const savedLabel = draft ? edit.comment?.answer?.choices[0]?.label : undefined;
      if (
        (!answer.choices.length && !answer.body.trim()) ||
        !acceptsChoices(view, edit.target, answer.choices, savedLabel)
      )
        return { error: "This revision cannot save this answer." };
    }
    const finish = trackReviewDraftSave(reviewId);
    try {
      await mutation.mutateAsync({
        ...answerRequest(reviewId, revision, edit, answer, draft),
        refresh: "answer",
        deleteDraft: answer === "delete" ? draftKey : undefined,
      });
      // Invalidation can settle after a failed, cancelled or skipped read.
      return { refreshed: !!latestFeedback(client, reviewId, revision) };
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        const latest = latestFeedback(client, reviewId, revision);
        return refuse(latest && currentAnswer(latest, edit));
      }
      return { error: mutationMessage(error as Error) };
    } finally {
      finish();
    }
  }
  return { mutation, locked, write };
}
