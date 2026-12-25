import type { FrameRect, ParentToFrame, ThreadView } from "@recense/contract";
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { hasOpenOverlay } from "../../lib/shortcuts.ts";
import { consumeEscape, keyAlreadyHandled } from "../../lib/tooltip-escape.ts";
import { useShortcut } from "../../lib/use-shortcut.tsx";

export function useHtmlThreads({
  root,
  placed,
  enabled,
  post,
  highlighted,
}: {
  root: RefObject<HTMLDivElement | null>;
  placed: ThreadView[];
  enabled: boolean;
  post: (message: ParentToFrame) => void;
  highlighted: RefObject<Set<string>>;
}) {
  const [shown, setShown] = useState<{ id: string; openCount: number; rect?: FrameRect | null } | null>(null);
  const popover = useRef<HTMLDivElement>(null);
  const openId = shown?.id;
  const inOrder = (openIds?: ReadonlySet<string>) =>
    placed.filter((thread) => thread.id === openId || (openIds?.has(thread.id) ?? thread.state !== "resolved"));
  const ordered = inOrder();
  const index = ordered.findIndex((thread) => thread.id === openId);
  const thread = ordered[index];
  const open = useCallback(
    (id: string, reveal: boolean) => {
      if (!enabled || !highlighted.current.has(id)) return;
      setShown((old) => ({ id, openCount: (old?.openCount ?? 0) + 1, rect: old?.id === id ? old.rect : undefined }));
      post({ type: "recense:show-thread", threadId: id, reveal });
    },
    [enabled, highlighted, post],
  );
  const close = useCallback(
    (restore = false) => {
      if (restore) root.current?.focus({ preventScroll: true });
      setShown(null);
      post({ type: "recense:show-thread", threadId: null, reveal: false });
    },
    [post, root],
  );
  const reportRect = useCallback(
    (id: string, rect: FrameRect | null) => {
      if (!highlighted.current.has(id)) return;
      setShown((old) => {
        if (old?.id !== id || old.rect === rect) return old;
        const previous = old.rect;
        if (
          previous &&
          rect &&
          previous.top === rect.top &&
          previous.left === rect.left &&
          previous.width === rect.width &&
          previous.height === rect.height
        )
          return old;
        return { ...old, rect };
      });
    },
    [highlighted],
  );
  useLayoutEffect(() => {
    if (openId && (!enabled || !thread)) close();
  }, [openId, enabled, thread, close]);
  const step = (direction: -1 | 1, openIds?: ReadonlySet<string>) => {
    const items = openIds ? inOrder(openIds) : ordered;
    const current = items.findIndex((item) => item.id === openId);
    const next = current >= 0 ? items[current + direction] : direction === 1 ? items[0] : items.at(-1);
    // At the end, consume the navigation shortcut. Resolve needs to know to close the popover.
    if (!next) return openIds === undefined;
    open(next.id, true);
    return true;
  };
  const when = () => !!root.current && !root.current.closest("[hidden]") && root.current.getClientRects().length > 0;
  useShortcut("thread.next", () => step(1), { enabled: enabled && ordered.length > 0, when });
  useShortcut("thread.previous", () => step(-1), { enabled: enabled && ordered.length > 0, when });
  useEffect(() => {
    if (!openId) return;
    const outside = (event: PointerEvent) => {
      if (
        !(event.target instanceof Element) ||
        // A toast press, such as Reopen after Resolve, is not a press on the page.
        event.target.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [data-recense-toast]')
      )
        return;
      close();
    };
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || keyAlreadyHandled(event) || !popover.current || hasOpenOverlay()) return;
      consumeEscape(event);
      close(true);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", onEscape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", onEscape);
    };
  }, [openId, close]);
  return {
    openId,
    openCount: shown?.openCount,
    thread,
    rect: shown?.rect,
    popover,
    index,
    total: ordered.length,
    step,
    open,
    close,
    reportRect,
  };
}
