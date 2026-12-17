import {
  BUILT_IN_VIEWS,
  type CreateItemViewRequest,
  InboxItem,
  type ItemQueryRequest,
  type ItemView,
  type ItemViewPreferenceChange,
  LIMITS,
  type UpdateItemViewRequest,
} from "@recense/contract";
import { onlineManager, QueryClient } from "@tanstack/react-query";
import { createBrowserHistory, createMemoryHistory } from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { App } from "./App.tsx";
import { itemsQuery } from "./api/items.ts";
import { decodeItemFilters } from "./lib/item-filters.ts";
import { allItems, encodeItemFilters, itemsTagUrl } from "./lib/item-query-url.ts";
import { nameDigest } from "./lib/sha256.ts";
import { Events } from "./test/events.ts";

const id = (n: number) => `77777777-7777-4777-8777-${String(n).padStart(12, "0")}`;
const tag = { id: id(10), addedBy: ["reviewer" as const], name: "evening" };
const weekend = { id: id(11), addedBy: ["reviewer" as const], name: "weekend" };
const definition = { ...allItems, where: { field: "tag" as const, op: "is" as const, values: [tag.id] } };
const url = itemsTagUrl(tag.id);
const time = "2026-10-10T12:00:00.000Z";
const cursorFor = (itemId: string) => `${Date.parse(time)}.${itemId}`;
const cursor = cursorFor(id(2));
const origin = { id: id(20), name: "Workshop" };
const repository = { id: "a".repeat(64), name: "Parcel repo" };
const repositoryLabel = "Parcel repo, key aaaaaaa";
const candidatesRequest = { definition: { ...allItems, limit: 1 } };
const row = (n: number) =>
  InboxItem.parse({
    id: id(n),
    title: `Parcel note ${n}`,
    origin,
    branch: "main",
    repo: null,
    project: "Parcel",
    state: "open",
    newestRevision: 1,
    agentWaiting: false,
    pendingSend: false,
    unsentCount: 0,
    openThreads: 0,
    list: "active",
    updatedAt: time,
    movedTo: null,
    snoozedUntil: null,
    snoozed: false,
    activeUntil: null,
    releasedAt: null,
    pickedUpAt: null,
    kind: "review",
    tags: [tag],
  });
const evening: ItemView = { key: id(30), name: "Evening", definition, builtIn: false, hidden: false, revision: 1 };
let views: ItemView[];
let client: QueryClient;
let requests: ItemQueryRequest[];
let items: InboxItem[];
let machines: InboxItem["origin"][];
let branches: string[];
let projects: string[];
let repositories: (typeof repository)[];
let tags: InboxItem["tags"];
let width: number;
let status: number;
let patchStatus: number;
let patchGate: Promise<void> | undefined;
let viewReadGate: Promise<void> | undefined;
let failViewReads: boolean;
let deleted: boolean;
let nextChangeAt: string | null;
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
beforeEach(() => {
  vi.stubGlobal("localStorage", new Storage());
  vi.stubGlobal("sessionStorage", new Storage());
  views = [...BUILT_IN_VIEWS];
  width = 1280;
  status = 200;
  patchStatus = 200;
  patchGate = undefined;
  viewReadGate = undefined;
  failViewReads = false;
  deleted = false;
  nextChangeAt = null;
  requests = [];
  items = [1, 2, 3, 4].map(row);
  machines = [origin];
  branches = ["main"];
  projects = ["Parcel"];
  repositories = [repository];
  tags = [tag, weekend];
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    matches: [...query.matchAll(/\((min|max)-width:\s*(\d+)px\)/g)].every(([, bound, px]) =>
      bound === "min" ? width >= Number(px) : width <= Number(px),
    ),
    addEventListener() {},
    removeEventListener() {},
  }));
  fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const path = String(input);
    if (path === "/api/v1/views" && init?.method === "POST") {
      const body: CreateItemViewRequest = JSON.parse(String(init.body));
      const created = { ...evening, ...body, key: id(31) };
      views = [...views, created];
      return Response.json(created, { status: 201 });
    }
    const addressed = path.startsWith("/api/v1/views/") || path.startsWith("/api/v1/view-preferences/");
    if (addressed && !views.some(({ key }) => path.endsWith(`/${key}`))) {
      return Response.json({ error: { code: "not_found", message: "Missing view" } }, { status: 404 });
    }
    const saved = views.find(({ key }) => path === `/api/v1/views/${key}`);
    if (saved && init?.method === "PATCH") {
      await patchGate;
      const body: UpdateItemViewRequest = JSON.parse(String(init.body));
      if (patchStatus !== 200 || (body.definition && body.revision !== saved.revision)) {
        const conflict = patchStatus === 200;
        return Response.json(
          { error: { code: conflict ? "stale_revision" : "internal", message: "Failed" } },
          { status: conflict ? 409 : patchStatus },
        );
      }
      const updated = { ...saved, ...body, revision: (saved.revision ?? 0) + 1 };
      views = views.map((view) => (view.key === saved.key ? updated : view));
      return Response.json(updated);
    }
    if (saved && init?.method === "DELETE") {
      views = views.filter(({ key }) => key !== saved.key);
      return new Response(null, { status: 204 });
    }
    if (path.startsWith("/api/v1/view-preferences/") && init?.method === "PATCH") {
      const { hidden }: ItemViewPreferenceChange = JSON.parse(String(init.body));
      views = views.map((view) => (path.endsWith(`/${view.key}`) ? { ...view, hidden: hidden ?? view.hidden } : view));
      return Response.json({ views });
    }
    if (path === "/api/v1/views") {
      await viewReadGate;
      return failViewReads ? Response.error() : Response.json({ views });
    }
    if (path === "/api/v1/items/query") {
      const body = JSON.parse(String(init?.body)) as ItemQueryRequest;
      requests.push(body);
      if (status !== 200 && !(status === 404 && !body.definition.where))
        return Response.json(
          { error: { code: status === 404 ? "not_found" : "invalid_request", message: "Unavailable" } },
          { status },
        );
      const page = body.cursor ? items.slice(2) : items.slice(0, 2);
      const last = page.at(-1);
      return Response.json({
        items: page,
        total: items.length,
        nextCursor: !body.cursor && page.length < items.length && last ? cursorFor(last.id) : null,
        nextChangeAt,
        serverTime: time,
        machines,
        projects,
        branches,
        repositories,
      });
    }
    if (path === "/api/v1/tags")
      return Response.json({
        tags: (deleted ? [weekend] : tags).map((t) => ({ ...t, createdBy: "reviewer", items: 1 })),
      });
    if (path === "/api/v1/reviews")
      return Response.json({
        items: [row(8)],
        groups: [],
        approvedActiveHours: 12,
        approvedActiveLimit: 5,
        serverTime: time,
      });
    if (init?.method === "PUT" && path.endsWith("/pin")) {
      items = items.map((item) => (path === `/api/v1/reviews/${item.id}/pin` ? { ...item, pinnedAt: time } : item));
      return new Response(null, { status: 204 });
    }
    if (path.includes("/revisions/"))
      return Response.json({
        seq: 1,
        base: null,
        head: null,
        main: null,
        writeupEmpty: false,
        topics: [],
        files: [],
        writeup: {
          sections: [
            {
              key: "overview",
              label: "Overview",
              topic: null,
              blocks: [
                {
                  id: "overview-12345678",
                  section: "overview",
                  kind: "paragraph",
                  text: "Parcel notes",
                  html: "<p>Parcel notes</p>",
                },
              ],
            },
          ],
        },
        docs: [],
        threads: [],
        changedBlocks: [],
      });
    const item = [...items, row(8)].find(({ id }) => path === `/api/v1/reviews/${id}`);
    if (item) return Response.json({ ...item, revisions: [{ seq: 1, createdAt: time }] });
    throw new Error(`Unexpected request ${path}`);
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});

function mount(path = url) {
  const history = createMemoryHistory({ initialEntries: [path] });
  return { ...render(<App queryClient={client} history={history} />), history };
}
const button = (name: string) => screen.getByRole("button", { name });
const findRow = (n: number) => screen.findByRole("link", { name: new RegExp(`Parcel note ${n}`) });

test.each(["/", "/items?search=Parcel"])(
  "a row tag on %s reveals actions on swipe and pushes a tag-only list on tap",
  async (path) => {
    width = 390;
    const { history } = mount(path);
    const review = await findRow(path === "/" ? 8 : 1);
    const li = review.closest("li");
    if (!li) throw new Error("Missing row");
    const tagLink = within(li).getByRole("link", { name: "Show items tagged evening" });
    expect(review.contains(tagLink)).toBe(false);
    expect(tagLink.getAttribute("href")).toBe(url);
    const start = { pointerType: "touch", pointerId: 1, clientX: 120, clientY: 40 };
    const end = { ...start, clientX: 40 };
    fireEvent.pointerDown(tagLink, start);
    fireEvent.pointerMove(tagLink, end);
    fireEvent.pointerUp(tagLink, end);
    expect(fireEvent.click(tagLink, { detail: 1 })).toBe(false);
    expect(review.parentElement?.style.transform).toBe("translateX(-56px)");
    expect(within(li).getByRole("button", { name: /Actions for/ })).toBeTruthy();
    expect(history.location.href).toBe(path);
    fireEvent.pointerDown(document.body);
    fireEvent.pointerDown(tagLink, start);
    fireEvent.pointerUp(tagLink, start);
    fireEvent.click(tagLink, { detail: 1 });
    await screen.findByRole("button", { name: "Tag is evening" });
    expect(history.location.href).toBe(url);
    expect(history.length).toBe(2);
    expect(requests.at(-1)).toEqual({ definition });
    expect(fetchMock.mock.calls.some(([path]) => String(path).startsWith("/api/v1/reviews/"))).toBe(false);
    act(() => history.back());
    await waitFor(() => expect(history.location.href).toBe(path));
    fireEvent.click(await findRow(path === "/" ? 8 : 1));
    await screen.findByRole("heading", { name: path === "/" ? "Parcel note 8" : "Parcel note 1", level: 1 });
  },
);

test("following the current tag pushes an entry and discards a pending search", async () => {
  const { history } = mount();
  await findRow(1);
  const [link] = screen.getAllByRole("link", { name: "Show items tagged evening" });
  if (!link) throw new Error("Missing tag link");
  const search = screen.getByRole("searchbox", { name: "Search items" });
  fireEvent.change(search, { target: { value: "unfinished search" } });
  fireEvent.click(link);
  await waitFor(() => expect(history.length).toBe(2));
  expect(history.location.href).toBe(url);
  expect(screen.getByRole<HTMLInputElement>("searchbox", { name: "Search items" }).value).toBe("");
});

