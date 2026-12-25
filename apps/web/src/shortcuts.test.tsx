import {
  BUILT_IN_VIEWS,
  type InboxItem,
  inboxItemMatcher,
  type KeySetting,
  KeysSetting,
  type RevisionView,
  type SettingsView,
  SHORTCUT_DEFAULTS,
  type ShortcutCommand,
} from "@recense/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterContextProvider } from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "./App.tsx";
import { adjacentInboxItem, inboxSections, inboxSequence } from "./lib/inbox-list.ts";
import { defaultLayout, layoutStore } from "./lib/layout-store.ts";
import { shortcutGroups, shortcutLabels } from "./lib/shortcuts.ts";
import { ShortcutProvider, useJumpShortcuts, useShortcut, useShortcutRunner } from "./lib/use-shortcut.tsx";
import { createWebRouter } from "./router.tsx";
import { stubResizeObserver } from "./test/resize.ts";
import { selectReviewAction } from "./test/review-actions.ts";
import { tabTo } from "./test/tab-to.ts";

const ids = [
  "11111111-1111-4111-8111-111111111111",
  "22222222-2222-4222-8222-222222222222",
  "33333333-3333-4333-8333-333333333333",
] as const;
const items: InboxItem[] = ids.map((id, index) => ({
  id,
  title: `Review ${index + 1}`,
  origin: { id: ids[0], name: "Workshop" },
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
  kind: index === 2 ? "publish" : "review",
}));
const initialRevision: RevisionView = {
  seq: 1,
  base: null,
  head: null,
  main: null,
  viewedTopics: [],
  writeupEmpty: false,
  topics: [],
  files: ["a.txt", "b.txt"].map((path, order) => ({
    id: order === 0 ? ids[0] : ids[1],
    path,
    order,
    oldPath: null,
    role: "diff",
    status: "modified",
    topic: null,
    mediaType: "text/plain",
    flag: "binary",
    hasOld: false,
    hasNew: false,
  })),
  writeup: { sections: [{ key: "overview", label: "Overview", topic: null, blocks: [] }] },
  docs: [{ path: "plan.md", kind: "markdown", blocks: [] }],
  threads: [],
  changedBlocks: [],
};
const defaultSettings = (): SettingsView => ({
  approvedActiveHours: { value: 12, source: "default", default: 12, file: null, override: null, fileError: false },
  approvedActiveLimit: { value: 5, source: "default", default: 5, file: null, override: null, fileError: false },
  doneDays: { value: 14, source: "default", default: 14, file: null, override: null, fileError: false },
  keys: KeysSetting.parse({
    commands: Object.fromEntries(
      Object.entries(SHORTCUT_DEFAULTS).map(([command, key]) => [
        command,
        { value: key, default: key, source: "default", fileError: false, clashWith: null },
      ]),
    ),
    fileError: false,
  }),
  serverTime: new Date().toISOString(),
});
let client: QueryClient;
let settings: SettingsView;
let revision: RevisionView;
let inbox: InboxItem[];
let width: number;
let patchReply: Promise<Response> | undefined;
let settingsReply: Promise<Response> | undefined;
let fetcher: ReturnType<typeof vi.fn<(path: string, init?: RequestInit) => Promise<Response>>>;
beforeEach(() => {
  width = 1280;
  localStorage.clear();
  layoutStore.update(defaultLayout);
  settings = defaultSettings();
  revision = structuredClone(initialRevision);
  inbox = structuredClone(items);
  patchReply = undefined;
  settingsReply = undefined;
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: width >= Number(query.match(/\d+/)?.[0]),
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("em-diff-pane") ? new DOMRect(0, 0, 900, 600) : new DOMRect();
  });
  fetcher = vi.fn(async (path, init) => {
    if (path === "/api/v1/views") return Response.json({ views: BUILT_IN_VIEWS });
    if (path === "/api/v1/session") return new Response(null, { status: 204 });
    if (path === "/api/v1/settings") {
      if (init?.method === "PATCH") {
        if (patchReply) return patchReply;
        const body = JSON.parse(String(init.body));
        if (body.approvedActiveHours !== undefined) {
          const old = settings.approvedActiveHours;
          settings.approvedActiveHours = {
            ...old,
            override: body.approvedActiveHours,
            value: body.approvedActiveHours ?? old.file ?? old.default,
            source: body.approvedActiveHours !== null ? "override" : old.file !== null ? "file" : "default",
          };
        }
        for (const command of Object.keys(body.keys ?? {}) as ShortcutCommand[]) {
          const old = settings.keys.commands[command];
          const binding = body.keys[command];
          if (binding === null) {
            const { override: _, ...rest } = old;
            settings.keys.commands[command] = {
              ...rest,
              value: old.file !== undefined ? old.file : old.default,
              source: old.file !== undefined ? "file" : "default",
            };
          } else
            settings.keys.commands[command] = { ...old, value: binding.key, override: binding.key, source: "override" };
        }
      } else if (settingsReply) return settingsReply;
      return Response.json(settings);
    }
    if (path === "/api/v1/done") return Response.json({ items: [], more: false, total: 0, machines: [], projects: [] });
    if (path === "/api/v1/bin") return Response.json({ items: [], more: false, total: 0, version: "a".repeat(64) });
    if (path === "/api/v1/reviews")
      return Response.json({
        items: inbox,
        approvedActiveHours: 12,
        approvedActiveLimit: 5,
        serverTime: new Date().toISOString(),
      });
    if (path.endsWith("/viewed")) {
      const body = JSON.parse(String(init?.body));
      revision = {
        ...revision,
        files: revision.files.map((file) =>
          body.paths.includes(file.path) ? { ...file, viewed: body.viewed ? "viewed" : undefined } : file,
        ),
      };
      return new Response(null, { status: 204 });
    }
    if (path.endsWith("/threads")) return new Response(null, { status: 201 });
    if (path.includes("/revisions/")) return Response.json(revision);
    const item =
      inbox.find((item) => path === `/api/v1/reviews/${item.id}`) ??
      (path === `/api/v1/reviews/${ids[0]}` ? items[0] : undefined);
    if (item) return Response.json({ ...item, revisions: [{ seq: 1, createdAt: item.updatedAt }] });
    throw new Error(`Unexpected request: ${path}`);
  });
  vi.stubGlobal("fetch", fetcher);
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  layoutStore.update({ fileOrder: "topics" });
});
function mount(path = `/r/${ids[0]}`) {
  const history = createMemoryHistory({ initialEntries: [path] });
  render(
    <StrictMode>
      <App queryClient={client} history={history} />
    </StrictMode>,
  );
  return history;
}
const press = (key: string, options: KeyboardEventInit = {}, target: HTMLElement = document.body) => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
  fireEvent(target, event);
  return event;
};
const ready = () => screen.findByRole("button", { name: "Approve revision 1" });
const writes = (method?: string) =>
  fetcher.mock.calls.filter(([, init]) => (method ? init?.method === method : init?.method && init.method !== "GET"));
const row = (command: ShortcutCommand) => within(screen.getByRole("group", { name: shortcutLabels[command] }));
const openSettings = async () => {
  mount("/settings");
  await screen.findByRole("heading", { name: "Keyboard shortcuts" });
};
const change = (command: ShortcutCommand) => {
  const button = row(command).getByRole("button", { name: "Change" });
  fireEvent.click(button);
  expect(document.activeElement).toBe(button);
  return button;
};

function ReviewCommands({ approve, jump }: { approve: () => boolean; jump: (index: number) => void }) {
  useShortcut("review.approve", approve);
  useJumpShortcuts(jump);
  return null;
}

test("review and app shortcuts stay available together", () => {
  const approve = vi.fn(() => true);
  const jump = vi.fn();
  const next = vi.fn(() => true);
  const router = createWebRouter(createMemoryHistory({ initialEntries: ["/"] }));
  const { result } = renderHook(
    () => {
      useShortcut("inbox.next", next);
      return useShortcutRunner();
    },
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>
          <RouterContextProvider router={router}>
            <ShortcutProvider>
              <ReviewCommands approve={approve} jump={jump} />
              {children}
            </ShortcutProvider>
          </RouterContextProvider>
        </QueryClientProvider>
      ),
    },
  );
  for (const command of ["review.approve", "inbox.jump1"] as const) {
    expect(result.current.available().has(command)).toBe(true);
    expect(result.current.run(command)).toBe(true);
  }
  expect(approve).toHaveBeenCalledOnce();
  expect(jump).toHaveBeenCalledOnce();
  expect(result.current.available().has("inbox.next")).toBe(true);
  expect(result.current.run("inbox.next")).toBe(true);
  expect(next).toHaveBeenCalledOnce();
});

test("shared inbox sections preserve filters, expiry, Done sorting, expansion and link order", () => {
  const now = Date.parse("2026-11-12T12:00:00.000Z");
  const base = items[0] as InboxItem;
  const list: InboxItem[] = [
    { ...base, id: "active", title: "Active", project: "One" },
    { ...base, id: "moved", movedTo: "https://example.com/review", project: "One" },
    { ...base, id: "snoozed", list: "snoozed", title: "Needle" },
    { ...base, id: "done-b", list: "done", title: "Needle", updatedAt: "2026-11-11T00:00:00.000Z" },
    { ...base, id: "done-a", list: "done", title: "Needle", updatedAt: "2026-11-11T00:00:00.000Z" },
    {
      ...base,
      id: "expired",
      title: "Needle",
      activeUntil: "2026-11-12T11:00:00.000Z",
      updatedAt: "2026-11-12T10:00:00.000Z",
    },
    { ...base, id: "pub", kind: "publish", title: "Published" },
    { ...base, id: "waiting-pub", kind: "publish", agentWaiting: true, title: "Waiting" },
  ];
  const original = structuredClone(list);
  const order = (options: Parameters<typeof inboxSections>[2]) =>
    inboxSequence(inboxSections(list, now, options)).map((item) => item.id);
  expect(order({})).toEqual(["active", "pub", "waiting-pub"]);
  expect(order({ matches: inboxItemMatcher(BUILT_IN_VIEWS[1].definition.where) })).toEqual(["active", "waiting-pub"]);
  expect(order({ matches: inboxItemMatcher(BUILT_IN_VIEWS[2].definition.where) })).toEqual(["pub", "waiting-pub"]);
  expect(order({ filter: "One" })).toEqual(["active"]);
  expect(order({ filter: "absent" })).toEqual([]);
  expect(order({ filter: "NEEDLE" })).toEqual(["snoozed", "expired", "done-a", "done-b"]);
  expect(order({ open: { snoozed: true, done: true } })).toEqual([
    "active",
    "pub",
    "waiting-pub",
    "snoozed",
    "expired",
    "done-a",
    "done-b",
  ]);
  expect(list).toEqual(original);
  expect(adjacentInboxItem(items, "missing", 1)?.id).toBe(ids[0]);
  expect(adjacentInboxItem(items, "missing", -1)?.id).toBe(ids[2]);
});

