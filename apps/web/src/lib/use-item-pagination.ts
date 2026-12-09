import {
  type InfiniteData,
  type QueryClient,
  type QueryKey,
  type UseInfiniteQueryResult,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useEffectEvent } from "react";

const followedByRefresh = new WeakSet<Promise<unknown>>();
const focusTimes = new WeakMap<QueryClient, Map<string, number>>();
const focusInterval = 1000;

function shouldRefreshOnFocus(client: QueryClient, queryHash: string) {
  let times = focusTimes.get(client);
  if (!times) {
    times = new Map();
    focusTimes.set(client, times);
  }
  const now = performance.now();
  if (now - (times.get(queryHash) ?? -Infinity) < focusInterval) return false;
  for (const [hash, lastFocus] of times) {
    if (now - lastFocus >= focusInterval) times.delete(hash);
  }
  times.set(queryHash, now);
  return true;
}

function pageState(client: QueryClient, queryKey: QueryKey) {
  if (client.isFetching({ queryKey, exact: true })) return "busy";
  const state = client.getQueryState(queryKey);
  if (state?.status !== "error") return "ready";
  return state.fetchMeta?.fetchMore?.direction === "forward" ? "nextFailed" : "stale";
}

export function useItemPagination(
  queryKey: QueryKey,
  query: UseInfiniteQueryResult<InfiniteData<{ nextCursor: string | null }>>,
) {
  const client = useQueryClient();
  const { refetch, fetchNextPage, isEnabled } = query;
  function refresh(reason: "focus" | "wake") {
    if (!isEnabled) return;
    // Keep the follow-up on this list even if the observer switches filters.
    const activeList = { queryKey, exact: true, type: "active" } as const;
    const cached = client.getQueryCache().find(activeList);
    if (reason === "focus" && cached && !shouldRefreshOnFocus(client, cached.queryHash)) return;
    const refetchPages = () => client.refetchQueries(activeList, { cancelRefetch: false });
    const running = cached?.promise;
    if (running && (reason === "focus" || cached.state.fetchMeta?.fetchMore?.direction === "forward")) {
      // Focus needs a post-focus read. A wake only has to follow an append.
      if (!followedByRefresh.has(running)) {
        followedByRefresh.add(running);
        void running.then(refetchPages, refetchPages);
      }
    } else {
      void refetchPages();
    }
  }
  const refreshOnFocus = useEffectEvent(() => refresh("focus"));
  useEffect(() => {
    if (!isEnabled) return;
    const onFocus = () => refreshOnFocus();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [isEnabled]);

  function retry() {
    const state = pageState(client, queryKey);
    if (state === "busy") return;
    if (state === "nextFailed") void fetchNextPage({ cancelRefetch: false });
    else void refetch({ cancelRefetch: false });
  }
  async function loadMore() {
    const state = pageState(client, queryKey);
    if (state === "busy") return;
    if (state === "stale") {
      const refreshed = await refetch({ cancelRefetch: false });
      if (!refreshed.isSuccess || !refreshed.data.pages.at(-1)?.nextCursor) return;
      // The observer can switch filters while the refresh is in flight.
      if (refreshed.data !== client.getQueryData(queryKey) || pageState(client, queryKey) !== "ready") return;
    }
    await fetchNextPage({ cancelRefetch: false });
  }
  return {
    retry,
    loadMore,
    refreshOnWake: () => refresh("wake"),
    ready: () => pageState(client, queryKey) === "ready",
  };
}
