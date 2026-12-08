import {
  CreateItemViewRequest,
  ItemView,
  ItemViewList,
  ItemViewPreferences,
  SavedItemViewId,
  UpdateItemViewRequest,
} from "@recense/contract";
import type { Hono } from "hono";
import {
  createItemView,
  deleteItemView,
  listItemViews,
  setItemViewPreferences,
  updateItemView,
} from "../../db/repo/item-views.ts";
import type { AppDeps } from "../app.ts";
import type { AppEnv } from "../auth/principal.ts";
import { parseBody } from "../http/body.ts";
import { ApiError } from "../http/errors.ts";

function savedId(value: string) {
  const parsed = SavedItemViewId.safeParse(value);
  if (!parsed.success) throw new ApiError("not_found");
  return parsed.data;
}

export function viewRoutes(app: Hono<AppEnv>, deps: AppDeps) {
  app.get("/api/v1/views", async (c) => {
    const ownerId = c.get("principal").ownerId;
    const views = await deps.db.readSnapshot((q) => listItemViews(ownerId, q));
    return c.json(ItemViewList.parse({ views }));
  });
  app.post("/api/v1/views", async (c) => {
    const ownerId = c.get("principal").ownerId;
    const request = parseBody(c, CreateItemViewRequest);
    const view = await createItemView(ownerId, deps.db, request, deps.now());
    deps.events?.emit(ownerId, { type: "views" });
    return c.json(ItemView.parse(view), 201);
  });
  app.patch("/api/v1/views/:id", async (c) => {
    const ownerId = c.get("principal").ownerId;
    const id = savedId(c.req.param("id"));
    const request = parseBody(c, UpdateItemViewRequest);
    const view = await updateItemView(ownerId, deps.db, id, request, deps.now());
    deps.events?.emit(ownerId, { type: "views" });
    return c.json(ItemView.parse(view));
  });
  app.delete("/api/v1/views/:id", async (c) => {
    const ownerId = c.get("principal").ownerId;
    await deleteItemView(ownerId, deps.db, savedId(c.req.param("id")));
    deps.events?.emit(ownerId, { type: "views" });
    return c.body(null, 204);
  });
  app.put("/api/v1/view-preferences", async (c) => {
    const ownerId = c.get("principal").ownerId;
    const request = parseBody(c, ItemViewPreferences);
    const views = await setItemViewPreferences(ownerId, deps.db, request);
    deps.events?.emit(ownerId, { type: "views" });
    return c.json(ItemViewList.parse({ views }));
  });
}
