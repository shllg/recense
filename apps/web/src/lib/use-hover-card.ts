import { type RefObject, useId, useLayoutEffect, useRef, useState } from "react";
import {
  CARD_CLOSE_DELAY,
  CARD_OPEN_DELAY,
  cardPosition,
  hoverPointer,
} from "../../../../packages/core/src/hover-card.ts";
import { focusReadingTarget } from "./reading-focus.ts";

export type HoverTarget = { element: HTMLElement; key: number; portalContainer?: Element | null };

/**
 * `button`: the element is a plain span; it becomes a button and Enter or Space opens the card.
 * `link`: the element is already a link; only a touch tap opens the card, every other click follows it.
 */
export type HoverMode = "button" | "link";

type HoverCardOptions = {
  root: RefObject<HTMLElement | null>;
  /** The active element for an event target or element, or undefined when it is not one. */
  find: (target: EventTarget | null) => HoverTarget | undefined;
  /** Selects the candidates that get the accessibility attributes. */
  selector: string;
  mode: HoverMode;
  enabled: boolean;
};

const ATTRIBUTES = {
  button: ["tabindex", "role", "aria-haspopup", "aria-expanded", "aria-controls"],
  link: ["aria-haspopup", "aria-expanded", "aria-controls"],
} as const;

type DecoratedMarks = { mode: HoverMode; elements: Set<HTMLElement> };

function clearMarks({ mode, elements }: DecoratedMarks) {
  for (const mark of elements) {
    for (const attribute of ATTRIBUTES[mode]) mark.removeAttribute(attribute);
  }
  elements.clear();
}

function setMarkAttribute(mark: HTMLElement, name: string, value: string) {
  if (mark.getAttribute(name) !== value) mark.setAttribute(name, value);
}

type CandidateCache = {
  root: HTMLElement;
  selector: string;
  elements: Element[];
  stale: boolean;
  observer: MutationObserver;
};

// Candidates sit in server HTML that changes only by adding or removing nodes, so child-list
// mutations tell us when to walk again. In Chromium the walk took about 1.4 ms of 1.75 ms per
// render for 50 marks in a 1 MiB doc (see doc-glossary-terms.bench.test.ts). takeRecords covers
// the current commit's mutations before the observer callback runs.
function candidateElements(cache: RefObject<CandidateCache | null>, root: HTMLElement, selector: string) {
  if (cache.current?.root !== root || cache.current.selector !== selector) {
    cache.current?.observer.disconnect();
    const entry: CandidateCache = {
      root,
      selector,
      elements: [],
      stale: true,
      observer: new MutationObserver(() => {
        entry.stale = true;
      }),
    };
    entry.observer.observe(root, { childList: true, subtree: true });
    cache.current = entry;
  }
  const entry = cache.current;
  if (entry.observer.takeRecords().length > 0 || entry.stale) {
    entry.elements = [...root.querySelectorAll(selector)];
    entry.stale = false;
  }
  return entry.elements;
}

const pointerTypeOf = (event: MouseEvent, lastDown: string) => {
  const own = (event as Partial<PointerEvent>).pointerType;
  return typeof own === "string" && own !== "" ? own : lastDown;
};

// One pair of document listeners serves every hover card instance; a count adds them for the first
// mount and removes them after the last unmount.
const tracker = { element: null as Element | null, users: 0 };
const trackOver = (event: PointerEvent) => {
  if (hoverPointer(event.pointerType)) tracker.element = event.target instanceof Element ? event.target : null;
};
const trackOut = (event: PointerEvent) => {
  if (hoverPointer(event.pointerType) && event.relatedTarget === null) tracker.element = null;
};
function joinTracker() {
  if (tracker.users++ === 0) {
    document.addEventListener("pointerover", trackOver, true);
    document.addEventListener("pointerout", trackOut, true);
  }
  return () => {
    if (--tracker.users === 0) {
      document.removeEventListener("pointerover", trackOver, true);
      document.removeEventListener("pointerout", trackOut, true);
      tracker.element = null;
    }
  };
}

