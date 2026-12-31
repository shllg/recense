import {
  APPROVED_ACTIVE_HOURS,
  APPROVED_ACTIVE_LIMIT,
  type CreateItemViewRequest,
  GrantIssued,
  InboxGroup,
  type InboxItem,
  type IssueGrantRequest,
  type ItemTagsChange,
  ItemView,
  ItemViewList,
  type ItemViewPreferenceChange,
  placePin,
  type RetireRequest,
  type ReviewPinPlaceRequest,
  type ReviewView,
  type RevisionView,
  type SettingsView,
  type SnoozeRequest,
  TagIdentity,
  type ThreadView,
  type UpdateItemViewRequest,
  type ViewedRequest,
} from "@recense/contract";
import {
  type MutationFilters,
  type MutationKey,
  type QueryClient,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { useMemo, useSyncExternalStore } from "react";
import { isUnsentComment } from "../lib/comments.ts";
import {
  beginDraftSave,
  clearDraft,
  clearDraftIfUnchanged,
  finishDraftSave,
  isDraftSaving,
  subscribeDrafts,
  trackReviewDraftSave,
} from "../lib/drafts.ts";
import { inboxSections } from "../lib/inbox-list.ts";
import { recordOwnViewSave, recordSentViewSave } from "../lib/own-view-saves.ts";
import { cancelFirstItemsRead, refreshQueries } from "../lib/query-refresh.ts";
import { isDraftAnswer, isPickThread } from "../lib/questions.ts";
import { useReadOnlyReview } from "../lib/read-only-review.ts";
import { viewedState } from "../lib/viewed-state.ts";
import { viewedTargets } from "../lib/viewed-targets.ts";
import { ApiError, change, patch, post } from "./client.ts";
import { grantsPath, grantsQuery, type InboxData, serverNow, viewsQuery } from "./queries.ts";

function applyViewed(view: RevisionView, body: ViewedRequest): RevisionView {
  if (view.seq !== body.revision) return view;
  const { paths, topics } = viewedTargets(view, body);
  const viewedTopics = view.viewedTopics.filter((mark) => !topics.has(mark.slug));
  if (body.viewed) for (const slug of topics) viewedTopics.push({ slug, viewed: "viewed", viewedOn: body.revision });
  return {
    ...view,
    viewedTopics,
    files: view.files.map((file) => {
      if (file.role !== "diff" || !paths.has(file.path)) return file;
      const { viewed: _viewed, viewedOn: _viewedOn, ...rest } = file;
      return body.viewed ? { ...rest, viewed: "viewed", viewedOn: body.revision } : rest;
    }),
  };
}

// Session state outlives mounted mutation observers, including failures awaiting dismissal.
export function useViewedChanges(reviewId: string) {
  const store = viewedState(useQueryClient());
  const changes = useSyncExternalStore(store.subscribe, store.snapshot);
  return useMemo(() => changes.filter((change) => change.reviewId === reviewId), [changes, reviewId]);
}
export function useViewedErrors(reviewId: string) {
  const store = viewedState(useQueryClient());
  const changes = useViewedChanges(reviewId);
  return { errors: changes.filter((change) => change.status === "error"), dismiss: store.dismiss };
}
export function useViewedRevision(reviewId: string, view: RevisionView | undefined) {
  const changes = useViewedChanges(reviewId);
  return useMemo(
    () =>
      view &&
      changes.reduce(
        (current, change) => (change.status !== "error" ? applyViewed(current, change.body) : current),
        view,
      ),
    [view, changes],
  );
}
export function useViewedMutation(reviewId: string) {
  const readOnly = useReadOnlyReview();
  const client = useQueryClient();
  const store = viewedState(client);
  return useMutation({
    scope: { id: `viewed:${reviewId}` },
    mutationFn: (body: ViewedRequest) => {
      if (readOnly) throw new Error("This is a sample. Nothing is saved.");
      return change(`/api/v1/reviews/${encodeURIComponent(reviewId)}/viewed`, "PUT", body);
    },
    onMutate: (body) => {
      if (readOnly) return;
      const server = client.getQueryData<RevisionView>(["revision", reviewId, body.revision]);
      if (!server) return store.start(reviewId, body);
      // Only a file unmark needs optimistic topic membership from earlier writes.
      const view =
        !body.viewed && body.paths.length
          ? store
              .snapshot()
              .reduce(
                (current, change) =>
                  change.reviewId === reviewId && change.status !== "error"
                    ? applyViewed(current, change.body)
                    : current,
                server,
              )
          : server;
      return store.start(reviewId, body, viewedTargets(view, body));
    },
    onSettled: (_data, error, _body, id) => {
      if (readOnly) return;
      if (id !== undefined) store.settle(id, error);
      refreshQueries(client, [["revision", reviewId]], { settled: true });
    },
  });
}

export function mutationMessage(error: Error) {
  return error instanceof ApiError && error.code === "stale_revision"
    ? "This page is out of date. Reload to see the newest revision."
    : error instanceof ApiError
      ? error.message
      : "The request failed. Try again.";
}
export type LifecycleAction =
  | { action: "snooze"; body: SnoozeRequest }
  | { action: "unsnooze" }
  | { action: "retire"; body: RetireRequest }
  | { action: "reopen" }
  | { action: "bin" };

/** Snooze, unsnooze, retire, reopen and move to the bin. The server's own message reaches the caller as an ApiError. */
export function useLifecycleMutation(reviewId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (input: LifecycleAction) => {
      const path = `/api/v1/reviews/${encodeURIComponent(reviewId)}`;
      if (input.action === "bin") {
        await change(`${path}/bin`, "POST");
        // No review refetch: the page navigates away first, and it would answer 409 review_in_bin.
        void invalidateItemLists(client);
        void client.invalidateQueries({ queryKey: ["bin"] });
        return;
      }
      await change(`${path}/${input.action}`, "POST", "body" in input ? input.body : undefined);
      // The caller closes its dialog when the server answers; the refetch lands after.
      if (input.action === "retire") void client.invalidateQueries({ queryKey: ["revision", reviewId] });
      void client.invalidateQueries({ queryKey: ["review", reviewId] });
      void invalidateItemLists(client);
    },
    onError: (error) => {
      // Unsent comments appeared elsewhere: refetch so the dialog can name the new count.
      if (error instanceof ApiError && error.code === "unsent_comments") {
        void client.invalidateQueries({ queryKey: ["revision", reviewId] });
        void client.invalidateQueries({ queryKey: ["review", reviewId] });
        void invalidateItemLists(client);
      }
    },
  });
}

