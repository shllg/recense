import { type RefObject, useCallback, useEffectEvent, useLayoutEffect, useRef } from "react";
import { focusEndsCommentOffer } from "../../lib/comment-offer.tsx";
import { isReadingFocusMove } from "../../lib/reading-focus.ts";
import { hasOpenOverlay } from "../../lib/shortcuts.ts";
import { consumeEscape, keyAlreadyHandled } from "../../lib/tooltip-escape.ts";

export const hiddenByFold = "[hidden], details:not([open]) > :not(summary)";
const pickable = "[data-pick-block]";
const interactive =
  "a, button, summary, form, input, select, textarea, label, iframe, video, [contenteditable], [role=button], [role=link], .recense-term, .emend-term";

export function useParagraphPicks(
  root: RefObject<HTMLElement | null>,
  bar: RefObject<HTMLElement | null>,
  readOnly: boolean,
  hintId: string,
  onPick: (block: HTMLElement) => void,
  hitsThread: (event: PointerEvent) => boolean,
  clearPick: () => void,
  onEscape: () => boolean,
) {
  const pick = useEffectEvent(onPick);
  const onPassage = useEffectEvent(hitsThread);
  const clear = useEffectEvent(clearPick);
  const cancelOffer = useEffectEvent(onEscape);
  const last = useRef<string>(undefined);
  const stop = useRef<HTMLElement>(undefined);
  const setStop = useCallback(
    (next?: HTMLElement) => {
      if (stop.current === next) return;
      stop.current?.removeAttribute("tabindex");
      stop.current?.removeAttribute("aria-describedby");
      const previousMenu = stop.current?.querySelector<HTMLButtonElement>("[data-block-actions]");
      if (previousMenu) previousMenu.tabIndex = -1;
      stop.current = next;
      if (next) {
        next.tabIndex = 0;
        const menu = next.querySelector<HTMLButtonElement>("[data-block-actions]");
        if (menu) menu.tabIndex = 0;
        next.setAttribute("aria-describedby", hintId);
      }
    },
    [hintId],
  );
  const rememberStop = useCallback(
    (block: HTMLElement) => {
      last.current = block.dataset.pickBlock;
      setStop(block);
    },
    [setStop],
  );
  useLayoutEffect(() => {
    const reader = root.current;
    if (!reader || readOnly) return;
    let touch: { id: number; block?: HTMLElement } | undefined;
    let pointerFocus = false;
    const visible = () =>
      [...reader.querySelectorAll<HTMLElement>(pickable)].filter((el) => !reader.contains(el.closest(hiddenByFold)));
    const sync = () => {
      const blocks = visible();
      const previous = blocks.find((el) => el.dataset.pickBlock === last.current);
      if (stop.current?.hasAttribute("data-picked") && !previous) clear();
      setStop(previous ?? blocks[0]);
    };
    const choose = (block: HTMLElement) => {
      rememberStop(block);
      pick(block);
    };
    const blockAt = (target: EventTarget | null) => {
      if (!(target instanceof Element) || target.closest(interactive)) return;
      const block = target.closest<HTMLElement>(pickable);
      if (!block || !reader.contains(block) || block.closest(hiddenByFold)) return;
      for (let node: Element | null = target; node && node !== block; node = node.parentElement) {
        if (Number.parseInt(node.getAttribute("tabindex") ?? "", 10) >= 0) return;
      }
      return block;
    };
    const down = (event: PointerEvent) => {
      pointerFocus = true;
      touch =
        event.button === 0 && (event.pointerType === "touch" || event.pointerType === "pen")
          ? { id: event.pointerId, block: blockAt(event.target) }
          : undefined;
    };
    const cancelTouch = () => {
      touch = undefined;
    };
    const up = (event: PointerEvent) => {
      const tap = touch;
      cancelTouch();
      if (event.target instanceof Node && bar.current?.contains(event.target)) return;
      if ((event.pointerType === "touch" || event.pointerType === "pen") && (!tap || tap.id !== event.pointerId))
        return;
      if (
        tap?.block &&
        blockAt(event.target) === tap.block &&
        window.getSelection()?.isCollapsed !== false &&
        !onPassage(event)
      )
        choose(tap.block);
      else clear();
    };
    const keyboard = () => {
      pointerFocus = false;
    };
    const focus = (event: FocusEvent) => {
      const el = event.target;
      if (focusEndsCommentOffer(el)) {
        cancelOffer();
        return;
      }
      if (
        !pointerFocus &&
        el instanceof HTMLElement &&
        reader.contains(el) &&
        el.matches(pickable) &&
        el.matches(":focus-visible") &&
        !isReadingFocusMove(el)
      ) {
        if (window.getSelection()?.isCollapsed === false) window.getSelection()?.removeAllRanges();
        choose(el);
      }
    };
    const keydown = (event: KeyboardEvent) => {
      if (
        !["ArrowUp", "ArrowDown", "Escape"].includes(event.key) ||
        (event.target instanceof Element && event.target.closest("form")) ||
        keyAlreadyHandled(event) ||
        event.isComposing ||
        event.shiftKey ||
        event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        hasOpenOverlay() ||
        reader.querySelector("[data-reading-thread-popover]")
      )
        return;
      if (event.key === "Escape") {
        if (cancelOffer()) consumeEscape(event);
        return;
      }
      if (!(event.target instanceof HTMLElement) || !event.target.matches(pickable)) return;
      const blocks = visible();
      const index = blocks.indexOf(event.target);
      if (index < 0) return;
      event.preventDefault();
      const next = blocks[index + (event.key === "ArrowDown" ? 1 : -1)] ?? event.target;
      window.getSelection()?.removeAllRanges();
      choose(next);
      next.focus({ preventScroll: true });
      next.scrollIntoView({ block: "nearest", behavior: "instant" });
    };
    sync();
    const folds = new MutationObserver(sync);
    folds.observe(reader, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["hidden", "open", "data-pick-block"],
    });
    const listeners = new AbortController();
    const options = { signal: listeners.signal, capture: true };
    document.addEventListener("pointerdown", down, options);
    document.addEventListener("pointercancel", cancelTouch, options);
    document.addEventListener("scroll", cancelTouch, options);
    document.addEventListener("pointerup", up, options);
    document.addEventListener("keydown", keyboard, options);
    document.addEventListener("focusin", focus, options);
    // Let composers and other inner layers consume their local keys first.
    reader.addEventListener("keydown", keydown, { signal: listeners.signal });
    return () => {
      folds.disconnect();
      listeners.abort();
      setStop();
    };
  }, [root, bar, readOnly, setStop, rememberStop]);
  return rememberStop;
}
