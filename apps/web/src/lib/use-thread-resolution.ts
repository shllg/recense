import type { RevisionView, ThreadView } from "@recense/contract";
import { type MutationFilters, type QueryClient, useIsMutating, useQueryClient } from "@tanstack/react-query";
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

export type OnResolved = (card: HTMLElement, openIds: ReadonlySet<string>) => void;

function displayedCards(surface: HTMLElement) {
  const cards = [...surface.querySelectorAll<HTMLElement>(cardSelector)].filter(
    (item) => item.closest(surfaceSelector) === surface && !item.closest("[hidden], [inert], details:not([open])"),
  );
  // Diff annotations are slotted into their lines. Their DOM order can be creation order.
  if (surface.matches(".em-diff-pane")) {
    return cards
      .map((item) => ({ item, rect: item.getBoundingClientRect() }))
      .sort((a, b) => a.rect.top - b.rect.top || a.rect.left - b.rect.left)
      .map(({ item }) => item);
  }
  return cards;
}

function afterInlineCard(card: HTMLElement, close?: () => void) {
  const surface = card.closest<HTMLElement>(surfaceSelector);
  if (!surface) return;
  // Hide resolved can remove a whole group. Keep the old order only to locate the starting point.
  const saved = displayedCards(surface).map((item) => item.id);
  const through = saved.indexOf(card.id) + 1;
  return (openIds: ReadonlySet<string>) => {
    if (!surface.isConnected || surface.closest("[hidden], [inert]")) return;
    const cards = displayedCards(surface);
    const positions = new Map(cards.map((item, index) => [item.id, index]));
    const surviving = saved.map((id) => positions.get(id));
    const previous = surviving.slice(0, through).findLast((position) => position !== undefined);
    // With no earlier anchor, don't jump back to a newly reopened card.
    const start = previous === undefined ? surviving.find((position) => position !== undefined) : previous + 1;
    for (const item of cards.slice(start ?? cards.length)) {
      if (openIds.has(item.dataset.threadCard ?? "")) return focusThreadCard(item);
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
    onResolved(card: HTMLElement, openIds: ReadonlySet<string>) {
      afterInlineCard(card, () => {
        resolvedLast.current = true;
        close();
      })?.(openIds);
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

const threadPath = (id: string) => `/api/v1/threads/${encodeURIComponent(id)}`;

function destinations(client: QueryClient, revision: RevisionView) {
  const pending = client.getMutationCache().findAll({ status: "pending" });
  const paths = new Set(pending.map(({ state }) => requestPath(state.variables)));
  return new Set(
    revision.threads.flatMap(({ id, state }) =>
      state !== "resolved" && !paths.has(`${threadPath(id)}/resolve`) ? [id] : [],
    ),
  );
}

let cancelResolutionFocus: (() => void) | undefined;
function trackResolutionFocus(card: HTMLElement) {
  cancelResolutionFocus?.();
  const dialog = card.closest('[role="dialog"]');
  const start = document.activeElement;
  let unsubscribe: (() => void) | undefined;
  const cancel = () => {
    if (cancelResolutionFocus !== cancel) return;
    cancelResolutionFocus = undefined;
    document.removeEventListener("focusin", onFocus, true);
    unsubscribe?.();
  };
  // A refetch can remove a field the reader just entered, leaving no trace in activeElement.
  const onFocus = (event: FocusEvent) => {
    if (isTextField(event.composedPath()[0])) cancel();
  };
  cancelResolutionFocus = cancel;
  document.addEventListener("focusin", onFocus, true);
  return {
    cancel,
    resolved(client: QueryClient, queryKey: readonly unknown[], move?: (ids: ReadonlySet<string>) => void) {
      if (cancelResolutionFocus !== cancel) return;
      const cache = client.getQueryCache();
      const query = cache.find<RevisionView>({ queryKey });
      if (!query || !move) return cancel();
      // Repeated invalidations can end the original promise while its replacement is still fetching.
      const choose = () => {
        if (query.state.fetchStatus !== "idle") return;
        cancel();
        const focus = document.activeElement;
        if (!query.state.data || isTextField(focus)) return;
        // Disabling Resolve can blur it to body, then Radix can focus the dialog itself.
        if (
          !focus ||
          focus === document.body ||
          card.contains(focus) ||
          (dialog && (focus === dialog || focus === start))
        )
          move(destinations(client, query.state.data));
      };
      unsubscribe = cache.subscribe((event) => {
        if (event.query !== query) return;
        if (event.type === "removed") cancel();
        else choose();
      });
      choose();
    },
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
  revision: number,
  thread: ThreadView,
  enabled: boolean,
  onResolved?: OnResolved,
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
  const path = threadPath(thread.id);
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
    const focus = trackResolutionFocus(card);
    const move = onResolved
      ? (openIds: ReadonlySet<string>) => advance.current?.(card, openIds)
      : afterInlineCard(card);
    // Per-call mutation callbacks are dropped on unmount, including when Hide resolved is on.
    void mutation.mutateAsync({ path: `${path}/resolve` }).then(
      () => {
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
        focus.resolved(client, ["revision", reviewId, revision], move);
      },
      // The card displays mutation.error in place.
      focus.cancel,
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