function invalidateItemLists(client: QueryClient) {
  cancelFirstItemsRead(client);
  return Promise.all([
    client.invalidateQueries({ queryKey: ["inbox"] }),
    client.invalidateQueries({ queryKey: ["items"] }),
  ]);
}

type Accepted =
  | { kind: "send"; revision: number; followPicks: string[] }
  | { kind: "approve"; revision: number; accepts: ReadonlySet<string> };

/** Shows an accepted Send or Approve in the cached review, inbox and revisions before the refetch lands. */
function applyAccepted(client: QueryClient, reviewId: string, accepted: Accepted) {
  const { kind, revision } = accepted;
  const inbox = client.getQueryData<InboxData>(["inbox"]);
  const settings = client.getQueryData<SettingsView>(["settings"]);
  const estimate = serverNow(inbox);
  // The server's clock tells which answer is newer; cache write times do not, as optimistic writes bump them.
  const settingsTime = settings ? Date.parse(settings.serverTime) : Number.NaN;
  const inboxTime = inbox ? Date.parse(inbox.serverTime) : Number.NaN;
  const settingsHours = settings?.approvedActiveHours.value;
  const inboxHours = inbox?.approvedActiveHours;
  const useSettings = settingsHours !== undefined && (inboxHours === undefined || !(settingsTime < inboxTime));
  const approvedActiveHours = (useSettings ? settingsHours : inboxHours) ?? APPROVED_ACTIVE_HOURS;
  const settingsLimit = settings?.approvedActiveLimit?.value;
  const inboxLimit = inbox?.approvedActiveLimit;
  const useSettingsLimit = settingsLimit !== undefined && (inboxLimit === undefined || !(settingsTime < inboxTime));
  const approvedActiveLimit = (useSettingsLimit ? settingsLimit : inboxLimit) ?? APPROVED_ACTIVE_LIMIT;
  const change = <T extends InboxItem>(item: T): T => {
    const activeUntil =
      approvedActiveHours === 0 || (approvedActiveLimit === 0 && item.groupId === null)
        ? null
        : new Date(estimate + approvedActiveHours * 3_600_000).toISOString();
    return kind === "approve"
      ? {
          ...item,
          state: "approved",
          unsentCount: Math.max(0, item.unsentCount - accepted.accepts.size),
          list: activeUntil === null ? "done" : "active",
          snoozed: false,
          snoozedUntil: null,
          activeUntil,
        }
      : { ...item, unsentCount: 0, pendingSend: true };
  };
  // Only a loaded item changes; anything else in the cache is left to the refetch.
  client.setQueryData<ReviewView>(["review", reviewId], (view) => {
    if (view?.id !== reviewId) return view;
    const updated = change(view);
    if (kind !== "approve") return updated;
    return {
      ...updated,
      revisions: view.revisions.map((entry) => (entry.seq === revision ? { ...entry, approval: "approved" } : entry)),
    };
  });
  client.setQueryData<InboxData>(["inbox"], (list) =>
    Array.isArray(list?.items)
      ? { ...list, items: list.items.map((item) => (item.id === reviewId ? change(item) : item)) }
      : list,
  );
  if (kind === "send" || accepted.accepts.size) {
    // Apply the same approval to older views even if the row or its choices differ there.
    const included = (comment: ThreadView["comments"][number]) =>
      isUnsentComment(comment) && (kind === "send" || accepted.accepts.has(comment.id));
    const followed = new Set(kind === "send" ? accepted.followPicks : []);
    // Older cached views may not have loaded the new pick or answer yet.
    const sent = kind === "send" ? client.getQueryData<RevisionView>(["revision", reviewId, revision]) : undefined;
    const decided = new Set<string>();
    for (const { target, comments, needsYou } of sent?.threads ?? []) {
      // Row ids can match a file question from a different revision.
      if (needsYou) continue;
      if (target.kind === "question" && comments.some((c) => isDraftAnswer(c) || followed.has(c.id)))
        decided.add(target.questionId);
    }
    client.setQueriesData<RevisionView>({ queryKey: ["revision", reviewId] }, (view) =>
      view
        ? {
            ...view,
            threads: view.threads.map((thread) => {
              if (thread.target.kind === "question" && decided.has(thread.target.questionId) && isPickThread(thread)) {
                return {
                  ...thread,
                  comments: thread.comments.map((c) => {
                    if (!c.pick) return c;
                    const pick = { ...c.pick };
                    delete pick.stands;
                    if (followed.has(c.id)) {
                      pick.followed = true;
                      if (!pick.questionChanged) pick.stands = true;
                    }
                    return { ...c, pick };
                  }),
                };
              }
              return thread.comments.some(included)
                ? {
                    ...thread,
                    state: "sent",
                    comments: thread.comments.map((comment) =>
                      included(comment) ? { ...comment, sent: true, sentOn: revision } : comment,
                    ),
                  }
                : thread;
            }),
          }
        : view,
    );
  }
}

