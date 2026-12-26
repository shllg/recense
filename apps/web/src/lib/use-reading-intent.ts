import type { RevisionView, ThreadView } from "@recense/contract";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ThreadJump } from "../components/reading/BlockThreads.tsx";
import type { HtmlNavigation } from "../components/reading/HtmlDocFrame.tsx";
import type { ReviewSearch } from "../router.tsx";
import { claimDraft } from "./composer-owner.ts";
import { dismissed } from "./contributors.ts";
import { appElementId, declaredHeading, docHeading } from "./doc-navigation.ts";
import { docView } from "./doc-view.ts";
import { draftKey, hasDraftText } from "./drafts.ts";
import { keepItemsOrigin } from "./item-query-url.ts";
import { focusReadingTarget } from "./reading-focus.ts";
import { type PendingReadingIntent, type ReadingIntentContext, readingIntent } from "./reading-intent.ts";
import { revealReadingTarget } from "./reading-reveal.ts";
import { leaveReviewSpot } from "./review-link.ts";
import { threadPlaceDestination, writtenTopicSlugs } from "./thread-places.ts";
import { captureReadingPosition, type IntentState } from "./use-reading-position.ts";
import type { ReadingEntry } from "./use-reading-trail.ts";

type CurrentIntent = ReturnType<typeof readingIntent>;
type ActiveThreadJump = ThreadJump & { navigation: string };
type SetThreadJump = (jump: ActiveThreadJump | undefined) => void;

interface NavigationTracker {
  pending: PendingReadingIntent | null;
  previous: {
    navigation: string;
    elementId: string;
    threadId?: string;
    requested: PendingReadingIntent | null;
    entry: ReadingEntry;
  } | null;
  navigationCount: number;
  scrollIntentAt: number;
  scrollIntentEpoch: number;
}

interface IntentAddress {
  search: ReviewSearch;
  hash: string;
  seq: number;
  landingThreadId?: string;
  replaceAddress: (search: ReviewSearch, hash: string) => void;
}

interface ThreadPlacement extends IntentAddress {
  reviewId: string;
  revision: RevisionView;
  docPath?: string;
  setHtmlNavigation: (navigation: HtmlNavigation | undefined) => void;
}

type CompleteIntent = (capture?: boolean) => void;

function recordNavigation(
  tracker: NavigationTracker,
  current: CurrentIntent,
  requested: PendingReadingIntent | null,
  restoreEntry: boolean,
  entry: ReadingEntry,
) {
  let created = false;
  if (requested && requested !== tracker.previous?.requested) {
    tracker.pending = { ...requested };
    created = true;
  } else if (
    (current.navigation !== tracker.previous?.navigation || entry !== tracker.previous?.entry) &&
    tracker.pending?.navigation !== current.navigation
  ) {
    tracker.pending = {
      ...current,
      token: {},
      restoreEntry,
      // A carried-over hash on a tab, doc or revision change is not a new thread jump.
      jumpThread: current.elementId !== tracker.previous?.elementId || current.threadId !== tracker.previous?.threadId,
    };
    created = true;
  }
  if (created) {
    tracker.navigationCount += 1;
    if (
      tracker.pending &&
      !tracker.pending.restoreEntry &&
      (tracker.pending.headingId !== undefined ||
        (tracker.pending.jumpThread && (tracker.pending.elementId || tracker.pending.threadId)))
    ) {
      tracker.scrollIntentAt = tracker.navigationCount;
      tracker.scrollIntentEpoch += 1;
    }
  }
  tracker.previous = {
    navigation: current.navigation,
    elementId: current.elementId,
    threadId: current.threadId,
    requested,
    entry,
  };
  return tracker.pending;
}

function completeIntent(tracker: NavigationTracker, setThreadJump: SetThreadJump, capture = false) {
  // A fulfilled jump no longer holds back the reading position; the epoch still stops retries in flight.
  // Completing it also bumps the epoch, so a restore that started before the jump finished stops. Only a
  // scrolling intent counts: completing an empty one at mount must not stop the restore.
  if (tracker.scrollIntentAt === tracker.navigationCount) {
    tracker.scrollIntentAt = -1;
    tracker.scrollIntentEpoch += 1;
  }
  tracker.pending = null;
  setThreadJump(undefined);
  if (capture) captureReadingPosition();
}

