import { type ItemQueryDefinition, ItemQueryResult } from "@recense/contract";
import { infiniteQueryOptions } from "@tanstack/react-query";
import { ApiError, post } from "./client.ts";

export const itemsQuery = (definition: ItemQueryDefinition, search?: string) =>
  infiniteQueryOptions({
    queryKey: ["items", definition, search],
    gcTime: 30 * 60_000,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam: cursor, signal }) => {
      let result: ItemQueryResult;
      try {
        result = await post("/api/v1/items/query", { definition, search, cursor }, ItemQueryResult, signal);
      } catch (error) {
        if (error instanceof ApiError && error.status === 404 && error.code === "not_found") {
          return { missing: true, items: [], total: 0, nextCursor: null, wakeAt: null, machines: [], projects: [] };
        }
        throw error;
      }
      // Translate the server deadline once, when this page arrives, even when restored from cache.
      const wakeAt =
        result.nextChangeAt &&
        new Date(Date.now() + Date.parse(result.nextChangeAt) - Date.parse(result.serverTime)).toISOString();
      return { ...result, wakeAt, missing: false };
    },
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