function hasDraft(variables: unknown) {
  return (
    typeof variables === "object" &&
    variables !== null &&
    "draft" in variables &&
    typeof variables.draft === "object" &&
    variables.draft !== null
  );
}

// Paused saves are excluded so offline waits never stall the order; their remount loss
// belongs to the Composer, not here.
export const runningCommentSaves: MutationFilters = {
  predicate: (mutation) => !mutation.state.isPaused && hasDraft(mutation.state.variables),
};

export function useReviewMutation<T = undefined>(
  reviewId: string,
  key?: string,
  schema?: { parse(value: unknown): T },
) {
  const readOnly = useReadOnlyReview();
  const client = useQueryClient();
  const pending = useSyncExternalStore(subscribeDrafts, () => (key ? isDraftSaving(key) : false));
  const mutation = useMutation({
    mutationFn: async ({
      path,
      method = "POST",
      body,
      draft,
      deleteDraft,
      refresh = "await",
      accepted,
    }: {
      path: string;
      method?: "POST" | "PATCH" | "DELETE";
      body?: unknown;
      draft?: { key: string; text: string };
      deleteDraft?: string;
      /**
       * "background" resolves when the server answers and refetches without waiting, so a stalled
       * network cannot keep the caller busy (Send, Approve). The default waits for the refetch: a
       * saved comment must show in the unsent count before the Send bar judges it. An answer also
       * cancels stale revision reads and keeps the editor's draft through the refetch.
       */
      refresh?: "await" | "background" | "answer";
      /**
       * What the server did when it accepted this write: the cached review, inbox and revisions show it
       * at once, the way the server will, until the refetch corrects them. This closes the gap in
       * which a second Send or Approve would still look possible.
       */
      accepted?: Accepted;
    }) => {
      if (readOnly) throw new Error("This is a sample. Nothing is saved.");
      if (draft && !beginDraftSave(draft.key)) throw new Error("This draft is already saving.");
      const finishReviewSave = draft || deleteDraft ? trackReviewDraftSave(reviewId) : undefined;
      const answer = refresh === "answer";
      const revisions = { queryKey: ["revision", reviewId] };
      const refetch = () =>
        Promise.all([
          client.invalidateQueries(revisions),
          client.invalidateQueries({ queryKey: ["review", reviewId] }),
          invalidateItemLists(client),
        ]);
      try {
        let result: T | undefined;
        try {
          try {
            if (answer) await client.cancelQueries(revisions);
            if (schema) result = await change(path, method, body, schema);
            else await change(path, method, body);
            if (accepted) {
              await client.cancelQueries(revisions);
              applyAccepted(client, reviewId, accepted);
            }
          } finally {
            // Restart cancelled reads even on refusal. A revision switch during the request
            // can start another first read that invalidation would otherwise reuse.
            if (answer) {
              await client.cancelQueries(revisions);
              await refetch();
            } else if (refresh === "background") void refetch().catch(() => undefined);
          }
          if (draft) clearDraftIfUnchanged(draft.key, draft.text);
          if (deleteDraft) clearDraft(deleteDraft);
        } finally {
          if (draft) finishDraftSave(draft.key);
        }
        if (refresh === "await") await refetch();
        return result;
      } finally {
        finishReviewSave?.();
      }
    },
  });
  return { ...mutation, isPending: pending || mutation.isPending };
}

