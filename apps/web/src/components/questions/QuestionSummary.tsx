import type { ReviewView, RevisionView } from "@recense/contract";
import { Send } from "lucide-react";
import { type RefObject, useId, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { mutationMessage } from "../../api/mutations.ts";
import { clearDraft, hasDraft, listDrafts, loadDraft, subscribeDrafts } from "../../lib/drafts.ts";
import { firstUnsavedNote, type questionDeck } from "../../lib/question-deck.ts";
import { answerText, sendLabel, unsentFeedback } from "../../lib/questions.ts";
import { useReviewSend } from "../../lib/use-review-send.ts";
import { CommentHtml } from "../reading/BlockView.tsx";
import { ChangedMarker } from "../status/ChangedMarker.tsx";
import { OutcomeBadge } from "../status/OutcomeBadge.tsx";
import { Button } from "../ui/Button.tsx";
import { EarlierAnswers } from "./EarlierAnswers.tsx";
import { FollowAll, FollowPicks, PickSummary } from "./FollowPicks.tsx";
import { QuestionChanged } from "./PickReasons.tsx";

type SummaryProps = ReturnType<typeof questionDeck> & {
  revision: RevisionView;
  review: ReviewView;
  ready: number;
  fullScreen: boolean;
  requested?: { id: string; key?: string };
  olderId: string;
  onShowDrafts: () => void;
  move: (index: number, noteKey?: string) => void;
};

function NoLongerAsked() {
  return (
    <span className="inline-block rounded-md border border-dashed border-line-1 px-2 py-0.5 text-fg-2">
      No longer asked
    </span>
  );
}

function SummarySend({
  review,
  revision,
  ready,
  deck,
  removed,
  move,
  olderId,
  onShowDrafts,
  heading,
}: SummaryProps & { heading: RefObject<HTMLHeadingElement | null> }) {
  const { answers, total: unsentCount } = unsentFeedback(revision.threads);
  const send = useReviewSend({
    reviewId: review.id,
    revision: revision.seq,
    newestRevision: ready,
    unsentCount,
    surface: "summary",
    agent: review,
    retired: review.state === "settled",
  });
  const { retryFeedback } = send;
  const reason = send.olderReason && !retryFeedback ? undefined : send.sendReason;
  const showDrafts = !!send.unsavedReason && reason === send.unsavedReason;
  const note = showDrafts ? firstUnsavedNote(deck, listDrafts(review.id)) : undefined;
  const id = useId();
  const hidden = !deck.length && !removed.length && !unsentCount && !showDrafts && !retryFeedback;
  const hadFocus = useRef(false);
  useLayoutEffect(() => {
    if (unsentCount > 0 || send.pickCount) return;
    if (hadFocus.current && document.activeElement === document.body) heading.current?.focus({ preventScroll: true });
    hadFocus.current = false;
  }, [unsentCount, send.pickCount, heading]);
  const error = send.mutation.error && <p role="alert">{mutationMessage(send.mutation.error)}</p>;
  if (hidden) return error;
  return (
    <div className="space-y-2">
      <Button
        size="lg"
        variant="send"
        fullWidth
        className="h-auto min-h-(--touch-min) whitespace-normal"
        icon={Send}
        disabled={send.disabled || !!reason}
        loading={send.sending}
        aria-describedby={reason ? id : send.olderReason ? olderId : undefined}
        onClick={(event) => {
          // Disabling Send can blur it even when skipped questions keep it on screen.
          hadFocus.current = document.activeElement === event.currentTarget;
          void send.submit("go");
        }}
      >
        {sendLabel(unsentCount, answers, send.pickCount, "Send answers")}
      </Button>
      {reason && (
        <div className="flex items-center gap-2 text-fg-3">
          <p id={id} className="min-w-0 flex-1 wrap-anywhere">
            {reason} {note && <bdi>{note.prompt}</bdi>}
          </p>
          {retryFeedback && (
            <Button size="lg" variant="ghost" aria-describedby={id} onClick={retryFeedback}>
              Retry
            </Button>
          )}
          {showDrafts && (
            <Button
              size="lg"
              variant="ghost"
              aria-describedby={id}
              onClick={() => {
                if (note) move(note.index, note.key);
                else onShowDrafts();
              }}
            >
              Show
            </Button>
          )}
        </div>
      )}
      {unsentCount > answers && (!showDrafts || note) && (
        <Button size="lg" variant="ghost" aria-label={note ? "Show unsent comments" : undefined} onClick={onShowDrafts}>
          Show
        </Button>
      )}
      {error}
    </div>
  );
}

export function QuestionSummary(props: SummaryProps) {
  const { deck, removed, answered, revision, fullScreen, move } = props;
  const focus = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const dropped = useRef<HTMLDivElement>(null);
  const requested = props.requested?.id;
  const noteKey = revision.questionSet?.questions.some((q) => q.id === requested) ? undefined : props.requested?.key;
  const text = useSyncExternalStore(subscribeDrafts, () =>
    noteKey && hasDraft(noteKey) ? loadDraft(noteKey) : undefined,
  );
  const note = noteKey && text !== undefined && (
    <div ref={dropped} tabIndex={-1} className="space-y-2 outline-none">
      <p role="status">This question is no longer asked.</p>
      <p className="whitespace-pre-wrap">{text}</p>
      <Button
        size="lg"
        variant="ghost"
        onClick={() => {
          clearDraft(noteKey);
          focus.current?.focus({ preventScroll: true });
        }}
      >
        Discard
      </Button>
    </div>
  );
  useLayoutEffect(() => {
    if (!document.activeElement?.closest('[role="tablist"]')) {
      if (dropped.current) dropped.current.focus();
      else focus.current?.focus({ preventScroll: true });
    }
  }, []);
  const later = deck.filter((card) => !card.draft).length;
  const location = { reviewId: props.review.id, revision: revision.seq, returnFocus: focus };
  return (
    <section
      ref={focus}
      aria-label="Question summary"
      tabIndex={-1}
      className="min-h-0 space-y-4 overflow-auto p-4 wrap-anywhere outline-none"
    >
      {deck.length || removed.length ? (
        <>
          <h2 ref={heading} tabIndex={-1} className="outline-none [font:var(--type-h2)]">
            {deck.length - later + removed.length} answered · {later} for later
          </h2>
          <FollowAll />
          <ol>
            {deck.map(({ question, draft, thread, earlier }, i) => (
              <li key={question.id} className="border-b border-line-1">
                <Button
                  variant="ghost"
                  fullWidth
                  className="h-auto min-h-11 flex-col items-start gap-1 py-2 text-start whitespace-normal"
                  onClick={() => move(i)}
                >
                  <span className="font-medium text-fg-1">{question.prompt}</span>
                  <QuestionChanged question={question} thread={thread} draft={draft} revision={revision.seq} />
                  <span className="text-fg-2">{draft ? answerText(draft) : <PickSummary question={question} />}</span>
                </Button>
                <FollowPicks question={question} />
                <EarlierAnswers {...location} thread={thread} earlier={earlier} />
              </li>
            ))}
            {removed.map(({ id, draft, thread, earlier }) => (
              <li key={id} className="space-y-1 border-b border-line-1 px-3 py-2">
                <h3 className="font-medium">{id}</h3>
                <NoLongerAsked />
                <p className="whitespace-pre-wrap text-fg-2">{answerText(draft)}</p>
                <EarlierAnswers {...location} thread={thread} earlier={earlier} />
                {id === requested && note}
              </li>
            ))}
          </ol>
        </>
      ) : (
        <h2 ref={heading} tabIndex={-1} className="text-fg-3 outline-none">
          No open questions.
        </h2>
      )}
      {note && !removed.some((row) => row.id === requested) && (
        <div className="space-y-2">
          <h3>{requested}</h3>
          <NoLongerAsked />
          {note}
        </div>
      )}
      {fullScreen && <SummarySend {...props} heading={heading} />}
      {/* Comments also leads to the item's More menu when the full-screen Ask has no header. */}
      {fullScreen && (
        <Button size="lg" variant="ghost" onClick={props.onShowDrafts}>
          Open comments
        </Button>
      )}
      {!!answered.length && (
        <details>
          <summary className="cursor-pointer py-2 font-semibold any-pointer-coarse:py-2.5">
            Answered ({answered.length})
          </summary>
          <ol className="space-y-3">
            {answered.map(({ id, question, changed, answer, replies }) => (
              <li key={id} className="space-y-2 border-b border-line-1 py-2">
                <h3 className="[font:var(--type-h3)]">{question?.prompt ?? id}</h3>
                {!question && <NoLongerAsked />}
                {changed && <ChangedMarker revision={revision.seq} label="Question changed" />}
                <p className="whitespace-pre-wrap">{answerText(answer)}</p>
                {replies.map((reply) => (
                  <div key={reply.id} className="em-card p-3">
                    <div className="flex items-center gap-2 text-fg-3">
                      Agent {reply.outcome && <OutcomeBadge outcome={reply.outcome} />}
                    </div>
                    {typeof reply.html === "string" ? <CommentHtml html={reply.html} /> : <p>{reply.body}</p>}
                  </div>
                ))}
              </li>
            ))}
          </ol>
        </details>
      )}
    </section>
  );
}
