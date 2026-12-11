import { randomUUID } from "node:crypto";
import {
  BUILT_IN_VIEWS,
  ItemView,
  ItemViewList,
  type ItemViewPreferenceChange,
  LIMITS,
  type ReviewEvent,
} from "@recense/contract";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, test } from "vitest";
import { devices, itemViewPreferences, itemViews } from "../../db/schema.ts";
import { createToken, SESSION_MS } from "../auth/tokens.ts";
import { error, mailboxFixture } from "../mailbox/test-support.ts";

let f: Awaited<ReturnType<typeof mailboxFixture>>;
beforeEach(async () => {
  f = await mailboxFixture();
});
afterEach(async () => {
  await f.cleanup();
});

const definition = BUILT_IN_VIEWS[1].definition;
type Reviewer = "reviewer" | "foreign";
async function create(name: string, who: Reviewer = "reviewer") {
  const response = await f.request("/views", "POST", { name, definition }, who);
  expect(response.status).toBe(201);
  return ItemView.parse(await response.json());
}
async function list(who: Reviewer = "reviewer") {
  const response = await f.request("/views", "GET", undefined, who);
  expect(response.status).toBe(200);
  return ItemViewList.parse(await response.json()).views;
}
const patch = (id: string, change: unknown) => f.request(`/views/${id}`, "PATCH", change);
const remove = (id: string) => f.request(`/views/${id}`, "DELETE");
const preferences = (key: string, change: ItemViewPreferenceChange, who: Reviewer = "reviewer") =>
  f.request(`/view-preferences/${key}`, "PATCH", change, who);
const preferenceRows = () =>
  f.db.read((q) => q.select().from(itemViewPreferences).where(eq(itemViewPreferences.ownerId, f.ownerId)));
async function conflict(response: Response, message: string, code = "invalid_state") {
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: { code, message } });
}

test("views start in built-in then creation order, with UUIDs breaking ties", async () => {
  expect(await list()).toEqual(BUILT_IN_VIEWS);
  const evening = await create(" Evening   exports ");
  expect(evening).toEqual({
    key: expect.any(String),
    builtIn: false,
    hidden: false,
    revision: 1,
    name: "Evening exports",
    definition,
  });
  f.advance(1000);
  const a = await create("A");
  const b = await create("B");
  const later = [a, b].sort((a, b) => a.key.localeCompare(b.key));
  expect(await list()).toEqual([...BUILT_IN_VIEWS, evening, ...later]);
});

test("two devices move different views against the current order, including hidden neighbours", async () => {
  const saved = await create("Evening");
  const [all, reviews, pubs] = BUILT_IN_VIEWS;
  expect((await preferences("pubs", { hidden: true })).status).toBe(200);
  const responses = await Promise.all([preferences("all", { move: "down" }), preferences(saved.key, { move: "up" })]);
  expect(responses.map((response) => response.status)).toEqual([200, 200]);
  const ordered = [reviews, all, saved, { ...pubs, hidden: true }];
  expect(await list()).toEqual(ordered);
  for (const [key, move] of [
    ["reviews", "up"],
    ["pubs", "down"],
  ] as const) {
    const response = await preferences(key, { move });
    expect(response.status).toBe(200);
    expect(ItemViewList.parse(await response.json()).views).toEqual(ordered);
  }
  expect((await preferences("pubs", { move: "up", hidden: false })).status).toBe(200);
  expect(await list()).toEqual([reviews, all, pubs, saved]);
  expect(await preferenceRows()).toHaveLength(4);
  expect(await list("foreign")).toEqual(BUILT_IN_VIEWS);
});

