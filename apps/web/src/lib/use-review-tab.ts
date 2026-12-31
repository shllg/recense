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
) {
  // A resumed editor needs its destination even when the revision has no content there.
  const hasDocs = docsCount(revision) > 0 || resumed?.tab === "docs";
  const hasDiff = (revision?.files.some((file) => file.role === "diff") ?? false) || resumed?.tab === "diff";
  const ask = !!revision && revisionItemKind(revision) === "ask";
  const hasWriteup =
    ask ||
    (!!revision &&
      (!revision.writeupEmpty ||
        revision.main === "writeup" ||
        revision.threads.some((thread) => thread.needsYou && draftAnswer(thread)))) ||
    resumed?.tab === "writeup";
  const opening = revision && !ask ? openingView(revision) : { tab: "writeup" as const };
  const useOpening =
    !search.tab ||
    !{ writeup: hasWriteup, files: diffFiles.length > 0, diff: hasDiff, docs: hasDocs, comments: true }[search.tab];
  const tab = useOpening ? opening.tab : (search.tab ?? opening.tab);
  const [lastReadingTab, setLastReadingTab] = useState<Exclude<ReviewSearch["tab"], "diff">>();
  if (tab !== "diff" && lastReadingTab !== tab) setLastReadingTab(tab);
  const readingTab =
    tab === "diff"
      ? (layout !== "phone" && paneMode === "tabs" && lastReadingTab) ||
        (hasWriteup ? "writeup" : hasDocs ? "docs" : "comments")
      : tab;
  return { ask, tab, readingTab, hasDocs, hasDiff, hasWriteup, useOpening, opening };
}

export type ReviewTab = ReturnType<typeof useReviewTab>;
