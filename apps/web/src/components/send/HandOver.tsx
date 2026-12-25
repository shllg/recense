import { notifyManager, type QueryCacheNotifyEvent, useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  type ReactNode,
  type RefObject,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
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
        <Button
          data-autofocus
          className="[@media(pointer:coarse)]:h-10 [@media(pointer:coarse)]:min-w-10"
          onClick={() => onOpenChange(false)}
        >
          Close
        </Button>
      }
    >
      <div className="mt-3">
        <ResumeCommand
          reviewId={reviewId}
          buttonClassName="[@media(pointer:coarse)]:h-10 [@media(pointer:coarse)]:min-w-10"
        />
      </div>
    </Dialog>
  );
}

export function HandOverNote({ text, commandFor }: { text: string; commandFor?: string }) {
  return (
    <div>
      <p className="m-0 text-fg-3 [font:var(--type-meta)]">{text}</p>
      {commandFor && <ResumeCommand reviewId={commandFor} compact />}
    </div>
  );
}

const lostText = "recense cannot reach its server.";
const deadlineText = "No agent has picked this up yet.";
const idleText = "No agent is waiting. recense keeps this until one picks it up.";
const resumeText = { lost: lostText, deadline: deadlineText, sent: idleText, pickedUp: undefined };

function handoffMessage(stage: HandoffStage, waited: boolean, resume?: () => void): ToastMessage {
  const action = resume && { label: "How to resume", onSelect: resume };
  switch (stage) {
    case "pickedUp":
      return { title: "The agent picked up your feedback.", tone: "success" };
    case "lost":
      return {
        title: lostText,
        description: action
          ? "A pick-up may not show here. If no agent has it yet, hand it over with How to resume."
          : "A pick-up may not show here.",
        tone: "danger",
        action,
      };
    case "deadline":
      return { title: deadlineText, description: "recense keeps it until one does.", action };
    case "sent":
      return { title: "Sent", description: waited ? "Waiting for the agent to pick this up." : idleText, action };
  }
}

/**
 * The notice after a Send. "Picked up" means a review snapshot fetched after the Send shows a
 * `pickedUpAt` that is set and differs from the one at Send time, or a newer revision with no Send
 * pending (a Send is never set aside by a new revision, so nothing pending means its delivery was
 * confirmed, even when the agent's publish already cleared `pickedUpAt`). No clocks are compared.
 * Once shown, a pick-up stays shown.
 */
function useHandoffStage(entry: HandoffNotice | undefined, agent: SendAgent): HandoffStage | undefined {
  const baseline = entry?.baseline;
  const pickedUp =
    entry?.pickedUp ||
    (baseline &&
      ((agent.pickedUpAt !== null && agent.pickedUpAt !== baseline.pickedUpAt) ||
        (agent.newestRevision > baseline.newestRevision && !agent.pendingSend)));
  const id = entry?.id;
  const deadline = entry && baseline?.waited ? entry.sentAt + HANDOFF_WAIT_MS : undefined;
  const [elapsed, setElapsed] = useState(() =>
    deadline !== undefined && performance.now() >= deadline ? id : undefined,
  );
  useEffect(() => {
    if (pickedUp || deadline === undefined || elapsed === id) return;
    const timer = window.setTimeout(() => setElapsed(id), Math.max(0, deadline - performance.now()));
    return () => window.clearTimeout(timer);
  }, [pickedUp, elapsed, id, deadline]);
  if (!entry) return;
  return pickedUp ? "pickedUp" : entry.lost ? "lost" : elapsed === id ? "deadline" : "sent";
}

// Manual cache writes such as an approval tell us nothing about the server's latest review.
function isReviewFetch(event: QueryCacheNotifyEvent, reviewId: string) {
  const key = event.query.queryKey;
  return (
    event.type === "updated" &&
    event.action.type === "success" &&
    !event.action.manual &&
    key.length === 2 &&
    key[0] === "review" &&
    key[1] === reviewId
  );
}

const FetchedSinceArrival = createContext(true);

// A manual write and the fetch can share a timestamp. Record the fetch immediately,
// but notify React in the same batch as useQuery so the manual data can't end the visit's quiet window.
function createFirstReviewFetch() {
  let fetchedAt: number | undefined;
  let notify: (() => void) | undefined;
  return {
    snapshot: () => fetchedAt,
    subscribe(listener: () => void) {
      notify = listener;
      return () => {
        notify = undefined;
      };
    },
    record(updatedAt: number) {
      fetchedAt ??= updatedAt;
      notifyManager.schedule(() => notify?.());
    },
  };
}

export function ReviewArrival({
  reviewId,
  dataUpdatedAt,
  children,
}: {
  reviewId: string;
  dataUpdatedAt: number;
  children: ReactNode;
}) {
  const client = useQueryClient();
  const [firstFetch] = useState(createFirstReviewFetch);
  useLayoutEffect(() => {
    const unsubscribe = client.getQueryCache().subscribe((event) => {
      if (!isReviewFetch(event, reviewId)) return;
      unsubscribe();
      firstFetch.record(event.query.state.dataUpdatedAt);
    });
    return unsubscribe;
  }, [client, reviewId, firstFetch]);
  // The cache can notify us before the route renders the fetched review.
  const firstFetchAt = useSyncExternalStore(firstFetch.subscribe, firstFetch.snapshot);
  const fetched = firstFetchAt !== undefined && dataUpdatedAt >= firstFetchAt;
  return <FetchedSinceArrival value={fetched}>{children}</FetchedSinceArrival>;
}

