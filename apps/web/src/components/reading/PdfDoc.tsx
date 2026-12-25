import { LIMITS, PDF_MARK_LIMIT, type PdfPageTarget, type ThreadView } from "@recense/contract";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { focusEndsCommentOffer, useCommentSurface } from "../../lib/comment-offer.tsx";
import { claimDraft, useDraftClaim } from "../../lib/composer-owner.ts";
import { docTitle } from "../../lib/doc-navigation.ts";
import type { PdfResource } from "../../lib/doc-view.ts";
import { draftKey, listDrafts, subscribeDrafts } from "../../lib/drafts.ts";
import { useLayout } from "../../lib/layout.ts";
import { useReadOnlyReview } from "../../lib/read-only-review.ts";
import { useCommentsSheetResolution } from "../../lib/use-thread-resolution.ts";
import { Composer } from "../threads/Composer.tsx";
import { ThreadCard } from "../threads/ThreadCard.tsx";
import { Button } from "../ui/Button.tsx";
import { Sheet } from "../ui/Sheet.tsx";
import type { ReaderProps } from "./BlockReader.tsx";
import type { HtmlNavigation } from "./HtmlDocFrame.tsx";
import { PdfFrame } from "./PdfFrame.tsx";

function pdfComments(threads: ThreadView[], path: string, pages: number) {
  const rows = threads
    .flatMap((thread) => {
      const { placement } = thread;
      const location = placement.status === "placed" ? placement.location : thread.target;
      if (location.kind !== "pdf-page" || location.path !== path) return [];
      const { page } = location;
      // The server can place a page without knowing how many pages the PDF has.
      const shown: ThreadView =
        placement.status === "placed" && pages > 0 && page > pages
          ? { ...thread, placement: { status: "unplaced", reason: "block-gone" } }
          : thread;
      return [{ thread: shown, page, placed: shown.placement.status === "placed" }];
    })
    .sort((a, b) => a.page - b.page);
  const counts = new Map<number, number>();
  for (const { thread, page, placed } of rows) {
    if (placed && thread.state !== "resolved") counts.set(page, (counts.get(page) ?? 0) + 1);
  }
  // The frame protocol bounds the markers. The sheet always lists every thread.
  const marks = [...counts]
    .slice(0, PDF_MARK_LIMIT)
    .map(([page, count]) => ({ page, count: Math.min(count, LIMITS.commentsPerHandoff) }));
  return { rows, marks };
}