test("rename and save advance the revision, a stale save preserves the winner, and delete clears its preference", async () => {
  const events: ReviewEvent[] = [],
    foreignEvents: ReviewEvent[] = [],
    reviewEvents: ReviewEvent[] = [];
  f.deps.events?.subscribe(f.ownerId, null, (event) => events.push(event));
  f.deps.events?.subscribe(f.otherOwnerId, null, (event) => foreignEvents.push(event));
  f.deps.events?.subscribe(f.ownerId, f.reviewId, (event) => reviewEvents.push(event));
  const saved = await create("Evening");
  const { key } = saved;
  expect((await preferences(key, { move: "up", hidden: true })).status).toBe(200);
  const rename = await patch(key, { name: "EVENING" });
  expect(rename.status).toBe(200);
  const renamed = { ...saved, hidden: true, revision: 2, name: "EVENING" };
  expect(await rename.json()).toEqual(renamed);
  const change = { ...definition, limit: 20 };
  f.advance(2000);
  const updated = await patch(key, { definition: change, revision: 2 });
  expect(updated.status).toBe(200);
  const winner = { ...renamed, definition: change, revision: 3 };
  expect(await updated.json()).toEqual(winner);
  const stored = () =>
    f.db.read((q) =>
      q
        .select()
        .from(itemViews)
        .where(and(eq(itemViews.ownerId, f.ownerId), eq(itemViews.id, key)))
        .get(),
    );
  const before = await stored();
  expect(before).toMatchObject({ updatedAt: f.deps.now(), revision: 3 });
  f.advance(1000);
  await conflict(
    await patch(key, { definition, name: "Reviews", revision: 2 }),
    "This view changed on another device.",
    "stale_revision",
  );
  expect((await list())[2]).toEqual(winner);
  expect(await stored()).toEqual(before);
  expect((await remove(key)).status).toBe(204);
  expect((await preferenceRows()).map((row) => row.viewKey).sort()).toEqual(["all", "pubs", "reviews"]);
  await error(await remove(key), 404, "not_found");
  expect(events).toEqual(Array(5).fill({ type: "views" }));
  expect(foreignEvents).toEqual([]);
  expect(reviewEvents).toEqual([]);
});

test("two devices saving the same revision get one winner", async () => {
  const { key, revision } = await create("Shared");
  const responses = await Promise.all(
    [10, 20].map((limit) => patch(key, { definition: { ...definition, limit }, revision })),
  );
  expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
  for (const response of responses) {
    if (response.status === 409) await conflict(response, "This view changed on another device.", "stale_revision");
    else {
      const saved = ItemView.parse(await response.json());
      expect(saved.revision).toBe(2);
      expect(await list()).toContainEqual(saved);
    }
  }
});

test("the last slot goes to only one writer at the owner limit", async () => {
  await f.db.query((q) =>
    q.insert(itemViews).values(
      Array.from({ length: LIMITS.savedViews - 1 }, (_, index) => ({
        ownerId: f.ownerId,
        name: `View ${index}`,
        nameKey: `view ${index}`,
        definition: JSON.stringify(definition),
        definitionVersion: 1,
      })),
    ),
  );
  const responses = await Promise.all(
    ["First", "Second"].map((name) => f.request("/views", "POST", { name, definition })),
  );
  expect(responses.map((r) => r.status).sort()).toEqual([201, 409]);
  for (const response of responses)
    if (response.status === 409) await conflict(response, "You can save at most 50 views. Delete one first.");
  expect(await list()).toHaveLength(53);
  await create("First", "foreign");
});

test("saved and built-in names are reserved by case-folded key", async () => {
  const saved = await create("Straße");
  const other = await create("Other");
  for (const name of ["STRASSE", "aLl", "reviews", "Pubs"]) {
    await conflict(await f.request("/views", "POST", { name, definition }), "A view with this name exists.");
    await conflict(await patch(other.key, { name }), "A view with this name exists.");
  }
  expect(await list()).toContainEqual(saved);
  expect(await list()).toContainEqual(other);
  await create("STRASSE", "foreign");
});

test("built-ins, missing and foreign views cannot be changed and foreign preferences stay private", async () => {
  const foreign = await create("Foreign", "foreign");
  const before = [...BUILT_IN_VIEWS];
  const unknown = randomUUID();
  await preferences("all", { hidden: true }, "foreign");
  for (const id of [...before.map(({ key }) => key), unknown, foreign.key, "malformed"]) {
    await error(await patch(id, { name: "Taken" }), 404, "not_found");
    await error(await patch(id, { definition, revision: 1 }), 404, "not_found");
    await error(await remove(id), 404, "not_found");
  }
  expect(await list()).toEqual(before);
  expect((await preferences("pubs", { move: "up", hidden: true })).status).toBe(200);
  const stored = await preferenceRows();
  for (const id of [unknown, foreign.key, "malformed"]) {
    await error(await preferences(id, { move: "up", hidden: true }), 404, "not_found");
  }
  expect(await preferenceRows()).toEqual(stored);
  expect(await list("foreign")).toEqual([{ ...before[0], hidden: true }, ...before.slice(1), foreign]);
});

async function storedDefinitionVersion(key: string) {
  const stored = await f.db.read((q) =>
    q
      .select({ version: itemViews.definitionVersion })
      .from(itemViews)
      .where(and(eq(itemViews.ownerId, f.ownerId), eq(itemViews.id, key)))
      .get(),
  );
  return stored?.version;
}

