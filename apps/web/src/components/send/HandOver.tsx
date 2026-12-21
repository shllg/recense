import { useQueryClient } from "@tanstack/react-query";
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { reconnectReviewEvents } from "../../lib/event-stream.ts";
import {
  getHandoffNotice,
  type HandoffNotice,
  type HandoffStage,
  markHandoffNotice,
  takeHandoffStage,
  useHandoffNotice,
} from "../../lib/handoff-notices.ts";
import { shortDate } from "../../lib/time.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import type { MenuOrigin } from "../ui/menu-origin.ts";
import { type ToastMessage, useToast } from "../ui/Toast.tsx";
import { ResumeCommand } from "./ResumeCommand.tsx";

/** What the Send bar knows about the agent, from the review on screen. */
export interface SendAgent {
  agentWaiting: boolean;
  pendingSend: boolean;
  pickedUpAt: string | null;
  releasedAt: string | null;
  /** The review's newest revision. */
  newestRevision: number;
}

/** How long the notice waits for a pick-up before it asks the server again. */
export const HANDOFF_WAIT_MS = 15_000;
const TOO_SLOW = new Error("The review refetch did not finish in time.");
/** How long the notice's one refetch may take before it counts as a lost connection. */
export const HANDOFF_REFETCH_MS = 3_000;
function isNetworkFailure(error: unknown): boolean {
  return error === TOO_SLOW || error instanceof TypeError;
}

/** Whether the hand-over note shows: an approved review has nothing left to hand over; a retired one only says when the agent stopped waiting. */
export function showsHandOver(review: { approved: boolean; retired: boolean; releasedAt: string | null }): boolean {
  return !review.approved && (!review.retired || !!review.releasedAt);
}

export function agentStatusText(agent: SendAgent): string {
  if (agent.agentWaiting) return "An agent is waiting";
  const date = agent.releasedAt ? shortDate(agent.releasedAt) : "";
  return date ? `The agent stopped waiting on ${date}` : "No agent waiting";
}

/** The text for a review nobody waits on, or "An agent is waiting" when one does. */
export function handOverText(agent: SendAgent, lifecycle?: { state: string; snoozed: boolean }): string {
  if (agent.agentWaiting) return "An agent is waiting. It gets this now.";
  const date = agent.releasedAt ? shortDate(agent.releasedAt) : "";
  if (!date) return "No agent is waiting. recense keeps this until an agent picks it up.";
  if (lifecycle?.state === "settled") return `The agent stopped waiting when you retired this on ${date}.`;
  if (lifecycle?.snoozed) return `The agent stopped waiting when you snoozed this on ${date}.`;
  return `The agent stopped waiting on ${date}.`;
}

export function ResumeDialog({
  reviewId,
  agent,
  lifecycle,
  reason,
  open,
  origin,
  onOpenChange,
  returnFocus,
}: {
  reviewId: string;
  agent: SendAgent;
  lifecycle?: { state: string; snoozed: boolean };
  /** A failed or delayed pick-up can offer the command even if the last snapshot still says waiting. */
  reason?: string;
  open: boolean;
  origin?: MenuOrigin | null;
  onOpenChange: (open: boolean) => void;
  returnFocus?: RefObject<HTMLElement | null>;
}) {
  return (
    <Dialog
      title="How to resume"
      description={reason ?? handOverText(agent, lifecycle)}
      open={open}
      origin={origin}
      onOpenChange={onOpenChange}
      returnFocus={returnFocus}
      actions={
        <Button data-autofocus onClick={() => onOpenChange(false)}>
          Close
        </Button>
      }
    >
      {(reason || !agent.agentWaiting) && (
        <div className="mt-3">
          <ResumeCommand reviewId={reviewId} />
        </div>
      )}
    </Dialog>
  );
}

export function HandOverNote({
  reviewId,
  agent,
  lifecycle,
}: {
  reviewId: string;
  agent: SendAgent;
  lifecycle?: { state: string; snoozed: boolean };
}) {
  return (
    <div>
      <p className="m-0 text-fg-3 [font:var(--type-meta)]">{handOverText(agent, lifecycle)}</p>
      {!agent.agentWaiting && <ResumeCommand reviewId={reviewId} compact />}
    </div>
  );
}

