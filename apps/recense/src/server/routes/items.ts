import { ITEM_KINDS, ItemKindList, ItemQueryRequest, ItemQueryResult } from "@recense/contract";
import type { Hono } from "hono";
import { createItemQuery } from "../../db/repo/items.ts";
import type { AppDeps } from "../app.ts";
import type { AppEnv } from "../auth/principal.ts";
import { parseBody } from "../http/body.ts";
import { readFileSetting, readSettings } from "../settings.ts";

export function itemRoutes(app: Hono<AppEnv>, deps: AppDeps) {
  const queryItems = createItemQuery(deps.db);
  app.get("/api/v1/item-kinds", (c) => c.json(ItemKindList.parse({ kinds: ITEM_KINDS })));
  app.post("/api/v1/items/query", async (c) => {
    const request = parseBody(c, ItemQueryRequest);
    const ownerId = c.get("principal").ownerId;
    const file = await readFileSetting(deps.configFile);
    const result = await queryItems(ownerId, request, async (q) => {
      const settings = await readSettings(ownerId, q, file);
      return {
        now: deps.now(),
        approvedActiveHours: settings.approvedActiveHours.value,
        approvedActiveLimit: settings.approvedActiveLimit.value,
        agentWaiting: deps.events?.agentWaiting.bind(deps.events),
      };
    });
    return c.json(ItemQueryResult.parse(result));
  });
}
