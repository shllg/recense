import { useCallback, useEffect, useRef, useState } from "react";
import type { ThreadJump } from "../components/reading/BlockThreads.tsx";
import type { HtmlNavigation } from "../components/reading/HtmlDocFrame.tsx";
import type { ReviewSearch } from "../router.tsx";
import { claimDraft } from "./composer-owner.ts";
import { appElementId, docHeading } from "./doc-navigation.ts";
import { docView } from "./doc-view.ts";
import { draftKey } from "./drafts.ts";
import { keepItemsOrigin } from "./item-query-url.ts";
import { focusReadingTarget } from "./reading-focus.ts";
import { type PendingReadingIntent, type ReadingIntentContext, readingIntent } from "./reading-intent.ts";
import { revealReadingTarget } from "./reading-reveal.ts";
import { leaveReviewSpot } from "./review-link.ts";
import { threadPlaceDestination, writtenTopicSlugs } from "./thread-places.ts";
import { captureReadingPosition, type IntentState } from "./use-reading-position.ts";
import type { ReadingEntry } from "./use-reading-trail.ts";

export function useReadingIntent(context: ReadingIntentContext) {
  const { routeId, review, revision, layout, paneMode, diffFiles, navigateDiff, navigate } = context;
  const { router, isOwnLocation, ownsAddress, hash, seq, search, landing, initialRevision } = context.address;
  const { currentIntent, restoreEntry, trail, docsVisible, openDoc, missingDoc, setFailedHeading } = context.target;
  const { hasDiff, tab } = context.tabs;
  const [requested, setRequested] = useState<PendingReadingIntent | null>(null);
  const [threadJump, setThreadJump] = useState<ThreadJump & { navigation: string }>();
  const [htmlNavigation, setHtmlNavigation] = useState<HtmlNavigation>();
  const pending = useRef<PendingReadingIntent | null>(null);
  const previous = useRef<{
    navigation: string;
    elementId: string;
    threadId?: string;
    requested: typeof requested;
    entry: ReadingEntry;
  } | null>(null);
  // The reading position yields to a navigation that scrolls (a new hash or thread, a link, a Resume), never to
  // a hash that stayed in the URL or to an older intent that was never fulfilled: those have another navigation.
  // `navigationCount` counts navigations (a revisit of the same URL is another one); a redirect that continues
  // an intent is not. `scrollIntentAt` is the count at the latest scrolling intent.
  const navigationCount = useRef(0);
  const scrollIntentAt = useRef(-1);
  const scrollIntentEpoch = useRef(0);
  const intentState = useCallback((): IntentState => {
    const explicit = requested && requested !== previous.current?.requested;
    const changed =
      currentIntent.navigation !== previous.current?.navigation || trail.entry !== previous.current?.entry;
    const candidate = explicit ? requested : changed ? currentIntent : undefined;
    const scrolling =
      candidate &&
      (explicit || !restoreEntry) &&
      (candidate.headingId !== undefined ||
        ((explicit ||
          candidate.elementId !== previous.current?.elementId ||
          candidate.threadId !== previous.current?.threadId) &&
          !!(candidate.elementId || candidate.threadId)));
    return {
      current: candidate ? !!scrolling : scrollIntentAt.current === navigationCount.current,
      epoch: scrollIntentEpoch.current,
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
  // Data/DOM changes may fulfill an existing intent, but only navigation creates one.
  useEffect(() => {
    // The router exposes the next page's address before this review unmounts.
    // Replacing here would overwrite that page's history entry.
    if (!isOwnLocation) return;
    // Navigation may start after render, before this effect writes.
    const replaceAddress = (search: ReviewSearch, hash: string) => {
      if (!ownsAddress(router.latestLocation.pathname)) return;
      void navigate({
        state: keepItemsOrigin,
        to: "/r/$reviewId",
        params: { reviewId: routeId },
        search,
        hash,
        replace: true,
      });
    };
    const current = currentIntent;
    let created = false;
    if (requested && requested !== previous.current?.requested) {
      pending.current = { ...requested };
      created = true;
    } else if (
      (current.navigation !== previous.current?.navigation || trail.entry !== previous.current?.entry) &&
      pending.current?.navigation !== current.navigation
    ) {
      pending.current = {
        ...current,
        token: {},
        restoreEntry,
        // A carried-over hash on a tab, doc or revision change is not a new thread jump.
        jumpThread:
          current.elementId !== previous.current?.elementId || current.threadId !== previous.current?.threadId,
      };
      created = true;
    }
    if (created) {
      navigationCount.current += 1;
      if (
        pending.current &&
        !pending.current.restoreEntry &&
        (pending.current.headingId !== undefined ||
          (pending.current.jumpThread && (pending.current.elementId || pending.current.threadId)))
      ) {
        scrollIntentAt.current = navigationCount.current;
        scrollIntentEpoch.current += 1;
      }
    }
    previous.current = {
      navigation: current.navigation,
      elementId: current.elementId,
      threadId: current.threadId,
      requested,
      entry: trail.entry,
    };
    const intent = pending.current;
    if (!intent || intent.navigation !== current.navigation) return;
    const complete = (capture = false) => {
      // A fulfilled jump no longer holds back the reading position; the epoch still stops retries in flight.
      // Completing it also bumps the epoch, so a restore that started before the jump finished stops. Only a
      // scrolling intent counts: completing an empty one at mount must not stop the restore.
      if (scrollIntentAt.current === navigationCount.current) {
        scrollIntentAt.current = -1;
        scrollIntentEpoch.current += 1;
      }
      pending.current = null;
      setThreadJump(undefined);
      if (capture) captureReadingPosition();
    };
    // Back/Forward owns its passage, folds and focus. Its URL target is only a fallback.
    if (intent.restoreEntry && !intent.elementId.startsWith("diff-")) {
      complete();
      return;
    }
    if (!revision || landing.pendingDoc) return;
    const opensThread =
      intent.jumpThread && !intent.reply && intent.threadId && intent.elementId === `thread-${intent.threadId}`;
    if (opensThread && intent.threadId) {
      if (threadJump?.token !== intent.token || threadJump.navigation !== current.navigation) {
        setThreadJump({ threadId: intent.threadId, token: intent.token, navigation: current.navigation });
        // Mount the destination's cards before fulfilling the scroll in the next commit.
        return;
      }
    } else if (threadJump) {
      setThreadJump(undefined);
      return;
    }
    const spotDoc = search.from !== undefined && (search.span !== undefined || hash.startsWith("block-"));
    if (
      docsVisible &&
      !missingDoc &&
      !spotDoc &&
      (search.doc !== openDoc?.path || search.view !== docView(openDoc, search.view))
    ) {
      const next: ReviewSearch = { ...search, doc: openDoc?.path, view: docView(openDoc, search.view) };
      intent.navigation = readingIntent(next, hash, seq).navigation;
      replaceAddress(next, hash);
      return;
    }
    const thread = revision.threads.find((thread) => thread.id === intent.threadId);
    if (intent.routeThread) {
      if (intent.threadId && !thread) {
        if (landing.threadId === intent.threadId) complete();
        return;
      }
      if (thread && landing.threadId === thread.id && search.tab === "comments" && search.rev === undefined) {
        const destination = threadPlaceDestination(thread, search, {
          phone: layout === "phone",
          hasDiff: diffFiles.length > 0,
          writtenTopics: writtenTopicSlugs(revision),
        });
        if (destination) {
          const next = { ...destination.search, from: search.from };
          Object.assign(intent, readingIntent(next, destination.hash, seq), { jumpThread: true });
          replaceAddress(next, destination.hash);
          return;
        }
      }
      // Placement selects the destination once for this navigation, never on a refetch.
      intent.routeThread = false;
      setHtmlNavigation(undefined);
      if (thread?.target.kind === "source-lines" && (search.tab !== "comments" || search.thread)) {
        const location = thread.placement.status === "placed" ? thread.placement.location : undefined;
        const placed =
          location?.kind === "source-lines" &&
          revision.docs.find((doc) => doc.kind === "source" && doc.path === location.path && !doc.unrendered);
        const next: ReviewSearch = {
          ...(landing.threadId ? search : leaveReviewSpot(search)),
          tab: placed ? "docs" : "comments",
          doc: placed ? placed.path : search.doc,
          view: placed ? "source" : search.view,
        };
        const nextHash = `thread-${thread.id}`;
        intent.elementId = nextHash;
        if (search.tab !== next.tab || search.doc !== next.doc || search.view !== next.view || hash !== nextHash) {
          intent.navigation = readingIntent(next, nextHash, seq).navigation;
          replaceAddress(next, nextHash);
          return;
        }
      }
      if (thread?.target.kind === "html-span" && (search.tab !== "comments" || search.thread)) {
        const location = thread.placement.status === "placed" ? thread.placement.location : undefined;
        const placed =
          location?.kind === "html-span" &&
          revision.docs.some((doc) => doc.kind === "html" && doc.path === location.path);
        const next: ReviewSearch = {
          ...(landing.threadId ? search : leaveReviewSpot(search)),
          tab: placed ? "docs" : "comments",
          doc: placed ? (openDoc?.path ?? location.path) : search.doc,
          view: placed ? docView(undefined, search.view) : search.view,
        };
        const nextHash = `thread-${thread.id}`;
        intent.elementId = placed ? `html-doc-${location.path}` : nextHash;
        if (placed) intent.block = "start";
        intent.reply ||= !placed;
        if (placed) setHtmlNavigation({ threadId: thread.id, intent, openCard: landing.threadId === thread.id });
        if (search.tab !== next.tab || search.doc !== next.doc || search.view !== next.view || hash !== nextHash) {
          // The redirect continues this intent; it does not create another one.
          intent.navigation = readingIntent(next, nextHash, seq).navigation;
          replaceAddress(next, nextHash);
          return;
        }
      }
    }
    if (intent.headingId !== undefined && docsVisible && openDoc?.kind === "html") {
      const valid = /^(0|[1-9]\d*)$/.test(intent.headingId) && openDoc.headings?.[Number(intent.headingId)];
      setFailedHeading(valid ? undefined : current.navigation);
      complete();
      return;
    }
    if (intent.headingId !== undefined || missingDoc) {
      const scroller = document.querySelector<HTMLElement>("[data-reading-scroll]");
      if (!scroller || (docsVisible && !missingDoc && !openDoc)) return;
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
        trail.entry.focus = { id: `h-${element.id}`, children: [] };
        focusReadingTarget(element);
      } else if (docsVisible && scroller) {
        scroller.scrollTop = 0;
      }
      complete(true);
      return;
    }
    if (!intent.elementId) {
      complete();
      return;
    }
    if (intent.reply) {
      if (!thread) return;
      complete();
      claimDraft(draftKey(review.id, thread.target, thread.id), search.tab === "docs" ? "reading" : "comments");
      return;
    }
    if (intent.elementId.startsWith("diff-")) {
      if (paneMode === "tabs" && hasDiff && tab !== "diff") {
        const next = { ...(landing.threadId ? search : leaveReviewSpot(search)), tab: "diff" as const };
        intent.navigation = readingIntent(next, hash, seq).navigation;
        replaceAddress(next, hash);
        return;
      }
      if (navigateDiff.current?.({ elementId: intent.elementId })) complete(intent.jumpThread);
      return;
    }
    const element = appElementId(intent.elementId) ? document.getElementById(intent.elementId) : null;
    if (!element) return;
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
  });
  return { requested, threadJump, htmlNavigation, intentState, navigateReading };
}

export type ReadingNavigation = ReturnType<typeof useReadingIntent>;