function handoffMessage(stage: HandoffStage, waited: boolean, resume: () => void): ToastMessage {
  const action = { label: "How to resume", onSelect: resume };
  switch (stage) {
    case "pickedUp":
      return { title: "The agent picked up your feedback.", tone: "success" };
    case "lost":
      return {
        title: "recense cannot reach its server.",
        description: "A pick-up may not show here. If no agent has it yet, hand it over with How to resume.",
        tone: "danger",
        action,
      };
    case "deadline":
      return { title: "No agent has picked this up yet.", description: "recense keeps it until one does.", action };
    case "sent":
      return waited
        ? { title: "Sent", description: "Waiting for the agent to pick this up." }
        : { title: "Sent", description: "No agent is waiting. recense keeps this until one picks it up.", action };
  }
}

export function SentNotice({
  reviewId,
  agent,
  returnFocus,
}: {
  reviewId: string;
  agent: SendAgent;
  returnFocus: RefObject<HTMLElement | null>;
}) {
  const entry = useHandoffNotice(reviewId);
  const [existingId] = useState(entry?.id);
  const { show } = useToast();
  const notice = useRef<{ stage: HandoffStage; toast: ReturnType<typeof show> }>(undefined);
  const [resume, setResume] = useState<string>();
  const announce = useCallback(
    (stage: HandoffStage, waited: boolean, mode: "show" | "replace") => {
      const message = handoffMessage(stage, waited, () =>
        setResume(stage === "sent" ? message.description : message.title),
      );
      if (mode === "show") notice.current = { stage, toast: show(message) };
      else if (notice.current) {
        notice.current.stage = stage;
        notice.current.toast.replace(message);
      }
    },
    [show],
  );
  useLayoutEffect(() => () => notice.current?.toast.close(), []);
  useEffect(() => {
    if (notice.current?.stage === "lost" && !entry?.lost) notice.current.toast.close();
  }, [entry]);
  if (!entry) return null;
  return (
    <>
      <HandoffTracker
        key={entry.id}
        reviewId={reviewId}
        agent={agent}
        entry={entry}
        existingId={existingId}
        announce={announce}
      />
      {resume && (
        <ResumeDialog
          reviewId={reviewId}
          agent={agent}
          reason={resume}
          open
          onOpenChange={(open) => !open && setResume(undefined)}
          returnFocus={returnFocus}
        />
      )}
    </>
  );
}

/**
 * The notice after a Send. "Picked up" means a review snapshot fetched after the Send shows a
 * `pickedUpAt` that is set and differs from the one at Send time, or a newer revision with no Send
 * pending (a Send is never set aside by a new revision, so nothing pending means its delivery was
 * confirmed, even when the agent's publish already cleared `pickedUpAt`). No clocks are compared.
 * Once shown, a pick-up stays shown.
 */
