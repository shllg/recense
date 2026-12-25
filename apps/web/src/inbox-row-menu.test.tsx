import type { InboxItem, RevisionView, TagView } from "@recense/contract";
import { QueryClient } from "@tanstack/react-query";
import { createMemoryHistory } from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { Profiler } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "./App.tsx";
import { type InboxData, inboxQuery } from "./api/queries.ts";
import { useRowMenuTrigger } from "./components/inbox/RowMenu.tsx";
import { beginReviewSend, finishReviewSend } from "./lib/drafts.ts";
import { openHandoffNotice } from "./lib/handoff-notices.ts";
import { itemsTagUrl } from "./lib/item-query-url.ts";
import { defaultLayout, layoutStore } from "./lib/layout-store.ts";
import { SWIPE_CLICK_WINDOW_MS, SWIPE_REVEAL_PX, SWIPE_SLOP_PX, useRowSwipe } from "./lib/use-row-swipe.ts";

const id = "11111111-1111-4111-8111-111111111111";
const targetId = "22222222-2222-4222-8222-222222222222";
const group = { id: "33333333-3333-4333-8333-333333333333", name: "Alpha", members: 0 };
const item: InboxItem = {
  id,
  title: "Open review",
  origin: { id, name: "Workshop" },
  repo: "c".repeat(64),
  project: null,
  branch: "main",
  state: "open",
  newestRevision: 1,
  needsYouCount: null,
  unsentCount: 0,
  openThreads: 0,
  agentWaiting: false,
  pendingSend: false,
  updatedAt: "2026-01-01T00:00:00.000Z",
  createdAt: "2026-01-01T00:00:00.000Z",
  movedTo: null,
  list: "active",
  groupId: null,
  tags: [],
  pinnedAt: null,
  pinOrder: null,
  snoozed: false,
  snoozedUntil: null,
  activeUntil: null,
  releasedAt: null,
  pickedUpAt: null,
  kind: "review",
};
const neighbour: InboxItem = {
  ...item,
  id: "44444444-4444-4444-8444-444444444444",
  title: "Neighbour review",
};
const revision: RevisionView = {
  seq: 1,
  base: null,
  head: null,
  main: null,
  viewedTopics: [],
  writeupEmpty: false,
  topics: [],
  files: [],
  writeup: { sections: [{ key: "overview", label: "Overview", topic: null, blocks: [] }] },
  docs: [],
  threads: [],
  changedBlocks: [],
};
let width = 1280;
const queries = new Set<{ media: string; matches: boolean; events: EventTarget }>();
function matchesWidth(query: string) {
  return [...query.matchAll(/\((min|max)-width:\s*(\d+)px\)/g)].every(([, bound, pixels]) =>
    bound === "min" ? width >= Number(pixels) : width <= Number(pixels),
  );
}
let inbox: InboxItem[];
let tags: TagView[];
let client: QueryClient;
let fetchMock: ReturnType<typeof vi.fn<(path: string, init?: RequestInit) => Promise<Response>>>;
beforeEach(() => {
  width = 1280;
  queries.clear();
  localStorage.clear();
  layoutStore.update(defaultLayout);
  window.history.replaceState(null, "", "/");
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => {
      const media = { matches: matchesWidth(query), media: query, events: new EventTarget() };
      queries.add(media);
      return Object.assign(media, {
        addEventListener: media.events.addEventListener.bind(media.events),
        removeEventListener: media.events.removeEventListener.bind(media.events),
      });
    }),
  );
  inbox = [item, { ...item, id: targetId, title: "Row review" }];
  tags = [{ id: crypto.randomUUID(), name: "later", createdBy: "reviewer", items: 0 }];
  fetchMock = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === "/api/v1/tags") {
      if (init?.method !== "POST") return Response.json({ tags });
      const { name } = JSON.parse(String(init.body));
      const tag: TagView = { id: crypto.randomUUID(), name, createdBy: "reviewer", items: 0 };
      tags.push(tag);
      return Response.json(tag, { status: 201 });
    }
    if (path === `/api/v1/items/${targetId}/tags` && init?.method === "PATCH") {
      const { add } = JSON.parse(String(init.body)) as { add: string[] };
      target({ tags: tags.filter((tag) => add.includes(tag.id)).map((tag) => ({ ...tag, addedBy: ["reviewer"] })) });
      return new Response(null, { status: 204 });
    }
    const method = init?.method ?? "GET";
    const match = /^\/api\/v1\/reviews\/([^/]+)(?:\/([^/]+))?$/.exec(path);
    const entry = inbox.find((entry) => entry.id === match?.[1]);
    if (method === "POST" || method === "PUT") {
      const action = match?.[2];
      if (entry) {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        const patch: Partial<InboxItem> =
          action === "snooze"
            ? { snoozed: true, list: "snoozed", snoozedUntil: body.until ?? null }
            : action === "unsnooze"
              ? { snoozed: false, list: "active", snoozedUntil: null }
              : action === "retire"
                ? { state: "settled", list: "done" }
                : action === "reopen"
                  ? { state: "open", list: "active" }
                  : action === "pin"
                    ? { pinnedAt: body.pinned ? new Date().toISOString() : null }
                    : action === "group"
                      ? { groupId: body.groupId, list: "active" }
                      : {};
        inbox =
          action === "bin"
            ? inbox.filter((row) => row.id !== entry.id)
            : inbox.map((row) => (row.id === entry.id ? { ...row, ...patch } : row));
      }
      return new Response(null, { status: 204 });
    }
    if (path === "/api/v1/reviews")
      return Response.json({
        items: inbox,
        groups: [group],
        approvedActiveHours: 12,
        approvedActiveLimit: 5,
        serverTime: new Date().toISOString(),
      });
    if (path.includes("/revisions/")) return Response.json(revision);
    if (entry && match?.[2] === "grants") return Response.json({ grants: [] });
    if (entry) return Response.json({ ...entry, revisions: [{ seq: 1, createdAt: entry.updatedAt }] });
    throw new Error(`Unexpected request ${path}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
});
afterEach(() => {
  cleanup();
  client.clear();
  finishReviewSend(targetId);
  vi.restoreAllMocks();
});
function target(patch: Partial<InboxItem>) {
  inbox = inbox.map((row) => (row.id === targetId ? { ...row, ...patch } : row));
}
function mount(path = "/") {
  const history = createMemoryHistory({ initialEntries: [path] });
  return { ...render(<App queryClient={client} history={history} />), history };
}
async function rowLink(title = "Row review") {
  await screen.findByRole("region", { name: "Active" });
  for (const name of [/^Snoozed /, "Done"]) {
    const toggle = screen.queryByRole("button", { name });
    if (toggle?.getAttribute("aria-expanded") === "false") fireEvent.click(toggle);
  }
  return screen.findByRole("link", { name: new RegExp(title) });
}
async function rowMenu(title = "Row review") {
  const row = await rowLink(title);
  expect(fireEvent.contextMenu(row, { clientX: 40, clientY: 80 })).toBe(false);
  return screen.findByRole("menu", { name: `Actions for “${title}”` });
}
function labels(menu: HTMLElement) {
  return within(menu)
    .getAllByRole("menuitem")
    .map((entry) => entry.getAttribute("aria-label") ?? entry.textContent);
}
async function escapeMenu() {
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
}
async function choose(name: string) {
  fireEvent.click(within(await rowMenu()).getByRole("menuitem", { name }));
}
function stubMenuRect(menu: HTMLElement, left: number, top: number) {
  vi.spyOn(menu, "getBoundingClientRect").mockReturnValue(new DOMRect(left, top, 210, 180));
  vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(width);
  vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(900);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(440);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(240);
}
function writes() {
  return fetchMock.mock.calls
    .filter(([path, init]) => ["POST", "PUT"].includes(init?.method ?? "") && !path.endsWith("/viewed"))
    .map(([path, init]) => [init?.method, path, init?.body]);
}
function expectOpen(history: ReturnType<typeof createMemoryHistory>) {
  expect(history.location.pathname).toBe(`/r/${id}`);
  expect(screen.getByRole("heading", { name: "Open review", level: 1 })).toBeTruthy();
}
const states: { name: string; patch: Partial<InboxItem>; items: string[] }[] = [
  { name: "open", patch: {}, items: ["Snooze", "Retire", "Pin"] },
  { name: "snoozed", patch: { snoozed: true, list: "snoozed" }, items: ["Snooze again", "Unsnooze", "Retire", "Pin"] },
  { name: "approved", patch: { state: "approved", list: "done" }, items: ["Pin"] },
  { name: "retired", patch: { state: "settled", list: "done" }, items: ["Reopen", "Pin"] },
  { name: "pinned", patch: { pinnedAt: "2026-01-01T00:00:00.000Z" }, items: ["Snooze", "Retire", "Unpin"] },
];
for (const pixels of [1280, 390]) {
  test.each(states)(`row and review menus agree for $name at ${pixels}px`, async ({ patch, items }) => {
    width = pixels;
    target(patch);
    mount();
    const menu = await rowMenu();
    const expected = [...(pixels === 390 ? [] : ["How to resume"]), ...items, "Move to group…", "Edit tags…", "Delete"];
    expect(labels(menu)).toEqual(expected);
    await escapeMenu();
    fireEvent.click(await rowLink());
    await screen.findByRole("heading", { name: "Row review", level: 1 });
    fireEvent.keyDown(screen.getByRole("button", { name: "More review actions" }), { key: "ArrowDown" });
    const reviewMenu = await screen.findByRole("menu");
    for (const [label, key] of [
      [patch.snoozed ? "Snooze again" : "Snooze", "Z"],
      [patch.pinnedAt ? "Unpin" : "Pin", "Shift+P"],
    ] as const) {
      if (items.includes(label))
        expect(within(reviewMenu).getByRole("menuitem", { name: label }).querySelector("kbd")?.textContent).toBe(
          pixels === 390 ? undefined : key,
        );
    }
    expect(labels(reviewMenu)).toEqual(
      pixels === 390
        ? expected
        : ["Comment on review", "Download…", "Review details…", "Get a second opinion", ...expected],
    );
  });
}

test.each(["before", "after"] as const)(
  "hovering another numbered rail row %s its neighbour's menu opens leaves Escape to the menu",
  async (when) => {
    layoutStore.update({ inboxCollapsed: true });
    mount(`/r/${id}`);
    const rail = within(await screen.findByRole("complementary", { name: "Inbox" }));
    const other = await rail.findByRole("link", { name: "Open review" });
    const owner = rail.getByRole("link", { name: "Row review" });
    expect(other.hasAttribute("aria-keyshortcuts")).toBe(true);
    const hover = () => fireEvent.pointerMove(other, { pointerType: "mouse" });
    if (when === "before") hover();
    fireEvent.contextMenu(owner, { clientX: 40, clientY: 80 });
    await screen.findByRole("menu", { name: "Actions for “Row review”" });
    if (when === "after") hover();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    expect(screen.queryByRole("tooltip", { hidden: true })).toBeNull();
    await escapeMenu();
    await waitFor(() => expect(document.activeElement).toBe(owner));
  },
);

test.each([0, 1])("the inbox row shows %i open questions when a set is present", async (count) => {
  target({ kind: "ask", openQuestions: count });
  mount();
  expect((await rowLink()).textContent).toContain(count === 1 ? "1 open question" : "0 open questions");
  expect((await rowLink("Open review")).textContent).not.toContain("open question");
});

test("an inbox menu shows shortcut keys only on the open review's row", async () => {
  mount(`/r/${id}`);
  for (const title of ["Row review", "Open review"]) {
    const menu = await rowMenu(title);
    for (const [label, key] of [
      ["Snooze", "Z"],
      ["Pin", "Shift+P"],
    ] as const) {
      const row = within(menu).getByRole("menuitem", { name: label });
      expect(row.querySelector("kbd")?.textContent).toBe(title === "Open review" ? key : undefined);
    }
    await escapeMenu();
  }
});

test("the open review's row menu keeps shortcuts during a Sent toast", async () => {
  mount(`/r/${id}`);
  await screen.findByRole("heading", { name: "Open review", level: 1 });
  act(() => openHandoffNotice(id, { waited: false, pickedUpAt: null, newestRevision: 1 }));
  await screen.findByText("Sent", { selector: "[data-recense-toast] span" });
  const menu = await rowMenu("Open review");
  for (const name of ["Snooze", "Pin"])
    expect(within(menu).getByRole("menuitem", { name }).querySelector("kbd")).toBeTruthy();
});

test("snoozing another row keeps the open review and uses its shared dialog", async () => {
  const { history } = mount(`/r/${id}`);
  await choose("Snooze");
  const dialog = await screen.findByRole("alertdialog", { name: "Snooze this review" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Until it changes" }));
  await waitFor(() =>
    expect(writes()).toEqual([["POST", `/api/v1/reviews/${targetId}/snooze`, '{"untilRevision":true}']]),
  );
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expectOpen(history);
  expect(document.body.style.pointerEvents).not.toBe("none");
});

test.each([false, true])("delete uses the review dialog and leaves the correct route (own row: %s)", async (own) => {
  const { history } = mount(`/r/${id}`);
  await screen.findByRole("heading", { name: "Open review", level: 1 });
  fireEvent.keyDown(screen.getByRole("button", { name: "More review actions" }), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
  const original = await screen.findByRole("alertdialog");
  const description = document.getElementById(original.getAttribute("aria-describedby") ?? "")?.textContent;
  fireEvent.click(within(original).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  const title = own ? "Open review" : "Row review";
  const rowId = own ? id : targetId;
  if (!own) client.setQueryData(["review", rowId], { ...item, id: rowId });
  client.setQueryData(["revision", rowId, 1], revision);
  fireEvent.click(within(await rowMenu(title)).getByRole("menuitem", { name: "Delete" }));
  const dialog = await screen.findByRole("alertdialog", { name: `Delete “${title}”?` });
  expect(document.getElementById(dialog.getAttribute("aria-describedby") ?? "")?.textContent).toBe(description);
  fireEvent.click(within(dialog).getByRole("button", { name: "Move to bin" }));
  await waitFor(() => expect(writes()).toEqual([["POST", `/api/v1/reviews/${rowId}/bin`, undefined]]));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  if (own) {
    await waitFor(() => expect(history.location.pathname).toBe("/"));
    expect(screen.getByRole("heading", { name: "Inbox", level: 1 })).toBeTruthy();
  } else expectOpen(history);
  await waitFor(() => {
    expect(client.getQueryData(["review", rowId])).toBeUndefined();
    expect(client.getQueryData(["revision", rowId, 1])).toBeUndefined();
  });
});

test("retire confirms for the row without changing the open review", async () => {
  const { history } = mount(`/r/${id}`);
  await choose("Retire");
  const dialog = await screen.findByRole("alertdialog", { name: "Retire this review?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Retire" }));
  await waitFor(() => expect(writes()).toEqual([["POST", `/api/v1/reviews/${targetId}/retire`, "{}"]]));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expectOpen(history);
});

test.each([
  { label: "Reopen", action: "reopen", patch: { state: "settled", list: "done" } },
  { label: "Unsnooze", action: "unsnooze", patch: { snoozed: true, list: "snoozed" } },
] satisfies { label: string; action: string; patch: Partial<InboxItem> }[])(
  "$label acts on the row",
  async ({ label, action, patch }) => {
    target(patch);
    const { history } = mount(`/r/${id}`);
    await choose(label);
    await waitFor(() => expect(writes()).toEqual([["POST", `/api/v1/reviews/${targetId}/${action}`, undefined]]));
    expectOpen(history);
  },
);

test.each([false, true])("pin toggles the row (already pinned: %s)", async (pinned) => {
  target({ pinnedAt: pinned ? item.updatedAt : null });
  const { history } = mount(`/r/${id}`);
  await choose(pinned ? "Unpin" : "Pin");
  await waitFor(() =>
    expect(writes()).toEqual([["PUT", `/api/v1/reviews/${targetId}/pin`, JSON.stringify({ pinned: !pinned })]]),
  );
  expectOpen(history);
});

test.each([1280, 390])("edit tags filters and stages creation until Save at %dpx", async (pixels) => {
  width = pixels;
  mount();
  await choose("Edit tags…");
  const dialog = within(
    await screen.findByRole(pixels === 390 ? "dialog" : "alertdialog", {
      name: "Edit tags",
      description: "Agents on this item's machine can read its tags.",
    }),
  );
  const search = dialog.getByRole("textbox", { name: "Find or create a tag" });
  await dialog.findByRole("checkbox", { name: "later" });
  fireEvent.change(search, { target: { value: "Later" } });
  expect(dialog.getByRole("checkbox", { name: "later" })).toBeTruthy();
  expect(dialog.queryByRole("button", { name: /^Create/ })).toBeNull();
  fireEvent.change(search, { target: { value: "evening" } });
  expect(dialog.queryAllByRole("checkbox")).toHaveLength(0);
  fireEvent.click(dialog.getByRole("button", { name: 'Create "evening"' }));
  expect(dialog.getByRole<HTMLInputElement>("checkbox", { name: "evening" }).checked).toBe(true);
  expect(writes()).toHaveLength(0);
  fireEvent.click(dialog.getByRole("button", { name: "Save tags" }));
  expect(await screen.findByRole("link", { name: "Show items tagged evening" })).toBeTruthy();
});
test("the picker describes contributors and saves Add as mine only after confirmation", async () => {
  const mine = { id: crypto.randomUUID(), name: "mine" };
  const agent = { id: crypto.randomUUID(), name: "<em>evening</em>" };
  const shared = { id: crypto.randomUUID(), name: "shared" };
  tags.push(...[mine, agent, shared].map((tag) => ({ ...tag, createdBy: "agent" as const, items: 1 })));
  target({
    tags: [
      { ...mine, addedBy: ["reviewer"] },
      { ...agent, addedBy: ["agent"] },
      { ...shared, addedBy: ["reviewer", "agent"] },
    ],
  });
  mount();
  async function stageMine() {
    await choose("Edit tags…");
    const dialog = within(await screen.findByRole("alertdialog", { name: "Edit tags" }));
    await dialog.findByRole("checkbox", { name: agent.name, description: "Agent" });
    expect(dialog.getByText(agent.name).querySelector("em")).toBeNull();
    expect(dialog.getByRole("checkbox", { name: mine.name, description: "You" })).toBeTruthy();
    expect(dialog.getByRole("checkbox", { name: shared.name, description: "You and agent" })).toBeTruthy();
    expect(dialog.getByRole("checkbox", { name: "later", description: "" })).toBeTruthy();
    const add = dialog.getByRole("button", { name: /Add as mine.*<em>evening<\/em>/ });
    expect(dialog.getAllByRole("button", { name: /Add as mine/ })).toEqual([add]);
    fireEvent.click(add);
    expect(
      dialog.getByRole<HTMLInputElement>("checkbox", { name: agent.name, description: "You and agent" }).checked,
    ).toBe(true);
    return dialog;
  }
  const patches = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "PATCH");
  const first = await stageMine();
  fireEvent.click(first.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  const reopened = await stageMine();
  expect(patches()).toEqual([]);
  fireEvent.click(reopened.getByRole("button", { name: "Save tags" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(patches()).toEqual([
    [
      `/api/v1/items/${targetId}/tags`,
      expect.objectContaining({ body: JSON.stringify({ add: [agent.id], remove: [] }) }),
    ],
  ]);
});
test("unchecking an agent-only tag stages its removal", async () => {
  const tag = { id: crypto.randomUUID(), name: "evening" };
  tags.push({ ...tag, createdBy: "reviewer", items: 1 });
  target({ tags: [{ ...tag, addedBy: ["agent"] }] });
  mount();
  await choose("Edit tags…");
  const dialog = within(await screen.findByRole("alertdialog", { name: "Edit tags" }));
  const checkbox = await dialog.findByRole("checkbox", { name: tag.name, description: "Agent" });
  fireEvent.click(checkbox);
  expect(dialog.queryByRole("button", { name: /Add as mine/ })).toBeNull();
  fireEvent.click(checkbox);
  expect(dialog.getByRole("checkbox", { name: tag.name, description: "Agent" })).toBe(checkbox);
  fireEvent.click(checkbox);
  fireEvent.click(dialog.getByRole("button", { name: "Save tags" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "PATCH")).toEqual([
    [
      `/api/v1/items/${targetId}/tags`,
      expect.objectContaining({ body: JSON.stringify({ add: [], remove: [tag.id] }) }),
    ],
  ]);
});
test("a failed tag create sends no add or remove and keeps the editor open", async () => {
  width = 1280;
  target({ tags: tags.map(({ id, name }) => ({ id, name, addedBy: ["reviewer"] })) });
  mount();
  await choose("Edit tags…");
  const dialog = within(await screen.findByRole("alertdialog", { name: "Edit tags" }));
  await dialog.findByRole("checkbox", { name: "later" });
  fireEvent.click(dialog.getByRole("checkbox", { name: "later" }));
  fireEvent.change(dialog.getByRole("textbox", { name: "Find or create a tag" }), { target: { value: "evening" } });
  fireEvent.click(dialog.getByRole("button", { name: 'Create "evening"' }));
  const original = fetchMock.getMockImplementation();
  if (!original) throw new Error("Missing fetch mock");
  fetchMock.mockImplementation(async (path, init) =>
    path === "/api/v1/tags" && init?.method === "POST"
      ? Response.json({ error: { code: "invalid_state", message: "Nope." } }, { status: 409 })
      : original(path, init),
  );
  fireEvent.click(dialog.getByRole("button", { name: "Save tags" }));
  expect(await dialog.findByRole("alert")).toBeTruthy();
  expect(writes().map(([method, path]) => `${method} ${path}`)).toEqual(["POST /api/v1/tags"]);
  expect(fetchMock.mock.calls.some(([, init]) => init?.method === "DELETE" || init?.method === "PATCH")).toBe(false);
  expect(screen.getByRole("alertdialog", { name: "Edit tags" })).toBeTruthy();
});
async function saveWithCreateAnswering(answerId: string, assignedIds: string[], toggle: string) {
  width = 1280;
  target({
    tags: tags
      .filter((tag) => assignedIds.includes(tag.id))
      .map(({ id, name }) => ({ id, name, addedBy: ["reviewer"] })),
  });
  mount();
  await choose("Edit tags…");
  const dialog = within(await screen.findByRole("alertdialog", { name: "Edit tags" }));
  await dialog.findByRole("checkbox", { name: toggle });
  fireEvent.click(dialog.getByRole("checkbox", { name: toggle }));
  fireEvent.change(dialog.getByRole("textbox", { name: "Find or create a tag" }), { target: { value: "evening" } });
  fireEvent.click(dialog.getByRole("button", { name: 'Create "evening"' }));
  const original = fetchMock.getMockImplementation();
  if (!original) throw new Error("Missing fetch mock");
  fetchMock.mockImplementation(async (path, init) =>
    path === "/api/v1/tags" && init?.method === "POST"
      ? Response.json({ id: answerId, name: "later", items: 0 }, { status: 201 })
      : original(path, init),
  );
  fireEvent.click(dialog.getByRole("button", { name: "Save tags" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  const patches = fetchMock.mock.calls.filter(([, init]) => init?.method === "PATCH");
  expect(patches).toHaveLength(1);
  return JSON.parse(String(patches[0]?.[1]?.body)) as { add: string[]; remove: string[] };
}
test("a create that answers with a tag already checked sends that id once", async () => {
  const [later] = tags;
  if (!later) throw new Error("Missing tag");
  const body = await saveWithCreateAnswering(later.id, [], "later");
  expect(body.add).toEqual([later.id]);
  expect(body.remove).toEqual([]);
});
test("a create that answers with a tag the reviewer unchecked adds it and does not remove it", async () => {
  const [later] = tags;
  if (!later) throw new Error("Missing tag");
  const body = await saveWithCreateAnswering(later.id, [later.id], "later");
  expect(body.add).toEqual([later.id]);
  expect(body.remove).toEqual([]);
});
test("a staged name keeps the tag another device renamed to it, after an earlier uncheck", async () => {
  width = 1280;
  const [later] = tags;
  if (!later) throw new Error("Missing tag");
  target({ tags: [{ id: later.id, name: later.name, addedBy: ["reviewer"] }] });
  mount();
  await choose("Edit tags…");
  const dialog = within(await screen.findByRole("alertdialog", { name: "Edit tags" }));
  await dialog.findByRole("checkbox", { name: "later" });
  fireEvent.click(dialog.getByRole("checkbox", { name: "later" }));
  fireEvent.change(dialog.getByRole("textbox", { name: "Find or create a tag" }), { target: { value: "evening" } });
  fireEvent.click(dialog.getByRole("button", { name: 'Create "evening"' }));
  tags[0] = { ...later, name: "evening" };
  await act(() => client.invalidateQueries({ queryKey: ["tags"] }));
  await waitFor(() => expect(dialog.getAllByRole("checkbox")).toHaveLength(1));
  expect(dialog.getByRole<HTMLInputElement>("checkbox", { name: "evening" }).checked).toBe(true);
  fireEvent.click(dialog.getByRole("button", { name: "Save tags" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(writes().some(([method, path]) => method === "POST" && path === "/api/v1/tags")).toBe(false);
  for (const [, init] of fetchMock.mock.calls.filter(([, init]) => init?.method === "PATCH"))
    expect((JSON.parse(String(init?.body)) as { remove: string[] }).remove).not.toContain(later.id);
});
test.each([
  [1280, "/", 3],
  [390, "/", 1],
  [1280, `/r/${id}`, 1],
] as const)("rows show their tag names at %dpx on %s", async (pixels, path, limit) => {
  width = pixels;
  const names = ["evening", "exports", "follow-up", "night"];
  target({ branch: null, tags: names.map((name) => ({ id: crypto.randomUUID(), name, addedBy: ["reviewer"] })) });
  mount(path);
  const links = await screen.findAllByRole("link", { name: /^Show items tagged / });
  expect(links.map((link) => link.textContent)).toEqual(names.slice(0, limit));
  const more = screen.getByRole("button", { name: limit === 3 ? "1 more tag" : "3 more tags" });
  expect(more.textContent).toBe(`+${names.length - limit}`);
  fireEvent.keyDown(more, { key: "ArrowDown" });
  const menu = await screen.findByRole("menu");
  expect(
    within(menu)
      .getAllByRole("menuitem", { name: /^Show items tagged / })
      .map((link) => link.textContent),
  ).toEqual(names.slice(limit));
});

test("move to group lists groups and moves the row", async () => {
  const { history } = mount(`/r/${id}`);
  await choose("Move to group…");
  const dialog = await screen.findByRole("alertdialog");
  expect(within(dialog).getByRole("heading").textContent).toBe("Move “Row review” to a group");
  fireEvent.click(within(dialog).getByRole("button", { name: "Alpha" }));
  await waitFor(() =>
    expect(writes()).toEqual([["PUT", `/api/v1/reviews/${targetId}/group`, JSON.stringify({ groupId: group.id })]]),
  );
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expectOpen(history);
});

test.each([{ key: "F10", shiftKey: true }, { key: "ContextMenu" }])(
  "$key opens a focused row and Escape restores focus",
  async (key) => {
    mount();
    const row = await rowLink();
    act(() => row.focus());
    expect(fireEvent.keyDown(row, key)).toBe(false);
    const menu = await screen.findByRole("menu", { name: "Actions for “Row review”" });
    await waitFor(() =>
      expect(document.activeElement).toBe(within(menu).getByRole("menuitem", { name: "How to resume" })),
    );
    expect(fireEvent.contextMenu(menu)).toBe(false);
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    await escapeMenu();
    await waitFor(() => expect(document.activeElement).toBe(row));
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
  },
);

test.each([{ key: "F10", shiftKey: true }, { key: "ContextMenu" }])(
  "$key skips disabled items and Enter runs the first enabled action",
  async (key) => {
    target({ agentWaiting: true });
    mount();
    const row = await rowLink();
    act(() => row.focus());
    fireEvent.keyDown(row, key);
    const menu = await screen.findByRole("menu");
    const resume = within(menu).getByRole("menuitem", { name: "How to resume" });
    expect(resume.getAttribute("aria-disabled")).toBe("true");
    const snooze = within(menu).getByRole("menuitem", { name: "Snooze" });
    await waitFor(() => expect(document.activeElement).toBe(snooze));
    stubMenuRect(menu, 32, 212);
    fireEvent.keyDown(snooze, { key: "Enter" });
    const dialog = await screen.findByRole("alertdialog", { name: "Snooze this review" });
    expect([dialog.style.left, dialog.style.top]).toEqual(["32px", "212px"]);
  },
);

test("right-click anchors at the pointer; a keyboard context event uses the row rectangle", async () => {
  mount();
  const row = await rowLink();
  vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(12, 20, 200, 64));
  for (const point of [true, false]) {
    fireEvent.contextMenu(row, point ? { clientX: 50, clientY: 60 } : {});
    const menu = await screen.findByRole("menu");
    await waitFor(() =>
      expect(document.activeElement).toBe(point ? menu : within(menu).getByRole("menuitem", { name: "How to resume" })),
    );
    const anchor = document.querySelector<HTMLElement>('span[aria-label="Actions for “Row review”"]');
    expect(anchor?.style.left).toBe(point ? "50px" : "12px");
    expect(anchor?.style.top).toBe(point ? "60px" : "20px");
    expect(anchor?.style.width).toBe(point ? "0px" : "200px");
    expect(anchor?.tabIndex).toBe(-1);
    await escapeMenu();
  }
});

test("right-clicking another row replaces the open menu without blocking the pointer", async () => {
  mount();
  const row = await rowLink("Open review");
  await rowMenu();
  expect(document.body.style.pointerEvents).not.toBe("none");
  fireEvent.pointerDown(row, { button: 2, pointerType: "mouse", clientX: 72, clientY: 96 });
  expect(fireEvent.contextMenu(row, { button: 2, clientX: 72, clientY: 96 })).toBe(false);
  const menu = await screen.findByRole("menu", { name: "Actions for “Open review”" });
  await waitFor(() => expect(screen.getAllByRole("menu")).toEqual([menu]));
  const anchor = document.querySelector<HTMLElement>('span[aria-label="Actions for “Open review”"]');
  expect(anchor?.style.left).toBe("72px");
  expect(anchor?.style.top).toBe("96px");
});

test("an outside click activates its button and leaves focus there", async () => {
  mount();
  await rowMenu();
  expect(document.body.style.pointerEvents).not.toBe("none");
  const button = screen.getByRole("button", { name: /^Active / });
  fireEvent.pointerDown(button, { button: 0, pointerType: "mouse" });
  // happy-dom does not perform the browser's pointerdown focus default.
  act(() => button.focus());
  fireEvent.click(button, { detail: 1 });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  expect(button.getAttribute("aria-expanded")).toBe("false");
  await waitFor(() => expect(document.activeElement).toBe(button));
});

test("scrolling the inbox closes its row menu, but scrolling inside the menu keeps it open", async () => {
  mount();
  const row = await rowLink();
  const menu = await rowMenu();
  fireEvent.scroll(menu);
  fireEvent.scroll(within(menu).getByRole("menuitem", { name: "Pin" }));
  expect(screen.getByRole("menu")).toBe(menu);
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  fireEvent.scroll(screen.getByRole("region", { name: "Active" }));
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(row));
  expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
});

test("Pin from a keyboard menu follows the row from Active to Pinned", async () => {
  mount();
  const row = await rowLink();
  const active = screen.getByRole("region", { name: "Active" });
  expect(within(active).getByRole("link", { name: /Row review/ })).toBe(row);
  act(() => row.focus());
  fireEvent.keyDown(row, { key: "ContextMenu" });
  const pin = await screen.findByRole("menuitem", { name: "Pin" });
  act(() => pin.focus());
  fireEvent.keyDown(pin, { key: "Enter" });
  const pinned = await screen.findByRole("region", { name: "Pinned" });
  const moved = within(pinned).getByRole("link", { name: /Row review/ });
  expect(moved).not.toBe(row);
  expect(row.isConnected).toBe(false);
  await waitFor(() => expect(document.activeElement).toBe(moved));
});

test("Snooze returns focus to the moved row in the expanded Snoozed section", async () => {
  inbox = inbox.map((entry) => (entry.id === id ? { ...entry, snoozed: true, list: "snoozed" } : entry));
  mount();
  const row = await rowLink();
  const snoozed = screen.getByRole("region", { name: "Snoozed" });
  expect(
    within(snoozed)
      .getByRole("button", { name: /^Snoozed / })
      .getAttribute("aria-expanded"),
  ).toBe("true");
  act(() => row.focus());
  fireEvent.keyDown(row, { key: "F10", shiftKey: true });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Snooze" }));
  const dialog = await screen.findByRole("alertdialog", { name: "Snooze this review" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Until it changes" }));
  const moved = await within(snoozed).findByRole("link", { name: /Row review/ });
  expect(moved).not.toBe(row);
  expect(row.isConnected).toBe(false);
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(moved));
});

test("focus follows a snoozed row when the inbox refetch arrives after the dialog closed", async () => {
  inbox = inbox.map((entry) => (entry.id === id ? { ...entry, snoozed: true, list: "snoozed" } : entry));
  mount();
  const row = await rowLink();
  await choose("Snooze");
  const dialog = await screen.findByRole("alertdialog", { name: "Snooze this review" });
  const fetch = fetchMock.getMockImplementation();
  if (!fetch) throw new Error("Missing fetch mock");
  let releaseInbox: () => void = () => {
    throw new Error("Missing inbox refetch");
  };
  fetchMock.mockImplementation((path, init) => {
    if (path !== "/api/v1/reviews") return fetch(path, init);
    return new Promise<Response>((resolve) => {
      releaseInbox = () => resolve(fetch(path, init));
    });
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Until it changes" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(row));
  releaseInbox();
  const snoozed = screen.getByRole("region", { name: "Snoozed" });
  const moved = await within(snoozed).findByRole("link", { name: /Row review/ });
  expect(row.isConnected).toBe(false);
  await waitFor(() => expect(document.activeElement).toBe(moved));
});

test.each(["next", "previous"])(
  "Snooze into the folded section returns focus to the %s Active row",
  async (direction) => {
    inbox.splice(direction === "next" ? 2 : 1, 0, neighbour);
    mount();
    const row = await rowLink();
    const adjacent = await rowLink("Neighbour review");
    act(() => row.focus());
    fireEvent.keyDown(row, { key: "ContextMenu" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Snooze" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Snooze this review" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Until it changes" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await waitFor(() => expect(row.isConnected).toBe(false));
    expect(screen.getByRole("button", { name: /^Snoozed / }).getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("link", { name: /Row review/ })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(adjacent));
  },
);

test("Delete through the dialog returns focus to the next row", async () => {
  inbox.push(neighbour);
  mount();
  const row = await rowLink();
  const next = await rowLink("Neighbour review");
  act(() => row.focus());
  fireEvent.keyDown(row, { key: "ContextMenu" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
  const dialog = await screen.findByRole("alertdialog", { name: "Delete “Row review”?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Move to bin" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  await waitFor(() => expect(row.isConnected).toBe(false));
  await waitFor(() => expect(document.activeElement).toBe(next));
});

test("a returned row stops following focus after the reader focuses another control", async () => {
  mount();
  const row = await rowLink();
  await rowMenu();
  await escapeMenu();
  await waitFor(() => expect(document.activeElement).toBe(row));
  const input = screen.getByRole("textbox", { name: "Search items" });
  act(() => {
    input.focus();
    input.blur();
  });
  target({ pinnedAt: item.updatedAt });
  await act(async () => {
    await client.invalidateQueries(inboxQuery());
  });
  await waitFor(() => expect(row.isConnected).toBe(false));
  expect(document.activeElement).toBe(document.body);
});

test("a returned row stops following focus after a click on non-focusable content", async () => {
  mount();
  const row = await rowLink();
  await rowMenu();
  await escapeMenu();
  await waitFor(() => expect(document.activeElement).toBe(row));
  const heading = screen.getByRole("heading", { name: "Inbox", level: 1 });
  await act(async () => {
    fireEvent.pointerDown(heading, { button: 0, pointerType: "mouse" });
    // happy-dom does not blur the row as the browser's pointerdown default would.
    row.blur();
    fireEvent.click(heading, { detail: 1 });
  });
  expect(row.isConnected).toBe(true);
  expect(document.activeElement).toBe(document.body);
  target({ pinnedAt: item.updatedAt });
  await act(async () => {
    await client.invalidateQueries(inboxQuery());
  });
  const pinned = await screen.findByRole("region", { name: "Pinned" });
  expect(within(pinned).getByRole("link", { name: /Row review/ })).not.toBe(row);
  expect(row.isConnected).toBe(false);
  expect(document.activeElement).toBe(document.body);
});

test("a row moving to a folded section returns focus to its previous neighbour", async () => {
  mount();
  const row = await rowLink();
  const previous = await rowLink("Open review");
  await rowMenu();
  await escapeMenu();
  await waitFor(() => expect(document.activeElement).toBe(row));
  target({ snoozed: true, list: "snoozed" });
  await act(async () => {
    await client.invalidateQueries(inboxQuery());
  });
  await waitFor(() => expect(row.isConnected).toBe(false));
  expect(screen.queryByRole("link", { name: /Row review/ })).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(previous));
});

test.each(["Snooze", "Retire", "Move to group…", "Edit tags…", "Delete", "How to resume"])(
  "%s dialog opens at the row menu and returns focus to its row",
  async (action) => {
    mount();
    const row = await rowLink();
    const menu = await rowMenu();
    stubMenuRect(menu, 40, 82);
    fireEvent.click(within(menu).getByRole("menuitem", { name: action }));
    const dialog = await screen.findByRole("alertdialog");
    expect([dialog.style.left, dialog.style.top]).toEqual(["40px", "82px"]);
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: action === "How to resume" ? "Close" : "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(row));
    expect(document.body.style.pointerEvents).not.toBe("none");
  },
);

test("collapsed rail opens the same actions to the right of a row", async () => {
  const { history } = mount(`/r/${id}`);
  const expected = labels(await rowMenu());
  await escapeMenu();
  fireEvent.click(screen.getByRole("button", { name: "Collapse inbox" }));
  const rail = within(screen.getByRole("complementary", { name: "Inbox" }));
  fireEvent.contextMenu(rail.getByRole("link", { name: "Row review" }), { clientX: 20, clientY: 50 });
  const menu = await screen.findByRole("menu");
  expect(labels(menu)).toEqual(expected);
  expect(menu.getAttribute("data-side")).toBe("right");
  await escapeMenu();
  expectOpen(history);
});

test("tablet inbox sheet keeps its row dialogs and the open review", async () => {
  width = 900;
  const { history } = mount(`/r/${id}`);
  fireEvent.click(await screen.findByRole("button", { name: "Show inbox" }));
  const sheet = await screen.findByRole("dialog", { name: "Inbox" });
  const row = within(sheet).getByRole("link", { name: /Row review/ });
  fireEvent.contextMenu(row);
  const menu = await screen.findByRole("menu");
  stubMenuRect(menu, 60, 350);
  fireEvent.click(within(menu).getByRole("menuitem", { name: "Snooze" }));
  const dialog = await screen.findByRole("alertdialog", { name: "Snooze this review" });
  expect([dialog.style.left, dialog.style.top]).toEqual(["60px", "350px"]);
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(row));
  fireEvent.click(within(sheet).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expectOpen(history);
});

function drag(row: HTMLElement, dx: number, dy = 0, pointerType = "touch", cancel = false) {
  const start = { pointerType, pointerId: 1, clientX: 160, clientY: 80 };
  const end = { ...start, clientX: 160 + dx, clientY: 80 + dy };
  fireEvent.pointerDown(row, start);
  fireEvent.pointerMove(row, end);
  if (cancel) fireEvent.pointerCancel(row, end);
  else fireEvent.pointerUp(row, end);
}
function actionsButton() {
  return screen.queryByRole("button", { name: "Actions for “Row review”" });
}

test("phone swipe reveals actions, suppresses navigation and opens the shared Snooze dialog", async () => {
  width = 390;
  const { history } = mount();
  const expected = labels(await rowMenu());
  await escapeMenu();
  const row = await rowLink();
  expect(row.parentElement?.style.transform).toBe("");
  drag(row, -80);
  expect(fireEvent.click(row, { detail: 1 })).toBe(false);
  expect(history.location.pathname).toBe("/");
  expect(row.parentElement?.style.transform).toBe(`translateX(-${SWIPE_REVEAL_PX}px)`);
  const button = actionsButton();
  expect(button).toBeTruthy();
  if (!button) throw new Error("Missing swipe action");
  expect(button.classList.contains("size-11")).toBe(true);
  expect(button.classList.contains("h-10")).toBe(false);
  expect(button.classList.contains("w-[2.5rem]")).toBe(false);
  fireEvent.click(button);
  expect(labels(await screen.findByRole("menu"))).toEqual(expected);
  fireEvent.click(screen.getByRole("menuitem", { name: "Snooze" }));
  const dialog = await screen.findByRole("alertdialog", { name: "Snooze this review" });
  expect(dialog.classList.contains("left-1/2")).toBe(true);
  expect([dialog.style.left, dialog.style.top]).toEqual(["", ""]);
  expect(actionsButton()).toBeNull();
  expect(row.parentElement?.style.transform).toBe("");
  fireEvent.click(within(dialog).getByRole("button", { name: "Until it changes" }));
  await waitFor(() =>
    expect(writes()).toEqual([["POST", `/api/v1/reviews/${targetId}/snooze`, '{"untilRevision":true}']]),
  );
  expect(history.location.pathname).toBe("/");
});

test.each([390, 900, 1280])("the swipe action has a 44 px target at %s px", async (pixels) => {
  width = pixels;
  mount();
  drag(await rowLink(), -80);
  const button = actionsButton();
  expect(button?.classList.contains("size-11")).toBe(true);
  expect(button?.classList.contains("h-10")).toBe(false);
  expect(button?.classList.contains("w-[2.5rem]")).toBe(false);
});

test("the previous-row shortcut starts from the focused tag's row", async () => {
  target({ tags: [{ id: crypto.randomUUID(), name: "evening", addedBy: ["reviewer" as const] }] });
  mount();
  const first = await rowLink("Open review");
  const tag = screen.getByRole("link", { name: "Show items tagged evening" });
  tag.focus();
  fireEvent.keyDown(tag, { key: "k" });
  expect(document.activeElement).toBe(first);
});

test("swiping the tag overflow reveals actions and keeps the tag controls first in tab order", async () => {
  width = 390;
  const night = { id: crypto.randomUUID(), name: "night", addedBy: ["reviewer" as const] };
  const assigned = [
    { id: crypto.randomUUID(), name: "evening", addedBy: ["reviewer" as const] },
    { id: crypto.randomUUID(), name: "exports", addedBy: ["reviewer" as const] },
    night,
  ];
  target({ tags: assigned });
  const { history } = mount();
  const review = await rowLink();
  const tag = screen.getByRole("link", { name: "Show items tagged evening" });
  const more = screen.getByRole("button", { name: "2 more tags" });
  expect(more.textContent).toBe("+2");
  drag(more, -80);
  expect(fireEvent.click(more, { detail: 1 })).toBe(false);
  expect(screen.queryByRole("menu")).toBeNull();
  expect(actionsButton()).toBeTruthy();
  const controls = review.closest("li")?.querySelectorAll<HTMLElement>("a[href], button");
  expect(Array.from(controls ?? []).filter((control) => control.tabIndex >= 0)).toEqual([
    review,
    tag,
    more,
    actionsButton(),
  ]);
  more.focus();
  fireEvent.keyDown(more, { key: "ArrowDown" });
  const menu = await screen.findByRole("menu");
  const links = within(menu).getAllByRole("menuitem");
  expect(links.map((link) => [link.tagName, link.getAttribute("aria-label"), link.getAttribute("href")])).toEqual(
    assigned.slice(1).map((tag) => ["A", `Show items tagged ${tag.name}`, itemsTagUrl(tag.id)]),
  );
  await escapeMenu();
  await waitFor(() => expect(document.activeElement).toBe(more));
  fireEvent.pointerDown(document.body);
  drag(more, 0);
  fireEvent.click(more, { detail: 1 });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Show items tagged night" }));
  await waitFor(() => expect(history.location.href).toBe(itemsTagUrl(night.id)));
});

test("a keyboard activation opens the row after a drag that fired no click", async () => {
  width = 390;
  const { history } = mount();
  const row = await rowLink();
  drag(row, -80);
  fireEvent.click(row, { detail: 0 });
  await screen.findByRole("heading", { name: "Row review", level: 1 });
  expect(history.location.pathname).toBe(`/r/${targetId}`);
});

test("a pointer click after the swipe click window opens the row", async () => {
  width = 390;
  const { history } = mount();
  const row = await rowLink();
  const now = vi.spyOn(performance, "now").mockReturnValue(1000);
  drag(row, -80);
  now.mockReturnValue(1000 + SWIPE_CLICK_WINDOW_MS + 1);
  fireEvent.click(row, { detail: 1 });
  now.mockRestore();
  await screen.findByRole("heading", { name: "Row review", level: 1 });
  expect(history.location.pathname).toBe(`/r/${targetId}`);
});

test.each(["mouse", "pen", "vertical", "short", "cancel"])(
  "%s gesture leaves the swipe button hidden",
  async (gesture) => {
    width = 390;
    mount();
    const row = await rowLink();
    if (gesture === "vertical") {
      fireEvent.pointerDown(row, { pointerType: "touch", pointerId: 1, clientX: 100, clientY: 100 });
      fireEvent.pointerMove(row, { pointerType: "touch", pointerId: 1, clientX: 100, clientY: 120 });
      fireEvent.pointerMove(row, { pointerType: "touch", pointerId: 1, clientX: 20, clientY: 120 });
      fireEvent.pointerUp(row, { pointerType: "touch", pointerId: 1 });
    } else
      drag(
        row,
        gesture === "short" ? -SWIPE_SLOP_PX : -80,
        0,
        ["mouse", "pen"].includes(gesture) ? gesture : "touch",
        gesture === "cancel",
      );
    expect(actionsButton()).toBeNull();
    expect(row.parentElement?.style.transform).toBe("");
  },
);

test.each(["release", "cancel"])("a quick swipe %s resets the row before the drag renders", async (end) => {
  width = 390;
  mount();
  const row = await rowLink();
  act(() => {
    drag(row, -SWIPE_SLOP_PX - 1, 0, "touch", end === "cancel");
  });
  expect(row.parentElement?.style.transform).toBe("");
  expect(actionsButton()).toBeNull();
});

test("a phone tap still opens the review", async () => {
  width = 390;
  const { history } = mount();
  const row = await rowLink();
  drag(row, 0);
  fireEvent.click(row);
  await screen.findByRole("heading", { name: "Row review", level: 1 });
  expect(history.location.pathname).toBe(`/r/${targetId}`);
});

test.each(["tap", "outside", "back", "cancel"])(
  "%s on a revealed row handles the reveal without navigation",
  async (gesture) => {
    width = 390;
    const { history } = mount();
    const row = await rowLink();
    drag(row, -80);
    fireEvent.click(row, { detail: 1 });
    expect(actionsButton()).toBeTruthy();
    if (gesture === "outside") fireEvent.pointerDown(screen.getByRole("textbox", { name: "Search items" }));
    else {
      drag(row, gesture === "tap" ? 0 : 80, 0, "touch", gesture === "cancel");
      if (gesture !== "cancel") expect(fireEvent.click(row, { detail: 1 })).toBe(false);
    }
    expect(!!actionsButton()).toBe(gesture === "cancel");
    expect(history.location.pathname).toBe("/");
  },
);

test("moved rows keep the browser menu and never reveal swipe actions", async () => {
  width = 390;
  target({ movedTo: "https://example.com/r/synthetic" });
  mount();
  const title = await screen.findByText("Row review");
  const row = title.closest<HTMLElement>('[aria-disabled="true"]');
  if (!row) throw new Error("Missing moved row");
  expect(fireEvent.contextMenu(row)).toBe(true);
  drag(row, -80);
  expect(screen.queryByRole("menu")).toBeNull();
  expect(actionsButton()).toBeNull();
});

test("a menu follows live inbox state and disappears when its row is removed elsewhere", async () => {
  mount();
  await rowMenu();
  act(() =>
    client.setQueryData<InboxData>(
      ["inbox"],
      (data) =>
        data && {
          ...data,
          items: data.items.map((row) => (row.id === targetId ? { ...row, pinnedAt: item.updatedAt } : row)),
        },
    ),
  );
  await screen.findByRole("menuitem", { name: "Unpin" });
  act(() =>
    client.setQueryData<InboxData>(
      ["inbox"],
      (data) =>
        data && {
          ...data,
          items: data.items.filter((row) => row.id !== targetId),
        },
    ),
  );
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
});

test.each(["removed", "moved"])("a menu stays closed when its %s row returns", async (state) => {
  mount();
  await rowMenu();
  act(() =>
    client.setQueryData<InboxData>(
      ["inbox"],
      (data) =>
        data && {
          ...data,
          items:
            state === "removed"
              ? data.items.filter((row) => row.id !== targetId)
              : data.items.map((row) =>
                  row.id === targetId ? { ...row, movedTo: "https://example.com/r/synthetic" } : row,
                ),
        },
    ),
  );
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  act(() => client.setQueryData<InboxData>(["inbox"], (data) => data && { ...data, items: inbox }));
  await waitFor(() => expect(screen.getByText("Row review").closest("a")).not.toBeNull());
  expect(screen.queryByRole("menu")).toBeNull();
  expect(document.activeElement?.closest('[role="menu"]')).toBeNull();
});

test("resume availability follows the row's agent and current sends", async () => {
  mount();
  await choose("How to resume");
  const dialog = await screen.findByRole("alertdialog", { name: "How to resume" });
  expect(dialog.textContent).toContain(targetId);
  target({ agentWaiting: true });
  await act(async () => {
    await client.invalidateQueries(inboxQuery());
  });
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  await rowMenu();
  expect(screen.getByRole("menuitem", { name: "How to resume" }).getAttribute("aria-disabled")).toBe("true");
  await escapeMenu();
  target({ agentWaiting: false });
  await act(async () => {
    await client.invalidateQueries(inboxQuery());
  });
  act(() => {
    beginReviewSend(targetId);
  });
  await rowMenu();
  expect(screen.getByRole("menuitem", { name: "How to resume" }).getAttribute("aria-disabled")).toBe("true");
});

test("a pub row uses the same lifecycle actions", async () => {
  target({ kind: "publish", repo: null, branch: null });
  const { history } = mount(`/r/${id}`);
  await choose("Pin");
  await waitFor(() => expect(writes()).toEqual([["PUT", `/api/v1/reviews/${targetId}/pin`, '{"pinned":true}']]));
  expectOpen(history);
});

test("opening a row menu never takes over the open review's pin shortcut", async () => {
  mount(`/r/${id}`);
  await rowMenu();
  await escapeMenu();
  fireEvent.keyDown(document.body, { key: "P", shiftKey: true });
  await waitFor(() => expect(writes()).toEqual([["PUT", `/api/v1/reviews/${id}/pin`, '{"pinned":true}']]));
});

test("the open review's snooze shortcut stays centred after a row menu closes", async () => {
  mount(`/r/${id}`);
  await rowMenu();
  await escapeMenu();
  fireEvent.keyDown(document.body, { key: "z" });
  const dialog = await screen.findByRole("alertdialog", { name: "Snooze this review" });
  expect(dialog.classList.contains("left-1/2")).toBe(true);
  expect([dialog.style.left, dialog.style.top]).toEqual(["", ""]);
});

test("rows without a menu provider have no context-menu handlers", () => {
  const { result } = renderHook(() => useRowMenuTrigger(item));
  expect(result.current).toBeUndefined();
});

function SwipeProbe({ enabled = true }: { enabled?: boolean }) {
  const swipe = useRowSwipe<HTMLButtonElement>(enabled);
  return (
    <ul>
      <li ref={swipe.row}>
        <button
          type="button"
          ref={swipe.content}
          {...swipe.handlers}
          onClick={swipe.guardClick}
          data-dragging={swipe.dragging}
        >
          Swipe
        </button>
        {(swipe.dragging || swipe.offset < 0) && <div ref={swipe.actions} data-testid="swipe-actions" />}
      </li>
    </ul>
  );
}

test("several swipe moves render only at drag start and release while updating the row and action width", () => {
  const rendered = vi.fn();
  render(
    <Profiler id="swipe-row" onRender={rendered}>
      <SwipeProbe />
    </Profiler>,
  );
  const button = screen.getByRole("button", { name: "Swipe" });
  rendered.mockClear();
  const pointer = { pointerId: 1, pointerType: "touch", clientY: 0 };
  fireEvent.pointerDown(button, { ...pointer, clientX: 100 });
  for (const x of [88, 80, 68, 55, 40]) {
    fireEvent.pointerMove(button, { ...pointer, clientX: x });
    const offset = Math.max(-SWIPE_REVEAL_PX, x - 100);
    expect(button.style.transform).toBe(`translateX(${offset}px)`);
    expect(screen.getByTestId("swipe-actions").style.width).toBe(`${-offset}px`);
  }
  expect(rendered).toHaveBeenCalledOnce();
  fireEvent.pointerUp(button, { ...pointer, clientX: 40 });
  expect(rendered.mock.calls.length).toBeLessThanOrEqual(2);
  expect(button.getAttribute("data-dragging")).toBe("false");
  expect(button.style.transform).toBe(`translateX(-${SWIPE_REVEAL_PX}px)`);
});

test.each([0, SWIPE_CLICK_WINDOW_MS, SWIPE_CLICK_WINDOW_MS + 1])(
  "a pointer click %s ms after a swipe is guarded only within the gesture window",
  (elapsed) => {
    render(<SwipeProbe />);
    const button = screen.getByRole("button", { name: "Swipe" });
    const now = vi.spyOn(performance, "now").mockReturnValue(1000);
    drag(button, -80);
    now.mockReturnValue(1000 + elapsed);
    expect(fireEvent.click(button, { detail: 1 })).toBe(elapsed > SWIPE_CLICK_WINDOW_MS);
    expect(fireEvent.click(button, { detail: 1 })).toBe(true);
  },
);

test("a keyboard click clears a pending swipe click without swallowing either activation", () => {
  render(<SwipeProbe />);
  const button = screen.getByRole("button", { name: "Swipe" });
  drag(button, -80);
  expect(fireEvent.click(button, { detail: 0 })).toBe(true);
  expect(fireEvent.click(button, { detail: 1 })).toBe(true);
});

test.each([
  [-SWIPE_SLOP_PX + 1, 0, false],
  [-SWIPE_REVEAL_PX / 2 + 1, 0, true],
  [-SWIPE_REVEAL_PX / 2, -SWIPE_REVEAL_PX, true],
  [-200, -SWIPE_REVEAL_PX, true],
  [200, 0, true],
])("swipe of %spx snaps to %spx and guards only a drag's click", (dx, offset, dragged) => {
  render(<SwipeProbe />);
  const button = screen.getByRole("button", { name: "Swipe" });
  const capture = vi.fn();
  Object.defineProperty(button, "setPointerCapture", { value: capture });
  drag(button, dx);
  expect(button.style.transform).toBe(offset === 0 ? "" : `translateX(${offset}px)`);
  expect(button.getAttribute("data-dragging")).toBe("false");
  expect(capture.mock.calls).toHaveLength(dragged ? 1 : 0);
  expect(fireEvent.click(button, { detail: 1 })).toBe(!dragged);
  expect(fireEvent.click(button, { detail: 1 })).toBe(true);
});

test("a disabled swipe ignores touch", () => {
  render(<SwipeProbe enabled={false} />);
  const button = screen.getByRole("button", { name: "Swipe" });
  drag(button, -80);
  expect(button.style.transform).toBe("");
  expect(fireEvent.click(button)).toBe(true);
});

test("swipe tolerates failed pointer capture and ignores another pointer's events", () => {
  render(<SwipeProbe />);
  const button = screen.getByRole("button", { name: "Swipe" });
  Object.defineProperty(button, "setPointerCapture", {
    value: () => {
      throw new Error("Pointer ended");
    },
  });
  fireEvent.pointerDown(button, { pointerId: 1, pointerType: "touch", clientX: 100, clientY: 0 });
  fireEvent.pointerMove(button, { pointerId: 1, pointerType: "touch", clientX: 80, clientY: 0 });
  expect(button.style.transform).toBe("translateX(-20px)");
  expect(button.getAttribute("data-dragging")).toBe("true");
  fireEvent.pointerMove(button, { pointerId: 2, pointerType: "touch", clientX: 20, clientY: 0 });
  fireEvent.pointerUp(button, { pointerId: 2, pointerType: "touch" });
  fireEvent.pointerCancel(button, { pointerId: 2, pointerType: "touch" });
  expect(button.style.transform).toBe("translateX(-20px)");
  expect(button.getAttribute("data-dragging")).toBe("true");
  fireEvent.pointerCancel(button, { pointerId: 1, pointerType: "touch" });
  expect(button.style.transform).toBe("");
  expect(button.getAttribute("data-dragging")).toBe("false");
});
