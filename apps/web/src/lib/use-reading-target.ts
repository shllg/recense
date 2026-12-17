import type { ReviewView, RevisionView } from "@recense/contract";
import { useMemo, useState } from "react";
import { declaredHeading, docTitle } from "./doc-navigation.ts";
import type { usePaneMode } from "./layout.ts";
import { readingIntent, resolveOpenDoc } from "./reading-intent.ts";
import { tabPositionKey } from "./reading-position.ts";
import { useReadingTrail } from "./use-reading-trail.ts";
import type { ReviewAddress } from "./use-review-address.ts";
import type { ReviewTab } from "./use-review-tab.ts";

export function useReadingTarget(
  review: ReviewView,
  revision: RevisionView | undefined,
  { search, seq, landing, location, liveLocation }: ReviewAddress,
  { tab, readingTab, opening, useOpening }: ReviewTab,
  paneMode: ReturnType<typeof usePaneMode>,
) {
  const docsVisible = readingTab === "docs" && (paneMode === "split" || tab !== "diff");
  const currentIntent = useMemo(() => readingIntent(search, landing.hash, seq), [search, landing.hash, seq]);
  const openDoc = revision
    ? resolveOpenDoc(
        revision,
        search,
        landing.blockLink,
        currentIntent,
        useOpening ? opening.doc : undefined,
        docsVisible,
        landing.spotDoc,
      )
    : undefined;
  const trail = useReadingTrail(
    tab === "diff"
      ? "Diff"
      : readingTab === "docs"
        ? openDoc
          ? docTitle(openDoc)
          : "All docs"
        : readingTab === "writeup"
          ? "Writeup"
          : readingTab === "comments"
            ? "Comments"
            : "Files",
    seq,
    // No own address yet means leaving: unmount without writing history; the trail only needs a history index.
    location ?? liveLocation,
  );
  const readingFolds = useMemo(
    () => ({ reviewId: review.id, revision: seq, choices: trail.entry.folds }),
    [review.id, seq, trail.entry],
  );
  const missingDoc = docsVisible && search.doc !== undefined && !openDoc && !landing.pendingDoc;
  const positionKey = tabPositionKey(review.id, readingTab, seq, openDoc, search.view);
  const restoreEntry =
    !(readingTab === "docs" && openDoc?.kind === "source") && trail.returning && trail.entry.positions.has(positionKey);
  const [failedHeading, setFailedHeading] = useState<string>();
  const missingHeading =
    !restoreEntry &&
    docsVisible &&
    !!openDoc &&
    currentIntent.headingId !== undefined &&
    (failedHeading === currentIntent.navigation || !declaredHeading(openDoc, currentIntent.headingId));
  return {
    docsVisible,
    currentIntent,
    openDoc,
    trail,
    readingFolds,
    missingDoc,
    restoreEntry,
    setFailedHeading,
    missingHeading,
  };
}

export type ReadingTarget = ReturnType<typeof useReadingTarget>;