export function PdfDoc({
  doc,
  reviewId,
  revision,
  threads,
  topics,
  changedBlocks,
  navigation,
  composerOpen,
  commentsOpen,
  onCommentsOpenChange,
  returnFocus,
}: ReaderProps & {
  doc: PdfResource;
  navigation?: HtmlNavigation;
  composerOpen?: boolean;
  commentsOpen: boolean;
  onCommentsOpenChange: (open: boolean) => void;
  returnFocus: () => HTMLElement | null;
}) {
  const { path } = doc;
  const phone = useLayout() === "phone";
  const readOnly = useReadOnlyReview();
  const root = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const { offer, propose, dismiss, bar } = useCommentSurface(root);
  const [picked, setPicked] = useState<number | null>(null);
  const [formTarget, setFormTarget] = useState<PdfPageTarget | null>(null);
  const [pages, setPages] = useState(0);
  const [goto, setGoto] = useState<{ page: number; seq: number }>();
  const [focusId, setFocusId] = useState<string>();
  const initialFocus = useRef<HTMLElement>(null);
  const sheetTitle = useRef<HTMLSpanElement>(null);
  const existingCards = useRef(new Set<string>());
  const { rows, marks } = useMemo(() => pdfComments(threads, path, pages), [threads, path, pages]);
  const replyClaim = useDraftClaim(
    rows.map(({ thread }) => draftKey(reviewId, thread.target, thread.id)),
    "reading",
  );
  const savedPages = JSON.parse(
    useSyncExternalStore(subscribeDrafts, () =>
      JSON.stringify(
        readOnly
          ? []
          : listDrafts(reviewId).flatMap(({ threadId, target }) =>
              !threadId && target?.kind === "pdf-page" && target.path === path ? [target.page] : [],
            ),
      ),
    ),
  ) as number[];

  useEffect(() => {
    if (replyClaim) onCommentsOpenChange(true);
  }, [replyClaim, onCommentsOpenChange]);
  useLayoutEffect(() => {
    if (!offer) return;
    if (readOnly || commentsOpen || composerOpen) {
      dismiss();
      return;
    }
    const outside = (event: Event) => {
      if (event.target instanceof Node && !bar.current?.contains(event.target) && !root.current?.contains(event.target))
        dismiss();
    };
    const focus = (event: FocusEvent) => {
      if (focusEndsCommentOffer(event.target)) outside(event);
    };
    document.addEventListener("pointerup", outside, true);
    document.addEventListener("focusin", focus, true);
    return () => {
      document.removeEventListener("pointerup", outside, true);
      document.removeEventListener("focusin", focus, true);
    };
  }, [offer, readOnly, commentsOpen, composerOpen, dismiss, bar]);

  const jump = useCallback((page: number) => {
    setGoto((previous) => ({ page, seq: (previous?.seq ?? 0) + 1 }));
  }, []);
  const lastNavigation = useRef<HtmlNavigation>(undefined);
  useEffect(() => {
    if (!pages || !navigation || navigation === lastNavigation.current) return;
    const row = rows.find(({ thread }) => thread.id === navigation.threadId);
    if (!row) return;
    lastNavigation.current = navigation;
    if (row.placed) jump(row.page);
    if (navigation.openCard) {
      setFocusId(row.thread.id);
      onCommentsOpenChange(true);
    }
  }, [navigation, pages, rows, jump, onCommentsOpenChange]);

  const focusCard = useCallback((container: HTMLDivElement | null) => {
    const card = container?.querySelector<HTMLElement>("[data-thread-card]") ?? null;
    if (card) card.tabIndex = -1;
    initialFocus.current = card;
  }, []);
  function compose(page: number) {
    const target = { kind: "pdf-page", path, page } as const;
    // The composer reports a save without a thread id. Only a new card on this page can receive focus.
    existingCards.current = new Set(rows.map(({ thread }) => `thread-${thread.id}`));
    claimDraft(draftKey(reviewId, target), "reading");
    setFocusId(undefined);
    setFormTarget(target);
    dismiss();
    onCommentsOpenChange(true);
  }
  function composerFocus(saved: boolean) {
    const sheet = sheetTitle.current?.closest<HTMLElement>('[role="dialog"]') ?? null;
    if (!saved || !sheet || !formTarget) return sheet;
    const cards = sheet.querySelectorAll<HTMLElement>(`[data-pdf-page="${formTarget.page}"] [data-thread-card]`);
    const card = Array.from(cards).findLast((element) => !existingCards.current.has(element.id));
    if (card) card.tabIndex = -1;
    return card ?? sheet;
  }
  function pick(page: number, keyboard: boolean) {
    if (composerOpen || commentsOpen || focusEndsCommentOffer(document.activeElement)) return;
    setPicked(page);
    propose({
      kind: "pick",
      noun: "page",
      focus: keyboard || undefined,
      quote: `Page ${page}`,
      cancel: () => dismiss(),
      comment: () => compose(page),
      returnFocus: () => frame.current ?? root.current,
    });
  }
  function mark(page: number) {
    if (commentsOpen || composerOpen || formTarget) return;
    if (!root.current || root.current.closest("[hidden], [inert]")) return;
    if (!marks.some((mark) => mark.page === page)) return;
    const row = rows.find((row) => row.page === page && row.placed);
    if (!row) return;
    dismiss();
    setFocusId(row.thread.id);
    onCommentsOpenChange(true);
  }
  function changeSheet(open: boolean) {
    if (!open) {
      setFocusId(undefined);
      setFormTarget(null);
    }
    onCommentsOpenChange(open);
  }
  const sheetResolution = useCommentsSheetResolution(
    () => changeSheet(false),
    () => frame.current ?? root.current,
    returnFocus,
  );
  return (
    <div ref={root} id={`doc-${path}`} tabIndex={-1} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <PdfFrame
        key={doc.url}
        ref={frame}
        title={docTitle(doc)}
        url={doc.url}
        commenting={!readOnly}
        picked={offer ? picked : null}
        marks={marks}
        goto={goto}
        onLoaded={setPages}
        onPick={pick}
        onMark={mark}
      />
      <Sheet
        title={<span ref={sheetTitle}>Comments</span>}
        side={phone ? "bottom" : "right"}
        open={commentsOpen}
        initialFocus={initialFocus}
        onOpenChange={changeSheet}
        returnFocus={sheetResolution.returnFocus}
      >
        {rows.map(({ thread, page, placed }) => (
          <div
            key={thread.id}
            data-pdf-page={page}
            className="space-y-2"
            ref={focusId === thread.id ? focusCard : undefined}
          >
            {placed && (
              <Button
                onClick={() => {
                  jump(page);
                  if (phone) changeSheet(false);
                }}
              >
                Show page {page}
              </Button>
            )}
            <ThreadCard
              reviewId={reviewId}
              revision={revision}
              changedBlocks={changedBlocks}
              thread={thread}
              onResolved={sheetResolution.onResolved}
              topics={topics}
            />
          </div>
        ))}
        {!rows.length && <p>No comments on this PDF yet.</p>}
        {!formTarget &&
          !composerOpen &&
          savedPages.map((page) => (
            <Button key={page} onClick={() => compose(page)}>
              Resume page {page} comment
            </Button>
          ))}
        {!readOnly && formTarget && !composerOpen && (
          <Composer
            inline
            reviewId={reviewId}
            revision={revision}
            target={formTarget}
            topics={topics}
            onSaved={() => setFormTarget(null)}
            onCancel={() => setFormTarget(null)}
            returnFocus={composerFocus}
          />
        )}
      </Sheet>
    </div>
  );
}