function syncThreadJump(
  intent: PendingReadingIntent,
  current: CurrentIntent,
  threadJump: ActiveThreadJump | undefined,
  setThreadJump: SetThreadJump,
) {
  const opensThread =
    intent.jumpThread && !intent.reply && intent.threadId && intent.elementId === `thread-${intent.threadId}`;
  if (opensThread && intent.threadId) {
    if (threadJump?.token !== intent.token || threadJump.navigation !== current.navigation) {
      setThreadJump({ threadId: intent.threadId, token: intent.token, navigation: current.navigation });
      // Mount the destination's cards before fulfilling the scroll in the next commit.
      return true;
    }
  } else if (threadJump) {
    setThreadJump(undefined);
    return true;
  }
  return false;
}

function syncDocAddress(
  intent: PendingReadingIntent,
  { search, hash, seq, replaceAddress }: IntentAddress,
  docsVisible: boolean,
  missingDoc: boolean,
  docPath: string | undefined,
  view: ReviewSearch["view"],
) {
  const spotDoc = search.from !== undefined && (search.span !== undefined || hash.startsWith("block-"));
  if (docsVisible && !missingDoc && !spotDoc && (search.doc !== docPath || search.view !== view)) {
    const next: ReviewSearch = { ...search, doc: docPath, view };
    intent.navigation = readingIntent(next, hash, seq).navigation;
    replaceAddress(next, hash);
    return true;
  }
  return false;
}

function redirectSourceThread(
  intent: PendingReadingIntent,
  thread: ThreadView,
  { search, hash, seq, replaceAddress, revision, landingThreadId }: ThreadPlacement,
) {
  const location = thread.placement.status === "placed" ? thread.placement.location : undefined;
  const placed =
    location?.kind === "source-lines" &&
    revision.docs.find((doc) => doc.kind === "source" && doc.path === location.path && !doc.unrendered);
  const next: ReviewSearch = {
    ...(landingThreadId ? search : leaveReviewSpot(search)),
    tab: placed ? "docs" : "comments",
    doc: placed ? placed.path : search.doc,
    view: placed ? "source" : search.view,
  };
  const nextHash = `thread-${thread.id}`;
  intent.elementId = nextHash;
  if (search.tab !== next.tab || search.doc !== next.doc || search.view !== next.view || hash !== nextHash) {
    intent.navigation = readingIntent(next, nextHash, seq).navigation;
    replaceAddress(next, nextHash);
    return true;
  }
  return false;
}

function redirectFrameThread(
  intent: PendingReadingIntent,
  thread: ThreadView,
  { search, hash, seq, replaceAddress, revision, landingThreadId, docPath, setHtmlNavigation }: ThreadPlacement,
) {
  const location = thread.placement.status === "placed" ? thread.placement.location : undefined;
  const placed =
    (location?.kind === "html-span" &&
      revision.docs.some((doc) => doc.kind === "html" && doc.path === location.path)) ||
    (location?.kind === "pdf-page" && revision.resources?.some((doc) => doc.path === location.path));
  const next: ReviewSearch = {
    ...(landingThreadId ? search : leaveReviewSpot(search)),
    tab: placed ? "docs" : "comments",
    doc: placed ? (location.kind === "pdf-page" ? location.path : (docPath ?? location.path)) : search.doc,
    view: placed ? docView(undefined, search.view) : search.view,
  };
  const nextHash = `thread-${thread.id}`;
  intent.elementId = placed ? `${location.kind === "pdf-page" ? "doc" : "html-doc"}-${location.path}` : nextHash;
  if (placed) intent.block = "start";
  intent.reply ||= !placed;
  if (placed)
    setHtmlNavigation({
      threadId: thread.id,
      intent,
      openCard: location.kind === "pdf-page" || landingThreadId === thread.id,
    });
  if (search.tab !== next.tab || search.doc !== next.doc || search.view !== next.view || hash !== nextHash) {
    // The redirect continues this intent; it does not create another one.
    intent.navigation = readingIntent(next, nextHash, seq).navigation;
    replaceAddress(next, nextHash);
    return true;
  }
  return false;
}