/** Drop a deleted review's cached data after leaving its route. */
export function removeReviewQueries(client: QueryClient, reviewId: string) {
  client.removeQueries({ queryKey: ["review", reviewId] });
  client.removeQueries({ queryKey: ["revision", reviewId] });
  client.removeQueries({ queryKey: grantsQuery(reviewId).queryKey });
}

function refreshGrants(client: QueryClient, reviewId: string, action: "issue" | "revoke") {
  const { queryKey } = grantsQuery(reviewId);
  // A first read started when the menu opened may still predate the write.
  void client.cancelQueries({ queryKey });
  if (action === "revoke") client.setQueryData(queryKey, { grants: [] });
  void client.invalidateQueries({ queryKey, refetchType: "all" });
}

export function useIssueGrant(reviewId: string, scopes: IssueGrantRequest["scopes"]) {
  const client = useQueryClient();
  return useMutation({
    // Never queue a clipboard operation for a later reconnect or keep the issued code after reset.
    networkMode: "always",
    gcTime: 0,
    mutationFn: () => post(grantsPath(reviewId), { scopes } satisfies IssueGrantRequest, GrantIssued),
    onSuccess: () => refreshGrants(client, reviewId, "issue"),
  });
}

export function useRevokeGrants(reviewId: string) {
  const client = useQueryClient();
  return useMutation({
    networkMode: "always",
    mutationFn: () => change(grantsPath(reviewId), "DELETE"),
    onSuccess: () => refreshGrants(client, reviewId, "revoke"),
  });
}

