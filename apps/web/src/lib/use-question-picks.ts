import type { RevisionView } from "@recense/contract";
import { createContext, useState } from "react";
import { questionPicks } from "./question-picks.ts";
import { useReadOnlyReview } from "./read-only-review.ts";

export const QuestionPicks = createContext<ReturnType<typeof useQuestionPicks> | null>(null);

export function useQuestionPicks(view: RevisionView | undefined, ready: number) {
  const readOnly = useReadOnlyReview();
  const picks = questionPicks(view, !readOnly && view?.seq === ready);
  const [selected, setSelected] = useState(new Set<string>());
  const following = new Set([...selected].filter((key) => picks.offers.has(key)));
  // A dismissed pick or an owner answer can later disappear. Never restore old consent.
  if (following.size !== selected.size) setSelected(following);
  const followPicks = [...picks.offers].flatMap(([key, ids]) => (following.has(key) ? ids : []));
  return {
    ...picks,
    followPicks,
    following,
    followAll: (follow: boolean) => setSelected(new Set(follow ? picks.offers.keys() : [])),
    follow: (key: string, follow: boolean) => {
      setSelected((previous) => {
        const next = new Set(previous);
        if (follow) next.add(key);
        else next.delete(key);
        return next;
      });
    },
  };
}