function placeRouteThread(
  intent: PendingReadingIntent,
  thread: ThreadView | undefined,
  placement: ThreadPlacement,
  layout: ReadingIntentContext["layout"],
  hasDiffFiles: boolean,
  complete: CompleteIntent,
) {
  const { search, seq, landingThreadId, replaceAddress, revision, setHtmlNavigation } = placement;
  if (intent.routeThread) {
    if (intent.threadId && !thread) {
      if (landingThreadId === intent.threadId) complete();
      return true;
    }
    // A diff hash is already a destination. Only a dismissed card needs redirecting again.
    const linked =
      thread ??
      (intent.elementId.startsWith("diff-thread-")
        ? revision.threads.find((item) => intent.elementId === `diff-thread-${item.id}`)
        : undefined);
    if (linked && dismissed(linked)) {
      intent.routeThread = false;
      setHtmlNavigation(undefined);
      // Resume needs the reply intent. A plain link only reveals the dismissed card.
      if (intent.reply && hasDraftText(draftKey(placement.reviewId, linked.target, linked.id))) {
        const card = document.getElementById(`thread-${linked.id}`);
        if (card) revealReadingTarget(card);
        return false;
      }
      const hash = `thread-${linked.id}`;
      if (search.tab !== "comments" || search.thread || placement.hash !== hash) {
        const next = { ...search, tab: "comments" as const, thread: undefined };
        Object.assign(intent, readingIntent(next, hash, seq), { jumpThread: true });
        replaceAddress(next, hash);
        return true;
      }
      return false;
    }
    if (thread && landingThreadId === thread.id && search.tab === "comments" && search.rev === undefined) {
      const destination = threadPlaceDestination(thread, search, {
        phone: layout === "phone",
        hasDiff: hasDiffFiles,
        writtenTopics: writtenTopicSlugs(revision),
      });
      if (destination) {
        const next = { ...destination.search, from: search.from };
        Object.assign(intent, readingIntent(next, destination.hash, seq), { jumpThread: true });
        replaceAddress(next, destination.hash);
        return true;
      }
    }
    // Placement selects the destination once for this navigation, never on a refetch.
    intent.routeThread = false;
    setHtmlNavigation(undefined);
    if (thread?.target.kind === "source-lines" && (search.tab !== "comments" || search.thread)) {
      if (redirectSourceThread(intent, thread, placement)) return true;
    }
    if (
      (thread?.target.kind === "html-span" || thread?.target.kind === "pdf-page") &&
      (search.tab !== "comments" || search.thread)
    ) {
      if (redirectFrameThread(intent, thread, placement)) return true;
    }
  }
  return false;
}

function fulfilHeading(
  intent: PendingReadingIntent,
  current: CurrentIntent,
  entry: ReadingEntry,
  {
    docsVisible,
    missingDoc,
    setFailedHeading,
  }: Pick<ReadingIntentContext["target"], "docsVisible" | "missingDoc" | "setFailedHeading">,
  openDoc: RevisionView["docs"][number] | { kind: "pdf"; path: string } | undefined,
  complete: CompleteIntent,
) {
  if (intent.headingId !== undefined && docsVisible && openDoc?.kind === "html") {
    const valid = declaredHeading(openDoc, intent.headingId) !== undefined;
    setFailedHeading(valid ? undefined : current.navigation);
    complete();
    return true;
  }
  if (intent.headingId !== undefined || missingDoc) {
    const scroller = document.querySelector<HTMLElement>("[data-reading-scroll]");
    if (!scroller || (docsVisible && !missingDoc && !openDoc)) return true;
    const element =
      docsVisible && openDoc && scroller && intent.headingId !== undefined
        ? docHeading(scroller, openDoc, intent.headingId)
        : undefined;
    setFailedHeading(element ? undefined : current.navigation);
    if (element && openDoc) {
      revealReadingTarget(element);
      element.scrollIntoView?.({ block: "start" });
      element.tabIndex = -1;
      // The validated navigation target belongs to this entry; its focus event is not reader input.
      entry.focus = { id: `h-${element.id}`, children: [] };
      focusReadingTarget(element);
    } else if (docsVisible && scroller) {
      scroller.scrollTop = 0;
    }
    complete(true);
    return true;
  }
  return false;
}