test.each(["settings", "facts", "details"] as const)("the %s tag opens its filtered Items page", async (entry) => {
  const { history } = mount(entry === "settings" ? "/settings" : `/r/${id(8)}`);
  if (entry === "details") {
    fireEvent.keyDown(await screen.findByRole("button", { name: "More review actions" }), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Review details…" }));
  }
  const scope =
    entry === "settings"
      ? await screen.findByRole("region", { name: "Tags" })
      : entry === "details"
        ? await screen.findByRole("alertdialog", { name: "Review details" })
        : await screen.findByRole("region", { name: "Review facts" });
  fireEvent.click(await within(scope).findByRole("link", { name: "Show items tagged evening" }));
  await screen.findByRole("button", { name: "Tag is evening" });
  expect(history.location.href).toBe(url);
  expect(requests.at(-1)).toEqual({ definition });
});

test.each(["/", `/r/${id(8)}`])("the phone More menu opens Items from %s", async (path) => {
  width = 390;
  const { history } = mount(path);
  await screen.findByRole("heading", { name: path === "/" ? "Inbox" : "Parcel note 8", level: 1 });
  fireEvent.keyDown(await screen.findByRole("button", { name: "More" }), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Items" }));
  await findRow(1);
  expect(history.location.href).toBe("/items");
  expect(requests).toEqual([{ definition: allItems }]);
});

test("a shared filter restores its definition, list, count and cursor", async () => {
  const first = mount();
  await findRow(2);
  expect(button("Tag is evening")).toBeTruthy();
  expect(screen.getByText("Recently updated · No limit")).toBeTruthy();
  expect(screen.getByText("4 items").getAttribute("aria-live")).toBe("polite");
  expect(screen.getAllByRole("listitem")).toHaveLength(2);
  expect(screen.queryByRole("region", { name: "Active" })).toBeNull();
  fireEvent.click(button("Load more"));
  await findRow(4);
  expect(screen.getAllByRole("listitem")).toHaveLength(4);
  expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  expect(requests).toEqual([{ definition }, { definition, cursor }]);
  first.unmount();
  client.clear();
  mount(first.history.location.href);
  await findRow(1);
  expect(button("Tag is evening")).toBeTruthy();
  expect(requests.at(-1)).toEqual({ definition });
});

test("temporary search replaces its entry and stays apart from the filter", async () => {
  const { history } = mount();
  const search = await screen.findByRole("searchbox", { name: "Search items" });
  search.focus();
  fireEvent.change(search, { target: { value: "Parcel" } });
  await waitFor(() => expect(requests.at(-1)).toEqual({ definition, search: "Parcel" }));
  expect(history.location.search).toBe("?search=Parcel");
  expect(history.location.hash).toBe(url.slice(6));
  expect(history.length).toBe(1);
  expect(document.activeElement).toBe(search);
});

test("a view outside the placeholder waits for its definition before querying items", async () => {
  const response = Promise.withResolvers<Response>();
  const fetchOther = fetchMock.getMockImplementation();
  fetchMock.mockImplementation((path, init) => {
    if (path === "/api/v1/views") return response.promise;
    if (!fetchOther) throw new Error("Missing fetch fixture");
    return fetchOther(path, init);
  });
  mount("/items?items=project");
  await screen.findByText("Loading views…");
  expect(requests).toEqual([]);
  expect(screen.queryByRole("alert")).toBeNull();
  const project = { key: "project", name: "Project notes", definition, builtIn: false, hidden: false, revision: 1 };
  response.resolve(Response.json({ views: [...BUILT_IN_VIEWS, project] }));
  await screen.findByRole("heading", { name: "Project notes", level: 1 });
  await findRow(1);
  expect(requests).toEqual([{ definition }]);
});

test("the Reviews view posts its definition and editing the filter drops its key", async () => {
  const { history } = mount("/items?items=reviews&search=Parcel");
  await screen.findByRole("heading", { name: "Reviews", level: 1 });
  await findRow(1);
  expect(requests.at(-1)).toEqual({ definition: BUILT_IN_VIEWS[1].definition, search: "Parcel" });
  expect(button("(Kind is Review or Agent waiting is yes)")).toBeTruthy();
  fireEvent.keyDown(button("Add filter"), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Kind" }));
  fireEvent.click(await screen.findByRole("button", { name: "Pub" }));
  await waitFor(() => expect(history.location.hash).toContain("filters="));
  expect(history.location.search).toBe("?search=Parcel");
  expect(screen.getByRole("heading", { level: 1, name: "All" })).toBeTruthy();
});

test("the Reviews filter in the URL shows Agent waiting and can be removed as one chip", async () => {
  const hash = encodeItemFilters({
    ...allItems,
    where: {
      any: [
        { field: "kind", op: "is", values: ["review"] },
        { field: "waiting", op: "is" },
      ],
    },
  });
  const { history } = mount(`/items#${hash}`);
  const label = "(Kind is Review or Agent waiting is yes)";
  const chip = await screen.findByRole("button", { name: label });
  expect(chip.textContent).toBe(label);
  fireEvent.click(chip);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Remove filter" }));
  await waitFor(() => expect(requests.at(-1)).toEqual({ definition: allItems }));
  expect(history.location.href).toBe("/items");
  expect(screen.queryByRole("button", { name: label })).toBeNull();
});

test("the phone edits the waiting condition in a prefilled sheet", async () => {
  width = 390;
  const hash = encodeItemFilters({ ...allItems, where: { field: "waiting", op: "isNot" } });
  mount(`/items#${hash}`);
  const label = "Agent waiting is no";
  fireEvent.click(await screen.findByRole("button", { name: label }));
  const sheet = await screen.findByRole("dialog", { name: label });
  expect(within(sheet).getByRole<HTMLInputElement>("radio", { name: "No" }).checked).toBe(true);
  fireEvent.click(within(sheet).getByRole("radio", { name: "Yes" }));
  fireEvent.click(within(sheet).getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(requests.at(-1)?.definition.where).toEqual({ field: "waiting", op: "is" }));
  fireEvent.click(button("Remove Agent waiting is yes filter"));
  await waitFor(() => expect(requests.at(-1)).toEqual({ definition: allItems }));
});

test("Add filter lists the fields in picker order", async () => {
  mount("/items");
  await findRow(1);
  fireEvent.keyDown(button("Add filter"), { key: "ArrowDown" });
  expect((await screen.findAllByRole("menuitem")).map((item) => item.textContent)).toEqual([
    "Kind",
    "Tag",
    "Group",
    "Machine",
    "Project",
    "Text matches",
    "State",
    "Agent waiting",
    "Snoozed",
    "Pinned",
    "Branch",
    "Repository",
    "Updated",
    "Created",
  ]);
});

test.each([
  ["Snoozed", "No", "Snoozed is no", { field: "snoozed", op: "isNot" }],
  ["Pinned", "Yes", "Pinned is yes", { field: "pinned", op: "is" }],
  ["State", "Approved", "State is Approved", { field: "state", op: "is", values: ["approved"] }],
  ["Branch", "main", "Branch is main", { field: "branch", op: "is", values: ["main"] }],
  [
    "Repository",
    repositoryLabel,
    `Repository is ${repositoryLabel}`,
    { field: "repository", op: "is", values: [repository.id] },
  ],
] as const)("adding %s sends its condition and reopens its selected value", async (field, choice, label, where) => {
  mount("/items");
  await findRow(1);
  fireEvent.keyDown(button("Add filter"), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitem", { name: field }));
  fireEvent.click(await screen.findByRole("button", { name: choice }));
  await waitFor(() => expect(requests.at(-1)?.definition).toEqual({ ...allItems, version: 2, where }));
  fireEvent.click(await screen.findByRole("button", { name: label }));
  const role = field === "Branch" ? "checkbox" : "values" in where ? "menuitemcheckbox" : "menuitemradio";
  const reopened = await screen.findByRole(role, { name: choice });
  expect(role === "checkbox" ? (reopened as HTMLInputElement).checked : reopened.getAttribute("aria-checked")).toBe(
    role === "checkbox" ? true : "true",
  );
  if (field === "Pinned") {
    fireEvent.click(screen.getByRole(role, { name: "No" }));
    await waitFor(() => expect(requests.at(-1)?.definition.where).toEqual({ field: "pinned", op: "isNot" }));
  }
});

describe.each([
  { field: "branch", label: "Branch", plural: "branches", local: "main", maxChars: LIMITS.pathChars },
  { field: "project", label: "Project", plural: "projects", local: "Parcel", maxChars: LIMITS.titleChars },
] as const)("$label picker", ({ field, label, plural, local, maxChars }) => {
  const path = `/api/v1/items/${plural}`;

  test("typing finds and applies a name outside the page choices", async () => {
    const found = "alpha-01";
    mount("/items");
    await findRow(1);
    fireEvent.keyDown(button("Add filter"), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitem", { name: label }));
    const input = await screen.findByRole("searchbox", { name: `Find a ${field}` });
    expect(button(local)).toBeTruthy();
    expect(screen.queryByRole("button", { name: found })).toBeNull();
    expect(fetchMock.mock.calls.some(([url]) => url === path)).toBe(false);
    fetchMock.mockResolvedValueOnce(Response.json({ [plural]: [found] }));
    fireEvent.change(input, { target: { value: "  PhA  " } });
    const match = await screen.findByRole("button", { name: found });
    expect(sent("POST", path)).toEqual({ q: "  PhA  " });
    expect(screen.queryByRole("button", { name: local })).toBeNull();
    fireEvent.click(match);
    await waitFor(() => expect(requests.at(-1)?.definition.where).toEqual({ field, op: "is", values: [found] }));
  });

  test("a Turkish locale keeps the server's case-insensitive match visible and selectable", async () => {
    const term = "Iris";
    const found = "irIs-notes";
    mount("/items");
    await findRow(1);
    fireEvent.keyDown(button("Add filter"), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitem", { name: label }));
    const input = await screen.findByRole("searchbox", { name: `Find a ${field}` });

    const original = String.prototype.toLocaleLowerCase;
    const locale = vi.spyOn(String.prototype, "toLocaleLowerCase").mockImplementation(function (this: string) {
      return original.call(this, "tr");
    });
    onTestFinished(() => locale.mockRestore());
    fetchMock.mockResolvedValueOnce(Response.json({ [plural]: [found] }));
    fireEvent.change(input, { target: { value: term } });
    fireEvent.click(await screen.findByRole("button", { name: found }));
    expect(sent("POST", path)).toEqual({ q: term });
    await waitFor(() => expect(requests.at(-1)?.definition.where).toEqual({ field, op: "is", values: [found] }));
  });

  test("a Turkish locale keeps a matching page name visible after an empty server search", async () => {
    const name = "Iris";
    const term = "ıri";
    if (field === "branch") branches.push(name);
    else projects.push(name);
    mount("/items");
    await findRow(1);
    fireEvent.keyDown(button("Add filter"), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitem", { name: label }));
    const input = await screen.findByRole("searchbox", { name: `Find a ${field}` });
    expect(button(name)).toBeTruthy();

    const original = String.prototype.toLocaleLowerCase;
    const locale = vi.spyOn(String.prototype, "toLocaleLowerCase").mockImplementation(function (this: string) {
      return original.call(this, "tr");
    });
    onTestFinished(() => locale.mockRestore());
    fetchMock.mockResolvedValueOnce(Response.json({ [plural]: [] }));
    fireEvent.change(input, { target: { value: term } });
    await waitFor(() => expect(sent("POST", path)).toEqual({ q: term }));
    await waitFor(() => expect(screen.queryByText(`Loading ${plural}…`)).toBeNull());
    expect(button(name)).toBeTruthy();
  });

  test("only the Project picker searches for a whitespace-only term", async () => {
    const q = "\u00a0";
    mount("/items");
    await findRow(1);
    fireEvent.keyDown(button("Add filter"), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitem", { name: label }));
    const input = await screen.findByRole("searchbox", { name: `Find a ${field}` });
    fetchMock.mockResolvedValueOnce(Response.json({ [plural]: [q] }));
    fireEvent.change(input, { target: { value: q } });
    if (field === "project") await waitFor(() => expect(sent("POST", path)).toEqual({ q }));
    else expect(fetchMock.mock.calls.some(([url]) => url === path)).toBe(false);
  });

  test("the picker filters locally without a request or error for an over-length term", async () => {
    mount("/items");
    await findRow(1);
    fireEvent.keyDown(button("Add filter"), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitem", { name: label }));
    const input = await screen.findByRole("searchbox", { name: `Find a ${field}` });
    fireEvent.change(input, { target: { value: local.slice(0, 3).padEnd(maxChars + 1) } });
    expect(button(local)).toBeTruthy();
    expect(fetchMock.mock.calls.some(([url]) => url === path)).toBe(false);
    expect(screen.queryByText(`Could not search all ${plural}.`)).toBeNull();
  });

  test("the picker shows a loading line while the search is pending", async () => {
    mount("/items");
    await findRow(1);
    fireEvent.keyDown(button("Add filter"), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitem", { name: label }));
    const input = await screen.findByRole("searchbox", { name: `Find a ${field}` });
    let finish: (response: Response) => void = () => {};
    fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => (finish = resolve)));
    fireEvent.change(input, { target: { value: "a" } });
    expect((await screen.findByText(`Loading ${plural}…`)).getAttribute("role")).toBe("status");
    expect(button(local)).toBeTruthy();
    finish(Response.json({ [plural]: ["alpha-03"] }));
    await screen.findByRole("button", { name: "alpha-03" });
    expect(screen.queryByText(`Loading ${plural}…`)).toBeNull();
  });

  test("a desktop chip opens the anchored search panel and adds an older name", async () => {
    const found = "older-07";
    mount("/items");
    await findRow(1);
    fireEvent.keyDown(button("Add filter"), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitem", { name: label }));
    fireEvent.click(await screen.findByRole("button", { name: local }));
    const chip = await screen.findByRole("button", { name: `${label} is ${local}` });
    expect(chip.getAttribute("aria-haspopup")).toBe("dialog");
    fireEvent.click(chip);
    const input = await screen.findByRole("searchbox", { name: `Find a ${field}` });
    expect(input.closest("form")).toBeTruthy();
    fetchMock.mockResolvedValueOnce(Response.json({ [plural]: [found] }));
    fireEvent.change(input, { target: { value: "older" } });
    fireEvent.click(await screen.findByRole("checkbox", { name: found }));
    fireEvent.click(button("Apply"));
    await waitFor(() => expect(requests.at(-1)?.definition.where).toEqual({ field, op: "is", values: [local, found] }));
  });

  test("the picker keeps local matches when search fails", async () => {
    mount("/items");
    await findRow(1);
    fireEvent.keyDown(button("Add filter"), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitem", { name: label }));
    const input = await screen.findByRole("searchbox", { name: `Find a ${field}` });
    fetchMock.mockResolvedValueOnce(Response.error());
    fireEvent.change(input, { target: { value: "a" } });
    await screen.findByText(`Could not search all ${plural}.`);
    expect(button(local)).toBeTruthy();
    fetchMock.mockResolvedValueOnce(Response.json({ [plural]: [local, "harbor-rain"] }));
    fireEvent.click(button("Retry"));
    await screen.findByRole("button", { name: "harbor-rain" });
    expect(screen.getAllByRole("button", { name: local })).toHaveLength(1);
    expect(screen.queryByText(`Could not search all ${plural}.`)).toBeNull();
    expect(fetchMock.mock.calls.filter(([url]) => url === path)).toHaveLength(2);
    fetchMock.mockResolvedValueOnce(Response.error());
    fireEvent.change(input, { target: { value: "aj" } });
    await screen.findByText(`Could not search all ${plural}.`);
    fireEvent.change(input, { target: { value: "" } });
    expect(screen.queryByText(`Could not search all ${plural}.`)).toBeNull();
  });
});

test("a saved view names its branch on the chip even when the page omits it", async () => {
  const branch = "feature/alpha-02";
  views.push({
    ...evening,
    definition: { ...allItems, version: 2, where: { field: "branch", op: "is", values: [branch] } },
  });
  mount(eveningUrl);
  await findRow(1);
  expect(button(`Branch is ${branch}`)).toBeTruthy();
});

test("removing the last version 2 chip queries and saves the remaining filters as version 1", async () => {
  views.push({
    ...evening,
    definition: { ...definition, version: 2, where: { all: [definition.where, { field: "pinned", op: "is" }] } },
  });
  mount(eveningUrl);
  fireEvent.click(await screen.findByRole("button", { name: "Remove Pinned is yes filter" }));
  await waitFor(() => expect(requests.at(-1)).toEqual({ definition }));
  fireEvent.click(button("Save"));
  await waitFor(() =>
    expect(views.find((view) => view.key === evening.key)).toMatchObject({ definition, revision: 2 }),
  );
});

function expectIsolatedKey(control: HTMLElement, name: string, key: string) {
  const keyElement = within(control).getByText(key, { selector: '[dir="ltr"]' });
  expect(keyElement.parentElement?.querySelector("bdi")?.textContent).toBe(name);
  expect(keyElement.closest("bdi")).toBeNull();
  expect(keyElement.getAttribute("dir")).toBe("ltr");
  expect(keyElement.getAttribute("translate")).toBe("no");
}

test.each([
  ["Branch", "main", "m\u0430in"],
  ["Project", "Parcel", "Par\u200bcel"],
])("the %s picker, chip and chip options announce and show the look-alike's key", async (field, plain, variant) => {
  const names = [plain, variant];
  if (field === "Branch") branches = names;
  else projects = names;
  const key = nameDigest(variant).slice(0, 7);
  const label = `${variant}, key ${key}`;
  mount("/items");
  await findRow(1);
  fireEvent.keyDown(button("Add filter"), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitem", { name: field }));

  expect((await screen.findByRole("button", { name: plain })).textContent).toBe(plain);
  const pick = button(label);
  expectIsolatedKey(pick, variant, key);
  fireEvent.click(pick);
  const chip = await screen.findByRole("button", { name: `${field} is ${label}` });
  expectIsolatedKey(chip, variant, key);
  fireEvent.click(chip);
  const plainOption = await screen.findByRole("checkbox", { name: plain });
  expect(plainOption.closest("label")?.textContent).toBe(plain);
  const option = screen.getByRole("checkbox", { name: label });
  expectIsolatedKey(option.closest("label") ?? option, variant, key);
  fireEvent.click(plainOption);
  fireEvent.click(button("Apply"));
  const both = await screen.findByRole("button", { name: `${field} is ${label} or ${plain}` });
  expectIsolatedKey(both, variant, key);
  expect(both.textContent).toBe(`${field} is ${label} or ${plain}`);
});

test("plain ASCII branch names appear on their own in the picker and chip", async () => {
  branches = ["main", "release"];
  mount("/items");
  await findRow(1);
  fireEvent.keyDown(button("Add filter"), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Branch" }));
  for (const name of branches) expect((await screen.findByRole("button", { name })).textContent).toBe(name);
  fireEvent.click(button("release"));
  expect((await screen.findByRole("button", { name: "Branch is release" })).textContent).toBe("Branch is release");
});

test.each([
  ["Branch", "main", "m\u0430in", "in"],
  ["Branch", "mainline", "m\u0430in", "in"],
  ["Project", "Parcel", "Par\u200bcel", "cel"],
  ["Project", "Cellar", "Par\u200bcel", "cel"],
])("a search-only %s chip keeps its key with %s on the page", async (field, recent, found, term) => {
  if (field === "Branch") branches = [recent];
  else projects = [recent];
  const key = nameDigest(found).slice(0, 7);
  const label = `${found}, key ${key}`;
  mount("/items");
  await findRow(1);
  fireEvent.keyDown(button("Add filter"), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitem", { name: field }));
  const input = await screen.findByRole("searchbox", { name: `Find a ${field.toLowerCase()}` });
  expect(screen.queryByRole("button", { name: label })).toBeNull();
  fetchMock.mockResolvedValueOnce(Response.json(field === "Branch" ? { branches: [found] } : { projects: [found] }));
  fireEvent.change(input, { target: { value: term } });
  const pick = await screen.findByRole("button", { name: label });
  expectIsolatedKey(pick, found, key);
  expect(button(recent).textContent).toBe(recent);
  fireEvent.click(pick);
  expectIsolatedKey(await screen.findByRole("button", { name: `${field} is ${label}` }), found, key);
  await waitFor(() =>
    expect(requests.at(-1)?.definition.where).toEqual({ field: field.toLowerCase(), op: "is", values: [found] }),
  );
});

test("repository picker, chip menu and chip isolate each key from look-alike names and bidi overrides", async () => {
  const choices = [
    { name: "App", key: "abcdef1" },
    { name: "\u0410pp", key: "bcdef12" },
    { name: "App · \u202e1fedcba", key: "cdef123" },
  ];
  repositories = choices.map(({ name, key }) => ({ name, id: key.padEnd(64, "0") }));
  mount("/items");
  await findRow(1);
  fireEvent.keyDown(button("Add filter"), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Repository" }));
  for (const { name, key } of choices) {
    const option = await screen.findByRole("button", { name: `${name}, key ${key}` });
    expectIsolatedKey(option, name, key);
    expect(option.classList.contains("shrink-0")).toBe(true);
    expect(within(option).getByText(name).closest(".wrap-anywhere.whitespace-normal")).toBeTruthy();
  }
  const search = screen.getByRole("searchbox", { name: "Find a repository" });
  fireEvent.change(search, { target: { value: "key" } });
  expect(screen.queryAllByRole("button", { name: /, key / })).toHaveLength(0);
  fireEvent.change(search, { target: { value: "ABCDEF1" } });
  expect(screen.queryByRole("button", { name: "\u0410pp, key bcdef12" })).toBeNull();
  expect(button("App, key abcdef1")).toBeTruthy();
  fireEvent.change(search, { target: { value: "App abcdef1" } });
  fireEvent.click(button("App, key abcdef1"));
  const single = await screen.findByRole("button", { name: "Repository is App, key abcdef1" });
  expectIsolatedKey(single, "App", "abcdef1");
  fireEvent.click(single);
  for (const { name, key } of choices) {
    expectIsolatedKey(await screen.findByRole("menuitemcheckbox", { name: `${name}, key ${key}` }), name, key);
  }
  fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "\u0410pp, key bcdef12" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Repository is App, key abcdef1 or \u0410pp, key bcdef12" }),
  );
  fireEvent.click(await screen.findByRole("menuitemcheckbox", { name: "App · \u202e1fedcba, key cdef123" }));
  const values = choices.map(({ name, key }) => `${name}, key ${key}`).join(" or ");
  const chip = await screen.findByRole("button", { name: `Repository is ${values}` });
  for (const { name, key } of choices) expectIsolatedKey(chip, name, key);
  expect(chip.textContent).toBe(`Repository is ${values}`);
  expect(button(`Remove repository filter ${values}`)).toBeTruthy();
  expect(requests.at(-1)?.definition.where).toEqual({
    field: "repository",
    op: "is",
    values: repositories.map(({ id }) => id),
  });
});

test("a compound chip wraps both repository keys and a long unbroken branch", async () => {
  const keys = ["b", "c"].map((digit) => "a".repeat(63) + digit);
  repositories = keys.map((id) => ({ id, name: "App" }));
  const branch = "x".repeat(80);
  const hash = encodeItemFilters({
    ...allItems,
    version: 2,
    where: {
      any: [
        { field: "repository", op: "is", values: keys },
        { field: "branch", op: "is", values: [branch] },
      ],
    },
  });
  mount(`/items#${hash}`);
  const names = keys.map((key) => `App, key ${key}`).join(" or ");
  const chip = await screen.findByRole("button", { name: `(Repository is ${names} or Branch is ${branch})` });
  for (const key of keys) expectIsolatedKey(chip, "App", key);
  expect([...chip.classList]).toEqual(expect.arrayContaining(["h-auto", "min-h-7", "py-1"]));
  const branchName = within(chip).getByText(branch, { selector: "bdi" });
  expect([...(branchName.parentElement?.classList ?? [])]).toEqual(
    expect.arrayContaining(["max-w-[13rem]", "whitespace-normal", "wrap-anywhere", "text-left"]),
  );
  expect(chip.querySelector(".truncate, .whitespace-nowrap")).toBeNull();
});

test("a single-repository chip shows its entire 30-digit key", async () => {
  const prefix = "a".repeat(29);
  const key = `${prefix}b`;
  const id = key.padEnd(64, "0");
  repositories = [
    { name: "App", id },
    { name: "Other", id: `${prefix}c`.padEnd(64, "0") },
  ];
  const where = { field: "repository" as const, op: "is" as const, values: [id] };
  mount(`/items#${encodeItemFilters({ ...allItems, version: 2, where })}`);
  const chip = await screen.findByRole("button", { name: `Repository is App, key ${key}` });
  expectIsolatedKey(chip, "App", key);
  expect(chip.querySelector(".truncate")).toBeNull();
});

test.each([390, 1280])("colliding live and removed repository keys in chips and pickers at %i px", async (viewport) => {
  width = viewport;
  const name = "a removed repository";
  const liveKey = "deadbee0";
  const keys = [liveKey, "deadbee1", "deadbee23456a", "deadbee23456b"];
  const values = keys.map((key) => key.padEnd(64, "0"));
  repositories = [{ name, id: liveKey.padEnd(64, "0") }];
  const where = { field: "repository" as const, op: "is" as const, values };
  mount(`/items#${encodeItemFilters({ ...allItems, version: 2, where })}`);
  await findRow(1);
  const names = keys.map((key) => `${name}, key ${key}`).join(" or ");
  const title = `Repository is ${names}`;
  const chip = button(title);
  for (const key of keys) expectIsolatedKey(chip, name, key);
  expect(button(`Remove repository filter ${names}`)).toBeTruthy();
  fireEvent.click(chip);
  if (viewport === 390) {
    const sheet = within(await screen.findByRole("dialog", { name: title }));
    for (const key of keys) {
      const checkbox = sheet.getByRole("checkbox", { name: `${name}, key ${key}` });
      const label = checkbox.closest("label");
      expect(label).toBeTruthy();
      if (label) expectIsolatedKey(label, name, key);
    }
    fireEvent.click(sheet.getByRole("button", { name: "Close" }));
  } else {
    const menu = await screen.findByRole("menu", { name: title });
    for (const key of keys) {
      expectIsolatedKey(within(menu).getByRole("menuitemcheckbox", { name: `${name}, key ${key}` }), name, key);
    }
    fireEvent.keyDown(menu, { key: "Escape" });
  }
  fireEvent.keyDown(button("Add filter"), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Repository" }));
  const picker = within(await screen.findByRole("form", { name: "Choose a repository" }));
  expect(picker.getAllByRole("button").map((entry) => entry.textContent)).toEqual([`${name}, key deadbee0`, "Cancel"]);
});

test("a checked repository keeps its unique key when it disappears from the open phone editor", async () => {
  width = 390;
  const live = { name: "App", id: "abcdef10".padEnd(64, "0") };
  const picked = { name: "Other", id: "abcdef11".padEnd(64, "0") };
  repositories = [live, picked];
  const where = { field: "repository" as const, op: "is" as const, values: [live.id] };
  mount(`/items#${encodeItemFilters({ ...allItems, version: 2, where })}`);
  const title = "Repository is App, key abcdef10";
  fireEvent.click(await screen.findByRole("button", { name: title }));
  const sheet = within(await screen.findByRole("dialog", { name: title }));
  fireEvent.click(sheet.getByRole("checkbox", { name: "Other, key abcdef11" }));
  repositories = [live];
  await act(() => client.invalidateQueries({ queryKey: ["items"] }));
  const removed = await sheet.findByRole<HTMLInputElement>("checkbox", { name: "a removed repository, key abcdef11" });
  expect(removed.checked).toBe(true);
  expect(sheet.getByRole<HTMLInputElement>("checkbox", { name: "App, key abcdef10" }).checked).toBe(true);
  fireEvent.click(sheet.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(requests.at(-1)?.definition.where).toEqual({ ...where, values: [live.id, picked.id] }));
});

test("a rolling window opens with seven days and edits its operator and bounds", async () => {
  mount("/items");
  await findRow(1);
  fireEvent.keyDown(button("Add filter"), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Updated" }));
  expect((await screen.findByRole<HTMLInputElement>("spinbutton", { name: "Days" })).value).toBe("7");
  fireEvent.click(button("Add"));
  await waitFor(() => expect(requests.at(-1)?.definition.where).toEqual({ field: "updated", op: "inLast", days: 7 }));
  fireEvent.click(button("Updated in the last 7 days"));
  const days = await screen.findByRole<HTMLInputElement>("spinbutton", { name: "Days" });
  expect(days.value).toBe("7");
  fireEvent.click(screen.getByRole("radio", { name: "Not in the last" }));
  for (const value of ["", "0", "1.5", "3651"]) {
    fireEvent.change(days, { target: { value } });
    expect(button("Apply").hasAttribute("disabled")).toBe(true);
  }
  fireEvent.change(days, { target: { value: "1" } });
  fireEvent.click(button("Apply"));
  await screen.findByRole("button", { name: "Remove Updated not in the last 1 day filter" });
});

test("a date-only Created filter uses local midnight and prefills the phone editor", async () => {
  width = 390;
  mount("/items");
  await findRow(1);
  fireEvent.keyDown(button("Add filter"), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Created" }));
  fireEvent.click(await screen.findByRole("radio", { name: "Before" }));
  expect(button("Add").hasAttribute("disabled")).toBe(true);
  fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2026-03-19" } });
  fireEvent.click(button("Add"));
  const midnight = new Date(2026, 2, 19);
  await waitFor(() =>
    expect(requests.at(-1)?.definition.where).toEqual({
      field: "created",
      op: "before",
      at: midnight.toISOString(),
    }),
  );
  fireEvent.click(button(`Created before ${midnight.toLocaleDateString()}`));
  expect((await screen.findByLabelText<HTMLInputElement>("Date")).value).toBe("2026-03-19");
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "Before" }).checked).toBe(true);
  expect(screen.getByLabelText<HTMLInputElement>("Time (optional)").value).toBe("");
  fireEvent.click(screen.getByRole("radio", { name: "After" }));
  fireEvent.change(screen.getByLabelText("Time (optional)"), { target: { value: "09:45" } });
  fireEvent.click(button("Apply"));
  const time = new Date(2026, 2, 19, 9, 45);
  await waitFor(() =>
    expect(requests.at(-1)?.definition.where).toEqual({
      field: "created",
      op: "after",
      at: time.toISOString(),
    }),
  );
  fireEvent.click(
    button(`Created after ${time.toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" })}`),
  );
  expect((await screen.findByLabelText<HTMLInputElement>("Time (optional)")).value).toBe("09:45");
});

test("reopening Created before on desktop focuses Date and lets Tab reach Time and Apply", async () => {
  const midnight = new Date(2026, 2, 19);
  const where = { field: "created", op: "before", at: midnight.toISOString() } as const;
  mount(`/items#${encodeItemFilters({ ...allItems, version: 2, where })}`);
  fireEvent.click(await screen.findByRole("button", { name: `Created before ${midnight.toLocaleDateString()}` }));
  const form = await screen.findByRole("form");
  const date = within(form).getByLabelText("Date");
  const time = within(form).getByLabelText("Time (optional)");
  const apply = within(form).getByRole("button", { name: "Apply" });
  await waitFor(() => expect(document.activeElement).toBe(date));
  // happy-dom leaves native Tab traversal to the browser. Check the focusable controls in DOM order
  // and dispatch Tab at each one to catch a surrounding menu consuming it.
  const controls = [...form.querySelectorAll<HTMLElement>("input:not([disabled]), button:not([disabled])")].filter(
    (control) => !control.hasAttribute("tabindex") || control.tabIndex >= 0,
  );
  const fromDate = controls.slice(controls.indexOf(date));
  expect(fromDate[1]).toBe(time);
  expect(fromDate.at(-1)).toBe(apply);
  for (const control of fromDate.slice(0, -1)) expect(fireEvent.keyDown(control, { key: "Tab" })).toBe(true);
});

test("a missing date and a nonexistent local time mark their respective fields", async () => {
  vi.stubEnv("TZ", "America/New_York");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  mount("/items");
  await findRow(1);
  fireEvent.keyDown(button("Add filter"), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Created" }));
  fireEvent.click(await screen.findByRole("radio", { name: "Before" }));
  const date = screen.getByLabelText("Date");
  const time = screen.getByLabelText("Time (optional)");
  fireEvent.change(time, { target: { value: "02:30" } });
  expect(date.getAttribute("aria-describedby")).toBe(screen.getByText("Pick a date.").id);
  fireEvent.change(date, { target: { value: "2026-03-08" } });
  expect(date.hasAttribute("aria-invalid")).toBe(false);
  expect(time.getAttribute("aria-describedby")).toBe(screen.getByText("This time does not exist on that date.").id);
  expect(button("Add").hasAttribute("disabled")).toBe(true);
  fireEvent.change(time, { target: { value: "03:30" } });
  expect(time.hasAttribute("aria-invalid")).toBe(false);
  expect(button("Add").hasAttribute("disabled")).toBe(false);

  // Apia skipped this entire date when it moved across the date line.
  vi.stubEnv("TZ", "Pacific/Apia");
  fireEvent.change(time, { target: { value: "" } });
  fireEvent.change(date, { target: { value: "2011-12-30" } });
  expect(date.getAttribute("aria-invalid")).toBe("true");
  expect(date.getAttribute("aria-describedby")).toBe(
    screen.getByText("This date does not exist in your time zone.").id,
  );
  expect(time.hasAttribute("aria-invalid")).toBe(false);
  expect(button("Add").hasAttribute("disabled")).toBe(true);
});

test("a tag view keeps a snoozed row's badge", async () => {
  items = [{ ...row(1), snoozed: true, list: "snoozed" }];
  mount();
  const item = within(await findRow(1));
  expect(item.getByText("Snoozed")).toBeTruthy();
  expect(item.getByText("until it changes")).toBeTruthy();
});

test("add at the menu, change the operator and move focus after removing chips", async () => {
  const { history } = mount();
  await findRow(1);
  fireEvent.keyDown(button("Add filter"), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Kind" }));
  fireEvent.click(await screen.findByRole("button", { name: "Pub" }));
  const kind = { field: "kind", op: "is", values: ["publish"] };
  await waitFor(() => expect(requests.at(-1)?.definition.where).toEqual({ all: [definition.where, kind] }));
  fireEvent.click(button("Tag is evening"));
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "is not" }));
  await waitFor(() =>
    expect(requests.at(-1)?.definition.where).toEqual({ all: [{ ...definition.where, op: "isNot" }, kind] }),
  );
  fireEvent.click(button("Remove tag filter evening"));
  await waitFor(() => expect(document.activeElement).toBe(button("Kind is Pub")));
  fireEvent.click(button("Remove kind filter Pub"));
  await waitFor(() => expect(document.activeElement).toBe(button("Add filter")));
  expect(history.location.href).toBe("/items");
  expect(history.length).toBe(1);
});

test("Tag picker uses names, and phone edits are applied together", async () => {
  width = 390;
  mount("/items");
  await findRow(1);
  fireEvent.keyDown(button("Add filter"), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Tag" }));
  expect(await screen.findByRole("heading", { name: "Choose a tag" })).toBeTruthy();
  fireEvent.change(screen.getByRole("searchbox", { name: "Find a tag" }), { target: { value: "eve" } });
  expect(screen.queryByRole("button", { name: "weekend" })).toBeNull();
  const choice = button("evening");
  expect(choice.querySelector("bdi")?.textContent).toBe("evening");
  fireEvent.click(choice);
  await waitFor(() => expect(requests.at(-1)).toEqual({ definition }));
  fireEvent.click(button("Tag is evening"));
  const sheet = await screen.findByRole("dialog", { name: "Tag is evening" });
  expect(within(sheet).getByRole("heading").querySelector("bdi")?.textContent).toBe("evening");
  expect(within(sheet).getByText("Choose a tag")).toBeTruthy();
  const checkbox = within(sheet).getByRole("checkbox", { name: "weekend" });
  expect(checkbox.closest("label")?.querySelector("bdi")?.textContent).toBe("weekend");
  fireEvent.click(checkbox);
  expect(requests.at(-1)).toEqual({ definition });
  fireEvent.click(button("Apply"));
  expect(await screen.findByRole("button", { name: "Tag is evening or weekend" })).toBeTruthy();
  fireEvent.click(button("Sort and limit…"));
  fireEvent.click(await screen.findByRole("radio", { name: "Recently created" }));
  fireEvent.change(screen.getByRole("spinbutton", { name: "Maximum items" }), { target: { value: "20" } });
  fireEvent.click(button("Apply"));
  await screen.findByText("Recently created · At most 20 items");
  expect(requests.at(-1)?.definition).toMatchObject({ sort: "created", limit: 20 });
});

test("Space during chip menu typeahead leaves the filter unchanged", async () => {
  const { history } = mount();
  await findRow(1);
  fireEvent.click(button("Tag is evening"));
  const menu = within(await screen.findByRole("menu", { name: "Tag is evening" }));
  const weekend = menu.getByRole("menuitemcheckbox", { name: "weekend" });
  fireEvent.keyDown(menu.getByRole("menuitemradio", { name: "is" }), { key: "w" });
  await waitFor(() => expect(document.activeElement).toBe(weekend));
  fireEvent.keyDown(weekend, { key: " ", code: "Space" });
  fireEvent.keyUp(weekend, { key: " ", code: "Space" });
  expect(screen.getByRole("menuitemcheckbox", { name: "weekend" }).getAttribute("aria-checked")).toBe("false");
  expect(history.location.href).toBe(url);
  for (const entry of menu.getAllByRole("menuitemcheckbox")) expect(entry.tagName).toBe("DIV");
});

test("the chip and its menu isolate tag names from the operator and conjunction", async () => {
  const name = "late\u202eevening";
  tags = [{ ...tag, name }, weekend];
  const where = { ...definition.where, op: "isNot" as const, values: [tag.id, weekend.id] };
  mount(`/items#${encodeItemFilters({ ...allItems, where })}`);
  const chip = await screen.findByRole("button", { name: `Tag is not ${name} or weekend` });
  const value = within(chip).getByText(name, { selector: "bdi" });
  expect(value.classList.contains("truncate")).toBe(true);
  expect(value.parentElement?.classList.contains("truncate")).toBe(true);
  expect(value.previousSibling?.textContent).toBe("Tag is not ");
  expect(value.nextSibling?.textContent).toBe(" or ");
  expect(value.nextElementSibling?.tagName).toBe("BDI");
  expect(value.nextElementSibling?.textContent).toBe("weekend");
  fireEvent.click(chip);
  const choice = await screen.findByRole("menuitemcheckbox", { name });
  expect(choice.querySelector("bdi")?.textContent).toBe(name);
  fireEvent.click(choice);
  expect(await screen.findByRole("button", { name: "Tag is not weekend" })).toBeTruthy();
});

test("Text matches is an editable filter and Escape returns to its chip", async () => {
  mount("/items");
  await findRow(1);
  fireEvent.keyDown(button("Add filter"), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Text matches" }));
  const field = await screen.findByRole("textbox", { name: "Text matches" });
  await waitFor(() => expect(document.activeElement).toBe(field));
  fireEvent.change(field, { target: { value: "parcel" } });
  fireEvent.click(button("Add"));
  await waitFor(() =>
    expect(requests.at(-1)).toEqual({
      definition: { ...allItems, where: { field: "text", op: "matches", value: "parcel" } },
    }),
  );
  const chip = button("Text matches parcel");
  fireEvent.click(chip);
  fireEvent.keyDown(await screen.findByRole("textbox", { name: "Text matches" }), { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(chip));
});

test.each([
  "/items#filters=!",
  "/items#other",
  `/items#${encodeItemFilters(definition)}&other=1`,
  `/items?search=${"1".repeat(201)}`,
  "/items?search=one+two+three+four+five+six+seven+eight+nine",
  "/items?search=%5B382%5D",
  "/items?search=null",
])("rejects %s before querying", async (path) => {
  const { history } = mount(path);
  await screen.findByText("This filter link cannot be opened.");
  expect(requests).toEqual([]);
  fireEvent.click(screen.getByRole("link", { name: "Open all items" }));
  await findRow(1);
  expect(history.location.href).toBe("/items");
  expect(requests).toEqual([{ definition: allItems }]);
});

test.each([400, 404, 500])("handles query response %i", async (error) => {
  status = error;
  mount();
  await screen.findByText(
    error === 400
      ? "This filter link cannot be opened."
      : error === 404
        ? "No items match these filters."
        : "Could not load items.",
  );
  if (error === 404) {
    await waitFor(() => expect(requests).toEqual([{ definition }, candidatesRequest]));
    fireEvent.keyDown(button("Add filter"), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Branch" }));
    expect(await screen.findByRole("button", { name: "main" })).toBeTruthy();
  } else expect(requests).toEqual([{ definition }]);
  if (error === 500) {
    status = 200;
    fireEvent.click(button("Retry"));
    await findRow(1);
    expect(requests).toEqual([{ definition }, { definition }]);
  }
});

test("a tag assignment event and a stream reopen refresh the filtered rows", async () => {
  mount();
  await findRow(2);
  items = [row(3)];
  act(() => Events.opened.at(-1)?.emit("tags", { reviewId: id(2) }));
  await findRow(3);
  expect(screen.queryByRole("link", { name: /Parcel note 2/ })).toBeNull();
  items = [row(4)];
  act(() => Events.opened.at(-1)?.open());
  await findRow(4);
  expect(requests).toEqual([{ definition }, { definition }, { definition }]);
});

test("a wake scheduled against the server clock refreshes the open list", async () => {
  nextChangeAt = new Date(Date.parse(time) + 60).toISOString();
  mount();
  await findRow(2);
  items = [row(3)];
  nextChangeAt = null;
  await findRow(3);
  expect(requests).toEqual([{ definition }, { definition }]);
});

async function mountBeforeWake(path = url) {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["Date", "setTimeout", "clearTimeout"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  nextChangeAt = new Date(Date.parse(time) + 60_000).toISOString();
  mount(path);
  await findRow(2);
  nextChangeAt = null;
}

test("returning to Items after a hidden snooze deadline refreshes its rows", async () => {
  const where = { all: [definition.where, { field: "snoozed", op: "isNot" } as const] };
  const awake = { ...allItems, version: 2 as const, where };
  await mountBeforeWake(`/items#${encodeItemFilters(awake)}`);
  const visibility = vi.spyOn(document, "visibilityState", "get");
  try {
    visibility.mockReturnValue("hidden");
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    items = [row(3)];
    vi.setSystemTime(Date.now() + 61_000);
    visibility.mockReturnValue("visible");
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    await findRow(3);
    expect(requests).toEqual([{ definition: awake }, { definition: awake }]);
  } finally {
    visibility.mockRestore();
  }
});

function holdNextResponse() {
  const base = fetchMock.getMockImplementation();
  if (!base) throw new Error("Missing fetch");
  const held = Promise.withResolvers<void>();
  fetchMock.mockImplementationOnce(async (input, init) => {
    const response = await base(input, init);
    await held.promise;
    return response;
  });
  return held.resolve;
}

test("the inbox rail and open sheet read the same saved list once on window focus", async () => {
  width = 900;
  views.push(evening);
  localStorage.setItem("recense:inbox-view", evening.key);
  mount(`/r/${id(8)}`);
  await findRow(1);
  fireEvent.click(button("Show inbox"));
  const sheet = within(await screen.findByRole("dialog", { name: "Inbox" }));
  await sheet.findByRole("link", { name: /Parcel note 1/ });
  await waitFor(() => expect(client.isFetching()).toBe(0));
  const before = requests.length;
  items = [row(5)];
  act(() => window.dispatchEvent(new Event("focus")));
  await sheet.findByRole("link", { name: /Parcel note 5/ });
  expect(requests.slice(before)).toEqual([{ definition }]);
});

test.each(["wake", "focus"])(
  "a saved inbox %s during Load more reads both pages again after the append",
  async (trigger) => {
    views.push(evening);
    localStorage.setItem("recense:inbox-view", evening.key);
    await mountBeforeWake("/");
    const release = holdNextResponse();
    fireEvent.click(button("Load more"));
    await waitFor(() => expect(requests.at(-1)).toEqual({ definition, cursor }));
    items = [...items, row(5)];
    if (trigger === "wake") await act(() => vi.advanceTimersByTimeAsync(61_000));
    else act(() => window.dispatchEvent(new Event("focus")));
    expect(requests).toEqual([{ definition }, { definition, cursor }]);
    release();
    await findRow(5);
    expect(requests).toEqual([{ definition }, { definition, cursor }, { definition }, { definition, cursor }]);
    expect([...document.querySelectorAll<HTMLElement>("[data-inbox-row]")].map((el) => el.dataset.inboxRow)).toEqual(
      [1, 2, 3, 4, 5].map(id),
    );
  },
);

test.each(["wake", "focus"])("%s during Load more refreshes both pages from the first page", async (trigger) => {
  await mountBeforeWake();
  const release = holdNextResponse();
  fireEvent.click(button("Load more"));
  items = [row(5), row(6), row(7)];
  if (trigger === "wake") await act(() => vi.advanceTimersByTimeAsync(61_000));
  else act(() => window.dispatchEvent(new Event("focus")));
  expect(requests).toEqual([{ definition }, { definition, cursor }]);

  release();
  await findRow(7);
  expect(requests).toEqual([
    { definition },
    { definition, cursor },
    { definition },
    { definition, cursor: cursorFor(id(6)) },
  ]);
  expect(screen.queryByRole("link", { name: /Parcel note [1-4]/ })).toBeNull();
  expect(screen.getByText("3 items")).toBeTruthy();
});

test("the rail and sheet waking during a refetch read page one once more after it settles", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  vi.setSystemTime(time);
  nextChangeAt = new Date(Date.parse(time) + 60_000).toISOString();
  width = 900;
  views.push(evening);
  localStorage.setItem("recense:inbox-view", evening.key);
  mount(`/r/${id(8)}`);
  await findRow(2);
  fireEvent.click(button("Show inbox"));
  const sheet = within(await screen.findByRole("dialog", { name: "Inbox" }));
  const loadMore = await sheet.findByRole<HTMLButtonElement>("button", { name: "Load more" });
  await waitFor(() => expect(loadMore.disabled).toBe(false));
  fireEvent.click(loadMore);
  await sheet.findByRole("link", { name: /Parcel note 4/ });

  const before = requests.length;
  const refresh = client.refetchQueries({ queryKey: itemsQuery(definition).queryKey, exact: true });
  // Page one has the original deadline. Hold page two so the refetch commits after both timers wake.
  const release = holdNextResponse();
  await waitFor(() => expect(requests.slice(before)).toEqual([{ definition }, { definition, cursor }]));
  using followUp = vi.spyOn(client, "refetchQueries");
  vi.setSystemTime(Date.parse(time) + 61_000);
  items = [row(5)];
  nextChangeAt = null;
  act(() => window.dispatchEvent(new Event("pageshow")));
  expect(followUp).not.toHaveBeenCalled();
  release();
  await act(() => refresh);
  await sheet.findByRole("link", { name: /Parcel note 5/ });
  expect(sheet.queryByRole("link", { name: /Parcel note [1-4]/ })).toBeNull();
  expect(followUp).toHaveBeenCalledOnce();
  expect(requests.slice(before)).toEqual([{ definition }, { definition, cursor }, { definition }]);
});

test.each([200, 500])("focus reads once after an in-flight first-page refresh settles with %i", async (code) => {
  mount();
  await findRow(2);
  status = code;
  const release = holdNextResponse();
  const refresh = client.refetchQueries({ queryKey: itemsQuery(definition).queryKey, exact: true });
  items = [row(5)];
  status = 200;
  const clock = vi.spyOn(performance, "now").mockReturnValue(0);
  try {
    act(() => window.dispatchEvent(new Event("focus")));
    clock.mockReturnValue(1001);
    act(() => window.dispatchEvent(new Event("focus")));
    expect(requests).toEqual([{ definition }, { definition }]);
  } finally {
    clock.mockRestore();
    release();
  }
  await act(() => refresh);
  await findRow(5);
  expect(screen.queryByRole("link", { name: /Parcel note 2/ })).toBeNull();
  expect(requests).toEqual([{ definition }, { definition }, { definition }]);
});

test("a tag deletion drops the rows of a negated filter", async () => {
  const where = { ...definition.where, op: "isNot" as const };
  mount(`/items#${encodeItemFilters({ ...allItems, where })}`);
  await findRow(1);
  status = 404;
  deleted = true;
  act(() => Events.opened.at(-1)?.emit("tags", {}));
  await screen.findByText("No items match these filters.");
  expect(button("Tag is not Deleted tag")).toBeTruthy();
  expect(screen.queryByRole("listitem")).toBeNull();
  await waitFor(() => expect(requests.at(-1)).toEqual(candidatesRequest));
  expect(requests[0]?.definition.where).toEqual(where);
});

test("a refresh after a tag deletion keeps candidate names and choices", async () => {
  const where = {
    all: [
      definition.where,
      { field: "machine" as const, op: "is" as const, values: [origin.id] },
      { field: "repository" as const, op: "is" as const, values: [repository.id] },
    ],
  };
  mount(`/items#${encodeItemFilters({ ...allItems, version: 2, where })}`);
  await findRow(1);
  expect(button("Machine is Workshop")).toBeTruthy();
  expect(button("Tag is evening")).toBeTruthy();
  deleted = true;
  status = 404;
  act(() => Events.opened.at(-1)?.emit("tags", {}));
  await screen.findByText("No items match these filters.");
  expect(button("Tag is Deleted tag")).toBeTruthy();
  expect(button("Machine is Workshop")).toBeTruthy();
  expect(button(`Repository is ${repositoryLabel}`)).toBeTruthy();
  for (const [field, choice] of [
    ["Project", "Parcel"],
    ["Branch", "main"],
  ] as const) {
    fireEvent.keyDown(button("Add filter"), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitem", { name: field }));
    expect(await screen.findByRole("button", { name: choice })).toBeTruthy();
    fireEvent.click(button("Cancel"));
  }
});

test("Shift+F10 can pin a row that only the Items cache holds", async () => {
  mount();
  const row = await findRow(1);
  fireEvent.keyDown(row, { key: "F10", shiftKey: true });
  const menu = await screen.findByRole("menu", { name: "Actions for “Parcel note 1”" });
  expect(within(menu).queryByRole("menuitem", { name: "Move up" })).toBeNull();
  fireEvent.click(within(menu).getByRole("menuitem", { name: "Pin" }));
  await screen.findByRole("img", { name: "Pinned" });
  expect(
    fetchMock.mock.calls.some(
      ([path, init]) => path === `/api/v1/reviews/${id(1)}/pin` && init?.body === '{"pinned":true}',
    ),
  ).toBe(true);
});

test.each([1280, 768, 390])("at %i px review tabs keep the return URL and restore the opened row", async (pixels) => {
  width = pixels;
  const path = url.replace("/items#", "/items?search=Parcel#");
  const { history } = mount(path);
  await findRow(1);
  fireEvent.click(button("Load more"));
  const fourth = await findRow(4);
  screen.getByRole("main").scrollTop = 320;
  fireEvent.click(fourth);
  await screen.findByRole("heading", { name: "Parcel note 4", level: 1 });
  expect(history.location.state.itemsOrigin).toBe(path);
  const backLabel = pixels === 390 ? "Items" : "Back to items";
  expect(screen.getByRole("link", { name: backLabel }).getAttribute("href")).toBe(path);
  const comments = await screen.findByRole(pixels === 390 ? "link" : "tab", { name: "Comments" });
  fireEvent.click(comments);
  await waitFor(() => expect(history.location.search).toContain("tab=comments"));
  expect(history.location.state.itemsOrigin).toBe(path);
  fireEvent.click(screen.getByRole("link", { name: backLabel }));
  const restored = await findRow(4);
  await waitFor(() => expect(document.activeElement).toBe(restored));
  expect(screen.getByRole("main").scrollTop).toBe(320);
  expect(history.location.href).toBe(path);
});

test("the return address survives a reload of the review history entry", async () => {
  const view = mount();
  fireEvent.click(await findRow(1));
  await screen.findByRole("link", { name: "Back to items" });
  view.unmount();
  client.clear();
  render(<App queryClient={client} history={view.history} />);
  expect((await screen.findByRole("link", { name: "Back to items" })).getAttribute("href")).toBe(url);
});

test("Escape returns focus to the filter opener on desktop and phone", async () => {
  const view = mount();
  await findRow(1);
  const chip = button("Tag is evening");
  fireEvent.click(chip);
  fireEvent.keyDown(await screen.findByRole("menu", { name: "Tag is evening" }), { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(chip));
  view.unmount();
  width = 390;
  mount();
  await findRow(1);
  const opener = button("Tag is evening");
  fireEvent.click(opener);
  fireEvent.keyDown(await screen.findByRole("dialog", { name: "Tag is evening" }), { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(opener));
});

test("browser Back restores the opened row and direct inbox navigation keeps the phone Inbox link", async () => {
  width = 390;
  const view = mount();
  fireEvent.click(await findRow(1));
  await screen.findByRole("link", { name: "Items" });
  act(() => view.history.back());
  const restored = await findRow(1);
  expect(document.activeElement).toBe(restored);
  view.unmount();
  mount("/");
  fireEvent.click(await findRow(8));
  expect((await screen.findByRole("link", { name: "Inbox" })).getAttribute("href")).toBe("/");
});

test("UTF-8 nested filters round-trip and oversized or invalid definitions fail closed", () => {
  const nested = {
    ...allItems,
    where: { not: { any: [{ field: "text" as const, op: "matches" as const, value: "配達 📦" }] } },
  };
  expect(decodeItemFilters(encodeItemFilters(nested))).toEqual({ definition: nested });
  const versionTwoDefaults = { ...allItems, version: 2 as const };
  expect(decodeItemFilters(encodeItemFilters(versionTwoDefaults))).toEqual({ definition: versionTwoDefaults });
  expect(decodeItemFilters(encodeItemFilters(nested, 9))).toEqual({ definition: nested, revision: 9 });
  for (const suffix of ["&", "&revision=0", "&revision=-1", "&revision=1&x", "&revision=9007199254740992"]) {
    expect(decodeItemFilters(encodeItemFilters(nested) + suffix)).toBeNull();
  }
  expect(decodeItemFilters(`filters=${"A".repeat(12_000)}`)).toBeNull();
  expect(decodeItemFilters(`filters=${btoa('{"version":3}')}`)).toBeNull();
});

test.each([
  ["1.00", "1.00"],
  ["382", "382"],
  ["false", "false"],
  ["%221.00%22", "1.00"], // The router quotes numeric text in links the app writes.
  ["%22Parcel%22", '"Parcel"'],
])("the URL search %s queries %s", async (encoded, search) => {
  mount(`/items?search=${encoded}`);
  await findRow(1);
  expect(requests).toEqual([{ definition: allItems, search }]);
  expect(screen.getByRole<HTMLInputElement>("searchbox", { name: "Search items" }).value).toBe(search);
});

test("focus on a still-visible Items window refreshes only the list and throttles a burst", async () => {
  mount();
  await findRow(1);
  const inboxReads = () => fetchMock.mock.calls.filter(([path]) => path === "/api/v1/reviews").length;
  const before = inboxReads();
  const clock = vi.spyOn(performance, "now").mockReturnValue(0);
  try {
    items = [row(3)];
    act(() => window.dispatchEvent(new Event("focus")));
    await findRow(3);
    act(() => window.dispatchEvent(new Event("focus")));
    expect(requests).toEqual([{ definition }, { definition }]);
    clock.mockReturnValue(1001);
    items = [row(4)];
    act(() => window.dispatchEvent(new Event("focus")));
    await findRow(4);
    expect(requests).toHaveLength(3);
    expect(inboxReads()).toBe(before);
  } finally {
    clock.mockRestore();
  }
});

test("returning after garbage collection reloads the remembered pages before restoring the row", async () => {
  // Let the inactive Items query's normal GC callback run while the review is open.
  const schedule = globalThis.setTimeout;
  const timer = vi
    .spyOn(globalThis, "setTimeout")
    .mockImplementation((fn, ms, ...args) => schedule(fn, ms === 30 * 60_000 ? 0 : ms, ...args));
  try {
    mount();
    await findRow(1);
    fireEvent.click(button("Load more"));
    const last = await findRow(4);
    screen.getByRole("main").scrollTop = 320;
    fireEvent.click(last);
    const back = await screen.findByRole("link", { name: "Back to items" });
    await waitFor(() => expect(client.getQueryState(itemsQuery(definition).queryKey)).toBeUndefined());
    requests.length = 0;
    fireEvent.click(back);
    const restored = await findRow(4);
    await waitFor(() => expect(document.activeElement).toBe(restored));
    expect(screen.getByRole("main").scrollTop).toBe(320);
    expect(requests).toEqual([{ definition }, { definition, cursor }]);
  } finally {
    timer.mockRestore();
  }
});

test("Load more waits for a refresh in flight and then loads from the fresh pages", async () => {
  mount();
  await findRow(1);
  const base = fetchMock.getMockImplementation();
  if (!base) throw new Error("Missing fetch");
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  fetchMock.mockImplementation(async (input, init) => {
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as ItemQueryRequest) : null;
    if (String(input) === "/api/v1/items/query" && !body?.cursor) await held;
    return base(input, init);
  });
  items = [row(1), row(3), row(4)];
  act(() => window.dispatchEvent(new Event("focus")));
  await waitFor(() => expect(button("Load more").getAttribute("aria-busy")).toBe("true"));
  const calls = requests.length;
  fireEvent.click(button("Load more"));
  expect(requests).toHaveLength(calls);
  release();
  await waitFor(() => expect(button("Load more").getAttribute("aria-busy")).not.toBe("true"));
  expect(screen.queryByRole("link", { name: /Parcel note 2/ })).toBeNull();
  fireEvent.click(button("Load more"));
  await findRow(4);
  expect(screen.queryByRole("link", { name: /Parcel note 2/ })).toBeNull();
});

test("a failed Load more keeps the rows and shows the failure beside them", async () => {
  mount();
  await findRow(1);
  const base = fetchMock.getMockImplementation();
  if (!base) throw new Error("Missing fetch");
  fetchMock.mockImplementation(async (input, init) => {
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as ItemQueryRequest) : null;
    if (String(input) === "/api/v1/items/query" && body?.cursor)
      return Response.json({ error: { code: "server_error", message: "Unavailable" } }, { status: 500 });
    return base(input, init);
  });
  const first = await findRow(1);
  first.focus();
  fireEvent.click(button("Load more"));
  await screen.findByRole("alert");
  expect(screen.getByRole("alert").textContent).toBe("Could not load items.");
  expect(screen.getByRole("link", { name: /Parcel note 1/ })).toBe(first);
  expect(document.activeElement).toBe(first);
  expect(screen.getByRole("link", { name: /Parcel note 2/ })).toBeTruthy();
  fetchMock.mockImplementation(base);
  fireEvent.click(button("Retry"));
  await findRow(4);
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a failed background refresh keeps the loaded rows", async () => {
  mount();
  await findRow(1);
  const base = fetchMock.getMockImplementation();
  if (!base) throw new Error("Missing fetch");
  fetchMock.mockImplementation(async (input, init) =>
    String(input) === "/api/v1/items/query"
      ? Response.json({ error: { code: "server_error", message: "Unavailable" } }, { status: 500 })
      : base(input, init),
  );
  act(() => window.dispatchEvent(new Event("focus")));
  await screen.findByRole("alert");
  expect(screen.getByRole("link", { name: /Parcel note 1/ })).toBeTruthy();
  expect(screen.getByRole("link", { name: /Parcel note 2/ })).toBeTruthy();
});

test("a fresh visit to the same Items URL starts at the top and Back restores its own entry", async () => {
  const { history } = mount();
  await findRow(1);
  fireEvent.click(button("Load more"));
  const fourth = await findRow(4);
  screen.getByRole("main").scrollTop = 320;
  fireEvent.click(fourth);
  await screen.findByRole("heading", { name: "Parcel note 4", level: 1 });
  act(() => history.back());
  const restored = await findRow(4);
  await waitFor(() => expect(document.activeElement).toBe(restored));
  expect(screen.getByRole("main").scrollTop).toBe(320);
  const [tagLink] = screen.getAllByRole("link", { name: "Show items tagged evening" });
  if (!tagLink) throw new Error("Missing tag link");
  fireEvent.click(tagLink);
  await waitFor(() => expect(history.length).toBe(2));
  await findRow(1);
  expect(screen.getByRole("main").scrollTop).toBe(0);
  expect(document.activeElement).not.toBe(await findRow(1));
  expect(document.activeElement).toBe(document.body);
});

test("Back to items on the first review restores its visit after a second visit to the same URL", async () => {
  const { history } = mount();
  await findRow(1);
  fireEvent.click(button("Load more"));
  const fourth = await findRow(4);
  screen.getByRole("main").scrollTop = 320;
  fireEvent.click(fourth);
  const facts = await screen.findByRole("region", { name: "Review facts" });
  client.removeQueries({ queryKey: ["items"] });
  fireEvent.click(within(facts).getByRole("link", { name: "Show items tagged evening" }));
  const first = await findRow(1);
  expect(history.location.href).toBe(url);
  expect(screen.queryByRole("link", { name: /Parcel note 4/ })).toBeNull();
  screen.getByRole("main").scrollTop = 50;
  fireEvent.click(first);
  await screen.findByRole("heading", { name: "Parcel note 1", level: 1 });
  act(() => history.go(-2));
  await screen.findByRole("heading", { name: "Parcel note 4", level: 1 });
  fireEvent.click(screen.getByRole("link", { name: "Back to items" }));
  const restored = await findRow(4);
  await waitFor(() => expect(document.activeElement).toBe(restored));
  expect(screen.getByRole("main").scrollTop).toBe(320);
});

test("tag links and the way back keep a 40 px touch target on coarse pointers", async () => {
  mount();
  const link = (await screen.findAllByRole("link", { name: "Show items tagged evening" }))[0];
  expect(link?.className).toContain("[@media(pointer:coarse)]:min-h-10");
  expect(link?.className).toContain("[@media(pointer:coarse)]:min-w-10");
  fireEvent.click(await findRow(1));
  const back = await screen.findByRole("link", { name: "Back to items" });
  expect(back.className).toContain("[@media(pointer:coarse)]:min-h-10");
});

test("Load more in the same tick as a refresh does not cancel it or bring a removed row back", async () => {
  mount();
  await findRow(1);
  const more = button("Load more");
  items = [row(1), row(3), row(4)];
  act(() => {
    window.dispatchEvent(new Event("focus"));
    fireEvent.click(more);
  });
  await waitFor(() => expect(button("Load more").getAttribute("aria-busy")).not.toBe("true"));
  expect(requests).toEqual([{ definition }, { definition }]);
  expect(screen.queryByRole("link", { name: /Parcel note 2/ })).toBeNull();
});

test("Retry after a failed Load more leaves a same-tick focus refresh in flight", async () => {
  mount();
  await findRow(1);
  status = 500;
  fireEvent.click(button("Load more"));
  const retry = await screen.findByRole("button", { name: "Retry" });
  status = 200;
  items = [row(3), row(4), row(5)];
  requests.length = 0;
  act(() => {
    window.dispatchEvent(new Event("focus"));
    fireEvent.click(retry);
  });
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(requests).toEqual([{ definition }]);
  await findRow(3);
  expect(screen.queryByRole("link", { name: /Parcel note 1/ })).toBeNull();
  expect(screen.queryByRole("link", { name: /Parcel note 5/ })).toBeNull();
});

async function backToUnavailableItems(responseStatus: 404 | 500) {
  const { history } = mount();
  await findRow(1);
  fireEvent.click(button("Load more"));
  const fourth = await findRow(4);
  screen.getByRole("main").scrollTop = 320;
  fireEvent.click(fourth);
  await screen.findByRole("heading", { name: "Parcel note 4", level: 1 });
  client.removeQueries({ queryKey: ["items"] });
  // The 404 is the first answer after eviction. The 500 fails a refresh of one cached page.
  if (responseStatus === 500) await client.fetchInfiniteQuery(itemsQuery(definition));
  status = responseStatus;
  requests.length = 0;
  act(() => history.back());
  if (responseStatus === 404) {
    await screen.findByText("No items match these filters.");
    await waitFor(() => expect(requests).toEqual([{ definition }, candidatesRequest]));
  } else {
    await screen.findByRole("alert");
    expect(requests).toEqual([{ definition }]);
  }
  requests.length = 0;
}

test("Back waits for a successful refresh before fetching a remembered page", async () => {
  await backToUnavailableItems(500);
  status = 200;
  fireEvent.click(button("Retry"));
  const restored = await findRow(4);
  expect(document.activeElement).toBe(restored);
  expect(requests).toEqual([{ definition }, { definition, cursor }]);
});

test("Back restores the remembered pages, scroll and row when a missing list returns", async () => {
  await backToUnavailableItems(404);
  expect(screen.getByRole("main").scrollTop).toBe(0);
  status = 200;
  act(() => window.dispatchEvent(new Event("focus")));
  const restored = await findRow(4);
  expect(requests).toEqual([{ definition }, { definition, cursor }]);
  expect(screen.getByRole("main").scrollTop).toBe(320);
  expect(document.activeElement).toBe(restored);
});

test.each([
  [404, "keydown"],
  [500, "wheel"],
] as const)("after a %i on Back, %s cancels the pending restore", async (responseStatus, input) => {
  await backToUnavailableItems(responseStatus);
  const main = screen.getByRole("main");
  const search = screen.getByRole("searchbox", { name: "Search items" });
  search.focus();
  if (input === "keydown") fireEvent.keyDown(search, { key: "ArrowRight" });
  else fireEvent.wheel(main, { deltaY: 40 });
  main.scrollTop = 40;

  items = [row(5), row(2), row(4)];
  status = 200;
  act(() => window.dispatchEvent(new Event("focus")));
  await findRow(5);
  expect(requests).toEqual([{ definition }]);
  expect(main.scrollTop).toBe(40);
  expect(document.activeElement).toBe(search);
});

test.each(["Items", "saved inbox"])("after a failed %s refresh Load more uses the new cursor", async (surface) => {
  views.push(evening);
  localStorage.setItem("recense:inbox-view", evening.key);
  mount(surface === "Items" ? url : "/");
  await findRow(1);
  status = 500;
  await act(() => client.invalidateQueries({ queryKey: ["items"] }));
  await screen.findByRole("alert");
  status = 200;
  items = [row(1), row(3), row(4)];
  requests.length = 0;
  fireEvent.click(button("Load more"));
  await findRow(4);
  expect(requests).toEqual([{ definition }, { definition, cursor: cursorFor(id(3)) }]);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("link", { name: /Parcel note 2/ })).toBeNull();
});

test("a missing next page keeps the whole list empty across a remount and a failed refresh", async () => {
  const view = mount();
  await findRow(1);
  status = 404;
  fireEvent.click(button("Load more"));
  await screen.findByText("No items match these filters.");
  expect(screen.getByText("0 items")).toBeTruthy();
  status = 500;
  act(() => window.dispatchEvent(new Event("focus")));
  await screen.findByRole("alert");
  view.unmount();
  render(<App queryClient={client} history={view.history} />);
  await screen.findByRole("alert");
  expect(screen.queryAllByRole("listitem")).toHaveLength(0);
  expect(screen.getByText("No items match these filters.")).toBeTruthy();
  expect(button("Clear filters")).toBeTruthy();
  status = 200;
  items = [row(5)];
  fireEvent.click(button("Retry"));
  await findRow(5);
  expect(screen.getByText("1 item")).toBeTruthy();
});

test("a 404 followed by a failed refresh before the next render replaces all cached pages", async () => {
  mount();
  await findRow(1);
  fireEvent.click(button("Load more"));
  await findRow(4);
  const query = { queryKey: ["items"] };
  await act(async () => {
    status = 404;
    await client.refetchQueries(query);
    status = 500;
    await client.refetchQueries(query);
  });
  await screen.findByRole("alert");
  expect(screen.queryAllByRole("listitem")).toHaveLength(0);
  expect(screen.getByText("0 items")).toBeTruthy();
  expect(screen.getByText("No items match these filters.")).toBeTruthy();
  status = 200;
  items = [row(5), row(6), row(7)];
  requests.length = 0;
  fireEvent.click(button("Retry"));
  await findRow(5);
  expect(requests).toEqual([{ definition }]);
  expect(screen.getAllByRole("listitem")).toHaveLength(2);
});

async function openInboxMenu(name: string) {
  const trigger = await screen.findByRole("button", { name: `Switch view, ${name}` });
  if (width === 390) fireEvent.click(trigger);
  else fireEvent.keyDown(trigger, { key: "ArrowDown" });
  return within(await screen.findByRole(width === 390 ? "dialog" : "menu"));
}

test.each([1280, 390])("the inbox chooser waits for the owner's visible views at %i px", async (pixels) => {
  width = pixels;
  views = [evening, BUILT_IN_VIEWS[1], { ...BUILT_IN_VIEWS[2], hidden: true }, BUILT_IN_VIEWS[0]];
  const gate = Promise.withResolvers<void>();
  viewReadGate = gate.promise;
  mount("/");
  await findRow(8);
  const menu = await openInboxMenu("All");
  const role = pixels === 390 ? "radio" : "menuitemradio";
  expect(menu.queryAllByRole(role)).toHaveLength(0);
  expect(menu.getByRole("status").textContent).toBe("Loading views…");
  expect(menu.getByRole(pixels === 390 ? "link" : "menuitem", { name: "Open items" })).toBeTruthy();
  gate.resolve();
  await menu.findByRole(role, { name: "Evening" });
  expect(menu.getAllByRole(role)).toHaveLength(3);
  for (const name of ["All", "Reviews"]) expect(menu.getByRole(role, { name })).toBeTruthy();
  expect(menu.queryByRole(role, { name: "Pubs" })).toBeNull();
  expect(menu.queryByRole("status")).toBeNull();
});

test.each([1280, 390])("the inbox chooser retries a failed views read at %i px", async (pixels) => {
  width = pixels;
  failViewReads = true;
  mount("/");
  await findRow(8);
  const menu = await openInboxMenu("All");
  const role = pixels === 390 ? "radio" : "menuitemradio";
  expect(menu.queryAllByRole(role)).toHaveLength(0);
  expect(menu.getByRole("alert").textContent).toBe("Could not load views.");
  failViewReads = false;
  const retry = menu.getByRole(pixels === 390 ? "button" : "menuitem", { name: "Retry" });
  if (pixels === 390) expect(retry.classList.contains("min-h-[44px]")).toBe(true);
  fireEvent.click(retry);
  await menu.findByRole(role, { name: "Reviews" });
  expect(menu.getAllByRole(role)).toHaveLength(3);
  expect(menu.queryByRole("alert")).toBeNull();
});

test("the Items heading waits for the stored visibility before offering a toggle", async () => {
  views = views.map((view) => ({ ...view, hidden: view.key === "pubs" }));
  const gate = Promise.withResolvers<void>();
  viewReadGate = gate.promise;
  mount("/items?items=pubs");
  await findRow(1);
  const menu = await headingMenu("Pubs");
  expect(menu.queryByRole("menuitem", { name: /Hide from inbox|Show in inbox/ })).toBeNull();
  gate.resolve();
  expect(await menu.findByRole("menuitem", { name: "Show in inbox" })).toBeTruthy();
});

test.each([1280, 390])(
  "at %i px the inbox menu follows the visible order and edits without changing the pick",
  async (pixels) => {
    width = pixels;
    views = [evening, BUILT_IN_VIEWS[1], { ...BUILT_IN_VIEWS[0], hidden: true }, BUILT_IN_VIEWS[2]];
    const { history } = mount("/");
    await findRow(8);
    const phone = width === 390;
    const menu = await openInboxMenu("All");
    const radios = phone ? "radio" : "menuitemradio";
    const actions = phone ? "link" : "menuitem";
    expect(menu.getAllByRole(radios).map((el) => (phone ? el.closest("label")?.textContent : el.textContent))).toEqual([
      "Evening",
      "Reviews",
      "Pubs",
    ]);
    expect(menu.getAllByRole(actions).map((el) => el.textContent)).toEqual([
      "Open items",
      "New view…",
      "Manage views…",
    ]);
    fireEvent.click(menu.getByRole(radios, { name: "Evening" }));
    await findRow(1);
    const saved = await openInboxMenu("Evening");
    expect(saved.getAllByRole(actions).map((el) => el.textContent)).toEqual([
      "Open items",
      "Edit view…",
      "New view…",
      "Manage views…",
    ]);
    expect(saved.getByRole(actions, { name: "Manage views…" }).getAttribute("href")).toBe("/settings#views");
    fireEvent.click(saved.getByRole(actions, { name: "Edit view…" }));
    const chip = await screen.findByRole("button", { name: "Tag is evening" });
    await waitFor(() => expect(document.activeElement).toBe(chip));
    expect(history.location.href).toBe(`/items?items=${evening.key}`);
    expect(history.location.state.itemsFocus).toBeUndefined();
    expect(localStorage.getItem("recense:inbox-view")).toBe(evening.key);
  },
);

test("New view opens a blank draft with Add filter focused", async () => {
  localStorage.setItem("recense:inbox-view", "reviews");
  const { history } = mount("/");
  fireEvent.keyDown(await screen.findByRole("button", { name: "Switch view, Reviews" }), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "New view…" }));
  const add = await screen.findByRole("button", { name: "Add filter" });
  await waitFor(() => expect(document.activeElement).toBe(add));
  expect(history.location.href).toBe("/items");
  expect(localStorage.getItem("recense:inbox-view")).toBe("reviews");
});

test("a partially loaded saved inbox keeps its total while a search is pending", async () => {
  localStorage.setItem("recense:inbox-view", evening.key);
  views.push(evening);
  items = Array.from({ length: 120 }, (_, i) => ({ ...row(i + 1), agentWaiting: i === 119 }));
  mount("/");
  await findRow(1);
  fetchMock.mockResolvedValueOnce(
    Response.json({
      items: [row(3), row(4)],
      total: 120,
      nextCursor: cursorFor(id(4)),
      nextChangeAt: null,
      serverTime: time,
      machines,
      projects: ["Parcel"],
    }),
  );
  fireEvent.click(button("Load more"));
  await findRow(4);
  expect(screen.queryByText(/Nothing needs you/)).toBeNull();
  expect(screen.getByText("120 items")).toBeTruthy();
  items = [row(5)];
  const release = holdNextResponse();
  fireEvent.change(screen.getByRole("textbox", { name: "Search items" }), { target: { value: "Parcel" } });
  await waitFor(() => expect(requests.at(-1)?.search).toBe("Parcel"));
  expect(screen.getByRole("link", { name: /Parcel note 4/ })).toBeTruthy();
  expect(screen.queryByText(/Nothing needs you/)).toBeNull();
  expect(screen.getByText("120 items")).toBeTruthy();
  release();
  await findRow(5);
  expect(screen.getByText(/Nothing needs you/)).toBeTruthy();
});

test("the saved inbox pages in server order and counts attention once fully loaded", async () => {
  localStorage.setItem("recense:inbox-view", evening.key);
  views.push(evening);
  items = [{ ...row(4), agentWaiting: true }, row(3), row(2), { ...row(1), origin: { id: id(21), name: "Garden" } }];
  mount("/");
  await findRow(3);
  expect(requests).toEqual([{ definition }]);
  const rows = () => [...document.querySelectorAll<HTMLElement>("[data-inbox-row]")].map((el) => el.dataset.inboxRow);
  expect(rows()).toEqual([id(4), id(3)]);
  expect(screen.queryByRole("region", { name: "Active" })).toBeNull();
  expect(screen.getByText("4 items")).toBeTruthy();
  fireEvent.click(button("Load more"));
  await findRow(1);
  expect(rows()).toEqual([id(4), id(3), id(2), id(1)]);
  expect(screen.getByText("1 needs you · 2 machines")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  const search = screen.getByRole("textbox", { name: "Search items" });
  fireEvent.change(search, { target: { value: "Parcel" } });
  await waitFor(() => expect(requests.at(-1)).toEqual({ definition, search: "Parcel" }));
  const changed = { ...definition, limit: 1 };
  views = [...BUILT_IN_VIEWS, { ...evening, revision: 2, definition: changed }];
  items = [row(1)];
  act(() => Events.opened.at(-1)?.emit("views", {}));
  await waitFor(() => expect(rows()).toEqual([id(1)]));
  expect(screen.getByText("Nothing needs you · 1 machine")).toBeTruthy();
  expect(requests.at(-1)).toEqual({ definition: changed, search: "Parcel" });
});

test("the inbox waits for a stored view and offers the chooser when it is unavailable", async () => {
  const response = Promise.withResolvers<Response>();
  const fetchOther = fetchMock.getMockImplementation();
  fetchMock.mockImplementation((path, init) => {
    if (path === "/api/v1/views") return response.promise;
    if (!fetchOther) throw new Error("Missing fetch fixture");
    return fetchOther(path, init);
  });
  localStorage.setItem("recense:inbox-view", evening.key);
  mount("/");
  await screen.findByText("Loading views…");
  expect(document.querySelector("[data-inbox-row]")).toBeNull();
  response.resolve(Response.json({ views }));
  await screen.findByText("This view is unavailable.");
  expect(requests).toEqual([]);
  fireEvent.click(button("Choose another view"));
  expect(await screen.findByRole("menuitemradio", { name: "All" })).toBeTruthy();
});

test("a newer saved inbox view cannot run", async () => {
  views.push({ ...evening, definition: { version: 3 } });
  localStorage.setItem("recense:inbox-view", evening.key);
  mount("/");
  await screen.findByText("This view needs a newer recense.");
  expect(button("Choose another view")).toBeTruthy();
  expect(requests).toEqual([]);
  expect(document.querySelector("[data-inbox-row]")).toBeNull();
});

test("a tag deleted under not and isNot removes all saved inbox rows and links to the filter", async () => {
  const tagFilter = {
    ...definition,
    where: { not: { any: [{ field: "tag" as const, op: "isNot" as const, values: [tag.id] }] } },
  };
  views.push({ ...evening, definition: tagFilter });
  localStorage.setItem("recense:inbox-view", evening.key);
  mount("/");
  await findRow(1);
  deleted = true;
  act(() => Events.opened.at(-1)?.emit("tags", {}));
  await screen.findByText("A tag used by this view was deleted.");
  expect(document.querySelector("[data-inbox-row]")).toBeNull();
  expect(screen.getByRole("link", { name: "Edit view…" }).getAttribute("href")).toBe(`/items?items=${evening.key}`);
});

test("a missing reference on a later page hides even the first page of the saved inbox", async () => {
  views.push(evening);
  localStorage.setItem("recense:inbox-view", evening.key);
  mount("/");
  await findRow(1);
  status = 404;
  fireEvent.click(button("Load more"));
  await screen.findByText("No items in Evening.");
  expect(button("Choose another view")).toBeTruthy();
  expect(document.querySelector("[data-inbox-row]")).toBeNull();
});

test("the saved inbox uses its displayed order for next, previous and numbered jumps", async () => {
  localStorage.setItem("recense:inbox-view", evening.key);
  views.push(evening);
  items = [row(3), row(1)];
  const { history } = mount("/");
  const first = await findRow(3);
  const second = await findRow(1);
  fireEvent.keyDown(document.body, { key: "j" });
  expect(document.activeElement).toBe(first);
  fireEvent.keyDown(first, { key: "j" });
  expect(document.activeElement).toBe(second);
  fireEvent.keyDown(second, { key: "k" });
  expect(document.activeElement).toBe(first);
  fireEvent.keyDown(first, { key: "2", altKey: true });
  await screen.findByRole("heading", { name: "Parcel note 1", level: 1 });
  expect(history.location.pathname).toBe(`/r/${id(1)}`);
});

test.each([true, false])(
  "Edit filters focuses the first editable chip or Add filter (editable=%s)",
  async (editable) => {
    const waiting = { field: "waiting", op: "is" } as const;
    const group = { any: [waiting, definition.where] };
    const where = editable ? { all: [group, waiting] } : group;
    views.push({ ...evening, definition: { ...definition, where } });
    const { history } = mount("/settings#views");
    fireEvent.keyDown(await screen.findByRole("button", { name: "Actions for view “Evening”" }), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Edit filters…" }));
    const target = await screen.findByRole("button", { name: editable ? "Agent waiting is yes" : "Add filter" });
    await waitFor(() => expect(document.activeElement).toBe(target));
    expect(history.location.href).toBe(`/items?items=${evening.key}`);
    expect(history.location.state.itemsFocus).toBeUndefined();
  },
);

const eveningUrl = `/items?items=${evening.key}`;
const sentSavesKey = "recense:sent-view-saves:v1";
const sentSave = { viewKey: evening.key, from: 1, definition: { ...definition, limit: 10 } };

async function changeLimit(value: number) {
  fireEvent.click(await screen.findByRole("button", { name: "Sort and limit…" }));
  fireEvent.change(await screen.findByRole("spinbutton", { name: "Maximum items" }), {
    target: { value: String(value) },
  });
  fireEvent.click(button("Apply"));
  await screen.findByText(`Recently updated · At most ${value} items`);
}

async function headingMenu(name: string) {
  const heading = await screen.findByRole("heading", { name, level: 1 });
  fireEvent.keyDown(within(heading).getByRole("button", { name }), { key: "ArrowDown" });
  return within(await screen.findByRole("menu"));
}

function sent(method: string, path: string) {
  const call = fetchMock.mock.calls.findLast(([input, init]) => input === path && init?.method === method);
  expect(call).toBeDefined();
  return JSON.parse(String(call?.[1]?.body));
}

test.each([768, 1280])(
  "at %i px saving a named draft uses the starting revision and replaces its URL",
  async (pixels) => {
    width = pixels;
    views.push({ ...evening, revision: 3 });
    const { history } = mount(eveningUrl);
    await changeLimit(20);
    expect(history.location.href).toBe(`${eveningUrl}#${encodeItemFilters({ ...definition, limit: 20 }, 3)}`);
    expect(history.location.hash).toMatch(/&revision=3$/);
    failViewReads = true;
    fireEvent.click(button("Save"));
    await waitFor(() => expect(history.location.href).toBe(eveningUrl));
    expect(sent("PATCH", `/api/v1/views/${evening.key}`)).toEqual({
      definition: { ...definition, limit: 20 },
      revision: 3,
    });
    expect(history.length).toBe(1);
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.getByText("Recently updated · At most 20 items")).toBeTruthy();
  },
);

test("views refresh clean pages and preserve drafts and their revisions across edits, conflicts and reloads", async () => {
  views.push(evening);
  const first = mount(eveningUrl);
  await findRow(1);
  const remoteLimit = (limit: number, revision: number) => {
    views = [...BUILT_IN_VIEWS, { ...evening, revision, definition: { ...definition, limit } }];
    act(() => Events.opened.at(-1)?.emit("views", {}));
  };
  remoteLimit(10, 2);
  await screen.findByText("Recently updated · At most 10 items");
  await changeLimit(20);
  remoteLimit(30, 3);
  await waitFor(() => expect(client.getQueryData(["views"])).toEqual({ views }));
  await changeLimit(25);
  const path = first.history.location.href;
  expect(path).toBe(`${eveningUrl}#${encodeItemFilters({ ...definition, limit: 25 }, 2)}`);
  async function conflict() {
    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
    await screen.findByText("Evening changed on another device.");
    expect(button("Load saved view")).toBeTruthy();
    expect(button("Save as view…")).toBeTruthy();
    expect(sent("PATCH", `/api/v1/views/${evening.key}`)).toEqual({
      definition: { ...definition, limit: 25 },
      revision: 2,
    });
  }
  await conflict();
  expect(first.history.location.href).toBe(path);
  first.unmount();
  client.clear();
  const second = mount(path);
  await conflict();
  expect(second.history.location.href).toBe(path);
  fireEvent.click(button("Load saved view"));
  await screen.findByText("Recently updated · At most 30 items");
  expect(second.history.location.href).toBe(eveningUrl);
  expect(second.history.length).toBe(1);
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  await changeLimit(40);
  expect(screen.queryByText("Evening changed on another device.")).toBeNull();
});

test("a failed save leaves the draft in place", async () => {
  views.push(evening);
  patchStatus = 500;
  const { history } = mount(eveningUrl);
  await changeLimit(20);
  const path = history.location.href;
  fireEvent.click(button("Save"));
  await screen.findByText("Could not save view.");
  expect(history.location.href).toBe(path);
  expect(button("Save")).toBeTruthy();
});

test.each([
  { outcome: "its own save committed", revision: 2, listed: sentSave.definition, expectedRevision: 2 },
  { outcome: "another device saved", revision: 2, listed: definition, expectedRevision: 1 },
  { outcome: "the request never committed", revision: 1, listed: definition, expectedRevision: 1 },
])("saving a reloaded draft when $outcome", async ({ revision, listed, expectedRevision, outcome }) => {
  sessionStorage.setItem(sentSavesKey, JSON.stringify([sentSave]));
  views.push({ ...evening, revision, definition: listed });
  const draft = { ...definition, limit: 20 };
  const path = `${eveningUrl}#${encodeItemFilters(draft, 1)}`;
  const { history } = mount(path);
  fireEvent.click(await screen.findByRole("button", { name: "Save" }));
  const endpoint = `/api/v1/views/${evening.key}`;
  await waitFor(() => expect(sent("PATCH", endpoint).definition).toEqual(draft));
  expect(sent("PATCH", endpoint).revision).toBe(expectedRevision);
  if (outcome === "another device saved") {
    await screen.findByText("Evening changed on another device.");
    expect(history.location.href).toBe(path);
    expect(JSON.parse(sessionStorage.getItem(sentSavesKey) ?? "[]")).toEqual([]);
  } else {
    await waitFor(() => expect(history.location.href).toBe(eveningUrl));
    expect(views.at(-1)).toMatchObject({ definition: draft, revision: revision + 1 });
    expect(screen.queryByText("Evening changed on another device.")).toBeNull();
  }
});

test("a reloaded draft equal to the saved definition clears even with an uncommitted request", async () => {
  sessionStorage.setItem(sentSavesKey, JSON.stringify([sentSave]));
  views.push(evening);
  const { history } = mount(`${eveningUrl}#${encodeItemFilters(definition, 1)}`);
  await waitFor(() => expect(history.location.href).toBe(eveningUrl));
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  expect(JSON.parse(sessionStorage.getItem(sentSavesKey) ?? "[]")).toEqual([sentSave]);
});

test.each([
  ["online", 200],
  ["online", 500],
  ["offline", 200],
] as const)("a Save started %s is recorded only until its HTTP %i response", async (start, status) => {
  views.push(evening);
  patchStatus = status;
  const gate = Promise.withResolvers<void>();
  patchGate = gate.promise;
  const { history } = mount(`${eveningUrl}#${encodeItemFilters(sentSave.definition, 1)}`);
  const save = await screen.findByRole("button", { name: "Save" });
  const wasOnline = onlineManager.isOnline();
  try {
    if (start === "offline") act(() => onlineManager.setOnline(false));
    fireEvent.click(save);
    if (start === "offline") {
      await waitFor(() => expect(save.getAttribute("aria-busy")).toBe("true"));
      expect(sessionStorage.getItem(sentSavesKey)).toBeNull();
      act(() => onlineManager.setOnline(true));
    }
    await waitFor(() => expect(sent("PATCH", `/api/v1/views/${evening.key}`).revision).toBe(1));
    expect(JSON.parse(sessionStorage.getItem(sentSavesKey) ?? "[]")).toEqual([sentSave]);
  } finally {
    gate.resolve();
    act(() => onlineManager.setOnline(wasOnline));
  }
  if (status === 500) await screen.findByText("Could not save view.");
  else await waitFor(() => expect(history.location.href).toBe(eveningUrl));
  expect(JSON.parse(sessionStorage.getItem(sentSavesKey) ?? "[]")).toEqual([]);
});

test("Save as view copies the draft without the temporary search and opens the new view", async () => {
  views.push(evening);
  localStorage.setItem("recense:inbox-view", "reviews");
  const { history } = mount(`${eveningUrl}&search=parcel`);
  await changeLimit(20);
  fireEvent.click(button("Save as view…"));
  const dialog = within(await screen.findByRole("alertdialog", { name: "Save as view" }));
  expect(dialog.getByText("evening", { selector: "bdi" })).toBeTruthy();
  expect(dialog.getByRole<HTMLInputElement>("textbox", { name: "View name" }).value).toBe("");
  failViewReads = true;
  fireEvent.change(dialog.getByRole("textbox"), { target: { value: "Night list" } });
  fireEvent.click(dialog.getByRole("button", { name: "Save view" }));
  await screen.findByRole("heading", { name: "Night list", level: 1 });
  expect(sent("POST", "/api/v1/views")).toEqual({ definition: { ...definition, limit: 20 }, name: "Night list" });
  expect(history.location.href).toBe(`/items?items=${id(31)}`);
  expect(history.length).toBe(2);
  expect(localStorage.getItem("recense:inbox-view")).toBe("reviews");
  act(() => history.back());
  await screen.findByRole("button", { name: "Save" });
  expect(history.location.hash).toMatch(/&revision=1$/);
});

test("leaving a named draft for another Items view asks to discard, searching and opening rows do not", async () => {
  views.push(evening);
  const { history } = mount(eveningUrl);
  await changeLimit(20);
  fireEvent.change(screen.getByRole("searchbox", { name: "Search items" }), { target: { value: "Parcel" } });
  await waitFor(() => expect(requests.at(-1)?.search).toBe("Parcel"));
  const draft = history.location.href;
  fireEvent.click(await findRow(1));
  await screen.findByRole("heading", { name: "Parcel note 1", level: 1 });
  act(() => history.back());
  await findRow(1);
  expect(history.location.href).toBe(draft);
  for (const action of ["Keep editing", "Discard changes"]) {
    const [tagLink] = screen.getAllByRole("link", { name: "Show items tagged evening" });
    if (!tagLink) throw new Error("Missing row tag link");
    fireEvent.click(tagLink);
    const dialog = within(await screen.findByRole("alertdialog", { name: "Discard changes to Evening?" }));
    await waitFor(() => expect(document.activeElement).toBe(dialog.getByRole("button", { name: "Keep editing" })));
    expect(history.location.href).toBe(draft);
    fireEvent.click(dialog.getByRole("button", { name: action }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  }
  expect(history.location.href).toBe(url);
});

test("browser Back to another named view waits for the discard decision", async () => {
  views.push(evening);
  const original = window.location.href;
  const state = window.history.state;
  window.history.replaceState(null, "", "/items?items=reviews");
  const history = createBrowserHistory({ window });
  try {
    history.push(eveningUrl);
    render(<App queryClient={client} history={history} />);
    await changeLimit(20);
    const draft = history.location.href;
    act(() => history.back());
    let dialog = within(await screen.findByRole("alertdialog", { name: "Discard changes to Evening?" }));
    fireEvent.click(dialog.getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(window.location.hash).toMatch(/&revision=1$/));
    expect(history.location.href).toBe(draft);
    act(() => history.back());
    dialog = within(await screen.findByRole("alertdialog", { name: "Discard changes to Evening?" }));
    fireEvent.click(dialog.getByRole("button", { name: "Discard changes" }));
    await screen.findByRole("heading", { name: "Reviews", level: 1 });
    expect(history.location.href).toBe("/items?items=reviews");
  } finally {
    cleanup();
    history.destroy();
    window.history.replaceState(state, "", original);
  }
});

test("a nested deleted tag keeps its condition and can be replaced from its picker", async () => {
  const nested = (value: string) => ({
    ...allItems,
    where: { not: { any: [{ ...definition.where, op: "isNot" as const, values: [value] }] } },
  });
  views.push({ ...evening, definition: nested(tag.id) });
  deleted = true;
  status = 404;
  client.setQueryData(["tags"], { tags: [weekend] });
  const { history } = mount(eveningUrl);
  await screen.findByText("A tag used by this view was deleted.");
  expect(screen.getByText("Deleted tag", { selector: "bdi" })).toBeTruthy();
  expect(screen.queryByRole("listitem")).toBeNull();
  act(() => window.dispatchEvent(new Event("focus")));
  await act(() => client.invalidateQueries({ queryKey: ["items"] }));
  expect(requests.length).toBeGreaterThan(0);
  for (const request of requests) expect(request).toEqual(candidatesRequest);
  const add = button("Add filter");
  for (const [field, choice] of [
    ["Branch", "main"],
    ["Repository", repositoryLabel],
  ] as const) {
    fireEvent.keyDown(add, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitem", { name: field }));
    expect(await screen.findByRole("button", { name: choice })).toBeTruthy();
    fireEvent.click(button("Cancel"));
    // The closing picker restores focus asynchronously. Opening the next one first dismisses it.
    await waitFor(() => expect(document.activeElement).toBe(add));
  }
  fireEvent.click(button("Replace tag…"));
  const picker = within(await screen.findByRole("dialog", { name: "Choose a tag" }));
  status = 200;
  fireEvent.click(picker.getByRole("button", { name: "weekend" }));
  await findRow(1);
  expect(requests.at(-1)).toEqual({ definition: nested(weekend.id) });
  expect(history.location.search).toBe(`?items=${evening.key}`);
  expect(button("Save")).toBeTruthy();
});

test.each(["absent", "newer"])("a %s view posts no query and offers visible views in owner order", async (kind) => {
  views = [
    { ...evening, definition: { version: 3 } },
    BUILT_IN_VIEWS[1],
    { ...BUILT_IN_VIEWS[2], hidden: true },
    BUILT_IN_VIEWS[0],
  ];
  const { history } = mount(kind === "absent" ? "/items?items=absent" : eveningUrl);
  await screen.findByText(kind === "absent" ? "This view is unavailable." : "This view needs a newer recense.");
  expect(requests).toEqual([]);
  if (kind === "newer") {
    const menu = await headingMenu("Evening");
    expect(menu.queryByRole("menuitem", { name: "Duplicate view…" })).toBeNull();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  }
  fireEvent.keyDown(button("Choose another view"), { key: "ArrowDown" });
  const menu = within(await screen.findByRole("menu"));
  expect(menu.getAllByRole("menuitem").map((el) => el.textContent)).toEqual(
    kind === "absent" ? ["Evening", "Reviews", "All"] : ["Reviews", "All"],
  );
  fireEvent.click(menu.getByRole("menuitem", { name: "Reviews" }));
  await findRow(1);
  expect(history.location.href).toBe("/items?items=reviews");
});

test.each(["Reviews", "Evening"])("the %s view menu duplicates the stored definition", async (name) => {
  views.push(evening);
  const saved = name === "Evening";
  mount(saved ? eveningUrl : "/items?items=reviews");
  if (saved) await changeLimit(20);
  const menu = await headingMenu(name);
  expect(menu.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(
    saved
      ? ["Rename view…", "Duplicate view…", "Hide from inbox", "Delete view…"]
      : ["Duplicate view…", "Hide from inbox"],
  );
  fireEvent.click(menu.getByRole("menuitem", { name: "Duplicate view…" }));
  const dialog = within(await screen.findByRole("alertdialog", { name: "Duplicate view" }));
  expect(dialog.getByRole<HTMLInputElement>("textbox").value).toBe(`${name} copy`);
  fireEvent.click(dialog.getByRole("button", { name: "Save view" }));
  if (saved) {
    const discard = within(await screen.findByRole("alertdialog", { name: "Discard changes to Evening?" }));
    fireEvent.click(discard.getByRole("button", { name: "Discard changes" }));
  }
  await screen.findByRole("heading", { name: `${name} copy`, level: 1 });
  expect(sent("POST", "/api/v1/views")).toEqual({
    name: `${name} copy`,
    definition: saved ? definition : BUILT_IN_VIEWS[1].definition,
  });
});

test("duplicating a saved view uses the repository keys for the stored filters", async () => {
  const keys = ["deadbee0", "deadbee1"];
  const where = { field: "repository" as const, op: "is" as const, values: keys.map((key) => key.padEnd(64, "0")) };
  views.push({ ...evening, definition: { ...allItems, version: 2, where } });
  mount(`${eveningUrl}#${encodeItemFilters(definition, 1)}`);
  const menu = await headingMenu("Evening");
  fireEvent.click(menu.getByRole("menuitem", { name: "Duplicate view…" }));
  const dialog = await screen.findByRole("alertdialog", { name: "Duplicate view" });
  for (const key of keys) expectIsolatedKey(dialog, "a removed repository", key);
});

test("duplicating a view from Settings shows the key for a selected non-ASCII project", async () => {
  const project = "Caf\u00e9";
  const where = { field: "project" as const, op: "is" as const, values: [project] };
  views.push({ ...evening, definition: { ...allItems, where } });
  mount("/settings#views");
  fireEvent.keyDown(await screen.findByRole("button", { name: "Actions for view \u201cEvening\u201d" }), {
    key: "ArrowDown",
  });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Duplicate view\u2026" }));
  const dialog = await screen.findByRole("alertdialog", { name: "Duplicate view" });
  await waitFor(() => expectIsolatedKey(dialog, project, nameDigest(project).slice(0, 7)));
});

test("a hidden view opens by link and its menu shows, renames and deletes it", async () => {
  views = [{ ...evening, hidden: true }, BUILT_IN_VIEWS[0], { ...BUILT_IN_VIEWS[2], hidden: true }, BUILT_IN_VIEWS[1]];
  const { history } = mount(eveningUrl);
  const menu = await headingMenu("Evening");
  failViewReads = true;
  fireEvent.click(menu.getByRole("menuitem", { name: "Show in inbox" }));
  await waitFor(() => expect(views[0]?.hidden).toBe(false));
  expect(sent("PATCH", `/api/v1/view-preferences/${evening.key}`)).toEqual({ hidden: false });
  const updatedMenu = await headingMenu("Evening");
  expect(updatedMenu.getByRole("menuitem", { name: "Hide from inbox" })).toBeTruthy();
  fireEvent.click(updatedMenu.getByRole("menuitem", { name: "Rename view…" }));
  const rename = within(await screen.findByRole("alertdialog", { name: "Rename view" }));
  fireEvent.change(rename.getByRole("textbox"), { target: { value: "After work" } });
  fireEvent.click(rename.getByRole("button", { name: "Rename view" }));
  fireEvent.click((await headingMenu("After work")).getByRole("menuitem", { name: "Delete view…" }));
  const confirm = within(await screen.findByRole("alertdialog", { name: 'Delete "After work"?' }));
  fireEvent.click(confirm.getByRole("button", { name: "Delete view" }));
  await screen.findByRole("heading", { name: "All", level: 1 });
  expect(history.location.href).toBe("/items");
  expect(history.length).toBe(1);
  expect(client.getQueryData(["views"])).toEqual({ views });
});

test("phone offers Save as view in the menu and Save in a bottom bar when Clear filters changes the view", async () => {
  views.push(evening);
  width = 390;
  items = [];
  const { history } = mount(eveningUrl);
  expect((await headingMenu("Evening")).getAllByRole("menuitem")[0]?.textContent).toBe("Save as view…");
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  expect(screen.queryByRole("button", { name: "Save as view…" })).toBeNull();
  expect(screen.queryByText("Unsaved changes")).toBeNull();
  fireEvent.click(button("Clear filters"));
  await screen.findByText("Unsaved changes");
  expect(button("Save")).toBeTruthy();
  expect(history.location.href).toBe(`${eveningUrl}#${encodeItemFilters(allItems, 1)}`);
});

test.each(["sort", "add menu", "add", "edit", "chip menu"])(
  "a changed base definition closes the open %s panel",
  async (panel) => {
    views.push(evening);
    if (panel === "edit") width = 390;
    const { history } = mount(eveningUrl);
    const chip = await screen.findByRole("button", { name: "Tag is evening" });
    if (panel === "sort") fireEvent.click(button("Sort and limit…"));
    else if (panel === "add" || panel === "add menu") {
      fireEvent.keyDown(button("Add filter"), { key: "ArrowDown" });
      if (panel === "add") fireEvent.click(await screen.findByRole("menuitem", { name: "Tag" }));
    } else fireEvent.click(chip);
    const role = panel === "sort" ? "alertdialog" : panel.endsWith("menu") ? "menu" : "dialog";
    await screen.findByRole(role);
    views = [...BUILT_IN_VIEWS, { ...evening, definition: { ...definition, limit: 12 }, revision: 2 }];
    await act(() => client.invalidateQueries({ queryKey: ["views"] }));
    await screen.findByText("Recently updated · At most 12 items");
    expect(screen.queryByRole(role)).toBeNull();
    expect(history.location.hash).toBe("");
  },
);

test("reverting a filter during Save keeps the draft for the next revision", async () => {
  views.push(evening);
  const gate = Promise.withResolvers<void>();
  patchGate = gate.promise;
  const { history } = mount(eveningUrl);
  fireEvent.click(await screen.findByRole("button", { name: "Tag is evening" }));
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "is not" }));
  fireEvent.click(await screen.findByRole("button", { name: "Save" }));
  await waitFor(() => expect(button("Save").getAttribute("aria-busy")).toBe("true"));
  fireEvent.click(button("Tag is not evening"));
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "is" }));
  await screen.findByRole("button", { name: "Tag is evening" });
  gate.resolve();
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(history.location.href).toBe(`${eveningUrl}#${encodeItemFilters(definition, 1)}`);
  expect(button("Tag is evening")).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: "Save" }));
  await waitFor(() => expect(history.location.href).toBe(eveningUrl));
  expect(sent("PATCH", `/api/v1/views/${evening.key}`)).toEqual({ definition, revision: 2 });
  expect(views.at(-1)).toMatchObject({ definition, revision: 3 });
  expect(screen.queryByText("Evening changed on another device.")).toBeNull();
});

test.each(["local rename", "local rename then remote edit"])("saving a draft after a %s", async (changes) => {
  views.push(evening);
  const { history } = mount(eveningUrl);
  await changeLimit(20);
  const draft = history.location.href;
  fireEvent.click((await headingMenu("Evening")).getByRole("menuitem", { name: "Rename view…" }));
  const rename = within(await screen.findByRole("alertdialog", { name: "Rename view" }));
  fireEvent.change(rename.getByRole("textbox"), { target: { value: "Night list" } });
  fireEvent.click(rename.getByRole("button", { name: "Rename view" }));
  await screen.findByRole("heading", { name: "Night list", level: 1 });
  if (changes === "local rename then remote edit") {
    views = [
      ...BUILT_IN_VIEWS,
      { ...evening, name: "Night list", definition: { ...definition, limit: 10 }, revision: 3 },
    ];
    await act(() => client.invalidateQueries({ queryKey: ["views"] }));
  }
  fireEvent.click(button("Save"));
  const endpoint = `/api/v1/views/${evening.key}`;
  await waitFor(() => expect(sent("PATCH", endpoint).definition).toEqual({ ...definition, limit: 20 }));
  expect(sent("PATCH", endpoint).revision).toBe(2);
  if (changes === "local rename then remote edit") {
    await screen.findByText("Night list changed on another device.");
    expect(history.location.href).toBe(draft);
  } else {
    await waitFor(() => expect(history.location.href).toBe(eveningUrl));
    expect(views.at(-1)).toMatchObject({ name: "Night list", revision: 3, definition: { ...definition, limit: 20 } });
    expect(screen.queryByText("Night list changed on another device.")).toBeNull();
  }
});

test("a draft matching the listed view clears while a rename is in flight", async () => {
  views.push(evening);
  const draft = { ...definition, limit: 20 };
  const { history } = mount(`${eveningUrl}#${encodeItemFilters(draft, 1)}`);
  fireEvent.click((await headingMenu("Evening")).getByRole("menuitem", { name: "Rename view…" }));
  const rename = within(await screen.findByRole("alertdialog", { name: "Rename view" }));
  fireEvent.change(rename.getByRole("textbox"), { target: { value: "Night list" } });
  const release = holdNextResponse();
  try {
    fireEvent.click(rename.getByRole("button", { name: "Rename view" }));
    await waitFor(() => expect(views.at(-1)?.name).toBe("Night list"));
    views = [...BUILT_IN_VIEWS, { ...evening, name: "Night list", revision: 3, definition: draft }];
    await act(() => client.invalidateQueries({ queryKey: ["views"] }));
    await waitFor(() => expect(history.location.href).toBe(eveningUrl));
    expect(client.isMutating()).toBe(1);
  } finally {
    release();
  }
  await waitFor(() => expect(client.isMutating()).toBe(0));
});

test.each(["edit", "restore then edit", "edit then reopen"])(
  "a draft can %s during Save and save again",
  async (action) => {
    views.push({ ...evening, definition: { ...definition, limit: 5 } });
    const gate = Promise.withResolvers<void>();
    patchGate = gate.promise;
    const { history } = mount(eveningUrl);
    await changeLimit(10);
    fireEvent.click(button("Save"));
    await waitFor(() => expect(button("Save").getAttribute("aria-busy")).toBe("true"));
    if (action === "restore then edit") {
      await changeLimit(5);
      expect(history.location.href).toBe(`${eveningUrl}#${encodeItemFilters({ ...definition, limit: 5 }, 1)}`);
    }
    await changeLimit(20);
    if (action === "edit then reopen") {
      fireEvent.click(await findRow(1));
      await screen.findByRole("heading", { name: "Parcel note 1", level: 1 });
      act(() => history.back());
      await screen.findByRole("button", { name: "Save" });
    }
    gate.resolve();
    await waitFor(() => expect(client.isMutating()).toBe(0));
    expect(history.location.href).toBe(`${eveningUrl}#${encodeItemFilters({ ...definition, limit: 20 }, 1)}`);
    fireEvent.click(button("Save"));
    await waitFor(() => expect(history.location.href).toBe(eveningUrl));
    expect(views.at(-1)).toMatchObject({ definition: { ...definition, limit: 20 }, revision: 3 });
  },
);

test.each(["history Back", "Back to items", "a fresh mount"])(
  "an edited draft saves after %s when the first Save finishes on a review",
  async (returnBy) => {
    views.push(evening);
    const gate = Promise.withResolvers<void>();
    patchGate = gate.promise;
    const page = mount(eveningUrl);
    await changeLimit(10);
    fireEvent.click(button("Save"));
    await waitFor(() => expect(button("Save").getAttribute("aria-busy")).toBe("true"));
    await changeLimit(20);
    const oldUrl = page.history.location.href;
    fireEvent.click(await findRow(1));
    const back = await screen.findByRole("link", { name: "Back to items" });
    expect(back.getAttribute("href")).toBe(oldUrl);
    gate.resolve();
    await waitFor(() => expect(client.isMutating()).toBe(0));
    let history = page.history;
    if (returnBy === "history Back") act(() => history.back());
    else if (returnBy === "Back to items") fireEvent.click(back);
    else {
      page.unmount();
      client.clear();
      history = mount(oldUrl).history;
    }
    const save = await screen.findByRole("button", { name: "Save" });
    expect(history.location.href).toBe(oldUrl);
    fireEvent.click(save);
    const endpoint = `/api/v1/views/${evening.key}`;
    await waitFor(() => expect(sent("PATCH", endpoint).definition.limit).toBe(20));
    expect(sent("PATCH", endpoint).revision).toBe(2);
    await waitFor(() => expect(history.location.href).toBe(eveningUrl));
    expect(views.at(-1)).toMatchObject({ definition: { ...definition, limit: 20 }, revision: 3 });
  },
);

test("an old draft follows two own saves and still reports another device's change", async () => {
  views.push(evening);
  const path = (limit: number) => `${eveningUrl}#${encodeItemFilters({ ...definition, limit }, 1)}`;
  for (const [index, limit] of [10, 20].entries()) {
    const page = mount(path(limit));
    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
    await waitFor(() => expect(sent("PATCH", `/api/v1/views/${evening.key}`).definition.limit).toBe(limit));
    expect(sent("PATCH", `/api/v1/views/${evening.key}`).revision).toBe(index + 1);
    await waitFor(() => expect(page.history.location.href).toBe(eveningUrl));
    page.unmount();
    client.clear();
  }
  views = [...BUILT_IN_VIEWS, { ...evening, revision: 4 }];
  const { history } = mount(path(30));
  fireEvent.click(await screen.findByRole("button", { name: "Save" }));
  await screen.findByText("Evening changed on another device.");
  expect(sent("PATCH", `/api/v1/views/${evening.key}`).revision).toBe(3);
  expect(history.location.href).toBe(path(30));
});

test.each(["Save", "Rename view", "Delete view", "Hide from inbox"])(
  "Items recovers from a 404 on %s",
  async (action) => {
    views.push(evening);
    localStorage.setItem("recense:inbox-view", evening.key);
    mount(eveningUrl);
    if (action === "Save") {
      await changeLimit(20);
      views = [...BUILT_IN_VIEWS];
      fireEvent.click(button("Save"));
    } else {
      const menu = await headingMenu("Evening");
      views = [...BUILT_IN_VIEWS];
      if (action === "Hide from inbox") fireEvent.click(menu.getByRole("menuitem", { name: action }));
      else {
        fireEvent.click(menu.getByRole("menuitem", { name: `${action}…` }));
        const dialog = within(await screen.findByRole("alertdialog"));
        fireEvent.click(dialog.getByRole("button", { name: action }));
      }
    }
    await screen.findByText("This view is unavailable.");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.queryByText("Could not change views.")).toBeNull();
    if (action === "Delete view") expect(localStorage.getItem("recense:inbox-view")).toBe("all");
    expect(fetchMock.mock.calls.filter(([path]) => path === "/api/v1/views").length).toBeGreaterThan(1);
  },
);

test.each(["deleted", "newer", "missing on reload"])(
  "a %s view preserves its draft for discard or Save as view",
  async (kind) => {
    const absentOnLoad = kind === "missing on reload";
    if (!absentOnLoad) views.push(evening);
    const draft = { ...definition, limit: 20 };
    const path = `${eveningUrl}#${encodeItemFilters(draft, 1)}`;
    const { history } = mount(absentOnLoad ? path : eveningUrl);
    if (!absentOnLoad) {
      await changeLimit(20);
      views = [...BUILT_IN_VIEWS];
      if (kind === "newer") views.push({ ...evening, revision: 2, definition: { version: 3 } });
      await act(() => client.invalidateQueries({ queryKey: ["views"] }));
    }
    await screen.findByText(kind === "newer" ? "This view needs a newer recense." : "This view is unavailable.");
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    fireEvent.keyDown(button("Choose another view"), { key: "ArrowDown" });
    const choices = within(await screen.findByRole("menu"));
    expect(choices.queryByRole("menuitem", { name: "Evening" })).toBeNull();
    fireEvent.click(choices.getByRole("menuitem", { name: "Reviews" }));
    const discard = within(
      await screen.findByRole("alertdialog", { name: `Discard changes to ${absentOnLoad ? "this view" : "Evening"}?` }),
    );
    fireEvent.click(discard.getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(history.location.href).toBe(path);
    fireEvent.click(button("Save as view…"));
    const dialog = within(await screen.findByRole("alertdialog", { name: "Save as view" }));
    fireEvent.change(dialog.getByRole("textbox"), { target: { value: "Recovered" } });
    fireEvent.click(dialog.getByRole("button", { name: "Save view" }));
    await screen.findByRole("heading", { name: "Recovered", level: 1 });
    expect(sent("POST", "/api/v1/views")).toEqual({ name: "Recovered", definition: draft });
  },
);

test("saved inbox search sends the settled term and keeps the previous rows until its response", async () => {
  views.push(evening);
  localStorage.setItem("recense:inbox-view", evening.key);
  mount("/");
  await findRow(1);
  const response = Promise.withResolvers<void>();
  const base = fetchMock.getMockImplementation();
  if (!base) throw new Error("Missing fetch fixture");
  const terms: string[] = [];
  fetchMock.mockImplementation(async (path, init) => {
    if (path === "/api/v1/items/query") {
      terms.push(JSON.parse(String(init?.body)).search);
      await response.promise;
    }
    return base(path, init);
  });
  const input = screen.getByRole("textbox", { name: "Search items" });
  for (const value of ["P", "Pa", "Parcel"]) fireEvent.change(input, { target: { value } });
  expect(terms).toEqual([]);
  await waitFor(() => expect(terms).toEqual(["Parcel"]));
  expect(screen.getByRole("link", { name: /Parcel note 1/ })).toBeTruthy();
  expect(screen.queryByText("Loading items…")).toBeNull();
  items = [row(3)];
  response.resolve();
  await findRow(3);
  expect(screen.queryByRole("link", { name: /Parcel note 1/ })).toBeNull();
});

test("Save as view keeps its typed name when a pending Save clears the draft", async () => {
  views.push(evening);
  const gate = Promise.withResolvers<void>();
  patchGate = gate.promise;
  const { history } = mount(eveningUrl);
  await changeLimit(10);
  fireEvent.click(button("Save"));
  await waitFor(() => expect(button("Save").getAttribute("aria-busy")).toBe("true"));
  fireEvent.click(button("Save as view…"));
  const field = await screen.findByRole("textbox", { name: "View name" });
  fireEvent.change(field, { target: { value: "Night list" } });
  gate.resolve();
  await waitFor(() => expect(history.location.href).toBe(eveningUrl));
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "View name" }).value).toBe("Night list");
});

test.each([2, 3])("a delayed revision 2 Save preserves cached revision %i and its preferences", async (revision) => {
  views.push(evening);
  const { history } = mount(eveningUrl);
  await changeLimit(20);
  const release = holdNextResponse();
  fireEvent.click(button("Save"));
  await waitFor(() => expect(views.at(-1)?.revision).toBe(2));
  views = [
    ...BUILT_IN_VIEWS,
    { ...evening, hidden: true, revision, definition: { ...definition, limit: revision === 2 ? 20 : 30 } },
  ];
  await act(() => client.invalidateQueries({ queryKey: ["views"] }));
  failViewReads = true;
  release();
  await waitFor(() => expect(client.getQueryState(["views"])?.status).toBe("error"));
  expect(client.getQueryData(["views"])).toEqual({ views });
  expect(history.location.href).toBe(eveningUrl);
});

test("creating before the first views load waits for the full list before opening the new view", async () => {
  views.push(evening);
  const initial = Promise.withResolvers<Response>();
  const refetch = Promise.withResolvers<Response>();
  const base = fetchMock.getMockImplementation();
  if (!base) throw new Error("Missing fetch fixture");
  let reads = 0;
  fetchMock.mockImplementation((path, init) => {
    if (path === "/api/v1/views" && init?.method !== "POST") return ++reads === 1 ? initial.promise : refetch.promise;
    return base(path, init);
  });
  const { history } = mount("/items");
  fireEvent.click(await screen.findByRole("button", { name: "Save as view…" }));
  const dialog = within(await screen.findByRole("alertdialog"));
  fireEvent.change(dialog.getByRole("textbox"), { target: { value: "Night list" } });
  fireEvent.click(dialog.getByRole("button", { name: "Save view" }));
  await waitFor(() => expect(reads).toBe(2));
  expect(client.getQueryData(["views"])).toBeUndefined();
  expect(history.location.href).toBe("/items");
  initial.resolve(Response.json({ views: [evening] }));
  refetch.resolve(Response.json({ views }));
  await screen.findByRole("heading", { name: "Night list", level: 1 });
  expect(client.getQueryData(["views"])).toEqual({ views });
});

test("a delayed create keeps a copy already renamed on another device", async () => {
  views.push(evening);
  mount(eveningUrl);
  await findRow(1);
  fireEvent.click(await screen.findByRole("button", { name: "Save as view…" }));
  const dialog = within(await screen.findByRole("alertdialog"));
  fireEvent.change(dialog.getByRole("textbox"), { target: { value: "Night list" } });
  const release = holdNextResponse();
  fireEvent.click(dialog.getByRole("button", { name: "Save view" }));
  await waitFor(() => expect(views.at(-1)?.name).toBe("Night list"));
  views = views.map((view) => (view.key === id(31) ? { ...view, name: "Renamed", revision: 2 } : view));
  await act(() => client.invalidateQueries({ queryKey: ["views"] }));
  failViewReads = true;
  release();
  await waitFor(() => expect(client.getQueryState(["views"])?.status).toBe("error"));
  expect(client.getQueryData(["views"])).toEqual({ views });
  await screen.findByRole("heading", { name: "Renamed", level: 1 });
});

test.each([1280, 390])("Choose another view omits the current newer inbox view at %i px", async (pixels) => {
  width = pixels;
  views.push({ ...evening, definition: { version: 3 } });
  localStorage.setItem("recense:inbox-view", evening.key);
  mount("/");
  await screen.findByText("This view needs a newer recense.");
  fireEvent.click(button("Choose another view"));
  const role = pixels === 390 ? "radio" : "menuitemradio";
  await screen.findByRole(role, { name: "Reviews" });
  expect(screen.queryByRole(role, { name: "Evening" })).toBeNull();
});

test("Items keeps tag names in chips and the picker after a failed tags refetch", async () => {
  mount(url);
  await screen.findByRole("button", { name: "Tag is evening" });
  fetchMock.mockResolvedValueOnce(Response.error());
  await act(async () => {
    await client.invalidateQueries({ queryKey: ["tags"] });
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(client.getQueryState(["tags"])?.status).toBe("error");
  fireEvent.click(button("Tag is evening"));
  expect(await screen.findByRole("menuitemcheckbox", { name: "weekend" })).toBeTruthy();
});

test("a missing view in the loaded inbox list stays unavailable after a failed refetch", async () => {
  localStorage.setItem("recense:inbox-view", evening.key);
  mount("/");
  await screen.findByText("This view is unavailable.");
  failViewReads = true;
  await act(async () => {
    await client.invalidateQueries({ queryKey: ["views"] });
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(client.getQueryState(["views"])?.status).toBe("error");
  expect(screen.getByText("This view is unavailable.")).toBeTruthy();
});

test.each(["newer", "runnable"])(
  "the first query after a %s inbox definition changes uses the current search",
  async (initial) => {
    views.push(initial === "newer" ? { ...evening, definition: { version: 3 } } : evening);
    localStorage.setItem("recense:inbox-view", evening.key);
    mount("/");
    if (initial === "newer") await screen.findByText("This view needs a newer recense.");
    else await findRow(1);
    fireEvent.change(screen.getByRole("textbox", { name: "Search items" }), { target: { value: "Parcel" } });
    const changed = { ...definition, limit: 10 };
    views = [...BUILT_IN_VIEWS, { ...evening, definition: changed, revision: 2 }];
    await act(() => client.invalidateQueries({ queryKey: ["views"] }));
    await waitFor(() =>
      expect(requests.find((request) => request.definition.limit === 10)).toEqual({
        definition: changed,
        search: "Parcel",
      }),
    );
  },
);

test.each(["after deletion", "on a fresh mount"])(
  "a missing view's draft names machines %s and follows renames",
  async (when) => {
    const garden = { id: id(21), name: "Garden" };
    machines = [garden];
    const draft = {
      ...allItems,
      where: { field: "machine" as const, op: "is" as const, values: [origin.id, garden.id] },
    };
    if (when === "after deletion") views.push(evening);
    mount(`${eveningUrl}#${encodeItemFilters(draft, 1)}`);
    if (when === "after deletion") {
      await findRow(1);
      views = [...BUILT_IN_VIEWS];
      await act(() => client.invalidateQueries({ queryKey: ["views"] }));
    }
    await screen.findByText("This view is unavailable.");
    fireEvent.click(button("Save as view…"));
    const dialog = within(await screen.findByRole("alertdialog"));
    await waitFor(() => expect(dialog.getByRole("listitem").textContent).toBe("Machine is Workshop or Garden"));
    machines = [{ ...garden, name: "Studio" }];
    await act(() => client.invalidateQueries({ queryKey: ["items"] }));
    await waitFor(() => expect(dialog.getByRole("listitem").textContent).toBe("Machine is Workshop or Studio"));
  },
);
