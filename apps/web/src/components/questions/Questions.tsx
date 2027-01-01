import type { ReviewView, RevisionView } from "@recense/contract";
import { type ReactNode, useId, useLayoutEffect, useMemo, useState } from "react";
import { questionDeck } from "../../lib/question-deck.ts";
import { answerTarget, draftAnswer } from "../../lib/questions.ts";
import { loadReadingPosition, readingPositionKey, saveReadingPosition } from "../../lib/reading-position.ts";
import { olderRevisionReason } from "../../lib/use-review-send.ts";
import { RevisionReady } from "../review/ReviewHeader.tsx";
import { QuestionCard } from "./QuestionCard.tsx";
import { QuestionSummary } from "./QuestionSummary.tsx";
import "./questions.css";

export default function Questions({
  review,
  revision,
  phone,
  ready,
  close,
  selection,
  onResumed,
  visible,
  onShowDrafts,
  onRevisionChange,
}: {
  review: ReviewView;
  revision: RevisionView;
  phone: boolean;
  ready: number;
  close: ReactNode;
  selection?: { id: string; key?: string };
  onResumed?: () => void;
  visible: boolean;
  onShowDrafts: () => void;
  onRevisionChange: (seq: number) => void;
}) {
  const [initial] = useState(selection);
  const set = revision.questionSet;
  const positionKey = readingPositionKey(review.id, "questions");
  const summaryAnchor = `questions:summary:${revision.seq}`;
  const [current, setCurrent] = useState<{ id?: string | null; noteKey?: string; requested?: string }>(() => {
    if (initial) {
      if (!set?.questions.some((q) => q.id === initial.id)) return { id: null };
      return { id: initial.id, noteKey: initial.key, requested: initial.id };
    }
    const stored = loadReadingPosition(positionKey)?.id;
    if (stored === summaryAnchor) return { id: null };
    if (stored?.startsWith("question:")) {
      const id = stored.slice("question:".length);
      const question = set?.questions.find((q) => q.id === id);
      if (!question || question.open) return { id: question?.id };
      // Drafts already have a card. Only reopen an answer the deck would skip.
      const thread = revision.threads.findLast((t) => !t.needsYou && answerTarget(t)?.questionId === id);
      return { id, requested: draftAnswer(thread) ? undefined : id };
    }
    return {};
  });
  // Keep a reopened answer through tab switches, only until the reader moves on.
  const { requested } = current;
  const model = useMemo(() => questionDeck(set, revision.threads, requested), [set, revision.threads, requested]);
  const { deck } = model;
  const position =
    current.id === null
      ? deck.length
      : Math.max(
          0,
          deck.findIndex((c) => c.question.id === current.id),
        );
  const card = deck[position];
  const id = card?.question.id ?? null;
  if (current.id !== id) setCurrent({ id });
  useLayoutEffect(() => {
    if (selection) onResumed?.();
  }, [selection, onResumed]);
  const hasSummary = deck.length > 0 || model.removed.length > 0;
  useLayoutEffect(() => {
    const anchor = id !== null ? `question:${id}` : hasSummary ? summaryAnchor : undefined;
    saveReadingPosition(positionKey, anchor ? { id: anchor, fraction: 0 } : null);
  }, [positionKey, id, hasSummary, summaryAnchor]);
  const move = (index: number, noteKey?: string) => setCurrent({ id: deck[index]?.question.id ?? null, noteKey });
  const olderId = useId();
  return (
    <div className="em-questions">
      {close && (
        <RevisionReady seq={revision.seq} ready={ready} onRevisionChange={onRevisionChange}>
          {!card && (
            <span className="block" id={olderId}>
              {olderRevisionReason(revision.seq, ready)}
            </span>
          )}
        </RevisionReady>
      )}
      {(close || card) && (
        <header className="em-questions-head">
          <div className="flex items-center gap-2">
            {close && (
              <>
                {close}
                <span className="min-w-0 flex-1 truncate font-semibold">{review.title.trim() || "Open questions"}</span>
              </>
            )}
            {card && (
              <span className="ml-auto text-fg-2 tabular-nums">
                <span aria-hidden="true">
                  {position + 1} / {deck.length}
                </span>
                <span className="sr-only">
                  Question {position + 1} of {deck.length}
                </span>
              </span>
            )}
          </div>
          {card && (
            <progress className="w-full" aria-label="Question position" value={position + 1} max={deck.length} />
          )}
        </header>
      )}
      {card && set ? (
        <QuestionCard
          key={card.question.id}
          card={card}
          reviewId={review.id}
          revision={revision.seq}
          path={set.path}
          intro={position === 0 ? set.intro : undefined}
          position={position}
          total={deck.length}
          phone={phone}
          visible={visible}
          resumeNote={current.noteKey}
          move={move}
        />
      ) : (
        <QuestionSummary
          {...model}
          {...{ revision, review, ready, move, olderId, onShowDrafts }}
          fullScreen={!!close}
          requested={initial}
        />
      )}
    </div>
  );
}