function fulfilTarget(
  intent: PendingReadingIntent,
  thread: ThreadView | undefined,
  { search, hash, seq, landingThreadId, replaceAddress }: IntentAddress,
  reviewId: string,
  diff: Pick<ReadingIntentContext, "paneMode" | "navigateDiff"> & Pick<ReadingIntentContext["tabs"], "hasDiff" | "tab">,
  complete: CompleteIntent,
) {
  if (!intent.elementId) {
    complete();
    return true;
  }
  if (intent.reply) {
    if (!thread) return true;
    complete();
    claimDraft(draftKey(reviewId, thread.target, thread.id), search.tab === "docs" ? "reading" : "comments");
    return true;
  }
  if (intent.elementId.startsWith("diff-")) {
    const { paneMode, hasDiff, tab, navigateDiff } = diff;
    if (paneMode === "tabs" && hasDiff && tab !== "diff") {
      const next = { ...(landingThreadId ? search : leaveReviewSpot(search)), tab: "diff" as const };
      intent.navigation = readingIntent(next, hash, seq).navigation;
      replaceAddress(next, hash);
      return true;
    }
    if (navigateDiff.current?.({ elementId: intent.elementId })) complete(intent.jumpThread);
    return true;
  }
  const element = appElementId(intent.elementId) ? document.getElementById(intent.elementId) : null;
  if (!element) return true;
  // The reader reveals the passage and owns the thread surface's scroll position.
  if (!element.closest("[data-reading-thread-popover], [data-reading-thread-sheet]")) {
    revealReadingTarget(element);
    element.scrollIntoView?.({ block: intent.block });
  }
  // A fallback keeps the hash across the revision change. Its landing also stops saved-position retries.
  complete(intent.jumpThread || (search.from === seq && intent.elementId.startsWith("block-")));
  if (element.hasAttribute("data-thread-card") && element.closest(".em-source")) {
    element.tabIndex = -1;
    element.focus({ preventScroll: true });
  }
  return true;
}

