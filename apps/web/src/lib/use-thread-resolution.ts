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

export function useCommentsSheetResolution(
  close: () => void,
  text: () => HTMLElement | null,
  opener?: () => HTMLElement | null,
) {
  const resolvedLast = useRef(false);
  return {
    onResolved(card: HTMLElement) {
      afterInlineCard(card, () => {
        resolvedLast.current = true;
        close();
      })?.();
    },
    returnFocus() {
      if (!resolvedLast.current) return opener?.() ?? null;
      resolvedLast.current = false;
      return text();
    },
  };
}

function isTextField(target: EventTarget | null | undefined) {
  return (
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLInputElement &&
      ["text", "search", "email", "url", "tel", "number", "password"].includes(target.type)) ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}

function trackResolutionFocus(card: HTMLElement) {
  const dialog = card.closest('[role="dialog"]');
  const start = document.activeElement;
  // A refetch can remove a field the reader just entered, leaving no trace in activeElement.
  let enteredField = false;
  const onFocus = (event: FocusEvent) => {
    if (isTextField(event.composedPath()[0])) enteredField = true;
  };
  document.addEventListener("focusin", onFocus, true);
  return () => {
    document.removeEventListener("focusin", onFocus, true);
    const focus = document.activeElement;
    if (enteredField || isTextField(focus)) return false;
    // Disabling Resolve can blur it to body, then Radix can focus the dialog itself.
    return (
      !focus || focus === document.body || card.contains(focus) || (!!dialog && (focus === dialog || focus === start))
    );
  };
}

// A provider shows one toast at a time, shared by every mounted copy of a thread.
const resolutionToasts = new WeakMap<ReturnType<typeof useToast>, { path: string; close: () => void }>();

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
    const previous = resolutionToasts.get(toast);
    if (previous?.path === path) previous.close();
    if (resolved) {
      mutation.mutate(reopen);
      return true;
    }
    const finishFocus = trackResolutionFocus(card);
    const move = onResolved ? () => advance.current?.(card) : afterInlineCard(card);
    // Per-call mutation callbacks are dropped on unmount, including when Hide resolved is on.
    void mutation.mutateAsync({ path: `${path}/resolve` }).then(
      () => {
        const shouldMove = finishFocus();
        const handle = toast.show({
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
        resolutionToasts.set(toast, { path, close: handle.close });
        if (shouldMove) move?.();
      },
      // The card displays mutation.error in place.
      finishFocus,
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