export function isMissingView(error: unknown) {
  return error instanceof ApiError && error.status === 404;
}

function withoutView(list: ItemViewList, key: string) {
  return { views: list.views.filter((view) => view.key !== key) };
}

function useViewMutation<T, R>(
  mutationFn: (input: T) => Promise<R>,
  apply: (list: ItemViewList, result: R, input: T) => ItemViewList,
  addressedKey?: (input: T) => string | undefined,
  mutationKey?: MutationKey,
) {
  const client = useQueryClient();
  async function reconcile(update: (list: ItemViewList) => ItemViewList) {
    const options = viewsQuery();
    const { queryKey } = options;
    await client.cancelQueries({ queryKey });
    const list = client.getQueryData(queryKey);
    if (list === undefined) {
      await client.prefetchQuery(options);
      return;
    }
    client.setQueryData(queryKey, update(list));
    void client.invalidateQueries({ queryKey });
  }
  return useMutation({
    mutationKey,
    mutationFn,
    onSuccess: (result, input) => reconcile((list) => apply(list, result, input)),
    onError: (error, input) => {
      const key = addressedKey?.(input);
      if (key && isMissingView(error)) return reconcile((list) => withoutView(list, key));
    },
  });
}

export function useCreateView() {
  return useViewMutation(
    (body: CreateItemViewRequest) => post("/api/v1/views", body, ItemView),
    (list, created) => (list.views.some(({ key }) => key === created.key) ? list : { views: [...list.views, created] }),
  );
}
export const viewUpdateKey = (id: string | undefined) => ["update-view", id] as const;

export function useUpdateView(id: string | undefined, kind: "filters" | "rename") {
  return useViewMutation(
    async (body: UpdateItemViewRequest) => {
      if (!id) throw new Error("Missing view");
      const finish =
        body.definition && body.revision !== undefined
          ? recordSentViewSave(id, body.revision, body.definition)
          : undefined;
      try {
        const saved = await patch(`/api/v1/views/${encodeURIComponent(id)}`, body, ItemView);
        if (saved.revision !== null) recordOwnViewSave(id, body.revision ?? saved.revision - 1, saved.revision);
        return saved;
      } finally {
        finish?.();
      }
    },
    (list, saved) => ({
      views: list.views.map((entry) =>
        entry.key === saved.key && (entry.revision ?? 0) < (saved.revision ?? 0) ? saved : entry,
      ),
    }),
    () => id,
    kind === "filters" ? viewUpdateKey(id) : undefined,
  );
}
export function useDeleteView() {
  return useViewMutation(
    async (id: string) => {
      try {
        await change(`/api/v1/views/${encodeURIComponent(id)}`, "DELETE");
        return "deleted" as const;
      } catch (error) {
        if (isMissingView(error)) return "alreadyDeleted" as const;
        throw error;
      }
    },
    (list, _, id) => withoutView(list, id),
  );
}
export function useChangeViewPreference() {
  return useViewMutation(
    ({ key, ...body }: ItemViewPreferenceChange & { key: string }) =>
      patch(`/api/v1/view-preferences/${encodeURIComponent(key)}`, body, ItemViewList),
    (_, list) => list,
    ({ key }) => key,
  );
}

