import {
  isPlainAccept,
  NEEDS_YOU_PATH,
  type NeedsYouKind,
  type QuestionTarget,
  type RenderedWriteup,
  type RevisionView,
} from "@recense/contract";
import { isUnsentComment } from "./comments.ts";
import { plural } from "./count.ts";

type NeedsYouList = Readonly<RenderedWriteup["needsYou"]>;

export const needsYouLabels: Record<NeedsYouKind, string> = {
  decide: "Decide",
  accept: "Accept",
  "confirm-drift": "Confirm drift",
  answer: "Answer",
};

export function decisionCountText(count: number): string {
  return count === 0 ? "Nothing needs a decision" : `${count} ${plural(count, "decision")}`;
}

export function needsYouTarget(questionId: string): QuestionTarget {
  return { kind: "question", path: NEEDS_YOU_PATH, questionId };
}

export function needsYouCounts(list: NeedsYouList) {
  let total = 0;
  let answered = 0;
  for (const { question } of list ?? []) {
    if (!question) continue;
    total++;
    if (!question.open) answered++;
  }
  return { total, answered, open: total - answered };
}

export function needsYouHeading(list: NeedsYouList) {
  const { total, answered } = needsYouCounts(list);
  return total ? `Needs you · ${answered} of ${total} answered` : "Needs you";
}

export function needsYouStatus(list: NeedsYouList): string | undefined {
  if (list === undefined) return undefined;
  if (!list.length) return `${decisionCountText(0)}. Approve on the proof.`;
  const { total, answered } = needsYouCounts(list);
  if (!answered) return decisionCountText(total || list.length);
  return answered === total ? `All ${total} answered` : `${answered} of ${total} answered`;
}

export function splitApprovalFeedback(
  view: Pick<RevisionView, "seq" | "writeup" | "threads"> | undefined,
  newestRevision: number,
) {
  // Several drafts can share a row. The cache needs every comment id, the dialog counts rows.
  const accepts = new Set<string>();
  const acceptedRows = new Set<string>();
  let rowBlockers = 0;
  let otherBlockers = 0;
  const rows = view?.seq === newestRevision ? view.writeup.needsYou : undefined;
  for (const { target, needsYou, questionChanged, comments } of view?.threads ?? []) {
    const rowId =
      needsYou && target.kind === "question" && target.path === NEEDS_YOU_PATH ? target.questionId : undefined;
    const current = rowId && !questionChanged && rows?.find((row) => row.question?.id === rowId);
    // Only the newest answer has a change flag. Older option drafts may be stale.
    const drafts = comments.filter(isUnsentComment);
    for (const comment of drafts) {
      if (!rowId) otherBlockers++;
      else if (
        current &&
        current.kind !== "answer" &&
        (!current.options || drafts.length === 1) &&
        isPlainAccept(comment, current.options)
      ) {
        accepts.add(comment.id);
        acceptedRows.add(rowId);
      } else rowBlockers++;
    }
  }
  return { accepts, acceptedRows: acceptedRows.size, rowBlockers, otherBlockers };
}
