import type { ThreadView } from "@recense/contract";
import { useRef, useSyncExternalStore } from "react";
import { useReviewMutation } from "../api/mutations.ts";
import { shortcutCard, subscribeCardFocus } from "./comment-highlights.ts";
import { contributorOnly } from "./contributors.ts";
import { useLayout } from "./layout.ts";
import { useShortcut, useShortcutHints } from "./use-shortcut.tsx";

export function useThreadResolution(reviewId: string, thread: ThreadView, enabled: boolean) {
  const button = useRef<HTMLButtonElement>(null);
  const mutation = useReviewMutation(reviewId);
  const resolved = thread.state === "resolved";
  const disabled = !enabled || mutation.isPending;
  const path = `/api/v1/threads/${encodeURIComponent(thread.id)}`;
  const activate = () => mutation.mutate({ path: `${path}/${resolved ? "reopen" : "resolve"}` });
  const isTarget = () => {
    const card = button.current?.closest("[data-thread-card]");
    if (!card || card.closest("[hidden], [inert]")) return false;
    const focused = shortcutCard();
    return focused ? focused === card : !!card.closest("[data-reading-thread-popover]");
  };
  const target = useSyncExternalStore(subscribeCardFocus, isTarget);
  const phone = useLayout() === "phone";
  const active = target && !resolved && !disabled && !phone;
  useShortcut(
    "thread.resolve",
    () => {
      if (!button.current) return false;
      button.current.click();
      return true;
    },
    { enabled: active, when: isTarget },
  );
  const hint = useShortcutHints();
  return {
    button,
    activate,
    dismiss: () => mutation.mutateAsync({ path: `${path}/resolve` }),
    undo: () => mutation.mutateAsync({ path: `${path}/reopen` }),
    disabled,
    error: mutation.error,
    tooltip: !resolved && !phone ? (contributorOnly(thread) ? "Dismiss comment" : "Resolve comment") : undefined,
    shortcut: active ? hint("thread.resolve") : {},
  };
}
