import type { ReviewView, RevisionView } from "@recense/contract";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReviewSearch } from "../router.tsx";
import { type CodeFocus, resolveCodeFocus, sameCodeFocus } from "./code-focus.ts";
import type { useLayout, usePaneMode } from "./layout.ts";
import { ignoreShortcut } from "./shortcuts.ts";
import type { ReviewTab } from "./use-review-tab.ts";

export function useCodeFocus(
  review: ReviewView,
  revision: RevisionView | undefined,
  { hasDiff, tab, readingTab }: ReviewTab,
  search: ReviewSearch,
  layout: ReturnType<typeof useLayout>,
  paneMode: ReturnType<typeof usePaneMode>,
  blocked: boolean,
) {
  const [codeFocus, setCodeFocus] = useState<CodeFocus>();
  const codeOpener = useRef<HTMLElement>(null);
  const codePane = useRef<HTMLDivElement>(null);
  const codeMode =
    hasDiff && tab === "writeup" && readingTab === "writeup"
      ? layout === "phone"
        ? "sheet"
        : paneMode === "tabs"
          ? "panel"
          : undefined
      : undefined;
  const resolvedCode = revision ? resolveCodeFocus(revision, codeFocus) : undefined;
  // Keep a valid target across revision loads, but never resurrect it after leaving the writeup.
  if (codeFocus && (tab !== "writeup" || paneMode === "split" || (revision && !resolvedCode))) setCodeFocus(undefined);
  const openCode = codeMode && resolvedCode ? codeFocus : undefined;
  const panelOpen = codeMode === "panel" && !!openCode;
  const codeReturnFocus = useCallback(() => {
    if (codeOpener.current?.isConnected) return codeOpener.current;
    const target = codeOpener.current?.getAttribute("data-code-target");
    if (!target) return null;
    // Reading remounts per revision. Compare target values without interpreting them as selectors.
    return (
      [...document.querySelectorAll<HTMLElement>("[data-code-target]")].find(
        (element) => element.getAttribute("data-code-target") === target,
      ) ?? null
    );
  }, []);
  const closeCode = useCallback(() => {
    const active = document.activeElement;
    const panel = codePane.current?.closest("[data-diff-scroll]");
    const returnFocus = active === document.body || (!!active && !!panel?.contains(active));
    setCodeFocus(undefined);
    if (returnFocus) codeReturnFocus()?.focus({ preventScroll: true });
  }, [codeReturnFocus]);
  const onOpenCode = useCallback((focus: CodeFocus, opener: HTMLElement) => {
    codeOpener.current = opener;
    setCodeFocus((current) => (sameCodeFocus(current, focus) ? undefined : focus));
  }, []);
  useEffect(() => {
    if (!panelOpen || blocked) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || ignoreShortcut(event)) return;
      event.preventDefault();
      closeCode();
    };
    window.addEventListener("keydown", onEscape);
    return () => window.removeEventListener("keydown", onEscape);
  }, [panelOpen, blocked, closeCode]);
  const code = useMemo(
    () => (codeMode ? { current: openCode, onOpen: onOpenCode } : undefined),
    [codeMode, openCode, onOpenCode],
  );
  const codeLink = openCode
    ? `/r/${encodeURIComponent(review.id)}?tab=diff${search.rev === undefined ? "" : `&rev=${search.rev}`}#diff-${openCode.kind === "topic" ? `topic-${openCode.slug}` : `file-${openCode.id}`}`
    : undefined;
  return {
    codePane,
    setCodeFocus,
    codeMode,
    resolvedCode,
    openCode,
    panelOpen,
    codeReturnFocus,
    closeCode,
    code,
    codeLink,
  };
}

export type ReviewCodeFocus = ReturnType<typeof useCodeFocus>;
