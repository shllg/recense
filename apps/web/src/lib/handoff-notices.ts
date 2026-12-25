import { useSyncExternalStore } from "react";

/** What the review showed at the moment the reader pressed Send. */
export interface SendBaseline {
  readonly waited: boolean;
  readonly pickedUpAt: string | null;
  readonly newestRevision: number;
}

export type HandoffStage = "sent" | "deadline" | "lost" | "pickedUp";

export interface HandoffNotice {
  readonly id: number;
  readonly baseline: SendBaseline;
  readonly sentAt: number;
  readonly pickedUp: boolean;
  readonly stages: readonly HandoffStage[];
  readonly asked: boolean;
  readonly lost: boolean;
}

const notices = new Map<string, HandoffNotice>();
const listeners = new Set<() => void>();
let nextId = 0;

function notify() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getHandoffNotice(reviewId: string) {
  return notices.get(reviewId);
}

export function useHandoffNotice(reviewId: string) {
  return useSyncExternalStore(subscribe, () => getHandoffNotice(reviewId));
}

export function openHandoffNotice(reviewId: string, baseline: SendBaseline) {
  notices.set(reviewId, {
    id: ++nextId,
    baseline,
    sentAt: performance.now(),
    pickedUp: false,
    stages: [],
    asked: false,
    lost: false,
  });
  notify();
}

export function markHandoffNotice(
  reviewId: string,
  id: number,
  patch: { pickedUp?: true; asked?: boolean; lost?: boolean },
) {
  const entry = notices.get(reviewId);
  if (entry?.id !== id) return;
  const pickedUp = patch.pickedUp ?? entry.pickedUp;
  const asked = patch.asked ?? entry.asked;
  const lost = patch.lost ?? entry.lost;
  if (pickedUp === entry.pickedUp && asked === entry.asked && lost === entry.lost) return;
  notices.set(reviewId, { ...entry, pickedUp, asked, lost });
  notify();
}

/** Consume each stage once, even when it was first observed on a return to the review. */
export function takeHandoffStage(reviewId: string, id: number, stage: HandoffStage) {
  const entry = notices.get(reviewId);
  if (entry?.id !== id || entry.stages.includes(stage)) return;
  // Recovery from a lost connection must not replay the earlier fallback.
  if (entry.stages.includes("lost") && stage !== "pickedUp") return;
  notices.set(reviewId, { ...entry, stages: [...entry.stages, stage] });
  notify();
  // There is one follow-up to Sent. A later result can correct it while it is visible.
  return entry.stages.some((previous) => previous !== "sent") ? "replace" : "show";
}

export function resetHandoffNoticesForTests() {
  notices.clear();
  notify();
}
