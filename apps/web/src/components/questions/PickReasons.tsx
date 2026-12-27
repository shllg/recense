import { ChevronDown, ChevronUp } from "lucide-react";
import { type RefObject, use, useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import { useTakePicks } from "../../api/use-answer-write.ts";
import { contributorKey } from "../../lib/contributors.ts";
import { plural } from "../../lib/count.ts";
import type { QuestionCardData } from "../../lib/question-deck.ts";
import { currentPick, pickTally } from "../../lib/question-picks.ts";
import { followedLabel, pickLabels } from "../../lib/questions.ts";
import { QuestionPicks } from "../../lib/use-question-picks.ts";
import { CommentHtml } from "../reading/BlockView.tsx";
import { ChangedMarker } from "../status/ChangedMarker.tsx";
import { ContributorByline } from "../threads/ContributorByline.tsx";
import { Button } from "../ui/Button.tsx";

export function QuestionChanged({
  question,
  thread,
  draft,
  revision,
}: Pick<QuestionCardData, "question" | "thread" | "draft"> & { revision: number }) {
  const rows = use(QuestionPicks)?.groups.get(question.id);
  const changedPick = !draft && question.open && rows?.some((row) => row.questionChanged);
  if (!thread?.questionChanged && !changedPick) return null;
  return <ChangedMarker revision={revision} label="Question changed" />;
}

function Tally({ total, majority, groups }: ReturnType<typeof pickTally>) {
  if (!total) return null;
  if (majority)
    return (
      <span>
        {majority.count} of {total} {total === 1 ? "recommends" : "recommend"} <bdi>{majority.labels}</bdi>
      </span>
    );
  return (
    <span>
      Picks differ: <bdi>{groups.map(({ count, labels }) => `${count} ${labels}`).join(", ")}</bdi>
    </span>
  );
}

export function PickReasons({
  reviewId,
  revision,
  questionId,
  returnFocus,
}: {
  reviewId: string;
  revision: number;
  questionId: string;
  returnFocus?: RefObject<HTMLElement | null>;
}) {
  const picks = use(QuestionPicks);
  const rows = picks?.groups.get(questionId);
  const id = useId();
  const disclosure = useRef<HTMLButtonElement>(null);
  const hadFocus = useRef(false);
  const attach = useCallback((button: HTMLButtonElement | null) => {
    disclosure.current = button;
    if (!button) return;
    return () => {
      hadFocus.current = document.activeElement === button;
      disclosure.current = null;
    };
  }, []);
  // Capture focus before removal, then restore it only if this card survived the refresh.
  const hasRows = !!rows;
  useLayoutEffect(() => {
    if (!hasRows && hadFocus.current && document.activeElement === document.body)
      returnFocus?.current?.focus({ preventScroll: true });
    hadFocus.current = false;
  }, [hasRows, returnFocus]);
  const [open, setOpen] = useState(false);
  const { take, locked, pending, taken, error } = useTakePicks(reviewId, revision);
  const result = error ? (
    <p role="alert">{error}</p>
  ) : taken !== undefined ? (
    <p role="status">
      Saved {taken} answer {plural(taken, "draft")}.
    </p>
  ) : null;
  if (!picks || !rows) return result;
  return (
    <div className="space-y-2 text-fg-2">
      <div className="flex flex-wrap items-center gap-x-2 [font:var(--type-ui)]">
        <Tally {...pickTally(rows)} />
        <Button
          ref={attach}
          className="min-h-(--touch-min)"
          variant="ghost"
          iconRight={open ? ChevronUp : ChevronDown}
          aria-expanded={open}
          aria-controls={id}
          // No key of its own: the card's keys keep working while focus rests here, as after Take.
          data-question-key=""
          onClick={() => setOpen(!open)}
        >
          Reasons
        </Button>
        {/* Beside Reasons, where Take leaves focus: under a long list it would be out of view. */}
        {result}
      </div>
      <ul id={id} hidden={!open} className="space-y-2">
        {open &&
          rows.map((row) => (
            <li key={row.id} className="em-card space-y-2 p-3" data-contributor-only="">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <ContributorByline contributor={row.contributor} />
                {row.createdOn < revision && <span>Picked on revision {row.createdOn}</span>}
                {row.questionChanged && <ChangedMarker revision={revision} label="Question changed" />}
                {row.followed && <span>{followedLabel(row)}</span>}
              </div>
              <bdi className="block font-medium text-fg-1">{pickLabels(row)}</bdi>
              {typeof row.html === "string" ? (
                <CommentHtml html={row.html} />
              ) : (
                <p className="em-comment__body">{row.body}</p>
              )}
              {currentPick(row) && picks.take.has(contributorKey(row.contributor)) && (
                <Button
                  size="lg"
                  className="h-auto min-h-(--touch-min) max-w-full py-1 whitespace-normal"
                  disabled={locked || pending}
                  aria-label={`Take ${row.contributor.label}'s picks`}
                  onClick={() => {
                    // Scrolls only when Reasons, and the result beside it, is out of view.
                    disclosure.current?.focus();
                    const ids = picks.take.get(contributorKey(row.contributor));
                    if (ids) void take(row.contributor, ids);
                  }}
                >
                  <span>
                    Take <bdi>{row.contributor.label}</bdi>'s picks
                  </span>
                </Button>
              )}
            </li>
          ))}
      </ul>
    </div>
  );
}
