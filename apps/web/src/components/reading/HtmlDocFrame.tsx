import { type DocHeading, type HtmlDocChanges, type HtmlSpanTarget, RepoUrl } from "@recense/contract";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { focusEndsCommentOffer, useCommentSurface } from "../../lib/comment-offer.tsx";
import { claimDraft, useDraftClaim } from "../../lib/composer-owner.ts";
import { draftKey, listDrafts, subscribeDrafts } from "../../lib/drafts.ts";
import {
  type DiagramJob,
  type DocNavigation,
  FrameToParent,
  type HtmlPosition,
  type ParentToFrame,
} from "../../lib/frame-messages.ts";
import { useLayout, useMedia } from "../../lib/layout.ts";
import { useLayoutPreferences } from "../../lib/layout-store.ts";
import { useReadOnlyReview } from "../../lib/read-only-review.ts";
import { focusReadingTarget } from "../../lib/reading-focus.ts";
import { loadReadingPosition, saveReadingPosition } from "../../lib/reading-position.ts";
import { paragraphHint, parseShortcut, shortcutHint } from "../../lib/shortcuts.ts";
import { pickedTheme, themeColors, useResolvedTheme, useThemeState } from "../../lib/theme.ts";
import type { PassageJump } from "../../lib/use-link-landing.ts";
import type { ReadingEntry } from "../../lib/use-reading-trail.ts";
import { useShortcutKeys } from "../../lib/use-shortcut.tsx";
import { Composer } from "../threads/Composer.tsx";
import { ThreadCard } from "../threads/ThreadCard.tsx";
import { Button } from "../ui/Button.tsx";
import { Sheet } from "../ui/Sheet.tsx";
import type { ReaderProps } from "./BlockReader.tsx";
import { HtmlDiagramRenderer } from "./HtmlDiagramRenderer.tsx";
import { Lightbox } from "./Lightbox.tsx";
import { visibleReadingArea } from "./reader-thread-ranges.ts";
import type { LightboxSubject } from "./screenshots.ts";
import { ThreadPopover } from "./ThreadPopover.tsx";
import { useHtmlThreads } from "./use-html-threads.ts";