test.each([false, true])("j/k navigate the rendered inbox sequence (collapsed=%s)", async (collapsed) => {
  layoutStore.update({ inboxCollapsed: collapsed });
  const history = mount();
  await ready();
  await waitFor(() => expect(client.getQueryData(["inbox"])).toBeTruthy());
  expect(press("j").defaultPrevented).toBe(true);
  await screen.findByRole("heading", { name: "Review 2", level: 1 });
  expect(history.location.pathname).toBe(`/r/${ids[1]}`);
  expect(history.location.search).toBe("?rev=1");
  press("k");
  await screen.findByRole("heading", { name: "Review 1", level: 1 });
  expect(history.location.pathname).toBe(`/r/${ids[0]}`);
  expect(press("k").defaultPrevented).toBe(false);
});
test.each(["j", "k"])(
  "%s opens the shown rail row even when its section was folded in the stored view",
  async (key) => {
    localStorage.setItem("recense:inbox-view", "pubs");
    inbox[2] = { ...(inbox[2] as InboxItem), list: "done" };
    layoutStore.update({ inboxCollapsed: true });
    mount();
    await ready();
    press(key);
    await screen.findByRole("heading", { name: "Review 3", level: 1 });
  },
);
test("inbox j/k focus row links, skip moved rows and scroll; f opens the checked view menu", async () => {
  inbox[1] = { ...(inbox[1] as InboxItem), movedTo: "https://example.com/review" };
  const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
  const history = mount("/");
  const first = await screen.findByRole("link", { name: /Review 1/ });
  const last = screen.getByRole("link", { name: /Review 3/ });
  press("j");
  expect(document.activeElement).toBe(first);
  press("j");
  expect(document.activeElement).toBe(last);
  press("k");
  expect(document.activeElement).toBe(first);
  act(() => first.blur());
  press("k");
  expect(document.activeElement).toBe(last);
  expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
  expect(history.location.pathname).toBe("/");
  press("f");
  const menu = within(await screen.findByRole("menu"));
  expect(menu.getByRole("menuitemradio", { name: "All", checked: true })).toBeTruthy();
  fireEvent.click(menu.getByRole("menuitemradio", { name: "Reviews" }));
  expect(localStorage.getItem("recense:inbox-view")).toBe("reviews");
});
test("mounted inbox j follows its text filter into the Done section", async () => {
  inbox[2] = { ...(inbox[2] as InboxItem), list: "done" };
  mount();
  await ready();
  const input = screen.getByRole("textbox", { name: "Search items" });
  fireEvent.change(input, { target: { value: "Review 3" } });
  press("j");
  await screen.findByRole("heading", { name: "Review 3", level: 1 });
});
test.each(["inbox", "open", "collapsed", "tablet"])("/ focuses the inbox field (%s)", async (mode) => {
  if (mode === "tablet") width = 900;
  layoutStore.update({ inboxCollapsed: mode === "collapsed" });
  mount(mode === "inbox" ? "/" : undefined);
  if (mode === "inbox") await screen.findByRole("link", { name: /Review 1/ });
  else await ready();
  press("/");
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Search items" })));
  if (mode === "tablet") expect(screen.getByRole("dialog", { name: "Inbox" })).toBeTruthy();
});
test("u returns to the inbox and declines on the inbox", async () => {
  const history = mount();
  await ready();
  press("u");
  await screen.findByRole("heading", { name: "Inbox", level: 1 });
  expect(history.location.pathname).toBe("/");
  expect(press("u").defaultPrevented).toBe(false);
});
test("tabs follow their visibility and 5 only works in Tabs mode", async () => {
  layoutStore.update({ pane: { desktop: "split", tablet: "tabs" } });
  const history = mount();
  await ready();
  expect(press("5").defaultPrevented).toBe(false);
  for (const [key, tab] of [
    ["2", "files"],
    ["3", "docs"],
    ["4", "comments"],
    ["1", "writeup"],
  ] as const) {
    press(key);
    await waitFor(() => expect(history.location.search).toContain(`tab=${tab}`));
  }
  act(() => layoutStore.update({ pane: { ...defaultLayout.pane, desktop: "tabs" } }));
  press("5");
  await waitFor(() => expect(history.location.search).toContain("tab=diff"));
});
const tabTools = () => document.querySelector<HTMLElement>(".em-review-tabs .em-tab-tools");
test("in Tabs mode the Diff tab's toolbar joins the tab row and its controls work", async () => {
  layoutStore.update({ pane: { desktop: "tabs", tablet: "tabs" }, notes: true, wrap: false, diffStyle: "split" });
  mount(`/r/${ids[0]}?tab=diff`);
  await ready();
  const group = await screen.findByRole("radiogroup", { name: "Diff layout" });
  const pane = screen.getByTestId("diff-pane");
  expect(tabTools()?.contains(group)).toBe(true);
  // Happy DOM cannot lay out; the row's wrapping classes are what a unit test can hold.
  const row = document.querySelector<HTMLElement>(".em-review-tabs");
  const tablist = screen.getByRole("tablist", { name: "Reading tabs" });
  expect(row?.classList.contains("flex-wrap")).toBe(true);
  expect(tablist.classList.contains("flex-[999_1_auto]")).toBe(true);
  expect(tablist.classList.contains("min-w-0")).toBe(true);
  expect(tablist.parentElement).toBe(row);
  expect(tablist.nextElementSibling).toBe(tabTools());
  expect(tabTools()?.parentElement).toBe(row);
  expect(document.querySelectorAll("[data-diff-toolbar]")).toHaveLength(1);
  expect(tabTools()?.querySelector("[data-diff-toolbar]")).not.toBeNull();
  expect(pane.querySelector("[data-diff-toolbar]")).toBeNull();
  expect(pane.querySelector(".em-diff-pane")?.hasAttribute("data-toolbar")).toBe(false);
  const tools = within(tabTools() as HTMLElement);
  fireEvent.click(tools.getByRole("button", { name: "Agent notes" }));
  expect(layoutStore.getSnapshot().notes).toBe(false);
  fireEvent.click(tools.getByRole("radio", { name: "Unified" }));
  expect(layoutStore.getSnapshot().diffStyle).toBe("unified");
  fireEvent.click(tools.getByRole("button", { name: "Wrap" }));
  expect(layoutStore.getSnapshot().wrap).toBe(true);
  const scroll = vi.spyOn(pane, "scrollTo").mockImplementation(() => {});
  fireEvent.keyDown(tools.getByRole("button", { name: "0 topics · 2 files" }), { key: "ArrowDown" });
  const menu = await screen.findByRole("menu");
  fireEvent.click(within(menu).getByRole("menuitem", { name: "b.txt" }));
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  expect(scroll).toHaveBeenCalled();
  fireEvent.click(screen.getByRole("tab", { name: "Writeup" }));
  await waitFor(() => expect(tabTools()).toBeNull());
});
test("in Split mode the toolbar stays inside the diff pane", async () => {
  layoutStore.update({ pane: { desktop: "split", tablet: "tabs" } });
  mount();
  await ready();
  const pane = screen.getByTestId("diff-pane");
  await within(pane).findByRole("radiogroup", { name: "Diff layout" });
  expect(pane.querySelector(".em-diff-pane [data-diff-toolbar]")).not.toBeNull();
  expect(pane.querySelector(".em-diff-pane")?.hasAttribute("data-toolbar")).toBe(true);
  expect(document.querySelector(".em-review-tabs .em-tab-tools")).toBeNull();
});
test("on a phone the Diff tab's More menu holds the file jump and Agent notes", async () => {
  width = 390;
  layoutStore.update({ notes: true });
  mount(`/r/${ids[0]}?tab=diff`);
  await screen.findByRole("button", { name: "Approve" });
  const pane = await screen.findByTestId("diff-pane");
  await within(pane).findByRole("button", { name: "Mark a.txt as viewed" });
  expect(document.querySelector("[data-diff-toolbar]")).toBeNull();
  const openMore = async () => {
    fireEvent.keyDown(screen.getByRole("button", { name: "More" }), { key: "ArrowDown" });
    return within(await screen.findByRole("menu"));
  };
  const closeMore = async () => {
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  };
  let menu = await openMore();
  expect(menu.getByText("0 topics · 2 files")).toBeTruthy();
  expect(menu.getByRole("menuitemradio", { name: "A to Z" })).toBeTruthy();
  expect(menu.getByRole("menuitem", { name: "a.txt" })).toBeTruthy();
  expect(menu.getByRole("menuitem", { name: "b.txt" })).toBeTruthy();
  expect(menu.getByRole("menuitemradio", { name: "Hide" })).toBeTruthy();
  const wrapRadio = menu.getByRole("menuitemradio", { name: "Wrap" });
  const showRadio = menu.getByRole("menuitemradio", { name: "Show" });
  expect(wrapRadio.compareDocumentPosition(showRadio) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(menu.getByRole("menuitemradio", { name: "Hide" }));
  await waitFor(() => expect(layoutStore.getSnapshot().notes).toBe(false));
  await closeMore();
  menu = await openMore();
  fireEvent.click(menu.getByRole("menuitemradio", { name: "Show" }));
  await waitFor(() => expect(layoutStore.getSnapshot().notes).toBe(true));
  await closeMore();
  const scroll = vi.spyOn(pane, "scrollTo").mockImplementation(() => {});
  menu = await openMore();
  fireEvent.click(menu.getByRole("menuitem", { name: "b.txt" }));
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  expect(scroll).toHaveBeenCalled();
});
test("on a phone the More menu's file jump follows the Diff tab while the app stays mounted", async () => {
  width = 390;
  const history = mount(`/r/${ids[0]}?tab=diff`);
  await screen.findByRole("button", { name: "Approve" });
  const pane = await screen.findByTestId("diff-pane");
  await within(pane).findByRole("button", { name: "Mark a.txt as viewed" });
  const openMore = async () => {
    fireEvent.keyDown(screen.getByRole("button", { name: "More" }), { key: "ArrowDown" });
    return within(await screen.findByRole("menu"));
  };
  const closeMore = async () => {
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  };
  let menu = await openMore();
  expect(menu.getByText("0 topics · 2 files")).toBeTruthy();
  expect(menu.getByRole("menuitemradio", { name: "A to Z" })).toBeTruthy();
  expect(menu.getByRole("menuitemradio", { name: "Hide" })).toBeTruthy();
  await closeMore();
  fireEvent.click(screen.getByRole("link", { name: /Writeup/ }));
  await waitFor(() => expect(history.location.search).toContain("tab=writeup"));
  await waitFor(() => expect(screen.queryByTestId("diff-pane")).toBeNull());
  menu = await openMore();
  expect(menu.queryByText("0 topics · 2 files")).toBeNull();
  expect(menu.queryByRole("menuitemradio", { name: "A to Z" })).toBeNull();
  expect(menu.queryByRole("menuitemradio", { name: "Hide" })).toBeNull();
  expect(menu.queryByRole("menuitemradio", { name: "Show" })).toBeNull();
  expect(menu.getByRole("menuitemradio", { name: "Wrap" })).toBeTruthy();
  await closeMore();
  fireEvent.click(screen.getByRole("link", { name: /Diff/ }));
  await waitFor(() => expect(history.location.search).toContain("tab=diff"));
  await within(await screen.findByTestId("diff-pane")).findByRole("button", { name: "Mark a.txt as viewed" });
  menu = await openMore();
  expect(menu.getByText("0 topics · 2 files")).toBeTruthy();
  expect(menu.getByRole("menuitem", { name: "a.txt" })).toBeTruthy();
  expect(menu.getByRole("menuitemradio", { name: "Hide" })).toBeTruthy();
});
test("on a phone the More menu switches the File order", async () => {
  width = 390;
  layoutStore.update({ fileOrder: "topics" });
  mount(`/r/${ids[0]}?tab=diff`);
  await screen.findByRole("button", { name: "Approve" });
  const pane = await screen.findByTestId("diff-pane");
  await within(pane).findByRole("button", { name: "Mark a.txt as viewed" });
  fireEvent.keyDown(screen.getByRole("button", { name: "More" }), { key: "ArrowDown" });
  const menu = () => within(screen.getByRole("menu"));
  await screen.findByRole("menu");
  expect(menu().getByText("0 topics · 2 files")).toBeTruthy();
  expect(menu().getByText("Other changes")).toBeTruthy();
  fireEvent.click(menu().getByRole("menuitemradio", { name: "A to Z" }));
  await waitFor(() => expect(layoutStore.getSnapshot().fileOrder).toBe("path"));
  await waitFor(() => expect(menu().getByText("2 files")).toBeTruthy());
  expect(menu().queryByText("0 topics · 2 files")).toBeNull();
  expect(menu().queryByText("Other changes")).toBeNull();
  fireEvent.click(menu().getByRole("menuitemradio", { name: "Topics" }));
  await waitFor(() => expect(layoutStore.getSnapshot().fileOrder).toBe("topics"));
  await waitFor(() => expect(menu().getByText("0 topics · 2 files")).toBeTruthy());
  expect(menu().getByText("Other changes")).toBeTruthy();
});
test("on a phone the Writeup tab's More menu has no file jump or Agent notes", async () => {
  width = 390;
  mount(`/r/${ids[0]}?tab=writeup`);
  await screen.findByRole("button", { name: "Approve" });
  fireEvent.keyDown(screen.getByRole("button", { name: "More" }), { key: "ArrowDown" });
  const menu = within(await screen.findByRole("menu"));
  expect(menu.queryByText("0 topics · 2 files")).toBeNull();
  expect(menu.queryByRole("menuitemradio", { name: "A to Z" })).toBeNull();
  expect(menu.queryByRole("menuitemradio", { name: "Hide" })).toBeNull();
  expect(menu.getByRole("menuitemradio", { name: "Wrap" })).toBeTruthy();
});
test("hidden reading tabs let their keys through", async () => {
  revision = { ...revision, writeupEmpty: true, docs: [], files: [] };
  mount();
  await ready();
  for (const key of ["1", "2", "3", "5", "n", "p", "v"]) expect(press(key).defaultPrevented).toBe(false);
});
test("v in a Files row toggles only that row, ahead of the diff handler", async () => {
  mount();
  await ready();
  press("2");
  const file = await screen.findByRole("button", { name: /^Open diff for b.txt/ });
  act(() => file.focus());
  expect(press("v", {}, file).defaultPrevented).toBe(true);
  await waitFor(() => expect(writes("PUT")).toHaveLength(1));
  expect(JSON.parse(String(writes("PUT")[0]?.[1]?.body))).toEqual({ revision: 1, paths: ["b.txt"], viewed: true });
  expect(writes("PUT")[0]?.[0]).toBe(`/api/v1/reviews/${ids[0]}/viewed`);
});
test("n/p use file order and the toolbar jump; v uses the current file; hidden diff declines", async () => {
  layoutStore.update({ pane: { desktop: "split", tablet: "tabs" } });
  mount();
  await ready();
  const pane = screen.getByTestId("diff-pane");
  await within(pane).findByRole("button", { name: "Mark a.txt as viewed" });
  const first = document.getElementById(`diff-file-${ids[0]}`) as HTMLElement;
  const second = document.getElementById(`diff-file-${ids[1]}`) as HTMLElement;
  first.style.position = "sticky";
  second.style.position = "sticky";
  const firstBlock = first.closest("[data-diff-file]") as HTMLElement;
  const secondBlock = second.closest("[data-diff-file]") as HTMLElement;
  let position = 0;
  vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (this: HTMLElement) {
    if (this === pane) return new DOMRect(0, 0, 900, 400);
    if (this === firstBlock) return new DOMRect(0, position + 64, 800, 400);
    if (this === secondBlock) return new DOMRect(0, position + 464, 800, 400);
    if (this.hasAttribute("data-diff-toolbar")) return new DOMRect(0, 0, 800, 40);
    if (this.hasAttribute("data-topic-header")) return new DOMRect(0, 40, 800, 24);
    if (this.hasAttribute("data-file-header")) return new DOMRect(0, 64, 800, 32);
    return this.classList.contains("em-diff-pane") ? new DOMRect(0, 0, 900, 600) : new DOMRect();
  });
  Object.defineProperties(pane, {
    scrollHeight: { value: 1200, configurable: true },
    clientHeight: { value: 400, configurable: true },
  });
  const scroll = vi.spyOn(pane, "scrollTo").mockImplementation(() => {});
  // Both headers are visible. V follows the scroll position even when the other mark has focus.
  position = -100;
  const firstMark = within(first).getByRole("button", { name: "Mark a.txt as viewed" });
  const secondMark = within(second).getByRole("button", { name: "Mark b.txt as viewed" });
  fireEvent.scroll(pane);
  await waitFor(() => expect(firstMark.getAttribute("aria-keyshortcuts")).toBe("V"));
  expect(secondMark.hasAttribute("aria-keyshortcuts")).toBe(false);
  tabTo(secondMark);
  const tooltip = await screen.findByRole("tooltip");
  expect(tooltip.textContent).toBe("Mark as viewed");
  position = -400;
  fireEvent(window, new Event("resize"));
  await waitFor(() => expect(tooltip.textContent).toBe("Mark as viewedV"));
  expect(secondMark.getAttribute("aria-keyshortcuts")).toBe("V");
  expect(firstMark.hasAttribute("aria-keyshortcuts")).toBe(false);
  position = -100;
  fireEvent.scroll(pane);
  await waitFor(() => expect(firstMark.getAttribute("aria-keyshortcuts")).toBe("V"));
  expect(secondMark.hasAttribute("aria-keyshortcuts")).toBe(false);
  tabTo(firstMark);
  expect((await screen.findByRole("tooltip")).textContent).toBe("Mark as viewedV");
  act(() => firstMark.blur());
  // Content above the first file fills the viewport: only n has a destination.
  position = 450;
  expect(press("p").defaultPrevented).toBe(false);
  expect(press("v").defaultPrevented).toBe(false);
  expect(writes("PUT")).toHaveLength(0);
  expect(press("n").defaultPrevented).toBe(true);
  expect(scroll).toHaveBeenLastCalledWith({ top: 442, behavior: "instant" });
  position = 0;
  expect(press("p").defaultPrevented).toBe(false);
  scroll.mockClear();
  expect(press("n").defaultPrevented).toBe(true);
  expect(scroll).toHaveBeenCalledWith({ top: 392, behavior: "instant" });
  position = -400;
  expect(press("n").defaultPrevented).toBe(false);
  scroll.mockClear();
  expect(press("p").defaultPrevented).toBe(true);
  expect(scroll).toHaveBeenCalledWith({ top: 0, behavior: "instant" });
  position = -100;
  scroll.mockClear();
  press("p");
  expect(scroll).toHaveBeenCalledWith({ top: 0, behavior: "instant" });
  const mark = within(first).getByRole<HTMLButtonElement>("button", { name: "Mark a.txt as viewed" });
  mark.disabled = true;
  expect(press("v").defaultPrevented).toBe(false);
  mark.disabled = false;
  press("v");
  await waitFor(() => expect(writes("PUT")).toHaveLength(1));
  expect(JSON.parse(String(writes("PUT")[0]?.[1]?.body)).paths).toEqual(["a.txt"]);
  act(() => layoutStore.update({ pane: { ...defaultLayout.pane, desktop: "tabs" } }));
  expect(pane.hidden).toBe(true);
  for (const key of ["n", "p", "v"]) expect(press(key).defaultPrevented).toBe(false);
});
async function mountDiffWithFileAtViewportBottom() {
  layoutStore.update({ pane: { desktop: "split", tablet: "tabs" } });
  mount();
  const pane = await screen.findByTestId("diff-pane");
  const first = await within(pane).findByRole("region", { name: "File a.txt" });
  const second = within(pane).getByRole("region", { name: "File b.txt" });
  for (const header of pane.querySelectorAll<HTMLElement>("[data-file-header]")) header.style.position = "sticky";
  vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (this: HTMLElement) {
    if (this === pane) return new DOMRect(0, 0, 900, 100);
    if (this === first) return new DOMRect(0, 100, 900, 400);
    if (this === second) return new DOMRect(0, 500, 900, 400);
    if (this.hasAttribute("data-diff-toolbar")) return new DOMRect(0, 0, 900, 40);
    if (this.hasAttribute("data-topic-header")) return new DOMRect(0, 40, 900, 70);
    return new DOMRect();
  });
  Object.defineProperties(pane, {
    scrollHeight: { value: 900, configurable: true },
    clientHeight: { value: 100, configurable: true },
  });
  return pane;
}
test("n skips the current file at the viewport bottom under the sticky headers", async () => {
  const pane = await mountDiffWithFileAtViewportBottom();
  const scroll = vi.spyOn(pane, "scrollTo");
  expect(press("n").defaultPrevented).toBe(true);
  expect(scroll).toHaveBeenLastCalledWith({ top: 382, behavior: "instant" });
});
test("a file at the viewport bottom has no V hint and pressing v leaves it unviewed", async () => {
  const pane = await mountDiffWithFileAtViewportBottom();
  const mark = within(pane).getByRole("button", { name: "Mark a.txt as viewed" });
  await act(async () => {
    fireEvent.scroll(pane);
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });
  expect(mark.hasAttribute("aria-keyshortcuts")).toBe(false);
  expect(press("v").defaultPrevented).toBe(false);
  expect(writes("PUT")).toHaveLength(0);
});
test("a scroll refresh stops measuring viewed marks at the first file below the viewport", async () => {
  const paths = ["a.txt", "b.txt", "c.txt", "d.txt"];
  revision.files = paths.map((path, order) => ({
    ...(initialRevision.files[0] as RevisionView["files"][number]),
    id: crypto.randomUUID(),
    path,
    order,
  }));
  mount(`/r/${ids[0]}?tab=diff`);
  const scroll = await screen.findByTestId("diff-pane");
  const second = await within(scroll).findByRole("button", { name: "Mark b.txt as viewed" });
  scroll.getBoundingClientRect = () => new DOMRect(0, 0, 900, 400);
  const measure = vi.fn((index: number) => new DOMRect(0, index * 400 - scroll.scrollTop, 900, 400));
  for (const [index, path] of paths.entries()) {
    const section = within(scroll).getByRole("region", { name: `File ${path}` });
    section.getBoundingClientRect = () => measure(index);
  }
  for (const header of scroll.querySelectorAll<HTMLElement>("[data-file-header]")) header.style.position = "sticky";

  await act(async () => {
    scroll.scrollTop = 400;
    fireEvent.scroll(scroll);
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });
  expect(second.getAttribute("aria-keyshortcuts")).toBe("V");
  expect(measure).toHaveBeenCalledWith(2); // c.txt starts exactly at the viewport bottom.
  expect(measure).not.toHaveBeenCalledWith(3);
});

