import {
  type BinQuery,
  BinView,
  type DoneQuery,
  DoneView,
  InboxList,
  type ItemQueryDefinition,
  ItemQueryResult,
  ReviewView,
  RevisionView,
  SampleView,
  SettingsView,
  TagList,
  ThemeList,
} from "@recense/contract";
import { infiniteQueryOptions, keepPreviousData, queryOptions } from "@tanstack/react-query";
import { viewedState } from "../lib/viewed-state.ts";
import { get, post } from "./client.ts";

/** Inbox cache data records both browser clocks when the response arrived, in milliseconds. */
export type InboxData = InboxList & { receivedAt: number; receivedMono: number };

// Use the larger elapsed time: wall time counts sleep, monotonic time survives a backward wall-clock change.
// A forward wall-clock change looks like sleep and can move a row early until the next refetch.
export function serverNow(data: Partial<InboxData> | undefined, wall = Date.now(), mono = performance.now()) {
  if (
    !data ||
    typeof data.receivedAt !== "number" ||
    typeof data.receivedMono !== "number" ||
    !Number.isFinite(data.receivedAt) ||
    !Number.isFinite(data.receivedMono)
  )
    return wall;
  const estimate = Date.parse(data.serverTime ?? "") + Math.max(wall - data.receivedAt, mono - data.receivedMono);
  return Number.isFinite(estimate) ? estimate : wall;
}

export const inboxQuery = () =>
  queryOptions({
    queryKey: ["inbox"],
    queryFn: async ({ signal }): Promise<InboxData> => {
      const list = await get("/api/v1/reviews", InboxList, signal);
      const receivedAt = Date.now();
      const receivedMono = performance.now();
      return { ...list, receivedAt, receivedMono };
    },
  });
export const reviewQuery = (id: string) =>
  queryOptions({
    queryKey: ["review", id],
    queryFn: ({ signal }) => get(`/api/v1/reviews/${encodeURIComponent(id)}`, ReviewView, signal),
  });
export const settingsQuery = () =>
  queryOptions({
    queryKey: ["settings"],
    queryFn: ({ signal }) => get("/api/v1/settings", SettingsView, signal),
  });
export const tagsQuery = () =>
  queryOptions({ queryKey: ["tags"], queryFn: ({ signal }) => get("/api/v1/tags", TagList, signal) });
export const themesQuery = () =>
  queryOptions({
    queryKey: ["themes"],
    queryFn: ({ signal }) => get("/api/v1/themes", ThemeList, signal),
  });
export const binQuery = () =>
  infiniteQueryOptions({
    queryKey: ["bin"],
    initialPageParam: undefined as BinQuery | undefined,
    queryFn: ({ signal, pageParam }) => {
      const query =
        pageParam?.beforeAt && pageParam.beforeId
          ? `?${new URLSearchParams({ beforeAt: pageParam.beforeAt, beforeId: pageParam.beforeId })}`
          : "";
      return get(`/api/v1/bin${query}`, BinView, signal);
    },
    getNextPageParam: (page) => {
      const last = page.items.at(-1);
      return page.more && last ? { beforeAt: last.binnedAt, beforeId: last.id } : undefined;
    },
  });
export const itemsQuery = (definition: ItemQueryDefinition, search?: string) =>
  infiniteQueryOptions({
    queryKey: ["items", definition, search],
    gcTime: 30 * 60_000,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam: cursor, signal }) => {
      const result = await post("/api/v1/items/query", { definition, search, cursor }, ItemQueryResult, signal);
      // Translate the server deadline once, when this page arrives, even when restored from cache.
      const wakeAt =
        result.nextChangeAt &&
        new Date(Date.now() + Date.parse(result.nextChangeAt) - Date.parse(result.serverTime)).toISOString();
      return { ...result, wakeAt };
    },
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });

export const doneQuery = (filters: Omit<DoneQuery, "beforeAt" | "beforeId">) =>
  infiniteQueryOptions({
    queryKey: ["done", filters],
    // The full-list facets stay available while the new filter loads.
    placeholderData: keepPreviousData,
    initialPageParam: undefined as Pick<DoneQuery, "beforeAt" | "beforeId"> | undefined,
    queryFn: ({ signal, pageParam }) => {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries({ ...filters, ...pageParam })) {
        if (value) params.set(key, value);
      }
      return get(`/api/v1/done${params.size ? `?${params}` : ""}`, DoneView, signal);
    },
    getNextPageParam: (page) => {
      const last = page.items.at(-1);
      return page.more && last ? { beforeAt: last.updatedAt, beforeId: last.id } : undefined;
    },
  });
export const revisionQuery = (id: string, seq: number) =>
  queryOptions({
    queryKey: ["revision", id, seq],
    queryFn: ({ signal, client }) =>
      viewedState(client).fetch(id, seq, signal, () =>
        get(`/api/v1/reviews/${encodeURIComponent(id)}/revisions/${seq}`, RevisionView, signal),
      ),
    staleTime: Infinity,
  });

export const sampleQuery = () =>
  queryOptions({
    queryKey: ["sample"],
    queryFn: ({ signal }) => get("/api/v1/sample", SampleView, signal),
    staleTime: Infinity,
  });
