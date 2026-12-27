import { use } from "react";
import { useAnswerLocked } from "../../api/use-answer-write.ts";
import type { QuestionView } from "../../lib/question-deck.ts";
import { QuestionPicks } from "../../lib/use-question-picks.ts";
import { Button } from "../ui/Button.tsx";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";

export function FollowAll() {
  const picks = use(QuestionPicks);
  const locked = useAnswerLocked();
  if (!picks?.offers.size) return null;
  const all = picks.following.size === picks.offers.size;
  return (
    <Button size="lg" className="min-h-(--touch-min)" disabled={locked} onClick={() => picks.followAll(!all)}>
      {all ? "Leave open" : "Follow agent picks"}
    </Button>
  );
}

export function PickSummary({ question }: { question: QuestionView }) {
  const summary = use(QuestionPicks)?.summaries.get(question.id);
  if (!summary) return "Later";
  if (summary.decision)
    return (
      <>
        You followed <bdi>{summary.decision}</bdi>
        {summary.labels && (
          <>
            . Agents now pick <bdi>{summary.labels}</bdi>
          </>
        )}
        {summary.differ && ". Newer picks differ"}
      </>
    );
  if (!summary.labels) return "Picks differ";
  return (
    <>
      Agents pick <bdi>{summary.labels}</bdi>
    </>
  );
}

export function FollowPicks({ question }: { question: QuestionView }) {
  const picks = use(QuestionPicks);
  const key = picks?.summaries.get(question.id)?.key;
  const locked = useAnswerLocked();
  if (!picks || !key) return null;
  return (
    <SegmentedControl
      // The checked segment's own shadow would otherwise hide the ring on the group's one tab stop.
      className="mx-3 mb-2 [&_button]:min-h-(--touch-min) [&_button:focus-visible]:shadow-(--focus-ring)"
      label={question.prompt}
      options={[
        { value: "open", label: "Leave open", disabled: locked },
        { value: "follow", label: "Follow", disabled: locked },
      ]}
      value={picks.following.has(key) ? "follow" : "open"}
      onChange={(value) => picks.follow(key, value === "follow")}
    />
  );
}
