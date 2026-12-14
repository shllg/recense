import type { NeedsYouKind } from "@recense/contract";
import { plural } from "./count.ts";

export const needsYouLabels: Record<NeedsYouKind, string> = {
  decide: "Decide",
  accept: "Accept",
  "confirm-drift": "Confirm drift",
  answer: "Answer",
};

export function decisionCountText(count: number): string {
  return count === 0 ? "Nothing needs a decision" : `${count} ${plural(count, "decision")}`;
}

export function needsYouStatus(list: readonly unknown[] | undefined): string | undefined {
  if (list === undefined) return undefined;
  const status = decisionCountText(list.length);
  return list.length === 0 ? `${status}. Approve on the proof.` : status;
}
