import { OTHER_TOPIC, type RevisionView, type ViewedRequest } from "@recense/contract";
import type { QueryClient } from "@tanstack/react-query";

export type ViewedChange = {
  id: number;
  reviewId: string;
  body: ViewedRequest;
  paths: ReadonlySet<string>;
  topics: ReadonlySet<string>;
  status: "pending" | "success" | "error";
  settled?: number;
  error?: Error;
  failedPaths?: string[];
  failedTopics?: { slug: string; title: string }[];
};

const stores = new WeakMap<QueryClient, ReturnType<typeof createStore>>();
function createStore(client: QueryClient) {
  let clock = 0;
  let changes: ViewedChange[] = [];
  const listeners = new Set<() => void>();
  // A confirmed action can outlive both its optimistic entry and the mounted review.
  const topicActions = new Map<string, Map<string, number>>();
  const completed = new Map<string, number>();
  const publish = (next: ViewedChange[]) => {
    changes = next;
    for (const listener of listeners) listener();
  };
  client.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "success" || event.action.manual) return;
    const [kind, reviewId, seq] = event.query.queryKey;
    if (kind !== "revision") return;
    const started = completed.get(`${reviewId}:${seq}`);
    if (started === undefined) return;
    completed.delete(`${reviewId}:${seq}`);
    const next = changes.filter(
      (change) =>
        !(
          change.reviewId === reviewId &&
          change.body.revision === seq &&
          change.status === "success" &&
          change.settled !== undefined &&
          started > change.settled
        ),
    );
    if (next.length !== changes.length) publish(next);
  });
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => changes,
    topicActions(reviewId: string, revision: number) {
      return topicActions.get(`${reviewId}:${revision}`);
    },
    start(
      reviewId: string,
      body: ViewedRequest,
      targets = { paths: new Set(body.paths), topics: new Set(body.topics) },
    ) {
      const id = ++clock;
      publish([...changes, { id, reviewId, body, ...targets, status: "pending" }]);
      return id;
    },
    settle(id: number, error: Error | null) {
      const current = changes.find((change) => change.id === id);
      if (!current) return;
      const settled = ++clock;
      if (!error && current.topics.size) {
        const key = `${current.reviewId}:${current.body.revision}`;
        const actions = topicActions.get(key) ?? new Map<string, number>();
        for (const slug of current.topics) actions.set(slug, id);
        topicActions.set(key, actions);
      }
      const revision =
        error && client.getQueryData<RevisionView>(["revision", current.reviewId, current.body.revision]);
      const failedTopics = error
        ? current.body.topics?.map((slug) => ({
            slug,
            title:
              slug === OTHER_TOPIC.slug
                ? OTHER_TOPIC.title
                : (revision?.topics.find((topic) => topic.slug === slug)?.title ?? slug),
          }))
        : undefined;
      publish(
        changes.flatMap((change) => {
          if (change.id === id)
            return [
              {
                ...change,
                settled,
                status: error ? ("error" as const) : ("success" as const),
                ...(error ? { error, failedPaths: change.body.paths, failedTopics } : {}),
              },
            ];
          if (!error && change.reviewId === current.reviewId && change.id < id && change.status === "error") {
            const failedPaths = change.failedPaths?.filter((path) => !current.paths.has(path)) ?? [];
            const failedTopics = change.failedTopics?.filter((topic) => !current.topics.has(topic.slug)) ?? [];
            return failedPaths.length || failedTopics.length ? [{ ...change, failedPaths, failedTopics }] : [];
          }
          return [change];
        }),
      );
    },
    dismiss(id: number) {
      publish(changes.filter((change) => change.id !== id || change.status !== "error"));
    },
    async fetch(reviewId: string, seq: number, signal: AbortSignal, load: () => Promise<RevisionView>) {
      const started = ++clock;
      const result = await load();
      // An aborted/obsolete request must never acknowledge an optimistic entry.
      if (!signal.aborted) completed.set(`${reviewId}:${seq}`, started);
      return result;
    },
  };
}
export function viewedState(client: QueryClient) {
  let store = stores.get(client);
  if (!store) {
    store = createStore(client);
    stores.set(client, store);
  }
  return store;
}
