import type { ThreadView } from "@recense/contract";
import { useRef, useSyncExternalStore } from "react";
import { useReviewMutation } from "../api/mutations.ts";
import { shortcutCard, subscribeCardFocus } from "./comment-highlights.ts";
import { useLayout } from "./layout.ts";
import { useShortcut, useShortcutHints } from "./use-shortcut.tsx";

export function useThreadResolution(reviewId: string, thread: ThreadView, enabled: boolean) {
  const button = useRef<HTMLButtonElement>(null);
  const mutation = useReviewMutation(reviewId);
  const resolved = thread.state === "resolved";
  const disabled = !enabled || mutation.isPending;
  const activate = () => {
    mutation.mutate({
      path: `/api/v1/threads/${encodeURIComponent(thread.id)}/${resolved ? "reopen" : "resolve"}`,
    });
    return true;
  };
  const isTarget = () => {
    const card = button.current?.closest("[data-thread-card]");
    if (!card || card.closest("[hidden], [inert]")) return false;
    const focused = shortcutCard();
    return focused ? focused === card : !!card.closest("[data-reading-thread-popover]");
  };
  const target = useSyncExternalStore(subscribeCardFocus, isTarget);
  const phone = useLayout() === "phone";
  const active = target && !resolved && !disabled && !phone;
  useShortcut("thread.resolve", activate, { enabled: active, when: isTarget });
  const hint = useShortcutHints();
  return {
    button,
    activate,
    disabled,
    error: mutation.error,
    tooltip: !resolved && !phone ? "Resolve comment" : undefined,
    shortcut: active ? hint("thread.resolve") : {},
  };
}
