import { ItemTagsChange, TagIdentity, TagList, TagRequest } from "@recense/contract";
import type { Hono } from "hono";
import {
  addItemTag,
  changeItemTags,
  createTag,
  deleteTag,
  listTags,
  removeItemTag,
  renameTag,
} from "../../db/repo/tags.ts";
import type { AppDeps } from "../app.ts";
import type { AppEnv } from "../auth/principal.ts";
import { parseBody } from "../http/body.ts";
import { ApiError } from "../http/errors.ts";

function id(value: string) {
  if (!TagIdentity.shape.id.safeParse(value).success) throw new ApiError("not_found");
  return value;
}
export function tagRoutes(app: Hono<AppEnv>, deps: AppDeps) {
  app.get("/api/v1/tags", async (c) => {
    const ownerId = c.get("principal").ownerId;
    const tags = await deps.db.read((q) => listTags(ownerId, q));
    return c.json(TagList.parse({ tags }));
  });
  app.post("/api/v1/tags", async (c) => {
    const ownerId = c.get("principal").ownerId;
    const { name } = parseBody(c, TagRequest);
    const { tag, created } = await createTag(ownerId, deps.db, name, deps.now());
    deps.events?.emit(ownerId, { type: "tags" });
    return c.json(TagIdentity.parse(tag), created ? 201 : 200);
  });
  app.patch("/api/v1/tags/:id", async (c) => {
    const ownerId = c.get("principal").ownerId;
    const tagId = id(c.req.param("id"));
    const { name } = parseBody(c, TagRequest);
    const tag = await renameTag(ownerId, deps.db, tagId, name, deps.now());
    deps.events?.emit(ownerId, { type: "tags" });
    return c.json(TagIdentity.parse(tag));
  });
  app.delete("/api/v1/tags/:id", async (c) => {
    const ownerId = c.get("principal").ownerId;
    await deleteTag(ownerId, deps.db, id(c.req.param("id")));
    deps.events?.emit(ownerId, { type: "tags" });
    return c.body(null, 204);
  });
  app.patch("/api/v1/items/:id/tags", async (c) => {
    const ownerId = c.get("principal").ownerId;
    const reviewId = id(c.req.param("id"));
    const change = parseBody(c, ItemTagsChange);
    await changeItemTags(ownerId, deps.db, reviewId, change, deps.now());
    deps.events?.emit(ownerId, { type: "tags", reviewId });
    return c.body(null, 204);
  });
  app.put("/api/v1/items/:id/tags/:tagId", async (c) => {
    const ownerId = c.get("principal").ownerId;
    const reviewId = id(c.req.param("id"));
    await addItemTag(ownerId, deps.db, reviewId, id(c.req.param("tagId")), deps.now());
    deps.events?.emit(ownerId, { type: "tags", reviewId });
    return c.body(null, 204);
  });
  app.delete("/api/v1/items/:id/tags/:tagId", async (c) => {
    const ownerId = c.get("principal").ownerId;
    const reviewId = id(c.req.param("id"));
    await removeItemTag(ownerId, deps.db, reviewId, id(c.req.param("tagId")));
    deps.events?.emit(ownerId, { type: "tags", reviewId });
    return c.body(null, 204);
  });
}
