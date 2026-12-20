import type { ReviewView, RevisionView } from "@recense/contract";
import type { UseNavigateResult } from "@tanstack/react-router";
import type { RefObject } from "react";
import type { ReviewSearch } from "../router.tsx";
import type { NavigateDiff } from "./diff-navigation.ts";
import { appElementId } from "./doc-navigation.ts";
import { findDoc, readingDocs } from "./doc-view.ts";
import type { useLayout, usePaneMode } from "./layout.ts";
import type { ReadingTarget } from "./use-reading-target.ts";
import type { ReviewAddress } from "./use-review-address.ts";
import type { ReviewTab } from "./use-review-tab.ts";

export function readingIntent(search: ReviewSearch, hash: string, seq: number) {
  let headingId: string | undefined;
  if (hash.startsWith("h-")) {
    try {
      headingId = decodeURIComponent(hash.slice(2));
    } catch {
      headingId = "";
    }
  }
  const reply = headingId === undefined && search.tab === "comments" && !!search.thread;
  const elementId = reply ? `thread-${search.thread}` : appElementId(hash) ? hash : "";
  return {
    navigation: JSON.stringify([seq, search.tab, search.doc, search.thread, search.view, search.from, hash]),
    elementId,
    headingId,
    reply,
    threadId:
      headingId !== undefined ? undefined : (search.thread ?? (hash.startsWith("thread-") ? hash.slice(7) : undefined)),
    routeThread: true,
    block: (elementId.startsWith("topic-") ? "start" : "center") as ScrollLogicalPosition,
  };
}
export type PendingReadingIntent = ReturnType<typeof readingIntent> & {
  token: object;
  jumpThread: boolean;
  restoreEntry?: boolean;
};
export function resolveOpenDoc(
  revision: RevisionView,
  search: ReviewSearch,
  blockLink: boolean,
  intent: ReturnType<typeof readingIntent>,
  openingDoc: string | undefined,
  docsVisible: boolean,
  spotDoc: RevisionView["docs"][number] | undefined,
) {
  if (search.tab === "docs" && search.doc && (search.span !== undefined || blockLink)) return spotDoc;
  const docs = readingDocs(revision);
  const selected = findDoc(docs, search.doc, search.view);
  if (selected) return selected;
  if (search.doc !== undefined) return undefined;
  const thread = revision.threads.find((thread) => thread.id === intent.threadId);
  const placement = thread?.placement.status === "placed" ? thread.placement.location : undefined;
  const target = docs.find(
    (doc) =>
      (doc.kind !== "source" && intent.elementId === `doc-${doc.path}`) ||
      (doc.kind === "html" && intent.elementId === `html-doc-${doc.path}`) ||
      (doc.kind === "pdf" && placement?.kind === "pdf-page" && placement.path === doc.path) ||
      (doc.kind === "markdown" && doc.blocks.some((block) => intent.elementId === `block-${block.id}`)) ||
      ((placement?.kind === "doc-span" || placement?.kind === "html-span" || placement?.kind === "source-lines") &&
        placement.path === doc.path &&
        doc.kind ===
          (placement.kind === "source-lines" ? "source" : placement.kind === "html-span" ? "html" : "markdown")),
  );
  return (
    target ??
    findDoc(docs, openingDoc) ??
    (docsVisible && docs.length === 1 && docs[0]?.kind !== "pdf" ? docs[0] : undefined)
  );
}

export interface ReadingIntentContext {
  address: ReviewAddress;
  tabs: ReviewTab;
  target: ReadingTarget;
  review: ReviewView;
  revision?: RevisionView;
  routeId: string;
  layout: ReturnType<typeof useLayout>;
  paneMode: ReturnType<typeof usePaneMode>;
  diffFiles: RevisionView["files"];
  paneRendered: number;
  navigateDiff: RefObject<NavigateDiff | null>;
  navigate: UseNavigateResult<"/r/$reviewId">;
}
