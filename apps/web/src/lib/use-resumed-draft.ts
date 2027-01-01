import { type RevisionView, revisionItemKind } from "@recense/contract";
import { useEffect, useState } from "react";
import { placeSpan } from "../../../../packages/core/src/place/span.ts";
import { isDiffTarget } from "../components/diff/targets.ts";
import type { ReviewSearch } from "../router.tsx";
import { claimDraft } from "./composer-owner.ts";
import { docView } from "./doc-view.ts";
import { canResumeEdit, hasDraft, type SavedDraft, subscribeDrafts } from "./drafts.ts";
import { isPickThread } from "./questions.ts";
import type { ReadingNavigation } from "./use-reading-intent.ts";
import type { ReviewTab } from "./use-review-tab.ts";

function draftPlacement(draft: SavedDraft, revision: RevisionView) {
  if (draft.threadId) return revision.threads.find((thread) => thread.id === draft.threadId)?.placement;
  const target = draft.target;
  if (target?.kind === "writeup-span")
    return placeSpan(
      revision.writeup.sections.flatMap((section) => section.blocks),
      target,
    );
  if (target?.kind === "doc-span") {
    const doc = revision.docs.find((doc) => doc.kind === "markdown" && doc.path === target.path);
    return placeSpan(doc?.kind === "markdown" ? doc.blocks : [], target);
  }
  return undefined;
}

export function useResumedDraft(revision: RevisionView | undefined) {
  const [resumed, setResumed] = useState<(SavedDraft & { tab: NonNullable<ReviewSearch["tab"]> }) | null>(null);
  const resumedPlacement = resumed && revision ? draftPlacement(resumed, revision) : undefined;
  const resumedBlockId =
    resumedPlacement?.status === "placed" && "blockId" in resumedPlacement.location
      ? resumedPlacement.location.blockId
      : undefined;
  const endResume = () => setResumed((current) => (current === resumed ? null : current));
  useEffect(() => {
    if (!resumed) return;
    const refresh = () => {
      if (!hasDraft(resumed.key)) setResumed((current) => (current === resumed ? null : current));
    };
    refresh();
    return subscribeDrafts(refresh);
  }, [resumed]);
  return { resumed, setResumed, resumedPlacement, resumedBlockId, endResume };
}

export type ResumedDraft = ReturnType<typeof useResumedDraft>;

export function resumeDraft(
  draft: SavedDraft,
  {
    revision,
    search,
    readingTab,
    setResumed,
    navigateReading,
  }: {
    revision?: RevisionView;
    search: ReviewSearch;
    readingTab: ReviewTab["readingTab"];
    setResumed: ResumedDraft["setResumed"];
    navigateReading: ReadingNavigation["navigateReading"];
  },
) {
  if (!revision) return;
  const ask = revisionItemKind(revision) === "ask";
  if (draft.commentId) {
    const comment = revision.threads.flatMap((thread) => thread.comments).find((c) => c.id === draft.commentId);
    if (canResumeEdit(draft.key, comment)) {
      setResumed(null);
      claimDraft(draft.key, "comments");
      navigateReading({ ...search, tab: "comments", thread: undefined });
    }
    return;
  }
  const thread = draft.threadId ? revision.threads.find((thread) => thread.id === draft.threadId) : undefined;
  // A reply can never fall back to a new comment on its target.
  if (draft.threadId && !thread) return;
  if (thread) {
    if (isPickThread(thread)) return;
    if (thread.target.kind === "question") claimDraft(draft.key, "comments");
    const location = thread.placement.status === "placed" ? thread.placement.location : undefined;
    const doc = location?.kind === "doc-span" || location?.kind === "html-span" || location?.kind === "pdf-page";
    setResumed(null);
    navigateReading({
      ...search,
      tab: "comments",
      doc: doc ? location.path : search.doc,
      view: doc ? docView(undefined, search.view) : search.view,
      thread: draft.threadId,
    });
    return;
  }
  const target = draft.target;
  if (!target) return;
  if (isDiffTarget(target)) {
    claimDraft(draft.key, "diff");
    setResumed({ ...draft, tab: "diff" });
    navigateReading({ ...search, tab: "diff", thread: undefined });
    return;
  }
  claimDraft(draft.key, "resumed");
  if (target.kind === "source-lines") {
    setResumed({ ...draft, tab: "docs" });
    navigateReading({ ...search, tab: "docs", doc: target.path, view: "source", thread: undefined }, "");
    return;
  }
  if (target.kind === "html-span" || target.kind === "pdf-page") {
    setResumed({ ...draft, tab: "docs" });
    navigateReading(
      {
        ...search,
        tab: "docs",
        doc: target.path,
        view: docView(undefined, search.view),
        thread: undefined,
      },
      `${target.kind === "pdf-page" ? "doc" : "html-doc"}-${target.path}`,
    );
    return;
  }
  const placement = draftPlacement(draft, revision);
  if (placement?.status === "placed" && "blockId" in placement.location) {
    const destination = placement.location.kind === "doc-span" ? "docs" : "writeup";
    setResumed({ ...draft, tab: destination });
    navigateReading(
      {
        ...search,
        tab: destination,
        doc: target.kind === "doc-span" ? target.path : search.doc,
        view: target.kind === "doc-span" ? docView(undefined, search.view) : search.view,
        thread: undefined,
      },
      `block-${placement.location.blockId}`,
    );
  } else {
    const destination =
      target.kind === "doc-span" ? "docs" : ask || readingTab === "questions" ? "comments" : readingTab;
    setResumed({ ...draft, tab: destination });
    navigateReading({
      ...search,
      tab: destination,
      doc: target.kind === "doc-span" ? target.path : search.doc,
      view: target.kind === "doc-span" ? docView(undefined, search.view) : search.view,
      thread: undefined,
    });
  }
}