export type HtmlNavigation = { threadId: string; intent: unknown; openCard?: boolean };
export function HtmlDocFrame({
  path,
  contentUrl,
  repoUrl,
  images = [],
  look,
  colorScheme,
  reviewId,
  revision,
  threads,
  topics,
  changedBlocks,
  changes,
  navigation,
  docNavigation,
  jump,
  onNavigate,
  composerOpen = false,
  headings = [],
  docPaths = [],
  reading,
  onPosition,
  commentsOpen = false,
  onCommentsOpenChange = () => {},
  returnFocus,
}: ReaderProps & {
  path: string;
  contentUrl: string;
  repoUrl?: string | null;
  changes?: HtmlDocChanges;
  images?: readonly string[];
  look?: "recense" | "custom";
  colorScheme?: "light";
  navigation?: HtmlNavigation;
  docNavigation?: DocNavigation;
  jump?: PassageJump;
  onNavigate?: (navigation: DocNavigation) => void;
  composerOpen?: boolean;
  headings?: readonly DocHeading[];
  docPaths?: string[];
  reading?: { key: string; entry: ReadingEntry; returning: boolean; target?: string; visit: unknown };
  onPosition?: (position: HtmlPosition) => void;
  commentsOpen?: boolean;
  onCommentsOpenChange?: (open: boolean) => void;
  returnFocus?: () => HTMLElement | null;
}) {
  const parsedRepo = RepoUrl.safeParse(repoUrl);
  const checkedRepoUrl = parsedRepo.success ? parsedRepo.data : undefined;
  const readOnly = useReadOnlyReview();
  const phone = useLayout() === "phone";
  const binding = useShortcutKeys()["thread.comment"];
  const commentBinding = phone ? null : binding;
  const wide = useMedia("(min-width: 768px)");
  const { readingWidth, proseSize, codePx, changes: level } = useLayoutPreferences();
  const recenseLook = look === "recense";
  const lightOnly = colorScheme === "light";
  const resolvedTheme = useResolvedTheme();
  const mode = lightOnly ? "light" : resolvedTheme;
  const custom = pickedTheme(useThemeState());
  const colors = JSON.stringify(
    recenseLook && custom && (!lightOnly || custom.base === "light") ? themeColors(custom) : { scales: {}, tokens: {} },
  );
  const currentMode = useRef(mode);
  useLayoutEffect(() => {
    currentMode.current = mode;
  }, [mode]);
  const frameSrc = useCallback(
    (fragment?: string) =>
      `${contentUrl}${recenseLook && !lightOnly ? `?theme=${currentMode.current}` : ""}${fragment === undefined ? "" : `#${encodeURIComponent(fragment)}`}`,
    [contentUrl, recenseLook, lightOnly],
  );
  const width = recenseLook ? readingWidth : undefined;
  const prose = recenseLook ? proseSize : undefined;
  const code = recenseLook ? codePx : undefined;
  const savedDrafts = JSON.parse(
    useSyncExternalStore(subscribeDrafts, () =>
      JSON.stringify(
        (readOnly ? [] : listDrafts(reviewId)).filter(
          (draft) => !draft.threadId && draft.target?.kind === "html-span" && draft.target.path === path,
        ),
      ),
    ),
  ) as ReturnType<typeof listDrafts>;
  const frame = useRef<HTMLIFrameElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const { offer, currentOffer, propose, dismiss, bar } = useCommentSurface(root);
  const loads = useRef(0);
  const gone = useRef(false);
  const [away, setAway] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [src, setSrc] = useState(() => frameSrc());
  const linkedPassage = jump?.path === path ? jump : undefined;
  // Decide whether to jump from the position saved when this visit began.
  const captureEntry = () => ({ reading, saved: reading?.entry.positions.get(reading.key) });
  const [arrival, setArrival] = useState(captureEntry);
  if (
    arrival.reading?.entry !== reading?.entry ||
    arrival.reading?.key !== reading?.key ||
    arrival.reading?.visit !== reading?.visit
  )
    setArrival(captureEntry());
  const entrySaved = arrival.saved;
  const restoringEntry = reading?.returning && entrySaved !== undefined && (entrySaved !== null || !linkedPassage);
  const passage = restoringEntry ? undefined : linkedPassage;
  const entry = reading?.entry;
  const sentEntry = useRef<ReadingEntry>(undefined);
  const sentJump = useRef<PassageJump>(undefined);
  const awaitingJump = useRef<PassageJump>(undefined);
  const readyNow = useRef(false);
  const repoSent = useRef(false);
  const [ready, setReady] = useState(0);
  const hasOffer = offer !== null;
  const [formTarget, setFormTarget] = useState<HtmlSpanTarget | null>(null);
  const composing = formTarget !== null;
  const [show, setShow] = useState<HtmlNavigation>();
  const linkedCard = useRef<HTMLButtonElement>(null);
  const [gallery, setGallery] = useState<{ items: LightboxSubject[]; index: number } | null>(null);
  const [diagramJob, setDiagramJob] = useState<DiagramJob | null>(null);
  const closeGallery = useCallback(() => setGallery(null), []);
  const lastScroll = useRef<HtmlNavigation | undefined>(undefined);
  const latestDismiss = useRef(dismiss);
  useLayoutEffect(() => {
    latestDismiss.current = dismiss;
  }, [dismiss]);
  useEffect(() => {
    if (!docNavigation) return;
    setSrc(frameSrc(docNavigation.fragment));
    setReady(0);
    setAway(false);
    setShow(undefined);
    setGeneration((value) => value + 1);
  }, [frameSrc, docNavigation]);
  const placed = threads
    .filter(
      (thread) =>
        thread.placement.status === "placed" &&
        thread.placement.location.kind === "html-span" &&
        thread.placement.location.path === path,
    )
    .sort((a, b) => {
      const start = (thread: typeof a) =>
        thread.placement.status === "placed" && thread.placement.location.kind === "html-span"
          ? thread.placement.location.start
          : 0;
      return start(a) - start(b);
    });
  const docThreads = [
    ...placed,
    ...threads.filter(
      (thread) =>
        thread.placement.status !== "placed" && thread.target.kind === "html-span" && thread.target.path === path,
    ),
  ];
  const anchors = JSON.stringify(
    placed.flatMap((thread) =>
      thread.target.kind === "html-span"
        ? [
            {
              threadId: thread.id,
              quote: thread.target.quote,
              prefix: thread.target.prefix,
              suffix: thread.target.suffix,
            },
          ]
        : [],
    ),
  );
  const post = useCallback((message: ParentToFrame) => {
    if (readyNow.current && !gone.current) frame.current?.contentWindow?.postMessage(message, "*");
  }, []);
  const highlighted = useRef(new Set<string>());
  const {
    openId,
    openCount,
    thread: openThread,
    rect,
    popover,
    index,
    total,
    step,
    open,
    close: closeThread,
    reportRect,
  } = useHtmlThreads({
    root,
    placed,
    enabled: !!ready && !away && !commentsOpen && !composerOpen,
    post,
    highlighted,
  });
  const replyClaim = useDraftClaim(
    placed.filter((thread) => thread.id !== openId).map((thread) => draftKey(reviewId, thread.target, thread.id)),
    "reading",
  );
  useEffect(() => {
    if (replyClaim) onCommentsOpenChange(true);
  }, [replyClaim, onCommentsOpenChange]);
  // A parent-requested src change mounts a fresh window and starts its load baseline.
  const mountFrame = useCallback(
    (element: HTMLIFrameElement | null) => {
      frame.current = element;
      if (element) {
        highlighted.current.clear();
        latestDismiss.current();
        setGallery(null);
        setDiagramJob(null);
        loads.current = 0;
        gone.current = false;
        readyNow.current = false;
        closeThread();
        repoSent.current = false;
        sentJump.current = awaitingJump.current = undefined;
      }
    },
    [closeThread],
  );
  const postJump = useCallback(() => {
    if (!readyNow.current || gone.current || !frame.current?.contentWindow) return;
    if (sentJump.current === passage && (!passage || sentEntry.current === entry)) return;
    if (passage) {
      // Replies carry only a boolean. Finish the previous request before sending a different passage.
      if (awaitingJump.current) return;
      awaitingJump.current = passage;
      post({ type: "recense:jump", ...passage.fingerprint });
    } else {
      post({ type: "recense:jump-clear" });
    }
    sentEntry.current = entry;
    sentJump.current = passage;
  }, [entry, passage, post]);
  const retireSelection = useCallback(() => {
    dismiss();
    post({ type: "recense:clear-selection" });
  }, [post, dismiss]);
  useEffect(() => {
    if (readOnly) return;
    // A touch selection may still be settling in the frame before its first anchor arrives.
    const outsideFrameAndBar = (event: Event) => {
      if (event.target === frame.current || (event.target instanceof Node && bar.current?.contains(event.target)))
        return;
      retireSelection();
    };
    const onFocusIn = (event: FocusEvent) => {
      if (focusEndsCommentOffer(event.target, !!currentOffer())) outsideFrameAndBar(event);
    };
    document.addEventListener("pointerup", outsideFrameAndBar, true);
    document.addEventListener("focusin", onFocusIn, true);
    return () => {
      document.removeEventListener("pointerup", outsideFrameAndBar, true);
      document.removeEventListener("focusin", onFocusIn, true);
    };
  }, [readOnly, retireSelection, currentOffer, bar]);
  useEffect(() => {
    if (readOnly || !hasOffer) return;
    const onSelectionChange = () => {
      if (document.activeElement === frame.current) return;
      const selection = document.getSelection();
      if (selection && !selection.isCollapsed && !bar.current?.contains(selection.anchorNode)) retireSelection();
    };
    document.addEventListener("selectionchange", onSelectionChange);
    return () => document.removeEventListener("selectionchange", onSelectionChange);
  }, [readOnly, hasOffer, retireSelection, bar]);
  useLayoutEffect(() => {
    if (hasOffer && (readOnly || composerOpen || (composing && commentsOpen))) retireSelection();
  }, [hasOffer, readOnly, composerOpen, composing, commentsOpen, retireSelection]);
  const markAway = useCallback(() => {
    gone.current = true;
    readyNow.current = false;
    highlighted.current.clear();
    closeThread();
    setAway(true);
    setGallery(null);
    setDiagramJob(null);
    setReady(0);
    dismiss();
  }, [dismiss, closeThread]);
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (gone.current || !frame.current?.contentWindow || event.source !== frame.current.contentWindow) return;
      const parsed = FrameToParent.safeParse(event.data);
      if (!parsed.success) return;
      if (parsed.data.type === "recense:ready") {
        if (readyNow.current) {
          markAway();
          return;
        }
        readyNow.current = true;
        setReady((value) => value + 1);
      } else if (parsed.data.type === "recense:jumped") {
        const pending = awaitingJump.current;
        if (!readyNow.current || !pending) return;
        awaitingJump.current = undefined;
        if (pending === passage && sentJump.current === passage) pending.onResult(parsed.data.found);
        postJump();
      } else if (parsed.data.type === "recense:issue") {
        if (readyNow.current && checkedRepoUrl)
          window.open(
            String(new URL(`${checkedRepoUrl}/issues/${parsed.data.number}`)),
            "_blank",
            "noopener,noreferrer",
          );
      } else if (parsed.data.type === "recense:position") {
        if (!readyNow.current || (parsed.data.heading !== null && !headings[parsed.data.heading])) return;
        const position = { heading: parsed.data.heading, fraction: parsed.data.fraction };
        onPosition?.(position);
        if (reading && !readOnly) {
          const anchor =
            position.heading === null ? null : { id: `h-${position.heading}`, fraction: position.fraction };
          reading.entry.positions.set(reading.key, anchor);
          saveReadingPosition(reading.key, anchor);
        }
      } else if (parsed.data.type === "recense:diagrams") {
        if (readyNow.current) setDiagramJob(parsed.data);
      } else if (parsed.data.type === "recense:image") {
        if (!readyNow.current) return;
        const allowed = new Set(images);
        const clicked = parsed.data.images[parsed.data.index];
        const prefix = /^\/content\/[A-Za-z0-9_-]+\//.exec(contentUrl)?.[0];
        if (!clicked || !allowed.has(clicked.path) || !prefix) return;
        const kept = parsed.data.images.filter((image) => allowed.has(image.path));
        setGallery({
          items: kept.map(({ path, caption }) => ({
            kind: "image",
            src: prefix + path.split("/").map(encodeURIComponent).join("/"),
            caption: caption || "Screenshot",
          })),
          index: kept.indexOf(clicked),
        });
      } else if (parsed.data.type === "recense:navigate") {
        if (openId) closeThread();
        onNavigate?.(parsed.data);
      } else if (!readyNow.current) return;
      else if (parsed.data.type === "recense:thread-click") {
        if (parsed.data.threadId === null) closeThread();
        else open(parsed.data.threadId, false);
      } else if (parsed.data.type === "recense:thread-rect") reportRect(parsed.data.threadId, parsed.data.rect);
      else if (parsed.data.type === "recense:deselect") dismiss("selection");
      else if (parsed.data.type === "recense:unpick") dismiss("pick");
      else if (!readOnly) {
        if (parsed.data.type !== "recense:comment" && focusEndsCommentOffer(document.activeElement)) {
          retireSelection();
          return;
        }
        if (composerOpen || (composing && commentsOpen)) return;
        if (parsed.data.type === "recense:comment") {
          currentOffer()?.comment?.();
          return;
        }
        if (parsed.data.type === "recense:ambiguous") {
          propose({
            kind: "selection",
            quote: "",
            error: "This text appears more than once. Select a longer passage.",
            cancel: retireSelection,
            returnFocus: () => root.current,
          });
          return;
        }
        const { quote, prefix, suffix } = parsed.data;
        const target: HtmlSpanTarget = { kind: "html-span", path, quote, prefix, suffix };
        propose({
          kind: parsed.data.type === "recense:pick" ? "pick" : "selection",
          quote,
          link: { reviewId, revision, spot: target },
          cancel: retireSelection,
          comment: () => {
            claimDraft(draftKey(reviewId, target), "reading");
            setFormTarget(target);
            retireSelection();
            onCommentsOpenChange(true);
          },
          returnFocus: () => root.current,
        });
      }
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [
    readOnly,
    path,
    contentUrl,
    checkedRepoUrl,
    closeThread,
    open,
    openId,
    reportRect,
    passage,
    postJump,
    images,
    composing,
    commentsOpen,
    composerOpen,
    onNavigate,
    headings,
    reading,
    onPosition,
    markAway,
    currentOffer,
    propose,
    dismiss,
    retireSelection,
    reviewId,
    revision,
    onCommentsOpenChange,
  ]);
  useEffect(() => {
    if (!ready) return;
    if (width !== undefined && prose !== undefined && code !== undefined)
      post({ type: "recense:layout", wide, width, prose, code });
    else post({ type: "recense:layout", wide });
  }, [ready, wide, width, prose, code, post]);
  useEffect(() => {
    if (ready && recenseLook) post({ type: "recense:theme", mode, ...JSON.parse(colors) });
  }, [ready, recenseLook, mode, colors, post]);
  useEffect(() => {
    if (ready)
      post({
        type: "recense:commenting",
        enabled: !readOnly,
        key: parseShortcut(commentBinding),
        hint: paragraphHint(shortcutHint(commentBinding).kbd),
      });
  }, [ready, readOnly, commentBinding, post]);
  useEffect(() => {
    if (!ready || !readyNow.current || gone.current || repoSent.current || !checkedRepoUrl) return;
    post({ type: "recense:repo", url: checkedRepoUrl });
    repoSent.current = true;
  }, [ready, checkedRepoUrl, post]);
  useEffect(() => {
    if (!ready || !readyNow.current || gone.current || !frame.current?.contentWindow) return;
    const message = { type: "recense:highlight", anchors: JSON.parse(anchors) } as const;
    post(message);
    highlighted.current = new Set(message.anchors.map((anchor: { threadId: string }) => anchor.threadId));
  }, [ready, anchors, post]);
  const paths = JSON.stringify(docPaths);
  const changedParts = JSON.stringify(changes);
  useEffect(() => {
    if (ready && !gone.current && changedParts !== undefined)
      post({ type: "recense:changed", ...JSON.parse(changedParts), level });
  }, [ready, changedParts, level, post]);
  const handledPosition = useRef<{ reading: typeof reading; window: Window | null } | undefined>(undefined);
  useEffect(() => {
    if (ready && !gone.current) post({ type: "recense:docs", paths: JSON.parse(paths) });
  }, [ready, paths, post]);
  useEffect(() => {
    if (readOnly || !ready || gone.current || !reading || passage) return;
    const currentWindow = frame.current?.contentWindow ?? null;
    const previous = handledPosition.current;
    if (previous?.reading === reading && previous.window === currentWindow) return;
    handledPosition.current = { reading, window: currentWindow };
    const target =
      reading.target !== undefined && /^(0|[1-9]\d*)$/.test(reading.target) ? Number(reading.target) : undefined;
    const saved = restoringEntry
      ? reading.entry.positions.get(reading.key)
      : reading.target !== undefined
        ? target !== undefined
          ? { id: `h-${target}`, fraction: 0 }
          : null
        : navigation || docNavigation
          ? null
          : loadReadingPosition(reading.key);
    if (saved && /^h-(0|[1-9]\d*)$/.test(saved.id)) {
      const index = Number(saved.id.slice(2));
      const heading = headings[index];
      if (heading) {
        const picking = !restoringEntry && reading.target !== undefined;
        if (picking) {
          reading.entry.positions.delete(reading.key);
          reading.entry.focus = { id: `h-${index}`, children: [] };
        }
        post({
          type: "recense:goto",
          heading: index,
          label: heading.text,
          ...(picking ? {} : { fraction: saved.fraction }),
        });
        if (reading.target !== undefined || (restoringEntry && reading.entry.focus)) focusReadingTarget(frame.current);
        return;
      }
    }
    // An explicit top or missing target must also reset an already mounted frame.
    if (previous && previous.reading !== reading && ((restoringEntry && !saved) || reading.target !== undefined)) {
      setSrc(frameSrc());
      setReady(0);
      setGeneration((value) => value + 1);
    }
    if (!navigation && !docNavigation) reading.entry.positions.set(reading.key, null);
  }, [readOnly, ready, reading, headings, navigation, docNavigation, post, frameSrc, passage, restoringEntry]);
  useEffect(() => {
    setShow(navigation);
  }, [navigation]);
  useEffect(() => {
    if (navigation?.openCard) onCommentsOpenChange(true);
  }, [navigation, onCommentsOpenChange]);
  useEffect(() => {
    if (
      !ready ||
      gone.current ||
      reading?.target !== undefined ||
      restoringEntry ||
      !show ||
      lastScroll.current === show ||
      !placed.some((thread) => thread.id === show.threadId)
    )
      return;
    frame.current?.contentWindow?.postMessage({ type: "recense:scroll", threadId: show.threadId }, "*");
    lastScroll.current = show;
  }, [ready, show, placed, reading, restoringEntry]);
  useEffect(() => {
    if (ready) postJump();
  }, [ready, postJump]);
  const close = () => {
    setFormTarget(null);
    dismiss();
  };
  return (
    <div ref={root} tabIndex={-1} className="em-html-doc" id={`html-doc-${path}`}>
      <div className="em-html-frame">
        <iframe
          ref={mountFrame}
          key={generation}
          sandbox="allow-scripts"
          src={src}
          title={path}
          referrerPolicy="no-referrer"
          className={`h-full min-h-0 w-full border-0 ${look === "recense" && colorScheme !== "light" ? "bg-reading" : "bg-[#fff]"}`}
          onLoad={() => {
            if (++loads.current <= 1) return;
            markAway();
          }}
        />
        {openThread && (phone || rect !== undefined) && (
          <ThreadPopover
            thread={openThread}
            focusKey={openCount}
            reviewId={reviewId}
            revision={revision}
            topics={topics}
            changedBlocks={changedBlocks}
            root={root}
            popover={popover}
            index={index}
            total={total}
            step={step}
            close={closeThread}
            returnFocus={() => root.current}
            layout={rect}
            anchor={() => {
              const container = frame.current?.parentElement;
              if (!container || !frame.current || !root.current) return;
              const box = frame.current.getBoundingClientRect();
              const reading = visibleReadingArea(root.current);
              const area = { top: Math.max(reading.top, box.top), bottom: Math.min(reading.bottom, box.bottom) };
              return {
                container,
                area,
                rect: rect
                  ? new DOMRect(box.left + rect.left, box.top + rect.top, rect.width, rect.height)
                  : new DOMRect(box.left, area.top, 0, 0),
              };
            }}
          />
        )}
      </div>
      {gallery && <Lightbox gallery={gallery} onClose={closeGallery} />}
      {diagramJob && ready && !away ? (
        <HtmlDiagramRenderer key={generation} job={diagramJob} look={look} post={post} />
      ) : null}
      {away && (
        <div role="status" className="space-y-2">
          <p>This doc navigated away.</p>
          <Button
            onClick={() => {
              setSrc(frameSrc());
              setAway(false);
              setReady(0);
              lastScroll.current = undefined;
              setGeneration((value) => value + 1);
            }}
          >
            Reload {path}
          </Button>
        </div>
      )}
      <Sheet
        side={phone ? "bottom" : "right"}
        title="Comments"
        open={commentsOpen}
        initialFocus={linkedCard}
        onOpenChange={onCommentsOpenChange}
        returnFocus={returnFocus}
      >
        {docThreads.map((thread) => (
          <div key={thread.id} className="space-y-2">
            {thread.placement.status === "placed" && (
              <Button
                ref={navigation?.openCard && thread.id === navigation.threadId ? linkedCard : undefined}
                onClick={() => {
                  if (phone) onCommentsOpenChange(false);
                  if (ready) post({ type: "recense:scroll", threadId: thread.id });
                  else if (!gone.current) setShow({ threadId: thread.id, intent: {} });
                }}
              >
                Show in doc
              </Button>
            )}
            <ThreadCard
              reviewId={reviewId}
              revision={revision}
              changedBlocks={changedBlocks}
              thread={thread}
              topics={topics}
            />
          </div>
        ))}
        {!docThreads.length && <p>No comments on this doc yet.</p>}
        {!composing &&
          savedDrafts.map((draft) => (
            <Button
              key={draft.key}
              onClick={() => {
                if (draft.target?.kind !== "html-span") return;
                setFormTarget(draft.target);
                dismiss();
                claimDraft(draft.key, "reading");
              }}
            >
              Resume selection comment
            </Button>
          ))}
        {!readOnly && formTarget && !composerOpen && (
          <Composer
            reviewId={reviewId}
            revision={revision}
            target={formTarget}
            topics={topics}
            onSaved={close}
            onCancel={close}
            returnFocus={() => returnFocus?.() ?? root.current}
          />
        )}
      </Sheet>
    </div>
  );
}
