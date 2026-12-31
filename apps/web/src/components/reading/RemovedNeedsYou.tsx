import type { ThreadView } from "@recense/contract";
import { type RefObject, use, useEffect, useRef, useSyncExternalStore } from "react";
import { AnswerControls } from "../../api/use-answer-write.ts";
import { clearDraft, loadDraft, subscribeDrafts } from "../../lib/drafts.ts";
import { needsYouLabels } from "../../lib/needs-you.ts";
import { questionDrafts } from "../../lib/question-deck.ts";
import { useReadOnlyReview } from "../../lib/read-only-review.ts";
import { captureReadingPosition } from "../../lib/use-reading-position.ts";
import { EarlierAnswer, EarlierAnswers } from "../questions/EarlierAnswers.tsx";
import { Button } from "../ui/Button.tsx";

export function RemovedNeedsYou({
  reviewId,
  revision,
  thread,
  noteKey,
  returnFocus,
}: {
  reviewId: string;
  revision: number;
  thread?: ThreadView;
  noteKey?: string;
  returnFocus: RefObject<HTMLElement | null>;
}) {
  const readOnly = useReadOnlyReview();
  const entry = useRef<HTMLDivElement>(null);
  const takeFocus = use(AnswerControls).removedRowNote?.takeFocus;
  const note = useSyncExternalStore(subscribeDrafts, () => noteKey && loadDraft(noteKey));
  useEffect(() => {
    if (!noteKey || !entry.current || !takeFocus?.()) return;
    entry.current.scrollIntoView?.({ block: "center" });
    entry.current.focus({ preventScroll: true });
    captureReadingPosition();
  }, [noteKey, takeFocus]);
  const { draft, earlier } = questionDrafts(thread);
  const row = thread?.needsYou;
  return (
    <div
      ref={entry}
      tabIndex={-1}
      className="mt-3 space-y-2 border-t border-line-1 pt-3 wrap-anywhere [font:var(--type-body)]"
    >
      <div className="flex flex-wrap items-center gap-2">
        {row && <strong>{needsYouLabels[row.kind]}</strong>}
        <span className="rounded-md border border-dashed border-line-1 px-2 py-0.5 text-fg-2">No longer asked</span>
      </div>
      {row && <p className="m-0 whitespace-pre-wrap">{row.text}</p>}
      {draft && thread?.target.kind === "question" && (
        <EarlierAnswer
          key={draft.id}
          location={{ reviewId, revision, threadId: thread.id, target: thread.target }}
          comment={draft}
          rowKind={row?.kind}
          returnFocus={returnFocus}
        />
      )}
      <EarlierAnswers {...{ reviewId, revision, thread, earlier, returnFocus }} />
      {!readOnly && noteKey && (
        <>
          <p className="m-0 whitespace-pre-wrap">{note}</p>
          <Button
            size="lg"
            variant="ghost"
            onClick={() => {
              clearDraft(noteKey);
              returnFocus.current?.focus({ preventScroll: true });
            }}
          >
            Discard
          </Button>
        </>
      )}
    </div>
  );
}