export function useHoverCard({ root, find, selector, mode, enabled }: HoverCardOptions) {
  const id = useId();
  const card = useRef<HTMLDivElement>(null);
  const link = useRef<HTMLAnchorElement>(null);
  const focusLink = useRef(false);
  const lastDown = useRef("");
  const opening = useRef<{ element: HTMLElement; timer: ReturnType<typeof setTimeout> } | undefined>(undefined);
  const closing = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const candidates = useRef<CandidateCache | null>(null);
  const decorated = useRef<DecoratedMarks>({ mode, elements: new Set() });
  const [open, setOpen] = useState<HoverTarget | null>(null);

  useLayoutEffect(() => {
    const leaveTracker = joinTracker();
    return () => {
      leaveTracker();
      clearTimeout(opening.current?.timer);
      clearTimeout(closing.current);
      candidates.current?.observer.disconnect();
      candidates.current = null;
      clearMarks(decorated.current);
    };
  }, []);

  // Block HTML can change while the groups keep their identity.
  useLayoutEffect(() => {
    const element = root.current;
    const previous = decorated.current;
    const clearOpen = (onlyFor?: HTMLElement) => {
      if (onlyFor && opening.current?.element !== onlyFor) return;
      clearTimeout(opening.current?.timer);
      opening.current = undefined;
    };
    const clearPreviousMarks = () => {
      // No focusout listener is attached while setup strips a focused mark.
      if (opening.current && previous.elements.has(opening.current.element)) clearOpen();
      clearMarks(previous);
    };
    if (!element || !enabled) {
      clearPreviousMarks();
      return;
    }
    if (previous.mode !== mode) clearPreviousMarks();
    const panel = card.current;
    let restoringFocus = false;
    const clearClose = () => {
      clearTimeout(closing.current);
      closing.current = undefined;
    };
    const inside = (target: EventTarget | null) =>
      !!open && target instanceof Node && (open.element.contains(target) || panel?.contains(target));
    const hovered = () => tracker.element?.isConnected && inside(tracker.element);
    const focused = (target: EventTarget | null = document.activeElement) => inside(target);
    const close = (restore = false, cancelOpenFor?: HTMLElement) => {
      clearOpen(cancelOpenFor);
      clearClose();
      focusLink.current = false;
      if (restore && open?.element.isConnected) {
        restoringFocus = true;
        focusReadingTarget(open.element);
        restoringFocus = false;
      }
      setOpen(null);
    };
    const show = (next: HoverTarget, focus = false) => {
      clearOpen();
      clearClose();
      focusLink.current = focus;
      setOpen(next);
    };
    const delay = (next: HoverTarget) => {
      clearOpen();
      if (next.element === open?.element) return;
      const timer = setTimeout(() => {
        opening.current = undefined;
        if (find(next.element)) show(next);
      }, CARD_OPEN_DELAY);
      opening.current = { element: next.element, timer };
    };
    const leave = (event: PointerEvent) => {
      if (!hoverPointer(event.pointerType)) return;
      if (!find(event.target) && !panel?.contains(event.target as Node)) return;
      clearOpen();
      if (inside(event.relatedTarget)) {
        clearClose();
        return;
      }
      if (inside(event.target) && !focused()) {
        clearClose();
        closing.current = setTimeout(() => {
          closing.current = undefined;
          // A different element may still be waiting for its hover delay.
          if (!hovered() && !focused()) setOpen(null);
        }, CARD_CLOSE_DELAY);
      }
    };
    const enter = (event: PointerEvent) => {
      if (!hoverPointer(event.pointerType)) return;
      if (panel?.contains(event.target as Node)) {
        clearClose();
        return;
      }
      const next = find(event.target);
      if (next) {
        if (next.element === open?.element) clearClose();
        if (!next.element.contains(event.relatedTarget as Node | null)) delay(next);
      }
    };
    const focus = (event: FocusEvent) => {
      if (restoringFocus) return;
      if (focused(event.target)) clearClose();
      const next = find(event.target);
      if (next) delay(next);
    };
    const blur = (event: FocusEvent) => {
      clearOpen();
      if (inside(event.target) && !focused(event.relatedTarget) && !hovered()) close();
    };
    const click = (event: MouseEvent) => {
      const auxiliary = event.type === "auxclick";
      if (auxiliary && event.button !== 1) return;
      const next = find(event.target);
      if (!next) return;
      if (mode === "button") {
        if (window.getSelection()?.isCollapsed !== false) show(next);
        return;
      }
      if (!auxiliary && pointerTypeOf(event, lastDown.current) === "touch") {
        if (window.getSelection()?.isCollapsed === false) return;
        event.preventDefault();
        show(next);
      } else close(false, next.element);
    };
    const down = (event: PointerEvent) => {
      lastDown.current = event.pointerType;
    };
    const key = (event: KeyboardEvent) => {
      // A keyboard click has an empty pointerType; it must not inherit an earlier touch.
      lastDown.current = "";
      if (mode !== "button" || (event.key !== "Enter" && event.key !== " ")) return;
      const next = find(event.target);
      if (!next) return;
      event.preventDefault();
      show(next, true);
    };
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      close(!!panel?.contains(document.activeElement));
    };
    const outside = (event: PointerEvent) => {
      if (!inside(event.target)) close();
    };
    const follow = () => close(!!panel?.contains(document.activeElement));
    const position = () => {
      if (!open || !panel) return;
      const anchor = open.element.getBoundingClientRect();
      const bounds = panel.getBoundingClientRect();
      const { left, top } = cardPosition(anchor, bounds, window.innerWidth, window.innerHeight);
      panel.style.left = `${left}px`;
      panel.style.top = `${top}px`;
    };
    const elements = new Set<HTMLElement>();
    for (const candidate of candidateElements(candidates, element, selector)) {
      const valid = find(candidate);
      if (!valid) continue;
      const mark = valid.element;
      const expanded = mark === open?.element;
      elements.add(mark);
      // Removing tabindex from a still-valid mark would blur it.
      previous.elements.delete(mark);
      if (mode === "button") {
        setMarkAttribute(mark, "tabindex", "0");
        setMarkAttribute(mark, "role", "button");
      }
      setMarkAttribute(mark, "aria-haspopup", "dialog");
      setMarkAttribute(mark, "aria-expanded", String(expanded));
      if (expanded) setMarkAttribute(mark, "aria-controls", id);
      else if (mark.hasAttribute("aria-controls")) mark.removeAttribute("aria-controls");
    }
    clearPreviousMarks();
    decorated.current = { mode, elements };
    if (open && !find(open.element)) close();
    element.addEventListener("pointerover", enter);
    element.addEventListener("pointerout", leave);
    element.addEventListener("focusin", focus);
    element.addEventListener("focusout", blur);
    element.addEventListener("click", click);
    if (mode === "link") element.addEventListener("auxclick", click);
    element.addEventListener("keydown", key);
    element.addEventListener("pointerdown", down, true);
    if (open) {
      panel?.addEventListener("pointerover", enter);
      panel?.addEventListener("pointerout", leave);
      panel?.addEventListener("focusin", focus);
      panel?.addEventListener("focusout", blur);
      link.current?.addEventListener("click", follow);
      window.addEventListener("keydown", dismiss, true);
      window.addEventListener("pointerdown", outside);
      window.addEventListener("resize", position);
      window.addEventListener("scroll", position, true);
      position();
      if (focusLink.current) {
        focusLink.current = false;
        link.current?.focus();
      }
    }
    const anchorLink = link.current;
    return () => {
      element.removeEventListener("pointerover", enter);
      element.removeEventListener("pointerout", leave);
      element.removeEventListener("focusin", focus);
      element.removeEventListener("focusout", blur);
      element.removeEventListener("click", click);
      if (mode === "link") element.removeEventListener("auxclick", click);
      element.removeEventListener("keydown", key);
      element.removeEventListener("pointerdown", down, true);
      panel?.removeEventListener("pointerover", enter);
      panel?.removeEventListener("pointerout", leave);
      panel?.removeEventListener("focusin", focus);
      panel?.removeEventListener("focusout", blur);
      anchorLink?.removeEventListener("click", follow);
      window.removeEventListener("keydown", dismiss, true);
      window.removeEventListener("pointerdown", outside);
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  });

  return { id, card, link, open };
}
