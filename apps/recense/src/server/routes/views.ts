import { BUILT_IN_VIEWS, ItemViewList } from "@recense/contract";
import type { Hono } from "hono";
import type { AppEnv } from "../auth/principal.ts";

export function viewRoutes(app: Hono<AppEnv>) {
  app.get("/api/v1/views", (c) => c.json(ItemViewList.parse({ views: BUILT_IN_VIEWS })));
}