test("a pane height change moves the viewed shortcut to the file at the reading line", async () => {
  const resize = stubResizeObserver();
  let firstHeight = 400;
  vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute("data-diff-scroll")) return new DOMRect(0, 0, 900, 400);
    if (this.classList.contains("em-diff-pane")) return new DOMRect(0, -100, 900, firstHeight + 400);
    const file = this.closest("[data-diff-file]")?.getAttribute("aria-label");
    if (file === "File a.txt") return new DOMRect(0, -100, 900, firstHeight);
    if (file === "File b.txt") return new DOMRect(0, firstHeight - 100, 900, 400);
    return new DOMRect();
  });
  mount(`/r/${ids[0]}?tab=diff`);
  const scroll = within(await screen.findByTestId("diff-pane"));
  const first = await scroll.findByRole("button", { name: "Mark a.txt as viewed" });
  const second = scroll.getByRole("button", { name: "Mark b.txt as viewed" });
  const pane = first.closest(".em-diff-pane");
  if (!pane) throw new Error("Missing diff pane");
  await waitFor(() => expect(first.getAttribute("aria-keyshortcuts")).toBe("V"));
  expect(second.hasAttribute("aria-keyshortcuts")).toBe(false);

  // Only the first file's height changes. The pane keeps its width and the scroll container stays put.
  firstHeight = 80;
  await act(async () => {
    resize(pane, pane.getBoundingClientRect());
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });
  expect(second.getAttribute("aria-keyshortcuts")).toBe("V");
  expect(first.hasAttribute("aria-keyshortcuts")).toBe(false);
});

