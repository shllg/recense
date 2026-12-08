import {
  type InfiniteData,
  type QueryClient,
  type QueryKey,
  type UseInfiniteQueryResult,
  useQueryClient,
} from "@tanstack/react-query";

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
  const { refetch, fetchNextPage } = query;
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
  return { retry, loadMore, ready: () => pageState(client, queryKey) === "ready" };
}
