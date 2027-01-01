import { type RevisionView, revisionItemKind } from "@recense/contract";
import { useState } from "react";
import type { ReviewSearch } from "../router.tsx";
import { docsCount } from "./doc-view.ts";
import type { useLayout, usePaneMode } from "./layout.ts";
import { openingView } from "./opening-view.ts";
import { draftAnswer } from "./questions.ts";
import type { ResumedDraft } from "./use-resumed-draft.ts";

export function useReviewTab(
  revision: RevisionView | undefined,
  resumed: ResumedDraft["resumed"],
  search: ReviewSearch,
  diffFiles: RevisionView["files"],
  layout: ReturnType<typeof useLayout>,
  paneMode: ReturnType<typeof usePaneMode>,
  questionRequested: boolean,
) {
  // A resumed editor needs its destination even when the revision has no content there.
  const hasDocs = docsCount(revision) > 0 || resumed?.tab === "docs";
  const hasDiff = diffFiles.length > 0 || resumed?.tab === "diff";
  const ask = !!revision && revisionItemKind(revision) === "ask";
  const questionsTab: "writeup" | "questions" = ask ? "writeup" : "questions";
  // Zero keeps the tab, including while a note on a removed set still needs its summary.
  const openQuestions = ask
    ? undefined
    : (revision?.questionSet?.questions.filter((question) => question.open).length ??
      (questionRequested && search.tab === "questions" ? 0 : undefined));
  const hasWriteup =
    ask ||
    (!!revision &&
      (!revision.writeupEmpty ||
        revision.main === "writeup" ||
        revision.threads.some((thread) => thread.needsYou && draftAnswer(thread)))) ||
    resumed?.tab === "writeup";
  const opening = revision && !ask ? openingView(revision) : { tab: "writeup" as const };
  const available = {
    writeup: hasWriteup,
    files: diffFiles.length > 0,
    diff: hasDiff,
    docs: hasDocs,
    questions: openQuestions !== undefined,
    comments: true,
  };
  const selected = search.tab && available[search.tab] ? search.tab : undefined;
  const tab = selected ?? opening.tab;
  const [lastReadingTab, setLastReadingTab] = useState<Exclude<ReviewSearch["tab"], "diff">>();
  if (tab !== "diff" && lastReadingTab !== tab) setLastReadingTab(tab);
  const readingTab =
    tab === "diff"
      ? (layout !== "phone" && paneMode === "tabs" && lastReadingTab) ||
        (hasWriteup ? "writeup" : hasDocs ? "docs" : "comments")
      : tab;
  return {
    ask,
    tab,
    readingTab,
    hasDocs,
    hasDiff,
    hasWriteup,
    questionsTab,
    openQuestions,
    useOpening: !selected,
    opening,
  };
}

export type ReviewTab = ReturnType<typeof useReviewTab>;