test("n/p walk A to Z after switching from a different topic order", async () => {
  layoutStore.update({ pane: { desktop: "split", tablet: "tabs" } });
  revision.topics = [
    { slug: "first", title: "First", importance: 10, summary: "" },
    { slug: "second", title: "Second", importance: 20, summary: "" },
  ];
  revision.files = ["c.txt", "a.txt", "b.txt"].map((path, order) => ({
    ...(initialRevision.files[0] as RevisionView["files"][number]),
    id: ids[order] ?? ids[0],
    path,
    order,
    topic: order === 0 ? "first" : "second",
  }));
  mount();
  await ready();
  const pane = screen.getByTestId("diff-pane");
  await within(pane).findByRole("button", { name: "Mark c.txt as viewed" });
  const headers = () => [...pane.querySelectorAll<HTMLElement>("[data-file-header]")];
  expect(headers().map((header) => header.id)).toEqual(ids.map((id) => `diff-file-${id}`));
  fireEvent.keyDown(screen.getByRole("button", { name: "2 topics · 3 files" }), { key: "ArrowDown" });
  const menu = await screen.findByRole("menu");
  fireEvent.click(within(menu).getByRole("menuitemradio", { name: "A to Z" }));
  fireEvent.keyDown(menu, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  expect(layoutStore.getSnapshot().fileOrder).toBe("path");
  const ordered = headers();
  expect(ordered.map((header) => header.id)).toEqual([ids[1], ids[2], ids[0]].map((id) => `diff-file-${id}`));
  const blocks = ordered.map((header) => {
    header.style.position = "sticky";
    return header.closest("[data-diff-file]");
  });
  vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (this: HTMLElement) {
    if (this === pane || this.classList.contains("em-diff-pane")) return new DOMRect(0, 100, 900, 600);
    const index = blocks.indexOf(this);
    if (index !== -1) return new DOMRect(0, 148 + index * 180, 800, 180);
    if (this.hasAttribute("data-diff-toolbar")) return new DOMRect(0, 100, 800, 40);
    if (this.hasAttribute("data-file-header")) return new DOMRect(0, 140, 800, 32);
    return new DOMRect();
  });
  Object.defineProperties(pane, {
    scrollHeight: { value: 1200, configurable: true },
    clientHeight: { value: 600, configurable: true },
  });
  const scroll = vi.spyOn(pane, "scrollTo").mockImplementation(() => {});
  expect(press("p").defaultPrevented).toBe(false);
  for (const [key, top] of [
    ["n", 180],
    ["n", 360],
    ["p", 180],
    ["p", 0],
  ] as const) {
    scroll.mockClear();
    expect(press(key).defaultPrevented).toBe(true);
    expect(scroll).toHaveBeenLastCalledWith({ top, behavior: "instant" });
  }
  expect(press("p").defaultPrevented).toBe(false);
});
test("short files that cannot scroll keep the last keyboard destination for n and v", async () => {
  layoutStore.update({ pane: { desktop: "split", tablet: "tabs" } });
  mount();
  await ready();
  const pane = screen.getByTestId("diff-pane");
  await within(pane).findByRole("button", { name: "Mark a.txt as viewed" });
  const first = document.getElementById(`diff-file-${ids[0]}`) as HTMLElement;
  const second = document.getElementById(`diff-file-${ids[1]}`) as HTMLElement;
  const firstBlock = first.closest("[data-diff-file]");
  const secondBlock = second.closest("[data-diff-file]");
  // Neither header can reach the viewport top, and both complete sections fit without scrolling.
  vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (this: HTMLElement) {
    if (this === pane || this.classList.contains("em-diff-pane")) return new DOMRect(0, 100, 900, 600);
    if (this === first) return new DOMRect(0, 164, 800, 32);
    if (this === second) return new DOMRect(0, 364, 800, 32);
    if (this === firstBlock) return new DOMRect(0, 164, 800, 200);
    if (this === secondBlock) return new DOMRect(0, 364, 800, 200);
    if (this.hasAttribute("data-diff-toolbar")) return new DOMRect(0, 100, 800, 40);
    if (this.hasAttribute("data-topic-header")) return new DOMRect(0, 140, 800, 24);
    return new DOMRect();
  });
  Object.defineProperties(pane, {
    scrollHeight: { value: 600, configurable: true },
    clientHeight: { value: 600, configurable: true },
  });
  const scroll = vi.spyOn(pane, "scrollTo").mockImplementation(() => {});
  expect(press("p").defaultPrevented).toBe(false);
  expect(press("n").defaultPrevented).toBe(true);
  expect(scroll).toHaveBeenCalledWith({ top: 0, behavior: "instant" });
  // A scroll event from the jump must not forget its destination.
  fireEvent.scroll(pane);
  scroll.mockClear();
  expect(press("n").defaultPrevented).toBe(false);
  expect(scroll).not.toHaveBeenCalled();
  expect(press("v").defaultPrevented).toBe(true);
  await waitFor(() => expect(writes("PUT")).toHaveLength(1));
  expect(JSON.parse(String(writes("PUT")[0]?.[1]?.body))).toEqual({ revision: 1, paths: ["b.txt"], viewed: true });
});
test("opening a short file from Files replaces the keyboard destination for v", async () => {
  layoutStore.update({ pane: { desktop: "split", tablet: "tabs" } });
  const history = mount();
  await ready();
  const pane = screen.getByTestId("diff-pane");
  await within(pane).findByRole("button", { name: "Mark a.txt as viewed" });
  const first = document.getElementById(`diff-file-${ids[0]}`) as HTMLElement;
  const second = document.getElementById(`diff-file-${ids[1]}`) as HTMLElement;
  const firstBlock = first.closest("[data-diff-file]");
  const secondBlock = second.closest("[data-diff-file]");
  // Neither header can reach the viewport top, and both complete sections fit without scrolling.
  vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (this: HTMLElement) {
    if (this === pane || this.classList.contains("em-diff-pane")) return new DOMRect(0, 100, 900, 600);
    if (this === first) return new DOMRect(0, 164, 800, 32);
    if (this === second) return new DOMRect(0, 364, 800, 32);
    if (this === firstBlock) return new DOMRect(0, 164, 800, 200);
    if (this === secondBlock) return new DOMRect(0, 364, 800, 200);
    if (this.hasAttribute("data-diff-toolbar")) return new DOMRect(0, 100, 800, 40);
    if (this.hasAttribute("data-topic-header")) return new DOMRect(0, 140, 800, 24);
    return new DOMRect();
  });
  Object.defineProperties(pane, {
    scrollHeight: { value: 600, configurable: true },
    clientHeight: { value: 600, configurable: true },
  });
  const scroll = vi.spyOn(pane, "scrollTo").mockImplementation(() => {});
  expect(press("n").defaultPrevented).toBe(true);
  expect(scroll).toHaveBeenCalledWith({ top: 0, behavior: "instant" });
  expect(press("n").defaultPrevented).toBe(false);
  press("2");
  const file = await screen.findByRole("button", { name: /^Open diff for a.txt/ });
  act(() => file.focus());
  scroll.mockClear();
  fireEvent.click(file);
  await waitFor(() => expect(history.location.hash).toBe(`#diff-file-${ids[0]}`));
  await waitFor(() => expect(scroll).toHaveBeenCalledWith({ top: 0, behavior: "instant" }));
  press("1");
  await waitFor(() => expect(history.location.search).toContain("tab=writeup"));
  expect(press("v").defaultPrevented).toBe(true);
  await waitFor(() => expect(writes("PUT")).toHaveLength(1));
  expect(JSON.parse(String(writes("PUT")[0]?.[1]?.body))).toEqual({ revision: 1, paths: ["a.txt"], viewed: true });
});
test.each(["wheel", "touchstart", "touchmove", "pointerdown", "PageUp"])(
  "%s forgets the keyboard destination when the reader returns to A with B still visible",
  async (input) => {
    layoutStore.update({ pane: { desktop: "split", tablet: "tabs" } });
    mount();
    await ready();
    const pane = screen.getByTestId("diff-pane");
    await within(pane).findByRole("button", { name: "Mark a.txt as viewed" });
    const first = document.getElementById(`diff-file-${ids[0]}`) as HTMLElement;
    const second = document.getElementById(`diff-file-${ids[1]}`) as HTMLElement;
    first.style.position = "sticky";
    second.style.position = "sticky";
    const firstBlock = first.closest("[data-diff-file]");
    const secondBlock = second.closest("[data-diff-file]");
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (this: HTMLElement) {
      if (this === pane || this.classList.contains("em-diff-pane")) return new DOMRect(0, 100, 900, 400);
      if (this === firstBlock) return new DOMRect(0, 164 - pane.scrollTop, 800, 200);
      if (this === secondBlock) return new DOMRect(0, 364 - pane.scrollTop, 800, 400);
      if (this.hasAttribute("data-diff-toolbar")) return new DOMRect(0, 100, 800, 40);
      if (this.hasAttribute("data-topic-header")) return new DOMRect(0, 140, 800, 24);
      if (this.hasAttribute("data-file-header")) return new DOMRect(0, 164, 800, 32);
      return new DOMRect();
    });
    Object.defineProperties(pane, {
      scrollHeight: { value: 664, configurable: true },
      clientHeight: { value: 400, configurable: true },
    });
    const scroll = vi.spyOn(pane, "scrollTo").mockImplementation(() => {});
    expect(press("n").defaultPrevented).toBe(true);
    expect(scroll).toHaveBeenLastCalledWith({ top: 192, behavior: "instant" });
    pane.scrollTop = 192;
    if (input === "PageUp") press(input, {}, pane);
    else fireEvent(pane, new Event(input, { bubbles: true }));
    pane.scrollTop = 0;
    fireEvent.scroll(pane);
    expect(press("v").defaultPrevented).toBe(true);
    scroll.mockClear();
    expect(press("n").defaultPrevented).toBe(true);
    expect(scroll).toHaveBeenLastCalledWith({ top: 192, behavior: "instant" });
    await waitFor(() => expect(writes("PUT")).toHaveLength(1));
    expect(JSON.parse(String(writes("PUT")[0]?.[1]?.body))).toEqual({ revision: 1, paths: ["a.txt"], viewed: true });
  },
);
test("reader input past B selects C at the top and n goes to D, even with B still partly visible", async () => {
  layoutStore.update({ pane: { desktop: "split", tablet: "tabs" } });
  revision.files = ["a.txt", "b.txt", "c.txt", "d.txt"].map((path, order) => ({
    ...(initialRevision.files[0] as RevisionView["files"][number]),
    id: ids[order] ?? "44444444-4444-4444-8444-444444444444",
    path,
    order,
  }));
  mount();
  await ready();
  const pane = screen.getByTestId("diff-pane");
  await within(pane).findByRole("button", { name: "Mark d.txt as viewed" });
  const blocks = revision.files.map((file) => {
    const header = document.getElementById(`diff-file-${file.id}`) as HTMLElement;
    header.style.position = "sticky";
    return header.closest("[data-diff-file]");
  });
  vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (this: HTMLElement) {
    if (this === pane || this.classList.contains("em-diff-pane")) return new DOMRect(0, 100, 900, 400);
    const index = blocks.indexOf(this);
    if (index !== -1) return new DOMRect(0, 164 + index * 200 - pane.scrollTop, 800, 200);
    if (this.hasAttribute("data-diff-toolbar")) return new DOMRect(0, 100, 800, 40);
    if (this.hasAttribute("data-topic-header")) return new DOMRect(0, 140, 800, 24);
    if (this.hasAttribute("data-file-header")) return new DOMRect(0, 164, 800, 32);
    return new DOMRect();
  });
  Object.defineProperties(pane, {
    scrollHeight: { value: 1200, configurable: true },
    clientHeight: { value: 400, configurable: true },
  });
  const scroll = vi.spyOn(pane, "scrollTo").mockImplementation(() => {});
  expect(press("n").defaultPrevented).toBe(true);
  expect(scroll).toHaveBeenLastCalledWith({ top: 192, behavior: "instant" });
  pane.scrollTop = 192;
  fireEvent.wheel(pane);
  pane.scrollTop = 400;
  fireEvent.scroll(pane);
  scroll.mockClear();
  expect(press("n").defaultPrevented).toBe(true);
  expect(scroll).toHaveBeenLastCalledWith({ top: 592, behavior: "instant" });
});
test("p returns to the current file's header from inside its body after manual scrolling", async () => {
  layoutStore.update({ pane: { desktop: "split", tablet: "tabs" } });
  mount();
  await ready();
  const pane = screen.getByTestId("diff-pane");
  await within(pane).findByRole("button", { name: "Mark a.txt as viewed" });
  const first = document.getElementById(`diff-file-${ids[0]}`) as HTMLElement;
  const second = document.getElementById(`diff-file-${ids[1]}`) as HTMLElement;
  first.style.position = "sticky";
  second.style.position = "sticky";
  const firstBlock = first.closest("[data-diff-file]");
  const secondBlock = second.closest("[data-diff-file]");
  vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (this: HTMLElement) {
    if (this === pane || this.classList.contains("em-diff-pane")) return new DOMRect(0, 100, 900, 400);
    if (this === firstBlock) return new DOMRect(0, 164 - pane.scrollTop, 800, 800);
    if (this === secondBlock) return new DOMRect(0, 964 - pane.scrollTop, 800, 800);
    if (this.hasAttribute("data-diff-toolbar")) return new DOMRect(0, 100, 800, 40);
    if (this.hasAttribute("data-topic-header")) return new DOMRect(0, 140, 800, 24);
    if (this.hasAttribute("data-file-header")) return new DOMRect(0, 164, 800, 32);
    return new DOMRect();
  });
  Object.defineProperties(pane, {
    scrollHeight: { value: 1664, configurable: true },
    clientHeight: { value: 400, configurable: true },
  });
  pane.scrollTop = 1100;
  const scroll = vi.spyOn(pane, "scrollTo").mockImplementation(() => {});
  expect(press("p").defaultPrevented).toBe(true);
  expect(scroll).toHaveBeenLastCalledWith({ top: 792, behavior: "instant" });
  // The remembered second file stops taking priority when the reader scrolls it out of view.
  pane.scrollTop = 100;
  scroll.mockClear();
  expect(press("p").defaultPrevented).toBe(true);
  expect(scroll).toHaveBeenLastCalledWith({ top: 0, behavior: "instant" });
});
test("s focuses instructions; Shift+A asks before approval; z opens snooze choices", async () => {
  mount();
  await ready();
  press("s");
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Instructions" }));
  act(() => (document.activeElement as HTMLElement).blur());
  expect(press("A").defaultPrevented).toBe(false);
  press("A", { shiftKey: true });
  const approve = await screen.findByRole("alertdialog", { name: "Approve revision 1?" });
  expect(writes()).toHaveLength(0);
  expect(press("j").defaultPrevented).toBe(false);
  fireEvent.click(within(approve).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  press("z");
  const snooze = await screen.findByRole("alertdialog", { name: "Snooze this review" });
  expect(within(snooze).getByRole("button", { name: /Until it changes/ })).toBeTruthy();
  expect(writes()).toHaveLength(0);
});
test("disabled approval and unavailable snooze decline", async () => {
  inbox[0] = { ...(inbox[0] as InboxItem), state: "settled" };
  mount();
  await ready();
  expect(press("A", { shiftKey: true }).defaultPrevented).toBe(false);
  expect(press("z").defaultPrevented).toBe(false);
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(writes()).toHaveLength(0);
});
test.each([390, 820, 1280])("a Markdown doc pick occupies the bottom slot at %i px", async (pixels) => {
  width = pixels;
  const block = {
    id: "doc-12345678-87654321",
    section: "doc-12345678",
    kind: "paragraph" as const,
    text: "Markdown seeds",
    html: "<p>Markdown seeds</p>",
  };
  revision.docs = [{ kind: "markdown", path: "plan.md", blocks: [block] }];
  mount(`/r/${ids[0]}?tab=docs&doc=plan.md`);
  const paragraph = await screen.findByText(block.text);
  const tabs = screen.queryByRole("navigation", { name: "Review tabs" });
  const send = screen.queryByRole("region", { name: pixels === 390 ? "Send and approve" : "Send feedback" });
  if (pixels === 390) {
    const stop = paragraph.closest<HTMLElement>("[data-pick-block]");
    if (!stop || !tabs || !send) throw new Error("Missing phone controls");
    act(() => stop.focus());
    expect(send.hidden).toBe(true);
    for (const name of ["Cancel", "Copy link", "Comment"]) {
      act(() => screen.getByRole("button", { name }).focus());
      expect(send.hidden).toBe(true);
    }
    act(() => within(tabs).getByRole("link", { name: "Docs" }).focus());
    expect(send.hidden).toBe(true);
    press("Escape", {}, within(tabs).getByRole("link", { name: "Docs" }));
    expect(screen.getByRole("region", { name: "Send and approve" })).toBe(send);
    act(() => stop.focus());
    expect(send.hidden).toBe(true);
    const field = render(<input aria-label="Search passages" />).getByRole("textbox", { name: "Search passages" });
    act(() => field.focus());
    expect(screen.getByRole("region", { name: "Send and approve" })).toBe(send);
  } else expect(send).toBeNull();
  fireEvent.pointerDown(paragraph, { pointerType: "touch" });
  fireEvent.pointerUp(paragraph, { pointerType: "touch" });
  const bar = screen.getByRole("region", { name: "Comment actions" });
  expect(within(bar).getByText("1 paragraph picked")).toBeTruthy();
  expect(within(bar).getByText(block.text)).toBeTruthy();
  if (pixels === 390) {
    expect(send?.hidden).toBe(true);
    expect(bar.nextElementSibling).toBe(send);
    expect(send?.nextElementSibling).toBe(tabs);
  }
  if (pixels === 820) {
    press("5");
    await waitFor(() => expect(bar.isConnected).toBe(false));
    expect(press("c").defaultPrevented).toBe(false);
  } else {
    fireEvent.click(within(bar).getByRole("button", { name: "Cancel" }));
    expect(bar.isConnected).toBe(false);
    if (pixels === 390) expect(send?.hidden).toBe(false);
  }
});
const linkedParagraph = {
  id: "overview-12345678",
  section: "overview",
  kind: "paragraph" as const,
  text: "Plant seeds",
  html: '<p>Plant <a href="#seeds">seeds</a></p>',
};
async function pickLinkedParagraph() {
  revision.writeup.sections[0]?.blocks.push(linkedParagraph);
  mount();
  const link = await screen.findByRole("link", { name: "seeds" });
  const paragraph = link.closest<HTMLElement>("[data-pick-block]");
  if (!paragraph) throw new Error("Missing pickable paragraph");
  act(() => paragraph.focus());
  return { link, paragraph, bar: screen.getByRole("region", { name: "Comment actions" }) };
}
test("one Escape cancels a comment offer while the header Send tooltip is open", async () => {
  const { bar } = await pickLinkedParagraph();
  const send = screen.getByRole("button", { name: "Send" });
  tabTo(send);
  expect((await screen.findByRole("tooltip")).querySelector("kbd")?.textContent).toBe("S");
  expect(bar.isConnected).toBe(true);
  press("Escape", {}, send);
  expect(bar.isConnected).toBe(false);
});
test("at 390 px a keyboard pick survives the Tab walk through a writeup link to Comment", async () => {
  width = 390;
  const { link, paragraph } = await pickLinkedParagraph();
  const comment = screen.getByRole("button", { name: "Comment" });
  // happy-dom leaves Tab traversal and a button's keyboard-generated click to the test.
  for (const next of [
    link,
    screen.getByRole("button", { name: "Cancel" }),
    screen.getByRole("button", { name: "Copy link" }),
    comment,
  ]) {
    expect(press("Tab", {}, document.activeElement as HTMLElement).defaultPrevented).toBe(false);
    act(() => next.focus());
    expect(paragraph.hasAttribute("data-picked")).toBe(true);
    expect(screen.queryByRole("region", { name: "Send and approve" })).toBeNull();
  }
  expect(press("Enter", {}, comment).defaultPrevented).toBe(false);
  fireEvent.click(comment, { detail: 0 });
  const editor = await screen.findByRole("textbox", { name: "Comment" });
  expect(editor.closest("form")?.querySelector("mark")?.textContent).toBe(linkedParagraph.text);
  expect(document.activeElement).toBe(editor);
});

test("C on a link comments on the shown pick after a cancelled pointer press", async () => {
  const { link, bar } = await pickLinkedParagraph();
  fireEvent.pointerDown(link, { pointerType: "mouse" });
  act(() => link.focus());
  fireEvent.pointerCancel(link, { pointerType: "mouse" });
  expect(press("c", {}, link).defaultPrevented).toBe(true);
  expect(bar.isConnected).toBe(false);
  expect(
    screen.getByRole("textbox", { name: "Comment" }).closest("[data-commenting]")?.getAttribute("data-pick-block"),
  ).toBe(linkedParagraph.id);
});

test.each([
  { kind: "pick", method: "C", focus: "paragraph", close: "Escape" },
  { kind: "pick", method: "Comment", focus: "paragraph", close: "Cancel" },
  { kind: "selection", method: "C", focus: "paragraph", close: "Cancel" },
  { kind: "selection", method: "C", focus: "reader", close: "Escape" },
])(
  "$method opens a $kind with $focus focus, preserves the Send draft and restores paragraph navigation on $close",
  async ({ kind, method, focus, close }) => {
    const block = {
      id: "overview-12345678",
      section: "overview",
      kind: "paragraph" as const,
      text: "Plant seeds",
      html: "<p>Plant seeds</p>",
    };
    revision.writeup.sections = [
      {
        key: "overview",
        label: "Overview",
        topic: null,
        blocks: [{ ...block, id: "overview-00000000", text: "First", html: "<p>First</p>" }, block],
      },
    ];
    mount();
    const paragraph = await screen.findByText(block.text);
    expect(press("c").defaultPrevented).toBe(false);
    press("s");
    const field = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Instructions" });
    fireEvent.change(field, { target: { value: "Keep these instructions" } });
    const send = screen.getByRole("region", { name: "Send feedback" });
    const first = screen.getByText("First").closest<HTMLElement>("[data-pick-block]");
    const picked = paragraph.closest<HTMLElement>("[data-pick-block]");
    if (!first || !picked) throw new Error("Missing pickable paragraph");
    if (focus === "paragraph") {
      act(() => first.focus());
      expect(press("ArrowDown", {}, first).defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(picked);
    } else {
      const reader = screen.getByRole("group", { name: "Paragraphs" });
      expect(reader.tabIndex).toBe(-1);
      act(() => reader.focus());
    }
    if (kind === "selection") {
      const range = document.createRange();
      range.selectNodeContents(paragraph);
      range.setStart(paragraph.firstChild ?? paragraph, 6);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
      fireEvent.mouseUp(paragraph);
    }
    expect(screen.getByRole("region", { name: "Comment actions" })).toBeTruthy();
    expect(send.hidden && send.isConnected).toBe(true);
    if (focus === "reader") expect(document.activeElement).toBe(screen.getByRole("group", { name: "Paragraphs" }));
    if (method === "C") expect(press("c", {}, document.activeElement as HTMLElement).defaultPrevented).toBe(true);
    else {
      const comment = screen.getByRole("button", { name: "Comment" });
      act(() => comment.focus());
      fireEvent.click(comment);
      expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Comment" }));
    }
    expect(screen.getByRole("textbox", { name: "Comment" }).closest("[data-commenting]")).toBe(picked);
    expect(screen.queryByRole("region", { name: "Comment actions" })).toBeNull();
    expect(screen.getByRole("region", { name: "Send feedback" })).toBe(send);
    expect(screen.getByRole("textbox", { name: "Instructions" })).toBe(field);
    expect(field.value).toBe("Keep these instructions");
    const editor = screen.getByRole("textbox", { name: "Comment" });
    if (close === "Escape") fireEvent.keyDown(editor, { key: "Escape" });
    else fireEvent.click(within(editor.closest("form") as HTMLFormElement).getByRole("button", { name: "Cancel" }));
    expect(document.activeElement).toBe(picked);
    expect(picked.tabIndex).toBe(0);
    expect(first.hasAttribute("tabindex")).toBe(false);
    if (close === "Escape") fireEvent.keyUp(picked, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Comment actions" })).toBeNull();
    expect(picked.hasAttribute("data-picked")).toBe(false);
    expect(press("ArrowUp", {}, picked).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(first);
    fireEvent.change(field, { target: { value: "" } });
  },
);
test("? lists all commands, their effective keys, fixed keys and settings link", async () => {
  settings.keys.commands["inbox.next"].value = "x";
  settings.keys.commands["inbox.previous"].value = null;
  mount();
  await ready();
  press("?", { shiftKey: true });
  const dialog = await screen.findByRole("alertdialog", { name: "Keyboard shortcuts" });
  for (const command of shortcutGroups.flatMap((group) => group.commands))
    expect(within(dialog).getByText(shortcutLabels[command])).toBeTruthy();
  const resolve = within(dialog).getByText("Resolve comment").parentElement as HTMLElement;
  expect(within(resolve).getByText("r")).toBeTruthy();
  expect(within(dialog).getByText("Open inbox row 1 to 10")).toBeTruthy();
  expect(within(dialog).getByText("x")).toBeTruthy();
  expect(within(dialog).getByText("Off")).toBeTruthy();
  expect(within(dialog).getByText("⌘↵ / Ctrl ↵: save a comment, or send from the instructions field")).toBeTruthy();
  expect(within(dialog).getByText("Esc: close a composer, a dialog or a menu")).toBeTruthy();
  expect(within(dialog).getByRole("link").getAttribute("href")).toBe("/settings");
  expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Close" }));
  expect(writes()).toHaveLength(0);
});
test("the Paragraphs shortcut list follows the current comment binding", async () => {
  mount();
  await ready();
  press("?", { shiftKey: true });
  const dialog = within(await screen.findByRole("alertdialog", { name: "Keyboard shortcuts" }));
  const review = dialog.getByRole("heading", { name: "Review page" }).closest("section") as HTMLElement;
  const paragraphs = dialog.getByRole("heading", { name: "Paragraphs" }).closest("section") as HTMLElement;
  expect(review.nextElementSibling).toBe(paragraphs);
  const comment = shortcutLabels["thread.comment"];
  expect(within(review).queryByText(comment)).toBeNull();
  expect(
    [...paragraphs.querySelectorAll("dt")].map((term) => [
      term.textContent,
      term.nextElementSibling?.querySelector("kbd")?.textContent,
    ]),
  ).toEqual([
    ["Pick the previous paragraph", "↑"],
    ["Pick the next paragraph", "↓"],
    [comment, "c"],
    ["Clear the paragraph pick", "Esc"],
  ]);
  const commentKey = within(paragraphs).getByText(comment).nextElementSibling as HTMLElement;
  for (const value of ["x", null]) {
    const updated = structuredClone(settings);
    updated.keys.commands["thread.comment"].value = value;
    act(() => client.setQueryData(["settings"], updated));
    await waitFor(() => expect(commentKey.textContent).toBe(value ?? "Off"));
    expect(commentKey.querySelector("kbd")?.textContent).toBe(value ?? undefined);
  }
});
test.each(["Instructions", "Search items", "Comment"])("letters and ? keep typing in %s", async (name) => {
  const history = mount();
  await ready();
  if (name === "Instructions") press("s");
  if (name === "Comment") await selectReviewAction("Comment on review");
  const field = await screen.findByRole<HTMLInputElement | HTMLTextAreaElement>("textbox", { name });
  act(() => field.focus());
  for (const key of ["j", "v", "?"]) {
    expect(press(key, {}, field).defaultPrevented).toBe(false);
    fireEvent.change(field, { target: { value: field.value + key } });
  }
  expect(field.value).toBe("jv?");
  expect(history.location.pathname).toBe(`/r/${ids[0]}`);
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(writes()).toHaveLength(0);
});
test.each(["ctrlKey", "metaKey"])("%s+Enter still saves a comment", async (modifier) => {
  mount();
  await ready();
  await selectReviewAction("Comment on review");
  const field = await screen.findByRole("textbox", { name: "Comment" });
  fireEvent.change(field, { target: { value: "A synthetic comment" } });
  press("Enter", { [modifier]: true }, field);
  await waitFor(() => expect(writes("POST")).toHaveLength(1));
  expect(writes("POST")[0]?.[0]).toBe(`/api/v1/reviews/${ids[0]}/threads`);
  expect(JSON.parse(String(writes("POST")[0]?.[1]?.body)).body).toBe("A synthetic comment");
});
test("changed and off keys are respected and cache updates apply without remounting", async () => {
  settings.keys.commands["inbox.next"].value = "x";
  settings.keys.commands["shortcuts.show"].value = null;
  mount();
  await ready();
  expect(press("j").defaultPrevented).toBe(false);
  expect(press("?").defaultPrevented).toBe(false);
  press("x");
  await screen.findByRole("heading", { name: "Review 2", level: 1 });
  act(() =>
    client.setQueryData(["settings"], {
      ...settings,
      keys: {
        ...settings.keys,
        commands: {
          ...settings.keys.commands,
          "inbox.previous": { ...settings.keys.commands["inbox.previous"], value: "w" },
        },
      },
    }),
  );
  expect(press("k").defaultPrevented).toBe(false);
  press("w");
  await screen.findByRole("heading", { name: "Review 1", level: 1 });
});
test.each(["pending", "failed"])("defaults work while settings are %s", async (state) => {
  settingsReply = state === "pending" ? new Promise(() => {}) : Promise.resolve(new Response(null, { status: 500 }));
  mount();
  await ready();
  press("j");
  await screen.findByRole("heading", { name: "Review 2", level: 1 });
});
test("a failed settings refetch keeps v off and the shortcut dialog shows Off", async () => {
  settings.keys.commands["file.toggleViewed"] = {
    ...settings.keys.commands["file.toggleViewed"],
    value: null,
    override: null,
    source: "override",
  };
  mount();
  await ready();
  await waitFor(() => expect(client.getQueryState(["settings"])?.status).toBe("success"));
  press("2");
  const file = await screen.findByRole("button", { name: /^Open diff for b.txt/ });
  act(() => file.focus());
  expect(press("v", {}, file).defaultPrevented).toBe(false);
  settingsReply = Promise.resolve(new Response(null, { status: 500 }));
  await act(async () => {
    await client.refetchQueries({ queryKey: ["settings"] });
  });
  expect(client.getQueryState(["settings"])?.status).toBe("error");
  expect(client.getQueryData<SettingsView>(["settings"])?.keys.commands["file.toggleViewed"].value).toBeNull();
  expect(press("v", {}, file).defaultPrevented).toBe(false);
  expect(writes()).toHaveLength(0);
  press("?", { shiftKey: true });
  const dialog = await screen.findByRole("alertdialog", { name: "Keyboard shortcuts" });
  const command = within(dialog).getByText(shortcutLabels["file.toggleViewed"]).parentElement as HTMLElement;
  expect(within(command).getByText("Off")).toBeTruthy();
});
test("phone layout never handles shortcuts", async () => {
  width = 400;
  const history = mount();
  await screen.findByRole("button", { name: "Approve" });
  for (const key of Object.values(SHORTCUT_DEFAULTS))
    expect(
      press(key.includes("+") ? key.slice(-1).toUpperCase() : key, {
        shiftKey: key.includes("shift+"),
        ctrlKey: key.startsWith("mod+"),
        altKey: key.startsWith("alt+"),
      }).defaultPrevented,
    ).toBe(false);
  expect(history.location.pathname).toBe(`/r/${ids[0]}`);
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(writes()).toHaveLength(0);
});

test("settings source, config errors and clashes use the shared labels", async () => {
  const set = (command: ShortcutCommand, changes: Partial<KeySetting>) =>
    Object.assign(settings.keys.commands[command], changes);
  set("inbox.previous", { source: "file", value: "b", file: "b" });
  set("inbox.next", { source: "override", value: "x", override: "x", file: "w", fileError: true });
  set("inbox.filter", { source: "override", value: "t", override: "t", file: null });
  set("inbox.search", { value: null, clashWith: "inbox.next" });
  settings.keys.fileError = true;
  await openSettings();
  expect(row("shortcuts.show").getByText("Default.")).toBeTruthy();
  const review = screen.getByRole("heading", { name: "Review page" }).closest("section") as HTMLElement;
  const comment = within(review).getByRole("group", { name: shortcutLabels["thread.comment"] });
  expect(within(comment).getByText("c")).toBeTruthy();
  const resolve = within(review).getByRole("group", { name: "Resolve comment" });
  expect(within(resolve).getByText("r")).toBeTruthy();
  expect(row("inbox.previous").getByText("From the config file.")).toBeTruthy();
  expect(row("inbox.next").getByText("Set here.")).toBeTruthy();
  expect(
    row("inbox.next").getByText(
      (_, element) => element?.tagName === "P" && element.textContent === "The config file says w.",
    ),
  ).toBeTruthy();
  expect(row("inbox.filter").getByText("The config file turns it off.")).toBeTruthy();
  expect(row("inbox.next").getByText("The config file's key can't be used, so it is ignored.")).toBeTruthy();
  expect(row("inbox.search").getByText("Its key is used by Next review or pub.")).toBeTruthy();
  expect(screen.getByText("Some keys in the config file can't be used, so they are ignored.")).toBeTruthy();
});
test("Settings remaps Resolve comment and the focused card uses the new key and hint", async () => {
  const target = { kind: "review" } as const;
  revision.threads = [
    {
      id: ids[1],
      state: "sent",
      target,
      createdOn: 1,
      placement: { status: "placed", location: target },
      comments: [{ id: ids[2], body: "Check the seed", author: "user", sent: true, sentOn: 1 }],
    },
  ];
  const history = mount("/settings");
  await screen.findByRole("heading", { name: "Keyboard shortcuts" });
  const button = change("thread.resolve");
  press("x", {}, button);
  await row("thread.resolve").findByText("Set here.");
  expect(JSON.parse(String(writes("PATCH")[0]?.[1]?.body))).toEqual({ keys: { "thread.resolve": { key: "x" } } });
  act(() => history.push(`/r/${ids[0]}?tab=comments`));
  const resolve = await screen.findByRole("button", { name: "Resolve" });
  expect(press("x").defaultPrevented).toBe(false);
  tabTo(resolve);
  expect(resolve.getAttribute("aria-keyshortcuts")).toBe("X");
  expect((await screen.findByRole("tooltip")).textContent).toBe("Resolve commentX");
  expect(press("r").defaultPrevented).toBe(false);
  fetcher.mockResolvedValueOnce(new Response(null, { status: 204 }));
  expect(press("x").defaultPrevented).toBe(true);
  await waitFor(() => expect(writes("POST")[0]?.[0]).toBe(`/api/v1/threads/${ids[1]}/resolve`));
  await screen.findByText("Thread resolved");
});
test("Change captures, saves, updates cache, and the changed key works without reloading", async () => {
  await openSettings();
  const button = change("shortcuts.show");
  expect(button.textContent).toBe("Press a key…");
  expect(press("X", { shiftKey: true }, button).defaultPrevented).toBe(true);
  await row("shortcuts.show").findByText("Set here.");
  expect(JSON.parse(String(writes("PATCH")[0]?.[1]?.body))).toEqual({ keys: { "shortcuts.show": { key: "shift+x" } } });
  expect(client.getQueryData<SettingsView>(["settings"])?.keys.commands["shortcuts.show"].value).toBe("shift+x");
  expect(press("?").defaultPrevented).toBe(false);
  press("X", { shiftKey: true });
  await screen.findByRole("alertdialog", { name: "Keyboard shortcuts" });
});
test("capture refuses modifiers, named keys and clashes, staying ready for another key", async () => {
  await openSettings();
  const button = change("inbox.next");
  for (const [key, options, message] of [
    ["k", { altKey: true }, "Alt works only with a digit."],
    ["?", { ctrlKey: true }, "Use Ctrl or ⌘ with one letter or digit."],
    ["Enter", {}, "Use a letter, a digit or a punctuation key."],
    ["k", {}, "Already used by Previous review or pub."],
  ] as const) {
    expect(press(key, options, button).defaultPrevented).toBe(true);
    expect(row("inbox.next").getByRole("alert").textContent).toBe(message);
    expect(button.textContent).toBe("Press a key…");
    expect(writes()).toHaveLength(0);
  }
  press("Escape", {}, button);
  expect(button.textContent).toBe("Change");
  expect(writes()).toHaveLength(0);
});
test("Tab and blur cancel capture, and Tab keeps its normal behavior", async () => {
  await openSettings();
  let button = change("inbox.next");
  expect(press("Tab", {}, button).defaultPrevented).toBe(false);
  expect(button.textContent).toBe("Change");
  button = change("inbox.next");
  fireEvent.blur(button);
  expect(button.textContent).toBe("Change");
  expect(writes()).toHaveLength(0);
});
test("Turn off and Reset send distinct patches, including a stored off key", async () => {
  await openSettings();
  expect(row("inbox.next").queryByRole("button", { name: "Reset" })).toBeNull();
  fireEvent.click(row("inbox.next").getByRole("button", { name: "Turn off" }));
  await row("inbox.next").findByText("Off");
  expect(row("inbox.next").queryByRole("button", { name: "Turn off" })).toBeNull();
  expect(JSON.parse(String(writes("PATCH")[0]?.[1]?.body))).toEqual({ keys: { "inbox.next": { key: null } } });
  fireEvent.click(row("inbox.next").getByRole("button", { name: "Reset" }));
  await row("inbox.next").findByText("Default.");
  expect(JSON.parse(String(writes("PATCH")[1]?.[1]?.body))).toEqual({ keys: { "inbox.next": null } });
  expect(row("inbox.next").getByText("j")).toBeTruthy();
});
test("saving disables row controls and failure shows an alert", async () => {
  const pending = Promise.withResolvers<Response>();
  patchReply = pending.promise;
  await openSettings();
  const button = change("inbox.next");
  press("x", {}, button);
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(true));
  for (const control of row("inbox.next").getAllByRole<HTMLButtonElement>("button"))
    expect(control.disabled).toBe(true);
  await act(async () => pending.resolve(new Response(null, { status: 500 })));
  expect((await row("inbox.next").findByRole("alert")).textContent).toBe("Could not save settings. Try again.");
  expect((button as HTMLButtonElement).disabled).toBe(false);
});
test("shortcut saves wait for each other and both disabled keys stay off", async () => {
  const history = mount("/settings");
  await screen.findByRole("heading", { name: "Keyboard shortcuts" });
  const pending = Promise.withResolvers<void>();
  const original = fetcher.getMockImplementation();
  if (!original) throw new Error("Missing fetch mock");
  fetcher.mockImplementation(async (path, init) => {
    const response = await original(path, init);
    if (init?.method === "PATCH" && JSON.parse(String(init.body)).keys?.["shortcuts.show"]) await pending.promise;
    return response;
  });
  fireEvent.click(row("shortcuts.show").getByRole("button", { name: "Turn off" }));
  await waitFor(() => expect(writes("PATCH")).toHaveLength(1));
  expect(row("inbox.back").getByRole<HTMLButtonElement>("button", { name: "Turn off" }).disabled).toBe(false);
  fireEvent.click(row("inbox.back").getByRole("button", { name: "Turn off" }));
  await waitFor(() => {
    for (const command of ["shortcuts.show", "inbox.back"] as const)
      expect(row(command).getByRole<HTMLButtonElement>("button", { name: "Change" }).disabled).toBe(true);
  });
  expect(writes("PATCH")).toHaveLength(1);
  await act(async () => pending.resolve());
  await row("shortcuts.show").findByText("Off");
  await row("inbox.back").findByText("Off");
  expect(writes("PATCH")).toHaveLength(2);
  for (const command of ["shortcuts.show", "inbox.back"] as const)
    expect(client.getQueryData<SettingsView>(["settings"])?.keys.commands[command].value).toBeNull();
  expect(press("?").defaultPrevented).toBe(false);
  expect(press("u").defaultPrevented).toBe(false);
  expect(history.location.pathname).toBe("/settings");
  expect(screen.queryByRole("alertdialog")).toBeNull();
});
test("inbox settings wait for a shortcut save before writing the shared settings cache", async () => {
  const pending = Promise.withResolvers<Response>();
  patchReply = pending.promise;
  await openSettings();
  fireEvent.click(row("shortcuts.show").getByRole("button", { name: "Turn off" }));
  await waitFor(() => expect(writes("PATCH")).toHaveLength(1));
  const input = screen.getByRole<HTMLInputElement>("spinbutton", { name: "Keep approved reviews in Active for" });
  fireEvent.change(input, { target: { value: "24" } });
  fireEvent.click(within(input.closest("form") as HTMLFormElement).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(input.disabled).toBe(true));
  expect(writes("PATCH")).toHaveLength(1);
  settings.keys.commands["shortcuts.show"] = {
    ...settings.keys.commands["shortcuts.show"],
    value: null,
    override: null,
    source: "override",
  };
  patchReply = undefined;
  await act(async () => pending.resolve(Response.json(settings)));
  await row("shortcuts.show").findByText("Off");
  await waitFor(() => expect(input.disabled).toBe(false));
  expect(writes("PATCH")).toHaveLength(2);
  expect(JSON.parse(String(writes("PATCH")[1]?.[1]?.body))).toEqual({ approvedActiveHours: 24 });
  expect(client.getQueryData<SettingsView>(["settings"])?.approvedActiveHours.value).toBe(24);
  expect(press("?").defaultPrevented).toBe(false);
});

test("capture waits silently for Shift and saves Ctrl+Shift+K as a mod key", async () => {
  await openSettings();
  const button = change("palette.open");
  press("Shift", { shiftKey: true }, button);
  expect(row("palette.open").queryByRole("alert")).toBeNull();
  expect(button.textContent).toBe("Press a key…");
  expect(writes()).toHaveLength(0);
  press("K", { ctrlKey: true, shiftKey: true }, button);
  await row("palette.open").findByText("Set here.");
  expect(JSON.parse(String(writes("PATCH")[0]?.[1]?.body))).toEqual({
    keys: { "palette.open": { key: "mod+shift+k" } },
  });
  expect(client.getQueryData<SettingsView>(["settings"])?.keys.commands["palette.open"].value).toBe("mod+shift+k");
});

test("period and comma step through visible reader comments and leave reply typing alone", async () => {
  const block = {
    id: "overview-12345678",
    section: "overview",
    kind: "paragraph" as const,
    text: "Plant a seed.",
    html: "<p>Plant a seed.</p>",
  };
  revision.writeup.sections[0]?.blocks.push(block);
  revision.threads = ids.slice(0, 2).map((id, index) => ({
    id,
    createdOn: 1,
    state: "open",
    target: { kind: "writeup-span", blockId: block.id, quote: "seed", prefix: "", suffix: "" },
    placement: {
      status: "placed",
      location: { kind: "writeup-span", blockId: block.id, start: index * 8, end: index * 8 + 4 },
    },
    comments: [{ id, author: "user", body: "Synthetic comment", sent: true, sentOn: 1 }],
  }));
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([
    new DOMRect(0, 100, 600, 20),
  ] as unknown as DOMRectList);
  vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
  mount();
  await ready();
  const paragraph = screen.getByText(block.text).closest<HTMLElement>("[data-pick-block]");
  if (!paragraph) throw new Error("Missing paragraph");
  act(() => paragraph.focus());
  expect(screen.getByText("1 paragraph picked")).toBeTruthy();
  press(",", {}, paragraph);
  const last = await screen.findByRole("dialog", { name: "Comment thread" });
  expect(within(last).getByText("2 of 2")).toBeTruthy();
  expect(document.activeElement).toBe(last);
  expect(press("c", {}, last).defaultPrevented).toBe(false);
  expect(last.isConnected).toBe(true);
  expect(screen.queryByRole("textbox", { name: "Comment" })).toBeNull();
  fireEvent.click(within(last).getByRole("button", { name: "Close" }));
  press(".");
  const dialog = await screen.findByRole("dialog", { name: "Comment thread" });
  expect(within(dialog).getByText("1 of 2")).toBeTruthy();
  press(".", {}, dialog);
  expect(within(dialog).getByText("2 of 2")).toBeTruthy();
  press(",", {}, dialog);
  expect(within(dialog).getByText("1 of 2")).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Reply" }));
  const input = within(dialog).getByRole("textbox", { name: "Reply" });
  expect(press(".", {}, input).defaultPrevented).toBe(false);
  expect(press(",", {}, input).defaultPrevented).toBe(false);
  expect(within(dialog).getByText("1 of 2")).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
  fireEvent.click(screen.getByRole("button", { name: "Comment on block" }));
  expect(screen.getByRole("textbox", { name: "Comment" })).toBeTruthy();
  press(".");
  const whileComposing = screen.getByRole("dialog", { name: "Comment thread" });
  expect(within(whileComposing).getByText("1 of 2")).toBeTruthy();
  press(".", {}, whileComposing);
  expect(within(whileComposing).getByText("2 of 2")).toBeTruthy();
  press(",", {}, whileComposing);
  expect(within(whileComposing).getByText("1 of 2")).toBeTruthy();
  fireEvent.click(within(whileComposing).getByRole("button", { name: "Close" }));
  fireEvent.click(screen.getByRole("tab", { name: "Diff" }));
  await waitFor(() => expect(screen.getByTestId("reading-pane").hidden).toBe(true));
  expect(press(".").defaultPrevented).toBe(false);
  expect(screen.queryByRole("dialog", { name: "Comment thread" })).toBeNull();
});

test.each([false, true])(
  "with no thread open, stepping starts beside the visible area including folded=%s",
  async (folded) => {
    const blocks = ids.map((id, index) => ({
      id: `overview-${id.slice(0, 8)}`,
      section: "overview",
      kind: "paragraph" as const,
      text: `Synthetic passage ${index}`,
      html: `<p>Synthetic passage ${index}</p>`,
    }));
    revision.writeup.sections[0]?.blocks.push(...blocks);
    revision.threads = blocks
      .map((block, index) => ({
        id: ids[index] ?? ids[0],
        createdOn: 1,
        state: "open",
        target: { kind: "writeup-span", blockId: block.id, quote: block.text, prefix: "", suffix: "" },
        placement: {
          status: "placed",
          location: { kind: "writeup-span", blockId: block.id, start: 0, end: block.text.length },
        },
        comments: [],
      }))
      .reverse() as RevisionView["threads"];
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("em-review-tabs") || this.closest("[hidden]")) return new DOMRect();
      if (this.dataset.readingSection?.startsWith("t-garden")) return new DOMRect(0, 120, 600, 20);
      const index = blocks.findIndex((block) => this.dataset.blockId === block.id);
      return index >= 0
        ? new DOMRect(0, 20 + index * 100, 600, 20)
        : this.hasAttribute("data-reading-scroll")
          ? new DOMRect(0, 100, 600, 500)
          : new DOMRect(0, 0, 600, 600);
    });
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(function (this: HTMLElement) {
      return [this.getBoundingClientRect()] as unknown as DOMRectList;
    });
    vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
    if (folded) {
      revision.topics = [
        { slug: "garden", title: "Garden", summary: "Synthetic plants", importance: 1, attention: "skim" },
      ];
      revision.writeup.sections = blocks.map((block, index) => ({
        key: index === 1 ? "t-garden-body" : index === 0 ? "overview" : "decisions",
        label: `Section ${index}`,
        topic: index === 1 ? "garden" : null,
        blocks: [block],
      }));
    }
    mount();
    await ready();
    press(".");
    let dialog = await screen.findByRole("dialog", { name: "Comment thread" });
    expect(within(dialog).getByText("2 of 3")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    press(",");
    dialog = await screen.findByRole("dialog", { name: "Comment thread" });
    expect(within(dialog).getByText("1 of 3")).toBeTruthy();
  },
);
