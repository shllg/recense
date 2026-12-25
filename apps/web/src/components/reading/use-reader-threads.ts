import { type RefObject, use, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { registerCommentRanges } from "../../lib/comment-highlights.ts";
import { hasOpenOverlay } from "../../lib/shortcuts.ts";
import { consumeEscape, keyAlreadyHandled } from "../../lib/tooltip-escape.ts";
import { useShortcut } from "../../lib/use-shortcut.tsx";
import type { ThreadJump } from "./BlockThreads.tsx";
import { ReaderRendered } from "./reader-rendered.ts";
import {
  type PlacedThreads,
  passageTop,
  type ReaderThread,
  readerThreadRanges,
  revealThread,
  type ThreadChip,
  threadAtPoint,
  threadChips,
  visibleReadingArea,
} from "./reader-thread-ranges.ts";

export function useReaderThreads({
  root,
  blockThreads,
  topicThreads,
  reviewId,
  revision,
  activeThreadId,
  threadJump,
  composing,
}: {
  root: RefObject<HTMLDivElement | null>;
  blockThreads: PlacedThreads;
  topicThreads: PlacedThreads;
  reviewId: string;
  revision: number;
  activeThreadId?: string;
  threadJump?: ThreadJump;
  composing: boolean;
}) {
  const [entries, setEntries] = useState<ReaderThread[]>([]);
  const rendered = use(ReaderRendered);
  const [chips, setChips] = useState<ThreadChip[]>([]);
  const [openId, setOpenId] = useState<string>();
  const [handled, setHandled] = useState<object>();
  const registration = useRef<ReturnType<typeof registerCommentRanges>>(undefined);
  const chipsRef = useRef(new Map<string, HTMLButtonElement>());
  const popover = useRef<HTMLDivElement>(null);
  const pendingReveal = useRef<string | undefined>(undefined);
  // A control outside the passage and its chip that opened the view, such as a Changed marker.
  const opener = useRef<HTMLElement | undefined>(undefined);
  const wasComposing = useRef(composing);
  const openEntry = entries.find((entry) => entry.thread.id === openId);
  // The route completes the intent in the commit after delivering it. Mount the card in that commit.
  if (threadJump && threadJump.token !== handled && entries.some((entry) => entry.thread.id === threadJump.threadId)) {
    setHandled(threadJump.token);
    setOpenId(threadJump.threadId);
    pendingReveal.current = threadJump.threadId;
  }
  const measure = useCallback(() => {
    if (root.current) setChips(threadChips(entries, root.current));
  }, [entries, root]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: A review/revision change retires even shared cached ranges.
  useLayoutEffect(() => {
    if (!root.current) return;
    const mapped = readerThreadRanges(root.current, blockThreads, topicThreads);
    setEntries(mapped.entries);
    const value = registerCommentRanges(mapped.highlights);
    registration.current = value;
    return () => {
      value?.unregister();
      registration.current = undefined;
    };
  }, [root, blockThreads, topicThreads, reviewId, revision]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: A new thread entry can mount the card a pending route jump waits for.
  useEffect(() => {
    rendered?.();
  }, [entries, rendered]);
  useLayoutEffect(() => registration.current?.setActiveThread(activeThreadId, openId));
  useLayoutEffect(() => {
    if (!root.current) return;
    if (handled && openEntry && pendingReveal.current === openEntry.thread.id) {
      revealThread(openEntry, root.current);
      pendingReveal.current = undefined;
      opener.current = undefined;
    }
    measure();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(root.current);
    for (const entry of entries) observer?.observe(entry.element);
    // Folds keep their content mounted. hidden/open mutations also cover browser Find and glossary navigation.
    // Switching viewports or pair modes can change which captions are visible without resizing the block.
    const visibility = new MutationObserver(measure);
    visibility.observe(root.current, {
      subtree: true,
      attributes: true,
      attributeFilter: ["hidden", "open", "data-recense-active", "data-pair-mode"],
    });
    return () => {
      observer?.disconnect();
      visibility.disconnect();
    };
  }, [root, entries, measure, openEntry, handled]);
  useEffect(() => {
    if (composing && !wasComposing.current) setOpenId(undefined);
    wasComposing.current = composing;
  }, [composing]);
  useEffect(() => {
    if (openId && !entries.some((entry) => entry.thread.id === openId)) setOpenId(undefined);
  }, [entries, openId]);
  const openerOr = useCallback(
    (id: string) =>
      (opener.current?.isConnected ? opener.current : undefined) ?? chipsRef.current.get(id) ?? root.current,
    [root],
  );
  const returnFocus = () => openerOr(openId ?? "");
  const close = (restore = false) => {
    if (restore) returnFocus()?.focus({ preventScroll: true });
    setOpenId(undefined);
  };
  const open = useCallback(
    (entry: ReaderThread, reveal = false, from?: HTMLElement) => {
      opener.current = from;
      if (reveal && root.current) revealThread(entry, root.current);
      setOpenId(entry.thread.id);
    },
    [root],
  );
  const inOrder = (openIds?: ReadonlySet<string>) =>
    entries.filter(({ thread }) => thread.id === openId || (openIds?.has(thread.id) ?? thread.state !== "resolved"));
  const ordered = inOrder();
  const index = ordered.findIndex((entry) => entry.thread.id === openId);
  const step = (direction: -1 | 1, openIds?: ReadonlySet<string>) => {
    if (!root.current) return false;
    const items = openIds ? inOrder(openIds) : ordered;
    const current = items.findIndex((entry) => entry.thread.id === openId);
    const top = visibleReadingArea(root.current).top;
    const next =
      current >= 0
        ? items[current + direction]
        : direction === 1
          ? (items.find((entry) => passageTop(entry) >= top) ?? items[0])
          : (items.findLast((entry) => passageTop(entry) < top) ?? items.at(-1));
    // At the end, consume the navigation shortcut. Resolve needs to know to close the popover.
    if (!next) return openIds === undefined;
    open(next, true, current >= 0 ? opener.current : undefined);
    return true;
  };
  const when = () => !!root.current && !root.current.closest("[hidden]") && root.current.getClientRects().length > 0;
  useShortcut("thread.next", () => step(1), { enabled: ordered.length > 0, when });
  useShortcut("thread.previous", () => step(-1), { enabled: ordered.length > 0, when });
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const click = (event: MouseEvent) => {
      if (window.getSelection()?.isCollapsed === false) return;
      const entry = threadAtPoint(entries, event);
      if (entry) open(entry);
    };
    let frame = 0;
    let latest: PointerEvent;
    const move = (event: PointerEvent) => {
      latest = event;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        element.style.cursor = threadAtPoint(entries, latest) ? "pointer" : "";
      });
    };
    const leave = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      element.style.cursor = "";
    };
    element.addEventListener("click", click);
    element.addEventListener("pointermove", move);
    element.addEventListener("pointerleave", leave);
    return () => {
      leave();
      element.removeEventListener("click", click);
      element.removeEventListener("pointermove", move);
      element.removeEventListener("pointerleave", leave);
    };
  }, [entries, root, open]);
  useEffect(() => {
    if (!openId) return;
    const outside = (event: PointerEvent) => {
      if (
        !(event.target instanceof Element) ||
        // A toast press, such as Reopen after Resolve, is not a press on the page.
        event.target.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [data-recense-toast]')
      )
        return;
      if (
        root.current?.contains(event.target) &&
        (event.target.closest("video, [data-thread-chip]") || threadAtPoint(entries, event))
      )
        return;
      setOpenId(undefined);
    };
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || keyAlreadyHandled(event) || !popover.current || hasOpenOverlay()) return;
      consumeEscape(event);
      openerOr(openId)?.focus({ preventScroll: true });
      setOpenId(undefined);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", onEscape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", onEscape);
    };
  }, [openId, entries, root, openerOr]);
  return { entries, chips, chipsRef, openEntry, popover, open, close, returnFocus, index, total: ordered.length, step };
}
