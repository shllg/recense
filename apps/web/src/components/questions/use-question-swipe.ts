import { type MouseEvent, type PointerEvent, type RefObject, useEffectEvent, useLayoutEffect, useRef } from "react";
import { useMedia } from "../../lib/layout.ts";
import { SWIPE_CLICK_WINDOW_MS, SWIPE_SLOP_PX } from "../../lib/swipe-thresholds.ts";

export type Decision = "yes" | "no" | "later";
type Drag = {
  id: number;
  x: number;
  y: number;
  time: number;
  width: number;
  height: number;
  axis?: "x" | "y";
  scrollable: boolean;
};

export function useQuestionSwipe(
  region: RefObject<HTMLElement | null>,
  enabled: false | "later" | "all",
  pending: boolean,
  decide: (direction: Decision) => void,
) {
  const reduced = useMedia("(prefers-reduced-motion: reduce)");
  const word = useRef<HTMLSpanElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const touches = useRef(new Set<number>());
  const swallow = useRef(-Infinity);
  const flying = useRef(false);
  useLayoutEffect(() => {
    const node = scroll.current;
    if (!enabled || !node) return;
    // The browser chooses touch-action at pointerdown. Allow native scrolling in the
    // directions the context can still travel, leaving an upward swipe free at its end.
    const measure = () => {
      node.style.touchAction =
        node.scrollHeight - node.clientHeight - node.scrollTop > 1
          ? "pan-y pinch-zoom"
          : node.scrollTop > 0
            ? "pan-up pinch-zoom"
            : "pinch-zoom";
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(node);
    if (content.current) observer?.observe(content.current);
    node.addEventListener("scroll", measure);
    return () => {
      observer?.disconnect();
      node.removeEventListener("scroll", measure);
      node.style.touchAction = "";
    };
  }, [enabled]);

  const reset = () => {
    if (region.current && !reduced) {
      region.current.style.transition = "transform var(--dur-2) var(--ease-out)";
      region.current.style.transform = "";
    }
    if (word.current) word.current.style.opacity = "0";
  };
  const cancelPinch = useEffectEvent(() => {
    if (!drag.current) return;
    drag.current = null;
    swallow.current = performance.now();
    reset();
  });
  useLayoutEffect(() => {
    if (!enabled) return;
    // Either finger can land outside the card. Count both before the card sees the event.
    const active = touches.current;
    const down = (event: globalThis.PointerEvent) => {
      if (event.pointerType !== "touch") return;
      active.add(event.pointerId);
      if (active.size > 1) cancelPinch();
    };
    const up = (event: globalThis.PointerEvent) => active.delete(event.pointerId);
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointerup", up, true);
    document.addEventListener("pointercancel", up, true);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointerup", up, true);
      document.removeEventListener("pointercancel", up, true);
      active.clear();
      drag.current = null;
    };
  }, [enabled]);

  async function leave(direction: Decision) {
    if (flying.current) return false;
    flying.current = true;
    const node = region.current;
    if (enabled && !reduced && node) {
      node.style.transition = "transform var(--dur-3) var(--ease-out)";
      node.style.transform =
        direction === "later"
          ? "translateY(-110dvh)"
          : `translateX(${direction === "yes" ? 110 : -110}vw) rotate(${direction === "yes" ? 8 : -8}deg)`;
      // Use the resolved token duration, including when a theme or test disables transitions.
      const duration = getComputedStyle(node).getPropertyValue("--dur-3").trim();
      const ms = (Number.parseFloat(duration) || 0) * (duration.endsWith("ms") ? 1 : 1000);
      if (ms > 0) await new Promise((resolve) => setTimeout(resolve, ms));
    }
    return !!region.current;
  }
  return {
    word,
    scroll,
    content,
    leave,
    flying,
    reset,
    handlers: {
      onPointerDown(e: PointerEvent<HTMLElement>) {
        if (
          !enabled ||
          pending ||
          flying.current ||
          e.pointerType !== "touch" ||
          !e.isPrimary ||
          touches.current.size !== 1 ||
          drag.current ||
          !e.currentTarget.contains(e.target as Node)
        )
          return;
        swallow.current = -Infinity;
        const node = scroll.current;
        const { width, height } = e.currentTarget.getBoundingClientRect();
        drag.current = {
          width,
          height,
          id: e.pointerId,
          x: e.clientX,
          y: e.clientY,
          time: e.timeStamp,
          scrollable:
            !!node && node.contains(e.target as Node) && node.scrollHeight - node.clientHeight - node.scrollTop > 1,
        };
      },
      onPointerMove(e: PointerEvent<HTMLElement>) {
        const g = drag.current;
        if (!g || g.id !== e.pointerId || flying.current) return;
        const dx = e.clientX - g.x,
          dy = e.clientY - g.y;
        if (!g.axis) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) < SWIPE_SLOP_PX) return;
          g.axis = Math.abs(dx) >= Math.abs(dy) ? "x" : "y";
          if (g.axis === "x" ? enabled !== "all" : dy > 0 || g.scrollable) {
            drag.current = null;
            return;
          }
          e.currentTarget.setPointerCapture?.(g.id);
        }
        const horizontal = g.axis === "x";
        if (!reduced) {
          e.currentTarget.style.transition = "none";
          const angle = Math.max(-8, Math.min(8, (dx / Math.max(1, g.width)) * 8));
          e.currentTarget.style.transform = horizontal
            ? `translateX(${dx}px) rotate(${angle}deg)`
            : `translateY(${Math.min(0, dy)}px)`;
        }
        if (word.current) {
          word.current.textContent = horizontal ? (dx < 0 ? "No" : "Yes") : "Later";
          word.current.style.opacity = String(
            Math.min(
              1,
              horizontal ? Math.abs(dx) / Math.max(1, g.width * 0.35) : Math.max(0, -dy) / Math.max(1, g.height * 0.25),
            ),
          );
        }
      },
      onPointerUp(e: PointerEvent<HTMLElement>) {
        const g = drag.current;
        if (!g || g.id !== e.pointerId) return;
        drag.current = null;
        if (!g.axis) return;
        swallow.current = performance.now();
        const dx = e.clientX - g.x,
          dy = e.clientY - g.y;
        const distance = g.axis === "x" ? Math.abs(dx) : -dy;
        const threshold = g.axis === "x" ? g.width * 0.35 : g.height * 0.25;
        if (
          distance >= Math.max(SWIPE_SLOP_PX, threshold) ||
          (distance >= 40 && distance / Math.max(1, e.timeStamp - g.time) >= 0.5)
        ) {
          decide(g.axis === "y" ? "later" : dx < 0 ? "no" : "yes");
        } else reset();
      },
      onPointerCancel(e: PointerEvent<HTMLElement>) {
        if (drag.current?.id !== e.pointerId) return;
        drag.current = null;
        reset();
      },
      onClickCapture(e: MouseEvent<HTMLElement>) {
        if (e.detail > 0 && performance.now() - swallow.current <= SWIPE_CLICK_WINDOW_MS) {
          e.preventDefault();
          e.stopPropagation();
          swallow.current = -Infinity;
        }
      },
    },
  };
}