export function useReadingIntent(context: ReadingIntentContext) {
  const { routeId, review, revision, layout, paneMode, diffFiles, paneRendered, navigateDiff, navigate } = context;
  const { router, isOwnLocation, ownsAddress, hash, seq, search, landing, initialRevision } = context.address;
  const { currentIntent, restoreEntry, trail, docsVisible, openDoc, missingDoc, setFailedHeading } = context.target;
  const { hasDiff, tab } = context.tabs;
  const [requested, setRequested] = useState<PendingReadingIntent | null>(null);
  const [threadJump, setThreadJump] = useState<ActiveThreadJump>();
  const [htmlNavigation, setHtmlNavigation] = useState<HtmlNavigation>();
  // The reading position yields to a navigation that scrolls (a new hash or thread, a link, a Resume), never to
  // a hash that stayed in the URL or to an older intent that was never fulfilled: those have another navigation.
  // `navigationCount` counts navigations (a revisit of the same URL is another one); a redirect that continues
  // an intent is not. `scrollIntentAt` is the count at the latest scrolling intent.
  const trackerRef = useRef<NavigationTracker>({
    pending: null,
    previous: null,
    navigationCount: 0,
    scrollIntentAt: -1,
    scrollIntentEpoch: 0,
  });
  const intentState = useCallback((): IntentState => {
    const tracker = trackerRef.current;
    const explicit = requested && requested !== tracker.previous?.requested;
    const changed =
      currentIntent.navigation !== tracker.previous?.navigation || trail.entry !== tracker.previous?.entry;
    const candidate = explicit ? requested : changed ? currentIntent : undefined;
    const scrolling =
      candidate &&
      (explicit || !restoreEntry) &&
      (candidate.headingId !== undefined ||
        ((explicit ||
          candidate.elementId !== tracker.previous?.elementId ||
          candidate.threadId !== tracker.previous?.threadId) &&
          !!(candidate.elementId || candidate.threadId)));
    return {
      current: candidate ? !!scrolling : tracker.scrollIntentAt === tracker.navigationCount,
      epoch: tracker.scrollIntentEpoch,
    };
  }, [currentIntent, requested, restoreEntry, trail.entry]);
  const navigateReading = useCallback(
    (destination: ReviewSearch, nextHash = "", replace = false) => {
      const next = leaveReviewSpot(destination);
      // A repeated Resume or link click is a new intent even when the URL is unchanged.
      setRequested({ ...readingIntent(next, nextHash, next.rev ?? initialRevision), token: {}, jumpThread: true });
      void navigate({ state: keepItemsOrigin, search: next, hash: nextHash, replace });
    },
    [initialRevision, navigate],
  );
  // Navigation may start after render, before this effect writes.
  const replaceAddress = useCallback(
    (search: ReviewSearch, hash: string) => {
      if (!ownsAddress(router.latestLocation.pathname)) return;
      void navigate({
        state: keepItemsOrigin,
        to: "/r/$reviewId",
        params: { reviewId: routeId },
        search,
        hash,
        replace: true,
      });
    },
    [ownsAddress, router, navigate, routeId],
  );
  const hasDiffFiles = diffFiles.length > 0;
  const { threadId: landingThreadId, pendingDoc } = landing;
  const docPath = openDoc?.path;
  const view = docView(openDoc, search.view);
  // PDF wrappers are rebuilt on every render. Only their path is used to look up a heading.
  const contentDoc = openDoc?.kind === "pdf" ? undefined : openDoc;
  const reviewId = review.id;
  // Data/DOM changes may fulfill an existing intent, but only navigation creates one.
  // biome-ignore lint/correctness/useExhaustiveDependencies: A pane's render count wakes a pending jump whose target mounts in that pane's own commit.
  useEffect(() => {
    // The router exposes the next page's address before this review unmounts.
    // Replacing here would overwrite that page's history entry.
    if (!isOwnLocation) return;
    const tracker = trackerRef.current;
    const intent = recordNavigation(tracker, currentIntent, requested, restoreEntry, trail.entry);
    if (!intent || intent.navigation !== currentIntent.navigation) return;
    const complete = (capture?: boolean) => completeIntent(tracker, setThreadJump, capture);
    // Back/Forward owns its passage, folds and focus. Its URL target is only a fallback.
    if (intent.restoreEntry && !intent.elementId.startsWith("diff-")) {
      complete();
      return;
    }
    if (!revision || pendingDoc) return;
    if (syncThreadJump(intent, currentIntent, threadJump, setThreadJump)) return;
    const address = { search, hash, seq, landingThreadId, replaceAddress };
    if (syncDocAddress(intent, address, docsVisible, missingDoc, docPath, view)) return;
    const thread = revision.threads.find((thread) => thread.id === intent.threadId);
    const placement = { ...address, reviewId, revision, docPath, setHtmlNavigation };
    if (placeRouteThread(intent, thread, placement, layout, hasDiffFiles, complete)) return;
    const headingDoc = contentDoc ?? (docPath === undefined ? undefined : { kind: "pdf" as const, path: docPath });
    const heading = { docsVisible, missingDoc, setFailedHeading };
    if (fulfilHeading(intent, currentIntent, trail.entry, heading, headingDoc, complete)) return;
    fulfilTarget(intent, thread, address, reviewId, { paneMode, hasDiff, tab, navigateDiff }, complete);
  }, [
    isOwnLocation,
    replaceAddress,
    currentIntent,
    requested,
    restoreEntry,
    trail.entry,
    revision,
    pendingDoc,
    threadJump,
    search,
    hash,
    seq,
    landingThreadId,
    docsVisible,
    missingDoc,
    docPath,
    view,
    layout,
    hasDiffFiles,
    contentDoc,
    setFailedHeading,
    reviewId,
    paneMode,
    hasDiff,
    tab,
    navigateDiff,
    paneRendered,
  ]);
  return { requested, threadJump, htmlNavigation, intentState, navigateReading };
}

export type ReadingNavigation = ReturnType<typeof useReadingIntent>;
