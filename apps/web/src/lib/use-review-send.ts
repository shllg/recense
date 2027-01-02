import { DEFAULT_MODE, type GoMode, LIMITS } from "@recense/contract";
import { use, useRef, useState, useSyncExternalStore } from "react";
import { useReviewMutation } from "../api/mutations.ts";
import { AnswerControls } from "../api/use-answer-write.ts";
import type { SendAgent } from "../components/send/HandOver.tsx";
import {
  beginReviewSend,
  clearDraftIfUnchanged,
  finishReviewSend,
  instructionKey,
  isReviewDraftSaving,
  isReviewSending,
  listDrafts,
  loadDraft,
  subscribeDrafts,
} from "./drafts.ts";
import { openHandoffNotice, type SendBaseline } from "./handoff-notices.ts";
import { needsYouCounts, splitApprovalFeedback } from "./needs-you.ts";
import { useReadOnlyReview } from "./read-only-review.ts";
import { QuestionPicks } from "./use-question-picks.ts";

export function olderRevisionReason(revision: number | undefined, newest: number) {
  return revision !== undefined && revision < newest
    ? `Revision ${newest} is newer. Switch to it to send or approve.`
    : undefined;
}

export function useReviewSend({
  reviewId,
  revision,
  newestRevision,
  unsentCount,
  approved = false,
  retired = false,
  agent,
  revisionError,
  surface = "bar",
}: {
  reviewId: string;
  revision: number | undefined;
  newestRevision: number;
  unsentCount: number;
  approved?: boolean;
  retired?: boolean;
  agent?: SendAgent;
  revisionError?: boolean;
  surface?: "bar" | "summary";
}) {
  const { view, waiting, retry: retryFeedback } = use(AnswerControls);
  const picks = use(QuestionPicks);
  const followPicks = picks?.followPicks ?? [];
  const readOnly = useReadOnlyReview();
  const [mode, setMode] = useState<GoMode>(DEFAULT_MODE);
  const storageKey = instructionKey(reviewId);
  const summary = surface === "summary";
  const instruction = useSyncExternalStore(subscribeDrafts, () => (readOnly || summary ? "" : loadDraft(storageKey)));
  const unsavedCount = useSyncExternalStore(subscribeDrafts, () => (readOnly ? 0 : listDrafts(reviewId).length));
  const commentSaving = useSyncExternalStore(subscribeDrafts, () => isReviewDraftSaving(reviewId));
  const reviewSending = useSyncExternalStore(subscribeDrafts, () => isReviewSending(reviewId));
  const mutation = useReviewMutation(reviewId);
  const submitting = useRef(false);
  const sending = mutation.isPending || reviewSending;
  const unavailable =
    revision === undefined ? (revisionError ? "Could not load this revision." : "Loading revision…") : undefined;
  const olderReason = olderRevisionReason(revision, newestRevision);
  const disabled =
    readOnly ||
    sending ||
    !!waiting ||
    !!retryFeedback ||
    commentSaving ||
    unsavedCount > 0 ||
    revision === undefined ||
    !!olderReason ||
    retired;
  const unsavedReason = unsavedCount
    ? unsavedCount === 1
      ? "1 unsaved comment: save or discard it first."
      : `${unsavedCount} unsaved comments: save or discard them first.`
    : undefined;
  const retiredReason = retired ? "This review is retired. Reopen it to send or approve." : undefined;
  const shown = view?.seq === revision ? view : undefined;
  const openRecommendation =
    shown?.seq === newestRevision &&
    shown.writeup.needsYou?.some((row) => row.question?.open && row.options?.some((option) => option.recommended));
  const { accepts, acceptedRows, rowBlockers, otherBlockers } = splitApprovalFeedback(shown, newestRevision);
  const pendingApprovalReason = followPicks.length
    ? "Send the picks you follow first, or leave them open."
    : otherBlockers || accepts.size + rowBlockers !== unsentCount
      ? "Send or delete before approving"
      : rowBlockers
        ? "Send your answers under Needs you first. The agent has to act on them."
        : undefined;
  const sendReason =
    (retryFeedback ? "Could not load the latest feedback." : undefined) ??
    (readOnly ? "This is a sample. Nothing is sent." : undefined) ??
    retiredReason ??
    unsavedReason ??
    (instruction.length > LIMITS.instructionChars
      ? `Shorten the instructions to ${LIMITS.instructionChars} characters.`
      : unsentCount === 0 && !followPicks.length && !instruction.trim()
        ? picks?.offers.size
          ? "Answer a question or follow agent picks first."
          : summary
            ? "Answer a question first."
            : "Write a comment or an instruction first."
        : undefined);
  const submit = async (kind: "go" | "approve", onSettled?: (accepted: boolean) => void) => {
    if (
      submitting.current ||
      disabled ||
      listDrafts(reviewId).length > 0 ||
      isReviewDraftSaving(reviewId) ||
      isReviewSending(reviewId) ||
      (kind === "go" ? !!sendReason : !!pendingApprovalReason || approved)
    )
      return;
    if (!beginReviewSend(reviewId)) return;
    submitting.current = true;
    // Read at click time, before the request: the mutation's own refetch may change these while it
    // runs, and "picked up" must compare against what the reader saw when they pressed Send.
    const atSend: SendBaseline = {
      waited: agent?.agentWaiting ?? false,
      pickedUpAt: agent?.pickedUpAt ?? null,
      newestRevision: agent?.newestRevision ?? 0,
    };
    let accepted = false;
    try {
      await mutation.mutateAsync({
        path: `/api/v1/reviews/${encodeURIComponent(reviewId)}/sends`,
        body:
          kind === "approve"
            ? { revision, kind, ...(openRecommendation && { optionsShown: true }) }
            : {
                revision,
                kind,
                ...(!summary && { mode, instruction }),
                ...(followPicks.length && { followPicks }),
              },
        // The server's answer finishes a Send; the refetch lands after and may be slow.
        refresh: "background",
        accepted: kind === "approve" ? { kind, revision, accepts } : { kind: "send", revision, followPicks },
      });
      if (kind === "go") {
        if (!summary) clearDraftIfUnchanged(storageKey, instruction);
        openHandoffNotice(reviewId, atSend);
      }
      accepted = true;
    } catch {
      // The mutation retains Send errors.
    } finally {
      try {
        onSettled?.(accepted);
      } finally {
        submitting.current = false;
        finishReviewSend(reviewId);
      }
    }
  };
  return {
    mutation,
    mode,
    setMode,
    submitting,
    sending,
    submit,
    readOnly,
    storageKey,
    instruction,
    unsavedCount,
    pickCount: picks?.following.size ?? 0,
    commentSaving,
    unavailable,
    olderReason,
    disabled,
    unsavedReason,
    retiredReason,
    needsYou: {
      ...needsYouCounts(shown?.writeup.needsYou),
      acceptedRows,
      openRecommendation,
    },
    pendingApprovalReason,
    sendReason,
    retryFeedback,
  };
}
