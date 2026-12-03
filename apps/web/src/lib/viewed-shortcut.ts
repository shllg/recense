import { type RefObject, useEffectEvent, useLayoutEffect, useState } from "react";
import { useShortcutHints } from "./use-shortcut.tsx";

function createViewedTarget() {
  let fileId: string | null = null;
  const listeners = new Set<() => void>();
  return {
    isTarget: (id: string) => id === fileId,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(id: string | null) {
      if (id === fileId) return;
      fileId = id;
      for (const listener of listeners) listener();
    },
  };
}

export function useViewedShortcut(
  currentMark: () => HTMLButtonElement | null,
  diffRoot?: RefObject<HTMLElement | null>,
) {
  const hint = useShortcutHints();
  const binding = hint("file.toggleViewed");
  const [target] = useState(createViewedTarget);
  const refresh = () => target.set(binding.kbd ? (currentMark()?.dataset.viewedFile ?? null) : null);
  const measure = useEffectEvent(refresh);
  // A commit can replace a row, reorder files or change a header's position.
  useLayoutEffect(() => {
    measure();
  });
  useLayoutEffect(() => {
    const scroll = diffRoot?.current?.closest<HTMLElement>("[data-diff-scroll]");
    let frame = 0;
    const schedule = () => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          measure();
        });
    };
    document.addEventListener("focusin", measure);
    // Focus may still be leaving the old row during focusout.
    document.addEventListener("focusout", schedule);
    const resize = scroll && typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : null;
    if (scroll) {
      scroll.addEventListener("scroll", schedule, { passive: true });
      window.addEventListener("resize", schedule);
      resize?.observe(scroll);
      if (diffRoot?.current) resize?.observe(diffRoot.current);
    }
    return () => {
      document.removeEventListener("focusin", measure);
      document.removeEventListener("focusout", schedule);
      scroll?.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      resize?.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [diffRoot]);
  return { ...binding, target, refresh };
}
export type ViewedShortcut = Pick<ReturnType<typeof useViewedShortcut>, "kbd" | "aria-keyshortcuts"> & {
  target: Pick<ReturnType<typeof createViewedTarget>, "isTarget" | "subscribe">;
};
