import {
  ITEM_KINDS,
  ItemBranchRequest,
  ItemBranchResult,
  ItemKindList,
  ItemProjectRequest,
  ItemProjectResult,
  ItemQueryRequest,
  ItemQueryResult,
  ItemSearchRequest,
  ItemSearchResult,
} from "@recense/contract";
import type { Hono } from "hono";
import type { Queries } from "../../db/client.ts";
import { searchItems } from "../../db/repo/item-search.ts";
import { createItemQuery, searchItemBranches, searchItemProjects } from "../../db/repo/items.ts";
import type { AppDeps } from "../app.ts";
import type { AppEnv } from "../auth/principal.ts";
import { parseBody } from "../http/body.ts";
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
  app.post("/api/v1/items/search", async (c) => {
    const request = parseBody(c, ItemSearchRequest);
    const ownerId = c.get("principal").ownerId;
    const file = await readFileSetting(deps.configFile);
    const settings = await deps.db.read((q) => options(ownerId, q, file));
    const result = await searchItems(ownerId, deps.db, request, settings);
    return c.json(ItemSearchResult.parse(result));
  });
  app.post("/api/v1/items/branches", async (c) => {
    const { q } = parseBody(c, ItemBranchRequest);
    const ownerId = c.get("principal").ownerId;
    const result = await deps.db.read((queries) => searchItemBranches(ownerId, queries, q));
    return c.json(ItemBranchResult.parse(result));
  });
  app.post("/api/v1/items/projects", async (c) => {
    const { q } = parseBody(c, ItemProjectRequest);
    const ownerId = c.get("principal").ownerId;
    const result = await deps.db.read((queries) => searchItemProjects(ownerId, queries, q));
    return c.json(ItemProjectResult.parse(result));
  });
}