test("a saved view with a new filter stores and lists the version 2 definition", async () => {
  const pinned = { ...definition, version: 2, where: { field: "pinned", op: "is" } };
  const response = await f.request("/views", "POST", { name: "Pinned items", definition: pinned });
  expect(response.status).toBe(201);
  const saved = ItemView.parse(await response.json());
  expect(saved.definition).toEqual(pinned);
  expect(await storedDefinitionVersion(saved.key)).toBe(2);
  expect(await list()).toContainEqual(saved);
});

test("patching a saved view stores and lists each definition version and rejects a new field in version 1", async () => {
  const saved = await create("Changing filters");
  const pinned = { ...definition, version: 2, where: { field: "pinned", op: "is" } };
  let revision = saved.revision;
  for (const next of [pinned, definition]) {
    const response = await patch(saved.key, { definition: next, revision });
    expect(response.status).toBe(200);
    revision = ItemView.parse(await response.json()).revision;
    expect(await storedDefinitionVersion(saved.key)).toBe(next.version);
    expect(await list()).toContainEqual({ ...saved, revision, definition: next });
  }
  await error(await patch(saved.key, { definition: { ...pinned, version: 1 }, revision }), 400, "invalid_request");
});

test("a future definition lists only its version and survives a rename", async () => {
  const saved = await create("Future");
  const future = JSON.stringify({ version: 3, unknownFilter: "future" });
  const owned = and(eq(itemViews.ownerId, f.ownerId), eq(itemViews.id, saved.key));
  await f.db.query((q) => q.update(itemViews).set({ definitionVersion: 3, definition: future }).where(owned));
  expect(await list()).toContainEqual({ ...saved, definition: { version: 3 } });
  const renamed = await patch(saved.key, { name: "From another device" });
  expect(renamed.status).toBe(200);
  expect(await renamed.json()).toMatchObject({ definition: { version: 3 }, revision: 2 });
  expect(
    await f.db.read((q) => q.select({ definition: itemViews.definition }).from(itemViews).where(owned).get()),
  ).toEqual({ definition: future });
});

test("all JSON writes enforce the body cap and require valid contract bodies", async () => {
  const saved = await create("Untouched");
  for (const [path, method, invalid] of [
    ["/views", "POST", { name: "Wrong", definition, search: "X" }],
    [`/views/${saved.key}`, "PATCH", { definition }],
    ["/view-preferences/all", "PATCH", {}],
  ] as const) {
    await error(await f.request(path, method, invalid), 400, "invalid_request");
    await error(await f.request(path, method, "x".repeat(LIMITS.itemQueryRequestBytes)), 413, "too_large");
  }
  expect(await list()).toEqual([...BUILT_IN_VIEWS, saved]);
});

test("all view routes refuse agent, admin and reviewer bearer credentials", async () => {
  const saved = await create("Private");
  const { baseUrl } = f.deps.config;
  const host = new URL(baseUrl).host;
  const admin = await createToken(f.db, f.ownerId, "admin");
  const deviceId = randomUUID();
  await f.db.query((q) =>
    q.insert(devices).values({ id: deviceId, ownerId: f.ownerId, kind: "browser", name: "Synthetic" }),
  );
  const reviewer = await createToken(f.db, f.ownerId, "reviewer", {
    deviceId,
    now: f.deps.now(),
    expiresAt: f.deps.now() + SESSION_MS,
  });
  for (const [path, method, body] of [
    ["/views", "GET", undefined],
    ["/views", "POST", { name: "Extra", definition }],
    [`/views/${saved.key}`, "PATCH", { name: "Changed" }],
    [`/views/${saved.key}`, "DELETE", undefined],
    ["/view-preferences/reviews", "PATCH", { hidden: true }],
  ] as const) {
    await error(await f.request(path, method, body, "agent"), 403, "forbidden");
    for (const [token, status, code] of [
      [admin, 403, "forbidden"],
      [reviewer, 401, "unauthorized"],
    ] as const) {
      const response = await f.app.request(`${baseUrl}/api/v1${path}`, {
        method,
        body: JSON.stringify(body),
        headers: { Host: host, "Content-Type": "application/json", Authorization: `Bearer ${token.secret}` },
      });
      await error(response, status, code);
    }
  }
  await error(await f.app.request(`${baseUrl}/api/v1/views`, { headers: { Host: host } }), 401, "unauthorized");
  expect(await list()).toEqual([...BUILT_IN_VIEWS, saved]);
});