function useTagMutation<T, R>(mutationFn: (input: T) => Promise<R>, itemId?: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn,
    onSettled: () =>
      refreshQueries(client, [["tags"], ["inbox"], ["items"], itemId ? ["review", itemId] : ["review"], ["done"]], {
        settled: true,
      }),
  });
}
export function useCreateTag() {
  return useTagMutation((name: string) => post("/api/v1/tags", { name }, TagIdentity));
}
export function useRenameTag() {
  return useTagMutation(({ id, name }: TagIdentity) =>
    patch(`/api/v1/tags/${encodeURIComponent(id)}`, { name }, TagIdentity),
  );
}
export function useDeleteTag() {
  return useTagMutation((id: string) => change(`/api/v1/tags/${encodeURIComponent(id)}`, "DELETE"));
}
function itemTagPath(itemId: string, tagId: string) {
  return `/api/v1/items/${encodeURIComponent(itemId)}/tags/${encodeURIComponent(tagId)}`;
}
export function useAddItemTag(itemId: string) {
  return useTagMutation((id: string) => change(itemTagPath(itemId, id), "PUT"), itemId);
}
export function useRemoveItemTag(itemId: string) {
  return useTagMutation((id: string) => change(itemTagPath(itemId, id), "DELETE"), itemId);
}
export function useChangeItemTags(itemId: string) {
  return useTagMutation(
    (body: ItemTagsChange) => change(`/api/v1/items/${encodeURIComponent(itemId)}/tags`, "PATCH", body),
    itemId,
  );
}

export function useCreateGroup() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (name: string) => post("/api/v1/groups", { name }, InboxGroup),
    onSuccess: () => {
      void invalidateItemLists(client);
    },
  });
}
export function useRenameGroup() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, name }: InboxGroup) => patch(`/api/v1/groups/${encodeURIComponent(id)}`, { name }, InboxGroup),
    onSuccess: () => {
      void invalidateItemLists(client);
      void client.invalidateQueries({ queryKey: ["review"] });
    },
  });
}
export function useDeleteGroup() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => change(`/api/v1/groups/${encodeURIComponent(id)}`, "DELETE"),
    onSuccess: () => {
      void invalidateItemLists(client);
      void client.invalidateQueries({ queryKey: ["review"] });
    },
  });
}
export function useMoveToGroup(reviewId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (groupId: string | null) =>
      change(`/api/v1/reviews/${encodeURIComponent(reviewId)}/group`, "PUT", { groupId }),
    onSuccess: () => {
      void invalidateItemLists(client);
      void client.invalidateQueries({ queryKey: ["review", reviewId] });
    },
  });
}

export function usePinReview(reviewId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (pinned: boolean) => change(`/api/v1/reviews/${encodeURIComponent(reviewId)}/pin`, "PUT", { pinned }),
    onSuccess: () =>
      Promise.all([invalidateItemLists(client), client.invalidateQueries({ queryKey: ["review", reviewId] })]),
  });
}

export function usePlacePin() {
  const client = useQueryClient();
  return useMutation({
    mutationKey: ["pin-place"],
    scope: { id: "pin-place" },
    mutationFn: ({ reviewId, place }: { reviewId: string; place: ReviewPinPlaceRequest }) =>
      change(`/api/v1/reviews/${encodeURIComponent(reviewId)}/pin/place`, "PUT", place),
    onMutate: async ({ reviewId, place }) => {
      await client.cancelQueries({ queryKey: ["inbox"] });
      client.setQueriesData<InboxData>({ queryKey: ["inbox"] }, (data) => {
        if (!data) return data;
        const pins = inboxSections(data.items, serverNow(data)).find((section) => section.list === "pinned");
        const order = placePin(pins?.rows.map((row) => row.id) ?? [], reviewId, place);
        if (!order) return data;
        const positions = new Map(order.map((id, index) => [id, index + 1]));
        return {
          ...data,
          items: data.items.map((item) =>
            positions.has(item.id) ? { ...item, pinOrder: positions.get(item.id) ?? null } : item,
          ),
        };
      });
    },
    onSettled: (_data, error, { reviewId }) => {
      cancelFirstItemsRead(client);
      void client.invalidateQueries({ queryKey: ["items"] });
      // Settle promptly; the pin list waits for placements and this refetch before announcing the saved place.
      void client.invalidateQueries({
        queryKey: ["inbox"],
        // An earlier success must not undo the next queued move's optimistic order.
        refetchType: !error && client.isMutating({ mutationKey: ["pin-place"] }) > 1 ? "none" : "active",
      });
      void client.invalidateQueries({ queryKey: ["review", reviewId] });
    },
  });
}