interface HandOverProps {
  reviewId: string;
  agent: SendAgent;
  returnFocus: RefObject<HTMLElement | null>;
  approved?: boolean;
}

export function SentNotice(props: HandOverProps) {
  return useHandOver(props).notice;
}

export function useHandOver({
  reviewId,
  agent,
  returnFocus,
  barFocus,
  lifecycle,
  approved = false,
}: HandOverProps & {
  barFocus?: RefObject<HTMLElement | null>;
  lifecycle?: { state: string; snoozed: boolean };
}) {
  const entry = useHandoffNotice(reviewId);
  const stage = useHandoffStage(entry, agent);
  const pending = stage === "pickedUp" ? undefined : entry?.id;
  const showNote = showsHandOver({
    approved: approved && pending === undefined,
    retired: lifecycle?.state === "settled",
    releasedAt: agent.releasedAt,
  });
  const canResume = showNote && (!agent.agentWaiting || stage === "deadline" || stage === "lost");
  const reason = stage && canResume ? resumeText[stage] : undefined;

  const [resume, setResume] = useState<{ from: "bar" | "toast"; origin?: MenuOrigin; pending?: number }>();
  const openResume = (origin?: MenuOrigin) => setResume({ from: "bar", origin, pending });
  const fromToast = useCallback(() => setResume({ from: "toast", pending }), [pending]);
  // The menu can finish closing after a layout change. A pick-up also retires
  // an open warning, even if a new hand-over would still be available.
  if (resume && (!canResume || (resume.from === "bar" && !barFocus) || resume.pending !== pending))
    setResume(undefined);

  useHandoffToast(reviewId, entry, stage, canResume && pending !== undefined ? fromToast : undefined);
  const notice = (
    <>
      {entry && stage && <HandoffTracker key={entry.id} reviewId={reviewId} entry={entry} stage={stage} />}
      <ResumeDialog
        reviewId={reviewId}
        agent={agent}
        lifecycle={lifecycle}
        reason={reason}
        open={!!resume}
        origin={resume?.origin}
        onOpenChange={(open) => !open && setResume(undefined)}
        returnFocus={resume?.from === "bar" ? barFocus : returnFocus}
      />
    </>
  );
  return { showNote, canResume, openResume, text: reason ?? handOverText(agent, lifecycle), notice };
}

function useHandoffToast(reviewId: string, entry?: HandoffNotice, stage?: HandoffStage, resume?: () => void) {
  const id = entry?.id;
  const waited = entry?.baseline.waited ?? false;
  const { show } = useToast();
  const notice = useRef<{ stage: HandoffStage; resume?: () => void; toast: ReturnType<typeof show> }>(undefined);
  const fetched = use(FetchedSinceArrival);
  const arriving = useRef(id === undefined ? undefined : { id, stage });
  useLayoutEffect(() => () => notice.current?.toast.close(), []);
  useEffect(() => {
    if (id === undefined || !stage) return;
    const mode = takeHandoffStage(reviewId, id, stage);
    const current = notice.current;
    // Silence the stage already reached and a pick-up revealed by the first
    // successful fetch. A deadline or connection loss can still happen here.
    const silent = arriving.current?.id === id && (stage === arriving.current.stage || stage === "pickedUp");
    if (fetched) arriving.current = undefined;
    if (silent) {
      current?.toast.close();
      return;
    }
    if (!mode) {
      if (current?.stage === "lost" && stage !== "lost") current.toast.close();
      // Waiting status can change the action while Sent is still visible.
      if (current?.stage !== stage || current.resume === resume) return;
    }
    const message = handoffMessage(stage, waited, resume);
    if (mode !== "show" && current?.toast.replace(message)) {
      notice.current = { stage, resume, toast: current.toast };
    } else if (mode) {
      // Only a new stage can open a toast after the previous one closed.
      notice.current = { stage, resume, toast: show(message) };
    }
  }, [reviewId, id, waited, stage, fetched, resume, show]);
}

function HandoffTracker({ reviewId, entry, stage }: { reviewId: string; entry: HandoffNotice; stage: HandoffStage }) {
  const client = useQueryClient();
  const { id, baseline, lost } = entry;
  const pickedUp = stage === "pickedUp";
  const fallback = !baseline.waited || stage === "deadline" || lost;
  useEffect(() => {
    if (pickedUp) markHandoffNotice(reviewId, id, { pickedUp: true });
  }, [pickedUp, reviewId, id]);
  // A later successful review fetch (from any source) shows the server is reachable again.
  useEffect(() => {
    if (!lost) return;
    return client.getQueryCache().subscribe((event) => {
      if (isReviewFetch(event, reviewId)) markHandoffNotice(reviewId, id, { lost: false });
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

  return null;
}
