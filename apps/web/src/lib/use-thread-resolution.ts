import type { ThreadView } from "@recense/contract";
import { type MutationFilters, useIsMutating, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { mutationMessage, useReviewMutation } from "../api/mutations.ts";
import { useToast } from "../components/ui/Toast.tsx";
import { shortcutCard, subscribeCardFocus } from "./comment-highlights.ts";
import { useLayout } from "./layout.ts";
import { focusReadingTarget } from "./reading-focus.ts";
import { useShortcut, useShortcutHints } from "./use-shortcut.tsx";

export function focusThreadCard(card: HTMLElement) {
  focusReadingTarget(card);
  card.scrollIntoView({ block: "nearest", inline: "nearest" });
}

const surfaceSelector = '[data-thread-surface], [role="dialog"]';
const cardSelector = "[data-thread-card]";

/** Save the order before a refetch can remove the card or its entire group. */
function afterInlineCard(card: HTMLElement, close?: () => void) {
  const surface = card.closest<HTMLElement>(surfaceSelector);
  if (!surface) return;
  let cards = [...surface.querySelectorAll<HTMLElement>(cardSelector)];
  // Diff annotations are slotted into their lines. Their DOM order can be creation order.
  if (surface.matches(".em-diff-pane")) {
    cards = cards
      .map((item) => ({ item, rect: item.getBoundingClientRect() }))
      .sort((a, b) => a.rect.top - b.rect.top || a.rect.left - b.rect.left)
      .map(({ item }) => item);
  }
  const following = cards.slice(cards.indexOf(card) + 1);
  return () => {
    if (!surface.isConnected || surface.closest("[hidden], [inert]")) return;
    for (const previous of following) {
      // Loading a diff can replace a fallback with a slotted card during the request.
      const item = previous.isConnected ? previous : document.getElementById(previous.id);
      if (
        item &&
        !item.hasAttribute("data-resolved") &&
        !item.closest("[hidden], [inert], details:not([open])") &&
        item.closest(surfaceSelector) === surface
      )
        return focusThreadCard(item);
    }
    if (close) close();
    else focusReadingTarget(surface);
  };
}

export function advanceSheet(card: HTMLElement, close: () => void) {
  afterInlineCard(card, close)?.();
}

function requestPath(variables: unknown) {
  return variables && typeof variables === "object" && "path" in variables && typeof variables.path === "string"
    ? variables.path
    : undefined;
}

export function useThreadResolution(
  reviewId: string,
  thread: ThreadView,
  enabled: boolean,
  onResolved?: (card: HTMLElement) => void,
) {
  const button = useRef<HTMLButtonElement>(null);
  const advance = useRef(onResolved);
  useLayoutEffect(() => {
    // The popover keys its card by thread. A close or a switch retires this callback.
    advance.current = onResolved;
    return () => {
      advance.current = undefined;
    };
  }, [onResolved]);
  const toast = useToast();
  const mutation = useReviewMutation(reviewId);
  const client = useQueryClient();
  const resolved = thread.state === "resolved";
  const path = `/api/v1/threads/${encodeURIComponent(thread.id)}`;
  // The same thread can be open in two panes or remount while a write is in flight.
  const writes: MutationFilters = {
    predicate: ({ state: { variables } }) => {
      const request = requestPath(variables);
      if (!request) return false;
      return (
        request.startsWith(`${path}/`) ||
        (request.startsWith("/api/v1/comments/") &&
          thread.comments.some((comment) => request === `/api/v1/comments/${encodeURIComponent(comment.id)}`))
      );
    },
  };
  const pending = useIsMutating(writes) > 0;
  const disabled = !enabled || pending;
  const reopen = { path: `${path}/reopen` };
  const activate = () => {
    const card = button.current?.closest<HTMLElement>(cardSelector);
    if (!card || disabled || client.isMutating(writes)) return false;
    if (resolved) {
      mutation.mutate(reopen);
      return true;
    }
    // The open popover also accepts Resolve from the reading pane. Keep that shortcut's
    // starting focus eligible, but never take focus from a reply outside this card.
    const dialogFocus = card.closest('[role="dialog"]') ? document.activeElement : null;
    const move = onResolved ? () => advance.current?.(card) : afterInlineCard(card);
    // Per-call mutation callbacks are dropped on unmount, including when Hide resolved is on.
    void mutation.mutateAsync({ path: `${path}/resolve` }).then(
      () => {
        toast.show({
          title: "Thread resolved",
          action: {
            label: "Reopen",
            onSelect: () => {
              if (!client.isMutating({ predicate: ({ state }) => requestPath(state.variables) === reopen.path }))
                void mutation
                  .mutateAsync(reopen)
                  .catch((error: Error) => toast.show({ tone: "danger", title: mutationMessage(error) }));
            },
          },
        });
        // A pending write can outlive the card or the reader's decision to work elsewhere.
        const focus = document.activeElement;
        if (
          !focus ||
          focus === document.body ||
          card.contains(focus) ||
          (focus === dialogFocus && !(focus instanceof HTMLTextAreaElement))
        )
          move?.();
      },
      // The card displays mutation.error in place.
      () => undefined,
    );
    return true;
  };
  const isTarget = () => {
    const card = button.current?.closest(cardSelector);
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