function HandoffTracker({
  reviewId,
  entry,
  agent,
  existingId,
  announce,
}: {
  reviewId: string;
  entry: HandoffNotice;
  agent: SendAgent;
  existingId?: number;
  announce: (stage: HandoffStage, waited: boolean, mode: "show" | "replace") => void;
}) {
  const client = useQueryClient();
  const { id, baseline, sentAt, lost } = entry;
  const pickedNow =
    (agent.pickedUpAt !== null && agent.pickedUpAt !== baseline.pickedUpAt) ||
    (agent.newestRevision > baseline.newestRevision && !agent.pendingSend);
  useEffect(() => {
    if (pickedNow) markHandoffNotice(reviewId, id, { pickedUp: true });
  }, [pickedNow, reviewId, id]);
  const pickedUp = entry.pickedUp || pickedNow;
  const deadline = sentAt + HANDOFF_WAIT_MS;
  const [fallback, setFallback] = useState(() => !baseline.waited || performance.now() >= deadline);
  useEffect(() => {
    if (pickedUp || fallback) return;
    const timer = window.setTimeout(() => setFallback(true), Math.max(0, deadline - performance.now()));
    return () => window.clearTimeout(timer);
  }, [pickedUp, fallback, deadline]);
  // A later successful review fetch (from any source) shows the server is reachable again.
  useEffect(() => {
    if (!lost) return;
    return client.getQueryCache().subscribe((event) => {
      const [name, queryReviewId] = event.query.queryKey;
      // A manual write (setQueryData, such as the accepted-Send update) is not a fetch: it proves nothing.
      if (
        name === "review" &&
        queryReviewId === reviewId &&
        event.type === "updated" &&
        event.action.type === "success" &&
        !event.action.manual
      )
        markHandoffNotice(reviewId, id, { lost: false });
    });
  }, [lost, client, reviewId, id]);
  useEffect(() => {
    if (pickedUp || !fallback) return;
    let live = true;
    // Asks once, in the background: the fallback text never waits on it. A reopened stream
    // refetches every query by itself; otherwise this refetches, and a failure or a stall says so.
    const ask = async () => {
      const current = getHandoffNotice(reviewId);
      if (!live || current?.id !== id || current.pickedUp || (current.asked && !current.lost)) return;
      const queryKey = ["review", reviewId];
      const before = client.getQueryState(queryKey);
      markHandoffNotice(reviewId, id, { asked: true });
      // The first ask can finish across visits. A retry belongs to this visit because the next can retry too.
      const stillPending = () => {
        const latest = getHandoffNotice(reviewId);
        return latest?.id === id && !latest.pickedUp && (live || !current.asked);
      };
      let reopened = false;
      try {
        reopened = await reconnectReviewEvents();
      } catch {
        reopened = false;
      }
      if (!stillPending()) return;
      if (reopened) {
        markHandoffNotice(reviewId, id, { lost: false });
        return;
      }
      // Join a refetch already running (the Send's own) instead of cancelling and restarting it.
      const options = { cancelRefetch: false };
      void client.invalidateQueries({ queryKey: ["inbox"] }, options).catch(() => undefined);
      let slow: number | undefined;
      let connectionLost = false;
      try {
        // Only the review decides "cannot reach": a slow inbox says nothing about the server.
        await Promise.race([
          client.invalidateQueries({ queryKey, refetchType: "all" }, { ...options, throwOnError: true }),
          new Promise<never>((_, reject) => {
            slow = window.setTimeout(() => reject(TOO_SLOW), HANDOFF_REFETCH_MS);
          }),
        ]);
      } catch (error) {
        // A network failure or a fetch still unfinished counts; an HTTP error means the server answered.
        connectionLost = isNetworkFailure(error);
      }
      window.clearTimeout(slow);
      if (!stillPending()) return;
      const after = client.getQueryState(queryKey);
      // Two fetches can finish in the same millisecond. Cancellation reverts the counts too.
      const dataAdvanced =
        after &&
        (after.dataUpdatedAt > (before?.dataUpdatedAt ?? 0) || after.dataUpdateCount > (before?.dataUpdateCount ?? 0));
      const serverErrorAdvanced =
        after &&
        !isNetworkFailure(after.error) &&
        (after.errorUpdatedAt > (before?.errorUpdatedAt ?? 0) ||
          after.errorUpdateCount > (before?.errorUpdateCount ?? 0));
      if (connectionLost || after?.fetchStatus === "paused") {
        markHandoffNotice(reviewId, id, { lost: true });
      } else if (dataAdvanced || serverErrorAdvanced) {
        markHandoffNotice(reviewId, id, { lost: false });
      } else if (!current.asked) {
        // A cancelled or removed query gave no answer. The next visit can make the first ask again.
        markHandoffNotice(reviewId, id, { asked: false });
      }
    };
    // A StrictMode cleanup or an immediate unmount can cancel the ask before it starts.
    queueMicrotask(() => void ask());
    return () => {
      live = false;
    };
  }, [pickedUp, fallback, client, reviewId, id]);

  const stage = pickedUp ? "pickedUp" : lost ? "lost" : fallback && baseline.waited ? "deadline" : "sent";
  // A Send already in the store on arrival may have advanced while this review was off screen.
  const [onArrival] = useState(existingId === id ? stage : null);
  useEffect(() => {
    const mode = takeHandoffStage(reviewId, id, stage);
    if (mode && stage !== onArrival) announce(stage, baseline.waited, mode);
  }, [reviewId, id, stage, onArrival, announce, baseline.waited]);
  return null;
}
