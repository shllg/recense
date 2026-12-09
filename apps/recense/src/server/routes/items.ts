import {
  ITEM_KINDS,
  ItemKindList,
  ItemQueryRequest,
  ItemQueryResult,
  ItemSearchQuery,
  ItemSearchResult,
} from "@recense/contract";
import type { Hono } from "hono";
import type { Queries } from "../../db/client.ts";
import { searchItems } from "../../db/repo/item-search.ts";
import { createItemQuery } from "../../db/repo/items.ts";
import type { AppDeps } from "../app.ts";
import type { AppEnv } from "../auth/principal.ts";
import { parseBody } from "../http/body.ts";
import { ApiError } from "../http/errors.ts";
import { type FileSetting, readFileSetting, readSettings } from "../settings.ts";

export function itemRoutes(app: Hono<AppEnv>, deps: AppDeps) {
  const queryItems = createItemQuery(deps.db);
  async function options(ownerId: string, q: Queries, file: FileSetting) {
    const settings = await readSettings(ownerId, q, file);
    return {
      now: deps.now(),
      approvedActiveHours: settings.approvedActiveHours.value,
      approvedActiveLimit: settings.approvedActiveLimit.value,
      agentWaiting: deps.events?.agentWaiting.bind(deps.events),
    };
  }
  app.get("/api/v1/item-kinds", (c) => c.json(ItemKindList.parse({ kinds: ITEM_KINDS })));
  app.post("/api/v1/items/query", async (c) => {
    const request = parseBody(c, ItemQueryRequest);
    const ownerId = c.get("principal").ownerId;
    const file = await readFileSetting(deps.configFile);
    const result = await queryItems(ownerId, request, (q) => options(ownerId, q, file));
    return c.json(ItemQueryResult.parse(result));
  });
  app.get("/api/v1/items/search", async (c) => {
    const query = ItemSearchQuery.safeParse(c.req.query());
    if (!query.success) throw new ApiError("invalid_request");
    const ownerId = c.get("principal").ownerId;
    const file = await readFileSetting(deps.configFile);
    const settings = await deps.db.read((q) => options(ownerId, q, file));
    const result = await searchItems(ownerId, deps.db, query.data, settings);
    return c.json(ItemSearchResult.parse(result));
  });
}
