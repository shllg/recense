import { type ItemQueryDefinition, ItemQueryResult } from "@recense/contract";
import { infiniteQueryOptions } from "@tanstack/react-query";
import { post } from "./client.ts";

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
