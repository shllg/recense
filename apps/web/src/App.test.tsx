// @vitest-environment-options {"settings":{"disableIframePageLoading":true}}

import {
  BUILT_IN_VIEWS,
  type FileView,
  type InboxItem,
  LIMITS,
  NEEDS_YOU_OPTIONS,
  type RenderedBlock,
  type RevisionView,
  type Target,
  type ThreadView,
} from "@recense/contract";
import { focusManager, QueryClient, QueryObserver } from "@tanstack/react-query";
import { createMemoryHistory } from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Window } from "happy-dom";
import { afterEach, beforeEach, expect, expectTypeOf, onTestFinished, test, vi } from "vitest";
import { resolveShortcuts } from "../../../packages/core/src/shortcuts.ts";
import { App } from "./App.tsx";
import { type InboxData, inboxQuery, reviewQuery, revisionQuery, settingsQuery } from "./api/queries.ts";
import type { PhoneTabs } from "./components/layout/PhoneTabs.tsx";
import type { ReviewTabs, ReviewTabsProps } from "./components/layout/ReviewTabs.tsx";
import * as writeupView from "./components/reading/Writeup.tsx";
import { ThreadCard } from "./components/threads/ThreadCard.tsx";
import { contributorKey } from "./lib/contributors.ts";
import {
  beginReviewSend,
  clearDraft,
  draftKey,
  editDraftKey,
  finishReviewSend,
  instructionKey,
  listDrafts,
  saveDraft,
} from "./lib/drafts.ts";
import { getHandoffNotice, openHandoffNotice } from "./lib/handoff-notices.ts";
import { defaultLayout, layoutStore } from "./lib/layout-store.ts";
import * as questionsLoader from "./lib/load-questions.ts";
import { needsYouTarget } from "./lib/needs-you.ts";
import { rememberPairingSecret, takePairingSecret } from "./lib/pairing-secret.ts";
import { answerBaseline } from "./lib/questions.ts";
import { ReadOnlyReview } from "./lib/read-only-review.ts";
import { loadReadingPosition, readingPositionKey } from "./lib/reading-position.ts";
import { hiddenContributorsKey } from "./lib/use-contributor-filter.ts";
import { resumeDraft } from "./lib/use-resumed-draft.ts";
import { validateReviewSearch } from "./router.tsx";
import { askFixture } from "./test/ask.ts";
import { Events } from "./test/events.ts";
import { chooseInboxView } from "./test/inbox-view.ts";
import { needsYouFixture } from "./test/needs-you.ts";
import { stubResizeObserver } from "./test/resize.ts";

const id = "11111111-1111-4111-8111-111111111111";
const item: InboxItem = {
  id,
  title: "Synthetic review",
  origin: { id, name: "Workshop" },
  repo: "c".repeat(64),
  project: null,
  branch: "main",
  state: "open",
  newestRevision: 1,
  needsYouCount: null,
  unsentCount: 2,
  openThreads: 1,
  agentWaiting: false,
  pendingSend: true,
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
const diffFile: FileView = {
  id: "33333333-3333-4333-8333-333333333333",
  path: "new.txt",
  oldPath: null,
  role: "diff",
  status: "modified",
  topic: "topic",
  order: 0,
  mediaType: "text/plain",
  flag: "binary",
  hasOld: false,
  hasNew: false,
};
const revision = {
  viewedTopics: [],
  seq: 1,
  base: null,
  head: null,
  main: null,
  writeupEmpty: false,
  topics: [],
  files: [{ ...diffFile, topic: null }],
  writeup: { sections: [{ key: "overview", label: "Overview", topic: null, blocks: [] }] },
  docs: [{ path: "plan.md", kind: "markdown" as const, blocks: [] }],
  threads: [],
  changedBlocks: [],
};
let reducedMotion = false;
let width = 1280;
const mediaQueries = new Set<{ media: string; matches: boolean; events: EventTarget }>();
function matchesWidth(query: string) {
  if (query === "(prefers-reduced-motion: reduce)") return reducedMotion;
  if (query === "(prefers-color-scheme: dark)") return false;
  const constraints = [...query.matchAll(/\((min|max)-width:\s*(\d+)px\)/g)];
  if (!constraints.length) throw new Error(`Unsupported media query: ${query}`);
  return constraints.every(([, bound, pixels]) =>
    bound === "min" ? width >= Number(pixels) : width <= Number(pixels),
  );
}
function resize(widthPx: number) {
  width = widthPx;
  for (const media of mediaQueries) {
    const matches = matchesWidth(media.media);
    if (matches === media.matches) continue;
    media.matches = matches;
    media.events.dispatchEvent(Object.assign(new Event("change"), { matches, media: media.media }));
  }
}
let newest = 1;
let review: InboxItem;
const initialUrl = window.location.href;
const signInInstructions =
  "Run recense in a terminal on the machine that runs recense. It opens this page signed in, or prints a one-time link you can open here.";
let fetchMock: ReturnType<typeof vi.fn<(path: string, init?: RequestInit) => Promise<Response>>>;
let client: QueryClient;
function mount(path = "/") {
  const history = createMemoryHistory({ initialEntries: [path] });
  const result = render(<App queryClient={client} history={history} />);
  return { ...result, history };
}

test.each([
  { path: "/", size: 1280, count: 1 },
  { path: `/r/${id}`, size: 1280, count: 3 },
  { path: `/r/${id}`, size: 900, count: 3 },
])("scroll panes contain absolutely positioned labels at $path ($size px)", async ({ path, size, count }) => {
  width = size;
  const { container } = mount(path);
  await screen.findByRole("heading", { name: path === "/" ? "Inbox" : item.title, level: 1 });
  await waitFor(() =>
    expect(container.querySelectorAll(".overflow-y-auto:not(textarea), .overflow-auto")).toHaveLength(count),
  );
  const panes = container.querySelectorAll(".overflow-y-auto:not(textarea), .overflow-auto");
  expect(panes).toHaveLength(count);
  for (const pane of panes) expect(pane.classList.contains("relative")).toBe(true);
  if (size === 900) {
    fireEvent.click(screen.getByRole("button", { name: "Show inbox" }));
    const sheet = await screen.findByRole("dialog", { name: "Inbox" });
    const scrollers = sheet.querySelectorAll(".overflow-y-auto, .overflow-auto");
    expect(scrollers).toHaveLength(2);
    for (const pane of scrollers) expect(pane.classList.contains("relative")).toBe(true);
  }
});
beforeEach(() => {
  // Happy DOM has no layout; dedicated diff tests control positive and hidden measurements.
  const bounds = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("em-diff-pane") ? new DOMRect(0, 0, 900, 600) : bounds.call(this);
  });
  (window as unknown as Window).happyDOM.setURL(initialUrl);
  width = 1280;
  reducedMotion = false;
  mediaQueries.clear();
  newest = 1;
  review = item;
  localStorage.clear();
  layoutStore.update(defaultLayout);
  window.dispatchEvent(new StorageEvent("storage", { key: null, storageArea: localStorage }));
  window.history.replaceState(null, "", "/");
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => {
      const media = { matches: matchesWidth(query), media: query, events: new EventTarget() };
      mediaQueries.add(media);
      return Object.assign(media, {
        addEventListener: media.events.addEventListener.bind(media.events),
        removeEventListener: media.events.removeEventListener.bind(media.events),
      });
    }),
  );
  fetchMock = vi.fn(async (path: string) => {
    if (path === "/api/v1/views") return Response.json({ views: BUILT_IN_VIEWS });
    if (path === "/api/v1/session") return new Response(null, { status: 204 });
    if (path === "/api/v1/done") return Response.json({ items: [], total: 0, more: false, machines: [], projects: [] });
    if (path === "/api/v1/reviews")
      return Response.json({
        approvedActiveHours: 12,
        approvedActiveLimit: 5,
        serverTime: new Date(Date.now()).toISOString(),
        items: [review],
      });
    if (path === `/api/v1/reviews/${id}`)
      return Response.json({
        ...review,
        newestRevision: newest,
        revisions: Array.from({ length: newest }, (_, i) => ({ seq: i + 1, createdAt: item.updatedAt })),
      });
    if (path.includes("/revisions/")) return Response.json({ ...revision, seq: Number(path.split("/").at(-1)) });
    throw new Error("Unexpected request");
  });
  vi.stubGlobal("fetch", fetchMock);
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
});

async function chooseRevision(seq: number) {
  fireEvent.keyDown(screen.getByRole("button", { name: /^Revision \d+(?: of|,)/ }), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitemradio", { name: new RegExp(`^Revision ${seq}\\b`) }));
}

function openingRevision(
  change: Partial<RevisionView> | ((seq: number) => Partial<RevisionView>),
  previous?: Partial<RevisionView>,
) {
  const fallback = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, init) => {
    if (!path.includes("/revisions/")) return fallback?.(path, init) as Promise<Response>;
    const seq = Number(path.split("/").at(-1));
    const current = typeof change === "function" ? change(seq) : change;
    return Response.json({
      ...revision,
      writeupEmpty: true,
      files: [],
      docs: [],
      seq,
      ...(seq === 1 && previous ? previous : current),
    });
  });
}

test("review search leaves an absent tab unset", () => {
  expect(validateReviewSearch({}).tab).toBeUndefined();
  expect(validateReviewSearch({ tab: "writeup" }).tab).toBe("writeup");
});

test("review links accept a positive safe integer for the revision on screen", () => {
  for (const from of [1, Number.MAX_SAFE_INTEGER]) expect(validateReviewSearch({ from }).from).toBe(from);
  for (const from of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, NaN, "2", true, null, [1]]) {
    expect(validateReviewSearch({ from })).toHaveProperty("from", undefined);
  }
});

test("review links keep a bounded fingerprint only with a valid document path", () => {
  const fields = { doc: "seed.html", span: "0.1.0.0000006100000061.022a6979e6dab7aa5ae4c3e5e45f7e97" };
  expect(validateReviewSearch(fields)).toMatchObject(fields);
  for (const invalid of [
    { doc: undefined },
    { doc: "../seed.html" },
    { span: "" },
    { span: "0.1.0.0000006100000061" },
    { span: "0.0.0.0000006100000061.022a6979e6dab7aa5ae4c3e5e45f7e97" },
  ]) {
    expect(validateReviewSearch({ ...fields, ...invalid }).span).toBeUndefined();
  }
});

test.each([
  {
    name: "diff-only",
    change: {
      files: [
        { ...diffFile, role: "diff" as const, status: "modified" as const, flag: "binary" as const, topic: null },
      ],
    },
    tab: "Diff",
  },
  { name: "one doc", change: { docs: [{ path: "plan.md", kind: "markdown" as const, blocks: [] }] }, tab: "Docs" },
  {
    name: "several docs",
    change: {
      docs: [
        { path: "z.md", kind: "markdown" as const, blocks: [] },
        { path: "a.md", kind: "markdown" as const, blocks: [] },
      ],
    },
    tab: "Docs",
  },
  { name: "writeup text", change: { writeupEmpty: false }, tab: "Writeup" },
])("review without tab opens $name on $tab", async ({ change, tab }) => {
  width = 390;
  openingRevision(change);
  mount(`/r/${id}`);
  await waitFor(() => expect(screen.getByRole("link", { name: tab }).getAttribute("aria-current")).toBe("page"));
  expect(screen.getByRole("link", { name: /Comments/ })).toBeTruthy();
  expect(screen.queryByTestId("diff-pane") !== null).toBe(tab === "Diff");
});

test.each([
  { kind: "review", size: 1280 },
  { kind: "ask", size: 900 },
] as const)("no tab is selected during a pending or failed revision load ($kind)", async ({ kind, size }) => {
  width = size;
  review = { ...item, kind, unsentCount: 0, openQuestions: kind === "ask" ? 2 : undefined };
  const delayed = Promise.withResolvers<Response>();
  const fallback = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, init) => {
    if (path.endsWith("/revisions/1")) return delayed.promise;
    if (!fallback) throw new Error("Missing fetch fixture");
    return fallback(path, init);
  });
  mount(`/r/${id}`);
  const pane = within(await screen.findByTestId("reading-pane"));
  const selected = () =>
    itemTabs()
      .all.filter((tab) => tab.getAttribute("aria-selected") === "true")
      .map((tab) => tab.textContent);
  await pane.findByText("Loading revision…");
  const loading = selected();
  delayed.resolve(Response.json({ error: { code: "internal", message: "Synthetic failure" } }, { status: 500 }));
  await pane.findByText("Could not load this revision.");
  expect({ loading, failed: selected() }).toEqual({ loading: [], failed: [] });
});

test.each([390, 1280])("empty Writeup and absent Diff tabs are hidden at %s px", async (size) => {
  width = size;
  openingRevision({ docs: [{ path: "plan.md", kind: "markdown", blocks: [] }] });
  mount(`/r/${id}?tab=writeup`);
  await screen.findByRole("heading", { name: "plan.md" });
  expect(screen.queryByRole(width < 768 ? "link" : "tab", { name: "Writeup" })).toBeNull();
  expect(screen.queryByRole("link", { name: "Diff" })).toBeNull();
  expect(
    screen
      .getByRole(width < 768 ? "link" : "tab", { name: /^Docs(?: \d+)?$/ })
      .getAttribute(width < 768 ? "aria-current" : "aria-selected"),
  ).toBe(width < 768 ? "page" : "true");
  expect(screen.getByRole(width < 768 ? "link" : "tab", { name: /Comments/ })).toBeTruthy();
  expect(screen.queryByTestId("diff-pane")).toBeNull();
  expect(screen.getByTestId("reading-pane").className).toContain("flex-1");
});

test("explicit Diff stays selected even with a main doc", async () => {
  width = 390;
  openingRevision({
    main: "plan.md",
    docs: [{ path: "plan.md", kind: "markdown", blocks: [] }],
    files: [{ ...diffFile, role: "diff", status: "modified", flag: "binary", topic: null }],
  });
  mount(`/r/${id}?tab=diff`);
  await screen.findByTestId("diff-pane");
  expect(screen.getByRole("link", { name: "Diff" }).getAttribute("aria-current")).toBe("page");
});

test("explicit empty main writeup remains visible", async () => {
  openingRevision({ main: "writeup" });
  mount(`/r/${id}`);
  await waitFor(() =>
    expect(
      screen
        .getByRole(width < 768 ? "link" : "tab", { name: "Writeup" })
        .getAttribute(width < 768 ? "aria-current" : "aria-selected"),
    ).toBe(width < 768 ? "page" : "true"),
  );
});

test.each(["markdown", "html"] as const)(
  "opening main %s doc starts at the top without a synthetic scroll",
  async (kind) => {
    const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
    const path = kind === "html" ? "last.html" : "last.md";
    openingRevision({
      main: path,
      writeupEmpty: false,
      docs: [
        { path: "first.md", kind: "markdown", blocks: [] },
        ...(kind === "html" ? [{ path, kind, contentUrl: "/content/key/last.html" }] : [{ path, kind, blocks: [] }]),
      ],
    });
    mount(`/r/${id}`);
    await screen.findByRole("heading", { name: path });
    expect(screen.queryByRole("heading", { name: "first.md" })).toBeNull();
    expect(screen.getByTestId("reading-pane").scrollTop).toBe(0);
    expect(scroll).not.toHaveBeenCalled();
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["revision", id, 1] });
    });
    expect(scroll).not.toHaveBeenCalled();
  },
);

test.each(["writeup", "docs", "diff"] as const)("revision change falls back when %s becomes hidden", async (tab) => {
  width = 390;
  newest = 2;
  openingRevision(
    { docs: [{ path: "next.md", kind: "markdown", blocks: [] }] },
    {
      writeupEmpty: false,
      files: [{ ...diffFile, role: "diff", status: "modified", flag: "binary", topic: null }],
      docs: tab === "docs" ? [{ path: "old.md", kind: "markdown", blocks: [] }] : [],
    },
  );
  // The Docs case goes to a writeup-only revision instead.
  if (tab === "docs")
    openingRevision({ writeupEmpty: false }, { docs: [{ path: "old.md", kind: "markdown", blocks: [] }] });
  const { history } = mount(`/r/${id}?rev=1&tab=${tab}`);
  await waitFor(() =>
    expect(
      screen.getByRole("link", { name: tab.charAt(0).toUpperCase() + tab.slice(1) }).getAttribute("aria-current"),
    ).toBe("page"),
  );
  // The phone Diff tab hides the header, so navigate via a revision link.
  if (tab === "diff") act(() => history.push(`/r/${id}?rev=2&tab=diff`));
  else await chooseRevision(2);
  await waitFor(() =>
    expect(screen.getByRole("link", { name: tab === "docs" ? "Writeup" : "Docs" }).getAttribute("aria-current")).toBe(
      "page",
    ),
  );
});

test("revision picker keeps the visible opening tab even when no tab was in the URL", async () => {
  newest = 2;
  openingRevision(
    { writeupEmpty: false, docs: [{ path: "next.md", kind: "markdown", blocks: [] }] },
    { docs: [{ path: "old.md", kind: "markdown", blocks: [] }] },
  );
  mount(`/r/${id}?rev=1`);
  await screen.findByRole("heading", { name: "old.md" });
  await chooseRevision(2);
  await screen.findByText("Document not found. Showing all docs.");
  expect(screen.getByRole("link", { name: "next.md next.md" })).toBeTruthy();
  expect(
    screen
      .getByRole(width < 768 ? "link" : "tab", { name: /^Docs(?: \d+)?$/ })
      .getAttribute(width < 768 ? "aria-current" : "aria-selected"),
  ).toBe(width < 768 ? "page" : "true");
});
afterEach(async () => {
  cleanup();
  try {
    localStorage.removeItem("recense:inbox-kind");
    localStorage.removeItem("recense:inbox-view");
  } catch {
    // A test that stubs storage as unavailable has nothing to clear.
  }
  takePairingSecret();
  client.clear();
  // Stop browser tasks before restoring mocks or closing Vitest's logging channel.
  await (window as unknown as Window).happyDOM.abort();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test.each(["127.0.0.1", "localhost", "[::1]", "::1"])(
  "loopback %s shows sign-in instructions without a code form",
  async (host) => {
    (window as unknown as Window).happyDOM.setURL(`http://${host === "::1" ? "[::1]" : host}:3636/pair`);
    if (host === "::1") vi.spyOn(window.location, "hostname", "get").mockReturnValue(host);
    mount("/pair");
    await screen.findByRole("heading", { level: 1, name: "Sign in" });
    const instructions = screen.getByText(
      (_, element) => element?.tagName === "P" && element.textContent === signInInstructions,
    );
    expect(instructions.querySelector("code")?.textContent).toBe("recense");
    expect(screen.getByText("recense", { selector: "p" })).toBeTruthy();
    expect(screen.queryByLabelText("Pairing code")).toBeNull();
    expect(screen.queryByRole("button", { name: "Pair" })).toBeNull();
    expect(screen.queryByText(/The app on your home screen/)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  },
);

test.each(["100.64.0.1", "127.0.0.2", "localhost.example"])(
  "remote host %s keeps the pairing code form",
  async (host) => {
    (window as unknown as Window).happyDOM.setURL(`http://${host}:3636/pair`);
    mount("/pair");
    await screen.findByRole("heading", { level: 1, name: "Pair this device" });
    expect(screen.getByLabelText("Pairing code")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Pair" })).toBeTruthy();
    expect(
      screen.getByText("The app on your home screen pairs once more with a code, even after Safari has paired."),
    ).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Sign in" })).toBeNull();
  },
);

test.each(["127.0.0.1", "localhost", "[::1]"])(
  "pair on %s consumes the startup secret once, clears it, and lands on the inbox",
  async (host) => {
    (window as unknown as Window).happyDOM.setURL(`http://${host}:3636/pair`);
    const secret = `emp_${"a".repeat(43)}`;
    rememberPairingSecret(secret);
    fetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      expect(location.hash).toBe("");
      if (path === "/api/v1/session") {
        expect(JSON.parse(String(init?.body))).toEqual({ secret });
        return new Response(null, { status: 204 });
      }
      return Response.json({
        approvedActiveHours: 12,
        approvedActiveLimit: 5,
        serverTime: new Date(Date.now()).toISOString(),
        items: [],
      });
    });
    const { history } = mount("/pair");
    await screen.findByRole("heading", { name: "Inbox" });
    expect(takePairingSecret()).toBeUndefined();
    expect(history.location.pathname).toBe("/");
    expect(fetchMock.mock.calls.filter(([path]) => path === "/api/v1/session")).toHaveLength(1);
  },
);
test.each([
  [401, "That code did not work. Check it on the hub and try again."],
  [429, "Too many wrong codes. Wait 10 minutes, then try again."],
  [500, "Could not pair. Check your connection and try again."],
])(
  "loopback redemption failure %s keeps the error and sign-in instructions without a code form",
  async (status, message) => {
    (window as unknown as Window).happyDOM.setURL("http://127.0.0.1:3636/pair");
    rememberPairingSecret(`emp_${"f".repeat(43)}`);
    fetchMock.mockResolvedValue(Response.json({ error: { code: "failed", message: "Failed" } }, { status }));
    mount("/pair");
    expect((await screen.findByRole("alert")).textContent).toBe(message);
    expect(screen.getByRole("heading", { name: "Sign in" })).toBeTruthy();
    expect(
      screen.getByText((_, element) => element?.tagName === "P" && element.textContent === signInInstructions),
    ).toBeTruthy();
    expect(screen.queryByLabelText("Pairing code")).toBeNull();
    expect(screen.queryByRole("button", { name: "Pair" })).toBeNull();
    expect(screen.queryByText(/The app on your home screen/)).toBeNull();
  },
);
test.each([
  [401, "That code did not work. Check it on the hub and try again."],
  [429, "Too many wrong codes. Wait 10 minutes, then try again."],
])("pair shows the exact error for status %s", async (status, message) => {
  (window as unknown as Window).happyDOM.setURL("http://100.64.0.1:3636/pair");
  fetchMock.mockResolvedValue(
    Response.json({ error: { code: status === 401 ? "unauthorized" : "rate_limited", message: "Failed" } }, { status }),
  );
  mount("/pair");
  fireEvent.change(await screen.findByLabelText("Pairing code"), { target: { value: "ABCD-EFGH" } });
  fireEvent.click(screen.getByRole("button", { name: "Pair" }));
  expect((await screen.findByRole("alert")).textContent).toBe(message);
});
test("inbox shows the origin and pending Send without a waiting agent", async () => {
  mount();
  expect(await screen.findByText("Workshop")).toBeTruthy();
  expect(screen.getByRole("img", { name: "Not picked up yet" })).toBeTruthy();
  expect(screen.getByRole("link", { name: /Synthetic review/ }).getAttribute("href")).toContain(`/r/${id}`);
});
test("moved inbox rows show the destination host without a navigable link", async () => {
  fetchMock.mockImplementation(async () =>
    Response.json({
      approvedActiveHours: 12,
      approvedActiveLimit: 5,
      serverTime: new Date(Date.now()).toISOString(),
      items: [{ ...item, movedTo: "https://hub.example/r/new" }],
    }),
  );
  mount();
  expect(await screen.findByText("Moved to hub.example")).toBeTruthy();
  expect(screen.queryByRole("link", { name: /Synthetic review/ })).toBeNull();
});
test.each([767, 768, 1279, 1280, 390])(
  "review retains tablet panes and mounts only the active phone pane at %s px",
  async (size) => {
    width = size;
    layoutStore.update({ pane: { desktop: "split", tablet: "tabs" } });
    mount(`/r/${id}`);
    await screen.findByText("Overview");
    expect(screen.getAllByTestId(/-pane$/)).toHaveLength(size >= 1280 ? 3 : size >= 768 ? 2 : 1);
    expect(screen.getAllByTestId(/-pane$/).filter((pane) => !pane.hidden)).toHaveLength(size >= 1280 ? 3 : 1);
    if (size < 768) {
      const tabs = within(screen.getByRole("navigation", { name: "Review tabs" }));
      expect(tabs.getAllByRole("link").map((link) => link.textContent)).toEqual([
        "Writeup",
        "Files 0/1",
        "Docs",
        "Comments",
        "Diff",
      ]);
      fireEvent.click(tabs.getByRole("link", { name: "Diff" }));
      await waitFor(() => expect(screen.getByTestId("diff-pane")).toBeTruthy());
      expect(screen.queryByTestId("reading-pane")).toBeNull();
    }
    if (size >= 768 && size < 1280) {
      fireEvent.click(screen.getByRole("button", { name: "Show inbox" }));
      expect(await screen.findByRole("dialog", { name: "Inbox" })).toBeTruthy();
    }
  },
);
test("resizing from desktop to phone replaces three panes with one and phone tabs", async () => {
  mount(`/r/${id}`);
  await screen.findByText("Overview");
  expect(screen.getAllByTestId(/-pane$/)).toHaveLength(3);
  expect(screen.queryByRole("navigation", { name: "Review tabs" })).toBeNull();
  act(() => resize(390));
  expect(screen.getAllByTestId(/-pane$/)).toHaveLength(1);
  expect(screen.queryByTestId("inbox-pane")).toBeNull();
  expect(screen.queryByTestId("diff-pane")).toBeNull();
  expect(screen.getByRole("navigation", { name: "Review tabs" })).toBeTruthy();
});
test("publish announces the next revision without switching or refetching the current revision", async () => {
  const { history, unmount } = mount(`/r/${id}`);
  await screen.findByText("Overview");
  newest = 2;
  const before = fetchMock.mock.calls.filter(([path]) => path.endsWith("/revisions/1")).length;
  act(() => {
    Events.opened[0]?.emit("publish", { reviewId: id, revision: 2 });
  });
  expect(await screen.findByText("Revision 2 is ready.")).toBeTruthy();
  expect(screen.getByRole("button", { name: /^Revision 1(?: of|,)/ })).toBeTruthy();
  expect(fetchMock.mock.calls.filter(([path]) => path.endsWith("/revisions/1"))).toHaveLength(before);
  expect(Events.opened).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Show" }));
  await waitFor(() => expect(history.location.search).toContain("rev=2"));
  await screen.findByRole("button", { name: "Revision 2 of 2" });
  unmount();
  expect(Events.opened[0]?.close).toHaveBeenCalledOnce();
});
test("inbox collapse survives reload and unavailable localStorage", async () => {
  const first = mount(`/r/${id}`);
  await screen.findByText("Overview");
  fireEvent.click(screen.getByRole("button", { name: "Collapse inbox" }));
  expect(JSON.parse(localStorage.getItem("recense.layout.v1") ?? "{}").inboxCollapsed).toBe(true);
  expect(screen.queryByTestId("inbox-pane")).toBeNull();
  first.unmount();
  const second = mount(`/r/${id}`);
  await screen.findByText("Overview");
  expect(screen.queryByTestId("inbox-pane")).toBeNull();
  second.unmount();
  localStorage.clear();
  window.dispatchEvent(new StorageEvent("storage", { key: null, storageArea: localStorage }));
  layoutStore.getSnapshot();
  vi.stubGlobal("localStorage", {
    getItem: () => {
      throw new Error("Storage denied");
    },
    setItem: () => {
      throw new Error("Storage denied");
    },
  });
  mount(`/r/${id}`);
  await screen.findByText("Overview");
  fireEvent.click(screen.getByRole("button", { name: "Collapse inbox" }));
  expect(screen.queryByTestId("inbox-pane")).toBeNull();
});

function reviewWithPendingLinkSettings(threads: ThreadView[] = []) {
  openingRevision({
    threads,
    writeupEmpty: false,
    writeup: { sections: [{ key: "overview", label: "Overview", topic: null, blocks: [draftBlock] }] },
  });
  return pendingLinkSettings();
}

function pendingLinkSettings() {
  const settings = Promise.withResolvers<Response>();
  const otherRequest = fetchMock.getMockImplementation();
  if (!otherRequest) throw new Error("Missing synthetic fetch");
  fetchMock.mockImplementation((path, init) =>
    path === "/api/v1/settings" ? settings.promise : otherRequest(path, init),
  );
  return settings;
}

function settingsWithPublicOrigin(publicOrigin: string) {
  const numeric = { value: 1, default: 1, file: null, override: null, fileError: false, source: "default" };
  return Response.json({
    publicOrigin,
    approvedActiveHours: numeric,
    approvedActiveLimit: numeric,
    doneDays: numeric,
    keys: { commands: resolveShortcuts({ file: {}, overrides: {}, fileErrors: new Set() }), fileError: false },
    serverTime: item.updatedAt,
  });
}

const grantPath = `/api/v1/reviews/${id}/grants`;
const grant = {
  id,
  scopes: ["comment", "pick"],
  createdAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + LIMITS.grantMs).toISOString(),
  contributors: 0,
};
const opinionCode = `op_${"a".repeat(43)}`;
const issueLabel = "Get a second opinion";
const revokeLabel = "Revoke second-opinion codes";

function mockGrants(active = false) {
  const pending = Promise.withResolvers<Response>();
  const fallback = fetchMock.getMockImplementation();
  if (!fallback) throw new Error("Missing synthetic fetch");
  fetchMock.mockImplementation(async (path, init) => {
    if (path !== grantPath) return fallback(path, init);
    if (init?.method === "POST") {
      const response = await pending.promise;
      if (response.ok) active = true;
      return response;
    }
    if (init?.method === "DELETE") {
      active = false;
      return new Response(null, { status: 204 });
    }
    return Response.json({ grants: active ? [grant] : [] });
  });
  return pending;
}

async function openItemMenu() {
  const name = width === 390 ? "More" : "More review actions";
  const trigger = await screen.findByRole("button", { name });
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  return within(await screen.findByRole("menu", { name }));
}

test.each([1280, 390])(
  "second opinions copy the plain item command and revoke all active codes at %i px",
  async (size) => {
    width = size;
    const settings = pendingLinkSettings();
    const pending = mockGrants();
    const writeText = vi.fn().mockResolvedValue(undefined);
    let contents: Promise<Blob> | undefined;
    class PromisedItem {
      constructor(data: Record<string, Promise<Blob>>) {
        contents = data["text/plain"];
      }
    }
    const write = vi.fn(async () => {
      await contents;
    });
    vi.stubGlobal("ClipboardItem", size === 390 ? PromisedItem : undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText, write } });
    mount(`/r/${id}?tab=docs&doc=plan.md&rev=1#thread-${id}`);
    await screen.findByRole("heading", { name: "plan.md" });
    const menu = await openItemMenu();
    const issue = menu.getByRole("menuitem", { name: issueLabel });
    const comment = menu.getByRole("menuitem", { name: "Comment on review" });
    expect(issue.querySelector("svg.lucide-messages-square")).not.toBeNull();
    expect(comment.querySelector("svg.lucide-message-square-plus")).not.toBeNull();
    expect(issue.getAttribute("aria-disabled")).toBe("true");
    expect(menu.queryByRole("menuitem", { name: revokeLabel })).toBeNull();
    settings.resolve(settingsWithPublicOrigin("https://team's.example"));
    await waitFor(() => expect(issue.getAttribute("aria-disabled")).not.toBe("true"));
    fireEvent.click(issue);
    if (size === 390) {
      expect(write).toHaveBeenCalledExactlyOnceWith([expect.any(PromisedItem)]);
      expect(contents).toBeInstanceOf(Promise);
    }
    expect(writeText).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        grantPath,
        expect.objectContaining({ method: "POST", body: JSON.stringify({ scopes: ["comment", "pick"] }) }),
      ),
    );
    pending.resolve(Response.json({ grant, code: opinionCode }, { status: 201 }));
    expect(await screen.findByText(/command copied/i)).toBeTruthy();
    expect(screen.getByText(/code works for 24 hours/i)).toBeTruthy();
    const expected = `Use the recense-opinion skill to give a second opinion:\nrecense opinion 'https://team'\\''s.example/r/${id}' --code ${opinionCode}`;
    if (size === 390) expect(await (await contents)?.text()).toBe(expected);
    else expect(writeText).toHaveBeenCalledExactlyOnceWith(expected);
    expect(document.body.textContent).not.toContain(opinionCode);

    const again = await openItemMenu();
    const revoke = await again.findByRole("menuitem", { name: revokeLabel });
    expect(revoke.previousElementSibling?.getAttribute("role")).toBe("separator");
    if (size === 390) {
      const download = again.getByRole("menuitem", { name: "Download" });
      expect(revoke.previousElementSibling?.previousElementSibling).toBe(download);
      expect(revoke.nextElementSibling?.getAttribute("role")).toBe("separator");
    } else {
      expect(revoke.nextElementSibling).toBe(again.getByRole("menuitem", { name: "Delete" }));
    }
    fireEvent.click(revoke);
    const dialog = within(await screen.findByRole("alertdialog", { name: /Revoke second-opinion codes/ }));
    expect(fetchMock).not.toHaveBeenCalledWith(grantPath, expect.objectContaining({ method: "DELETE" }));
    fireEvent.click(dialog.getByRole("button", { name: /Revoke/ }));
    expect(await screen.findByText("Second-opinion codes revoked")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(grantPath, expect.objectContaining({ method: "DELETE" }));
    const last = await openItemMenu();
    await waitFor(() => expect(last.queryByRole("menuitem", { name: revokeLabel })).toBeNull());
    expect(last.getByRole("menuitem", { name: issueLabel })).toBeTruthy();
  },
);

test.each(["issue", "copy"])(
  "a second-opinion %s failure uses a fixed error and never displays the code",
  async (failure) => {
    const pending = mockGrants();
    const writeText = vi.fn().mockRejectedValue(new Error("Clipboard unavailable"));
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    mount(`/r/${id}`);
    const menu = await openItemMenu();
    const issue = menu.getByRole("menuitem", { name: issueLabel });
    await waitFor(() => expect(issue.getAttribute("aria-disabled")).not.toBe("true"));
    fireEvent.click(issue);
    pending.resolve(
      failure === "issue"
        ? new Response(null, { status: 409 })
        : Response.json({ grant, code: opinionCode }, { status: 201 }),
    );
    expect(await screen.findByText(/Could not issue or copy the second-opinion code/)).toBeTruthy();
    expect(writeText).toHaveBeenCalledTimes(failure === "issue" ? 0 : 1);
    expect(document.body.textContent).not.toContain(opinionCode);
    if (failure === "copy")
      expect(await (await openItemMenu()).findByRole("menuitem", { name: revokeLabel })).toBeTruthy();
  },
);

test.each([1280, 390])("a moved item has no second-opinion actions at %i px", async (size) => {
  width = size;
  review = { ...item, movedTo: "https://hub.example" };
  mockGrants(true);
  mount(`/r/${id}`);
  await screen.findByRole("heading", { name: item.title, level: 1 });
  const menu = await openItemMenu();
  expect(menu.queryByRole("menuitem", { name: issueLabel })).toBeNull();
  expect(menu.queryByRole("menuitem", { name: revokeLabel })).toBeNull();
  expect(fetchMock.mock.calls.some(([path]) => path === grantPath)).toBe(false);
});

test.each([1280, 390])("a binned item allows revoking codes but never issuing them at %i px", async (size) => {
  width = size;
  mockGrants(true);
  if (size === 390) {
    mount(`/r/${id}`);
    await screen.findByRole("heading", { name: item.title, level: 1 });
    const menu = await openItemMenu();
    await menu.findByRole("menuitem", { name: revokeLabel });
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  }
  const fallback = fetchMock.getMockImplementation();
  if (!fallback) throw new Error("Missing synthetic fetch");
  fetchMock.mockImplementation(async (path, init) =>
    path === `/api/v1/reviews/${id}`
      ? Response.json({ error: { code: "review_in_bin", message: "In the bin." } }, { status: 409 })
      : fallback(path, init),
  );
  if (size === 390) await act(() => client.invalidateQueries({ queryKey: reviewQuery(id).queryKey }));
  else mount(`/r/${id}`);
  await screen.findByText("This review is in the bin.");
  const binned = await openItemMenu();
  expect(binned.queryByRole("menuitem", { name: issueLabel })).toBeNull();
  fireEvent.click(await binned.findByRole("menuitem", { name: revokeLabel }));
  const dialog = within(await screen.findByRole("alertdialog", { name: /Revoke second-opinion codes/ }));
  fireEvent.click(dialog.getByRole("button", { name: "Revoke codes" }));
  await screen.findByText("Second-opinion codes revoked");
  expect(fetchMock).toHaveBeenCalledWith(grantPath, expect.objectContaining({ method: "DELETE" }));
  expect(fetchMock.mock.calls.some(([path]) => path === `/api/v1/reviews/${id}/restore`)).toBe(false);
  if (size === 390) {
    const empty = await openItemMenu();
    expect(empty.queryByRole("menuitem", { name: revokeLabel })).toBeNull();
    expect(empty.queryByRole("menuitem", { name: issueLabel })).toBeNull();
  } else expect(screen.queryByRole("button", { name: "More review actions" })).toBeNull();
});

test.each(["loaded", "failed"])("page and spot links wait for settings (%s) and copy on click", async (outcome) => {
  width = 390;
  newest = 2;
  const publicOrigin = "https://review.example";
  const settings = reviewWithPendingLinkSettings();
  const href = `/r/${id}?rev=1&tab=writeup#block-${draftBlock.id}`;
  window.history.replaceState(null, "", href);
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  const { history } = mount(href);
  const paragraph = await screen.findByText(draftBlock.text);
  const more = screen.getByRole("button", { name: "More" });
  fireEvent.keyDown(more, { key: "ArrowDown" });
  const menuElement = await screen.findByRole("menu", { name: "More" });
  const menu = within(menuElement);
  expect(menu.getByRole("menuitem", { name: "Inbox" }).getAttribute("href")).toBe("/");
  expect(menu.getByRole("menuitem", { name: "Devices" }).getAttribute("href")).toBe("/devices");
  const pageCopy = menu.getByRole("menuitem", { name: "Copy link" });
  expect(pageCopy.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(pageCopy);
  expect(writeText).not.toHaveBeenCalled();
  fireEvent.keyDown(menuElement, { key: "Escape" });

  fireEvent.pointerDown(paragraph, { button: 0, pointerType: "touch" });
  fireEvent.pointerUp(paragraph, { button: 0, pointerType: "touch" });
  const bar = within(await screen.findByRole("region", { name: "Comment actions" }));
  expect(bar.getByRole("button", { name: "Comment" })).toBeTruthy();
  expect(bar.queryByRole("button", { name: "Copy link" })).toBeNull();

  settings.resolve(outcome === "failed" ? new Response(null, { status: 503 }) : settingsWithPublicOrigin(publicOrigin));
  const origin = outcome === "loaded" ? publicOrigin : location.origin;
  fireEvent.click(await bar.findByRole("button", { name: "Copy link" }));
  expect(writeText).toHaveBeenLastCalledWith(`${origin}/r/${id}?tab=writeup&from=1#block-${draftBlock.id}`);

  fireEvent.keyDown(more, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Copy link" }));
  expect(writeText).toHaveBeenLastCalledWith(`${origin}/r/${id}`);
  expect(await screen.findByText("Link copied")).toBeTruthy();
  expect(screen.queryByRole("menu")).toBeNull();

  await chooseRevision(2);
  await waitFor(() => expect(history.location.search).toContain("rev=2"));
  expect(history.location.search).toContain("tab=writeup");
});

test.each([
  { kind: "review", size: 900 },
  { kind: "review", size: 1280 },
  { kind: "publish", size: 900 },
  { kind: "publish", size: 1280 },
] as const)("the top bar copies the main $kind link from an older doc at $size px", async ({ kind, size }) => {
  width = size;
  newest = 2;
  review = { ...item, kind };
  if (kind === "publish") openingRevision({ docs: revision.docs, writeup: { sections: [] } });
  const settings = pendingLinkSettings();
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  const { history } = mount(`/r/${id}?tab=docs&doc=plan.md&rev=1#thread-${id}`);
  await screen.findByRole("heading", { name: "plan.md" });
  const copy = within(screen.getByRole("banner")).getByRole("button", { name: "Copy link" });
  expect(copy.hasAttribute("disabled")).toBe(true);
  fireEvent.click(copy);
  expect(write).not.toHaveBeenCalled();

  settings.resolve(settingsWithPublicOrigin("https://review.example"));
  await waitFor(() => expect(copy.hasAttribute("disabled")).toBe(false));
  expect(Object.fromEntries(new URLSearchParams(history.location.search))).toEqual({
    tab: "docs",
    doc: "plan.md",
    rev: "1",
  });
  expect(history.location.hash).toBe(`#thread-${id}`);
  fireEvent.click(copy);
  expect(write).toHaveBeenCalledExactlyOnceWith(`https://review.example/r/${id}`);
  expect(await screen.findByText("Link copied")).toBeTruthy();
});

test("the top bar shows the address bar hint when copying fails", async () => {
  vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("denied"));
  mount(`/r/${id}`);
  const copy = within(await screen.findByRole("banner")).getByRole("button", { name: "Copy link" });
  await waitFor(() => expect(copy.hasAttribute("disabled")).toBe(false));
  fireEvent.click(copy);
  expect(await screen.findByText("Could not copy the link. Copy it from the address bar.")).toBeTruthy();
});

for (const size of [900, 1280]) {
  test.each(["/", "/items", "/devices", "/settings"])(
    `the top bar omits Copy link on %s at ${size} px`,
    async (path) => {
      width = size;
      mount(path);
      const header = within(await screen.findByRole("banner"));
      expect(header.queryByRole("button", { name: "Copy link" })).toBeNull();
    },
  );
}

test("an open block menu gains Copy link when the settings read finishes", async () => {
  const settings = reviewWithPendingLinkSettings();
  const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  mount(`/r/${id}?tab=writeup`);
  fireEvent.keyDown(await screen.findByRole("button", { name: "Block actions" }), { key: "ArrowDown" });
  const menu = within(await screen.findByRole("menu", { name: "Block actions" }));
  expect(menu.getByRole("menuitem", { name: "Comment" })).toBeTruthy();
  expect(menu.queryByRole("menuitem", { name: "Copy link" })).toBeNull();

  settings.resolve(settingsWithPublicOrigin("https://review.example"));
  const copy = await menu.findByRole("menuitem", { name: "Copy link" });
  // A failed refetch leaves the last loaded origin available to the open menu.
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await act(() => client.refetchQueries({ queryKey: settingsQuery().queryKey }));
  fireEvent.click(copy);
  expect(writeText).toHaveBeenCalledExactlyOnceWith(
    `https://review.example/r/${id}?tab=writeup&from=1#block-${draftBlock.id}`,
  );
});

test("the unsent thread's open menu enables Copy link when the public origin arrives", async () => {
  const threadId = "22222222-2222-4222-8222-222222222222";
  const settings = reviewWithPendingLinkSettings([{ ...diffThread, id: threadId }]);
  const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  mount(`/r/${id}?tab=comments`);
  fireEvent.keyDown(await screen.findByRole("button", { name: "Thread actions" }), { key: "ArrowDown" });
  const copy = await screen.findByRole("menuitem", { name: "Copy link" });
  expect(copy.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(copy);
  expect(writeText).not.toHaveBeenCalled();
  settings.resolve(settingsWithPublicOrigin("https://review.example"));
  await waitFor(() => expect(copy.hasAttribute("aria-disabled")).toBe(false));
  fireEvent.click(copy);
  expect(writeText).toHaveBeenCalledExactlyOnceWith(
    `https://review.example/r/${id}?tab=comments&from=1#thread-${threadId}`,
  );
  expect(await screen.findByText("Link copied")).toBeTruthy();
});

test("the phone menu starts with Refresh, which refetches and reconnects without touching drafts", async () => {
  width = 390;
  const draft = draftKey(id, draftTarget);
  localStorage.setItem(draft, "Keep me");
  const { history } = mount(`/r/${id}`);
  await screen.findByRole("button", { name: /^Revision 1(?: of|,)/ });
  await waitFor(() => expect(Events.opened).toHaveLength(1));
  const streams = Events.opened.length;
  const reviewCalls = () => fetchMock.mock.calls.filter(([path]) => path === `/api/v1/reviews/${id}`).length;
  const before = reviewCalls();
  fireEvent.keyDown(screen.getByRole("button", { name: "More" }), { key: "ArrowDown" });
  const menu = within(await screen.findByRole("menu", { name: "More" }));
  expect(menu.getAllByRole("menuitem")[0]?.textContent).toBe("Refresh");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await act(async () => {
      fireEvent.click(menu.getByRole("menuitem", { name: "Refresh" }));
    });
    expect(Events.opened.length).toBe(streams + 1);
    act(() => Events.opened.at(-1)?.open());
    // Pass query-refresh's 200 ms batch and useRefresh's 300 ms settling delay.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(301);
    });
    expect(reviewCalls()).toBe(before + 1);
    // Also pass reconnectReviewEvents' 3000 ms fallback deadline: no second fetch.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(reviewCalls()).toBe(before + 1);
  } finally {
    vi.useRealTimers();
  }
  expect(localStorage.getItem(draft)).toBe("Keep me");
  expect(history.location.pathname).toBe(`/r/${id}`);
});

// Refresh waits up to three seconds for the new stream to open, and the test stream never does: run
// that wait on a fake clock, then hand the rest back to real timers for Testing Library's polling.
async function clickRefreshWithoutStream() {
  const refresh = within(await screen.findByRole("menu", { name: "More" })).getByRole("menuitem", { name: "Refresh" });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  try {
    fireEvent.click(refresh);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
  } finally {
    vi.useRealTimers();
  }
}

test("Refresh retries a failed immutable file query and skips a loaded one", async () => {
  width = 390;
  mount(`/r/${id}`);
  await screen.findByRole("button", { name: /^Revision 1(?: of|,)/ });
  const failing = vi.fn(async () => {
    throw new Error("offline");
  });
  const failed = new QueryObserver(client, { queryKey: ["file-diff", "bad"], queryFn: failing, retry: false });
  const stopFailed = failed.subscribe(() => {});
  client.setQueryData(["file-diff", "good"], "loaded");
  const loadedFetch = vi.fn(async () => "again");
  const loaded = new QueryObserver(client, {
    queryKey: ["file-diff", "good"],
    queryFn: loadedFetch,
    staleTime: Infinity,
  });
  const stopLoaded = loaded.subscribe(() => {});
  await waitFor(() => expect(failing).toHaveBeenCalledOnce());
  fireEvent.keyDown(screen.getByRole("button", { name: "More" }), { key: "ArrowDown" });
  await clickRefreshWithoutStream();
  await waitFor(() => expect(failing).toHaveBeenCalledTimes(2));
  expect(loadedFetch).not.toHaveBeenCalled();
  stopFailed();
  stopLoaded();
});

test("Refresh refetches by itself when the new stream does not open", async () => {
  width = 390;
  mount(`/r/${id}`);
  await screen.findByRole("button", { name: /^Revision 1(?: of|,)/ });
  await waitFor(() => expect(Events.opened).toHaveLength(1));
  const reviewCalls = () => fetchMock.mock.calls.filter(([path]) => path === `/api/v1/reviews/${id}`).length;
  const before = reviewCalls();
  fireEvent.keyDown(screen.getByRole("button", { name: "More" }), { key: "ArrowDown" });
  await clickRefreshWithoutStream();
  await waitFor(() => expect(reviewCalls()).toBe(before + 1));
});

test("the desktop header has a Refresh button on every page that has the frame", async () => {
  for (const path of ["/", `/r/${id}`, "/devices"]) {
    const prior = Events.opened.length;
    const view = mount(path);
    const refresh = await screen.findByRole("button", { name: "Refresh" });
    await waitFor(() => expect(Events.opened.length).toBe(prior + 1));
    act(() => refresh.focus());
    fireEvent.click(refresh);
    await waitFor(() => expect(Events.opened.length).toBe(prior + 2));
    expect(refresh.getAttribute("aria-busy")).toBe("true");
    expect(refresh.getAttribute("aria-disabled")).toBe("true");
    expect((refresh as HTMLButtonElement).disabled).toBe(false);
    expect(document.activeElement).toBe(refresh);
    act(() => Events.opened.at(-1)?.open());
    await waitFor(() => expect(refresh.getAttribute("aria-busy")).not.toBe("true"));
    expect(refresh.getAttribute("aria-disabled")).not.toBe("true");
    expect(document.activeElement).toBe(refresh);
    view.unmount();
    cleanup();
  }
});

test("phone inbox menu offers Devices and Pair a device", async () => {
  width = 390;
  mount();
  await screen.findByRole("heading", { name: "Inbox" });
  fireEvent.keyDown(screen.getByRole("button", { name: "More" }), { key: "ArrowDown" });
  const menu = within(await screen.findByRole("menu", { name: "More" }));
  expect(menu.getByRole("menuitem", { name: "Devices" }).getAttribute("href")).toBe("/devices");
  expect(menu.getByRole("menuitem", { name: "Pair a device" }).getAttribute("href")).toBe("/devices/pair");
});

test("hides Docs without docs, defaults bad search values, and keeps diff visible on desktop", async () => {
  layoutStore.update({ pane: { desktop: "split", tablet: "tabs" } });
  fetchMock.mockImplementation(async (path: string) => {
    if (path.endsWith("/revisions/1")) return Response.json({ ...revision, docs: [] });
    if (path === "/api/v1/reviews")
      return Response.json({
        approvedActiveHours: 12,
        approvedActiveLimit: 5,
        serverTime: new Date(Date.now()).toISOString(),
        items: [item],
      });
    return Response.json({ ...item, revisions: [{ seq: 1, createdAt: item.updatedAt }] });
  });
  const { history } = mount(`/r/${id}?rev=-1&tab=diff&thread=bad`);
  await screen.findByText("Overview");
  expect(screen.queryByRole(width < 768 ? "link" : "tab", { name: /^Docs(?: \d+)?$/ })).toBeNull();
  expect(screen.getByTestId("diff-pane")).toBeTruthy();
  const reading = within(screen.getByRole("tablist", { name: "Reading tabs" }));
  expect(
    reading
      .getByRole(width < 768 ? "link" : "tab", { name: "Writeup" })
      .getAttribute(width < 768 ? "aria-current" : "aria-selected"),
  ).toBe(width < 768 ? "page" : "true");
  fireEvent.click(reading.getByRole(width < 768 ? "link" : "tab", { name: /Comments/ }));
  await waitFor(() => expect(history.location.search).toContain("tab=comments"));
  expect(history.location.search).not.toContain("thread");
  expect(history.location.search).not.toContain("rev=-1");
});

test("one owner stream survives navigation from inbox through review and devices, closing on unmount", async () => {
  const { history, unmount } = mount();
  await screen.findByRole("heading", { name: "Inbox", level: 1 });
  expect(Events.opened).toHaveLength(1);
  expect(Events.opened[0]?.url).toBe("/api/v1/events");
  act(() => history.push(`/r/${id}`));
  await screen.findByText("Overview");
  act(() => history.push("/devices"));
  await screen.findByRole("heading", { name: "Devices" });
  expect(Events.opened).toHaveLength(1);
  expect(Events.opened[0]?.close).not.toHaveBeenCalled();
  unmount();
  expect(Events.opened[0]?.close).toHaveBeenCalledOnce();
});

test("pairing starts the owner stream only after sign-in succeeds", async () => {
  rememberPairingSecret("synthetic-pairing-secret");
  const paired = Promise.withResolvers<Response>();
  const fallback = fetchMock.getMockImplementation();
  fetchMock.mockImplementation((path, init) =>
    path === "/api/v1/session" ? paired.promise : (fallback?.(path, init) as Promise<Response>),
  );
  mount("/pair");
  await screen.findByText("Pairing…");
  expect(Events.opened).toHaveLength(0);
  await act(async () => paired.resolve(new Response(null, { status: 204 })));
  await screen.findByRole("heading", { name: "Inbox", level: 1 });
  expect(Events.opened).toHaveLength(1);
  expect(Events.opened[0]?.url).toBe("/api/v1/events");
});

test("one page load fetches the review payload once when the stream opens during loading", async () => {
  const ready = Promise.withResolvers<void>();
  const fallback = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, init) => {
    await ready.promise;
    return fallback?.(path, init) as Promise<Response>;
  });
  mount(`/r/${id}`);
  await waitFor(() => expect(Events.opened).toHaveLength(1));
  const invalidate = vi.spyOn(client, "invalidateQueries");
  expect(invalidate).not.toHaveBeenCalled();
  act(() => Events.opened[0]?.open());
  ready.resolve();
  await screen.findByText("Overview");
  await waitFor(() => expect(invalidate).toHaveBeenCalledOnce());
  await act(async () => {
    await invalidate.mock.results[0]?.value;
  });
  for (const path of ["/api/v1/reviews", `/api/v1/reviews/${id}`, `/api/v1/reviews/${id}/revisions/1`])
    expect(fetchMock.mock.calls.filter(([url]) => url === path)).toHaveLength(1);
});

test("the first stream open recovers a publication after the initial inbox snapshot", async () => {
  vi.stubGlobal("navigator", {});
  const arrival = { ...item, id: "22222222-2222-4222-8222-222222222222", title: "Published before subscription" };
  let items = [item];
  const fallback = fetchMock.getMockImplementation();
  fetchMock.mockImplementation((path, init) =>
    path === "/api/v1/reviews"
      ? Promise.resolve(
          Response.json({
            approvedActiveHours: 12,
            approvedActiveLimit: 5,
            serverTime: new Date(Date.now()).toISOString(),
            items,
          }),
        )
      : (fallback?.(path, init) as Promise<Response>),
  );
  mount();
  await screen.findByText(item.title);
  expect(screen.queryByText(arrival.title)).toBeNull();
  items = [item, arrival];
  // No event can arrive before subscription; the first open must fetch the missed publication.
  act(() => Events.opened[0]?.open());
  await screen.findByText(arrival.title);
});

test("the first inbox response establishes the baseline even when a stale cache was shown first", async () => {
  const arrival = { ...item, id: "22222222-2222-4222-8222-222222222222", title: "Already present at first response" };
  client.setQueryData<InboxData>(["inbox"], {
    groups: [],
    approvedActiveHours: 12,
    approvedActiveLimit: 5,
    serverTime: new Date(Date.now()).toISOString(),
    receivedAt: Date.now(),
    receivedMono: performance.now(),
    items: [item],
  });
  const response = Promise.withResolvers<Response>();
  const fallback = fetchMock.getMockImplementation();
  fetchMock.mockImplementation((path, init) =>
    path === "/api/v1/reviews" ? response.promise : (fallback?.(path, init) as Promise<Response>),
  );
  const { container } = mount();
  await screen.findByText(item.title);
  expect(container.querySelector(".em-inbox-new")).toBeNull();
  await act(async () =>
    response.resolve(
      Response.json({
        approvedActiveHours: 12,
        approvedActiveLimit: 5,
        serverTime: new Date(Date.now()).toISOString(),
        items: [item, arrival],
      }),
    ),
  );
  await screen.findByText(arrival.title);
  expect(container.querySelector(".em-inbox-new")).toBeNull();
});

test("a review published while away highlights once on return, including after a background inbox fetch", async () => {
  const arrival = { ...item, id: "22222222-2222-4222-8222-222222222222", title: "Published while on devices" };
  let items = [item];
  const fallback = fetchMock.getMockImplementation();
  fetchMock.mockImplementation((path, init) =>
    path === "/api/v1/reviews"
      ? Promise.resolve(
          Response.json({
            approvedActiveHours: 12,
            approvedActiveLimit: 5,
            serverTime: new Date(Date.now()).toISOString(),
            items,
          }),
        )
      : (fallback?.(path, init) as Promise<Response>),
  );
  const { history, container } = mount();
  await screen.findByText(item.title);
  expect(container.querySelector(".em-inbox-new")).toBeNull();
  act(() => history.push("/devices"));
  await screen.findByRole("heading", { name: "Devices" });
  items = [item, arrival];
  act(() => Events.opened[0]?.emit("publish", { reviewId: arrival.id, revision: 1 }));
  await act(async () => {
    await client.fetchQuery(inboxQuery());
  });
  act(() => history.push("/"));
  await screen.findByText(arrival.title);
  await waitFor(() =>
    expect(screen.getByText(arrival.title).closest("a")?.classList.contains("em-inbox-new")).toBe(true),
  );
  act(() => history.push("/devices"));
  await screen.findByRole("heading", { name: "Devices" });
  act(() => history.push("/"));
  await screen.findByText(arrival.title);
  expect(container.querySelector(".em-inbox-new")).toBeNull();
});

test("an arrival hidden by a filter consumes its highlight before the filter is cleared", async () => {
  const arrival = { ...item, id: "22222222-2222-4222-8222-222222222222", title: "Hidden arrival" };
  const { container } = mount();
  await screen.findByText(item.title);
  fireEvent.change(screen.getByRole("textbox", { name: "Search items" }), { target: { value: item.title } });
  vi.useFakeTimers();
  try {
    await act(async () => {
      client.setQueryData<InboxData>(["inbox"], {
        groups: [],
        approvedActiveHours: 12,
        approvedActiveLimit: 5,
        serverTime: new Date(Date.now()).toISOString(),
        receivedAt: Date.now(),
        receivedMono: performance.now(),
        items: [item, arrival],
      });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.queryByText(arrival.title)).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Search items" }), { target: { value: "" } });
    expect(screen.getByText(arrival.title)).toBeTruthy();
    expect(container.querySelector(".em-inbox-new")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test.each([false, true])(
  "inbox highlights only first-seen arrivals for one second (initially empty: %s)",
  async (empty) => {
    if (empty) {
      const fallback = fetchMock.getMockImplementation();
      fetchMock.mockImplementation((path, init) =>
        path === "/api/v1/reviews"
          ? Promise.resolve(
              Response.json({
                approvedActiveHours: 12,
                approvedActiveLimit: 5,
                serverTime: new Date(Date.now()).toISOString(),
                items: [],
              }),
            )
          : (fallback?.(path, init) as Promise<Response>),
      );
    }
    const { container } = mount();
    if (empty) await screen.findByText("No reviews yet.");
    else await screen.findByText(item.title);
    expect(container.querySelector(".em-inbox-new")).toBeNull();
    const arrival = { ...item, id: "22222222-2222-4222-8222-222222222222", title: "New synthetic review" };
    const initial = empty ? [] : [item];
    vi.useFakeTimers();
    try {
      async function items(values: InboxItem[]) {
        await act(async () => {
          client.setQueryData<InboxData>(["inbox"], {
            groups: [],
            approvedActiveHours: 12,
            approvedActiveLimit: 5,
            serverTime: new Date(Date.now()).toISOString(),
            receivedAt: Date.now(),
            receivedMono: performance.now(),
            items: values,
          });
          await vi.advanceTimersByTimeAsync(0);
        });
      }
      await items([...initial, arrival]);
      expect(screen.getByText(arrival.title).closest("a")?.classList.contains("em-inbox-new")).toBe(true);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      await items([...initial, { ...arrival, unsentCount: 3 }]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(499);
      });
      expect(container.querySelectorAll(".em-inbox-new")).toHaveLength(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(container.querySelector(".em-inbox-new")).toBeNull();
      await items(initial);
      await items([...initial, arrival]);
      expect(container.querySelector(".em-inbox-new")).toBeNull();
      fireEvent.change(screen.getByRole("textbox", { name: "Search items" }), { target: { value: "nothing" } });
      fireEvent.change(screen.getByRole("textbox", { name: "Search items" }), { target: { value: "" } });
      expect(container.querySelector(".em-inbox-new")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  },
);

test("review route saves a selected doc span, refreshes its thread, sends it, then enables approval", async () => {
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([
    new DOMRect(0, 100, 200, 20),
  ] as unknown as DOMRectList);
  const block = {
    id: "doc-12345678-12345678",
    section: "doc-12345678",
    kind: "paragraph",
    html: "<p>Plant a seed.</p>",
    text: "Plant a seed.",
  };
  let saved: ThreadView | undefined;
  let sent = false;
  const posts: { path: string; body: unknown }[] = [];
  fetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      posts.push({ path, body });
      if (path.endsWith("/threads"))
        saved = {
          id,
          target: body.target,
          createdOn: 1,
          state: "open",
          placement: {
            status: "placed",
            location: { kind: "doc-span", path: "plan.md", blockId: block.id, start: 8, end: 12 },
          },
          comments: [{ id, body: body.body, author: "user", sent: false, sentOn: null }],
        };
      if (path.endsWith("/sends") && saved) {
        sent = true;
        saved = {
          ...saved,
          state: "sent",
          comments: saved.comments.map((comment) => ({ ...comment, sent: true, sentOn: 1 })),
        };
      }
      return Response.json({ threadId: id, commentId: id, sendId: id }, { status: 201 });
    }
    const current = { ...item, unsentCount: saved && !sent ? 1 : 0 };
    if (path === "/api/v1/reviews")
      return Response.json({
        approvedActiveHours: 12,
        approvedActiveLimit: 5,
        serverTime: new Date(Date.now()).toISOString(),
        items: [current],
      });
    if (path.endsWith("/revisions/1"))
      return Response.json({
        ...revision,
        docs: [{ path: "plan.md", kind: "markdown", blocks: [block] }],
        threads: saved ? [saved] : [],
      });
    return Response.json({ ...current, revisions: [{ seq: 1, createdAt: item.updatedAt }] });
  });
  const { container } = mount(`/r/${id}?tab=docs`);
  const paragraph = await screen.findByText("Plant a seed.");
  const node = paragraph.firstChild;
  const selection = window.getSelection();
  if (!node || !selection) throw new Error("Missing selection fixture");
  const range = document.createRange();
  range.setStart(node, 8);
  range.setEnd(node, 12);
  selection.removeAllRanges();
  selection.addRange(range);
  fireEvent.mouseUp(paragraph);
  fireEvent.click(screen.getByRole("button", { name: "Comment" }));
  fireEvent.change(screen.getByLabelText("Comment"), { target: { value: "Explain the seed" } });
  fireEvent.click(screen.getByRole("button", { name: "Save comment" }));
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Comment" })).toBeNull());
  fireEvent.click(await screen.findByRole("button", { name: "1 comment" }));
  expect(within(screen.getByRole("dialog", { name: "Comment thread" })).getByText("Explain the seed")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(posts[0]).toEqual({
    path: `/api/v1/reviews/${id}/threads`,
    body: {
      revision: 1,
      target: { kind: "doc-span", path: "plan.md", blockId: block.id, quote: "seed", prefix: "Plant a ", suffix: "." },
      body: "Explain the seed",
    },
  });
  await screen.findByText("1 unsent comment");
  expect((screen.getByRole("button", { name: /^Approve/ }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByText(/No agent is waiting. recense keeps this until one picks it up/);
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  fireEvent.click(screen.getByRole("button", { name: "1 comment" }));
  expect(within(screen.getByRole("dialog", { name: "Comment thread" })).getByText("Sent")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  expect((screen.getByRole("button", { name: /^Approve/ }) as HTMLButtonElement).disabled).toBe(false);
  expect(container.querySelector('section[aria-label="Send feedback"]')).toBeNull();
});

const draftBlock: RenderedBlock = {
  id: "overview-12345678",
  section: "overview",
  kind: "paragraph",
  text: "Plant a seed.",
  html: "<p>Plant a seed.</p>",
};
const draftTarget: Target = {
  kind: "writeup-span",
  blockId: draftBlock.id,
  quote: "seed",
  prefix: "Plant a ",
  suffix: ".",
};
function withDraftBlock() {
  const fallback = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path.includes("/revisions/"))
      return Response.json({
        ...revision,
        writeup: { sections: [{ key: "overview", label: "Overview", topic: null, blocks: [draftBlock] }] },
      });
    if (!fallback) throw new Error("Missing fetch fixture");
    return fallback(path, init);
  });
}
function selectSeed() {
  const paragraph = screen.getByText("Plant a seed.");
  const node = paragraph.firstChild;
  const selection = window.getSelection();
  if (!node || !selection) throw new Error("Missing selection fixture");
  const range = document.createRange();
  range.setStart(node, 8);
  range.setEnd(node, 12);
  selection.removeAllRanges();
  selection.addRange(range);
  fireEvent.mouseUp(paragraph);
  selection.removeAllRanges();
  fireEvent.click(screen.getByRole("button", { name: "Comment" }));
}
test.each([1280, 900, 390])("Show opens Comments and focuses the draft kept with Escape at %i px", async (size) => {
  width = size;
  review = { ...item, unsentCount: 0 };
  withDraftBlock();
  const { history } = mount(`/r/${id}`);
  await screen.findByText("Plant a seed.");
  selectSeed();
  const composer = screen.getByLabelText("Comment");
  fireEvent.change(composer, { target: { value: "Keep this draft" } });
  fireEvent.keyDown(composer, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Comment" })).toBeNull());
  const bar = within(screen.getByRole("region", { name: width < 768 ? "Send and approve" : "Send feedback" }));
  expect(bar.getByText("1 unsaved comment: save or discard it first.").closest("[hidden]")).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send" }).disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: /^Approve/ }).disabled).toBe(true);
  fireEvent.click(bar.getByRole("button", { name: "Show" }));
  const drafts = within(await screen.findByRole("region", { name: "Unsaved comments" }));
  await waitFor(() => expect(document.activeElement).toBe(drafts.getByRole("heading", { name: /Unsaved comments/ })));
  expect(history.location.search).toContain("tab=comments");
  expect(drafts.getByText("Keep this draft")).toBeTruthy();
  fireEvent.click(drafts.getByRole("button", { name: "Discard" }));
  expect(screen.queryByRole("region", { name: "Unsaved comments" })).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send" }).disabled).toBe(false);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: /^Approve/ }).disabled).toBe(false);
});

test("reload discovers drafts without a supplied target; Resume restores text and scrolls, Discard removes", async () => {
  withDraftBlock();
  const first = mount(`/r/${id}`);
  await screen.findByText("Plant a seed.");
  selectSeed();
  fireEvent.change(screen.getByLabelText("Comment"), { target: { value: "Recover after reload" } });
  first.unmount();
  client.clear();
  const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
  const second = mount(`/r/${id}?tab=comments`);
  const drafts = within(await screen.findByRole("region", { name: "Unsaved comments" }));
  expect(drafts.getByText("Recover after reload")).toBeTruthy();
  fireEvent.click(drafts.getByRole("button", { name: "Resume" }));
  expect(((await screen.findByLabelText("Comment")) as HTMLTextAreaElement).value).toBe("Recover after reload");
  await waitFor(() =>
    expect(scroll.mock.instances.some((node) => (node as HTMLElement).id === `block-${draftBlock.id}`)).toBe(true),
  );
  second.unmount();
  client.clear();
  mount(`/r/${id}?tab=comments`);
  const restored = within(await screen.findByRole("region", { name: "Unsaved comments" }));
  fireEvent.click(restored.getByRole("button", { name: "Discard" }));
  expect(localStorage.getItem(draftKey(id, draftTarget))).toBeNull();
  expect(screen.queryByRole("region", { name: "Unsaved comments" })).toBeNull();
});
test("unreadable draft targets offer only Discard and other reviews' drafts stay hidden", async () => {
  const key = `recense.draft.${id}.not-json`;
  localStorage.setItem(key, "Unreadable draft");
  localStorage.setItem(draftKey("22222222-2222-4222-8222-222222222222", draftTarget), "Other review");
  mount(`/r/${id}?tab=comments`);
  const drafts = within(await screen.findByRole("region", { name: "Unsaved comments" }));
  expect(drafts.queryByRole("button", { name: "Resume" })).toBeNull();
  expect(drafts.getAllByRole("button", { name: "Discard" })).toHaveLength(1);
  fireEvent.click(drafts.getByRole("button", { name: "Discard" }));
  expect(localStorage.getItem(key)).toBeNull();
});
test("saved reply clears before delayed metadata while revision refresh regroups its composer", async () => {
  let saved = false;
  const metadata = Promise.withResolvers<Response>();
  const thread: ThreadView = {
    id,
    target: draftTarget,
    createdOn: 1,
    state: "sent",
    placement: { status: "placed", location: { kind: "writeup-span", blockId: draftBlock.id, start: 8, end: 12 } },
    comments: [{ id, author: "user", body: "Earlier comment", sent: true, sentOn: 1 }],
  };
  fetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      saved = true;
      return Response.json({ commentId: id }, { status: 201 });
    }
    if (path === "/api/v1/reviews")
      return Response.json({
        approvedActiveHours: 12,
        approvedActiveLimit: 5,
        serverTime: new Date(Date.now()).toISOString(),
        items: [item],
      });
    if (path.includes("/revisions/"))
      return Response.json({
        ...revision,
        threads: [
          {
            ...thread,
            state: saved ? "open" : "sent",
            comments: saved
              ? [
                  ...thread.comments,
                  {
                    id: "22222222-2222-4222-8222-222222222222",
                    author: "user",
                    body: "Saved reply",
                    sent: false,
                    sentOn: null,
                  },
                ]
              : thread.comments,
          },
        ],
      });
    if (saved) return metadata.promise;
    return Response.json({ ...item, revisions: [{ seq: 1, createdAt: item.updatedAt }] });
  });
  mount(`/r/${id}?tab=comments`);
  fireEvent.click(await screen.findByRole("button", { name: "Reply" }));
  const original = await screen.findByLabelText("Reply");
  fireEvent.change(original, { target: { value: "Saved reply" } });
  const key = `${draftKey(id, draftTarget)}.reply.${id}`;
  expect(localStorage.getItem(key)).toBe("Saved reply");
  fireEvent.click(screen.getByRole("button", { name: "Save comment" }));
  try {
    await screen.findByText("Saved reply", { selector: "p" });
    await waitFor(() => expect(original.isConnected).toBe(false));
    expect(localStorage.getItem(key)).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Reply" })).toBeNull();
  } finally {
    metadata.resolve(Response.json({ ...item, revisions: [{ seq: 1, createdAt: item.updatedAt }] }));
  }
});
test.each(["Send", "Approve"])(
  "%s waits for the delayed revision on screen and instructions survive",
  async (action) => {
    newest = 2;
    const delayed = Promise.withResolvers<Response>();
    const fallback = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path.endsWith("/revisions/2")) return delayed.promise;
      if (init?.method === "POST") return Response.json({ sendId: id }, { status: 201 });
      if (path === `/api/v1/reviews/${id}`)
        return Response.json({
          ...item,
          unsentCount: 0,
          newestRevision: 2,
          revisions: [1, 2].map((seq) => ({ seq, createdAt: item.updatedAt })),
        });
      if (!fallback) throw new Error("Missing fetch fixture");
      return fallback(path, init);
    });
    mount(`/r/${id}?rev=1`);
    await screen.findByText("Overview");
    fireEvent.keyDown(document.body, { key: "s" });
    fireEvent.change(screen.getByLabelText("Instructions"), { target: { value: "Keep these instructions" } });
    await chooseRevision(2);
    try {
      await waitFor(() => expect(fetchMock.mock.calls.some(([path]) => path.endsWith("/revisions/2"))).toBe(true));
      const header = within(screen.getByRole("region", { name: "Review header" }));
      for (const name of [/^Send/, /^Approve/]) {
        const button = header.getByRole("button", { name }) as HTMLButtonElement;
        expect(button.disabled).toBe(true);
        fireEvent.click(button);
      }
      expect(header.getByText("Loading revision…")).toBeTruthy();
      expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
      expect((screen.getByLabelText("Instructions") as HTMLTextAreaElement).value).toBe("Keep these instructions");
    } finally {
      delayed.resolve(Response.json({ ...revision, seq: 2 }));
    }
    await waitFor(() => expect(screen.queryByText("Loading revision…")).toBeNull());
    expect(screen.getByText("Overview")).toBeTruthy();
    expect((screen.getByLabelText("Instructions") as HTMLTextAreaElement).value).toBe("Keep these instructions");
    for (const name of [/^Send/, /^Approve/])
      expect((screen.getByRole("button", { name }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${action}`) }));
    // Approving asks first.
    if (action === "Approve")
      fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Approve" }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        `/api/v1/reviews/${id}/sends`,
        expect.objectContaining({
          body: JSON.stringify(
            action === "Approve"
              ? { revision: 2, kind: "approve" }
              : { revision: 2, kind: "go", mode: "fix-clear", instruction: "Keep these instructions" },
          ),
        }),
      ),
    );
  },
);
test("failed revision disables Send and Approve with a reason, preserving instructions through retry", async () => {
  newest = 2;
  let failed = true;
  const fallback = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path.endsWith("/revisions/2") && failed)
      return Response.json({ error: { code: "internal", message: "Synthetic failure" } }, { status: 500 });
    if (path === `/api/v1/reviews/${id}`)
      return Response.json({
        ...item,
        unsentCount: 0,
        newestRevision: 2,
        revisions: [1, 2].map((seq) => ({ seq, createdAt: item.updatedAt })),
      });
    if (!fallback) throw new Error("Missing fetch fixture");
    return fallback(path, init);
  });
  mount(`/r/${id}?rev=1`);
  await screen.findByText("Overview");
  fireEvent.keyDown(document.body, { key: "s" });
  fireEvent.change(screen.getByLabelText("Instructions"), { target: { value: "Keep through failure" } });
  await chooseRevision(2);
  await screen.findByRole("button", { name: "Retry" });
  const header = within(screen.getByRole("region", { name: "Review header" }));
  expect(header.getByText("Could not load this revision.")).toBeTruthy();
  for (const name of [/^Send/, /^Approve/])
    expect((header.getByRole("button", { name }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByLabelText("Instructions") as HTMLTextAreaElement).value).toBe("Keep through failure");
  failed = false;
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByText("Overview");
  for (const name of [/^Send/, /^Approve/])
    expect((header.getByRole("button", { name }) as HTMLButtonElement).disabled).toBe(false);
  expect((screen.getByLabelText("Instructions") as HTMLTextAreaElement).value).toBe("Keep through failure");
});
test("unplaced thread navigates through the router to its original revision", async () => {
  newest = 2;
  const fallback = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path.includes("/revisions/"))
      return Response.json({
        ...revision,
        seq: Number(path.split("/").at(-1)),
        threads: [
          {
            id,
            target: draftTarget,
            createdOn: 1,
            state: "open",
            placement: { status: "unplaced", reason: "block-gone" },
            comments: [],
          },
        ],
      });
    if (!fallback) throw new Error("Missing fetch fixture");
    return fallback(path, init);
  });
  const { history } = mount(`/r/${id}?rev=2&tab=comments`);
  fireEvent.click(await screen.findByRole("link", { name: "revision 1" }));
  await waitFor(() => expect(history.location.search).toContain("rev=1"));
  expect(history.location.search).toContain(`thread=${id}`);
  expect(history.location.hash).toBe(`#thread-${id}`);
});

test("resuming a placed reply focuses its single thread composer and save clears Follow-up", async () => {
  let saved = false;
  const thread: ThreadView = {
    id,
    target: draftTarget,
    createdOn: 1,
    state: "open",
    placement: { status: "placed", location: { kind: "writeup-span", blockId: draftBlock.id, start: 8, end: 12 } },
    comments: [],
  };
  const fallback = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      saved = true;
      return Response.json({ commentId: id }, { status: 201 });
    }
    if (path.includes("/revisions/"))
      return Response.json({
        ...revision,
        writeup: { sections: [{ key: "overview", label: "Overview", topic: null, blocks: [draftBlock] }] },
        threads: [
          { ...thread, comments: saved ? [{ id, author: "user", body: "Follow-up", sent: false, sentOn: null }] : [] },
        ],
      });
    if (!fallback) throw new Error("Missing fetch fixture");
    return fallback(path, init);
  });
  localStorage.setItem(draftKey(id, draftTarget, id), "Follow-up");
  const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
  const { history } = mount(`/r/${id}?tab=comments`);
  fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
  await waitFor(() => expect(screen.getAllByLabelText("Reply")).toHaveLength(1));
  const reply = screen.getByLabelText("Reply") as HTMLTextAreaElement;
  expect(reply.value).toBe("Follow-up");
  expect(screen.queryByRole("region", { name: "Resumed comment" })).toBeNull();
  await waitFor(() => expect(history.location.search).toContain(`thread=${id}`));
  expect(history.location.search).toContain("tab=comments");
  await waitFor(() => expect(document.activeElement).toBe(reply));
  expect(scroll.mock.instances.some((node) => (node as HTMLElement).id === `thread-${id}`)).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Save comment" }));
  await screen.findByText("Follow-up", { selector: "p" });
  expect(screen.queryByRole("textbox", { name: "Reply" })).toBeNull();
  expect(localStorage.getItem(draftKey(id, draftTarget, id))).toBeNull();
});

function queriesIdle() {
  if (client.isFetching() === 0) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const unsubscribe = client.getQueryCache().subscribe(() => {
      if (client.isFetching() === 0) {
        unsubscribe();
        resolve();
      }
    });
  });
}

function navigationFixture({ cold = false, threads = true, unplaced = false } = {}) {
  let refresh = 0;
  const delayed = cold ? Promise.withResolvers<Response>() : undefined;
  const thread: ThreadView = {
    id,
    target: draftTarget,
    createdOn: 1,
    state: "open",
    placement: unplaced
      ? { status: "unplaced", reason: "block-gone" }
      : { status: "placed", location: { kind: "writeup-span", blockId: draftBlock.id, start: 8, end: 12 } },
    comments: [],
  };
  const current = () => ({
    ...revision,
    writeup: { sections: [{ key: "overview", label: `Overview ${refresh}`, topic: null, blocks: [draftBlock] }] },
    threads: threads
      ? [{ ...thread, comments: [{ id, author: "user", body: `Comment ${refresh}`, sent: false, sentOn: null }] }]
      : [],
  });
  const fallback = fetchMock.getMockImplementation();
  let requests = 0;
  let requested = Promise.withResolvers<void>();
  fetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path.endsWith("/revisions/1")) {
      requests++;
      requested.resolve();
      if (requests === 1 && delayed) return delayed.promise;
      return Response.json(current());
    }
    if (!fallback) throw new Error("Missing fetch fixture");
    return fallback(path, init);
  });
  return {
    resolve: () => delayed?.resolve(Response.json(current())),
    async update() {
      refresh++;
      const before = requests;
      requested = Promise.withResolvers<void>();
      await act(async () => {
        Events.opened[0]?.emit("thread", { reviewId: id, revision: 1, threadId: id });
        await requested.promise;
        expect(requests).toBeGreaterThan(before);
        await queriesIdle();
        expect(client.isFetching()).toBe(0);
      });
      expect(
        client.getQueryData<{ writeup: { sections: { label: string }[] } }>(["revision", id, 1])?.writeup.sections[0]
          ?.label,
      ).toBe(`Overview ${refresh}`);
    },
  };
}

const htmlTarget: Target = { kind: "html-span", path: "seed.html", quote: "seed", prefix: "", suffix: "" };
function htmlReviewFixture(
  placement: ThreadView["placement"] = {
    status: "placed",
    location: { kind: "html-span", path: "seed.html", start: 0, end: 4 },
  },
  doc: "html" | "markdown" | "missing" = "html",
) {
  const thread: ThreadView = { id, target: htmlTarget, createdOn: 1, state: "open", comments: [], placement };
  const fallback = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, init) =>
    path.includes("/revisions/")
      ? Response.json({
          ...revision,
          seq: Number(path.split("/").at(-1)),
          docs:
            doc === "missing"
              ? []
              : doc === "markdown"
                ? [{ kind: "markdown", path: "seed.html", blocks: [] }]
                : [{ kind: "html", path: "seed.html", contentUrl: "/content/synthetic/seed.html" }],
          threads: [thread],
        })
      : (fallback?.(path, init) ?? Response.error()),
  );
  return thread;
}

test.each(["resume", "thread", "hash-link"])(
  "an unplaced HTML %s opens Comments and its reply composer",
  async (kind) => {
    htmlReviewFixture({ status: "unplaced", reason: "block-gone" });
    localStorage.setItem(draftKey(id, htmlTarget, id), "Unplaced HTML reply");
    const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
    const { history, container } = mount(
      `/r/${id}?${kind === "resume" ? "tab=comments" : kind === "thread" ? `thread=${id}` : `tab=docs#thread-${id}`}`,
    );
    if (kind === "resume") fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
    await waitFor(() => expect(history.location.search).toContain("tab=comments"));
    const reply = await screen.findByLabelText("Reply");
    await waitFor(() => expect(document.activeElement).toBe(reply));
    expect((reply as HTMLTextAreaElement).value).toBe("Unplaced HTML reply");
    expect(within(screen.getByRole("region", { name: "Unplaced" })).getByLabelText("Reply")).toBe(reply);
    expect(scroll.mock.instances.some((node) => (node as HTMLElement).id === `thread-${id}`)).toBe(true);
    expect(container.querySelector("iframe")).toBeNull();
  },
);

test.each(["missing", "markdown"] as const)("HTML placement on a %s doc routes to Comments", async (doc) => {
  htmlReviewFixture(undefined, doc);
  const { history } = mount(`/r/${id}?thread=${id}`);
  await waitFor(() => expect(history.location.search).toContain("tab=comments"));
  expect(await screen.findByLabelText("Reply")).toBeTruthy();
});

test.each([
  [1280, "Comments"],
  [1280, "Writeup"],
  [390, "Comments"],
  [390, "Writeup"],
] as const)("an incoming HTML thread does not override a later tab choice at %s: %s", async (pixels, tab) => {
  width = pixels;
  htmlReviewFixture();
  const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
  const { history, container } = mount(`/r/${id}?thread=${id}`);
  await waitFor(() => expect(history.location.search).toContain("tab=docs"));
  await waitFor(() =>
    expect(scroll.mock.instances.some((node) => (node as HTMLElement).id === "html-doc-seed.html")).toBe(true),
  );
  const link = screen.getByRole(width < 768 ? "link" : "tab", { name: new RegExp(tab) });
  if (width < 768) expect(new URL((link as HTMLAnchorElement).href).searchParams.has("thread")).toBe(false);
  fireEvent.click(link);
  await waitFor(() => expect(history.location.search).toContain(`tab=${tab.toLowerCase()}`));
  expect(history.location.search).not.toContain("thread=");
  expect(history.location.hash).toBe("");
  await act(async () => {
    await client.invalidateQueries({ queryKey: ["revision", id, 1] });
  });
  expect(
    screen
      .getByRole(width < 768 ? "link" : "tab", { name: new RegExp(tab) })
      .getAttribute(width < 768 ? "aria-current" : "aria-selected"),
  ).toBe(width < 768 ? "page" : "true");
  expect(container.querySelector("iframe")).toBeNull();
});

test.each([false, true])(
  "an HTML thread link waits for a missing cached thread unless the reviewer picks Comments (switch=%s)",
  async (switchTab) => {
    const thread = htmlReviewFixture();
    const cached = {
      ...revision,
      docs: [{ kind: "html", path: "seed.html", contentUrl: "/content/synthetic/seed.html" }],
    };
    client.setQueryData(["revision", id, 1], cached);
    await client.invalidateQueries({ queryKey: ["revision", id, 1], refetchType: "none" });
    const response = Promise.withResolvers<Response>();
    const fallback = fetchMock.getMockImplementation();
    fetchMock.mockImplementation((path, init) =>
      path.endsWith("/revisions/1") ? response.promise : (fallback?.(path, init) ?? Promise.resolve(Response.error())),
    );
    const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
    const { history, container } = mount(`/r/${id}?thread=${id}`);
    await screen.findByRole(width < 768 ? "link" : "tab", { name: "Writeup" });
    await waitFor(() => expect(client.isFetching({ queryKey: ["revision", id, 1] })).toBe(1));
    expect(container.querySelector("iframe")).toBeNull();
    expect(scroll).not.toHaveBeenCalled();
    if (switchTab) {
      fireEvent.click(screen.getByRole(width < 768 ? "link" : "tab", { name: /Comments/ }));
      await waitFor(() => expect(history.location.search).toContain("tab=comments"));
      expect(history.location.search).not.toContain("thread=");
    }
    await act(async () => {
      response.resolve(Response.json({ ...cached, threads: [thread] }));
      await queriesIdle();
      expect(client.isFetching()).toBe(0);
    });
    if (switchTab) {
      expect(history.location.search).toContain("tab=comments");
      expect(
        screen
          .getByRole(width < 768 ? "link" : "tab", { name: /Comments/ })
          .getAttribute(width < 768 ? "aria-current" : "aria-selected"),
      ).toBe(width < 768 ? "page" : "true");
      expect(container.querySelector("iframe")).toBeNull();
      expect(scroll).not.toHaveBeenCalled();
    } else {
      await waitFor(() => expect(history.location.search).toContain("tab=docs"));
      expect(container.querySelector('iframe[title="seed.html"]')).not.toBeNull();
      await waitFor(() =>
        expect(scroll.mock.instances.some((node) => (node as HTMLElement).id === "html-doc-seed.html")).toBe(true),
      );
      fireEvent.click(screen.getByRole("button", { name: "Comments (1)" }));
    }
    await waitFor(() => expect(document.getElementById(`thread-${id}`)).not.toBeNull());
  },
);

test("a consumed HTML navigation does not redirect or refocus when placement changes", async () => {
  const thread = htmlReviewFixture({ status: "unplaced", reason: "block-gone" });
  const { history, container } = mount(`/r/${id}?tab=comments&thread=${id}`);
  const reply = await screen.findByLabelText("Reply");
  await waitFor(() => expect(document.activeElement).toBe(reply));
  const instructions = screen.getByLabelText("Instructions");
  act(() => instructions.focus());
  thread.placement = { status: "placed", location: { kind: "html-span", path: "seed.html", start: 0, end: 4 } };
  await act(async () => {
    await client.invalidateQueries({ queryKey: ["revision", id, 1] });
  });
  expect(history.location.search).toContain("tab=comments");
  expect(container.querySelector("iframe")).toBeNull();
  expect(document.activeElement).toBe(instructions);
});

test.each(
  [390, 1280].flatMap((pixels) => ["thread", "draft", "reply", "comment-link"].map((kind) => ({ pixels, kind }))),
)(
  "HTML $kind navigation opens docs and waits for the frame before scrolling at $pixels px",
  async ({ kind, pixels }) => {
    width = pixels;
    const target: Target = { kind: "html-span", path: "seed.html", quote: "seed", prefix: "", suffix: "" };
    const thread: ThreadView = {
      id,
      target,
      createdOn: 1,
      state: "open",
      comments: [],
      placement: { status: "placed", location: { kind: "html-span", path: "seed.html", start: 0, end: 4 } },
    };
    const fallback = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (path, init) =>
      path.endsWith("/revisions/1")
        ? Response.json({
            ...revision,
            docs: [{ kind: "html", path: "seed.html", contentUrl: "/content/synthetic/seed.html" }],
            threads: [thread],
          })
        : (fallback?.(path, init) ?? Response.error()),
    );
    if (kind === "draft" || kind === "reply")
      localStorage.setItem(draftKey(id, target, kind === "reply" ? id : undefined), "HTML draft");
    const { history, container } = mount(
      `/r/${id}?${kind === "thread" ? `thread=${id}` : kind === "comment-link" ? `tab=comments&thread=${id}` : "tab=comments"}`,
    );
    if (kind === "draft" || kind === "reply") fireEvent.click(await screen.findByText("Resume"));
    await waitFor(() => expect(container.querySelector('iframe[title="seed.html"]')).not.toBeNull());
    expect(history.location.search).toContain("tab=docs");
    const frame = container.querySelector('iframe[title="seed.html"]') as HTMLIFrameElement;
    const post = vi.fn();
    Object.defineProperty(frame, "contentWindow", { value: { postMessage: post } });
    expect(post).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent(window, new MessageEvent("message", { source: frame.contentWindow, data: { type: "recense:ready" } }));
    });
    if (kind !== "draft") expect(post).toHaveBeenCalledWith({ type: "recense:scroll", threadId: id }, "*");
    if (kind === "draft" || kind === "reply")
      expect(
        ((await screen.findByRole("textbox", { name: kind === "reply" ? "Reply" : "Comment" })) as HTMLTextAreaElement)
          .value,
      ).toBe("HTML draft");
  },
);

test("reply Resume focuses once; a thread SSE update leaves focus in Instructions", async () => {
  const fixture = navigationFixture();
  localStorage.setItem(draftKey(id, draftTarget, id), "Follow-up");
  const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
  const { history } = mount(`/r/${id}?tab=comments`);
  fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
  await waitFor(() => expect(history.location.search).toContain(`thread=${id}`));
  const reply = screen.getByLabelText("Reply");
  await waitFor(() => expect(document.activeElement).toBe(reply));
  expect(scroll).toHaveBeenCalledTimes(1);
  const instructions = screen.getByLabelText("Instructions");
  act(() => instructions.focus());
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  scroll.mockClear();
  await fixture.update();
  expect(document.activeElement).toBe(instructions);
  expect(focus).not.toHaveBeenCalled();
  expect(scroll).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Resume" }));
  await waitFor(() => expect(document.activeElement).toBe(reply));
  expect(focus).toHaveBeenCalledTimes(1);
  expect(scroll).toHaveBeenCalledTimes(1);
});

test("a resumed span draft scrolls to its block once, including after thread SSE updates", async () => {
  const fixture = navigationFixture({ threads: false });
  localStorage.setItem(draftKey(id, draftTarget), "Span draft");
  const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
  mount(`/r/${id}?tab=comments`);
  fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
  await screen.findByText("Plant a seed.");
  await waitFor(() => expect(scroll).toHaveBeenCalledTimes(2));
  const blockScroll = scroll.mock.instances.findIndex((node) => (node as HTMLElement).id === `block-${draftBlock.id}`);
  expect(blockScroll).toBeGreaterThanOrEqual(0);
  expect(scroll.mock.calls[blockScroll]).toEqual([{ block: "center" }]);
  const instructions = screen.getByLabelText("Instructions");
  act(() => instructions.focus());
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  expect(scroll.mock.calls).toContainEqual([{ block: "nearest" }]);
  await fixture.update();
  expect(scroll).toHaveBeenCalledTimes(2);
  expect(focus).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(instructions);
});

test("a cold hash link scrolls once and a thread SSE update does not scroll it again", async () => {
  const fixture = navigationFixture({ cold: true, threads: false });
  const path = `/r/${id}?tab=writeup#block-${draftBlock.id}`;
  window.history.replaceState(null, "", path);
  const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
  mount(path);
  await waitFor(() => expect(fetchMock.mock.calls.some(([path]) => path.endsWith("/revisions/1"))).toBe(true));
  expect(scroll).not.toHaveBeenCalled();
  await act(async () => fixture.resolve());
  await screen.findByText("Plant a seed.");
  await waitFor(() => expect(scroll).toHaveBeenCalledTimes(1));
  expect((scroll.mock.instances[0] as HTMLElement).id).toBe(`block-${draftBlock.id}`);
  const instructions = screen.getByLabelText("Instructions");
  act(() => instructions.focus());
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  await fixture.update();
  expect(scroll).toHaveBeenCalledTimes(1);
  expect(focus).not.toHaveBeenCalled();
});

test("a cold thread link focuses its reply once after loading and never on an SSE refetch", async () => {
  const fixture = navigationFixture({ cold: true });
  const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
  mount(`/r/${id}?tab=comments&thread=${id}`);
  await waitFor(() => expect(fetchMock.mock.calls.some(([path]) => path.endsWith("/revisions/1"))).toBe(true));
  expect(scroll).not.toHaveBeenCalled();
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  await act(async () => fixture.resolve());
  const reply = await screen.findByLabelText("Reply");
  await waitFor(() => expect(document.activeElement).toBe(reply));
  expect(focus).toHaveBeenCalledTimes(1);
  expect(scroll).toHaveBeenCalledTimes(1);
  expect(scroll.mock.calls[0]).toEqual([{ block: "center" }]);
  const instructions = screen.getByLabelText("Instructions");
  act(() => instructions.focus());
  focus.mockClear();
  await fixture.update();
  expect(document.activeElement).toBe(instructions);
  expect(focus).not.toHaveBeenCalled();
  expect(scroll).toHaveBeenCalledTimes(1);
});

test("changing the hash on a loaded revision creates one new intent, unaffected by SSE", async () => {
  const fixture = navigationFixture({ threads: false });
  const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
  const windowScroll = vi.fn();
  vi.stubGlobal("scrollTo", windowScroll);
  const { history } = mount(`/r/${id}?tab=writeup`);
  await screen.findByText("Plant a seed.");
  expect(scroll).not.toHaveBeenCalled();
  expect(windowScroll).not.toHaveBeenCalled();
  await act(async () => history.push(`/r/${id}?tab=writeup#block-${draftBlock.id}`));
  await waitFor(() => expect(scroll).toHaveBeenCalledTimes(1));
  await fixture.update();
  expect(scroll).toHaveBeenCalledTimes(1);
  expect(windowScroll).not.toHaveBeenCalled();
});

test("resuming a thread again creates one new intent, unaffected by SSE", async () => {
  const fixture = navigationFixture({ unplaced: true });
  const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
  localStorage.setItem(draftKey(id, draftTarget, id), "Resume twice");
  mount(`/r/${id}?tab=comments`);
  fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
  const reply = screen.getByLabelText("Reply");
  await waitFor(() => expect(document.activeElement).toBe(reply));
  expect(scroll).toHaveBeenCalledTimes(1);
  const instructions = screen.getByLabelText("Instructions");
  act(() => instructions.focus());
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  await fixture.update();
  expect(document.activeElement).toBe(instructions);
  expect(focus).not.toHaveBeenCalled();
  expect(scroll).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Resume" }));
  await waitFor(() => expect(document.activeElement).toBe(reply));
  expect(focus).toHaveBeenCalledTimes(1);
  expect(scroll).toHaveBeenCalledTimes(2);
});

test("Inbox to Devices and Back keeps the router's default uncached scrolling", async () => {
  const scroll = vi.fn();
  vi.stubGlobal("scrollTo", scroll);
  vi.stubGlobal("scrollX", 0);
  vi.stubGlobal("scrollY", 0);
  const { history } = mount();
  await screen.findByRole("heading", { name: "Inbox" });
  await waitFor(() => expect(scroll).toHaveBeenCalledWith({ top: 0, left: 0, behavior: undefined }));
  vi.stubGlobal("scrollY", 240);
  fireEvent.scroll(document);
  scroll.mockClear();
  fireEvent.click(screen.getByRole("link", { name: "Devices" }));
  await screen.findByRole("heading", { name: "Devices" });
  await waitFor(() => expect(scroll).toHaveBeenCalledExactlyOnceWith({ top: 0, left: 0, behavior: undefined }));
  vi.stubGlobal("scrollY", 0);
  scroll.mockClear();
  await act(async () => history.back());
  await screen.findByRole("heading", { name: "Inbox" });
  await waitFor(() => expect(scroll).toHaveBeenCalledExactlyOnceWith({ top: 0, left: 0, behavior: undefined }));
});

const diffTarget: Target = { kind: "file", path: "new.txt" };
const diffThread: ThreadView = {
  id,
  target: diffTarget,
  createdOn: 1,
  state: "open",
  placement: { status: "placed", location: diffTarget },
  comments: [{ id, author: "user", body: "Diff thread", sent: false, sentOn: null }],
};
function withDiff(threads: ThreadView[] = [diffThread], file: Partial<FileView> = {}) {
  const fallback = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, init) =>
    path.includes("/revisions/")
      ? Response.json({
          ...revision,
          files: [{ ...diffFile, ...file }],
          topics: [{ slug: "topic", title: "Topic", summary: "", importance: 1 }],
          threads,
        })
      : (fallback?.(path, init) as Promise<Response>),
  );
}
test("Resume claims the Comments reply from the diff, focuses it and keeps thread ids unique", async () => {
  layoutStore.update({ pane: { desktop: "split", tablet: "tabs" } });
  withDiff([
    { ...diffThread, comments: diffThread.comments.map((comment) => ({ ...comment, sent: true, sentOn: 1 })) },
  ]);
  mount(`/r/${id}`);
  const diff = within(await screen.findByTestId("diff-pane"));
  fireEvent.click(await diff.findByRole("button", { name: "Reply" }));
  const input = await diff.findByLabelText("Reply");
  input.focus();
  fireEvent.change(input, { target: { value: "Follow-up" } });
  fireEvent.click(screen.getByRole(width < 768 ? "link" : "tab", { name: /Comments/ }));
  const drafts = within(await screen.findByRole("region", { name: "Unsaved comments" }));
  fireEvent.click(drafts.getByRole("button", { name: "Resume" }));
  const reading = within(screen.getByTestId("reading-pane"));
  const reply = await reading.findByLabelText("Reply");
  await waitFor(() => expect(document.activeElement).toBe(reply));
  expect((reply as HTMLTextAreaElement).value).toBe("Follow-up");
  expect(diff.queryByLabelText("Reply")).toBeNull();
  expect(diff.getByRole("button", { name: "Reply" })).toBeTruthy();
  expect(document.getElementById(`thread-${id}`)).toBeTruthy();
  expect(document.getElementById(`diff-thread-${id}`)).toBeTruthy();
  const ids = [...document.querySelectorAll("[id]")].map((node) => node.id);
  expect(new Set(ids).size).toBe(ids.length);
  fireEvent.focus(diff.getByRole("button", { name: "Reply" }));
  const reclaimed = await diff.findByLabelText("Reply");
  await waitFor(() => expect(document.activeElement).toBe(reclaimed));
  expect((reclaimed as HTMLTextAreaElement).value).toBe("Follow-up");
  expect(reading.queryByLabelText("Reply")).toBeNull();
  expect(reading.getByRole("button", { name: "Reply" })).toBeTruthy();
});
test("Resume of a lines draft opens the phone Diff tab and focuses its file composer", async () => {
  width = 390;
  withDiff([], { flag: null, hasNew: true });
  const fallback = fetchMock.getMockImplementation();
  fetchMock.mockImplementation((path, init) =>
    path.startsWith("/api/v1/files/") ? new Promise<Response>(() => {}) : (fallback?.(path, init) as Promise<Response>),
  );
  const target: Target = {
    kind: "lines",
    path: "new.txt",
    side: "new",
    start: 10,
    end: 12,
    lines: ["a", "b", "c"],
    before: [],
    after: [],
  };
  localStorage.setItem(draftKey(id, target), "Line draft");

  const { history } = mount(`/r/${id}?tab=comments`);
  const drafts = within(await screen.findByRole("region", { name: "Unsaved comments" }));
  fireEvent.click(drafts.getByRole("button", { name: "Resume" }));
  await waitFor(() => expect(history.location.search).toContain("tab=diff"));
  const section = await screen.findByRole("region", { name: "File new.txt", hidden: true });
  const input = await within(await screen.findByRole("dialog", { name: "New comment" })).findByLabelText("Comment");
  expect((input as HTMLTextAreaElement).value).toBe("Line draft");
  await waitFor(() => expect(document.activeElement).toBe(input));
  expect(section.contains(input)).toBe(false);
  expect(screen.queryByRole("region", { name: "Resumed comment" })).toBeNull();
});
test("a delayed diff reply save cannot clear newer text after Comments claims the key", async () => {
  layoutStore.update({ pane: { desktop: "split", tablet: "tabs" } });
  withDiff([
    { ...diffThread, comments: diffThread.comments.map((comment) => ({ ...comment, sent: true, sentOn: 1 })) },
  ]);
  const fallback = fetchMock.getMockImplementation();
  let finish = () => {};
  const submitted: string[] = [];
  fetchMock.mockImplementation((path, init) => {
    if (path === `/api/v1/threads/${id}/comments` && init?.method === "POST") {
      submitted.push(String(init.body));
      if (submitted.length === 1)
        return new Promise<Response>((resolve) => {
          finish = () => resolve(Response.json({}));
        });
      return Promise.resolve(Response.json({}));
    }
    return fallback?.(path, init) as Promise<Response>;
  });
  mount(`/r/${id}`);
  const diff = within(await screen.findByTestId("diff-pane"));
  fireEvent.click(await diff.findByRole("button", { name: "Reply" }));
  const input = await diff.findByLabelText("Reply");
  act(() => input.focus());
  fireEvent.change(input, { target: { value: "First reply" } });
  fireEvent.click(diff.getByRole("button", { name: "Save comment" }));
  await waitFor(() => expect(submitted).toHaveLength(1));
  fireEvent.click(screen.getByRole(width < 768 ? "link" : "tab", { name: /Comments/ }));
  fireEvent.click(
    within(await screen.findByRole("region", { name: "Unsaved comments" })).getByRole("button", { name: "Resume" }),
  );
  const reading = within(screen.getByTestId("reading-pane"));
  const editor = (await reading.findByLabelText("Reply")) as HTMLTextAreaElement;
  expect((reading.getByRole("button", { name: "Save comment" }) as HTMLButtonElement).disabled).toBe(true);
  expect(editor.disabled).toBe(false);
  fireEvent.change(editor, { target: { value: "Second unsent reply" } });
  await act(async () => finish());
  await waitFor(() =>
    expect((reading.getByRole("button", { name: "Save comment" }) as HTMLButtonElement).disabled).toBe(false),
  );
  expect(editor.value).toBe("Second unsent reply");
  expect(localStorage.getItem(draftKey(id, diffTarget, id))).toBe("Second unsent reply");
  fireEvent.click(reading.getByRole("button", { name: "Save comment" }));
  await waitFor(() =>
    expect(submitted).toEqual([
      JSON.stringify({ body: "First reply" }),
      JSON.stringify({ body: "Second unsent reply" }),
    ]),
  );
  await waitFor(() => expect(reading.queryByRole("textbox", { name: "Reply" })).toBeNull());
});
test("a pending edit resumes in Comments and a completed PATCH preserves newer edit text", async () => {
  layoutStore.update({ pane: { desktop: "split", tablet: "tabs" } });
  withDiff();
  const fallback = fetchMock.getMockImplementation();
  let finish = () => {};
  const submitted: string[] = [];
  fetchMock.mockImplementation((path, init) => {
    if (path === `/api/v1/comments/${id}` && init?.method === "PATCH") {
      submitted.push(String(init.body));
      if (submitted.length === 1)
        return new Promise<Response>((resolve) => {
          finish = () => resolve(Response.json({}));
        });
      return Promise.resolve(Response.json({}));
    }
    return fallback?.(path, init) as Promise<Response>;
  });
  mount(`/r/${id}`);
  const diff = within(await screen.findByTestId("diff-pane"));
  fireEvent.click(await diff.findByRole("button", { name: "Edit" }));
  fireEvent.change(diff.getByLabelText("Edit comment"), { target: { value: "First edit" } });
  fireEvent.click(diff.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(submitted).toHaveLength(1));
  fireEvent.click(screen.getByRole(width < 768 ? "link" : "tab", { name: /Comments/ }));
  const drafts = within(await screen.findByRole("region", { name: "Unsaved comments" }));
  expect(drafts.getByText("Unsaved edit")).toBeTruthy();
  fireEvent.click(drafts.getByRole("button", { name: "Resume" }));
  const reading = within(screen.getByTestId("reading-pane"));
  const input = (await reading.findByLabelText("Edit comment")) as HTMLTextAreaElement;
  expect(document.activeElement).toBe(input);
  expect((reading.getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(input, { target: { value: "Second unsent edit" } });
  await act(async () => finish());
  await waitFor(() =>
    expect((reading.getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled).toBe(false),
  );
  expect(input.value).toBe("Second unsent edit");
  expect(localStorage.getItem(editDraftKey(id, id))).toBe("Second unsent edit");
  fireEvent.click(reading.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(localStorage.getItem(editDraftKey(id, id))).toBeNull());
  expect(submitted).toEqual([JSON.stringify({ body: "First edit" }), JSON.stringify({ body: "Second unsent edit" })]);
});

test.each(
  [390, 1280].flatMap((size) =>
    (["file", "topic"] as const).flatMap((kind) =>
      (["save", "cancel", "discard"] as const).map((end) => ({ size, kind, end })),
    ),
  ),
)("resumed $kind draft keeps empty Diff visible at $size px until $end", async ({ size, kind, end }) => {
  width = size;
  openingRevision({
    writeupEmpty: false,
    topics: [{ slug: "retained", title: "Retained", importance: 1, summary: "" }],
  });
  const target: Target = kind === "file" ? { kind, path: "removed.ts" } : { kind, slug: "retained" };
  const key = draftKey(id, target);
  localStorage.setItem(key, "Resume this draft");
  const fallback = fetchMock.getMockImplementation();
  fetchMock.mockImplementation((path, init) =>
    init?.method === "POST" ? Promise.resolve(Response.json({})) : (fallback?.(path, init) as Promise<Response>),
  );
  const { history } = mount(`/r/${id}?tab=comments`);
  fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
  const pane = await screen.findByTestId("diff-pane");
  const composer = within(size === 390 ? await screen.findByRole("dialog", { name: "New comment" }) : pane);
  const editor = (await composer.findByLabelText("Comment")) as HTMLTextAreaElement;
  expect(editor.value).toBe("Resume this draft");
  await waitFor(() => expect(document.activeElement).toBe(editor));
  if (size === 390) expect(history.location.search).toContain("tab=diff");
  // Deleting the draft's text while editing does not mean Discard.
  fireEvent.change(editor, { target: { value: "" } });
  expect(screen.getByTestId("diff-pane")).toBe(pane);
  fireEvent.change(editor, { target: { value: "Resume this draft" } });
  if (end === "discard") {
    if (size === 390) fireEvent.click(composer.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole(width < 768 ? "link" : "tab", { name: /Comments/ }));
    const drafts = within(await screen.findByRole("region", { name: "Unsaved comments" }));
    fireEvent.click(drafts.getByRole("button", { name: "Discard" }));
  } else fireEvent.click(composer.getByRole("button", { name: end === "save" ? "Save comment" : "Cancel" }));
  await waitFor(() => expect(screen.queryByTestId("diff-pane")).toBeNull());
  expect(screen.queryByRole("link", { name: "Diff" })).toBeNull();
  expect(localStorage.getItem(key)).toBe(end === "cancel" ? "Resume this draft" : null);
  if (end === "save")
    expect(
      fetchMock.mock.calls.some(
        ([path, init]) =>
          path === `/api/v1/reviews/${id}/threads` &&
          JSON.stringify(JSON.parse(String(init?.body))) ===
            JSON.stringify({ revision: 1, target, body: "Resume this draft" }),
      ),
    ).toBe(true);
});

test.each([390, 1280])("a removed HTML draft keeps Docs visible at %s px until cancelled", async (size) => {
  width = size;
  openingRevision({ writeupEmpty: false });
  const target: Target = { kind: "html-span", path: "removed.html", quote: "seed", prefix: "", suffix: "" };
  localStorage.setItem(draftKey(id, target), "HTML draft");
  const { history } = mount(`/r/${id}?tab=comments`);
  fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
  const composer = within(
    await screen.findByRole(size === 390 ? "dialog" : "region", {
      name: size === 390 ? "New comment" : "Resumed comment",
    }),
  );
  expect((composer.getByLabelText("Comment") as HTMLTextAreaElement).value).toBe("HTML draft");
  await waitFor(() => expect(history.location.search).toContain("tab=docs"));
  fireEvent.click(composer.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole(width < 768 ? "link" : "tab", { name: /^Docs(?: \d+)?$/ })).toBeNull());
  expect(screen.queryByRole("region", { name: "Resumed comment" })).toBeNull();
  expect(
    screen
      .getByRole(width < 768 ? "link" : "tab", { name: "Writeup" })
      .getAttribute(width < 768 ? "aria-current" : "aria-selected"),
  ).toBe(width < 768 ? "page" : "true");
});

test.each(["writeup", "docs"] as const)(
  "an active %s draft keeps its tab across an empty revision until cancelled",
  async (tab) => {
    width = 390;
    newest = 2;
    const block: RenderedBlock =
      tab === "writeup" ? draftBlock : { ...draftBlock, id: "doc-12345678-12345678", section: "doc-12345678" };
    const target: Target =
      tab === "writeup" ? draftTarget : { ...draftTarget, kind: "doc-span", path: "old.md", blockId: block.id };
    openingRevision(
      tab === "writeup"
        ? { docs: [{ path: "next.md", kind: "markdown", blocks: [] }], writeup: { sections: [] } }
        : { writeupEmpty: false },
      tab === "writeup"
        ? {
            writeupEmpty: false,
            writeup: { sections: [{ key: "overview", label: "Overview", topic: null, blocks: [block] }] },
          }
        : { docs: [{ path: "old.md", kind: "markdown", blocks: [block] }] },
    );
    localStorage.setItem(draftKey(id, target), "Keep editing");
    const { history } = mount(`/r/${id}?rev=1&tab=comments`);
    fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
    const name = tab === "writeup" ? "Writeup" : "Docs";
    await waitFor(() => expect(history.location.search).toContain(`tab=${tab}`));
    await act(async () => history.push(`/r/${id}?rev=2&tab=${tab}`));
    await waitFor(() => expect(screen.queryByText("Plant a seed.")).toBeNull());
    expect(history.location.search).toContain(`tab=${tab}`);
    const composer = within(screen.getByRole("dialog", { name: "New comment" }));
    expect((composer.getByLabelText("Comment") as HTMLTextAreaElement).value).toBe("Keep editing");
    fireEvent.click(composer.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("link", { name })).toBeNull());
    expect(
      screen.getByRole("link", { name: tab === "writeup" ? "Docs" : "Writeup" }).getAttribute("aria-current"),
    ).toBe("page");
  },
);

test("an unplaced reading draft resumed beside Diff stays visible when resized to a phone", async () => {
  layoutStore.update({ pane: { desktop: "split", tablet: "tabs" } });
  openingRevision({ files: [{ ...diffFile, topic: null }], writeup: { sections: [] } });
  localStorage.setItem(draftKey(id, draftTarget), "Unplaced writeup draft");
  const { history } = mount(`/r/${id}?tab=diff`);
  fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
  expect(((await screen.findByLabelText("Comment")) as HTMLTextAreaElement).value).toBe("Unplaced writeup draft");
  act(() => resize(390));
  expect(((await screen.findByLabelText("Comment")) as HTMLTextAreaElement).value).toBe("Unplaced writeup draft");
  expect(history.location.search).toContain("tab=comments");
  expect(screen.getByRole("dialog", { name: "New comment" })).toBeTruthy();
});

test.each([null, "2026-01-02T00:00:00.000Z"])("shows provenance only for copied reviews (%s)", async (importedAt) => {
  const fallback = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, init) =>
    path === `/api/v1/reviews/${id}`
      ? Response.json({ ...item, importedAt, revisions: [{ seq: 1, createdAt: item.updatedAt }] })
      : (fallback?.(path, init) as Promise<Response>),
  );
  mount(`/r/${id}`);
  await screen.findByRole("heading", { name: item.title });
  if (importedAt)
    expect(
      await screen.findByText(/Copied from Workshop on .*Comments, Sends and approvals before then were made there\./),
    ).toBeTruthy();
  else expect(screen.queryByText(/Copied from/)).toBeNull();
});

function withInbox(items: InboxItem[]) {
  const fallback = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, init) =>
    path === "/api/v1/reviews"
      ? Response.json({
          approvedActiveHours: 12,
          approvedActiveLimit: 5,
          serverTime: new Date(Date.now()).toISOString(),
          items,
        })
      : (fallback?.(path, init) as Promise<Response>),
  );
}
const secondItem: InboxItem = {
  ...item,
  id: "22222222-2222-4222-8222-222222222222",
  title: "Another proposal",
  branch: "feature/garden",
  origin: { id: "22222222-2222-4222-8222-222222222222", name: "Garden" },
  unsentCount: 0,
  openThreads: 0,
  agentWaiting: true,
};

test("inbox row shows machine, title, branch, local time, counts and attention without exposing the repo key", async () => {
  mount();
  const row = await screen.findByRole("link", { name: /Synthetic review/ });
  expect(within(row).getByText("Workshop")).toBeTruthy();
  expect(within(row).queryByText("·")).toBeNull();
  expect(screen.queryByRole("link", { name: /From Workshop/ })).toBeNull();
  expect(within(row).queryByRole("img", { name: "From Workshop" })).toBeNull();
  expect(within(row).getByText("main")).toBeTruthy();
  expect(row.textContent).not.toContain(item.repo);
  expect(row.textContent).not.toContain("Revision");
  expect(row.querySelector("time")?.dateTime).toBe(item.updatedAt);
  expect(row.querySelector("time")?.title).toBe(new Date(item.updatedAt).toLocaleString());
  expect(row.textContent).toContain("1 open thread");
  expect(row.textContent).toContain("2 unsent");
  expect(within(row).getByRole("img", { name: "Not picked up yet" })).toBeTruthy();
  expect(within(row).getByText("Needs you.").className).toBe("sr-only");
  expect(row.querySelector('[aria-hidden="true"].bg-needs-you')).toBeTruthy();
});

test.each(["Orchard", "<img src=x onerror=alert(1)>"])(
  "row project %s is isolated text beside the machine",
  async (project) => {
    withInbox([{ ...item, project }]);
    mount();
    const row = await screen.findByRole("link", { name: /Synthetic review/ });
    const machine = within(row).getByText("Workshop");
    const label = within(row).getByText(project);
    expect(label.getAttribute("dir")).toBe("auto");
    expect(label.parentElement).toBe(machine.parentElement);
    expect(label.previousElementSibling?.textContent).toBe("·");
    expect(label.previousElementSibling?.getAttribute("aria-hidden")).toBe("true");
    expect(label.previousElementSibling?.previousElementSibling).toBe(machine);
    expect(row.querySelector("img")).toBeNull();
    for (const element of [machine, label]) {
      expect(element.classList.contains("min-w-0")).toBe(true);
      expect(element.classList.contains("truncate")).toBe(true);
    }
  },
);

test("the inbox searches project names and has no machine or project pickers", async () => {
  withInbox([
    { ...item, project: "Orchard" },
    { ...secondItem, project: "Atrium" },
  ]);
  mount();
  await screen.findByRole("link", { name: /Another proposal/ });
  expect(screen.queryByRole("combobox", { name: "Project" })).toBeNull();
  expect(screen.queryByRole("combobox", { name: "Machine" })).toBeNull();
  fireEvent.change(screen.getByRole("textbox", { name: "Search items" }), { target: { value: "oRCHard" } });
  expect(screen.getByRole("link", { name: /Synthetic review/ })).toBeTruthy();
  expect(screen.queryByRole("link", { name: /Another proposal/ })).toBeNull();
});

test.each([1280, 900])(
  "compact inbox shows projects and matches their text without a picker at %s px",
  async (size) => {
    width = size;
    withInbox([
      { ...item, project: "Orchard" },
      { ...secondItem, project: "Atrium" },
    ]);
    mount(`/r/${id}`);
    const sidebar = await openReviewInbox();
    const row = await sidebar.findByRole("link", { name: /Synthetic review/ });
    expect(within(row).getByText("Orchard").getAttribute("dir")).toBe("auto");
    expect(sidebar.queryByRole("combobox", { name: "Project" })).toBeNull();
    fireEvent.change(sidebar.getByRole("textbox", { name: "Search items" }), { target: { value: "atrium" } });
    expect(sidebar.queryByRole("link", { name: /Synthetic review/ })).toBeNull();
    expect(sidebar.getByRole("link", { name: /Another proposal/ })).toBeTruthy();
  },
);

test.each(["approved", "settled"] as const)(
  "%s row replaces time with state and has no attention mark",
  async (state) => {
    withInbox([{ ...item, state, list: "done" }]);
    mount();
    fireEvent.click(await screen.findByRole("button", { name: /Done/ }));
    const row = await screen.findByRole("link", { name: /Synthetic review/ });
    expect(within(row).getByText(state === "approved" ? "Approved" : "Retired")).toBeTruthy();
    expect(row.querySelector("time")).toBeNull();
    expect(within(row).queryByText("Needs you.")).toBeNull();
  },
);

test("the row updates its decision count when the inbox receives a new revision", async () => {
  review = { ...item, needsYouCount: 2 };
  mount();
  const row = await screen.findByRole("link", { name: /Synthetic review/ });
  expect(row.querySelector("[data-needs-you-count]")?.textContent).toBe("2 decisions");
  for (const [needsYouCount, label] of [
    [1, "1 decision"],
    [0, "Nothing needs a decision"],
  ] as const) {
    review = { ...review, newestRevision: review.newestRevision + 1, needsYouCount };
    await act(() => client.refetchQueries({ queryKey: ["inbox"] }));
    await waitFor(() => expect(row.querySelector("[data-needs-you-count]")?.textContent).toBe(label));
  }
});

test("moved rows are disabled and omit attention, counts and agent glyphs", async () => {
  withInbox([{ ...item, movedTo: "https://hub.example/r/new", needsYouCount: 2 }]);
  mount();
  const moved = await screen.findByText("Moved to hub.example");
  const row = moved.closest('[aria-disabled="true"]');
  expect(row?.tagName).toBe("DIV");
  expect(row?.textContent).not.toMatch(/unsent|open thread|Needs you|decision/);
  expect(row?.querySelector("[data-needs-you-count]")).toBeNull();
  expect(screen.queryByRole("img", { name: "Not picked up yet" })).toBeNull();
  expect(screen.queryByRole("link", { name: /Synthetic review/ })).toBeNull();
});

test("quiet rows omit zero counts, attention and absent branch", async () => {
  withInbox([{ ...item, branch: null, unsentCount: 0, openThreads: 0, pendingSend: false }]);
  mount();
  const row = await screen.findByRole("link", { name: /Synthetic review/ });
  expect(row.textContent).not.toMatch(/unsent|open thread|Needs you|main|decision/);
  expect(row.querySelector("[data-needs-you-count]")).toBeNull();
  expect(within(row).queryByRole("img", { name: /agent waiting/i })).toBeNull();
  expect(screen.getByText("Nothing needs you · 1 machine")).toBeTruthy();
});

test.each(["SYNTHETIC", "MaIn", "wORKsHOP"])("text filter matches title, branch and machine for %s", async (filter) => {
  withInbox([item, secondItem]);
  mount();
  await screen.findByRole("link", { name: /Another proposal/ });
  fireEvent.change(screen.getByRole("textbox", { name: "Search items" }), { target: { value: filter } });
  expect(screen.getByRole("link", { name: /Synthetic review/ })).toBeTruthy();
  expect(screen.queryByRole("link", { name: /Another proposal/ })).toBeNull();
});

test("no matches can be cleared and filtering preserves server order without changing the URL", async () => {
  withInbox([secondItem, item]);
  const { history } = mount();
  await screen.findByRole("link", { name: /Another proposal/ });
  fireEvent.change(screen.getByRole("textbox", { name: "Search items" }), { target: { value: "not present" } });
  expect(screen.getByText("No items match your search.")).toBeTruthy();
  fireEvent.click(screen.getByText("Clear search", { selector: "button" }));
  expect((screen.getByRole("textbox", { name: "Search items" }) as HTMLInputElement).value).toBe("");
  expect(
    within(screen.getByRole("list"))
      .getAllByRole("link")
      .map((row) => row.getAttribute("href")),
  ).toEqual([`/r/${secondItem.id}?rev=${secondItem.newestRevision}`, `/r/${id}?rev=${item.newestRevision}`]);
  expect(history.location.search).toBe("");
});

test("the field exposes the view, search and items link in tab order", async () => {
  withInbox([item]);
  mount();
  await screen.findByRole("link", { name: /Synthetic review/ });
  const button = screen.getByRole("button", { name: "Switch view, All" });
  const input = screen.getByRole("textbox", { name: "Search items" });
  const openItems = screen.getByRole("link", { name: "Open items" });
  const field = screen.getByRole("group", { name: "Inbox view and search" });
  const stops = () =>
    [...field.querySelectorAll("button,input,a[href]")].filter((el) => !el.matches(":disabled,[tabindex='-1']"));
  expect(stops()).toEqual([button, input, openItems]);
  expect(openItems.getAttribute("href")).toBe("/items?items=all");
  fireEvent.change(input, { target: { value: " Synthetic " } });
  const clear = within(field).getByRole("button", { name: "Clear search" });
  expect(stops()).toEqual([button, input, clear, openItems]);
  expect(openItems.getAttribute("href")).toBe("/items?items=all&search=Synthetic");
  fireEvent.keyDown(button, { key: "ArrowDown" });
  const menu = within(await screen.findByRole("menu"));
  expect(menu.getAllByRole("menuitemradio").map((row) => row.textContent)).toEqual(["All", "Reviews", "Pubs"]);
  expect(menu.getByRole("menuitemradio", { name: "All", checked: true })).toBeTruthy();
  expect(menu.getByRole("menuitem", { name: "Open items" }).getAttribute("href")).toBe(openItems.getAttribute("href"));
  fireEvent.click(menu.getByRole("menuitemradio", { name: "Reviews" }));
  expect((input as HTMLInputElement).value).toBe("");
  fireEvent.change(input, { target: { value: "x".repeat(201) } });
  expect(openItems.getAttribute("href")).toBe("/items?items=reviews");
  fireEvent.click(within(field).getByRole("button", { name: "Clear search" }));
  expect(document.activeElement).toBe(input);
});

test("the inbox and Open items apply the same search to the selected view", async () => {
  localStorage.setItem("recense:inbox-view", "reviews");
  withInbox([
    { ...item, title: "Quarterly report" },
    { ...secondItem, title: "Budget" },
    {
      ...secondItem,
      id: "33333333-3333-4333-8333-333333333333",
      title: "Quarterly pub",
      kind: "publish",
      agentWaiting: false,
    },
  ]);
  mount();
  await screen.findByRole("link", { name: /Quarterly report/ });
  const input = screen.getByRole<HTMLInputElement>("textbox", { name: "Search items" });
  const link = screen.getByRole("link", { name: "Open items" });
  expect(input.maxLength).toBe(LIMITS.doneQueryChars);
  fireEvent.change(input, { target: { value: " qr " } });
  expect(screen.getByRole("link", { name: /Quarterly report/ })).toBeTruthy();
  expect(screen.queryByRole("link", { name: /Budget/ })).toBeNull();
  expect(link.getAttribute("href")).toBe("/items?items=reviews&search=qr");

  fireEvent.change(input, { target: { value: "one two three four five six seven eight nine" } });
  const error = screen.getByRole("alert");
  expect(error.textContent).toBe("Use at most 8 words.");
  expect(input.getAttribute("aria-describedby")).toBe(error.id);
  expect(screen.getByRole("group", { name: "Inbox view and search" }).contains(error)).toBe(false);
  expect(screen.getByRole("button", { name: "Active 2" })).toBeTruthy();
  expect(screen.getByRole("link", { name: /Budget/ })).toBeTruthy();
  expect(screen.queryByRole("link", { name: /Quarterly pub/ })).toBeNull();
  expect(link.getAttribute("href")).toBe("/items?items=reviews");
  fireEvent.change(input, { target: { value: "   " } });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("button", { name: "Active 2" })).toBeTruthy();
  expect(link.getAttribute("href")).toBe("/items?items=reviews");
});

test("Open items in the tablet menu opens the view with its search and closes the inbox", async () => {
  width = 900;
  withInbox([item]);
  const { history } = mount(`/r/${id}`);
  const inbox = await openReviewInbox();
  await chooseInboxView("Reviews");
  fireEvent.change(inbox.getByRole("textbox", { name: "Search items" }), { target: { value: " mn " } });
  fireEvent.keyDown(inbox.getByRole("button", { name: "Switch view, Reviews" }), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Open items" }), { button: 0 });
  await screen.findByRole("heading", { name: "Reviews", level: 1 });
  expect(history.location.href).toBe("/items?items=reviews&search=mn");
  expect(screen.queryByRole("dialog", { name: "Inbox" })).toBeNull();
  await waitFor(() => {
    const request = fetchMock.mock.calls.find(([path]) => path === "/api/v1/items/query");
    expect(JSON.parse(String(request?.[1]?.body))).toEqual({ definition: BUILT_IN_VIEWS[1].definition, search: "mn" });
  });
});

test("the phone view sheet returns focus to the view button", async () => {
  width = 390;
  withInbox([item]);
  mount();
  const button = await screen.findByRole("button", { name: "Switch view, All" });
  const input = screen.getByRole("textbox", { name: "Search items" });
  const focused = vi.fn();
  input.addEventListener("focus", focused);
  fireEvent.click(button);
  const sheet = within(await screen.findByRole("dialog", { name: "Switch view" }));
  expect(sheet.getByRole("radio", { name: "All", checked: true })).toBeTruthy();
  expect(sheet.getByRole("link", { name: "Open items" }).getAttribute("href")).toBe("/items?items=all");
  fireEvent.click(sheet.getByRole("radio", { name: "Pubs" }));
  await waitFor(() => expect(document.activeElement).toBe(button));
  expect(focused).not.toHaveBeenCalled();
});

test("view filters every list and its summary, and search temporarily opens matching sections", async () => {
  const published = { ...secondItem, kind: "publish" as const, agentWaiting: false, title: "Published notes" };
  const doneReview = {
    ...item,
    id: "55555555-5555-4555-8555-555555555555",
    title: "Finished work",
    state: "approved" as const,
    list: "done" as const,
  };
  const donePublish = {
    ...published,
    id: "66666666-6666-4666-8666-666666666666",
    title: "Finished notes",
    state: "approved" as const,
    list: "done" as const,
  };
  withInbox([item, published, doneReview, donePublish]);
  mount();
  await chooseInboxView("Pubs");
  expect(screen.queryByRole("link", { name: /Synthetic review/ })).toBeNull();
  expect(screen.getByRole("link", { name: /Published notes/ })).toBeTruthy();
  // Searching opens Done within the selected view.
  fireEvent.change(screen.getByRole("textbox", { name: "Search items" }), { target: { value: "finished" } });
  expect(screen.getByRole("link", { name: /Finished notes/ })).toBeTruthy();
  expect(screen.queryByRole("link", { name: /Finished work/ })).toBeNull();
  expect(screen.getByText("Nothing needs you · 1 machine")).toBeTruthy();
  await chooseInboxView("Reviews");
  expect(screen.queryByRole("link", { name: /Finished work/ })).toBeNull();
  fireEvent.change(screen.getByRole("textbox", { name: "Search items" }), { target: { value: "notes" } });
  expect(screen.getByText("No items match your search.")).toBeTruthy();
  fireEvent.click(screen.getByText("Clear search", { selector: "button" }));
  expect(screen.getByRole("button", { name: "Switch view, Reviews" })).toBeTruthy();
  expect(screen.queryByRole("link", { name: /Published notes/ })).toBeNull();
});

test("the chosen view survives remounting and clearing the search", async () => {
  const published = { ...secondItem, kind: "publish" as const, agentWaiting: false, title: "Published notes" };
  withInbox([item, published]);
  const first = mount();
  await chooseInboxView("Pubs");
  expect(localStorage.getItem("recense:inbox-view")).toBe("pubs");
  first.unmount();
  mount();
  expect(await screen.findByRole("button", { name: "Switch view, Pubs" })).toBeTruthy();
  expect(screen.queryByRole("link", { name: /Synthetic review/ })).toBeNull();
  fireEvent.change(screen.getByRole("textbox", { name: "Search items" }), { target: { value: "zzz" } });
  fireEvent.click(screen.getByText("Clear search", { selector: "button" }));
  expect(localStorage.getItem("recense:inbox-view")).toBe("pubs");
});

test("a published item with a waiting agent still shows under Reviews", async () => {
  const waiting = { ...secondItem, kind: "publish" as const, title: "Waiting notes", agentWaiting: true };
  const quiet = {
    ...secondItem,
    id: "77777777-7777-4777-8777-777777777777",
    kind: "publish" as const,
    agentWaiting: false,
    title: "Quiet notes",
  };
  withInbox([item, waiting, quiet]);
  mount();
  await chooseInboxView("Reviews");
  expect(screen.getByRole("link", { name: /Waiting notes/ })).toBeTruthy();
  expect(screen.queryByRole("link", { name: /Quiet notes/ })).toBeNull();
  await chooseInboxView("Pubs");
  expect(screen.getByRole("link", { name: /Quiet notes/ })).toBeTruthy();
  expect(screen.queryByRole("link", { name: /Synthetic review/ })).toBeNull();
});

test("returning to the inbox reads the stored view again and keeps the search", async () => {
  withInbox([item, { ...secondItem, kind: "publish", title: "Quarterly report" }]);
  const { history } = mount();
  const input = await screen.findByRole("textbox", { name: "Search items" });
  fireEvent.change(input, { target: { value: "qr" } });
  fireEvent.click(screen.getByRole("link", { name: "Open items" }), { button: 0 });
  await screen.findByRole("heading", { name: "All", level: 1 });
  expect(input.isConnected).toBe(false);
  localStorage.setItem("recense:inbox-view", "pubs");
  act(() => history.back());
  await screen.findByRole("button", { name: "Switch view, Pubs" });
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Search items" }).value).toBe("qr");
  expect(await screen.findByRole("link", { name: /Quarterly report/ })).toBeTruthy();
});

test("returning to the inbox keeps the chosen view when saving it failed", async () => {
  withInbox([item, { ...secondItem, kind: "publish", title: "Quarterly report" }]);
  const { history } = mount();
  await chooseInboxView("Reviews");
  vi.spyOn(localStorage, "setItem").mockImplementationOnce(() => {
    throw new DOMException("Storage full", "QuotaExceededError");
  });
  await chooseInboxView("Pubs");
  const button = screen.getByRole("button", { name: "Switch view, Pubs" });
  expect(localStorage.getItem("recense:inbox-view")).toBe("reviews");
  fireEvent.click(screen.getByRole("link", { name: "Open items" }), { button: 0 });
  await screen.findByRole("heading", { name: "Pubs", level: 1 });
  expect(button.isConnected).toBe(false);
  act(() => history.back());
  const remounted = await screen.findByRole("button", { name: /^Switch view, / });
  expect(remounted.getAttribute("aria-label")).toBe("Switch view, Pubs");
  expect(await screen.findByRole("link", { name: /Quarterly report/ })).toBeTruthy();
  expect(screen.queryByRole("link", { name: /Synthetic review/ })).toBeNull();
});

test("the legacy publish choice opens the page on Pubs and choosing All persists across reloads", async () => {
  localStorage.setItem("recense:inbox-kind", "publish");
  withInbox([item, { ...secondItem, kind: "publish" }]);
  const first = mount();
  await screen.findByRole("button", { name: "Switch view, Pubs" });
  await screen.findByRole("link", { name: /Another proposal/ });
  expect(screen.queryByRole("link", { name: /Synthetic review/ })).toBeNull();
  await chooseInboxView("All");
  first.unmount();
  mount();
  await screen.findByRole("button", { name: "Switch view, All" });
  expect(await screen.findByRole("link", { name: /Synthetic review/ })).toBeTruthy();
});

test("a missing view stays unavailable even with a legacy kind", async () => {
  localStorage.setItem("recense:inbox-view", "missing");
  localStorage.setItem("recense:inbox-kind", "publish");
  withInbox([item, secondItem]);
  mount();
  await screen.findByText("This view is unavailable.");
  expect(screen.queryByRole("link", { name: /Synthetic review/ })).toBeNull();
  expect(localStorage.getItem("recense:inbox-view")).toBe("missing");
});

test("an empty inbox offers a way back from an empty view", async () => {
  withInbox([]);
  mount();
  await screen.findByText("No reviews yet.");
  await chooseInboxView("Reviews");
  expect(screen.getByText("No items in Reviews.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Choose another view" }));
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "All" }));
  expect(screen.getByText("No reviews yet.")).toBeTruthy();
});

async function openReviewInbox() {
  await screen.findByRole("heading", { name: item.title, level: 1 });
  if (width < 1280) {
    fireEvent.click(screen.getByRole("button", { name: "Show inbox" }));
    return within(await screen.findByRole("dialog", { name: "Inbox" }));
  }
  return within(screen.getByTestId("inbox-pane"));
}

function withInboxNavigation() {
  const done: InboxItem[] = Array.from({ length: 16 }, (_, index) => ({
    ...item,
    id: `33333333-3333-4333-8333-${String(index + 1).padStart(12, "0")}`,
    title: `Finished review ${index + 1}`,
    list: "done",
    state: "settled",
    unsentCount: 0,
    openThreads: 0,
    pendingSend: false,
  }));
  withInbox([item, secondItem, ...done]);
  const fallback = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, init) =>
    path === `/api/v1/reviews/${secondItem.id}`
      ? Response.json({ ...secondItem, revisions: [{ seq: 1, createdAt: item.updatedAt }] })
      : (fallback?.(path, init) as Promise<Response>),
  );
}

function scrollInbox(element: HTMLElement | null, top: number) {
  if (!element) throw new Error("Missing inbox scroller");
  element.scrollTop = top;
  fireEvent.scroll(element);
  return element;
}

test("desktop row navigation keeps the inbox pane, open sections and scroll", async () => {
  withInboxNavigation();
  mount(`/r/${id}`);
  const inbox = await openReviewInbox();
  const pane = screen.getByTestId("inbox-pane");
  fireEvent.click(await inbox.findByRole("button", { name: /Done/ }));
  const list = scrollInbox(pane.querySelector<HTMLElement>(".overflow-y-auto"), 240);
  fireEvent.click(inbox.getByRole("link", { name: /Another proposal/ }), { button: 0 });
  await screen.findByRole("heading", { name: secondItem.title, level: 1 });
  expect(screen.getByTestId("inbox-pane")).toBe(pane);
  expect(inbox.getByRole("button", { name: /Done/ }).getAttribute("aria-expanded")).toBe("true");
  expect(list.scrollTop).toBe(240);
});

test("desktop row navigation keeps the inbox search", async () => {
  withInboxNavigation();
  mount(`/r/${id}`);
  const inbox = await openReviewInbox();
  await inbox.findByRole("link", { name: /Another proposal/ });
  fireEvent.change(inbox.getByRole("textbox", { name: "Search items" }), { target: { value: "proposal" } });
  fireEvent.click(inbox.getByRole("link", { name: /Another proposal/ }), { button: 0 });
  await screen.findByRole("heading", { name: secondItem.title, level: 1 });
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Search items" }).value).toBe("proposal");
});

test("desktop keyboard and rail navigation keep inbox sections and scroll", async () => {
  withInboxNavigation();
  mount(`/r/${id}`);
  const inbox = await openReviewInbox();
  const pane = screen.getByTestId("inbox-pane");
  fireEvent.click(await inbox.findByRole("button", { name: /Done/ }));
  const list = scrollInbox(pane.querySelector<HTMLElement>(".overflow-y-auto"), 320);
  fireEvent.keyDown(document.body, { key: "j" });
  await screen.findByRole("heading", { name: secondItem.title, level: 1 });
  expect(screen.getByTestId("inbox-pane")).toBe(pane);
  expect(inbox.getByRole("button", { name: /Done/ }).getAttribute("aria-expanded")).toBe("true");
  expect(list.scrollTop).toBe(320);
  fireEvent.click(screen.getByRole("button", { name: "Collapse inbox" }));
  const rail = within(screen.getByRole("complementary", { name: "Inbox" }));
  fireEvent.click(rail.getByRole("link", { name: "Needs you: Synthetic review" }), { button: 0 });
  await screen.findByRole("heading", { name: item.title, level: 1 });
  fireEvent.click(screen.getByRole("button", { name: "Show inbox" }));
  const reopened = screen.getByTestId("inbox-pane");
  expect(within(reopened).getByRole("button", { name: /Done/ }).getAttribute("aria-expanded")).toBe("true");
  expect(reopened.querySelector<HTMLElement>(".overflow-y-auto")?.scrollTop).toBe(320);
});

test("desktop keeps the inbox and top bar while the next review loads", async () => {
  withInboxNavigation();
  let releaseReview: () => void = () => {};
  const ready = new Promise<void>((resolve) => {
    releaseReview = resolve;
  });
  const fallback = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, init) => {
    if (path === `/api/v1/reviews/${secondItem.id}`) await ready;
    return fallback?.(path, init) as Promise<Response>;
  });
  mount(`/r/${id}`);
  const inbox = await openReviewInbox();
  const pane = screen.getByTestId("inbox-pane");
  const banner = screen.getByRole("banner");
  fireEvent.click(await inbox.findByRole("link", { name: /Another proposal/ }), { button: 0 });
  await screen.findByText("Loading review…");
  expect(screen.getByTestId("inbox-pane")).toBe(pane);
  expect(screen.getByRole("banner")).toBe(banner);
  await act(async () => releaseReview());
  await screen.findByRole("heading", { name: secondItem.title, level: 1 });
  expect(screen.getByTestId("inbox-pane")).toBe(pane);
});

test("desktop keeps the clamped inbox width until the next review's revision loads", async () => {
  width = 1280;
  layoutStore.update({ inboxWidth: 520, pane: { desktop: "split", tablet: "tabs" } });
  withInboxNavigation();
  let releaseRevision: () => void = () => {};
  const ready = new Promise<void>((resolve) => {
    releaseRevision = resolve;
  });
  const fallback = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, init) => {
    if (path === `/api/v1/reviews/${secondItem.id}/revisions/1`) {
      await ready;
      return Response.json({ ...revision, files: [] });
    }
    return fallback?.(path, init) as Promise<Response>;
  });
  const bounds = vi.mocked(HTMLElement.prototype.getBoundingClientRect).getMockImplementation();
  vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains("em-panes")) return new DOMRect(0, 0, 1280, 600);
    return bounds?.call(this) ?? new DOMRect();
  });
  mount(`/r/${id}`);
  const inbox = await openReviewInbox();
  await screen.findByRole("separator", { name: "Resize reading pane" });
  const handle = screen.getByRole("separator", { name: "Resize inbox" });
  expect(handle.getAttribute("aria-valuenow")).toBe("464");
  expect(handle.getAttribute("aria-valuemax")).toBe("464");
  try {
    fireEvent.click(await inbox.findByRole("link", { name: /Another proposal/ }), { button: 0 });
    await screen.findByRole("heading", { name: secondItem.title, level: 1 });
    expect(within(screen.getByTestId("reading-pane")).getByText("Loading revision…")).toBeTruthy();
    expect(screen.getByRole("separator", { name: "Resize inbox" })).toBe(handle);
    expect(handle.getAttribute("aria-valuenow")).toBe("464");
    expect(handle.getAttribute("aria-valuemax")).toBe("464");
  } finally {
    await act(async () => releaseRevision());
  }
  await within(screen.getByTestId("reading-pane")).findByText("Overview");
  expect(handle.getAttribute("aria-valuenow")).toBe("472");
  expect(handle.getAttribute("aria-valuemax")).toBe("472");
  expect(screen.queryByRole("separator", { name: "Resize reading pane" })).toBeNull();
  expect(layoutStore.getSnapshot().inboxWidth).toBe(520);
});

test("tablet inbox sheet restores open sections and its body scroll after row navigation", async () => {
  width = 900;
  withInboxNavigation();
  mount(`/r/${id}`);
  const inbox = await openReviewInbox();
  fireEvent.click(await inbox.findByRole("button", { name: /Done/ }));
  const dialog = screen.getByRole("dialog", { name: "Inbox" });
  scrollInbox(dialog.querySelector<HTMLElement>(".overflow-auto"), 280);
  fireEvent.click(inbox.getByRole("link", { name: /Another proposal/ }), { button: 0 });
  await screen.findByRole("heading", { name: secondItem.title, level: 1 });
  expect(screen.queryByRole("dialog", { name: "Inbox" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show inbox" }));
  const reopened = await screen.findByRole("dialog", { name: "Inbox" });
  expect(within(reopened).getByRole("button", { name: /Done/ }).getAttribute("aria-expanded")).toBe("true");
  expect(reopened.querySelector<HTMLElement>(".overflow-auto")?.scrollTop).toBe(280);
});

test("tablet inbox sheet handles its own shortcuts until a menu or confirmation opens", async () => {
  width = 768;
  withInboxNavigation();
  const { history } = mount(`/r/${id}?tab=writeup`);
  const writeup = await screen.findByRole("tab", { name: "Writeup", selected: true });
  const inbox = await openReviewInbox();
  const current = await inbox.findByRole("link", { name: /Synthetic review/ });
  const next = inbox.getByRole("link", { name: /Another proposal/ });
  const search = inbox.getByRole("textbox", { name: "Search items" });
  const view = inbox.getByRole("button", { name: "Switch view, All" });
  const press = (key: string) => fireEvent.keyDown(document.activeElement ?? document.body, { key });

  expect(view.getAttribute("aria-keyshortcuts")).toBe("F");
  expect(search.getAttribute("aria-keyshortcuts")).toBe("/");
  expect(next.hasAttribute("aria-keyshortcuts")).toBe(false);
  press("/");
  expect(document.activeElement).toBe(search);
  expect(press("j")).toBe(true);
  expect(document.activeElement).toBe(search);

  act(() => view.focus());
  press("j");
  expect(document.activeElement).toBe(next);
  press("k");
  expect(document.activeElement).toBe(current);
  expect(screen.getByRole("dialog", { name: "Inbox" }).contains(current)).toBe(true);
  expect(history.location.pathname).toBe(`/r/${id}`);
  expect(press("2")).toBe(true);
  expect(writeup.getAttribute("aria-selected")).toBe("true");

  press("f");
  const menu = await screen.findByRole("menu", { name: "Switch view, All" });
  const menuFocus = document.activeElement;
  expect(menu.contains(menuFocus)).toBe(true);
  press("j");
  expect(document.activeElement).toBe(menuFocus);
  press("Escape");
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

  act(() => current.focus());
  press("ContextMenu");
  fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
  const confirm = await screen.findByRole("alertdialog", { name: `Delete “${item.title}”?` });
  const cancel = within(confirm).getByRole("button", { name: "Cancel" });
  for (const key of ["j", "/", "f"]) {
    expect(press(key)).toBe(true);
    expect(document.activeElement).toBe(cancel);
  }
  expect(screen.queryByRole("menu")).toBeNull();
});

test("tablet search shortcut does not refocus search when the inbox reopens after a pick", async () => {
  width = 900;
  withInboxNavigation();
  mount(`/r/${id}`);
  const heading = await screen.findByRole("heading", { name: item.title, level: 1 });
  await screen.findByText("Overview");
  act(() => heading.focus());
  fireEvent.keyDown(heading, { key: "/" });
  const dialog = await screen.findByRole("dialog", { name: "Inbox" });
  const inbox = within(dialog);
  expect(document.activeElement).toBe(inbox.getByRole("textbox", { name: "Search items" }));
  fireEvent.click(await inbox.findByRole("button", { name: /Done/ }));
  scrollInbox(dialog.querySelector<HTMLElement>(".overflow-auto"), 280);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
  try {
    await act(async () => {
      fireEvent.click(inbox.getByRole("link", { name: /Another proposal/ }), { button: 0 });
    });
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(screen.getByRole("heading", { name: secondItem.title, level: 1 })).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Inbox" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show inbox" }));
    const reopened = screen.getByRole("dialog", { name: "Inbox" });
    expect(document.activeElement).not.toBe(within(reopened).getByRole("textbox", { name: "Search items" }));
    expect(within(reopened).getByRole("button", { name: /Done/ }).getAttribute("aria-expanded")).toBe("true");
    expect(reopened.querySelector<HTMLElement>(".overflow-auto")?.scrollTop).toBe(280);
  } finally {
    vi.useRealTimers();
  }
});

test("tablet cached navigation keeps heading focus and Close returns to Show inbox", async () => {
  width = 900;
  withInboxNavigation();
  mount(`/r/${secondItem.id}`);
  await screen.findByRole("heading", { name: secondItem.title, level: 1 });
  await screen.findByText("Overview");
  fireEvent.click(await screen.findByRole("link", { name: "Needs you: Synthetic review" }), { button: 0 });
  await screen.findByRole("heading", { name: item.title, level: 1 });
  const opener = screen.getByRole("button", { name: "Show inbox" });
  act(() => opener.focus());
  fireEvent.click(opener);
  const sheet = await screen.findByRole("dialog", { name: "Inbox" });
  const destination = within(sheet).getByRole("link", { name: /Another proposal/ });
  act(() => destination.focus());
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
  try {
    await act(async () => {
      fireEvent.click(destination, { button: 0 });
    });
    const heading = screen.getByRole("heading", { name: secondItem.title, level: 1 });
    expect(document.activeElement).toBe(heading);
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(screen.queryByRole("dialog", { name: "Inbox" })).toBeNull();
    expect(document.activeElement).toBe(heading);
    act(() => opener.focus());
    fireEvent.click(opener);
    const reopened = screen.getByRole("dialog", { name: "Inbox" });
    fireEvent.click(within(reopened).getByRole("button", { name: "Close" }));
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(screen.queryByRole("dialog", { name: "Inbox" })).toBeNull();
    expect(document.activeElement).toBe(opener);
  } finally {
    vi.useRealTimers();
  }
});

test("tablet picking the already open review returns focus to Show inbox", async () => {
  width = 900;
  withInboxNavigation();
  mount(`/r/${id}`);
  await screen.findByText("Overview");
  const opener = screen.getByRole("button", { name: "Show inbox" });
  act(() => opener.focus());
  fireEvent.click(opener);
  const sheet = await screen.findByRole("dialog", { name: "Inbox" });
  const destination = within(sheet).getByRole("link", { name: /Synthetic review/ });
  act(() => destination.focus());
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
  try {
    await act(async () => {
      fireEvent.click(destination, { button: 0 });
    });
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(screen.queryByRole("dialog", { name: "Inbox" })).toBeNull();
    expect(screen.getByRole("heading", { name: item.title, level: 1 })).toBeTruthy();
    expect(document.activeElement).toBe(opener);
  } finally {
    vi.useRealTimers();
  }
});

test.each(["Show inbox", "/"])(
  "tablet picking a review that fails to load returns focus to Show inbox (opened with %s)",
  async (openWith) => {
    width = 900;
    withInboxNavigation();
    const fallback = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (path, init) =>
      path === `/api/v1/reviews/${secondItem.id}`
        ? Response.json({ error: { code: "failed", message: "Failed" } }, { status: 500 })
        : (fallback?.(path, init) as Promise<Response>),
    );
    mount(`/r/${id}`);
    await screen.findByText("Overview");
    const opener = screen.getByRole("button", { name: "Show inbox" });
    if (openWith === "/") {
      const heading = screen.getByRole("heading", { name: item.title, level: 1 });
      act(() => heading.focus());
      expect(document.activeElement).toBe(heading);
      fireEvent.keyDown(heading, { key: "/" });
    } else {
      act(() => opener.focus());
      fireEvent.click(opener);
    }
    const sheet = await screen.findByRole("dialog", { name: "Inbox" });
    const destination = within(sheet).getByRole("link", { name: /Another proposal/ });
    act(() => destination.focus());
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
    try {
      await act(async () => {
        fireEvent.click(destination, { button: 0 });
      });
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect(screen.queryByRole("dialog", { name: "Inbox" })).toBeNull();
      expect(screen.getByRole("alert").textContent).toBe("Could not load this review.");
      expect(document.activeElement).toBe(opener);
    } finally {
      vi.useRealTimers();
    }
  },
);

test("phone inbox restores its search, open sections and page scroll after visiting a review", async () => {
  width = 390;
  withInboxNavigation();
  mount();
  fireEvent.click(await screen.findByRole("button", { name: /Done/ }));
  scrollInbox(screen.getByRole("main"), 360);
  fireEvent.change(screen.getByRole("textbox", { name: "Search items" }), { target: { value: "review" } });
  fireEvent.click(screen.getByRole("link", { name: /Synthetic review/ }), { button: 0 });
  await screen.findByRole("heading", { name: item.title, level: 1 });
  fireEvent.click(screen.getByRole("link", { name: "Inbox" }), { button: 0 });
  await screen.findByRole("heading", { name: "Inbox", level: 1 });
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Search items" }).value).toBe("review");
  expect(screen.getByRole("main").scrollTop).toBe(360);
  fireEvent.change(screen.getByRole("textbox", { name: "Search items" }), { target: { value: "" } });
  expect(screen.getByRole("button", { name: /Done/ }).getAttribute("aria-expanded")).toBe("true");
});

test("switching reviews opens their own tabs and keeps drafts with their review", async () => {
  withInboxNavigation();
  saveDraft(draftKey(id, { kind: "review" }), "Only for the first review");
  mount(`/r/${id}?tab=docs`);
  await screen.findByRole("heading", { name: "plan.md" });
  expect(screen.getByRole("tab", { name: /^Docs/ }).getAttribute("aria-selected")).toBe("true");
  const inbox = await openReviewInbox();
  fireEvent.click(await inbox.findByRole("link", { name: /Another proposal/ }), { button: 0 });
  await screen.findByRole("heading", { name: secondItem.title, level: 1 });
  await screen.findByText("Overview");
  expect(screen.getByRole("tab", { name: /^Docs/ }).getAttribute("aria-selected")).toBe("false");
  expect(screen.getByRole("tab", { name: "Writeup" }).getAttribute("aria-selected")).toBe("true");
  fireEvent.click(screen.getByRole("tab", { name: "Comments" }));
  await screen.findByText("No comments yet.");
  expect(screen.queryByText("Only for the first review")).toBeNull();
  expect(screen.queryByRole("region", { name: "Unsaved comments" })).toBeNull();
  fireEvent.click(screen.getByRole("link", { name: /Synthetic review/ }), { button: 0 });
  await screen.findByRole("heading", { name: item.title, level: 1 });
  await screen.findByText("Overview");
  expect(screen.getByRole("tab", { name: "Writeup" }).getAttribute("aria-selected")).toBe("true");
  fireEvent.click(screen.getByRole("tab", { name: "Comments" }));
  expect(await screen.findByText("Only for the first review")).toBeTruthy();
});

test("switching reviews restores each review's own reading position", async () => {
  withInboxNavigation();
  withDraftBlock();
  const blockId = `block-${draftBlock.id}`;
  const bounds = vi.mocked(HTMLElement.prototype.getBoundingClientRect).getMockImplementation();
  vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute("data-reading-scroll")) return new DOMRect(0, 0, 400, 600);
    if (this.id === blockId) {
      const top = this.closest<HTMLElement>("[data-reading-scroll]")?.scrollTop ?? 0;
      return new DOMRect(0, 100 - top, 400, 100);
    }
    return bounds?.call(this) ?? new DOMRect();
  });
  const firstKey = readingPositionKey(id, "writeup");
  const secondKey = readingPositionKey(secondItem.id, "writeup");
  mount(`/r/${id}`);
  await screen.findByText("Plant a seed.");
  const first = screen.getByTestId("reading-pane");
  fireEvent.wheel(first, { deltaY: 150 });
  first.scrollTop = 150;
  fireEvent.scroll(first);
  expect(loadReadingPosition(firstKey)).toEqual({ id: blockId, fraction: 0.5 });
  fireEvent.click(await screen.findByRole("link", { name: /Another proposal/ }), { button: 0 });
  await screen.findByRole("heading", { name: secondItem.title, level: 1 });
  await screen.findByText("Plant a seed.");
  const second = screen.getByTestId("reading-pane");
  expect(second.scrollTop).toBe(0);
  expect(loadReadingPosition(secondKey)).toBeUndefined();
  fireEvent.wheel(second, { deltaY: 175 });
  second.scrollTop = 175;
  fireEvent.scroll(second);
  expect(loadReadingPosition(secondKey)).toEqual({ id: blockId, fraction: 0.75 });
  fireEvent.click(screen.getByRole("link", { name: /Synthetic review/ }), { button: 0 });
  await screen.findByRole("heading", { name: item.title, level: 1 });
  await screen.findByText("Plant a seed.");
  await waitFor(() => expect(screen.getByTestId("reading-pane").scrollTop).toBe(150));
  expect(loadReadingPosition(firstKey)).toEqual({ id: blockId, fraction: 0.5 });
  expect(loadReadingPosition(secondKey)).toEqual({ id: blockId, fraction: 0.75 });
  fireEvent.click(screen.getByRole("link", { name: /Another proposal/ }), { button: 0 });
  await screen.findByRole("heading", { name: secondItem.title, level: 1 });
  await waitFor(() => expect(screen.getByTestId("reading-pane").scrollTop).toBe(175));
});

test.each([1280, 900])("sidebar view hides the open review under Pubs at %s px", async (size) => {
  width = size;
  const published = {
    ...secondItem,
    id: "77777777-7777-4777-8777-777777777777",
    kind: "publish" as const,
    agentWaiting: false,
    title: "Published notes",
  };
  withInbox([item, secondItem, published]);
  mount(`/r/${id}`);
  const sidebar = await openReviewInbox();
  expect(sidebar.queryByRole("combobox", { name: "Machine" })).toBeNull();
  await chooseInboxView("Pubs");
  expect(sidebar.getByRole("link", { name: /Published notes/ })).toBeTruthy();
  expect(sidebar.queryByRole("link", { name: /Synthetic review/ })).toBeNull();
  expect(sidebar.queryByRole("link", { name: /Another proposal/ })).toBeNull();
  // The tablet sheet hides the page from accessibility queries while open.
  if (size < 1280) fireEvent.click(sidebar.getByRole("button", { name: "Close" }));
  expect(screen.getByRole("heading", { name: item.title, level: 1 })).toBeTruthy();
  const reopened = size < 1280 ? await openReviewInbox() : sidebar;
  await chooseInboxView("All");
  expect(reopened.getByRole("link", { name: /Another proposal/ })).toBeTruthy();
  expect(reopened.getByRole("link", { name: /Synthetic review/ }).getAttribute("aria-current")).toBe("page");
});

test.each([1280, 900])("view choice is shared across sidebar and page remounts at %s px", async (size) => {
  width = size;
  const published = { ...secondItem, kind: "publish" as const, agentWaiting: false, title: "Published notes" };
  withInbox([item, published]);
  const first = mount(`/r/${id}`);
  await openReviewInbox();
  await chooseInboxView("Pubs");
  expect(localStorage.getItem("recense:inbox-view")).toBe("pubs");
  first.unmount();
  const page = mount();
  expect(await screen.findByRole("button", { name: "Switch view, Pubs" })).toBeTruthy();
  expect(screen.getByRole("link", { name: /Published notes/ })).toBeTruthy();
  expect(screen.queryByRole("link", { name: /Synthetic review/ })).toBeNull();
  await chooseInboxView("Reviews");
  expect(localStorage.getItem("recense:inbox-view")).toBe("reviews");
  page.unmount();
  mount(`/r/${id}`);
  const remounted = await openReviewInbox();
  expect(await remounted.findByRole("button", { name: "Switch view, Reviews" })).toBeTruthy();
  expect(remounted.queryByRole("link", { name: /Published notes/ })).toBeNull();
  fireEvent.change(remounted.getByRole("textbox", { name: "Search items" }), { target: { value: "zzz" } });
  fireEvent.click(remounted.getByText("Clear search", { selector: "button" }));
  expect(remounted.getByRole("button", { name: "Switch view, Reviews" })).toBeTruthy();
  expect(localStorage.getItem("recense:inbox-view")).toBe("reviews");
  expect(remounted.queryByRole("link", { name: /Published notes/ })).toBeNull();
});

test.each([1280, 900])("sidebar Reviews keeps waiting publishes and hides the open publish at %s px", async (size) => {
  width = size;
  localStorage.setItem("recense:inbox-kind", "review");
  const waiting = { ...secondItem, kind: "publish" as const, title: "Waiting notes" };
  const quiet = {
    ...waiting,
    id: "77777777-7777-4777-8777-777777777777",
    agentWaiting: false,
    title: "Quiet notes",
  };
  const plain = {
    ...secondItem,
    id: "88888888-8888-4888-8888-888888888888",
    kind: "review" as const,
    agentWaiting: false,
    title: "Plain proposal",
  };
  withInbox([{ ...item, kind: "publish", agentWaiting: false }, waiting, quiet, plain]);
  mount(`/r/${id}`);
  const sidebar = await openReviewInbox();
  expect(await sidebar.findByRole("button", { name: "Switch view, Reviews" })).toBeTruthy();
  expect(sidebar.getByRole("link", { name: /Plain proposal/ })).toBeTruthy();
  expect(sidebar.getByRole("link", { name: /Waiting notes/ })).toBeTruthy();
  expect(sidebar.queryByRole("link", { name: /Quiet notes/ })).toBeNull();
  expect(sidebar.queryByRole("link", { name: /Synthetic review/ })).toBeNull();
  if (size < 1280) fireEvent.click(sidebar.getByRole("button", { name: "Close" }));
  expect(screen.getByRole("heading", { name: item.title, level: 1 })).toBeTruthy();
});

test.each([
  { path: "/", size: 390 },
  { path: `/r/${id}`, size: 1280 },
  { path: `/r/${id}`, size: 900 },
])("view storage failures default to All and leave controls usable at $path ($size px)", async ({ path, size }) => {
  width = size;
  const denied = vi.fn(() => {
    throw new Error("Storage denied");
  });
  vi.stubGlobal("localStorage", { getItem: denied, setItem: denied, removeItem: denied });
  withInbox([item, { ...secondItem, kind: "publish", agentWaiting: false }]);
  const first = mount(path);
  if (path !== "/") await openReviewInbox();
  expect(await screen.findByRole("button", { name: "Switch view, All" })).toBeTruthy();
  await chooseInboxView("Reviews");
  expect(screen.getByRole("button", { name: "Switch view, Reviews" })).toBeTruthy();
  expect(screen.queryByRole("link", { name: /Another proposal/ })).toBeNull();
  await chooseInboxView("All");
  expect(screen.getByRole("link", { name: /Another proposal/ })).toBeTruthy();
  await chooseInboxView("Pubs");
  first.unmount();
  mount(path);
  if (path !== "/") await openReviewInbox();
  expect(await screen.findByRole("button", { name: "Switch view, All" })).toBeTruthy();
  expect(denied).toHaveBeenCalledWith("recense:inbox-view");
  expect(denied).toHaveBeenCalledWith("recense:inbox-view", "reviews");
});

test.each([1280, 900])("collapsed rail follows the legacy Pubs choice at %s px", async (size) => {
  width = size;
  localStorage.setItem("recense:inbox-kind", "publish");
  withInbox([item, { ...secondItem, kind: "publish", agentWaiting: false }]);
  mount(`/r/${id}`);
  await screen.findByRole("heading", { name: item.title, level: 1 });
  if (size === 1280) fireEvent.click(screen.getByRole("button", { name: "Collapse inbox" }));
  const rail = within(screen.getByRole("complementary", { name: "Inbox" }));
  expect(await rail.findByRole("link", { name: /Another proposal/ })).toBeTruthy();
  expect(rail.queryByRole("link", { name: /Synthetic review/ })).toBeNull();
  expect(rail.getByRole("link", { name: "Open items" }).getAttribute("href")).toBe("/items?items=pubs");
});

test("single origin omits the machine filter; subtitle excludes moved and completed reviews", async () => {
  withInbox([
    item,
    { ...item, id: secondItem.id, state: "approved" },
    { ...item, id: "44444444-4444-4444-8444-444444444444", movedTo: "https://hub.example/r/new" },
  ]);
  mount();
  await screen.findByText("1 needs you · 1 machine");
  expect(screen.queryByRole("combobox", { name: "Machine" })).toBeNull();
});

test("compact inbox filters too, omits machine Select and keeps the current row active on another tab", async () => {
  withInbox([item, secondItem]);
  mount(`/r/${id}?tab=comments`);
  const inbox = within(await screen.findByRole("complementary", { name: "Inbox" }));
  await inbox.findByRole("link", { name: /Synthetic review/ });
  expect(inbox.getByRole("link", { name: /Synthetic review/ }).getAttribute("aria-current")).toBe("page");
  expect(inbox.queryByRole("combobox", { name: "Machine" })).toBeNull();
  const kind = inbox.getByRole("button", { name: "Switch view, All" });
  expect(kind.getAttribute("aria-keyshortcuts")).toBe("F");
  fireEvent.pointerMove(kind, { pointerType: "mouse" });
  expect((await screen.findByRole("tooltip")).textContent).toBe("Switch viewF");
  const field = inbox.getByRole("textbox", { name: "Search items" });
  expect(field.getAttribute("aria-keyshortcuts")).toBe("/");
  fireEvent.change(field, { target: { value: "garden" } });
  expect(inbox.queryByRole("link", { name: /Synthetic review/ })).toBeNull();
  expect(inbox.getByRole("link", { name: /Another proposal/ })).toBeTruthy();
});

test("one list timer refreshes relative times and is cleared on unmount", async () => {
  let now = Date.parse(item.updatedAt) + 30_000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const interval = vi.spyOn(window, "setInterval");
  const clear = vi.spyOn(window, "clearInterval");
  withInbox([item, secondItem]);
  const { unmount } = mount();
  const row = await screen.findByRole("link", { name: /Synthetic review/ });
  expect(row.querySelector("time")?.textContent).toBe("now");
  const ticks = interval.mock.calls.filter(([, delay]) => delay === 60_000);
  expect(ticks).toHaveLength(1);
  const callback = ticks[0]?.[0];
  expect(typeof callback).toBe("function");
  now += 60_000;
  act(() => {
    if (typeof callback === "function") callback();
  });
  expect(row.querySelector("time")?.textContent).toBe("1m");
  const index = interval.mock.calls.findIndex(([, delay]) => delay === 60_000);
  const timer = interval.mock.results[index]?.value;
  unmount();
  expect(clear).toHaveBeenCalledWith(timer);
});

test("desktop frame has wordmark and Devices links, expands its rail and persists both choices", async () => {
  withInbox([item, { ...secondItem, movedTo: "https://hub.example/r/new" }]);
  const first = mount(`/r/${id}?tab=docs`);
  await screen.findByRole("heading", { name: "plan.md" });
  expect(screen.getByRole("link", { name: "recense" }).getAttribute("href")).toBe("/");
  expect(screen.getByRole("link", { name: "Devices" }).getAttribute("href")).toBe("/devices");
  fireEvent.click(screen.getByRole("button", { name: "Collapse inbox" }));
  const rail = within(screen.getByRole("complementary", { name: "Inbox" }));
  const link = await rail.findByRole("link", { name: "Needs you: Synthetic review" });
  expect(link.getAttribute("aria-current")).toBe("page");
  expect(within(link).getByRole("img", { name: "From Workshop" })).toBeTruthy();
  expect(rail.queryByRole("link", { name: /Another proposal/ })).toBeNull();
  expect(JSON.parse(localStorage.getItem("recense.layout.v1") ?? "{}").inboxCollapsed).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Show inbox" }));
  expect(screen.getByTestId("inbox-pane")).toBeTruthy();
  expect(JSON.parse(localStorage.getItem("recense.layout.v1") ?? "{}").inboxCollapsed).toBe(false);
  first.unmount();
  mount(`/r/${id}`);
  expect(await screen.findByTestId("inbox-pane")).toBeTruthy();
});

test.each([768, 1279])("tablet %s has a rail and selecting a review closes the left sheet", async (size) => {
  width = size;
  withInbox([item, secondItem]);
  const fallback = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, init) =>
    path === `/api/v1/reviews/${secondItem.id}`
      ? Response.json({ ...secondItem, revisions: [{ seq: 1, createdAt: item.updatedAt }] })
      : (fallback?.(path, init) as Promise<Response>),
  );
  const { history } = mount(`/r/${id}`);
  await screen.findByText("Overview");
  const rail = within(screen.getByRole("complementary", { name: "Inbox" }));
  expect(await rail.findByRole("link", { name: "Needs you: Synthetic review" })).toBeTruthy();
  fireEvent.click(rail.getByRole("button", { name: "Show inbox" }));
  const sheet = within(await screen.findByRole("dialog", { name: "Inbox" }));
  expect(sheet.getAllByRole("heading", { name: "Inbox" })).toHaveLength(1);
  expect(sheet.queryByRole("button", { name: "Collapse inbox" })).toBeNull();
  const destination = await sheet.findByRole("link", { name: /Another proposal/ });
  destination.focus();
  fireEvent.click(destination, { button: 0 });
  await waitFor(() => expect(history.location.pathname).toBe(`/r/${secondItem.id}`));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Inbox" })).toBeNull());
  const heading = await screen.findByRole("heading", { name: "Another proposal", level: 1 });
  await waitFor(() => expect(document.activeElement).toBe(heading));
});

test("phone review shows its title once, back link, and clipboard failure toast", async () => {
  width = 390;
  vi.stubGlobal("navigator", {
    ...navigator,
    clipboard: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
  });
  mount(`/r/${id}`);
  await screen.findByText("Overview");
  expect(screen.getAllByText("Synthetic review")).toHaveLength(1);
  expect(screen.getByRole("link", { name: "Inbox" }).getAttribute("href")).toBe("/");
  expect(screen.queryByText(item.repo ?? "")).toBeNull();
  fireEvent.keyDown(screen.getByRole("button", { name: "More" }), { key: "ArrowDown" });
  const menu = within(await screen.findByRole("menu", { name: "More" }));
  expect(menu.queryByRole("combobox")).toBeNull();
  fireEvent.click(menu.getByRole("menuitem", { name: "Copy link" }));
  expect(await screen.findByText("Could not copy the link. Copy it from the address bar.")).toBeTruthy();
});

for (const size of [390, 768, 1280])
  for (const [path, heading] of [
    ["/", "Inbox"],
    [`/r/${id}`, "Synthetic review"],
    ["/devices", "Devices"],
  ]) {
    test(`one main on ${path} at ${size}px`, async () => {
      width = size;
      const fallback = fetchMock.getMockImplementation();
      fetchMock.mockImplementation(async (url, init) =>
        url === "/api/v1/devices" ? Response.json({ items: [] }) : (fallback?.(url, init) as Promise<Response>),
      );
      mount(path);
      await screen.findByRole("heading", { level: 1, name: heading });
      expect(screen.getAllByRole("main")).toHaveLength(1);
    });
  }

test.each([0, 2])(
  "phone tabs show decorative icons, URL selection and counts only for loaded threads (%s)",
  async (count) => {
    width = 390;
    const fallback = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (path, init) =>
      path.endsWith("/revisions/1")
        ? Response.json({
            ...revision,
            threads: Array.from({ length: count }, (_, index) => ({
              ...diffThread,
              id: `22222222-2222-4222-8222-${String(index).padStart(12, "0")}`,
            })),
          })
        : (fallback?.(path, init) as Promise<Response>),
    );
    const { history } = mount(`/r/${id}?tab=writeup`);
    await screen.findByText("Overview");
    const tabs = within(screen.getByRole("navigation", { name: "Review tabs" }));
    const links = tabs.getAllByRole("link");
    expect(links).toHaveLength(5);
    for (const label of ["Writeup", "Files 0/1", "Docs", "Comments", "Diff"])
      expect(tabs.getByRole("link", { name: new RegExp(label) })).toBeTruthy();
    for (const link of links) expect(link.querySelector('svg[aria-hidden="true"]')).toBeTruthy();
    expect(tabs.queryByRole("img")).toBeNull();
    expect(tabs.getByRole("link", { name: "Writeup" }).getAttribute("aria-current")).toBe("page");
    const comments = tabs.getByRole("link", {
      name: count ? "Comments 2 unsent, 2 not resolved, 2 threads in all" : "Comments",
    });
    if (count) {
      const badge = within(comments).getByText("2 / 2 / 2");
      const row = badge.parentElement;
      const icon = comments.querySelector("svg");
      expect(badge.getAttribute("aria-hidden")).toBe("true");
      expect(badge.classList.contains("absolute")).toBe(false);
      expect(row?.classList.contains("flex")).toBe(true);
      expect(row?.classList.contains("justify-center")).toBe(true);
      expect(row?.firstElementChild).toBe(icon);
      expect(icon?.nextElementSibling).toBe(badge);
      expect(badge.classList.contains("ml-0.5")).toBe(true);
      expect(badge.classList.contains("shrink-0")).toBe(true);
    } else {
      expect(comments.textContent).toBe("Comments");
      expect(comments.querySelector("svg")?.parentElement?.classList.contains("justify-center")).toBe(false);
    }
    fireEvent.click(comments);
    await waitFor(() => expect(history.location.search).toContain("tab=comments"));
    expect(comments.getAttribute("aria-current")).toBe("page");
  },
);

test.each([1280, 390])("Comments tab counts threads and updates before the Send refetch at %s px", async (size) => {
  width = size;
  const threads: ThreadView[] = (
    ["open", "open", "sent", "answered", "open", "resolved", "resolved", "resolved", "resolved"] as const
  ).map((state, index) => ({
    ...diffThread,
    id: `22222222-2222-4222-8222-${String(index).padStart(12, "0")}`,
    state,
    comments: [{ id, author: "user", body: `Comment ${index}`, sent: index >= 2, sentOn: index >= 2 ? 1 : null }],
  }));
  const sentThreads = threads.map((thread, index) =>
    index < 2
      ? { ...thread, state: "sent" as const, comments: thread.comments.map((c) => ({ ...c, sent: true, sentOn: 1 })) }
      : thread,
  );
  let sent = false;
  let releaseRevision: ((response: Response) => void) | undefined;
  const fallback = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, init) => {
    if (path === `/api/v1/reviews/${id}/sends` && init?.method === "POST") {
      expect(JSON.parse(String(init.body))).toMatchObject({ revision: 1, kind: "go" });
      sent = true;
      return Response.json({ sendId: id }, { status: 201 });
    }
    if (path.endsWith("/revisions/1")) {
      if (sent)
        return new Promise<Response>((resolve) => {
          releaseRevision = resolve;
        });
      return Response.json({ ...revision, threads });
    }
    if (path === `/api/v1/reviews/${id}`)
      return Response.json({ ...item, unsentCount: sent ? 0 : 2, revisions: [{ seq: 1, createdAt: item.updatedAt }] });
    return fallback?.(path, init) as Promise<Response>;
  });
  mount(`/r/${id}?tab=comments`);
  const role = size === 390 ? "link" : "tab";
  const beforeName = "Comments 2 unsent, 5 not resolved, 9 threads in all";
  const comments = await screen.findByRole(role, { name: beforeName });
  const bubble = within(comments).getByText("2 / 5 / 9");
  expect(bubble.getAttribute("aria-hidden")).toBe("true");
  expect(bubble.className).toContain("bg-accent");
  if (size === 390) {
    expect(bubble.classList.contains("ml-0.5")).toBe(true);
    fireEvent.pointerMove(bubble, { pointerType: "mouse" });
    expect((await screen.findByRole("tooltip")).textContent).toBe("2 unsent, 5 not resolved, 9 threads in all");
    expect(screen.getByRole("link", { name: beforeName })).toBe(comments);
    fireEvent.pointerLeave(bubble, { pointerType: "mouse" });
  } else {
    expect(comments.getAttribute("aria-keyshortcuts")).toBe("4");
    fireEvent.pointerMove(bubble, { pointerType: "mouse" });
    // Happy DOM gives the tab a zero-sized rectangle. Count the mounted tooltips regardless of placement.
    const tooltips = await screen.findAllByRole("tooltip", { hidden: true });
    expect(tooltips).toHaveLength(1);
    expect(tooltips[0]?.textContent).toBe("Show the comments. 2 unsent, 5 not resolved, 9 threads in all4");
    expect(screen.getByRole("tab", { name: beforeName })).toBe(comments);
    fireEvent.pointerLeave(comments, { pointerType: "mouse" });
  }
  const reading = within(screen.getByRole("region", { name: "Reading" }));
  const place = reading.getByRole("region", { name: diffTarget.path });
  expect(place.querySelectorAll('[data-thread-card][data-state="unsent"]')).toHaveLength(2);
  expect(within(place).getAllByRole("article")).toHaveLength(9);
  expect(reading.getAllByRole("article")).toHaveLength(9);
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  if (size === 390) fireEvent.click(screen.getByRole("button", { name: "Send 2 comments on revision 1" }));
  await sentToast();
  const afterName = "Comments 0 unsent, 5 not resolved, 9 threads in all";
  const updated = await screen.findByRole(role, { name: afterName });
  const neutral = within(updated).getByText("0 / 5 / 9");
  expect(neutral.className).toContain("bg-active");
  expect(neutral.className).toContain("text-fg-2");
  expect(neutral.className).not.toContain("bg-accent");
  expect(place.querySelectorAll('[data-thread-card][data-state="unsent"]')).toHaveLength(0);
  expect(reading.getAllByRole("article")).toHaveLength(9);
  expect(releaseRevision).toBeTypeOf("function");
  expect(client.getQueryState(["revision", id, 1])?.fetchStatus).toBe("fetching");
  await act(async () => releaseRevision?.(Response.json({ ...revision, threads: sentThreads })));
  await waitFor(() => expect(client.getQueryState(["revision", id, 1])?.fetchStatus).toBe("idle"));
  expect(within(screen.getByRole(role, { name: afterName })).getByText("0 / 5 / 9")).toBeTruthy();
  const key = draftKey(id, diffTarget);
  act(() => saveDraft(key, "A local draft is not a thread"));
  expect(screen.getByRole(role, { name: afterName })).toBe(updated);
  expect(within(comments).getByText("0 / 5 / 9")).toBe(neutral);
  act(() => clearDraft(key));
});

test("task 1.13 at 390 × 844 keeps Send outside the reading scroll area and before bottom tabs", async () => {
  width = 390;
  vi.stubGlobal("innerWidth", 390);
  vi.stubGlobal("innerHeight", 844);
  mount(`/r/${id}`);
  await screen.findByText("Overview");
  expect(screen.getByRole("banner")).toBeTruthy();
  expect(screen.queryByRole("complementary", { name: "Inbox" })).toBeNull();
  expect(screen.queryByTestId("inbox-pane")).toBeNull();
  expect(screen.queryByTestId("diff-pane")).toBeNull();
  const reading = screen.getByRole("region", { name: "Reading" });
  expect(reading.className).toContain("overflow-y-auto");
  const send = screen.getByRole("button", { name: /^Send/ });
  const tabs = screen.getByRole("navigation", { name: "Review tabs" });
  expect(reading.contains(send)).toBe(false);
  expect(reading.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(send.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("an approved review at an older revision does not claim that revision was approved", async () => {
  width = 390;
  const fallback = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, init) =>
    path === `/api/v1/reviews/${id}`
      ? Response.json({
          ...item,
          state: "approved",
          newestRevision: 2,
          revisions: [
            { seq: 1, createdAt: item.updatedAt },
            { seq: 2, createdAt: item.updatedAt },
          ],
        })
      : (fallback?.(path, init) as Promise<Response>),
  );
  mount(`/r/${id}?rev=1`);
  await screen.findByRole("button", { name: /^Revision 1(?: of|,)/ });
  const header = screen.getByRole("heading", { level: 1, name: item.title }).parentElement?.parentElement;
  if (!header) throw new Error("Missing review header");
  expect(within(header).getAllByText("Approved")).toHaveLength(1);
  expect(within(header).queryByText(/Approved.*rev/i)).toBeNull();
});

test.each(["pane", "rail"])(
  "desktop %s navigation focuses the new review heading once after loading",
  async (source) => {
    withInbox([item, secondItem]);
    let releaseReview: () => void = () => {};
    const ready = new Promise<void>((resolve) => {
      releaseReview = resolve;
    });
    const fallback = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (path, init) => {
      if (path === `/api/v1/reviews/${secondItem.id}`) {
        await ready;
        return Response.json({ ...secondItem, revisions: [{ seq: 1, createdAt: item.updatedAt }] });
      }
      return fallback?.(path, init) as Promise<Response>;
    });
    mount(`/r/${id}`);
    await screen.findByText("Overview");
    if (source === "rail") fireEvent.click(screen.getByRole("button", { name: "Collapse inbox" }));
    const inbox = within(screen.getByRole("complementary", { name: "Inbox" }));
    const destination = await inbox.findByRole("link", { name: /Another proposal/ });
    destination.focus();
    fireEvent.click(destination, { button: 0 });
    await screen.findByText("Loading review…");
    await act(async () => {
      releaseReview();
    });
    const heading = await screen.findByRole("heading", { name: secondItem.title, level: 1 });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(heading.tabIndex).toBe(-1);
    const devices = screen.getByRole("link", { name: "Devices" });
    devices.focus();
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["review", secondItem.id] });
    });
    expect(document.activeElement).toBe(devices);
  },
);

test.each([768, 1280])("first review load at %s px does not move focus", async (size) => {
  width = size;
  const { getByRole } = render(<button type="button">Keep focus</button>);
  const focused = getByRole("button", { name: "Keep focus" });
  focused.focus();
  mount(`/r/${id}`);
  await screen.findByText("Overview");
  expect(document.activeElement).toBe(focused);
});

test("tablet Sheet stays closed after resizing 768 → 1280 → 768", async () => {
  width = 768;
  mount(`/r/${id}`);
  await screen.findByText("Overview");
  fireEvent.click(screen.getByRole("button", { name: "Show inbox" }));
  await screen.findByRole("dialog", { name: "Inbox" });
  act(() => resize(1280));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Inbox" })).toBeNull());
  expect(screen.getByTestId("inbox-pane")).toBeTruthy();
  act(() => resize(768));
  expect(screen.queryByRole("dialog", { name: "Inbox" })).toBeNull();
  expect(screen.getByRole("button", { name: "Show inbox" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Show inbox" }));
  expect(await screen.findByRole("dialog", { name: "Inbox" })).toBeTruthy();
});

test("in-memory collapsed preference survives the phone layout with unavailable localStorage", async () => {
  vi.stubGlobal("localStorage", {
    getItem: () => {
      throw new Error("Storage denied");
    },
    setItem: () => {
      throw new Error("Storage denied");
    },
  });
  mount(`/r/${id}`);
  await screen.findByText("Overview");
  fireEvent.click(screen.getByRole("button", { name: "Collapse inbox" }));
  expect(screen.getByRole("button", { name: "Show inbox" })).toBeTruthy();
  act(() => resize(390));
  expect(screen.queryByRole("complementary", { name: "Inbox" })).toBeNull();
  act(() => resize(1280));
  expect(screen.queryByTestId("inbox-pane")).toBeNull();
  expect(screen.getByRole("button", { name: "Show inbox" })).toBeTruthy();
});

test("a row with an invalid cached timestamp has no time text", async () => {
  client.setQueryDefaults(["inbox"], { staleTime: Infinity });
  client.setQueryData<InboxData>(["inbox"], {
    groups: [],
    approvedActiveHours: 12,
    approvedActiveLimit: 5,
    serverTime: new Date(Date.now()).toISOString(),
    receivedAt: Date.now(),
    receivedMono: performance.now(),
    items: [{ ...item, updatedAt: "invalid" }],
  });
  mount();
  const row = await screen.findByRole("link", { name: /Synthetic review/ });
  expect(row.querySelector("time")?.textContent).toBe("");
  expect(screen.queryByRole("alert")).toBeNull();
});

test("phone and desktop tabs retain the shared navigation props", () => {
  expectTypeOf<typeof PhoneTabs>().parameter(0).toEqualTypeOf<ReviewTabsProps>();
  expectTypeOf<typeof ReviewTabs>().parameter(0).toExtend<ReviewTabsProps>();
});

test.each([
  { name: "ctrl", click: { button: 0, ctrlKey: true } },
  { name: "cmd", click: { button: 0, metaKey: true } },
  { name: "shift", click: { button: 0, shiftKey: true } },
  { name: "alt", click: { button: 0, altKey: true } },
  { name: "middle", click: { button: 1 } },
])("$name-click on a tablet row leaves the Sheet open and its href intact", async ({ click }) => {
  width = 768;
  withInbox([item, secondItem]);
  const { history } = mount(`/r/${id}`);
  await screen.findByText("Overview");
  fireEvent.click(screen.getByRole("button", { name: "Show inbox" }));
  const dialog = await screen.findByRole("dialog", { name: "Inbox" });
  const destination = await within(dialog).findByRole("link", { name: /Another proposal/ });
  expect(destination.getAttribute("href")).toBe(`/r/${secondItem.id}?rev=${secondItem.newestRevision}`);
  destination.focus();
  let defaultPrevented = true;
  const onClick = (event: MouseEvent) => {
    defaultPrevented = event.defaultPrevented;
  };
  document.addEventListener("click", onClick, { once: true });
  fireEvent.click(destination, click);
  expect(defaultPrevented).toBe(false);
  expect(history.location.pathname).toBe(`/r/${id}`);
  expect(screen.getByRole("dialog", { name: "Inbox" })).toBe(dialog);
  expect(document.activeElement).toBe(destination);
});

test("in-memory collapsed preference survives rail navigation with unavailable localStorage", async () => {
  vi.stubGlobal("localStorage", {
    getItem: () => {
      throw new Error("Storage denied");
    },
    setItem: () => {
      throw new Error("Storage denied");
    },
  });
  withInbox([item, secondItem]);
  const fallback = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, init) =>
    path === `/api/v1/reviews/${secondItem.id}`
      ? Response.json({ ...secondItem, revisions: [{ seq: 1, createdAt: item.updatedAt }] })
      : (fallback?.(path, init) as Promise<Response>),
  );
  const { history } = mount(`/r/${id}`);
  await screen.findByText("Overview");
  fireEvent.click(screen.getByRole("button", { name: "Collapse inbox" }));
  const rail = within(screen.getByRole("complementary", { name: "Inbox" }));
  const destination = await rail.findByRole("link", { name: "Needs you: Another proposal" });
  destination.focus();
  fireEvent.click(destination, { button: 0 });
  await screen.findByRole("heading", { name: secondItem.title, level: 1 });
  expect(history.location.pathname).toBe(`/r/${secondItem.id}`);
  expect(screen.queryByTestId("inbox-pane")).toBeNull();
  expect(screen.getByRole("button", { name: "Show inbox" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Needs you: Another proposal" }).getAttribute("aria-current")).toBe("page");
});

test.each([
  { status: 404, recovery: "retry" },
  { status: 500, recovery: "retry" },
  { status: 404, recovery: "refetch" },
  { status: 500, recovery: "refetch" },
])("a $status review load clears pending heading focus before a successful $recovery", async ({ status, recovery }) => {
  withInbox([item, secondItem]);
  let attempts = 0;
  const fallback = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, init) => {
    if (path === `/api/v1/reviews/${secondItem.id}`) {
      attempts++;
      return attempts === 1
        ? Response.json({ error: { code: "failed", message: "Failed" } }, { status })
        : Response.json({ ...secondItem, revisions: [{ seq: 1, createdAt: item.updatedAt }] });
    }
    return fallback?.(path, init) as Promise<Response>;
  });
  const { getByRole } = render(<button type="button">Keep focus after failure</button>);
  const focused = getByRole("button", { name: "Keep focus after failure" });
  mount(`/r/${id}`);
  await screen.findByText("Overview");
  fireEvent.click(screen.getByRole("button", { name: "Collapse inbox" }));
  fireEvent.click(await screen.findByRole("link", { name: "Needs you: Another proposal" }), { button: 0 });
  expect((await screen.findByRole("alert")).textContent).toBe("Could not load this review.");
  focused.focus();
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  if (recovery === "retry") fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  else
    await act(async () => {
      await client.refetchQueries({ queryKey: ["review", secondItem.id] });
    });
  const heading = await screen.findByRole("heading", { name: secondItem.title, level: 1 });
  await screen.findByText("Overview");
  expect(attempts).toBe(2);
  expect(document.activeElement).toBe(focused);
  expect(focus.mock.instances).not.toContain(heading);
});

test("a cached review with a failed refetch takes heading focus once while its next fetch is pending", async () => {
  withInbox([item, secondItem]);
  const cachedReview = {
    ...secondItem,
    importedAt: null,
    related: [],
    revisions: [{ seq: 1, createdAt: item.updatedAt, sends: 0, sentComments: 0, approval: null }],
  };
  const query = reviewQuery(secondItem.id);
  client.setQueryData(query.queryKey, cachedReview);
  let attempts = 0;
  let releaseFetch: (response: Response) => void = () => {};
  const nextFetch = new Promise<Response>((resolve) => {
    releaseFetch = resolve;
  });
  const fallback = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, init) => {
    if (path === `/api/v1/reviews/${secondItem.id}`) {
      attempts++;
      return attempts === 1
        ? Response.json({ error: { code: "failed", message: "Failed" } }, { status: 500 })
        : nextFetch;
    }
    return fallback?.(path, init) as Promise<Response>;
  });
  await expect(client.fetchQuery(query)).rejects.toThrow();
  expect(client.getQueryState(query.queryKey)).toMatchObject({ status: "error", data: cachedReview });
  mount(`/r/${id}`);
  await screen.findByText("Overview");
  const inbox = within(screen.getByRole("complementary", { name: "Inbox" }));
  const destination = await inbox.findByRole("link", { name: /Another proposal/ });
  destination.focus();
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  fireEvent.click(destination, { button: 0 });
  const heading = await screen.findByRole("heading", { name: secondItem.title, level: 1 });
  await waitFor(() => expect(attempts).toBe(2));
  expect(client.getQueryState(query.queryKey)).toMatchObject({
    status: "error",
    fetchStatus: "fetching",
    data: cachedReview,
  });
  expect(document.activeElement).toBe(heading);
  expect(focus.mock.instances.filter((element) => element === heading)).toHaveLength(1);
  const devices = screen.getByRole("link", { name: "Devices" });
  devices.focus();
  await act(async () => {
    releaseFetch(Response.json(cachedReview));
  });
  await waitFor(() => expect(client.getQueryState(query.queryKey)?.status).toBe("success"));
  expect(document.activeElement).toBe(devices);
  expect(focus.mock.instances.filter((element) => element === heading)).toHaveLength(1);
});

test("phone header is absent on Diff and returns with its revision picker on every reading tab", async () => {
  width = 390;
  mount(`/r/${id}?tab=writeup`);
  await screen.findByText("Overview");
  expect(screen.getByRole("heading", { level: 1, name: item.title })).toBeTruthy();
  fireEvent.click(screen.getByRole("link", { name: "Diff" }));
  await screen.findByTestId("diff-pane");
  expect(screen.queryByRole("heading", { level: 1, name: item.title })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Revision 1/ })).toBeNull();
  for (const tab of ["Docs", "Comments", "Writeup"]) {
    fireEvent.click(screen.getByRole("link", { name: new RegExp(`^${tab}`) }));
    await screen.findByRole("heading", { level: 1, name: item.title });
    expect(screen.getByRole("button", { name: "Revision 1 of 1" })).toBeTruthy();
    expect(screen.queryByTestId("diff-pane")).toBeNull();
  }
});

test("a folded file stays folded when the phone switches from Diff to Writeup and back", async () => {
  width = 390;
  mount(`/r/${id}?tab=diff`);
  const diff = within(await screen.findByTestId("diff-pane"));
  fireEvent.click(await diff.findByRole("button", { name: "Collapse file" }));
  expect(diff.getByRole("button", { name: "Expand file" })).toBeTruthy();
  fireEvent.click(screen.getByRole("link", { name: "Writeup" }));
  await screen.findByRole("heading", { level: 1, name: item.title });
  expect(screen.queryByTestId("diff-pane")).toBeNull();
  fireEvent.click(screen.getByRole("link", { name: "Diff" }));
  const back = within(await screen.findByTestId("diff-pane"));
  expect(await back.findByRole("button", { name: "Expand file" })).toBeTruthy();
  expect(back.queryByRole("button", { name: "Collapse file" })).toBeNull();
});

test("a folded topic stays folded when the phone switches from Diff to Writeup and back", async () => {
  width = 390;
  mount(`/r/${id}?tab=diff`);
  const diff = within(await screen.findByTestId("diff-pane"));
  fireEvent.click(await diff.findByRole("button", { name: "Collapse topic" }));
  expect(diff.getByRole("button", { name: "Expand topic" })).toBeTruthy();
  fireEvent.click(screen.getByRole("link", { name: "Writeup" }));
  await screen.findByRole("heading", { level: 1, name: item.title });
  expect(screen.queryByTestId("diff-pane")).toBeNull();
  fireEvent.click(screen.getByRole("link", { name: "Diff" }));
  const back = within(await screen.findByTestId("diff-pane"));
  expect(await back.findByRole("button", { name: "Expand topic" })).toBeTruthy();
  expect(back.queryByRole("button", { name: "Collapse topic" })).toBeNull();
});

test("revision picker loads the chosen revision and its commit range", async () => {
  newest = 2;
  openingRevision(
    { writeupEmpty: false, base: `abcdef1${"0".repeat(33)}`, head: `1234567${"0".repeat(33)}` },
    { writeupEmpty: false, base: "0".repeat(40), head: "worktree" },
  );
  const { history } = mount(`/r/${id}`);
  await screen.findByText("abcdef1 → 1234567");
  await chooseRevision(1);
  await screen.findByText("0000000 → working tree");
  expect(history.location.search).toContain("rev=1");
  expect(screen.getByRole("button", { name: "Revision 1, 2 is newer" })).toBeTruthy();
  expect(screen.queryByText("abcdef1 → 1234567")).toBeNull();
});

test("a published revision blocks stale actions even before review metadata catches up", async () => {
  mount(`/r/${id}`);
  await screen.findByText("Overview");
  fireEvent.change(screen.getByLabelText("Instructions"), { target: { value: "Keep this instruction" } });
  expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(false);
  // newest stays 1 in the metadata fixture; the event is the newest known revision.
  act(() => Events.opened[0]?.emit("publish", { reviewId: id, revision: 2 }));
  const reason = "Revision 2 is newer. Switch to it to send or approve.";
  await screen.findByText(reason);
  const header = within(screen.getByRole("region", { name: "Review header" }));
  for (const name of ["Send", "Approve revision 1"]) {
    const button = header.getByRole<HTMLButtonElement>("button", { name });
    if (name === "Send") expect(button.title).toContain(reason);
    else {
      expect(button.hasAttribute("title")).toBe(false);
      const wrapper = button.parentElement;
      if (!wrapper) throw new Error("Missing disabled Approve wrapper");
      fireEvent.pointerMove(wrapper, { pointerType: "mouse" });
      expect((await screen.findByRole("tooltip")).textContent).toContain(reason);
    }
    expect(button.disabled).toBe(true);
    const descriptions = button
      .getAttribute("aria-describedby")
      ?.split(" ")
      .map((key) => document.getElementById(key)?.textContent);
    expect(descriptions).toContain(reason);
  }
  fireEvent.click(screen.getByRole("button", { name: "Show" }));
  await waitFor(() => expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(false));
  expect((screen.getByLabelText("Instructions") as HTMLTextAreaElement).value).toBe("Keep this instruction");
});

test("phone Diff navigation consumes pending heading focus before a later refetch", async () => {
  width = 390;
  let refreshed = false;
  const fallback = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, init) =>
    path === `/api/v1/reviews/${secondItem.id}`
      ? Response.json({
          ...secondItem,
          updatedAt: refreshed ? "2026-01-02T00:00:00.000Z" : item.updatedAt,
          revisions: [{ seq: 1, createdAt: item.updatedAt }],
        })
      : (fallback?.(path, init) as Promise<Response>),
  );
  // A cached Diff revision renders without an intermediate loading header.
  client.setQueryData(["revision", secondItem.id, 1], revision);
  const { history } = mount(`/r/${id}?tab=diff`);
  await screen.findByTestId("diff-pane");
  act(() => history.push(`/r/${secondItem.id}?tab=diff`));
  await waitFor(() =>
    expect(client.getQueryData(reviewQuery(secondItem.id).queryKey)).toMatchObject({ id: secondItem.id }),
  );
  await screen.findByTestId("diff-pane");
  expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
  fireEvent.click(screen.getByRole("link", { name: "Writeup" }));
  const heading = await screen.findByRole("heading", { level: 1, name: secondItem.title });
  const keepFocus = screen.getByRole("button", { name: "More" });
  act(() => keepFocus.focus());
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  refreshed = true;
  await act(async () => {
    await client.refetchQueries({ queryKey: ["review", secondItem.id] });
  });
  expect(document.activeElement).toBe(keepFocus);
  expect(focus.mock.instances).not.toContain(heading);
});

test.each([1280, 900])(
  "the review top bar places View directly before Settings at %s px; inbox omits it",
  async (size) => {
    width = size;
    const { history } = mount(`/r/${id}`);
    await screen.findByText("Overview");
    const topbar = within(screen.getByRole("banner"));
    const refresh = topbar.getByRole("button", { name: "Refresh" });
    const devices = topbar.getByRole("link", { name: "Devices" });
    const copy = topbar.getByRole("button", { name: "Copy link" });
    const view = topbar.getByRole("button", { name: "View" });
    const settings = topbar.getByRole("link", { name: "Settings" });
    // A Tooltip can wrap a control in a display: contents span.
    const layoutItem = (control: HTMLElement) => {
      const parent = control.parentElement;
      return parent?.matches("span.contents") ? parent : control;
    };
    expect(layoutItem(refresh).nextElementSibling).toBe(layoutItem(devices));
    expect(layoutItem(devices).nextElementSibling).toBe(layoutItem(copy));
    expect(layoutItem(copy).nextElementSibling).toBe(layoutItem(view));
    expect(layoutItem(view).nextElementSibling).toBe(layoutItem(settings));
    await act(async () => history.push("/"));
    await screen.findByRole("heading", { name: "Inbox", level: 1 });
    expect(screen.queryByRole("button", { name: "View" })).toBeNull();
  },
);

test("pane defaults and choices are independent across desktop, tablet and phone", async () => {
  const { history } = mount(`/r/${id}`);
  await screen.findByText("Overview");
  const openView = async () => {
    fireEvent.keyDown(screen.getByRole("button", { name: "View" }), { key: "ArrowDown" });
    const menu = within(await screen.findByRole("menu", { name: "View" }));
    expect(menu.getAllByRole("group").map((group) => group.getAttribute("aria-label"))).toEqual([
      "Panes",
      "Reading width",
      "Changes",
      "Writeup and docs",
      "Code in diffs",
    ]);
    return within(menu.getByRole("group", { name: "Panes" }));
  };
  const closeView = async () => {
    fireEvent.keyDown(screen.getByRole("menu", { name: "View" }), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu", { name: "View" })).toBeNull());
  };
  expect((await openView()).getByRole("menuitemradio", { name: "Tabs" }).getAttribute("aria-checked")).toBe("true");
  await closeView();
  expect(screen.getByTestId("diff-pane").hidden).toBe(true);
  expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
    "Writeup",
    "Files 0/1",
    "Docs1",
    "Comments",
    "Diff",
  ]);
  fireEvent.click(screen.getByRole("tab", { name: "Diff" }));
  await waitFor(() => expect(history.location.search).toContain("tab=diff"));
  expect(screen.getByTestId("reading-pane").hidden).toBe(true);
  expect(screen.getByRole("tab", { name: "Diff" }).getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe(
    screen.getByRole("tab", { name: "Diff" }).id,
  );
  fireEvent.click((await openView()).getByRole("menuitemradio", { name: "Split" }));
  await closeView();
  expect(screen.getByTestId("reading-pane")).toBeTruthy();
  expect(screen.getByTestId("diff-pane")).toBeTruthy();
  expect(screen.getByRole("tab", { name: "Writeup" }).getAttribute("aria-selected")).toBe("true");
  act(() => resize(900));
  expect((await openView()).getByRole("menuitemradio", { name: "Tabs" }).getAttribute("aria-checked")).toBe("true");
  await closeView();
  fireEvent.click((await openView()).getByRole("menuitemradio", { name: "Split" }));
  await closeView();
  expect(screen.getByRole("separator", { name: "Resize reading pane" })).toBeTruthy();
  expect(screen.queryByRole("separator", { name: "Resize inbox" })).toBeNull();
  act(() => resize(1280));
  fireEvent.click((await openView()).getByRole("menuitemradio", { name: "Tabs" }));
  await closeView();
  act(() => resize(900));
  expect((await openView()).getByRole("menuitemradio", { name: "Split" }).getAttribute("aria-checked")).toBe("true");
  await closeView();
  act(() => resize(390));
  expect(screen.queryByRole("button", { name: "View" })).toBeNull();
  expect(screen.queryByRole("group", { name: "Panes" })).toBeNull();
  expect(screen.queryByRole("separator")).toBeNull();
  expect(screen.getByRole("link", { name: "Diff" }).getAttribute("aria-current")).toBe("page");
});

test("the View menu changes panes by keyboard and returns focus to View", async () => {
  onTestFinished(() => layoutStore.update(defaultLayout));
  width = 1280;
  mount(`/r/${id}`);
  await screen.findByText("Overview");
  const view = screen.getByRole("button", { name: "View" });
  act(() => view.focus());
  fireEvent.keyDown(view, { key: "ArrowDown" });
  const menu = await screen.findByRole("menu", { name: "View" });
  const panes = within(within(menu).getByRole("group", { name: "Panes" }));
  const tabs = panes.getByRole("menuitemradio", { name: "Tabs", checked: true });
  act(() => tabs.focus());
  expect(document.activeElement).toBe(tabs);
  fireEvent.keyDown(tabs, { key: "ArrowLeft" });
  const split = panes.getByRole("menuitemradio", { name: "Split", checked: true });
  expect(layoutStore.getSnapshot().pane.desktop).toBe("split");
  expect(screen.getByRole("menu", { name: "View" })).toBe(menu);
  expect(document.activeElement).toBe(split);

  fireEvent.keyDown(split, { key: "Escape" });
  await waitFor(() => {
    expect(screen.queryByRole("menu", { name: "View" })).toBeNull();
    expect(document.activeElement).toBe(view);
  });

  fireEvent.keyDown(view, { key: "ArrowDown" });
  const reopened = within(await screen.findByRole("menu", { name: "View" }));
  const readingWidth = within(reopened.getByRole("group", { name: "Reading width" }));
  const wide = readingWidth.getByRole("menuitemradio", { name: "Wide 1248px" });
  act(() => wide.focus());
  fireEvent.keyDown(wide, { key: "Enter" });
  expect(layoutStore.getSnapshot().readingWidth).toBe("wide");
  await waitFor(() => {
    expect(screen.queryByRole("menu", { name: "View" })).toBeNull();
    expect(document.activeElement).toBe(view);
  });
});

test("Tabs without code has no Diff tab or reading resize handle", async () => {
  width = 900;
  openingRevision({ files: [] });
  mount(`/r/${id}`);
  await screen.findByText("Overview");
  expect(screen.queryByRole("tab", { name: "Diff" })).toBeNull();
  expect(screen.queryByRole("separator", { name: "Resize reading pane" })).toBeNull();
});

test("thread Show in place opens the Diff tab before navigating in Tabs mode", async () => {
  width = 900;
  withDiff();
  const { history } = mount(`/r/${id}?tab=comments`);
  fireEvent.click(await screen.findByRole("link", { name: "Show in place" }));
  await waitFor(() => expect(history.location.search).toContain("tab=diff"));
  expect(history.location.hash).toContain(`diff-thread-${id}`);
  const diff = within(await screen.findByTestId("diff-pane"));
  expect(await diff.findByText("Diff thread")).toBeTruthy();
  expect(screen.getByRole("tab", { name: "Diff" }).getAttribute("aria-selected")).toBe("true");
});

test("Topics map links open the Diff tab in Tabs mode", async () => {
  width = 900;
  withDiff();
  const { history } = mount(`/r/${id}`);
  const link = await screen.findByRole("link", { name: "Topic" });
  fireEvent.click(link);
  await waitFor(() => expect(history.location.search).toContain("tab=diff"));
  expect(history.location.hash).toContain("diff-topic-topic");
  expect(screen.getByRole("tab", { name: "Diff" }).getAttribute("aria-selected")).toBe("true");
});

test("phone menu offers Long lines, scroll by default, and saves Wrap", async () => {
  width = 390;
  mount(`/r/${id}`);
  await screen.findByText("Overview");
  fireEvent.keyDown(screen.getByRole("button", { name: "More" }), { key: "ArrowDown" });
  const menu = within(await screen.findByRole("menu", { name: "More" }));
  const group = within(menu.getByRole("group", { name: "Long lines" }));
  expect(group.getByRole("menuitemradio", { name: "Scroll" }).getAttribute("aria-checked")).toBe("true");
  fireEvent.click(group.getByRole("menuitemradio", { name: "Wrap" }));
  expect(JSON.parse(localStorage.getItem("recense.layout.v1") ?? "{}").wrap).toBe(true);
  expect(group.getByRole("menuitemradio", { name: "Wrap" }).getAttribute("aria-checked")).toBe("true");
});

test("phone menu on the Diff tab still offers Long lines", async () => {
  width = 390;
  withDiff();
  mount(`/r/${id}?tab=diff`);
  await screen.findByRole("region", { name: "Diff" }).catch(() => screen.findByTestId("diff-pane"));
  fireEvent.keyDown(screen.getByRole("button", { name: "More" }), { key: "ArrowDown" });
  const menu = within(await screen.findByRole("menu", { name: "More" }));
  expect(menu.getByRole("group", { name: "Long lines" })).toBeTruthy();
});

test.each([1280, 900, 390])("text menu changes validated app variables at %s px", async (size) => {
  width = size;
  localStorage.setItem("recense.layout.v1", JSON.stringify({ proseSize: "18px; color: red", codePx: 100 }));
  const { container } = mount(`/r/${id}`);
  await screen.findByText("Overview");
  const root = container.querySelector<HTMLElement>(".em-app");
  expect(root?.style.getPropertyValue("--reader-prose-size")).toBe("16px");
  expect(root?.style.getPropertyValue("--reader-code-size")).toBe("13px");
  fireEvent.keyDown(screen.getByRole("button", { name: size < 768 ? "More" : "View" }), { key: "ArrowDown" });
  const menu = within(await screen.findByRole("menu", { name: size < 768 ? "More" : "View" }));
  const changes = within(menu.getByRole("group", { name: "Changes" }));
  expect(changes.getByRole("menuitemradio", { name: "Full", checked: true })).toBeTruthy();
  for (const name of ["Quiet", "Off", "Full"]) {
    const choice = changes.getByRole("menuitemradio", { name });
    if (size === 390) expect(choice.classList.contains("min-h-(--touch-min)")).toBe(true);
    fireEvent.click(choice);
    expect(changes.getByRole("menuitemradio", { name, checked: true })).toBe(choice);
    expect(layoutStore.getSnapshot().changes).toBe(name.toLowerCase());
  }
  fireEvent.click(menu.getByRole("menuitemradio", { name: "18 px" }));
  expect(root?.style.getPropertyValue("--reader-prose-size")).toBe("18px");
  const code = within(menu.getByRole("group", { name: "Code in diffs" }));
  expect(code.getAllByRole("menuitemradio").map((item) => item.textContent)).toEqual([
    "12 px",
    "13 px",
    "14 px",
    "15 px",
  ]);
  fireEvent.click(code.getByRole("menuitemradio", { name: "15 px" }));
  expect(root?.style.getPropertyValue("--reader-code-size")).toBe("15px");
  fireEvent.keyDown(code.getByRole("menuitemradio", { name: "15 px" }), { key: "ArrowLeft" });
  expect(root?.style.getPropertyValue("--reader-code-size")).toBe("14px");
  fireEvent.keyDown(code.getByRole("menuitemradio", { name: "14 px" }), { key: "Home" });
  expect(root?.style.getPropertyValue("--reader-code-size")).toBe("12px");
  fireEvent.keyDown(code.getByRole("menuitemradio", { name: "12 px" }), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
});

test("the app's reader variables wait for the storage event across a full-layout render", async () => {
  const { container } = mount(`/r/${id}`);
  await screen.findByText("Overview");
  const root = container.querySelector<HTMLElement>(".em-app");
  const newValue = JSON.stringify({ ...defaultLayout, proseSize: 18, readingWidth: "wide" });
  localStorage.setItem("recense.layout.v1", newValue);
  act(() => resize(390));
  expect(screen.getByRole("button", { name: "More" })).toBeTruthy();
  expect(root?.style.getPropertyValue("--reader-prose-size")).toBe("16px");
  expect(root?.style.getPropertyValue("--reader-measure")).toBe("56ch");

  fireEvent(window, new StorageEvent("storage", { key: "recense.layout.v1", newValue, storageArea: localStorage }));
  expect(root?.style.getPropertyValue("--reader-prose-size")).toBe("18px");
  expect(root?.style.getPropertyValue("--reader-measure")).toBe("1248px");
});

test.each([1280, 900])("View menu changes the reading measure at %s px", async (size) => {
  width = size;
  const { container } = mount(`/r/${id}`);
  await screen.findByText("Overview");
  const root = container.querySelector<HTMLElement>(".em-app");
  expect(root?.style.getPropertyValue("--reader-measure")).toBe("56ch");
  for (const [value, label, measure] of [
    ["wide", "Wide 1248px", "1248px"],
    ["narrow", "Narrow 56ch", "56ch"],
    ["comfortable", "Comfortable 1024px", "1024px"],
  ]) {
    fireEvent.keyDown(screen.getByRole("button", { name: "View" }), { key: "ArrowDown" });
    const menu = within(await screen.findByRole("menu", { name: "View" }));
    fireEvent.click(menu.getByRole("menuitemradio", { name: label }));
    expect(layoutStore.getSnapshot().readingWidth).toBe(value);
    expect(root?.style.getPropertyValue("--reader-measure")).toBe(measure);
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  }
});

test.each(["writeup", "Markdown doc", "Markdown pub"])(
  "reading width reaches the %s content at 1280px",
  async (surface) => {
    width = 1280;
    layoutStore.update({ readingWidth: "comfortable" });
    const block: RenderedBlock = {
      id: "overview-12345678",
      section: "overview",
      kind: "paragraph",
      text: "A synthetic reading-width paragraph.",
      html: "<p>A synthetic reading-width paragraph.</p>",
    };
    openingRevision(
      surface === "writeup"
        ? {
            writeupEmpty: false,
            writeup: { sections: [{ key: "overview", label: "Overview", topic: null, blocks: [block] }] },
          }
        : {
            main: surface === "Markdown pub" ? "plan.md" : null,
            writeup: { sections: [] },
            docs: [{ path: "plan.md", kind: "markdown", blocks: [block] }],
          },
    );
    const { container } = mount(`/r/${id}${surface === "Markdown doc" ? "?tab=docs&doc=plan.md" : ""}`);
    const content = await screen.findByText(block.text);
    const column = content.closest(".em-reading-column");
    const root = container.querySelector<HTMLElement>(".em-app");
    expect(column).not.toBeNull();
    expect(root).not.toBeNull();
    expect(column?.closest(".em-app")).toBe(root);
    expect(root?.style.getPropertyValue("--reader-measure")).toBe("1024px");
    for (const [label, measure] of [
      ["Wide 1248px", "1248px"],
      ["Narrow 56ch", "56ch"],
    ]) {
      fireEvent.keyDown(screen.getByRole("button", { name: "View" }), { key: "ArrowDown" });
      const menu = within(await screen.findByRole("menu", { name: "View" }));
      fireEvent.click(menu.getByRole("menuitemradio", { name: label }));
      expect(container.querySelector(".em-app")).toBe(root);
      expect(screen.getByText(block.text).closest(".em-reading-column")?.closest(".em-app")).toBe(root);
      expect(root?.style.getPropertyValue("--reader-measure")).toBe(measure);
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    }
  },
);

test("an HTML doc has no reading column at 1280px", async () => {
  width = 1280;
  layoutStore.update({ readingWidth: "comfortable" });
  openingRevision({
    main: "plan.html",
    writeup: { sections: [] },
    docs: [{ path: "plan.html", kind: "html", contentUrl: "/content/key/plan.html" }],
  });
  const { container } = mount(`/r/${id}`);
  await screen.findByRole("heading", { name: "plan.html" });
  const frame = container.querySelector('iframe[title="plan.html"]');
  expect(frame).not.toBeNull();
  const root = container.querySelector<HTMLElement>(".em-app");
  expect(root?.contains(frame)).toBe(true);
  expect(root?.style.getPropertyValue("--reader-measure")).toBe("1024px");
  expect(container.querySelector(".em-reading-column")).toBeNull();
});

test("phone menus omit reading width", async () => {
  width = 390;
  mount(`/r/${id}`);
  await screen.findByText("Overview");
  expect(screen.queryByRole("button", { name: "View" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Reading width" })).toBeNull();
  fireEvent.keyDown(screen.getByRole("button", { name: "More" }), { key: "ArrowDown" });
  const menu = within(await screen.findByRole("menu", { name: "More" }));
  expect(menu.queryByRole("group", { name: "Reading width" })).toBeNull();
  expect(menu.queryByRole("menuitemradio", { name: "Comfortable 1024px" })).toBeNull();
});

test.each([1280, 800, 390].flatMap((size) => (["topics", "path"] as const).map((fileOrder) => ({ size, fileOrder }))))(
  "Files tab count excludes stale marks and row opens the diff at $size px in $fileOrder order",
  async ({ size, fileOrder }) => {
    onTestFinished(() => layoutStore.update({ fileOrder: "topics" }));
    width = size;
    layoutStore.update({ pane: { desktop: "split", tablet: "tabs" }, fileOrder });
    const viewed = {
      ...diffFile,
      id: "44444444-4444-4444-8444-444444444444",
      path: "viewed.txt",
      order: 1,
      viewed: "viewed" as const,
      viewedOn: 1,
    };
    openingRevision({
      files: [{ ...diffFile, viewed: "stale", viewedOn: 1 }, viewed],
      writeupEmpty: false,
      topics: [{ slug: "topic", title: "Topic", summary: "", importance: 1 }],
    });
    const scroll = vi.spyOn(HTMLElement.prototype, "scrollTo");
    const { history } = mount(`/r/${id}?tab=files`);
    const filesTab = await screen.findByRole(size < 768 ? "link" : "tab", { name: "Files 1/2" });
    expect(filesTab.getAttribute(size < 768 ? "aria-current" : "aria-selected")).toBe(size < 768 ? "page" : "true");
    const reading = within(screen.getByTestId("reading-pane"));
    expect(reading.getByText("1 of 2 viewed")).toBeTruthy();
    expect(reading.getByText("changed")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Contents" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Compact comments" })).toBeNull();
    for (const file of fileOrder === "path" ? [diffFile, viewed] : [diffFile]) {
      if (file === viewed && size < 1280) {
        fireEvent.click(screen.getByRole(size < 768 ? "link" : "tab", { name: "Files 1/2" }));
        await waitFor(() => expect(history.location.search).toContain("tab=files"));
      }
      const row = await screen.findByRole("button", { name: `Open diff for ${file.path}, modified` });
      scroll.mockClear();
      fireEvent.click(row);
      await waitFor(() => expect(history.location.hash).toBe(`#diff-file-${file.id}`));
      if (size < 1280) await waitFor(() => expect(history.location.search).toContain("tab=diff"));
      else expect(history.location.search).toContain("tab=files");
      await waitFor(() =>
        expect(
          scroll.mock.instances.some(
            (element) => element instanceof HTMLElement && element.hasAttribute("data-diff-scroll"),
          ),
        ).toBe(true),
      );
      expect(screen.getByTestId("diff-pane").hidden).toBe(false);
      const section = screen.getByRole("region", { name: `File ${file.path}` });
      expect(section.querySelector(`[id="diff-file-${file.id}"]`)).not.toBeNull();
      expect(within(section).getByRole("button", { name: "Collapse file" })).toBeTruthy();
    }
  },
);

test.each([1280, 800, 390])(
  "Files tab is absent and tab=files falls back without diff files at %s px",
  async (size) => {
    width = size;
    openingRevision({ files: [{ ...diffFile, role: "doc" }], writeupEmpty: false });
    mount(`/r/${id}?tab=files`);
    await screen.findByText("Overview");
    expect(screen.queryByRole(size < 768 ? "link" : "tab", { name: /^Files/ })).toBeNull();
    expect(
      screen
        .getByRole(size < 768 ? "link" : "tab", { name: "Writeup" })
        .getAttribute(size < 768 ? "aria-current" : "aria-selected"),
    ).toBe(size < 768 ? "page" : "true");
  },
);

test.each([false, true])("viewed mutation collapses optimistically and handles failure=%s", async (fail) => {
  layoutStore.update({ pane: { desktop: "split", tablet: "tabs" } });
  const fallback = fetchMock.getMockImplementation();
  const response = Promise.withResolvers<Response>();
  let viewed = false;
  fetchMock.mockImplementation(async (path, init) => {
    if (path.endsWith("/viewed")) {
      const result = await response.promise;
      if (result.ok) viewed = JSON.parse(String(init?.body)).viewed;
      return result;
    }
    if (path.includes("/revisions/"))
      return Response.json({
        ...revision,
        files: [{ ...diffFile, ...(viewed ? { viewed: "viewed", viewedOn: 1 } : {}) }],
      });
    return fallback?.(path, init) as Promise<Response>;
  });
  mount(`/r/${id}?tab=files`);
  const reading = within(await screen.findByTestId("reading-pane"));
  const toggle = await reading.findByRole("button", { name: "Mark new.txt as viewed" });
  const diff = within(await screen.findByRole("region", { name: "File new.txt" }));
  expect(diff.getByRole("button", { name: "Collapse file" })).toBeTruthy();
  fireEvent.click(toggle);
  await screen.findByRole("tab", { name: "Files 1/1" });
  expect(diff.getByRole("button", { name: "Expand file" })).toBeTruthy();
  expect(diff.getByRole("button", { name: "Unmark new.txt as viewed" }).getAttribute("aria-pressed")).toBe("true");
  expect(toggle.hasAttribute("disabled")).toBe(false);
  expect(fetchMock).toHaveBeenCalledWith(
    `/api/v1/reviews/${id}/viewed`,
    expect.objectContaining({
      method: "PUT",
      body: JSON.stringify({ revision: 1, paths: ["new.txt"], viewed: true }),
    }),
  );
  await act(async () =>
    response.resolve(
      fail
        ? Response.json(
            { error: { code: "invalid_request", message: "Could not save viewed marks." } },
            { status: 400 },
          )
        : new Response(null, { status: 204 }),
    ),
  );
  await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
  if (fail) {
    expect((await screen.findByRole("alert")).textContent).toContain("Could not save viewed marks.");
    expect(screen.getByRole("tab", { name: "Files 0/1" })).toBeTruthy();
    expect(diff.getByRole("button", { name: "Collapse file" })).toBeTruthy();
    expect(diff.queryByRole("button", { name: "Unmark new.txt as viewed" })).toBeNull();
  } else {
    fireEvent.click(diff.getByRole("button", { name: "Unmark new.txt as viewed" }));
    await screen.findByRole("tab", { name: "Files 0/1" });
    expect(diff.getByRole("button", { name: "Collapse file" })).toBeTruthy();
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        `/api/v1/reviews/${id}/viewed`,
        expect.objectContaining({ body: JSON.stringify({ revision: 1, paths: ["new.txt"], viewed: false }) }),
      ),
    );
  }
});

test.each(["diff file header", "Files tab"])("stale viewed mark in the %s can be checked once", async (place) => {
  layoutStore.update({ pane: { desktop: "split", tablet: "tabs" } });
  const fallback = fetchMock.getMockImplementation();
  let viewed = false;
  fetchMock.mockImplementation(async (path, init) => {
    if (path.endsWith("/viewed") && init?.method === "PUT") {
      viewed = JSON.parse(String(init.body)).viewed === true;
      return new Response(null, { status: 204 });
    }
    if (path.includes("/revisions/"))
      return Response.json({
        ...revision,
        files: [{ ...diffFile, viewed: viewed ? "viewed" : "stale", viewedOn: 1 }],
      });
    return fallback?.(path, init) as Promise<Response>;
  });
  mount(`/r/${id}${place === "Files tab" ? "?tab=files" : ""}`);
  await screen.findByRole("tab", { name: "Files 0/1" });
  const area = within(
    place === "diff file header"
      ? await screen.findByRole("region", { name: "File new.txt" })
      : await screen.findByTestId("reading-pane"),
  );
  const toggle = area.getByRole("button", {
    name: "Viewed in revision 1; this revision differs. Mark new.txt as viewed",
  });
  const box = toggle.querySelector(".em-viewed-mark__box");
  expect(box?.childElementCount).toBe(0);
  expect(box?.querySelector("svg")).toBeNull();
  expect(within(toggle).getByText("changed")).toBeTruthy();
  if (place === "diff file header")
    expect(within(toggle).getByText("Viewed").classList.contains("em-viewed-mark__label")).toBe(true);
  fireEvent.click(toggle);
  await screen.findByRole("tab", { name: "Files 1/1" });
  expect(area.getByRole("button", { name: "Unmark new.txt as viewed" }).getAttribute("aria-pressed")).toBe("true");
  expect(fetchMock.mock.calls.filter(([path]) => path.endsWith("/viewed"))).toHaveLength(1);
  expect(fetchMock).toHaveBeenCalledWith(
    `/api/v1/reviews/${id}/viewed`,
    expect.objectContaining({
      method: "PUT",
      body: JSON.stringify({ revision: 1, paths: ["new.txt"], viewed: true }),
    }),
  );
});

function mockTopicProgress(initial?: "stale" | "viewed") {
  layoutStore.update({ pane: { desktop: "split", tablet: "tabs" } });
  const fallback = fetchMock.getMockImplementation();
  const paths = ["new.txt", "second.txt"];
  let topic = initial;
  const marked = new Set(initial ? paths : []);
  fetchMock.mockImplementation(async (path, init) => {
    if (path.endsWith("/viewed")) {
      const body = JSON.parse(String(init?.body));
      const selected: string[] = body.topics?.includes("topic") ? paths : body.paths;
      if (body.topics?.length || !body.viewed) topic = body.viewed ? "viewed" : undefined;
      for (const file of selected) {
        if (body.viewed) marked.add(file);
        else marked.delete(file);
      }
      return new Response(null, { status: 204 });
    }
    if (path.includes("/revisions/"))
      return Response.json({
        ...revision,
        topics: [{ slug: "topic", title: "Topic", summary: "", importance: 1 }],
        viewedTopics: topic ? [{ slug: "topic", viewed: topic, viewedOn: 1 }] : [],
        writeup: {
          sections: [
            {
              key: "t-topic-why",
              topic: "topic",
              label: "Why",
              blocks: [
                {
                  section: "t-topic-why",
                  kind: "paragraph",
                  id: "t-topic-why-12345678",
                  text: "Read this",
                  html: "<p>Read this</p>",
                },
              ],
            },
          ],
        },
        files: paths.map((path, index) => ({
          ...diffFile,
          id: index ? "44444444-4444-4444-8444-444444444444" : diffFile.id,
          path,
          order: index,
          ...(marked.has(path) ? { viewed: "viewed", viewedOn: 1 } : {}),
        })),
      });
    return fallback?.(path, init) as Promise<Response>;
  });
}

test.each(["diff", "writeup", "files"])("marking a topic in %s folds the diff and writeup", async (surface) => {
  mockTopicProgress();
  mount(`/r/${id}?tab=${surface === "files" ? "files" : "writeup"}`);
  const diff = within(await screen.findByRole("region", { name: "Topic Topic" }));
  const reading = within(await screen.findByTestId("reading-pane"));
  const button = await (surface === "diff" ? diff : reading).findByRole("button", {
    name: "Mark topic Topic as viewed",
  });
  fireEvent.click(button);
  await screen.findByRole("tab", { name: "Files 2/2" });
  expect(fetchMock).toHaveBeenCalledWith(
    `/api/v1/reviews/${id}/viewed`,
    expect.objectContaining({
      method: "PUT",
      body: JSON.stringify({ revision: 1, paths: [], topics: ["topic"], viewed: true }),
    }),
  );
  expect(diff.getByRole("button", { name: "Expand topic" })).toBeTruthy();
  if (surface === "files") fireEvent.click(screen.getByRole("tab", { name: "Writeup" }));
  const fold = await reading.findByRole("button", { name: "Topic 1: Topic" });
  expect(fold.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(fold);
  expect(fold.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(diff.getByRole("button", { name: "Expand topic" }));
  expect(diff.getByRole("button", { name: "Unmark new.txt as viewed" })).toBeTruthy();
  fireEvent.click(fold);
  fireEvent.click(diff.getByRole("button", { name: "Collapse topic" }));
  fireEvent.click(reading.getByRole("button", { name: "Unmark topic Topic as viewed" }));
  await screen.findByRole("tab", { name: "Files 0/2" });
  expect(diff.getByRole("button", { name: "Collapse topic" })).toBeTruthy();
  expect(fold.getAttribute("aria-expanded")).toBe("true");
});

test.each([true, false])(
  "only manual folds made after a confirmed viewed=%s action survive remount",
  async (viewed) => {
    mockTopicProgress(viewed ? undefined : "viewed");
    const url = `/r/${id}?tab=writeup`;
    const pane = async () => within(await screen.findByRole("region", { name: "Topic Topic" }));
    const before = viewed ? "Collapse topic" : "Expand topic";
    const after = viewed ? "Expand topic" : "Collapse topic";
    const first = mount(url);
    const diff = await pane();
    fireEvent.click(diff.getByRole("button", { name: before }));
    fireEvent.click(diff.getByRole("button", { name: after }));
    fireEvent.click(diff.getByRole("button", { name: `${viewed ? "Mark" : "Unmark"} topic Topic as viewed` }));
    await waitFor(() =>
      expect(client.getQueryData<RevisionView>(["revision", id, 1])?.viewedTopics).toEqual(
        viewed ? [{ slug: "topic", viewed: "viewed", viewedOn: 1 }] : [],
      ),
    );
    first.unmount();

    const second = mount(url);
    const returned = await pane();
    fireEvent.click(returned.getByRole("button", { name: after }));
    second.unmount();

    mount(url);
    expect((await pane()).getByRole("button", { name: before })).toBeTruthy();
  },
);

test("marking a topic clears a failed mark for one of its files", async () => {
  mockTopicProgress();
  const server = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, init) => {
    if (path.endsWith("/viewed") && JSON.parse(String(init?.body)).paths.includes("new.txt"))
      return Response.json({ error: { code: "invalid_request", message: "Failed to save." } }, { status: 400 });
    return server?.(path, init) as Promise<Response>;
  });
  mount(`/r/${id}?tab=files`);
  const files = within(await screen.findByRole("region", { name: "Topic" }));
  fireEvent.click(await files.findByRole("button", { name: "Mark new.txt as viewed" }));
  expect((await screen.findByRole("alert")).textContent).toContain("new.txt");
  fireEvent.click(files.getByRole("button", { name: "Mark topic Topic as viewed" }));
  await screen.findByRole("tab", { name: "Files 2/2" });
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});

test("a failed mark for the generated diff topic names Other changes", async () => {
  layoutStore.update({ pane: { desktop: "split", tablet: "tabs" } });
  const server = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, init) => {
    if (path.endsWith("/viewed"))
      return Response.json({ error: { code: "invalid_request", message: "Failed to save." } }, { status: 400 });
    return server?.(path, init) as Promise<Response>;
  });
  mount(`/r/${id}`);
  const diff = within(await screen.findByRole("region", { name: "Topic Other changes" }));
  fireEvent.click(diff.getByRole("button", { name: "Mark topic Other changes as viewed" }));
  expect(within(await screen.findByRole("alert")).getByText("Other changes")).toBeTruthy();
});

test.each([true, false])("pending topic folds settle with success=%s and respect manual choices", async (success) => {
  mockTopicProgress();
  const respond = Promise.withResolvers<void>();
  const server = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, init) => {
    if (path.endsWith("/viewed")) {
      await respond.promise;
      if (!success)
        return Response.json({ error: { code: "invalid_request", message: "Failed to save." } }, { status: 400 });
    }
    return server?.(path, init) as Promise<Response>;
  });
  mount(`/r/${id}?tab=writeup`);
  const diff = within(await screen.findByRole("region", { name: "Topic Topic" }));
  const reading = within(await screen.findByTestId("reading-pane"));
  const fold = await reading.findByRole("button", { name: "Topic 1: Topic" });
  fireEvent.click(diff.getByRole("button", { name: "Mark topic Topic as viewed" }));
  await screen.findByRole("tab", { name: "Files 2/2" });
  expect(fold.getAttribute("aria-expanded")).toBe("false");
  const expand = diff.getByRole("button", { name: "Expand topic" });
  if (success) {
    fireEvent.click(expand);
    fireEvent.click(fold);
  }
  await act(async () => respond.resolve());
  await waitFor(() => expect(client.isMutating()).toBe(0));
  await act(async () => {
    await client.refetchQueries({ queryKey: ["revision", id] });
  });
  expect(diff.getByRole("button", { name: "Collapse topic" })).toBeTruthy();
  expect(fold.getAttribute("aria-expanded")).toBe("true");
  if (!success) expect(within(screen.getByRole("alert")).getByText("Topic")).toBeTruthy();
  for (const pane of [diff, reading])
    expect(pane.getByRole("button", { name: `${success ? "Unmark" : "Mark"} topic Topic as viewed` })).toBeTruthy();
});

test.each(["stale", "viewed"] as const)("a %s topic opens with server progress in both panes", async (initial) => {
  mockTopicProgress(initial);
  mount(`/r/${id}?tab=writeup`);
  const diff = within(await screen.findByRole("region", { name: "Topic Topic" }));
  const reading = within(await screen.findByTestId("reading-pane"));
  const fold = await reading.findByRole("button", { name: "Topic 1: Topic" });
  expect(fold.getAttribute("aria-expanded")).toBe(String(initial === "stale"));
  expect(diff.getByRole("button", { name: initial === "stale" ? "Collapse topic" : "Expand topic" })).toBeTruthy();
  if (initial === "stale") {
    for (const pane of [diff, reading])
      expect(
        pane.getByRole("button", { name: /this revision differs. Mark topic Topic as viewed/ }).textContent,
      ).toContain("changed");
  } else {
    fireEvent.click(diff.getByRole("button", { name: "Expand topic" }));
    fireEvent.click(diff.getByRole("button", { name: "Unmark new.txt as viewed" }));
    await screen.findByRole("tab", { name: "Files 1/2" });
    for (const pane of [diff, reading])
      expect(pane.getByRole("button", { name: "Mark topic Topic as viewed" })).toBeTruthy();
    expect(fold.getAttribute("aria-expanded")).toBe("true");
  }
});

test("viewed events update boxes without changing folds; focus alone does not refetch revisions", async () => {
  layoutStore.update({ pane: { desktop: "split", tablet: "tabs" } });
  let state: "viewed" | "stale" = "viewed";
  const fallback = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, init) =>
    path.includes("/revisions/")
      ? Response.json({ ...revision, files: [{ ...diffFile, viewed: state, viewedOn: 1 }] })
      : (fallback?.(path, init) as Promise<Response>),
  );
  try {
    mount(`/r/${id}?tab=files`);
    await screen.findByRole("tab", { name: "Files 1/1" });
    const diff = within(await screen.findByRole("region", { name: "File new.txt" }));
    expect(diff.getByRole("button", { name: "Expand file" })).toBeTruthy();
    fireEvent.click(diff.getByRole("button", { name: "Expand file" }));
    state = "stale";
    const reads = () => fetchMock.mock.calls.filter(([path]) => path.includes("/revisions/")).length;
    const before = reads();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
      // Flush QueryClient's resume promises, notifications and query-refresh's 200 ms batch window.
      await vi.advanceTimersByTimeAsync(201);
    });
    expect(reads()).toBe(before);
    vi.useRealTimers();
    await waitFor(() => expect(Events.opened.length).toBeGreaterThan(0));
    act(() => Events.opened.at(-1)?.emit("viewed", { reviewId: id }));
    await screen.findByRole("tab", { name: "Files 0/1" });
    expect(diff.getByRole("button", { name: "Collapse file" })).toBeTruthy();
    expect(
      diff
        .getByRole("button", { name: "Viewed in revision 1; this revision differs. Mark new.txt as viewed" })
        .hasAttribute("data-stale"),
    ).toBe(true);
    expect(diff.getByText("changed")).toBeTruthy();
    state = "viewed";
    act(() => Events.opened.at(-1)?.emit("viewed", { reviewId: id }));
    await screen.findByRole("tab", { name: "Files 1/1" });
    expect(diff.getByRole("button", { name: "Collapse file" })).toBeTruthy();
  } finally {
    vi.useRealTimers();
    focusManager.setFocused(undefined);
  }
});

function sentToast() {
  return screen.findByText("Sent", { selector: "[data-recense-toast] span" });
}

test.each([1280, 390])(
  "the Sent toast disappears when leaving its review and stays gone on return at %s px",
  async (size) => {
    width = size;
    withInboxNavigation();
    const fallback = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (path, init) =>
      path === `/api/v1/reviews/${id}/sends` && init?.method === "POST"
        ? new Response(null, { status: 201 })
        : (fallback?.(path, init) as Promise<Response>),
    );
    const { history } = mount(`/r/${id}`);
    await screen.findByText("Overview");
    const send = screen.getByRole("button", { name: "Send" });
    const main = screen.getByRole("main");
    const tabs =
      size === 390
        ? screen.getByRole("navigation", { name: "Review tabs" })
        : screen.getByRole("tablist", { name: "Reading tabs" });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    if (size === 390) fireEvent.click(screen.getByRole("button", { name: "Send 2 comments on revision 1" }));
    const notice = await sentToast();
    expect(notice.closest('[role="status"]')).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Sent" })).toBeNull();
    expect(main.querySelector("[inert]")).toBeNull();
    expect(tabs.closest("[inert]")).toBeNull();
    expect(send.closest("[inert]")).toBeNull();
    expect(document.body.style.pointerEvents).not.toBe("none");
    if (size === 390) {
      const more = screen.getByRole("button", { name: "More" });
      expect(more.closest("[inert]")).toBeNull();
      fireEvent.keyDown(more, { key: "ArrowDown" });
      const menu = await screen.findByRole("menu", { name: "More" });
      for (const name of ["Refresh", "Search reviews and commands", "Copy link"])
        expect(within(menu).getByRole("menuitem", { name })).toBeTruthy();
      fireEvent.keyDown(menu, { key: "Escape" });
      fireEvent.click(await screen.findByRole("link", { name: "Inbox" }));
      await screen.findByRole("heading", { name: "Inbox", level: 1 });
      expect(history.location.pathname).toBe("/");
    } else {
      const sidebar = within(screen.getByRole("complementary", { name: "Inbox" }));
      const nextReview = sidebar.getByRole("link", { name: /Another proposal/ });
      expect(nextReview.closest("[inert]")).toBeNull();
      fireEvent.click(nextReview, { button: 0 });
      await screen.findByRole("heading", { name: secondItem.title, level: 1 });
      expect(history.location.pathname).toBe(`/r/${secondItem.id}`);
    }
    expect(notice.isConnected).toBe(false);
    fireEvent.click(await screen.findByRole("link", { name: /Synthetic review/ }), { button: 0 });
    await screen.findByText("Overview");
    expect(history.location.pathname).toBe(`/r/${id}`);
    expect(document.querySelector("[data-recense-toast]")?.textContent).toBe("");
    expect(screen.getByRole("main").querySelector("[inert]")).toBeNull();
  },
);

test.each(["palette review", "palette command", "j"])("Sent allows inbox navigation with %s", async (via) => {
  withInboxNavigation();
  const { history } = mount(`/r/${id}?tab=writeup`);
  await screen.findByText("Overview");
  act(() => openHandoffNotice(id, { waited: true, pickedUpAt: null, newestRevision: 1 }));
  const toast = await sentToast();
  expect(fireEvent.keyDown(toast, { key: "4" })).toBe(false);
  await waitFor(() => expect(history.location.search).toContain("tab=comments"));
  if (via === "j") {
    fireEvent.keyDown(toast, { key: "j" });
  } else {
    fireEvent.keyDown(toast, { key: "P", ctrlKey: true, shiftKey: true });
    const palette = within(await screen.findByRole("dialog", { name: "Command palette" }));
    expect(palette.getByRole("option", { name: /Comments tab/ }).getAttribute("aria-disabled")).not.toBe("true");
    if (via === "palette review") {
      fireEvent.change(palette.getByRole("combobox"), { target: { value: secondItem.title } });
      fireEvent.click(await palette.findByRole("option", { name: /Another proposal/ }));
    } else {
      fireEvent.click(palette.getByRole("option", { name: /Next review or pub/ }));
    }
  }
  await screen.findByRole("heading", { name: secondItem.title, level: 1 });
  expect(history.location.pathname).toBe(`/r/${secondItem.id}`);
});

test.each([390, 1280])("the top bar keeps view settings and review actions after Send at %s px", async (size) => {
  width = size;
  mount(`/r/${id}?tab=diff`);
  await screen.findByRole("region", { name: "File new.txt" });
  const name = size === 390 ? "More" : "View";
  const trigger = screen.getByRole("button", { name });
  if (size === 390) {
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    const menu = await screen.findByRole("menu", { name });
    expect(within(menu).getByRole("group", { name: "File order" })).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: "Comment on review" })).toBeTruthy();
    fireEvent.keyDown(menu, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  }
  act(() => openHandoffNotice(id, { waited: true, pickedUpAt: null, newestRevision: 1 }));
  await sentToast();
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  const menu = within(await screen.findByRole("menu", { name }));
  expect(menu.getByRole("group", { name: "Writeup and docs" })).toBeTruthy();
  if (size === 390) expect(menu.getByRole("group", { name: "Agent notes" })).toBeTruthy();
  if (size === 390) {
    expect(menu.getByRole("menuitem", { name: "Comment on review" })).toBeTruthy();
    expect(menu.getByRole("menuitem", { name: /Download/ })).toBeTruthy();
    expect(menu.getByRole("group", { name: "File order" })).toBeTruthy();
  }
});

test("returning through the tablet inbox sheet focuses the review without replaying Sent", async () => {
  width = 820;
  withInboxNavigation();
  mount(`/r/${id}`);
  await screen.findByText("Overview");
  act(() => openHandoffNotice(id, { waited: true, pickedUpAt: null, newestRevision: 1 }));
  await sentToast();
  fireEvent.click(await screen.findByRole("link", { name: /Another proposal/ }), { button: 0 });
  await screen.findByRole("heading", { name: secondItem.title, level: 1 });
  fireEvent.click(screen.getByRole("button", { name: "Show inbox" }));
  const sheet = within(await screen.findByRole("dialog", { name: "Inbox" }));
  const destination = sheet.getByRole("link", { name: /Synthetic review/ });
  act(() => destination.focus());
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
  try {
    await act(async () => {
      fireEvent.click(destination, { button: 0 });
    });
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(screen.queryByRole("dialog", { name: "Inbox" })).toBeNull();
    expect(document.querySelector("[data-recense-toast]")?.textContent).toBe("");
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Synthetic review", level: 1 }));
  } finally {
    vi.useRealTimers();
  }
});

test.each(["on return", "on retry", "later"])(
  "the first successful fetch after returning with a cached review distinguishes a pick-up %s",
  async (when) => {
    review = { ...item, agentWaiting: true };
    await client.fetchQuery(reviewQuery(id));
    openHandoffNotice(id, { waited: true, pickedUpAt: null, newestRevision: 1 });
    const refreshed = { ...review, title: "Refetched review" };
    const pickedUp = { ...refreshed, agentWaiting: false, pendingSend: false, pickedUpAt: "2026-03-05T12:00:00.000Z" };
    const refetch = Promise.withResolvers<void>();
    const fallback = fetchMock.getMockImplementation();
    let fail = when === "on retry";
    fetchMock.mockImplementation(async (path, init) => {
      if (path === `/api/v1/reviews/${id}`) {
        await refetch.promise;
        if (fail) throw new TypeError("Failed to fetch");
      }
      return fallback?.(path, init) as Promise<Response>;
    });
    mount(`/r/${id}`);
    await screen.findByText("Overview");
    const toast = document.querySelector("[data-recense-toast]");
    expect(toast?.textContent).toBe("");
    review = when === "later" ? refreshed : pickedUp;
    await act(async () => refetch.resolve());
    if (fail) {
      await waitFor(() => expect(client.getQueryState(["review", id])?.status).toBe("error"));
      fail = false;
      await act(async () => client.invalidateQueries({ queryKey: ["review", id] }));
    }
    await screen.findByRole("heading", { name: refreshed.title, level: 1 });
    if (when === "later") {
      review = pickedUp;
      await act(async () => client.invalidateQueries({ queryKey: ["review", id] }));
    }
    await waitFor(() => expect(getHandoffNotice(id)?.pickedUp).toBe(true));
    expect(toast?.textContent).toBe(when === "later" ? "The agent picked up your feedback." : "");
  },
);

test("a confirmed live event refetches the review and the Sent notice shows the pick-up", async () => {
  let pickedUpAt: string | null = null;
  const fallback = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, init) => {
    if (init?.method === "POST") return new Response(null, { status: 201 });
    if (path === `/api/v1/reviews/${id}`)
      return Response.json({
        ...item,
        unsentCount: 0,
        agentWaiting: !pickedUpAt,
        pendingSend: !pickedUpAt,
        pickedUpAt,
        revisions: [{ seq: 1, createdAt: item.updatedAt }],
      });
    return fallback?.(path, init) as Promise<Response>;
  });
  mount(`/r/${id}`);
  await screen.findByText("Overview");
  await waitFor(() => expect(Events.opened).toHaveLength(1));
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Instructions" }), { target: { value: "Carry on" } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  const notice = within((await sentToast()).closest('[role="status"]') as HTMLElement);
  expect(notice.getByText("Waiting for the agent to pick this up.")).toBeTruthy();
  pickedUpAt = "2026-03-05T12:00:00.000Z";
  act(() => {
    Events.opened[0]?.emit("confirmed", {
      reviewId: id,
      revision: 1,
      deliveryId: "44444444-4444-4444-8444-444444444444",
    });
  });
  await notice.findByText("The agent picked up your feedback.");
});

function questionThread(questionId: string, sent = false): ThreadView {
  const target = { kind: "question", path: "round.json", questionId } as const;
  return {
    id: crypto.randomUUID(),
    target,
    state: sent ? "sent" : "open",
    createdOn: 1,
    placement: { status: "placed", location: target },
    comments: [
      {
        id: crypto.randomUUID(),
        author: "user",
        sent,
        sentOn: sent ? 1 : null,
        body: "",
        answer: { choices: [{ id: "yes", label: "Yes" }] },
      },
    ],
  };
}

function planDoc(): FileView {
  return {
    ...diffFile,
    id: crypto.randomUUID(),
    role: "doc",
    path: "plan.md",
    mediaType: "text/markdown",
    status: null,
    flag: null,
    topic: null,
    hasNew: true,
  };
}

function openAsk(
  size: number,
  tab = "",
  prepare?: (fixture: ReturnType<typeof askFixture>) => void,
  kind: "ask" | "review" | "publish" = "ask",
  resources?: RevisionView["resources"],
) {
  width = size;
  vi.stubGlobal("innerWidth", size);
  vi.stubGlobal("innerHeight", size === 390 ? 844 : 1000);
  const fixture = askFixture();
  prepare?.(fixture);
  const counts = () => ({
    unsentCount: fixture.threads.flatMap((t) => t.comments).filter((c) => c.author === "user" && !c.sent).length,
    openQuestions: fixture.set.questions.filter((q) => q.open).length,
  });
  review = { ...item, kind, ...counts() };
  const doc = planDoc();
  openingRevision((seq) => ({
    ...fixture.view(seq),
    resources,
    ...(kind === "review" ? { writeupEmpty: false } : { writeup: { sections: [] } }),
    ...(kind !== "ask" && { docs: revision.docs, files: kind === "publish" ? [doc] : [doc, ...revision.files] }),
  }));
  const fallback = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, init) => {
    if (init?.method === "DELETE" || (init?.body && init.method)) {
      const response = fixture.write(path, init.method, String(init.body ?? "{}"));
      review = { ...review, ...counts() };
      return response;
    }
    return fallback?.(path, init) as Promise<Response>;
  });
  const { history } = mount(`/r/${id}${tab}`);
  return { ...fixture, history };
}
const askCard = (n: number) => screen.findByRole("region", { name: `Question ${n} of 5` });
const askButton = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });

function twoQuestions({ set }: ReturnType<typeof askFixture>) {
  set.questions = set.questions.filter((question) => question.type === "yes-no");
}

function itemTabs() {
  const phone = width === 390;
  const row = within(
    phone
      ? screen.getByRole("navigation", { name: "Review tabs" })
      : screen.getByRole("tablist", { name: "Reading tabs" }),
  );
  const role = phone ? "link" : "tab";
  return {
    all: row.getAllByRole(role),
    get: (name: string | RegExp) => row.getByRole(role, { name }),
    current: () => row.getByRole(role, phone ? { current: "page" } : { selected: true }),
  };
}

for (const kind of ["publish", "review"] as const) {
  test.each([1280, 900, 390])(
    `${kind} opens on its content and counts open questions between Docs and Comments at %i px`,
    async (size) => {
      const { history, writes } = openAsk(size, "", twoQuestions, kind);
      if (kind === "publish") await screen.findByRole("heading", { name: "plan.md" });
      else await screen.findByText("Overview");
      const tabs = itemTabs();
      const questions = tabs.get("Questions 2 open questions");
      const docs = tabs.get(/^Docs/);
      const comments = tabs.get("Comments");
      expect(tabs.current()).toBe(kind === "publish" ? docs : tabs.get("Writeup"));
      expect(tabs.all).toEqual(
        kind === "publish"
          ? [docs, questions, comments]
          : [tabs.get("Writeup"), tabs.get(/^Files/), docs, questions, comments, tabs.get("Diff")],
      );
      expect(within(questions).getByText("2").classList.contains("bg-accent")).toBe(true);
      fireEvent.click(questions);
      await screen.findByText("Start planting?");
      expect(history.location.search).toContain("tab=questions");
      expect(tabs.current()).toBe(questions);
      expect(screen.getByRole("tabpanel", { name: /Questions/ }).getAttribute("aria-labelledby")).toBe(questions.id);
      fireEvent.click(askButton("Yes"));
      await screen.findByText("Water now?");
      expect(tabs.get("Questions 1 open question")).toBe(questions);
      if (size === 1280) await screen.findByRole("link", { name: /Synthetic review.*1 open question/ });
      const approve = askButton(size === 390 ? "Approve" : "Approve revision 1");
      expect(approve.disabled).toBe(true);
      expect(document.getElementById(approve.getAttribute("aria-describedby") ?? "")?.textContent).toBe(
        "Send or delete before approving",
      );
      fireEvent.click(askButton("No"));
      await screen.findByRole("heading", { name: "2 answered · 0 for later" });
      expect(tabs.get("Questions").textContent).toBe("Questions");
      fireEvent.click(askButton(/Start planting.*Yes/));
      fireEvent.click(await screen.findByRole("button", { name: "No" }));
      await screen.findByText("Water now?");
      expect(writes.at(-1)).toMatchObject({ method: "PATCH", payload: { answer: { choices: ["no"] } } });
    },
  );
}

test("a pub sends the saved answer with a comment and leaves the other question open", async () => {
  const { threads, writes } = openAsk(
    1280,
    "?tab=questions",
    (fixture) => {
      twoQuestions(fixture);
      fixture.threads.push(reviewComment());
    },
    "publish",
  );
  fireEvent.click(await screen.findByRole("button", { name: "Yes" }));
  await screen.findByText("Water now?");
  expect(writes[0]?.payload).toMatchObject({
    target: { kind: "question", path: "round.json", questionId: "start" },
    answer: { choices: ["yes"] },
  });
  expect(threads.flatMap((t) => t.comments.map((c) => c.sent))).toEqual([false, false]);
  fireEvent.click(askButton("Send 1 comment and 1 answer"));
  await sentToast();
  expect(threads.flatMap((t) => t.comments.map((c) => c.sent))).toEqual([true, true]);
  expect(itemTabs().current()).toBe(itemTabs().get("Questions 1 open question"));
});

for (const kind of ["review", "publish", "ask"] as const) {
  test.each([1280, 390])(`tab=questions opens the ${kind} cards at %i px`, async (size) => {
    openAsk(size, "?tab=questions", undefined, kind);
    await askCard(1);
    if (kind === "ask" && size === 390) {
      expect(screen.getByRole("link", { name: "Close questions" })).toBeTruthy();
      expect(screen.queryByRole("navigation", { name: "Review tabs" })).toBeNull();
    } else {
      const tabs = itemTabs();
      expect(tabs.current()).toBe(tabs.get(kind === "ask" ? "Questions" : "Questions 5 open questions"));
      if (kind === "ask") expect(tabs.current().getAttribute("aria-keyshortcuts")).toBe("1");
    }
  });
}

test.each([1280, 390])("without a set, tab=questions falls back and q has no effect at %i px", async (size) => {
  width = size;
  const { history } = mount(`/r/${id}?tab=questions`);
  await screen.findByText("Overview");
  const tabs = itemTabs();
  expect(tabs.current()).toBe(tabs.get("Writeup"));
  expect(tabs.all.some((tab) => tab.textContent?.includes("Questions"))).toBe(false);
  const before = history.location.href;
  expect(fireEvent.keyDown(document.body, { key: "q" })).toBe(true);
  expect(history.location.href).toBe(before);
});

async function openAskOnComments() {
  const { history } = openAsk(1280, "?tab=comments", undefined, "ask", askResources);
  await screen.findByRole("tab", { name: "Questions" });
  expect(itemTabs().current()).toBe(itemTabs().get("Comments"));
  return history;
}

test.each(["q", "1"])("%s opens Questions from Comments on an Ask", async (key) => {
  const history = await openAskOnComments();
  fireEvent.keyDown(document.body, { key });
  await waitFor(() => expect(history.location.search).toContain("tab=writeup"));
  await askCard(1);
  expect(itemTabs().current()).toBe(itemTabs().get("Questions"));
});

test("the palette offers the Questions tab from Comments on an Ask", async () => {
  await openAskOnComments();
  fireEvent.keyDown(document.body, { key: "P", ctrlKey: true, shiftKey: true });
  const command = await screen.findByRole("option", { name: /^Questions tab/ });
  expect(command.getAttribute("aria-disabled")).toBe("false");
});

test("q opens Questions and Comment on review opens its editor in Comments", async () => {
  const { history } = openAsk(1280, "", undefined, "review");
  await screen.findByText("Overview");
  const questions = itemTabs().get(/^Questions/);
  expect(questions.getAttribute("aria-keyshortcuts")).toBe("Q");
  fireEvent.keyDown(document.body, { key: "q" });
  await askCard(1);
  expect(history.location.search).toContain("tab=questions");
  fireEvent.keyDown(askButton("More review actions"), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Comment on review" }));
  const comment = await screen.findByRole("textbox", { name: "Comment" });
  expect(comment.closest("form")?.textContent).toContain("Whole review");
  expect(itemTabs().current()).toBe(itemTabs().get(/^Comments/));
});

for (const action of ["Answer on the card", "View question", "Resume"]) {
  test.each([1280, 390])(`${action} selects the right card in Questions at %i px`, async (size) => {
    const { history } = openAsk(
      size,
      "?tab=comments",
      (fixture) => {
        twoQuestions(fixture);
        const { threads, postPick } = fixture;
        if (action === "View question") postPick("water", "Bee");
        else if (action === "Resume") saveDraft(draftKey(id, questionThread("water").target), "Water at dusk");
        else threads.push(questionThread("water"));
      },
      "review",
    );
    fireEvent.click(await screen.findByRole("button", { name: action }));
    if (action === "Resume") {
      await screen.findByDisplayValue("Water at dusk");
      // The note editor itself still uses the phone's bottom sheet.
      if (size === 390)
        fireEvent.click(within(screen.getByRole("dialog", { name: "Note" })).getByRole("button", { name: "Close" }));
    }
    await screen.findByText("Water now?");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(history.location.search).toBe("?tab=questions");
    expect(itemTabs().current()).toBe(itemTabs().get(/^Questions/));
    fireEvent.click(askButton("Back"));
    await screen.findByText("Start planting?");
    fireEvent.click(itemTabs().get(/^Comments/));
    await screen.findByRole("button", { name: action });
    fireEvent.click(itemTabs().get(/^Questions/));
    await screen.findByText("Start planting?");
  });
}

test.each([
  { kind: "review", open: 2, message: "2 questions are unanswered." },
  { kind: "publish", open: 1, message: "1 question is unanswered." },
  { kind: "review", open: 0, message: undefined },
  { kind: "ask", open: 2, message: undefined },
] as const)("Approve with $open open questions on a $kind", async ({ kind, open, message }) => {
  const { writes } = openAsk(
    1280,
    "",
    (fixture) => {
      twoQuestions(fixture);
      for (const q of fixture.set.questions.slice(open)) {
        q.open = false;
        fixture.threads.push(questionThread(q.id, true));
      }
    },
    kind,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Approve revision 1" }));
  const dialog = within(await screen.findByRole("alertdialog"));
  if (message) expect(dialog.getByText(message)).toBeTruthy();
  else expect(dialog.queryByText(/unanswered/)).toBeNull();
  fireEvent.click(dialog.getByRole("button", { name: "Approve" }));
  await waitFor(() => expect(writes.at(-1)?.payload).toEqual({ revision: 1, kind: "approve" }));
});

test("the card tallies hidden contributors too and reveals their reasons without picking or advancing", async () => {
  localStorage.setItem(
    hiddenContributorsKey,
    JSON.stringify([[id, contributorKey({ name: "Workshop", label: "Bee" })]]),
  );
  const { writes } = openAsk(1280, "", ({ postPick }) => {
    postPick("start", "Bee", ["yes"], "Warm soil.").html = "<p><em>Warm soil.</em></p>";
    postPick("start", "Finch", ["yes"], "<img onerror=alert(1)>");
    postPick("start", "Pine", ["no"], "Wait for rain.");
  });
  const card = await askCard(1);
  expect(card.textContent).toContain("2 of 3 recommend Yes");
  expect(screen.queryByText("Warm soil.")).toBeNull();
  const reasons = askButton("Reasons");
  expect(reasons.tabIndex).toBe(0);
  reasons.focus();
  expect(fireEvent.keyDown(reasons, { key: "Enter" })).toBe(true);
  fireEvent.click(reasons);
  expect(reasons.getAttribute("aria-expanded")).toBe("true");
  expect(card.querySelector("em")?.textContent).toBe("Warm soil.");
  expect(card.textContent).toContain("Wait for rain.");
  expect(card.textContent).toContain("<img onerror=alert(1)>");
  expect(card.querySelector("img")).toBeNull();
  expect(askButton("Take Bee's picks").tabIndex).toBe(0);
  expect(askButton("Yes").getAttribute("aria-pressed")).toBe("false");
  expect(screen.getByRole("tab", { name: /Comments .*2 from 2 contributors/ }).textContent).not.toContain(" / ");
  expect(writes).toHaveLength(0);
});

test.each(["same revision", "new context", "new prompt"])("Reasons dates an earlier pick with %s", async (change) => {
  newest = change === "same revision" ? 1 : 2;
  openAsk(1280, `?rev=${newest}`, ({ set, older, postPick }) => {
    postPick("start", "Bee");
    older.set(1, structuredClone(set));
    const first = set.questions[0];
    if (!first) throw new Error("Missing test question");
    if (change === "new prompt") first.prompt = "Plant outside?";
    if (change === "new context")
      first.context = [
        {
          ...draftBlock,
          section: "q-start",
          id: "q-start-12345678",
          text: "Rain tonight.",
          html: "<p>Rain tonight.</p>",
        },
      ];
  });
  const card = await askCard(1);
  if (change === "new context") expect(card.textContent).toContain("Rain tonight.");
  expect(card.textContent?.includes("1 of 1 recommends Yes")).toBe(change !== "new prompt");
  fireEvent.click(askButton("Reasons"));
  const reason = screen.getByText("Good for planting.").closest("li");
  expect(reason?.textContent?.includes("Picked on revision 1")).toBe(newest > 1);
  expect(reason?.textContent?.includes("Question changed")).toBe(change === "new prompt");
});

test("a changed pick shows its original label and reason but cannot break agreement, be taken or stand", async () => {
  let current = "";
  const { writes } = openAsk(390, "", (fixture) => {
    onlyStart(fixture);
    const old = fixture.postPick("start", "<svg>", ["no"], "Too cold.");
    old.pick.questionChanged = true;
    old.pick.choices[0] = { id: "no", label: "<script>Wait</script>" };
    current = fixture.postPick("start", "Bee").id;
  });
  const card = await screen.findByRole("region", { name: "Question 1 of 1" });
  expect(card.textContent).toContain("1 of 1 recommends Yes");
  expect(card.textContent).toContain("Question changed");
  fireEvent.click(askButton("Reasons"));
  expect(screen.getByText("Too cold.").closest("li")?.textContent).toContain("Question changed");
  expect(card.textContent).toContain("<script>Wait</script>");
  expect(card.querySelector("script, bdi svg")).toBeNull();
  expect(card.textContent).toContain("Too cold.");
  expect(screen.queryByRole("button", { name: /Take <svg>/ })).toBeNull();
  fireEvent.click(askButton("Later"));
  fireEvent.click(await screen.findByRole("button", { name: "Follow agent picks" }));
  fireEvent.click(askButton("Send and follow picks on 1 question"));
  await sentToast();
  expect(writes[0]?.payload).toEqual({ revision: 1, kind: "go", followPicks: [current] });
});

test("a fresh draft clears a pick's change marker on the card and summary but keeps it in Reasons", async () => {
  openAsk(1280, "", (fixture) => {
    onlyStart(fixture);
    fixture.postPick("start", "Bee").pick.questionChanged = true;
  });
  fireEvent.click(await screen.findByRole("button", { name: "Later" }));
  const summary = await screen.findByRole("region", { name: "Question summary" });
  expect(summary.textContent).toContain("Question changed");
  fireEvent.click(askButton(/Start planting/));
  fireEvent.click(await screen.findByRole("button", { name: "Yes" }));
  expect((await screen.findByRole("region", { name: "Question summary" })).textContent).not.toContain(
    "Question changed",
  );
  fireEvent.click(askButton(/Start planting/));
  const card = await screen.findByRole("region", { name: "Question 1 of 1" });
  expect(card.textContent).not.toContain("Question changed");
  fireEvent.click(askButton("Reasons"));
  expect(screen.getByText("Good for planting.").closest("li")?.textContent).toContain("Question changed");
});

test("an answer sent on this revision hides only the pick's change marker on a reopened card", async () => {
  openAsk(1280, "?tab=comments", ({ set, threads, postPick }) => {
    for (const q of set.questions) if (q.id === "water") q.open = false;
    threads.push(questionThread("water", true));
    postPick("water", "Bee").pick.questionChanged = true;
  });
  fireEvent.click(await screen.findByRole("button", { name: "Answer on the card" }));
  expect((await askCard(5)).textContent).not.toContain("Question changed");
  fireEvent.click(askButton("Reasons"));
  expect(screen.getByText("Good for planting.").closest("li")?.textContent).toContain("Question changed");
});

test("Take writes one contributor's picks as answer drafts across cards and stays on this card", async () => {
  const picks: string[] = [];
  const { threads } = openAsk(1280, "", ({ set, postPick }) => {
    set.questions = set.questions.filter((q) => q.type === "yes-no");
    postPick("start", "Bee", ["no"]);
    picks.push(postPick("start", "Bee").id);
    postPick("start", "Pine", ["no"]);
    picks.push(postPick("water", "Bee").id);
  });
  const reasons = await screen.findByRole("button", { name: "Reasons" });
  fireEvent.click(reasons);
  fetchMock.mockImplementationOnce(async (path, init) => {
    expect(path).toBe(`/api/v1/reviews/${id}/picks/take`);
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ name: "Workshop", label: "Bee", revision: 1, picks });
    threads.push(questionThread("start"), questionThread("water"));
    review = { ...review, unsentCount: 2 };
    return Response.json({ taken: 2 });
  });
  const take = askButton("Take Bee's picks");
  take.focus();
  using focus = vi.spyOn(reasons, "focus");
  fireEvent.click(take);
  await screen.findByText("Saved 2 answer drafts.");
  expect(document.activeElement).toBe(reasons);
  expect(focus).not.toHaveBeenCalledWith(expect.objectContaining({ preventScroll: true }));
  expect(askButton("Yes").getAttribute("aria-pressed")).toBe("true");
  expect(screen.queryByRole("button", { name: /Take .*picks/ })).toBeNull();
  expect(askButton("Send 2 answers").disabled).toBe(false);
  fireEvent.click(askButton("Next"));
  await screen.findByText("Water now?");
  expect(askButton("Yes").getAttribute("aria-pressed")).toBe("true");
});

test.each(["this", "another"])("Take waits for an unsaved note on %s card", async (where) => {
  const { threads, writes } = openAsk(1280, "", ({ set, postPick }) => {
    set.questions = set.questions.filter((q) => q.type === "yes-no");
    postPick("start", "Bee");
    postPick("water", "Bee");
  });
  fireEvent.click(await screen.findByRole("button", { name: "Add a note" }));
  const note = "Wait for rain.";
  fireEvent.change(screen.getByRole("textbox", { name: "Note" }), { target: { value: note } });
  if (where === "another") {
    fireEvent.click(askButton("Later"));
    await screen.findByText("Water now?");
  }
  const reasons = askButton("Reasons");
  fireEvent.click(reasons);
  fetchMock.mockClear();
  fireEvent.click(askButton("Take Bee's picks"));
  expect(screen.getByRole("alert").textContent).toBe("Save or discard your notes on the questions first.");
  expect(fetchMock).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(reasons);
  if (where === "another") {
    fireEvent.click(askButton("Back"));
    fireEvent.click(await screen.findByRole("button", { name: "Add a note" }));
  }
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Note" }).value).toBe(note);
  fireEvent.click(askButton("Save note"));
  await screen.findByRole("button", { name: "Edit note" });
  expect(writes).toMatchObject([{ payload: { target: { questionId: "start" }, body: note } }]);
  if (where === "another") {
    fireEvent.click(askButton("Next"));
    await screen.findByText("Water now?");
    fireEvent.click(askButton("Reasons"));
  }
  fetchMock.mockImplementationOnce(async (path) => {
    expect(path).toBe(`/api/v1/reviews/${id}/picks/take`);
    threads.push(questionThread("water"));
    review = { ...review, unsentCount: 2 };
    return Response.json({ taken: 1 });
  });
  fireEvent.click(askButton("Take Bee's picks"));
  await screen.findByText("Saved 1 answer draft.");
  expect(screen.queryByRole("alert")).toBeNull();
});

test("an ordinary comment draft leaves Take available", async () => {
  const key = draftKey(id, { kind: "review" });
  saveDraft(key, "Check the forecast.");
  openAsk(1280, "", ({ postPick }) => postPick("start", "Bee"));
  fireEvent.click(await screen.findByRole("button", { name: "Reasons" }));
  fetchMock.mockResolvedValueOnce(Response.json({ taken: 1 }));
  fireEvent.click(askButton("Take Bee's picks"));
  await screen.findByText("Saved 1 answer draft.");
  expect(localStorage.getItem(key)).toBe("Check the forecast.");
});

test("Take includes answered questions but omits changed and dismissed picks", async () => {
  const picks: string[] = [];
  openAsk(1280, "", ({ set, threads, postPick }) => {
    picks.push(postPick("start", "Bee").id);
    postPick("first", "Bee", ["seed"]).pick.questionChanged = true;
    postPick("both", "Bee", ["soil"]);
    const dismissed = threads.at(-1);
    if (dismissed) dismissed.state = "resolved";
    for (const q of set.questions) if (q.id === "water") q.open = false;
    threads.push(questionThread("water", true));
    picks.push(postPick("water", "Bee").id);
  });
  fireEvent.click(await screen.findByRole("button", { name: "Reasons" }));
  fetchMock.mockImplementationOnce(async (_path, init) => {
    expect(JSON.parse(String(init?.body))).toEqual({ name: "Workshop", label: "Bee", revision: 1, picks });
    return Response.json({ taken: 1 });
  });
  fireEvent.click(askButton("Take Bee's picks"));
  await screen.findByText("Saved 1 answer draft.");
});

test.each([
  ["stale_revision", "Stale revision.", "This page is out of date. Reload to see the newest revision."],
  ["invalid_state", "The picks changed. Check them and try again.", "The picks changed. Check them and try again."],
])("Take shows the specific %s refusal after reloading", async (code, message, expected) => {
  openAsk(1280, "", ({ postPick }) => postPick("start", "Bee"));
  fireEvent.click(await screen.findByRole("button", { name: "Reasons" }));
  fetchMock.mockResolvedValueOnce(Response.json({ error: { code, message } }, { status: 409 }));
  fireEvent.click(askButton("Take Bee's picks"));
  expect((await screen.findByRole("alert")).textContent).toBe(expected);
});

test("a refused Take that removes Reasons returns focus and keys to the card", async () => {
  const { threads } = openAsk(1280, "", ({ postPick }) => postPick("start", "Bee"));
  const card = await askCard(1);
  fireEvent.click(askButton("Reasons"));
  const message = "The picks changed. Check them and try again.";
  fetchMock.mockImplementationOnce(async () => {
    for (const thread of threads) thread.state = "resolved";
    return Response.json({ error: { code: "invalid_state", message } }, { status: 409 });
  });
  const take = askButton("Take Bee's picks");
  take.focus();
  fireEvent.click(take);
  expect((await screen.findByRole("alert")).textContent).toBe(message);
  expect(screen.queryByRole("button", { name: "Reasons" })).toBeNull();
  expect(document.activeElement).toBe(card);
  fireEvent.keyDown(card, { key: "ArrowUp" });
  await askCard(2);
});

test.each(["choice", "tab"])("removing Reasons leaves focus on the %s", async (where) => {
  const { threads } = openAsk(1280, "", ({ postPick }) => postPick("start", "Bee"));
  await askCard(1);
  const other = where === "choice" ? askButton("Yes") : screen.getByRole("tab", { name: "Questions" });
  askButton("Reasons").focus();
  other.focus();
  threads.length = 0;
  await act(refreshAsk);
  await waitFor(() => expect(screen.queryByRole("button", { name: "Reasons" })).toBeNull());
  expect(document.activeElement).toBe(other);
});

test("leaving a card with focus on Reasons does not refocus that card", async () => {
  openAsk(1280, "", ({ postPick }) => postPick("start", "Bee"));
  const card = await askCard(1);
  const reasons = askButton("Reasons");
  reasons.focus();
  using focus = vi.spyOn(card, "focus");
  fireEvent.keyDown(reasons, { key: "ArrowUp" });
  const next = await askCard(2);
  expect(document.activeElement).toBe(next);
  expect(focus).not.toHaveBeenCalled();
});

test("a later pick never shadows the reviewer's draft and Take waits through an answer save and reload", async () => {
  const answer = questionThread("start");
  const { writes } = openAsk(1280, "", ({ threads, postPick }) => {
    threads.push(answer);
    postPick("start", "Bee", ["no"]);
    postPick("water", "Bee");
  });
  await askCard(1);
  expect(askButton("Yes").getAttribute("aria-pressed")).toBe("true");
  expect(askButton("Send 1 answer").disabled).toBe(false);
  fireEvent.click(askButton("Reasons"));
  const hold = holdAnswerSave();
  fireEvent.click(askButton("No"));
  await waitFor(() => expect(hold.writing).toHaveBeenCalledOnce());
  expect(askButton("Take Bee's picks").disabled).toBe(true);
  await act(async () => hold.write.resolve());
  await waitFor(() => expect(hold.reading).toHaveBeenCalledOnce());
  expect(askButton("Take Bee's picks").disabled).toBe(true);
  const reasons = askButton("Reasons");
  reasons.focus();
  expect(fireEvent.keyDown(reasons, { key: "Enter" })).toBe(true);
  fireEvent.click(reasons);
  expect(reasons.getAttribute("aria-expanded")).toBe("false");
  await act(async () => hold.read.resolve());
  await askCard(2);
  expect(writes).toMatchObject([{ method: "PATCH", path: `/api/v1/comments/${answer.comments[0]?.id}` }]);
});

test("Send counts one followed question and includes all three agreeing contributors' pick ids", async () => {
  const ids: string[] = [];
  const { writes } = openAsk(1280, "", (fixture) => {
    onlyStart(fixture);
    for (const label of ["Bee", "Pine", "Finch"]) ids.push(fixture.postPick("start", label).id);
  });
  fireEvent.click(await screen.findByRole("button", { name: "Later" }));
  fireEvent.click(await screen.findByRole("radio", { name: "Follow" }));
  expect(screen.getByText("Follow picks on 1 question")).toBeTruthy();
  fireEvent.click(askButton("Send and follow picks on 1 question"));
  await sentToast();
  expect(writes[0]?.payload).toMatchObject({ revision: 1, kind: "go", followPicks: ids });
});

test("Follow agent picks sends only agreed sets and leaves a majority with dissent open", async () => {
  localStorage.setItem(
    hiddenContributorsKey,
    JSON.stringify([[id, contributorKey({ name: "Workshop", label: "Bee" })]]),
  );
  const ids: string[] = [];
  const { writes } = openAsk(390, "", ({ set, postPick }) => {
    set.questions = set.questions.slice(0, 3);
    ids.push(postPick("start", "Bee").id, postPick("start", "Pine").id);
    postPick("first", "Bee", ["soil"]);
    postPick("first", "Pine", ["seed"]);
    postPick("first", "Finch", ["seed"]);
    ids.push(postPick("both", "Bee", ["seed", "soil"]).id, postPick("both", "Pine", ["soil", "seed"]).id);
  });
  for (const prompt of ["Start planting?", "What comes first?", "What goes in the tray?"]) {
    await screen.findByText(prompt);
    if (prompt === "What goes in the tray?") expect(document.body.textContent).toContain("2 of 2 recommend Seed, Soil");
    fireEvent.click(askButton("Later"));
  }
  const summary = await screen.findByRole("region", { name: "Question summary" });
  expect(summary.textContent).toContain("0 answered · 3 for later");
  expect(summary.textContent).toContain("Agents pick Yes");
  expect(summary.textContent).toContain("Picks differ");
  expect(screen.getAllByRole("radio", { name: "Follow" })).toHaveLength(2);
  expect(askButton("Send answers").disabled).toBe(true);
  fireEvent.click(askButton("Follow agent picks"));
  fireEvent.click(askButton("Leave open"));
  expect(askButton("Send answers").disabled).toBe(true);
  fireEvent.click(askButton("Follow agent picks"));
  fireEvent.click(askButton("Send and follow picks on 2 questions"));
  await sentToast();
  expect(writes[0]?.payload).toEqual({ revision: 1, kind: "go", followPicks: ids });
  await waitFor(() => expect(summary.textContent).toContain("You followed Yes"));
  expect(summary.textContent).toContain("You followed Seed, Soil");
  expect(screen.queryByRole("radio", { name: "Follow" })).toBeNull();
  expect(summary.textContent).toContain("Picks differ");
  fireEvent.click(askButton(/Start planting/));
  fireEvent.click(await screen.findByRole("button", { name: "Reasons" }));
  expect(screen.getAllByText("You followed this")).toHaveLength(2);
});

test.each([
  ["alone", 1, undefined],
  ["with agreement", 1, "yes"],
  ["with disagreement", 1, "no"],
  ["when asked again", 2, "no"],
] as const)("the summary names only the followed decision %s", async (_case, revision, later) => {
  newest = revision;
  openAsk(1280, `?rev=${revision}`, (fixture) => {
    onlyStart(fixture);
    fixture.send(1, [fixture.postPick("start", "Bee").id]);
    if (later) fixture.postPick("start", "Pine", [later]);
  });
  fireEvent.click(await screen.findByRole("button", { name: "Reasons" }));
  expect(screen.getAllByText("You followed this")).toHaveLength(1);
  fireEvent.click(askButton("Later"));
  const summary = await screen.findByRole("region", { name: "Question summary" });
  expect(summary.textContent).toContain("You followed Yes");
  expect(summary.textContent?.includes("Newer picks differ")).toBe(later === "no");
  expect(screen.queryByRole("radio", { name: "Follow" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Follow agent picks" })).toBeNull();
});

test("a replacement keeps the decision in Reasons and offers only the new pick on the summary", async () => {
  const { threads, writes } = openAsk(1280, "", (fixture) => {
    onlyStart(fixture);
    fixture.send(1, [fixture.postPick("start", "Bee", ["yes"], "Warm soil.").id]);
    fixture.postPick("start", "Bee", ["no"], "Frost tonight.");
  });
  fireEvent.click(await screen.findByRole("button", { name: "Reasons" }));
  expect(document.body.textContent).toContain("1 of 1 recommends No");
  const previous = screen.getByText("Warm soil.").closest("li");
  expect(previous?.textContent).toContain("You followed this");
  expect(previous?.querySelector("button")).toBeNull();
  expect(askButton("Take Bee's picks").closest("li")?.textContent).toContain("Frost tonight.");
  fireEvent.click(askButton("Later"));
  const summary = await screen.findByRole("region", { name: "Question summary" });
  expect(summary.textContent).toContain("You followed Yes. Agents now pick No");
  fireEvent.click(screen.getByRole("radio", { name: "Follow" }));
  const hold = holdAnswerSave();
  fireEvent.click(askButton("Send and follow picks on 1 question"));
  await act(async () => hold.write.resolve());
  await waitFor(() => expect(hold.reading).toHaveBeenCalled());
  expect(writes[0]?.payload).toMatchObject({ followPicks: [threads[1]?.comments[0]?.id] });
  const flags = (rows: ThreadView[]) => rows.map((row) => row.comments[0]?.pick);
  expect(flags(cachedAsk()?.threads ?? [])).toEqual([
    { choices: [{ id: "yes", label: "Yes" }], followed: true },
    { choices: [{ id: "no", label: "No" }], followed: true, stands: true },
  ]);
  expect(flags(threads)).toEqual(flags(cachedAsk()?.threads ?? []));
  await act(async () => hold.read.resolve());
  await waitFor(() => expect(summary.textContent).toContain("You followed No"));
  expect(summary.textContent).not.toContain("You followed Yes");
});

test("the Send cache clears a decision only on the answered question, even in an older view", async () => {
  newest = 2;
  const fixture = openAsk(1280, "?rev=2", ({ postPick, send, threads }) => {
    send(1, [postPick("start", "Bee").id, postPick("water", "Bee").id]);
    threads.push(questionThread("start"));
  });
  await askCard(1);
  const key = ["revision", id, 2];
  const current = client.getQueryData<RevisionView>(key);
  if (!current) throw new Error("Missing revision");
  client.setQueryData(askRevisionKey, { ...current, seq: 1, threads: current.threads.slice(0, 2) });
  const hold = holdAnswerSave();
  fireEvent.click(askButton("Send 1 answer"));
  await act(async () => hold.write.resolve());
  await waitFor(() => expect(hold.reading).toHaveBeenCalled());
  for (const view of [cachedAsk(), client.getQueryData<RevisionView>(key), fixture.view(2)]) {
    expect(view?.threads[0]?.comments[0]?.pick).toEqual({ choices: [{ id: "yes", label: "Yes" }], followed: true });
    expect(view?.threads[1]?.comments[0]?.pick).toMatchObject({ followed: true, stands: true });
  }
  await act(async () => hold.read.resolve());
});

test.each(["dismissed", "same choice"])("a %s replacement keeps the decision without another Follow", async (state) => {
  openAsk(1280, "", (fixture) => {
    onlyStart(fixture);
    fixture.send(1, [fixture.postPick("start", "Bee").id]);
    fixture.postPick("start", "Bee", [state === "dismissed" ? "no" : "yes"]);
    const replacement = fixture.threads.at(-1);
    if (replacement && state === "dismissed") replacement.state = "resolved";
  });
  fireEvent.click(await screen.findByRole("button", { name: "Reasons" }));
  expect(screen.getByText("You followed this")).toBeTruthy();
  if (state === "dismissed") {
    expect(document.body.textContent).not.toContain("recommends");
    expect(screen.queryByRole("button", { name: /Take Bee/ })).toBeNull();
  }
  fireEvent.click(askButton("Later"));
  const summary = await screen.findByRole("region", { name: "Question summary" });
  expect(summary.textContent).toContain("You followed Yes");
  expect(summary.textContent).not.toMatch(/Agents now pick|Newer picks differ/);
  expect(screen.queryByRole("radio", { name: "Follow" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Follow agent picks" })).toBeNull();
});

test("clearing a contributor leaves their older decision in the tally without calling it newer", async () => {
  openAsk(1280, "", (fixture) => {
    onlyStart(fixture);
    fixture.send(1, [fixture.postPick("start", "Bee", ["yes"], "Warm soil.").id]);
    fixture.postPick("start", "Bee", ["no"]);
    const replacement = fixture.threads.at(-1);
    if (replacement) replacement.state = "resolved";
    fixture.send(1, [fixture.postPick("start", "Pine", ["no"], "Frost tonight.").id]);
    fixture.threads.splice(1, 1);
  });
  fireEvent.click(await screen.findByRole("button", { name: "Reasons" }));
  expect(document.body.textContent).toContain("Picks differ: 1 Yes, 1 No");
  expect(screen.getByText("You followed this earlier").closest("li")?.textContent).toContain("Warm soil.");
  expect(screen.getByText("You followed this").closest("li")?.textContent).toContain("Frost tonight.");
  fireEvent.click(askButton("Later"));
  const summary = await screen.findByRole("region", { name: "Question summary" });
  expect(summary.textContent).toContain("You followed No");
  expect(summary.textContent).not.toMatch(/You followed Yes|Agents now pick|Newer picks differ/);
  expect(screen.queryByRole("radio", { name: "Follow" })).toBeNull();
});

test.each([
  ["disagreement", "no", "Picks differ: 1 Yes, 1 No", "Picks differ"],
  ["agreement", "yes", "2 of 2 recommend Yes", "Agents pick Yes"],
  ["one pick", undefined, "1 of 1 recommends Yes", "Agents pick Yes"],
] as const)("after a later answer the summary matches the tally with %s", async (_case, later, tally, text) => {
  newest = 2;
  openAsk(1280, "?rev=2", (fixture) => {
    onlyStart(fixture);
    fixture.send(1, [fixture.postPick("start", "Bee").id]);
    const answer = questionThread("start");
    for (const comment of answer.comments) comment.answer = { choices: [{ id: "no", label: "No" }] };
    fixture.threads.push(answer);
    fixture.send(1);
    for (const question of fixture.set.questions) question.open = true;
    if (later) fixture.postPick("start", "Pine", [later]);
  });
  const card = await screen.findByRole("region", { name: "Question 1 of 1" });
  expect(card.textContent).toContain(tally);
  fireEvent.click(askButton("Later"));
  const summary = await screen.findByRole("region", { name: "Question summary" });
  expect(summary.textContent).toContain(text);
  expect(summary.textContent).not.toContain("You followed");
  expect(screen.queryByRole("radio", { name: "Follow" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Follow agent picks" })).toBeNull();
});

test.each([1280, 390])("keyboard Follow sends exactly the selected ids with an answer at %i px", async (size) => {
  let selected = "";
  const { writes } = openAsk(size, "", ({ set, threads, postPick }) => {
    set.questions = set.questions.slice(0, 3);
    threads.push(questionThread("start"));
    postPick("start", "Pine", ["no"]);
    selected = postPick("first", "Bee", ["seed"]).id;
    postPick("both", "Bee", ["soil"]);
  });
  fireEvent.click(await screen.findByRole("button", { name: "Next" }));
  await screen.findByText("What comes first?");
  fireEvent.click(askButton("Later"));
  await screen.findByText("What goes in the tray?");
  fireEvent.click(askButton("Later"));
  const summary = await screen.findByRole("region", { name: "Question summary" });
  const [first, second] = within(summary).getAllByRole("radio", { name: "Leave open" });
  if (!first || !second) throw new Error("Missing choices");
  expect(first.tabIndex).toBe(0);
  first.focus();
  fireEvent.keyDown(first, { key: "ArrowRight" });
  expect(document.activeElement?.textContent).toBe("Follow");
  expect(second.getAttribute("aria-checked")).toBe("true");
  const label = "Send 1 answer, follow picks on 1 question";
  if (size === 390) {
    fireEvent.click(askButton("Open comments"));
    fireEvent.click(await screen.findByRole("button", { name: "Send" }));
    fireEvent.click(await screen.findByRole("button", { name: `${label} on revision 1` }));
  } else {
    expect(within(summary).queryByRole("button", { name: /Send/ })).toBeNull();
    fireEvent.click(askButton(label));
  }
  await sentToast();
  expect(writes[0]?.payload).toMatchObject({ revision: 1, kind: "go", followPicks: [selected] });
});

test("choosing Follow on a review blocks the Approve button and shortcut until Leave open", async () => {
  const { writes } = openAsk(
    1280,
    "?tab=comments",
    (fixture) => {
      onlyStart(fixture);
      fixture.postPick("start", "Bee");
    },
    "review",
  );
  fireEvent.click(await screen.findByRole("button", { name: "View question" }));
  fireEvent.click(await screen.findByRole("button", { name: "Later" }));
  const follow = await screen.findByRole("radio", { name: "Follow" });
  fireEvent.click(follow);
  fireEvent.click(screen.getByRole("tab", { name: /^Comments/ }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const approve = askButton("Approve revision 1");
  expect(approve.disabled).toBe(true);
  expect(approve.hasAttribute("aria-keyshortcuts")).toBe(false);
  expect(document.getElementById(approve.getAttribute("aria-describedby") ?? "")?.textContent).toBe(
    "Send the picks you follow first, or leave them open.",
  );
  expect(fireEvent.keyDown(document.body, { key: "A", shiftKey: true })).toBe(true);
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(writes).toEqual([]);
  fireEvent.click(await screen.findByRole("button", { name: "View question" }));
  fireEvent.click(await screen.findByRole("button", { name: "Later" }));
  fireEvent.click(await screen.findByRole("radio", { name: "Leave open" }));
  fireEvent.click(screen.getByRole("tab", { name: /^Comments/ }));
  await waitFor(() => expect(approve.disabled).toBe(false));
});

test("a replacement pick resets Follow even with the same choices, and picks_changed reloads the offer", async () => {
  const { postPick } = openAsk(1280, "", (fixture) => {
    onlyStart(fixture);
    fixture.postPick("start", "Bee");
  });
  fireEvent.click(await screen.findByRole("button", { name: "Later" }));
  fireEvent.click(await screen.findByRole("button", { name: "Follow agent picks" }));
  expect(askButton("Send and follow picks on 1 question").disabled).toBe(false);
  postPick("start", "Bee");
  await act(refreshAsk);
  await waitFor(() =>
    expect(screen.getByRole("radio", { name: "Leave open" }).getAttribute("aria-checked")).toBe("true"),
  );
  fireEvent.click(askButton("Follow agent picks"));
  postPick("start", "Finch", ["no"]);
  const message = "The picks changed. Check them and try again.";
  fetchMock.mockResolvedValueOnce(Response.json({ error: { code: "invalid_state", message } }, { status: 409 }));
  fireEvent.click(askButton("Send and follow picks on 1 question"));
  await screen.findByText(message);
  await screen.findByText("Picks differ");
  expect(screen.queryByRole("button", { name: "Follow agent picks" })).toBeNull();
  fireEvent.click(askButton(/Start planting/));
  await screen.findByText("Start planting?");
  expect(document.body.textContent).toContain("Picks differ: 1 Yes, 1 No");
});

test.each(["older", "read-only"])("%s reviews show recommendations without Take or Follow", async (state) => {
  newest = state === "older" ? 2 : 1;
  const fixture = askFixture();
  onlyStart(fixture);
  fixture.postPick("start", "Bee");
  review = { ...item, kind: "ask", unsentCount: 0 };
  openingRevision({ ...fixture.view(1), writeup: { sections: [] } });
  const history = createMemoryHistory({ initialEntries: [`/r/${id}?rev=1`] });
  render(
    <ReadOnlyReview value={state === "read-only"}>
      <App queryClient={client} history={history} />
    </ReadOnlyReview>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Reasons" }));
  expect(screen.getByText("Good for planting.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Take Bee/ })).toBeNull();
  fireEvent.click(askButton("Later"));
  const summary = await screen.findByRole("region", { name: "Question summary" });
  expect(summary.textContent).toContain("Agents pick Yes");
  expect(screen.queryByRole("radio", { name: "Follow" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Follow agent picks" })).toBeNull();
});

test.each(["standing", "overridden"])("a %s pick in Comments stays frozen with View question", async (state) => {
  const { writes } = openAsk(1280, "?tab=comments", ({ postPick, send, threads }) => {
    send(1, [postPick("water", "Bee").id]);
    if (state === "overridden") {
      threads.push(questionThread("water"));
      send(1);
    }
  });
  const group = within(await screen.findByRole("region", { name: "Questions" }));
  const link = group.getByRole("button", { name: "View question" });
  expect(group.getByText(state === "standing" ? "You followed this" : "You followed this earlier")).toBeTruthy();
  expect(screen.queryByRole("button", { name: state === "standing" ? /Dismiss|Resolve/ : "Dismiss" })).toBeNull();
  link.focus();
  expect(fireEvent.keyDown(link, { key: "r" })).toBe(true);
  expect(writes).toEqual([]);
  fireEvent.click(link);
  await askCard(5);
});

test("Delete all appears only for contributors who have more than followed picks", async () => {
  openAsk(1280, "?tab=comments", ({ postPick, send, threads }) => {
    send(1, [postPick("water", "Bee").id, postPick("water", "Pine").id]);
    threads.push(questionThread("water"));
    send(1);
    postPick("start", "Pine");
  });
  fireEvent.click(await screen.findByText("3 from 2 contributors", { selector: "summary" }));
  expect(screen.getAllByRole("button", { name: "Hide" })).toHaveLength(2);
  expect(askButton("Delete all…").closest("li")?.textContent).toContain("Pine");
});

test("a pick in Comments links to its card and offers Dismiss and Restore without Adopt or Reply", async () => {
  const { threads } = openAsk(1280, "?tab=comments", ({ postPick }) => {
    postPick("water", "Bee", ["no"], "Check the soil.");
  });
  const group = within(await screen.findByRole("region", { name: "Questions" }));
  expect(group.getByText("Check the soil.")).toBeTruthy();
  expect(group.getByText("No")).toBeTruthy();
  expect(group.queryByRole("button", { name: /Adopt|Reply/ })).toBeNull();
  expect(group.queryByRole("textbox")).toBeNull();
  const pick = threads[0];
  if (!pick) throw new Error("Missing pick");
  fetchMock.mockImplementationOnce(async () => {
    pick.state = "resolved";
    return new Response(null, { status: 204 });
  });
  fireEvent.click(group.getByRole("button", { name: "Dismiss" }));
  fireEvent.click(await screen.findByText("Dismissed (1)"));
  fetchMock.mockImplementationOnce(async () => {
    pick.state = "open";
    return new Response(null, { status: 204 });
  });
  fireEvent.click(askButton("Restore"));
  await screen.findByRole("button", { name: "Dismiss" });
  fireEvent.click(askButton("View question"));
  await askCard(5);
});

test("a second opinion on a review with questions requests the pick scope", async () => {
  const settings = pendingLinkSettings();
  const pending = mockGrants();
  openingRevision({ questionSet: askFixture().set, writeupEmpty: false });
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
  mount(`/r/${id}`);
  settings.resolve(settingsWithPublicOrigin("https://team.example"));
  await screen.findByRole("tab", { name: "Writeup" });
  const menu = await openItemMenu();
  const issue = menu.getByRole("menuitem", { name: issueLabel });
  await waitFor(() => expect(issue.getAttribute("aria-disabled")).not.toBe("true"));
  fireEvent.click(issue);
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith(
      grantPath,
      expect.objectContaining({ method: "POST", body: JSON.stringify({ scopes: ["comment", "pick"] }) }),
    ),
  );
  pending.resolve(
    Response.json({ grant: { ...grant, scopes: ["comment", "pick"] }, code: opinionCode }, { status: 201 }),
  );
  await screen.findByText(/command copied/i);
});

test("the full-screen phone Ask opens the resume command from Sent after approval", async () => {
  width = 390;
  review = { ...item, kind: "ask", state: "approved", unsentCount: 0 };
  openingRevision({ questionSet: askFixture().set, writeup: { sections: [] } });
  mount(`/r/${id}`);
  await askCard(1);
  expect(screen.getByRole("link", { name: "Close questions" })).toBeTruthy();
  act(() => openHandoffNotice(id, { waited: false, pickedUpAt: null, newestRevision: 1 }));
  const toast = within((await sentToast()).closest('[role="status"]') as HTMLElement);
  fireEvent.click(toast.getByRole("button", { name: "How to resume" }));
  const dialog = screen.getByRole("alertdialog", { name: "How to resume" });
  expect(within(dialog).getByText(`/recense:recense-feedback ${id}`)).toBeTruthy();
});

test("phone Ask fills the page, saves all four answer types and sends directly from its summary", async () => {
  saveDraft(instructionKey(id), "Only from Send feedback");
  const { writes } = openAsk(390);
  await askCard(1);
  expect(screen.queryByRole("button", { name: "More" })).toBeNull();
  expect(screen.queryByRole("navigation", { name: "Review tabs" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Send and approve" })).toBeNull();
  expect(screen.getByRole("link", { name: "Close questions" }).getAttribute("href")).toBe("/");
  expect(screen.getByRole("progressbar").getAttribute("max")).toBe("5");
  fireEvent.click(askButton("Yes"));
  await askCard(2);
  fireEvent.click(askButton("Back"));
  await askCard(1);
  expect(askButton("Yes").getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(askButton("Next"));
  await askCard(2);
  fireEvent.click(askButton(/Seed/));
  await askCard(3);
  fireEvent.click(askButton("Soil"));
  await waitFor(() => expect(askButton("Next").disabled).toBe(false));
  fireEvent.click(askButton("Next"));
  const sheet = await screen.findByRole("dialog", { name: "Note" });
  fireEvent.change(within(sheet).getByRole("textbox"), { target: { value: "After rain" } });
  fireEvent.click(askButton("Save note"));
  await screen.findByRole("button", { name: "Edit note" });
  expect(writes.at(-1)?.payload).toMatchObject({ answer: { choices: [] }, revision: 1, body: "After rain" });
  fireEvent.click(askButton("Next"));
  await askCard(5);
  fireEvent.click(askButton("Later"));
  await screen.findByRole("heading", { name: "4 answered · 1 for later" });
  expect(writes).toHaveLength(4);
  fireEvent.click(askButton(/Water now.*Later/));
  await askCard(5);
  fireEvent.click(askButton("Later"));
  fireEvent.click(await screen.findByRole("button", { name: "Send 4 answers" }));
  await sentToast();
  expect(writes.at(-1)).toEqual({
    path: `/api/v1/reviews/${id}/sends`,
    method: "POST",
    payload: { revision: 1, kind: "go" },
  });
  expect(localStorage.getItem(instructionKey(id))).toBe("Only from Send feedback");
  fireEvent.click(askButton("How to resume"));
  const dialog = screen.getByRole("alertdialog", { name: "How to resume" });
  expect(within(dialog).getByText(`/recense:recense-feedback ${id}`)).toBeTruthy();
  review = { ...review, pickedUpAt: "2026-03-05T12:00:00.000Z", pendingSend: false };
  await act(async () => client.invalidateQueries({ queryKey: ["review", id] }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
});

test.each([
  { x: 200, y: 0, word: "Yes", choice: "yes", reduce: false },
  { x: -200, y: 0, word: "No", choice: "no", reduce: false },
  { x: 0, y: -250, word: "Later", choice: null, reduce: false },
  { x: 200, y: 0, word: "Yes", choice: "yes", reduce: true },
])("phone touch swipe $word (reduced motion $reduce)", async ({ x, y, word, choice, reduce }) => {
  reducedMotion = reduce;
  const { writes } = openAsk(390);
  const card = await askCard(1);
  vi.spyOn(card, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 390, 700));
  const touch = { pointerId: 1, pointerType: "touch", isPrimary: true };
  fireEvent.pointerDown(card, { ...touch, clientX: 200, clientY: 300 });
  fireEvent.pointerMove(card, { ...touch, clientX: 200 + x, clientY: 300 + y });
  expect(card.querySelector(".em-question-word")?.textContent).toBe(word);
  expect(!!card.style.transform).toBe(!reduce);
  fireEvent.pointerUp(card, { ...touch, clientX: 200 + x, clientY: 300 + y });
  await askCard(2);
  if (reduce) expect(card.style.transform).toBe("");
  if (choice) expect(writes[0]?.payload.answer.choices).toEqual([choice]);
  else expect(writes).toHaveLength(0);
});

test("desktop question keys stay in the reading pane and the note saves the latest choices", async () => {
  const { writes } = openAsk(1280, "?tab=writeup");
  const card = await askCard(1);
  expect(screen.getByTestId("reading-pane").contains(card)).toBe(true);
  expect(document.activeElement).toBe(card);
  fireEvent.keyDown(card, { key: "ArrowLeft" });
  fireEvent.keyDown(await askCard(2), { key: "Backspace" });
  fireEvent.keyDown(await askCard(1), { key: "ArrowRight" });
  const one = await askCard(2);
  fireEvent.keyDown(one, { key: "n" });
  const note = await screen.findByRole("textbox", { name: "Note" });
  fireEvent.change(note, { target: { value: "Plant first" } });
  one.focus();
  fireEvent.keyDown(one, { key: "2" });
  await waitFor(() => expect(askButton("Soil").getAttribute("aria-pressed")).toBe("true"));
  expect(writes.at(-1)).toMatchObject({
    method: "POST",
    payload: { revision: 1, body: "", answer: { choices: ["soil"] } },
  });
  expect(screen.getByDisplayValue("Plant first")).toBe(note);
  await waitFor(() => expect(askButton("Save note").disabled).toBe(false));
  fireEvent.click(askButton("Save note"));
  await screen.findByRole("button", { name: "Edit note" });
  expect(writes.at(-1)).toMatchObject({
    method: "PATCH",
    payload: { revision: 1, body: "Plant first", answer: { choices: ["soil"] } },
  });
  fireEvent.click(askButton("Next"));
  await askCard(3);
  expect(screen.getByRole("tab", { name: "Questions" }).getAttribute("aria-selected")).toBe("true");
  const many = await askCard(3);
  fireEvent.keyDown(many, { key: "1" });
  await waitFor(() => expect(askButton("Next").disabled).toBe(false));
  expect(askButton(/Seed/).getAttribute("aria-pressed")).toBe("true");
  fireEvent.keyDown(many, { key: "ArrowUp" });
  await askCard(4);
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Note" }));
  fireEvent.click(askButton("Cancel"));
  fireEvent.keyDown(await askCard(4), { key: "Enter" });
  await askCard(5);
  const yes = askButton("Yes");
  yes.focus();
  // Happy DOM needs the native button activation after an uncancelled Enter.
  expect(fireEvent.keyDown(yes, { key: "Enter" })).toBe(true);
  fireEvent.click(yes);
  await screen.findByRole("heading", { name: "4 answered · 1 for later" });
  expect(writes.at(-1)?.payload.answer.choices).toEqual(["yes"]);
  expect(
    within(screen.getByRole("region", { name: "Question summary" })).queryByRole("button", { name: /Send/ }),
  ).toBeNull();
});

test("the Comments tab on a phone Ask keeps its navigation", async () => {
  openAsk(390, "?tab=comments");
  const tabs = await screen.findByRole("navigation", { name: "Review tabs" });
  expect(await within(tabs).findByRole("link", { name: "Questions" })).toBeTruthy();
  expect(screen.queryByRole("link", { name: "Close questions" })).toBeNull();
});

const askResources = [{ path: "notes.pdf", title: null, bytes: 12, pages: 1, url: `/api/v1/media/${"a".repeat(64)}` }];

test.each(["Diff", "Docs"])("a phone Ask with %s keeps the Questions and content tabs", async (label) => {
  width = 390;
  review = { ...item, kind: "ask", unsentCount: 0 };
  const content = label === "Diff" ? { files: [{ ...diffFile, topic: null }] } : { resources: askResources };
  openingRevision({ questionSet: askFixture().set, writeup: { sections: [] }, ...content });
  mount(`/r/${id}`);
  await askCard(1);
  const tabs = within(screen.getByRole("navigation", { name: "Review tabs" }));
  expect(tabs.getByRole("link", { name: "Questions" }).getAttribute("aria-current")).toBe("page");
  expect(tabs.getByRole("link", { name: label }).getAttribute("href")).toContain(`tab=${label.toLowerCase()}`);
  expect(screen.queryByRole("link", { name: "Close questions" })).toBeNull();
  expect(screen.getByRole("region", { name: "Send and approve" })).toBeTruthy();
});

test("a refused answer leaves the question in place and shows the mutation message", async () => {
  openAsk(390);
  await askCard(1);
  fetchMock.mockResolvedValueOnce(
    Response.json({ error: { code: "invalid_request", message: "Question changed since opening." } }, { status: 400 }),
  );
  fireEvent.click(askButton("Yes"));
  await screen.findByText("Question changed since opening.");
  expect(await askCard(1)).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Question 2 of 5" })).toBeNull();
});

test("an empty Ask folds sent answers, changed and removed questions, and rendered agent replies", async () => {
  openAsk(390, "", ({ set, threads }) => {
    for (const q of set.questions) q.open = false;
    for (const questionId of ["removed", "start"]) {
      const target = { kind: "question", path: set.path, questionId } as const;
      threads.push({
        id: crypto.randomUUID(),
        target,
        state: "answered",
        createdOn: 1,
        questionChanged: true,
        placement:
          questionId === "removed"
            ? { status: "unplaced", reason: "block-gone" }
            : { status: "placed", location: target },
        comments: [
          {
            id: crypto.randomUUID(),
            author: "user",
            body: "",
            sent: true,
            sentOn: 1,
            answer: { choices: [{ id: "yes", label: "Yes" }] },
          },
          {
            id: crypto.randomUUID(),
            author: "agent",
            body: "Recorded",
            outcome: "explained",
            html: "<p><strong>Recorded</strong></p>",
            sent: false,
            sentOn: null,
          },
        ],
      });
    }
  });
  await screen.findByText("No open questions.");
  const disclosure = screen.getByText("Answered (2)").closest("details");
  expect(disclosure?.open).toBe(false);
  expect(disclosure?.querySelector("summary")?.textContent).toBe("Answered (2)");
  expect(disclosure?.querySelector("h3")?.textContent).toBe("Start planting?");
  expect(screen.getByText("No longer asked")).toBeTruthy();
  expect(disclosure?.querySelectorAll("strong")).toHaveLength(2);
  expect(screen.getAllByText("Explained")).toHaveLength(2);
  expect(disclosure?.textContent).toContain("Question changed");
});

function onlyStart({ set }: ReturnType<typeof askFixture>) {
  set.questions = set.questions.filter((q) => q.id === "start");
}

test.each([false, true])(
  "a full-screen Ask reaches More with only a second opinion or no comments (opinion %s)",
  async (hasOpinion) => {
    openAsk(390, "", (fixture) => {
      onlyStart(fixture);
      if (hasOpinion)
        fixture.threads.push({
          id,
          target: { kind: "review" },
          state: "open",
          createdOn: 1,
          placement: { status: "placed", location: { kind: "review" } },
          comments: [
            {
              id,
              author: "contributor",
              contributor: { name: "Workshop", label: "Routing" },
              body: "Check this",
              sent: false,
              sentOn: null,
            },
          ],
        });
    });
    fireEvent.click(await screen.findByRole("button", { name: "Later" }));
    fireEvent.click(await screen.findByRole("button", { name: "Open comments" }));
    if (hasOpinion) {
      const byline = await screen.findByText("Workshop", { selector: "article bdi" });
      expect(byline.parentElement?.textContent).toBe("Workshop calls itself “Routing”");
    }
    const menu = await openItemMenu();
    expect(menu.getByRole("menuitem", { name: issueLabel })).toBeTruthy();
  },
);

test.each(["card", "summary"])(
  "both unsent answers show and the earlier one can be deleted from the %s",
  async (surface) => {
    const thread = questionThread("start");
    const earlierId = crypto.randomUUID();
    const newestId = crypto.randomUUID();
    const note = '<img src=x onerror="alert(1)">';
    const label = "<script>alert(2)</script>";
    thread.comments = [
      {
        id: earlierId,
        author: "user",
        sent: false,
        sentOn: null,
        body: note,
        answer: { choices: [{ id: "no", label: "No" }], dropped: [{ id: "old", label }] },
      },
      {
        id: newestId,
        author: "user",
        sent: false,
        sentOn: null,
        body: "Plant today",
        answer: { choices: [{ id: "yes", label: "Yes" }] },
      },
    ];
    const { writes } = openAsk(390, "", (fixture) => {
      onlyStart(fixture);
      for (const q of fixture.set.questions) q.open = false;
      fixture.threads.push(thread);
    });
    const checkEarlier = (container: HTMLElement) => {
      expect(container.textContent).toContain(`No · Set aside: ${label} · Note: ${note}`);
      expect(container.querySelector("script, img, [onerror]")).toBeNull();
      expect(within(container).getByText("Also unsent: 1 earlier answer")).toBeTruthy();
      return within(container).getByRole("button", { name: "Delete" });
    };
    const card = await screen.findByRole("region", { name: "Question 1 of 1" });
    expect(askButton("Yes").getAttribute("aria-pressed")).toBe("true");
    expect(within(card).getByText("Plant today")).toBeTruthy();
    if (surface === "card") checkEarlier(card);
    fireEvent.click(askButton("Next"));
    const summary = await screen.findByRole("region", { name: "Question summary" });
    expect(within(summary).getByText("1 answered · 0 for later")).toBeTruthy();
    const row = within(summary).getByRole("listitem");
    expect(row.textContent).toContain("Yes · Note: Plant today");
    const remove = checkEarlier(row);
    expect(askButton("Send 2 answers").disabled).toBe(false);
    if (surface === "card") {
      fireEvent.click(askButton(/Start planting/));
      fireEvent.click(checkEarlier(await screen.findByRole("region", { name: "Question 1 of 1" })));
    } else fireEvent.click(remove);
    const dialog = await screen.findByRole("alertdialog", { name: "Delete this answer?" });
    const restore = surface === "summary" ? failAskRefresh() : undefined;
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    if (restore) {
      expect(askButton("Send 2 answers").disabled).toBe(true);
      restore();
      fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    }
    if (surface === "card") fireEvent.click(askButton("Next"));
    await screen.findByRole("button", { name: "Send 1 answer" });
    expect(writes).toMatchObject([{ method: "DELETE", path: `/api/v1/comments/${earlierId}` }]);
    expect(cachedAsk()?.threads[0]?.comments).toMatchObject([{ id: newestId, body: "Plant today" }]);
    expect(screen.queryByText(/Also unsent/)).toBeNull();
    expect(screen.getByText("1 answered · 0 for later")).toBeTruthy();
    expect(askButton(/Start planting/).textContent).toContain("Yes · Note: Plant today");
    await waitFor(() => expect(askButton("Send 1 answer").disabled).toBe(false));
  },
);

test("cancelling Delete keeps both earlier answers and a pick edits only the newest", async () => {
  const thread = questionThread("start");
  thread.comments = ["First", "Second", "Newest"].map((body) => ({
    id: crypto.randomUUID(),
    author: "user",
    sent: false,
    sentOn: null,
    body,
    answer: { choices: [{ id: "yes", label: "Yes" }] },
  }));
  const newestId = thread.comments.at(-1)?.id;
  const { writes } = openAsk(1280, "", (fixture) => {
    onlyStart(fixture);
    fixture.threads.push(thread);
  });
  const card = await screen.findByRole("region", { name: "Question 1 of 1" });
  expect(within(card).getByText("Also unsent: 2 earlier answers")).toBeTruthy();
  const remove = within(card).getByRole("button", { name: "Delete", description: /Second/ });
  remove.focus();
  fireEvent.click(remove);
  const dialog = await screen.findByRole("alertdialog", { name: "Delete this answer?" });
  expect(dialog.textContent).toContain("Yes · Note: Second");
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(document.activeElement === remove).toBe(true));
  fireEvent.click(askButton("No"));
  const summary = await screen.findByRole("region", { name: "Question summary" });
  expect(writes).toMatchObject([
    { method: "PATCH", path: `/api/v1/comments/${newestId}`, payload: { body: "Newest", answer: { choices: ["no"] } } },
  ]);
  expect(summary.textContent).toContain("Yes · Note: First");
  expect(summary.textContent).toContain("Yes · Note: Second");
  expect(summary.textContent).toContain("No · Note: Newest");
  expect(askButton("Send 3 answers").disabled).toBe(false);
});

test("an instruction alone never enables the phone summary Send", async () => {
  saveDraft(instructionKey(id), "For the Send sheet");
  const { writes } = openAsk(390, "", onlyStart);
  fireEvent.click(await screen.findByRole("button", { name: "Later" }));
  const send = await screen.findByRole<HTMLButtonElement>("button", { name: "Send answers" });
  expect(send.disabled).toBe(true);
  expect(document.getElementById(send.getAttribute("aria-describedby") ?? "")?.textContent?.trim()).toBe(
    "Answer a question first.",
  );
  fireEvent.click(send);
  expect(writes).toEqual([]);
});

function reviewComment(): ThreadView {
  const target = { kind: "review" } as const;
  return {
    id: crypto.randomUUID(),
    target,
    createdOn: 1,
    placement: { status: "placed", location: target },
    state: "open",
    comments: [{ id: crypto.randomUUID(), author: "user", body: "Check again", sent: false, sentOn: null }],
  };
}

test("the summary names both review comments and answers in the Send count", async () => {
  openAsk(390, "", (fixture) => {
    onlyStart(fixture);
    fixture.threads.push(questionThread("start"), reviewComment());
  });
  fireEvent.click(await screen.findByRole("button", { name: "Next" }));
  expect((await screen.findByRole<HTMLButtonElement>("button", { name: "Send 1 comment and 1 answer" })).disabled).toBe(
    false,
  );
});

test("the summary marks changed questions and counts read-only removed drafts after the deck", async () => {
  openAsk(390, "", (fixture) => {
    onlyStart(fixture);
    const removed = questionThread("former");
    removed.placement = { status: "unplaced", reason: "block-gone" };
    fixture.threads.push({ ...questionThread("start"), questionChanged: true }, removed);
  });
  fireEvent.click(await screen.findByRole("button", { name: "Next" }));
  const summary = within(await screen.findByRole("region", { name: "Question summary" }));
  expect(summary.getByRole("heading", { name: "2 answered · 0 for later" })).toBeTruthy();
  const rows = summary.getAllByRole("listitem");
  expect(rows[0]?.textContent).toContain("Question changed");
  expect(rows[1]?.querySelector("button")).toBeNull();
  expect(rows[1]?.textContent).toContain("former");
  expect(rows[1]?.textContent).toContain("No longer asked");
  expect(rows[1]?.textContent).toContain("Yes");
  expect(askButton("Send 2 answers").disabled).toBe(false);
});

test("the summary shows a removed draft even when there are no cards", async () => {
  openAsk(390, "", ({ set, threads }) => {
    for (const q of set.questions) q.open = false;
    threads.push(questionThread("retired"));
  });
  await screen.findByText("No longer asked");
  expect(askButton("Send 1 answer").disabled).toBe(false);
});

test("Show in a blocked summary opens the first unsaved question note in deck order", async () => {
  openAsk(390, "", ({ set, threads }) => {
    set.questions = set.questions.slice(0, 2);
    const first = questionThread("start");
    threads.push(first);
    saveDraft(draftKey(id, { kind: "question", path: set.path, questionId: "first" }), "Second");
    saveDraft(draftKey(id, first.target), "First");
  });
  fireEvent.click(await screen.findByRole("button", { name: "Next" }));
  fireEvent.click(await screen.findByRole("button", { name: "Later" }));
  await screen.findByRole("region", { name: "Question summary" });
  expect(askButton("Send 1 answer").disabled).toBe(true);
  const reason = screen.getByText(/2 unsaved comments: save or discard them first/);
  expect(reason.textContent).toContain("Start planting?");
  fireEvent.click(askButton("Show"));
  const note = within(await screen.findByRole("dialog", { name: "Note" }));
  expect(note.getByRole<HTMLTextAreaElement>("textbox").value).toBe("First");
});

test("Show for a review draft opens Comments and focuses Unsaved comments", async () => {
  saveDraft(draftKey(id, { kind: "review" }), "Unfinished");
  openAsk(390, "", onlyStart);
  fireEvent.click(await screen.findByRole("button", { name: "Later" }));
  fireEvent.click(await screen.findByRole("button", { name: "Show" }));
  const drafts = within(await screen.findByRole("region", { name: "Unsaved comments" }));
  await waitFor(() => expect(document.activeElement).toBe(drafts.getByRole("heading", { name: /Unsaved comments/ })));
  expect(drafts.getByText("Unfinished")).toBeTruthy();
});

test("the phone revision banner stays above the card and the disabled summary and switches on Show", async () => {
  newest = 2;
  const { history } = openAsk(390, "?rev=1", (fixture) => {
    onlyStart(fixture);
    fixture.threads.push(questionThread("start"));
  });
  await screen.findByText("Revision 2 is ready.");
  fireEvent.click(await screen.findByRole("button", { name: "Next" }));
  const send = await screen.findByRole<HTMLButtonElement>("button", { name: "Send 1 answer" });
  expect(send.disabled).toBe(true);
  const reason = document.getElementById(send.getAttribute("aria-describedby") ?? "");
  expect(reason?.textContent).toBe("Revision 2 is newer. Switch to it to send or approve.");
  const show = askButton("Show");
  expect(reason?.closest('[role="status"]')?.contains(show)).toBe(true);
  fireEvent.click(show);
  await waitFor(() => expect(history.location.search).toContain("rev=2"));
  fireEvent.click(await screen.findByRole("button", { name: "Next" }));
  await waitFor(() => expect(askButton("Send 1 answer").disabled).toBe(false));
});

test.each([
  { from: "ask", to: "publish" },
  { from: "ask", to: "review" },
  { from: "ask", to: "ask" },
  { from: "publish", to: "ask" },
] as const)("Show keeps the current question from $from to $to", async ({ from, to }) => {
  newest = 2;
  review = { ...item, kind: to, unsentCount: 0, openQuestions: 5 };
  const questionSet = askFixture().set;
  const ask = { questionSet, writeup: { sections: [] } };
  const pub = { ...ask, docs: revision.docs, files: [planDoc()] };
  const views = { ask, publish: pub, review: { questionSet, writeupEmpty: false } };
  openingRevision(views[to], views[from]);
  const { history } = mount(`/r/${id}?rev=1${from === "publish" ? "&tab=questions" : ""}`);
  fireEvent.click(await screen.findByRole("button", { name: "Later" }));
  await askCard(2);
  fireEvent.click(askButton("Show"));
  await screen.findByRole("button", { name: "Revision 2 of 2" });
  await screen.findByRole("tab", { name: /^Questions/ });
  expect(itemTabs().current().textContent).toContain("Questions");
  expect((await askCard(2)).textContent).toContain("What comes first?");
  expect(history.location.search).toContain("tab=questions");
});

test("Show keeps the current question in Split at tab=diff when a doc is added", async () => {
  layoutStore.update({ pane: { desktop: "split", tablet: "tabs" } });
  newest = 2;
  review = { ...item, kind: "review", unsentCount: 0, openQuestions: 5 };
  const ask = { questionSet: askFixture().set, writeup: { sections: [] }, files: revision.files };
  openingRevision({ ...ask, base: "a".repeat(40), docs: revision.docs, files: [planDoc(), ...ask.files] }, ask);
  const { history } = mount(`/r/${id}?rev=1&tab=diff`);
  fireEvent.click(await screen.findByRole("button", { name: "Later" }));
  expect(screen.getByTestId("reading-pane").contains(await askCard(2))).toBe(true);
  expect(history.location.search).toContain("tab=diff");
  fireEvent.click(askButton("Show"));
  await screen.findByRole("button", { name: "Revision 2 of 2" });
  await screen.findByRole("tab", { name: /^Docs/ });
  expect(itemTabs().current().textContent).toContain("Questions");
  expect((await askCard(2)).textContent).toContain("What comes first?");
  expect(history.location.search).toContain("tab=questions");
});

test("Show keeps Diff open on an Ask", async () => {
  newest = 2;
  review = { ...item, kind: "ask", unsentCount: 0 };
  openingRevision({ questionSet: askFixture().set, writeup: { sections: [] }, files: revision.files });
  mount(`/r/${id}?rev=1&tab=diff`);
  await screen.findByRole("tab", { name: "Diff", selected: true });
  fireEvent.click(askButton("Show"));
  await screen.findByRole("button", { name: "Revision 2 of 2" });
  await screen.findByRole("tab", { name: "Diff", selected: true });
});

test.each(["summary", "question"])(
  "a new revision restores a remembered %s only if it still applies",
  async (stoppedAt) => {
    newest = 2;
    const { history } = openAsk(390, "?rev=1", ({ set }) => {
      set.questions = set.questions.slice(0, 2);
    });
    fireEvent.click(await screen.findByRole("button", { name: "Later" }));
    await screen.findByText("What comes first?");
    if (stoppedAt === "summary") {
      fireEvent.click(askButton("Later"));
      await screen.findByRole("region", { name: "Question summary" });
      expect(loadReadingPosition(readingPositionKey(id, "questions"))?.id).toBe("questions:summary:1");
    }
    fireEvent.click(askButton("Show"));
    await waitFor(() => expect(history.location.search).toContain("rev=2"));
    await waitFor(() => expect(screen.queryByText("Revision 2 is ready.")).toBeNull());
    await screen.findByText(stoppedAt === "summary" ? "Start planting?" : "What comes first?");
    expect(loadReadingPosition(readingPositionKey(id, "questions"))?.id).toBe(
      stoppedAt === "summary" ? "question:start" : "question:first",
    );
  },
);

test.each([390, 900, 1280])("Comment on review mounts the Ask composer at %i px", async (size) => {
  openAsk(size, size === 390 ? "?tab=comments" : "");
  if (size === 390) await screen.findByRole("link", { name: "Questions" });
  else await askCard(1);
  fireEvent.keyDown(askButton(size === 390 ? "More" : "More review actions"), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Comment on review" }));
  const comment = await screen.findByRole("textbox", { name: "Comment" });
  expect(comment.closest("form")?.textContent).toContain("Whole review");
});

test("the card link opens a closed question for another answer without changing its history", async () => {
  const thread = questionThread("water", true);
  const { writes } = openAsk(1280, "?tab=comments", ({ set, threads }) => {
    for (const q of set.questions) if (q.id === "water") q.open = false;
    threads.push(thread);
  });
  fireEvent.click(await screen.findByRole("button", { name: "Answer on the card" }));
  await askCard(5);
  fireEvent.click(askButton("No"));
  await screen.findByRole("region", { name: "Question summary" });
  expect(writes[0]?.path).toBe(`/api/v1/threads/${thread.id}/comments`);
  expect(thread.comments[0]?.answer?.choices[0]?.id).toBe("yes");
});

test.each(["publish", "ask"] as const)(
  "Questions remembers a reopened sent answer across Docs until Later (%s)",
  async (kind) => {
    const fixture = askFixture();
    twoQuestions(fixture);
    for (const q of fixture.set.questions) if (q.id === "start") q.open = false;
    fixture.threads.push(questionThread("start", true));
    review = { ...item, kind, unsentCount: 0, openQuestions: 1 };
    const content = kind === "publish" ? { docs: revision.docs, files: [planDoc()] } : { resources: askResources };
    openingRevision({ ...fixture.view(1), writeup: { sections: [] }, ...content });
    mount(`/r/${id}?tab=comments`);
    fireEvent.click(await screen.findByRole("button", { name: "Answer on the card" }));
    await screen.findByRole("heading", { name: "Start planting?" });
    const visitDocs = async () => {
      fireEvent.click(itemTabs().get(/^Docs/));
      await screen.findByRole("tab", { name: /^Docs/, selected: true });
      fireEvent.click(itemTabs().get(/^Questions/));
      return screen.findByRole("region", { name: /^Question \d+ of/ });
    };
    expect(within(await visitDocs()).getByRole("heading").textContent).toBe("Start planting?");
    fireEvent.click(askButton("Later"));
    await screen.findByRole("heading", { name: "Water now?" });
    const remaining = await visitDocs();
    expect(remaining.getAttribute("aria-label")).toBe("Question 1 of 1");
    expect(within(remaining).getByRole("heading").textContent).toBe("Water now?");
  },
);

test.each(["publish", "ask"] as const)(
  "a question reopened from Comments stays on that revision (%s)",
  async (kind) => {
    newest = 2;
    openAsk(
      1280,
      "?tab=comments",
      (fixture) => {
        twoQuestions(fixture);
        const previous = structuredClone(fixture.set);
        for (const q of previous.questions) if (q.id === "start") q.open = false;
        fixture.older.set(1, previous);
        fixture.threads.push(questionThread("start", true));
        for (const q of fixture.set.questions) if (q.id === "start") q.prompt = "Start planting today?";
      },
      kind,
      kind === "ask" ? askResources : undefined,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Answer on the card" }));
    await screen.findByRole("heading", { name: "Start planting today?" });
    await chooseRevision(1);
    await screen.findByRole("button", { name: "Revision 1, 2 is newer" });
    const remaining = await screen.findByRole("region", { name: /^Question \d+ of/ });
    expect(remaining.getAttribute("aria-label")).toBe("Question 1 of 1");
    expect(within(remaining).getByRole("heading").textContent).toBe("Water now?");
    fireEvent.click(askButton("Later"));
    const answered = await screen.findByText("Answered (1)");
    expect(answered.closest("details")?.textContent).toContain("Start planting?");
  },
);

async function questionHeading() {
  const region = await screen.findByRole("region", { name: /^Question (\d+ of \d+|summary)$/ });
  return within(region).getByRole("heading", { level: 2 }).textContent;
}

async function sendCardAnswer(from: "Docs" | "Comments" | "Questions") {
  await waitFor(() => expect(askButton("Send 1 answer").disabled).toBe(false));
  if (from !== "Questions") {
    const name = new RegExp(`^${from}`);
    fireEvent.click(itemTabs().get(name));
    await screen.findByRole("tab", { name, selected: true });
  }
  fireEvent.click(askButton("Send 1 answer"));
  await sentToast();
  await waitFor(() => {
    expect(cachedAsk()?.threads[0]?.comments.at(-1)?.sent).toBe(true);
    expect(client.isFetching({ queryKey: askRevisionKey })).toBe(0);
  });
  if (from !== "Questions") fireEvent.click(itemTabs().get(/^Questions/));
}

for (const kind of ["ask", "publish"] as const) {
  const openQuestions = (prepare: (fixture: ReturnType<typeof askFixture>) => void) =>
    openAsk(1280, "?tab=questions", prepare, kind, kind === "ask" ? askResources : undefined);

  test(`Questions skips a many answer sent from Docs (${kind})`, async () => {
    openQuestions(({ set }) => {
      set.questions = set.questions.filter((q) => q.type === "many" || q.id === "water");
    });
    fireEvent.click(await screen.findByRole("button", { name: "Soil" }));
    await sendCardAnswer("Docs");
    expect(await questionHeading()).toBe("Water now?");
  });

  test(`Questions skips a text answer sent from Comments (${kind})`, async () => {
    openQuestions(({ set }) => {
      set.questions = set.questions.filter((q) => q.type === "text");
    });
    const note = await screen.findByRole("textbox", { name: "Note" });
    fireEvent.change(note, { target: { value: "After rain" } });
    fireEvent.click(askButton("Save note"));
    await sendCardAnswer("Comments");
    expect(await questionHeading()).toBe("No open questions.");
  });

  test.each(["Docs", "Questions"] as const)(
    `Questions skips a reopened answer sent from %s (${kind})`,
    async (from) => {
      openQuestions(onlyManyWithAnswer);
      await sendCardAnswer("Questions");
      fireEvent.click(itemTabs().get(/^Comments/));
      fireEvent.click(await screen.findByRole("button", { name: "Answer on the card" }));
      fireEvent.click(await screen.findByRole("button", { name: "Soil" }));
      await sendCardAnswer(from);
      expect(await questionHeading()).toBe("No open questions.");
    },
  );

  test(`Questions skips a remembered card already answered on an older revision (${kind})`, async () => {
    newest = 2;
    openQuestions((fixture) => {
      twoQuestions(fixture);
      const previous = structuredClone(fixture.set);
      for (const q of previous.questions) if (q.id === "start") q.open = false;
      fixture.older.set(1, previous);
      fixture.threads.push(questionThread("start", true));
      for (const q of fixture.set.questions) if (q.id === "start") q.prompt = "Start planting today?";
    });
    await screen.findByRole("heading", { name: "Start planting today?" });
    await chooseRevision(1);
    await screen.findByRole("button", { name: "Revision 1, 2 is newer" });
    expect(await questionHeading()).toBe("Water now?");
  });
}

test("resuming a local note for a dropped question offers only Discard in the summary", async () => {
  const key = draftKey(id, { kind: "question", path: "round.json", questionId: "removed" });
  saveDraft(key, "Keep this text until discarded");
  const { writes } = openAsk(1280, "?tab=comments");
  fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
  const status = await screen.findByText("This question is no longer asked.");
  expect(screen.getByRole("region", { name: "Question summary" }).contains(status)).toBe(true);
  expect(screen.getByText("No longer asked")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Save/ })).toBeNull();
  expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
  expect(screen.getByText("Keep this text until discarded")).toBeTruthy();
  fireEvent.click(askButton("Discard"));
  await waitFor(() => expect(status.isConnected).toBe(false));
  expect(localStorage.getItem(key)).toBeNull();
  expect(writes).toEqual([]);
});

test("the Send bar still names unsent answers after the question set is removed", async () => {
  const thread = questionThread("former");
  thread.placement = { status: "unplaced", reason: "block-gone" };
  review = { ...item, unsentCount: 1 };
  openingRevision({ writeupEmpty: false, threads: [thread] });
  mount(`/r/${id}?tab=comments`);
  await screen.findByText("Answer: Yes");
  expect(askButton("Send 1 answer").disabled).toBe(false);
});

test("Send waits for matching counts even after the question set is removed", async () => {
  const thread = questionThread("former");
  thread.placement = { status: "unplaced", reason: "block-gone" };
  review = { ...item, unsentCount: 2 };
  openingRevision({ writeupEmpty: false, threads: [thread] });
  mount(`/r/${id}?tab=comments`);
  const send = await screen.findByRole<HTMLButtonElement>("button", { name: "Send 1 answer" });
  expect(send.disabled).toBe(true);
  review = { ...review, unsentCount: 1 };
  fireEvent.click(askButton("Retry"));
  await waitFor(() => expect(askButton("Send 1 answer").disabled).toBe(false));
  expect(fetchMock.mock.calls.some(([path]) => path.endsWith("/sends"))).toBe(false);
});

test("Resume offers Discard when the whole question set is gone", async () => {
  const key = draftKey(id, { kind: "question", path: "gone.json", questionId: "water" });
  saveDraft(key, "A local note");
  openingRevision({ writeupEmpty: false });
  const { history } = mount(`/r/${id}?tab=comments`);
  fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
  const summary = within(await screen.findByRole("region", { name: "Question summary" }));
  expect(summary.getByText("No longer asked")).toBeTruthy();
  expect(summary.getByText("A local note")).toBeTruthy();
  expect(itemTabs().current()).toBe(itemTabs().get("Questions"));
  fireEvent.click(summary.getByRole("button", { name: "Discard" }));
  expect(localStorage.getItem(key)).toBeNull();
  expect(summary.getByText("No open questions.")).toBeTruthy();
  fireEvent.click(itemTabs().get("Writeup"));
  await screen.findByText("Overview");
  expect(screen.queryByRole("tab", { name: /^Questions/ })).toBeNull();
  await act(async () => history.back());
  expect(history.location.search).toContain("tab=questions");
  expect(itemTabs().current()).toBe(itemTabs().get("Writeup"));
  expect(screen.queryByRole("tab", { name: /^Questions/ })).toBeNull();
});

test("a question still present on a review resumes as an answer note", async () => {
  review = { ...item, unsentCount: 1 };
  const key = draftKey(id, { kind: "question", path: "round.json", questionId: "start" });
  saveDraft(key, "Keep this choice");
  openingRevision({ writeupEmpty: false, questionSet: askFixture().set, threads: [questionThread("start")] });
  mount(`/r/${id}?tab=comments`);
  fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
  await screen.findByRole("textbox", { name: "Note" });
  expect(screen.queryByText("This question is no longer asked.")).toBeNull();
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
  fireEvent.click(askButton("Save note"));
  await waitFor(() => expect(localStorage.getItem(key)).toBeNull());
  const patch = fetchMock.mock.calls.find(([, init]) => init?.method === "PATCH");
  expect(JSON.parse(String(patch?.[1]?.body))).toEqual({
    revision: 1,
    body: "Keep this choice",
    answer: { choices: ["yes"] },
  });
});

test("returning after Send opens the first text question's sheet immediately", async () => {
  openHandoffNotice(id, { waited: false, pickedUpAt: null, newestRevision: 1 });
  openAsk(390, "", ({ set }) => {
    set.questions = set.questions.filter((q) => q.type === "text");
  });
  await screen.findByText("When should we plant?");
  expect(document.querySelector("[data-recense-toast]")?.textContent).toBe("");
  const note = await screen.findByRole("dialog", { name: "Note" });
  expect(within(note).getByRole("textbox")).toBeTruthy();
});

test("a second finger cancels the phone drag even past the answer threshold", async () => {
  const { writes } = openAsk(390);
  const card = await askCard(1);
  const touch = { pointerType: "touch", pointerId: 1, clientY: 100, isPrimary: true };
  fireEvent.pointerDown(card, { ...touch, clientX: 10 });
  fireEvent.pointerMove(card, { ...touch, clientX: 240 });
  expect(card.style.transform).toContain("translateX");
  fireEvent.pointerDown(card, { ...touch, pointerId: 2, clientX: 30 });
  expect(card.style.transform).toBe("");
  expect(card.querySelector<HTMLElement>(".em-question-word")?.style.opacity).toBe("0");
  fireEvent.pointerUp(card, { ...touch, clientX: 250 });
  fireEvent.pointerUp(card, { ...touch, pointerId: 2, clientX: 250 });
  await act(async () => {});
  expect(writes).toEqual([]);
  expect(await askCard(1)).toBe(card);
});

test("phone swipes preserve zoom and remeasure native scrolling as the note grows", async () => {
  const resize = stubResizeObserver();
  openAsk(390);
  const card = await askCard(1);
  const scroller = card.querySelector<HTMLElement>(".em-question-scroll");
  const content = scroller?.firstElementChild;
  if (!scroller || !content) throw new Error("Missing card content");
  expect(scroller.style.touchAction).toBe("pinch-zoom");
  fireEvent.click(askButton("Add a note"));
  const note = await screen.findByRole("textbox", { name: "Note" });
  fireEvent.change(note, { target: { value: "Long note" } });
  fireEvent.click(askButton("Save note"));
  await screen.findByRole("button", { name: "Edit note" });
  const saved = within(card).getByText("Long note");
  expect(content.contains(saved)).toBe(true);
  Object.defineProperties(scroller, {
    clientHeight: { value: 400, configurable: true },
    scrollHeight: { value: 600, configurable: true },
  });
  act(() => resize(content, new DOMRect(0, 0, 390, 600)));
  expect(scroller.style.touchAction).toBe("pan-y pinch-zoom");
  scroller.scrollTop = 200;
  fireEvent.scroll(scroller);
  expect(scroller.style.touchAction).toBe("pan-up pinch-zoom");
});

test("a pick advances past a closed, saved note and preserves its text", async () => {
  const { writes } = openAsk(1280);
  await askCard(1);
  fireEvent.click(askButton("Later"));
  await askCard(2);
  fireEvent.click(askButton("Add a note"));
  fireEvent.change(screen.getByRole("textbox", { name: "Note" }), { target: { value: "Use compost" } });
  fireEvent.click(askButton("Save note"));
  await screen.findByRole("button", { name: "Edit note" });
  fireEvent.click(askButton(/Seed/));
  await askCard(3);
  expect(writes.at(-1)?.payload.body).toBe("Use compost");
});

test("a pick with the note open saves only the choice and stays on the card", async () => {
  const { writes } = openAsk(1280, "", ({ set, threads }) => {
    set.questions = set.questions.filter((q) => q.type === "one");
    const thread = questionThread("first");
    for (const comment of thread.comments) {
      comment.body = "Use compost";
      comment.answer = { choices: [{ id: "seed", label: "Seed" }] };
    }
    threads.push(thread);
  });
  fireEvent.click(await screen.findByRole("button", { name: "Edit note" }));
  const note = screen.getByRole("textbox", { name: "Edit note" });
  fireEvent.change(note, { target: { value: "Unfinished" } });
  fireEvent.click(askButton("Soil"));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]?.payload).toMatchObject({ body: "Use compost", answer: { choices: ["soil"] } });
  await waitFor(() => expect(askButton("Save note").disabled).toBe(false));
  expect(screen.getByDisplayValue("Unfinished")).toBe(note);
  expect(askButton("Soil").getAttribute("aria-pressed")).toBe("true");
  expect(askButton("Send 1 answer").disabled).toBe(true);
  fireEvent.click(askButton("Save note"));
  await screen.findByRole("button", { name: "Edit note" });
  expect(writes[1]?.payload).toMatchObject({ body: "Unfinished", answer: { choices: ["soil"] } });
});

const askRevisionKey = ["revision", id, 1];
const cachedAsk = () => client.getQueryData<RevisionView>(askRevisionKey);
const refreshAsk = () => client.invalidateQueries({ queryKey: askRevisionKey });

function holdAnswerSave() {
  const write = Promise.withResolvers<void>();
  const read = Promise.withResolvers<void>();
  const fetch = fetchMock.getMockImplementation();
  const writing = vi.fn();
  const reading = vi.fn();
  fetchMock.mockImplementation(async (path, init) => {
    if (init?.method && init.method !== "GET") {
      writing();
      await write.promise;
    } else if (path.includes("/revisions/")) {
      reading();
      await read.promise;
    }
    return fetch?.(path, init) as Promise<Response>;
  });
  onTestFinished(() => {
    write.resolve();
    read.resolve();
  });
  return { write, read, writing, reading };
}

test("two quick picks, Delete and Send stay locked through a remount and the answer read", async () => {
  const thread = questionThread("start");
  const { writes } = openAsk(1280, "", ({ threads }) => threads.push(thread));
  await askCard(1);
  const hold = holdAnswerSave();
  fireEvent.click(askButton("No"));
  fireEvent.click(askButton("Yes"));
  await waitFor(() => expect(hold.writing).toHaveBeenCalledOnce());
  expect(askButton("Yes").disabled).toBe(true);
  expect(askButton("Add a note").disabled).toBe(true);
  expect(askButton("Send 1 answer").disabled).toBe(true);
  fireEvent.click(askButton("Send 1 answer"));
  fireEvent.click(screen.getByRole("tab", { name: /^Comments/ }));
  const remove = await screen.findByRole<HTMLButtonElement>("button", { name: "Delete" });
  expect(remove.disabled).toBe(true);
  fireEvent.click(remove);
  expect(screen.queryByRole("alertdialog")).toBeNull();
  await act(async () => hold.write.resolve());
  await waitFor(() => expect(hold.reading).toHaveBeenCalledOnce());
  expect(remove.disabled).toBe(true);
  fireEvent.click(screen.getByRole("tab", { name: "Questions" }));
  const card = await askCard(1);
  expect(askButton("No").disabled).toBe(true);
  fireEvent.keyDown(card, { key: "ArrowRight" });
  expect(askButton("Send 1 answer").disabled).toBe(true);
  await act(async () => hold.read.resolve());
  await waitFor(() => expect(askButton("No").disabled).toBe(false));
  expect(askButton("No").getAttribute("aria-pressed")).toBe("true");
  expect(writes).toMatchObject([{ method: "PATCH", payload: { answer: { choices: ["no"] } } }]);
  expect(screen.queryByText(/changed elsewhere/)).toBeNull();
});

function twoManyAnswers(fixture: ReturnType<typeof askFixture>) {
  onlyManyWithAnswer(fixture);
  const thread = fixture.threads[0];
  const latest = thread?.comments[0];
  if (latest) thread?.comments.unshift({ ...latest, id: crypto.randomUUID(), body: "Earlier" });
}

test("clearing the newest answer locks the card until the preceding answer is read", async () => {
  const { writes, threads } = openAsk(1280, "", twoManyAnswers);
  const newestId = threads[0]?.comments.at(-1)?.id;
  const seed = await screen.findByRole("button", { name: /Seed/ });
  const hold = holdAnswerSave();
  fireEvent.click(seed);
  await waitFor(() => expect(hold.writing).toHaveBeenCalledOnce());
  expect(askButton("Soil").disabled).toBe(true);
  await act(async () => hold.write.resolve());
  await waitFor(() => expect(hold.reading).toHaveBeenCalledOnce());
  expect(askButton("Soil").disabled).toBe(true);
  fireEvent.click(askButton("Soil"));
  await act(async () => hold.read.resolve());
  await waitFor(() => expect(askButton("Next").disabled).toBe(false));
  fireEvent.click(askButton("Next"));
  const summary = await screen.findByRole("region", { name: "Question summary" });
  expect(summary.textContent).toContain("Seed · Note: Earlier");
  expect(writes).toMatchObject([{ method: "DELETE", path: `/api/v1/comments/${newestId}` }]);
});

test("Send locks the card actions but keeps new note text before the hand-off arrives", async () => {
  const thread = questionThread("start");
  const { writes } = openAsk(1280, "", ({ threads }) => threads.push(thread));
  const card = await askCard(1);
  fireEvent.click(askButton("Add a note"));
  const note = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Note" });
  card.focus();
  const hold = holdAnswerSave();
  fireEvent.click(askButton("Send 1 answer"));
  await waitFor(() => expect(hold.writing).toHaveBeenCalledOnce());
  expect(askButton("No").disabled).toBe(true);
  fireEvent.click(askButton("No"));
  fireEvent.keyDown(card, { key: "ArrowLeft" });
  expect(note.disabled).toBe(false);
  fireEvent.change(note, { target: { value: "One more thing" } });
  expect(askButton("Save note").disabled).toBe(true);
  await act(async () => {
    hold.write.resolve();
    hold.read.resolve();
  });
  await sentToast();
  expect(writes).toMatchObject([{ path: `/api/v1/reviews/${id}/sends` }]);
  expect(localStorage.getItem(draftKey(id, thread.target))).toBe("One more thing");
});

test("each many-choice toggle saves before Next and locks Send through the read", async () => {
  const { writes } = openAsk(1280, "", onlyManyWithAnswer);
  const soil = await screen.findByRole<HTMLButtonElement>("button", { name: "Soil" });
  const hold = holdAnswerSave();
  fireEvent.click(soil);
  await waitFor(() => expect(hold.writing).toHaveBeenCalledOnce());
  expect(soil.disabled).toBe(true);
  expect(askButton("Send 1 answer").disabled).toBe(true);
  fireEvent.click(askButton(/Seed/));
  await act(async () => hold.write.resolve());
  await waitFor(() => expect(hold.reading).toHaveBeenCalledOnce());
  expect(soil.disabled).toBe(true);
  expect(askButton("Send 1 answer").disabled).toBe(true);
  await act(async () => hold.read.resolve());
  await waitFor(() => expect(soil.disabled).toBe(false));
  expect(soil.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(askButton(/Seed/));
  await waitFor(() => expect(askButton(/Seed/).getAttribute("aria-pressed")).toBe("false"));
  await waitFor(() => expect(askButton("Next").disabled).toBe(false));
  fireEvent.click(askButton("Next"));
  await screen.findByRole("region", { name: "Question summary" });
  expect(writes.map((w) => w.payload.answer.choices)).toEqual([["seed", "soil"], ["soil"]]);
});

test("a many-choice toggle sends only active picks and shows the retained set-aside choice", async () => {
  const { writes } = openAsk(1280, "", (fixture) => {
    onlyManyWithAnswer(fixture);
    const answer = fixture.threads[0]?.comments[0]?.answer;
    if (answer) answer.dropped = [{ id: "water", label: "Water" }];
  });
  fireEvent.click(await screen.findByRole("button", { name: "Soil" }));
  await waitFor(() => expect(askButton("Soil").getAttribute("aria-pressed")).toBe("true"));
  await waitFor(() => expect(askButton("Next").disabled).toBe(false));
  fireEvent.click(askButton("Next"));
  await screen.findByText("Seed, Soil · Set aside: Water");
  expect(writes.map((w) => w.payload.answer.choices)).toEqual([["seed", "soil"]]);
});

test("an emptied note blocks Send until saved or discarded", async () => {
  const { writes } = openAsk(1280, "", (fixture) => {
    onlyManyWithAnswer(fixture);
    for (const comment of fixture.threads[0]?.comments ?? []) comment.body = "After rain";
  });
  fireEvent.click(await screen.findByRole("button", { name: "Edit note" }));
  const field = screen.getByRole("textbox", { name: "Edit note" });
  fireEvent.change(field, { target: { value: "" } });
  expect(askButton("Send 1 answer").disabled).toBe(true);
  expect(screen.getByText(/1 unsaved comment: save or discard/)).toBeTruthy();
  fireEvent.click(askButton("Send 1 answer"));
  expect(writes).toEqual([]);
  fireEvent.click(askButton("Save note"));
  await screen.findByRole("button", { name: "Add a note" });
  expect(askButton("Send 1 answer").disabled).toBe(false);
  expect(writes).toMatchObject([{ method: "PATCH", payload: { body: "", answer: { choices: ["seed"] } } }]);
});

test("a focused note accepts typing during a background read", async () => {
  openAsk(1280, "", onlyManyWithAnswer);
  fireEvent.click(await screen.findByRole("button", { name: "Add a note" }));
  const field = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Note" });
  const hold = holdAnswerSave();
  const refresh = refreshAsk();
  await waitFor(() => expect(askButton("Soil").disabled).toBe(true));
  expect(field.disabled).toBe(false);
  expect(document.activeElement).toBe(field);
  fireEvent.change(field, { target: { value: "Still typing" } });
  expect(askButton("Save note").disabled).toBe(true);
  await act(async () => {
    hold.read.resolve();
    await refresh;
  });
  await waitFor(() => expect(askButton("Save note").disabled).toBe(false));
  expect(document.activeElement).toBe(field);
  expect(field.value).toBe("Still typing");
});

test("a clean open note follows a refresh and saves against the displayed answer", async () => {
  const { threads, writes } = openAsk(1280, "", onlyManyWithAnswer);
  fireEvent.click(await screen.findByRole("button", { name: "Add a note" }));
  const field = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Note" });
  for (const comment of threads[0]?.comments ?? []) comment.body = "After rain";
  await act(refreshAsk);
  await waitFor(() => expect(field.value).toBe("After rain"));
  expect(askButton("Send 1 answer").disabled).toBe(false);
  fireEvent.change(field, { target: { value: "" } });
  expect(askButton("Send 1 answer").disabled).toBe(true);
  fireEvent.click(askButton("Save note"));
  await screen.findByRole("button", { name: "Add a note" });
  expect(writes).toMatchObject([{ method: "PATCH", payload: { body: "", answer: { choices: ["seed"] } } }]);
});

test.each([false, true])(
  "Comments remounted during its own save uses the read-back answer for the next edit (retry %s)",
  async (retry) => {
    const { writes } = openAsk(1280, "?tab=comments", (fixture) => {
      onlyManyWithAnswer(fixture);
      for (const comment of fixture.threads[0]?.comments ?? []) {
        if (comment.answer) comment.answer.dropped = [{ id: "soil", label: "Soil" }];
      }
    });
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    expect(screen.getByText("Set aside: Soil")).toBeTruthy();
    const field = screen.getByRole("textbox", { name: "Edit comment" });
    fireEvent.change(field, { target: { value: "First note" } });
    const hold = holdAnswerSave();
    fireEvent.click(askButton("Save changes"));
    await waitFor(() => expect(hold.writing).toHaveBeenCalledOnce());
    fireEvent.change(field, { target: { value: "Second note" } });
    fireEvent.click(screen.getByRole("tab", { name: "Questions" }));
    await screen.findByText("What goes in the tray?");
    expect(field.isConnected).toBe(false);
    fireEvent.click(screen.getByRole("tab", { name: /^Comments/ }));
    await screen.findByDisplayValue("Second note");
    expect(askButton("Save changes").disabled).toBe(true);
    const restore = retry && failAskRefresh();
    await act(async () => hold.write.resolve());
    if (restore) {
      const bar = within(screen.getByRole("region", { name: "Send feedback" }));
      const retryButton = await bar.findByRole("button", { name: "Retry" });
      restore();
      fireEvent.click(retryButton);
    }
    await waitFor(() => expect(hold.reading).toHaveBeenCalledOnce());
    await act(async () => hold.read.resolve());
    await waitFor(() => expect(askButton("Save changes").disabled).toBe(false));
    expect(screen.queryByText("Set aside: Soil")).toBeNull();
    fireEvent.click(askButton("Save changes"));
    await screen.findByRole("button", { name: "Edit" });
    expect(writes.map((w) => w.payload.body)).toEqual(["First note", "Second note"]);
  },
);

test.each([
  { when: "during", legacy: false },
  { when: "after", legacy: false },
  { when: "after", legacy: true },
])(
  "a dirty Comments edit remounted $when a card save checks its baseline (legacy $legacy)",
  async ({ when, legacy }) => {
    const { writes } = openAsk(1280, "?tab=comments", (fixture) => {
      onlyManyWithAnswer(fixture);
      if (legacy) saveDraft(editDraftKey(id, fixture.threads[0]?.comments[0]?.id ?? ""), "Comments text");
    });
    if (!legacy) fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    const field = await screen.findByRole("textbox", { name: "Edit comment" });
    if (!legacy) fireEvent.change(field, { target: { value: "Comments text" } });
    fireEvent.click(screen.getByRole("tab", { name: "Questions" }));
    fireEvent.click(await screen.findByRole("button", { name: "Add a note" }));
    expect(field.isConnected).toBe(false);
    fireEvent.change(screen.getByRole("textbox", { name: "Note" }), { target: { value: "Card text" } });
    const hold = holdAnswerSave();
    fireEvent.click(askButton("Save note"));
    await waitFor(() => expect(hold.writing).toHaveBeenCalledOnce());
    const reopen = async () => {
      fireEvent.click(screen.getByRole("tab", { name: /^Comments/ }));
      await screen.findByDisplayValue("Comments text");
    };
    if (when === "during") await reopen();
    await act(async () => {
      hold.write.resolve();
      hold.read.resolve();
    });
    if (when !== "during") {
      await screen.findByRole("button", { name: "Edit note" });
      await reopen();
    }
    await waitFor(() => expect(askButton("Save changes").disabled).toBe(false));
    const text = legacy ? "More Comments text" : "Comments text";
    if (legacy) fireEvent.change(screen.getByDisplayValue("Comments text"), { target: { value: text } });
    fireEvent.click(askButton("Save changes"));
    await screen.findByText("This answer changed elsewhere. Check it and try again.");
    expect(screen.getByText("Current answer · Seed · Note: Card text")).toBeTruthy();
    expect(screen.getByDisplayValue(text)).toBeTruthy();
    expect(writes.map((w) => w.payload.body)).toEqual(["Card text"]);
    expect(cachedAsk()?.threads[0]?.comments[0]?.body).toBe("Card text");
    fireEvent.click(askButton("Save changes"));
    await screen.findByRole("button", { name: "Edit" });
    expect(writes.map((w) => w.payload.body)).toEqual(["Card text", text]);
  },
);

test("a clean Comments edit follows a choice change and blocks Send until closed or saved", async () => {
  const { threads, writes } = openAsk(1280, "?tab=comments", onlyManyWithAnswer);
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  expect(askButton("Send 1 answer").disabled).toBe(true);
  fireEvent.click(askButton("Cancel"));
  expect(askButton("Send 1 answer").disabled).toBe(false);
  fireEvent.click(askButton("Edit"));
  const field = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Edit comment" });
  fireEvent.change(field, { target: { value: "Temporary" } });
  fireEvent.change(field, { target: { value: "" } });
  expect(listDrafts(id)).toHaveLength(1);
  expect(askButton("Send 1 answer").disabled).toBe(true);
  for (const comment of threads[0]?.comments ?? []) {
    comment.answer = { choices: [{ id: "soil", label: "Soil" }] };
    comment.updatedAt = "2026-03-01T10:00:00.000Z";
  }
  await act(refreshAsk);
  await screen.findByText("Answer: Soil");
  expect(field.value).toBe("");
  expect(askButton("Send 1 answer").disabled).toBe(true);
  fireEvent.change(field, { target: { value: "Before rain" } });
  fireEvent.click(askButton("Save changes"));
  await screen.findByRole("button", { name: "Edit" });
  expect(writes).toMatchObject([{ method: "PATCH", payload: { body: "Before rain", answer: { choices: ["soil"] } } }]);
});

test("a card save leaves the open Comments note intact through Escape, a tab switch and a refresh", async () => {
  const { writes } = openAsk(
    1280,
    "?tab=comments",
    (fixture) => {
      onlyManyWithAnswer(fixture);
      for (const comment of fixture.threads[0]?.comments ?? []) comment.body = "Saved note";
    },
    "review",
  );
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  fireEvent.change(screen.getByDisplayValue("Saved note"), { target: { value: "Original note" } });
  fireEvent.click(askButton("Answer on the card"));
  const card = within(await screen.findByRole("region", { name: "Question 1 of 1" }));
  fireEvent.click(await card.findByRole("button", { name: "Edit note" }));
  fireEvent.change(card.getByRole("textbox", { name: "Edit note" }), { target: { value: "Card note" } });
  fireEvent.click(card.getByRole("button", { name: "Save note" }));
  await card.findByRole("button", { name: "Edit note" });
  expect(card.getByText("Card note")).toBeTruthy();
  fireEvent.click(itemTabs().get(/^Comments/));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const field = await screen.findByDisplayValue("Original note");
  fireEvent.keyDown(field, { key: "Escape" });
  expect(screen.getByText("Original note")).toBeTruthy();
  expect(askButton("Send 1 answer").disabled).toBe(true);
  fireEvent.click(askButton("Resume"));
  await screen.findByDisplayValue("Original note");
  fireEvent.click(screen.getByRole("tab", { name: "Writeup" }));
  await screen.findByText("Overview");
  await act(refreshAsk);
  expect(askButton("Send 1 answer").disabled).toBe(true);
  fireEvent.click(screen.getByRole("tab", { name: /^Comments/ }));
  await screen.findByDisplayValue("Original note");
  await waitFor(() => expect(askButton("Save changes").disabled).toBe(false));
  fireEvent.click(askButton("Save changes"));
  await screen.findByText("This answer changed elsewhere. Check it and try again.");
  expect(writes.map((w) => w.payload.body)).toEqual(["Card note"]);
  fireEvent.click(askButton("Save changes"));
  await screen.findByRole("button", { name: "Edit" });
  expect(writes.map((w) => w.payload.body)).toEqual(["Card note", "Original note"]);
});

test.each([false, true])(
  "closing Comments releases only edits matching the saved body (plain changed %s)",
  async (changed) => {
    const plain = reviewComment();
    const { threads } = openAsk(1280, "?tab=comments", (fixture) => {
      onlyManyWithAnswer(fixture);
      fixture.threads.push(plain);
    });
    for (const edit of await screen.findAllByRole("button", { name: "Edit" })) fireEvent.click(edit);
    if (changed) for (const comment of plain.comments) comment.body = "Updated elsewhere";
    for (const comment of threads[0]?.comments ?? []) comment.answer = { choices: [{ id: "soil", label: "Soil" }] };
    await act(refreshAsk);
    await screen.findByText("Answer: Soil");
    expect(screen.getByDisplayValue("Check again")).toBeTruthy();
    expect(listDrafts(id)).toHaveLength(2);
    expect(askButton("Send 1 comment and 1 answer").disabled).toBe(true);
    fireEvent.click(screen.getByRole("tab", { name: "Questions" }));
    await screen.findByText("What goes in the tray?");
    await waitFor(() => expect(listDrafts(id)).toHaveLength(changed ? 1 : 0));
    await waitFor(() => expect(askButton("Send 1 comment and 1 answer").disabled).toBe(changed));
    if (changed) {
      fireEvent.click(screen.getByRole("tab", { name: /^Comments/ }));
      await screen.findByDisplayValue("Check again");
    }
  },
);

test("Comments cannot start typing into an answer while Send freezes it", async () => {
  openAsk(1280, "?tab=comments", onlyManyWithAnswer);
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const field = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Edit comment" });
  act(() => {
    beginReviewSend(id);
  });
  try {
    expect(field.readOnly).toBe(true);
    fireEvent.change(field, { target: { value: "Too late" } });
  } finally {
    act(() => finishReviewSend(id));
  }
  expect(field.value).toBe("");
  expect(field.readOnly).toBe(false);
  fireEvent.click(askButton("Cancel"));
  expect(listDrafts(id)).toEqual([]);
});

test("a leftover clean edit of a sent answer is discarded even with Comments unmounted", async () => {
  const sent = questionThread("start", true);
  const comment = sent.comments[0];
  if (!comment) throw new Error("Missing answer");
  const key = editDraftKey(id, comment.id);
  saveDraft(key, comment.body, answerBaseline(comment));
  openAsk(1280, "", (fixture) => {
    onlyManyWithAnswer(fixture);
    fixture.threads.push(sent);
  });
  await screen.findByRole("button", { name: "Soil" });
  await waitFor(() => expect(askButton("Send 1 answer").disabled).toBe(false));
  expect(localStorage.getItem(key)).toBeNull();
  expect(listDrafts(id)).toEqual([]);
});

test.each(["sent", "deleted"])("remote %s comments keep typed edits for copying and discarding", async (action) => {
  const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  const answer = questionThread("start");
  const plain = reviewComment();
  for (const thread of [answer, plain]) {
    const original = thread.comments[0];
    if (original) thread.comments.push({ ...original, id: crypto.randomUUID() });
  }
  const { threads } = openAsk(1280, "?tab=comments", (fixture) =>
    fixture.threads.push(answer, plain, questionThread("water")),
  );
  await screen.findAllByRole("button", { name: "Edit" });
  for (const thread of [answer, plain]) {
    const card = document.getElementById(`thread-${thread.id}`);
    if (!card) throw new Error("Missing comment thread");
    const scope = within(card);
    for (const edit of scope.getAllByRole("button", { name: "Edit" })) fireEvent.click(edit);
    const [field, clean] = scope.getAllByRole("textbox", { name: "Edit comment" });
    if (!field || !clean) throw new Error("Missing comment editor");
    fireEvent.change(field, { target: { value: `Typed ${thread.target.kind}` } });
    fireEvent.change(clean, { target: { value: "Temporary" } });
    fireEvent.change(clean, { target: { value: thread.comments[1]?.body } });
  }
  expect(listDrafts(id)).toHaveLength(4);
  if (action === "deleted") threads.splice(0, 2);
  else {
    for (const thread of [answer, plain]) {
      thread.state = "sent";
      for (const comment of thread.comments) {
        comment.body = "Changed before Send";
        comment.sent = true;
        comment.sentOn = 1;
      }
    }
  }
  review = { ...review, unsentCount: 1 };
  await act(async () => {
    await Promise.all([refreshAsk(), client.invalidateQueries({ queryKey: ["review", id] })]);
  });
  await waitFor(() => expect(listDrafts(id)).toHaveLength(2));
  const drafts = within(screen.getByRole("region", { name: "Unsaved comments" }));
  for (const kind of ["question", "review"]) {
    const row = drafts.getByText(`Typed ${kind}`).closest("article");
    if (!row) throw new Error("Missing unsaved edit");
    expect(within(row).queryByRole("button", { name: "Resume" })).toBeNull();
    expect(row.textContent).toContain(`This comment was ${action}, so this edit can no longer be saved.`);
    fireEvent.click(within(row).getByRole("button", { name: "Copy text" }));
    await within(row).findByText("Text copied");
    expect(copy).toHaveBeenLastCalledWith(`Typed ${kind}`);
    expect(drafts.getByText(`Typed ${kind}`)).toBeTruthy();
    expect(askButton("Send 1 answer").disabled).toBe(true);
    fireEvent.click(within(row).getByRole("button", { name: "Discard" }));
  }
  await waitFor(() => expect(askButton("Send 1 answer").disabled).toBe(false));
  expect(listDrafts(id)).toEqual([]);
});

test.each(["sent", "deleted"])("Resume removes only a clean draft arriving after a comment was %s", async (action) => {
  const sent = questionThread("start", true);
  const comment = sent.comments[0];
  if (!comment) throw new Error("Missing answer");
  const key = editDraftKey(id, comment.id);
  openAsk(1280, "?tab=comments", (fixture) => {
    onlyManyWithAnswer(fixture);
    if (action === "sent") fixture.threads.push(sent);
  });
  await screen.findByText("Answer: Seed");
  const resume = () =>
    resumeDraft(
      { key, commentId: comment.id, target: null },
      {
        revision: cachedAsk(),
        search: {},
        readingTab: "comments",
        setResumed: vi.fn(),
        navigateReading: vi.fn(),
      },
    );
  act(() => saveDraft(key, "Legacy text"));
  act(resume);
  expect(localStorage.getItem(key)).toBe("Legacy text");
  fireEvent.click(askButton("Discard"));
  act(() => saveDraft(key, comment.body, answerBaseline(comment)));
  act(resume);
  expect(listDrafts(id)).toEqual([]);
  expect(askButton("Send 1 answer").disabled).toBe(false);
});

test("Comments shows each conflicting answer and retries against the last one shown", async () => {
  const { threads, writes } = openAsk(1280, "?tab=comments", onlyManyWithAnswer);
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const field = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Edit comment" });
  fireEvent.change(field, { target: { value: "Before rain" } });
  for (const comment of threads[0]?.comments ?? []) comment.body = "After rain";
  await act(refreshAsk);
  await waitFor(() => expect(askButton("Save changes").disabled).toBe(false));
  fireEvent.click(askButton("Save changes"));
  await screen.findByText("This answer changed elsewhere. Check it and try again.");
  expect(screen.getByText("Current answer · Seed · Note: After rain")).toBeTruthy();
  expect(field.value).toBe("Before rain");
  expect(writes).toEqual([]);
  for (const comment of threads[0]?.comments ?? []) {
    comment.answer = { choices: [{ id: "soil", label: "Soil" }], dropped: [{ id: "old", label: "Old" }] };
  }
  await act(refreshAsk);
  await screen.findByText("Answer: Soil");
  await waitFor(() => expect(askButton("Save changes").disabled).toBe(false));
  fireEvent.click(askButton("Save changes"));
  await screen.findByText("Current answer · Soil · Set aside: Old · Note: After rain");
  expect(field.value).toBe("Before rain");
  expect(writes).toEqual([]);
  fireEvent.keyDown(field, { key: "Escape" });
  fireEvent.click(askButton("Resume"));
  await screen.findByDisplayValue("Before rain");
  fireEvent.click(askButton("Save changes"));
  await screen.findByRole("button", { name: "Edit" });
  expect(writes).toMatchObject([{ method: "PATCH", payload: { body: "Before rain", answer: { choices: ["soil"] } } }]);
});

test("a server refusal shows the refreshed answer as text and lets Comments retry", async () => {
  const { threads, writes } = openAsk(1280, "?tab=comments", onlyManyWithAnswer);
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Edit comment" }), { target: { value: "Before rain" } });
  const note = "<img src=x onerror=alert(1)>";
  for (const comment of threads[0]?.comments ?? []) comment.body = note;
  fetchMock.mockResolvedValueOnce(
    Response.json({ error: { code: "invalid_state", message: "Refused." } }, { status: 409 }),
  );
  fireEvent.click(askButton("Save changes"));
  const current = await screen.findByText(`Current answer · Seed · Note: ${note}`);
  expect(current.querySelector("img")).toBeNull();
  expect(screen.getByDisplayValue("Before rain")).toBeTruthy();
  expect(writes).toEqual([]);
  await waitFor(() => expect(askButton("Save changes").disabled).toBe(false));
  fireEvent.click(askButton("Save changes"));
  await screen.findByRole("button", { name: "Edit" });
  expect(writes.map((w) => w.payload.body)).toEqual(["Before rain"]);
});

test("an empty new note never blocks Send or Approve during a read or after Cancel", async () => {
  const key = draftKey(id, { kind: "question", path: "round.json", questionId: "start" });
  saveDraft(key, "");
  saveDraft(instructionKey(id), "Plant now");
  openAsk(1280, "", onlyStart);
  fireEvent.click(await screen.findByRole("button", { name: "Add a note" }));
  expect(localStorage.getItem(key)).toBeNull();
  const field = screen.getByRole("textbox", { name: "Note" });
  const hold = holdAnswerSave();
  const refresh = refreshAsk();
  await waitFor(() => expect(askButton("Yes").disabled).toBe(true));
  fireEvent.change(field, { target: { value: "Temporary" } });
  fireEvent.change(field, { target: { value: "" } });
  expect(listDrafts(id)).toEqual([]);
  await act(async () => {
    hold.read.resolve();
    await refresh;
  });
  await waitFor(() => expect(askButton("Send").disabled).toBe(false));
  expect(askButton("Approve revision 1").disabled).toBe(false);
  fireEvent.change(field, { target: { value: "Discard this" } });
  expect(askButton("Approve revision 1").disabled).toBe(true);
  fireEvent.click(askButton("Cancel"));
  expect(localStorage.getItem(key)).toBeNull();
  expect(askButton("Send").disabled).toBe(false);
  expect(askButton("Approve revision 1").disabled).toBe(false);
});

test("note edits survive a failed save and typing through the next save and read", async () => {
  const { writes } = openAsk(1280, "", onlyManyWithAnswer);
  fireEvent.click(await screen.findByRole("button", { name: "Add a note" }));
  const field = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Note" });
  fireEvent.change(field, { target: { value: "Keep dry" } });
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
  fireEvent.click(askButton("Save note"));
  await screen.findByText("The request failed. Try again.");
  expect(field.value).toBe("Keep dry");
  const hold = holdAnswerSave();
  fireEvent.click(askButton("Save note"));
  await waitFor(() => expect(hold.writing).toHaveBeenCalledOnce());
  expect(field.disabled).toBe(false);
  expect(askButton("Save note").disabled).toBe(true);
  fireEvent.change(field, { target: { value: "" } });
  await act(async () => hold.write.resolve());
  await waitFor(() => expect(hold.reading).toHaveBeenCalledOnce());
  expect(field.value).toBe("");
  expect(field.disabled).toBe(false);
  fireEvent.change(field, { target: { value: "Keep damp" } });
  expect(askButton("Next").disabled).toBe(true);
  await act(async () => hold.read.resolve());
  await waitFor(() => expect(askButton("Save note").disabled).toBe(false));
  expect(screen.getByDisplayValue("Keep damp")).toBe(field);
  expect(askButton("Send 1 answer").disabled).toBe(true);
  fireEvent.click(askButton("Save note"));
  await screen.findByRole("button", { name: "Edit note" });
  expect(writes.map((w) => w.payload.body)).toEqual(["Keep dry", "Keep damp"]);
});

test("returning to a text question during a save waits for the saved note", async () => {
  const { writes } = openAsk(1280, "", ({ set }) => {
    set.questions = set.questions.filter((q) => q.type === "text");
  });
  const field = await screen.findByRole("textbox", { name: "Note" });
  fireEvent.change(field, { target: { value: "After rain" } });
  const hold = holdAnswerSave();
  fireEvent.click(askButton("Save note"));
  await waitFor(() => expect(hold.writing).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole("tab", { name: /^Comments/ }));
  await screen.findByRole("button", { name: "Resume" });
  fireEvent.click(screen.getByRole("tab", { name: "Questions" }));
  await screen.findByText("When should we plant?");
  expect(askButton("Add a note").disabled).toBe(true);
  await act(async () => hold.write.resolve());
  await waitFor(() => expect(hold.reading).toHaveBeenCalledOnce());
  expect(askButton("Add a note").disabled).toBe(true);
  await act(async () => hold.read.resolve());
  await screen.findByRole("button", { name: "Edit note" });
  expect(screen.getByText("After rain")).toBeTruthy();
  expect(writes).toHaveLength(1);
});

test("Next leaves an unfinished note in drafts without writing it", async () => {
  const { writes } = openAsk(1280, "", onlyManyWithAnswer);
  fireEvent.click(await screen.findByRole("button", { name: "Add a note" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Note" }), { target: { value: "Keep dry" } });
  fireEvent.click(askButton("Next"));
  await screen.findByRole("region", { name: "Question summary" });
  expect(writes).toEqual([]);
  expect(askButton("Send 1 answer").disabled).toBe(true);
});

test("an open note refuses a changed answer and keeps the local text", async () => {
  const { threads, writes } = openAsk(1280, "", onlyManyWithAnswer);
  fireEvent.click(await screen.findByRole("button", { name: "Add a note" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Note" }), { target: { value: "My text" } });
  for (const comment of threads[0]?.comments ?? []) comment.body = "Changed elsewhere";
  await act(refreshAsk);
  await waitFor(() => expect(askButton("Save note").disabled).toBe(false));
  fireEvent.click(askButton("Save note"));
  await screen.findByText("This answer changed elsewhere. Check it and try again.");
  expect(writes).toEqual([]);
  expect(screen.getByText("Changed elsewhere")).toBeTruthy();
  fireEvent.click(askButton("Edit note"));
  await screen.findByDisplayValue("My text");
});

test.each([400, 409])("a refused swipe resets the card and never retries the pick (%i)", async (status) => {
  const { threads, writes } = openAsk(390);
  const card = await askCard(1);
  if (status === 409) {
    threads.push(questionThread("start"));
    review = { ...review, unsentCount: 1 };
  }
  fetchMock.mockResolvedValueOnce(
    Response.json({ error: { code: "invalid_state", message: "Pick refused." } }, { status }),
  );
  const touch = { pointerId: 1, pointerType: "touch", isPrimary: true, clientY: 100 };
  fireEvent.pointerDown(card, { ...touch, clientX: 10 });
  fireEvent.pointerMove(card, { ...touch, clientX: 430 });
  expect(card.style.transform).toContain("translateX");
  fireEvent.pointerUp(card, { ...touch, clientX: 430 });
  await screen.findByText(status === 409 ? /changed elsewhere/ : "Pick refused.");
  expect(card.style.transform).toBe("");
  expect(card.querySelector<HTMLElement>(".em-question-word")?.style.opacity).toBe("0");
  if (status === 409) await waitFor(() => expect(askButton("Yes").getAttribute("aria-pressed")).toBe("true"));
  expect(writes).toHaveLength(0);
  expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
});

test.each([390, 1280])("Retry reads the answer once without repeating the write at %i px", async (size) => {
  const { writes } = openAsk(size, "", (fixture) => {
    onlyStart(fixture);
    fixture.threads.push(reviewComment());
  });
  const card = await screen.findByRole("region", { name: "Question 1 of 1" });
  const restore = failAskRefresh();
  fireEvent.click(askButton("Yes"));
  const retry = await within(card).findByRole("button", { name: "Retry" });
  expect(askButton("Yes").disabled).toBe(true);
  expect(askButton("Later").disabled).toBe(true);
  if (size === 1280) expect(askButton("Send").disabled).toBe(true);
  restore();
  fireEvent.click(retry);
  await waitFor(() => expect(askButton("Next").disabled).toBe(false));
  expect(askButton("Yes").getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(askButton("Next"));
  await waitFor(() => expect(askButton("Send 1 comment and 1 answer").disabled).toBe(false));
  expect(writes).toHaveLength(1);
});

test("a first read of another revision cannot restore the note from before a PATCH", async () => {
  newest = 2;
  const { writes } = openAsk(1280, "?rev=1", (fixture) => {
    onlyStart(fixture);
    fixture.threads.push(questionThread("start"));
  });
  fireEvent.click(await screen.findByRole("button", { name: "Add a note" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Note" }), { target: { value: "Keep this" } });
  const fetch = fetchMock.getMockImplementation();
  if (!fetch) throw new Error("Missing test transport");
  const held = Promise.withResolvers<void>();
  let first: AbortSignal | undefined;
  let cancelledAtWrite = false;
  fetchMock.mockImplementation(async (path, init) => {
    if (path.endsWith("/revisions/2") && !first) {
      first = init?.signal ?? undefined;
      const stale = await fetch(path, init);
      await held.promise;
      return stale;
    }
    if (init?.method === "PATCH") cancelledAtWrite = !!first?.aborted;
    return fetch(path, init);
  });
  const observer = new QueryObserver(client, revisionQuery(id, 2));
  const stop = observer.subscribe(() => {});
  try {
    await waitFor(() => expect(first?.aborted).toBe(false));
    fireEvent.click(askButton("Save note"));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(cancelledAtWrite).toBe(true);
    await screen.findByRole("button", { name: "Edit note" });
    expect(observer.getCurrentResult().data?.threads[0]?.comments[0]?.body).toBe("Keep this");
  } finally {
    held.resolve();
    stop();
  }
  await chooseRevision(2);
  await screen.findByRole("button", { name: "Revision 2 of 2" });
  await screen.findByRole("button", { name: "Edit note" });
  fireEvent.click(askButton("No"));
  await screen.findByRole("region", { name: "Question summary" });
  expect(writes[1]?.payload).toMatchObject({ revision: 2, body: "Keep this", answer: { choices: ["no"] } });
});

test.each([false, true])("a revision read started during a PATCH restarts (refused %s)", async (refused) => {
  newest = 2;
  openAsk(1280, "?rev=1", onlyManyWithAnswer);
  fireEvent.click(await screen.findByRole("button", { name: "Add a note" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Note" }), { target: { value: "New note" } });
  const fetch = fetchMock.getMockImplementation();
  if (!fetch) throw new Error("Missing test transport");
  const patch = Promise.withResolvers<void>();
  const stale = Promise.withResolvers<void>();
  const writing = vi.fn();
  const reads: AbortSignal[] = [];
  fetchMock.mockImplementation(async (path, init) => {
    if (init?.method === "PATCH") {
      writing();
      await patch.promise;
      if (refused) return new Response(null, { status: 503 });
    }
    if (path.endsWith("/revisions/2") && init?.signal) {
      reads.push(init.signal);
      if (reads.length === 1) {
        const response = await fetch(path, init);
        await stale.promise;
        return response;
      }
    }
    return fetch(path, init);
  });
  fireEvent.click(askButton("Save note"));
  await waitFor(() => expect(writing).toHaveBeenCalledOnce());
  const observer = new QueryObserver(client, revisionQuery(id, 2));
  const stop = observer.subscribe(() => {});
  try {
    await waitFor(() => expect(reads[0]?.aborted).toBe(false));
    await act(async () => patch.resolve());
    await waitFor(() => expect(reads[0]?.aborted).toBe(true));
    await waitFor(() => expect(observer.getCurrentResult().isSuccess).toBe(true));
    expect(reads).toHaveLength(2);
    expect(observer.getCurrentResult().data?.threads[0]?.comments[0]?.body).toBe(refused ? "" : "New note");
    if (refused) {
      await screen.findByText("The request failed. Try again.");
      expect(screen.getByDisplayValue("New note")).toBeTruthy();
      expect(askButton("Save note").disabled).toBe(false);
    } else await screen.findByRole("button", { name: "Edit note" });
    expect(writing).toHaveBeenCalledOnce();
  } finally {
    patch.resolve();
    stale.resolve();
    stop();
  }
});

test("a cached revision waits for the created answer before saving another pick", async () => {
  newest = 2;
  const { writes } = openAsk(1280, "?rev=1", onlyStart);
  await screen.findByText("Start planting?");
  client.setQueryData(["revision", id, 2], { ...structuredClone(cachedAsk()), seq: 2 });
  fireEvent.click(askButton("Add a note"));
  fireEvent.change(screen.getByRole("textbox", { name: "Note" }), { target: { value: "Keep this" } });
  fireEvent.click(askButton("Save note"));
  await screen.findByRole("button", { name: "Edit note" });
  const hold = holdAnswerSave();
  await chooseRevision(2);
  await waitFor(() => expect(hold.reading).toHaveBeenCalled());
  const card = await screen.findByRole("region", { name: "Question 1 of 1" });
  expect(within(card).getByRole<HTMLButtonElement>("button", { name: "No" }).disabled).toBe(true);
  await act(async () => {
    hold.read.resolve();
    hold.write.resolve();
  });
  await screen.findByText("Keep this");
  fireEvent.click(askButton("No"));
  await screen.findByRole("region", { name: "Question summary" });
  expect(writes).toMatchObject([{ method: "POST" }, { method: "PATCH", payload: { body: "Keep this", revision: 2 } }]);
});

test("clearing the last choice cannot move a typed note to an earlier answer", async () => {
  const { threads, writes } = openAsk(1280, "", twoManyAnswers);
  const latestId = threads[0]?.comments.at(-1)?.id;
  fireEvent.click(await screen.findByRole("button", { name: "Add a note" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Note" }), { target: { value: "Keep until saved" } });
  fireEvent.click(askButton(/Seed/));
  await screen.findByText("Save or discard your note before clearing the last choice.");
  expect(writes).toEqual([]);
  expect(askButton(/Seed/).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Note" }).value).toBe("Keep until saved");
  fireEvent.click(askButton("Save note"));
  await screen.findByRole("button", { name: "Edit note" });
  expect(writes).toMatchObject([{ method: "PATCH", path: `/api/v1/comments/${latestId}` }]);
  expect(cachedAsk()?.threads[0]?.comments.map((c) => c.body)).toEqual(["Earlier", "Keep until saved"]);
});

test("typing while the card deletes its only answer lets Save note create a new answer", async () => {
  const { writes } = openAsk(1280, "", onlyManyWithAnswer);
  fireEvent.click(await screen.findByRole("button", { name: "Add a note" }));
  const hold = holdAnswerSave();
  fireEvent.click(askButton(/Seed/));
  await waitFor(() => expect(hold.writing).toHaveBeenCalledOnce());
  fireEvent.change(screen.getByRole("textbox", { name: "Note" }), { target: { value: "Late text" } });
  await act(async () => {
    hold.write.resolve();
    hold.read.resolve();
  });
  await waitFor(() => expect(askButton("Save note").disabled).toBe(false));
  fireEvent.click(askButton("Save note"));
  await screen.findByRole("button", { name: "Edit note" });
  expect(writes).toMatchObject([
    { method: "DELETE" },
    { method: "POST", path: `/api/v1/reviews/${id}/threads`, payload: { body: "Late text", answer: { choices: [] } } },
  ]);
});

test("typing during a last-choice deletion cannot overwrite the answer it reveals", async () => {
  const { writes } = openAsk(1280, "", twoManyAnswers);
  fireEvent.click(await screen.findByRole("button", { name: "Add a note" }));
  const hold = holdAnswerSave();
  fireEvent.click(askButton(/Seed/));
  await waitFor(() => expect(hold.writing).toHaveBeenCalledOnce());
  fireEvent.change(screen.getByRole("textbox", { name: "Note" }), { target: { value: "Late text" } });
  await act(async () => {
    hold.write.resolve();
    hold.read.resolve();
  });
  await waitFor(() => expect(askButton("Save note").disabled).toBe(false));
  fireEvent.click(askButton("Save note"));
  await screen.findByText("This answer changed elsewhere. Check it and try again.");
  expect(writes).toMatchObject([{ method: "DELETE" }]);
  expect(cachedAsk()?.threads[0]?.comments[0]?.body).toBe("Earlier");
});

test.each([390, 900, 1280])("Comments opens the correct card and keeps answer controls at %i px", async (size) => {
  const thread = questionThread("water");
  thread.comments.push({ id: crypto.randomUUID(), author: "agent", sent: false, sentOn: null, body: "Water outside" });
  const { writes } = openAsk(size, "?tab=comments", (fixture) => fixture.threads.push(thread));
  await screen.findByText("Water outside");
  const article = within(screen.getByText("Answer: Yes").closest("article") as HTMLElement);
  expect(article.getAllByRole("button", { name: /^(Edit|Delete|Reply)$/ })).toHaveLength(3);
  fireEvent.click(article.getByRole("button", { name: "Answer on the card" }));
  await askCard(5);
  expect(askButton("Yes").getAttribute("aria-pressed")).toBe("true");
  expect(writes).toEqual([]);
});

test("clearing the last choice protects the unsaved Comments edit", async () => {
  const { threads, writes } = openAsk(1280, "", onlyManyWithAnswer);
  const key = editDraftKey(id, threads[0]?.comments[0]?.id ?? "");
  const seed = await screen.findByRole("button", { name: /Seed/ });
  act(() => saveDraft(key, "Finish in Comments"));
  fireEvent.click(seed);
  await screen.findByText("Save or discard the edit in Comments first.");
  expect(seed.getAttribute("aria-pressed")).toBe("true");
  expect(localStorage.getItem(key)).toBe("Finish in Comments");
  expect(writes).toEqual([]);
});

test("clearing the last choice keeps the saved note", async () => {
  const { writes } = openAsk(1280, "", (fixture) => {
    onlyManyWithAnswer(fixture);
    for (const comment of fixture.threads[0]?.comments ?? []) comment.body = "After rain";
  });
  fireEvent.click(await screen.findByRole("button", { name: /Seed/ }));
  await screen.findByText("Your note keeps this answer in the summary.");
  expect(writes).toMatchObject([{ method: "PATCH", payload: { body: "After rain", answer: { choices: [] } } }]);
});

test("deleting an earlier answer protects both the Comments edit and the question note", async () => {
  const thread = questionThread("start");
  const key = draftKey(id, thread.target);
  const edit = editDraftKey(id, thread.comments[0]?.id ?? "");
  saveDraft(key, "Question note");
  saveDraft(edit, "Old edit");
  thread.comments.push(...questionThread("start").comments);
  const { writes } = openAsk(1280, "", (fixture) => fixture.threads.push(thread));
  fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
  const dialog = await screen.findByRole("alertdialog", { name: "Delete this answer?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
  await within(dialog).findByText("Save or discard the edit in Comments first.");
  expect(writes).toEqual([]);
  expect(localStorage.getItem(edit)).toBe("Old edit");
  act(() => clearDraft(edit));
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(writes).toHaveLength(1);
  expect(localStorage.getItem(key)).toBe("Question note");
});

test.each([false, true])("Comments deletes the newest answer from the phone summary (removed %s)", async (removed) => {
  const thread = questionThread(removed ? "former" : "start");
  if (removed) thread.placement = { status: "unplaced", reason: "block-gone" };
  const newest = thread.comments[0]?.id;
  thread.comments.unshift(...questionThread("start").comments);
  const { writes } = openAsk(390, "", (fixture) => {
    onlyStart(fixture);
    fixture.threads.push(thread);
  });
  fireEvent.click(await screen.findByRole("button", { name: removed ? "Later" : "Next" }));
  fireEvent.click(await screen.findByRole("button", { name: "Open comments" }));
  const buttons = await screen.findAllByRole("button", { name: "Delete" });
  const last = buttons.at(-1);
  if (!last) throw new Error("Missing Delete");
  fireEvent.click(last);
  const dialog = await screen.findByRole("alertdialog", { name: "Delete this comment?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(screen.getAllByRole("button", { name: "Delete" })).toHaveLength(1);
  expect(writes).toMatchObject([{ method: "DELETE", path: `/api/v1/comments/${newest}` }]);
  expect(thread.comments).toHaveLength(1);
});

test("Comments resolves and reopens a question thread", async () => {
  const thread = questionThread("start", true);
  openAsk(1280, "?tab=comments", (fixture) => fixture.threads.push(thread));
  const resolve = await screen.findByRole("button", { name: "Resolve" });
  const fetch = fetchMock.getMockImplementation();
  const actions: string[] = [];
  fetchMock.mockImplementation(async (path, init) => {
    if (path.startsWith(`/api/v1/threads/${thread.id}/`) && init?.method === "POST") {
      actions.push(path);
      thread.state = path.endsWith("/resolve") ? "resolved" : "open";
      return new Response(null, { status: 204 });
    }
    return fetch?.(path, init) as Promise<Response>;
  });
  fireEvent.click(resolve);
  await waitFor(() => expect(cachedAsk()?.threads[0]?.state).toBe("resolved"));
  await waitFor(() => expect(askButton("Reopen").disabled).toBe(false));
  fireEvent.click(askButton("Reopen"));
  await screen.findByRole("button", { name: "Resolve" });
  expect(actions).toEqual(["resolve", "reopen"].map((action) => `/api/v1/threads/${thread.id}/${action}`));
});

test.each(["edit", "reply"])("Resume saves an earlier question %s draft with its original key", async (mode) => {
  const edit = mode === "edit";
  const thread = questionThread("start", !edit);
  const commentId = thread.comments[0]?.id ?? "";
  if (edit) thread.comments.push(...questionThread("start").comments);
  const key = edit ? editDraftKey(id, commentId) : draftKey(id, thread.target, thread.id);
  saveDraft(key, "A local change");
  const { writes } = openAsk(1280, "?tab=comments", (fixture) => fixture.threads.push(thread));
  const field = await screen.findByRole("textbox", { name: edit ? "Edit comment" : "Reply" });
  fireEvent.keyDown(field, { key: "Escape" });
  fireEvent.click(askButton("Resume"));
  const resumed = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: edit ? "Edit comment" : "Reply" });
  expect(resumed.value).toBe("A local change");
  fireEvent.click(askButton(edit ? "Save changes" : "Save comment"));
  if (edit) {
    await screen.findByText("This answer changed elsewhere. Check it and try again.");
    expect(screen.getByText("Current answer · Yes")).toBeTruthy();
    expect(writes).toEqual([]);
    expect(resumed.value).toBe("A local change");
    fireEvent.click(askButton("Save changes"));
  }
  await waitFor(() => expect(localStorage.getItem(key)).toBeNull());
  expect(writes).toMatchObject([
    {
      path: edit ? `/api/v1/comments/${commentId}` : `/api/v1/threads/${thread.id}/comments`,
      method: edit ? "PATCH" : "POST",
      payload: { revision: 1, body: "A local change", answer: { choices: edit ? ["yes"] : [] } },
    },
  ]);
});

test("question selection stays out of the writeup address", async () => {
  review = { ...item, unsentCount: 1 };
  openingRevision({ writeupEmpty: false, questionSet: askFixture().set, threads: [questionThread("water")] });
  const { history } = mount(`/r/${id}?tab=writeup&question=unknown`);
  await screen.findByText("Overview");
  fireEvent.click(screen.getByRole("tab", { name: /^Comments/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Answer on the card" }));
  await askCard(5);
  expect(history.location.search).toContain("tab=questions");
  expect(history.location.search).not.toContain("question=");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(screen.getByRole("tab", { name: "Writeup" }));
  await screen.findByText("Overview");
  fireEvent.keyDown(askButton("More review actions"), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Comment on review" }));
  await screen.findByRole("textbox", { name: "Comment" });
  expect(history.location.search).not.toContain("question=");
  expect(screen.getByText("Overview")).toBeTruthy();
});

test("zero feedback closes the empty bar without a stale change notice", async () => {
  const { threads } = openAsk(1280, "", (fixture) => fixture.threads.push(questionThread("start")));
  await screen.findByRole("button", { name: "Send 1 answer" });
  threads.length = 0;
  review = { ...review, unsentCount: 0 };
  await act(async () => {
    await Promise.all([refreshAsk(), client.invalidateQueries({ queryKey: ["review", id] })]);
  });
  await waitFor(() => expect(screen.queryByRole("region", { name: "Send feedback" })).toBeNull());
  expect(screen.queryByText(/Feedback changed/)).toBeNull();
});

test("Resume finds the question note after the questions file is renamed", async () => {
  const key = draftKey(id, { kind: "question", path: "previous.json", questionId: "water" });
  saveDraft(key, "After the rain");
  const { writes } = openAsk(1280, "?tab=comments");
  fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
  await askCard(5);
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Note" }).value).toBe("After the rain");
  expect(key).toContain("previous.json");
  fireEvent.click(askButton("Save note"));
  await screen.findByRole("button", { name: "Edit note" });
  expect(writes[0]?.payload.body).toBe("After the rain");
  expect(localStorage.getItem(key)).toBeNull();
});

test("arrows stay in the tab row when Diff wraps to Questions", async () => {
  layoutStore.update({ pane: { desktop: "tabs", tablet: "tabs" } });
  review = { ...item, kind: "ask", unsentCount: 0 };
  openingRevision({ questionSet: askFixture().set, writeup: { sections: [] }, files: [{ ...diffFile, topic: null }] });
  mount(`/r/${id}`);
  await askCard(1);
  fireEvent.click(screen.getByRole("tab", { name: "Diff" }));
  await waitFor(() => expect(screen.getByRole("tab", { name: "Diff" }).getAttribute("aria-selected")).toBe("true"));
  const questions = screen.getByRole("tab", { name: "Questions" });
  const diff = screen.getByRole("tab", { name: "Diff" });
  diff.focus();
  fireEvent.keyDown(diff, { key: "ArrowRight" });
  const card = await askCard(1);
  await waitFor(() => expect(questions.getAttribute("aria-selected")).toBe("true"));
  expect(document.activeElement).toBe(questions);
  fireEvent.keyDown(card, { key: "ArrowRight" });
  expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
  card.focus();
  fireEvent.keyDown(card, { key: "ArrowRight" });
  await waitFor(() =>
    expect(
      fetchMock.mock.calls.some(([, init]) => init?.method === "POST" && String(init.body).includes('"yes"')),
    ).toBe(true),
  );
});

test.each([true, false])(
  "a resumed question note saves on the card with the visible choices (draft %s)",
  async (hasAnswer) => {
    const thread = questionThread("start", true);
    if (hasAnswer) thread.comments.push(...questionThread("start").comments);
    const key = draftKey(id, thread.target);
    saveDraft(key, "A reply");
    const { writes } = openAsk(1280, "?tab=comments", ({ threads }) => threads.push(thread));
    fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
    await screen.findByDisplayValue("A reply");
    fireEvent.click(askButton("Save note"));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({
      method: hasAnswer ? "PATCH" : "POST",
      payload: { body: "A reply", answer: { choices: hasAnswer ? ["yes"] : [] } },
    });
    expect(thread.comments[0]?.answer?.choices[0]?.id).toBe("yes");
  },
);

test.each([true, false])("Comments saves only active picks with a set-aside option (offered %s)", async (available) => {
  const { writes } = openAsk(1280, "?tab=comments", (fixture) => {
    onlyManyWithAnswer(fixture);
    for (const comment of fixture.threads[0]?.comments ?? []) {
      comment.body = "After rain";
      if (comment.answer) comment.answer.dropped = [{ id: available ? "soil" : "old", label: "Old choice" }];
    }
  });
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const save = askButton("Save changes");
  expect(save.disabled).toBe(true);
  fireEvent.change(screen.getByRole("textbox", { name: "Edit comment" }), { target: { value: "Before rain" } });
  expect(save.disabled).toBe(false);
  fireEvent.click(save);
  await screen.findByRole("button", { name: "Edit" });
  expect(writes).toMatchObject([
    { method: "PATCH", payload: { revision: 1, body: "Before rain", answer: { choices: ["seed"] } } },
  ]);
  expect(cachedAsk()?.threads[0]?.comments[0]?.answer?.dropped).toEqual(
    available ? undefined : [{ id: "old", label: "Old choice" }],
  );
});

test.each([false, true])("a different choice split conflicts only after a card write (write %s)", async (write) => {
  newest = 2;
  const { writes } = openAsk(1280, "?rev=1", ({ set, older }) => {
    set.questions = set.questions.filter((q) => q.type === "many");
    older.set(1, structuredClone(set));
    for (const q of set.questions) {
      q.type = "one";
      q.options = [
        { id: "soil", label: "Soil" },
        { id: "water", label: "Water" },
      ];
    }
  });
  fireEvent.click(await screen.findByRole("button", { name: /Seed/ }));
  await waitFor(() => expect(askButton(/Seed/).getAttribute("aria-pressed")).toBe("true"));
  await waitFor(() => expect(askButton("Soil").disabled).toBe(false));
  fireEvent.click(askButton("Soil"));
  await waitFor(() => expect(askButton("Soil").getAttribute("aria-pressed")).toBe("true"));
  fireEvent.click(screen.getByRole("tab", { name: /^Comments/ }));
  await screen.findByText("Answer: Soil, Seed");
  await waitFor(() => expect(askButton("Edit").disabled).toBe(false));
  fireEvent.click(askButton("Edit"));
  fireEvent.change(screen.getByRole("textbox", { name: "Edit comment" }), { target: { value: "Both" } });
  await chooseRevision(2);
  await screen.findByText("Set aside: Seed");
  await screen.findByDisplayValue("Both");
  if (write) {
    fireEvent.click(screen.getByRole("tab", { name: "Questions" }));
    await waitFor(() => expect(askButton("Soil").disabled).toBe(false));
    fireEvent.click(askButton("Soil"));
    await screen.findByRole("region", { name: "Question summary" });
    expect(writes.at(-1)?.payload).toMatchObject({ revision: 2, body: "", answer: { choices: ["soil"] } });
    fireEvent.click(screen.getByRole("tab", { name: /^Comments/ }));
    await screen.findByDisplayValue("Both");
    await chooseRevision(1);
    await waitFor(() => expect(cachedAsk()?.threads[0]?.comments[0]?.answer?.dropped?.[0]?.id).toBe("seed"));
    await screen.findByText("Set aside: Seed");
    await waitFor(() => expect(askButton("Save changes").disabled).toBe(false));
    fireEvent.click(askButton("Save changes"));
    await screen.findByText("This answer changed elsewhere. Check it and try again.");
    expect(screen.getByDisplayValue("Both")).toBeTruthy();
    expect(writes).toHaveLength(3);
    return;
  }
  await waitFor(() => expect(askButton("Save changes").disabled).toBe(false));
  fireEvent.click(askButton("Save changes"));
  await screen.findByRole("button", { name: "Edit" });
  expect(writes.at(-1)).toMatchObject({
    method: "PATCH",
    payload: { revision: 2, body: "Both", answer: { choices: ["soil"] } },
  });
});

test("the card and Comments keep an older revision's pick pressed through note saves until unpressed", async () => {
  newest = 2;
  const { writes, threads } = openAsk(1280, "?rev=1", ({ set, older }) => {
    set.questions = set.questions.filter((q) => q.type === "many");
    older.set(1, structuredClone(set));
    for (const q of set.questions)
      q.options = [
        { id: "water", label: "Water" },
        { id: "soil", label: "Soil" },
      ];
  });
  fireEvent.click(await screen.findByRole("button", { name: /Seed/ }));
  await waitFor(() => expect(askButton(/Seed/).getAttribute("aria-pressed")).toBe("true"));
  await waitFor(() => expect(askButton("Add a note").disabled).toBe(false));
  const stored = { choices: [], dropped: [{ id: "seed", label: "Seed" }] };
  expect(threads[0]?.comments[0]?.answer).toEqual(stored);
  fireEvent.click(askButton("Add a note"));
  fireEvent.change(screen.getByRole("textbox", { name: "Note" }), { target: { value: "On the card" } });
  fireEvent.click(askButton("Save note"));
  await screen.findByRole("button", { name: "Edit note" });
  expect(askButton(/Seed/).getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(screen.getByRole("tab", { name: /^Comments/ }));
  await screen.findByText("Answer: Seed");
  fireEvent.click(askButton("Edit"));
  fireEvent.change(screen.getByRole("textbox", { name: "Edit comment" }), { target: { value: "In Comments" } });
  fireEvent.click(askButton("Save changes"));
  await screen.findByRole("button", { name: "Edit" });
  expect(threads[0]?.comments[0]?.answer).toEqual(stored);
  fireEvent.click(screen.getByRole("tab", { name: "Questions" }));
  fireEvent.click(await screen.findByRole("button", { name: /Seed/ }));
  await waitFor(() => expect(askButton(/Seed/).getAttribute("aria-pressed")).toBe("false"));
  expect(writes.map((w) => w.payload.answer.choices)).toEqual([["seed"], ["seed"], ["seed"], []]);
  expect(threads[0]?.comments[0]?.answer).toEqual({ choices: [] });
});

test("the card and Comments name the newest revision when it accepts the saved picks", async () => {
  newest = 3;
  const { writes } = openAsk(1280, "?rev=1", (fixture) => {
    onlyManyWithAnswer(fixture);
    for (const comment of fixture.threads[0]?.comments ?? []) {
      comment.answer?.choices.push({ id: "water", label: "Water" });
    }
    const latest = structuredClone(fixture.set);
    latest.questions[0]?.options?.push({ id: "water", label: "Water" });
    client.setQueryData(["revision", id, 3], { ...revision, seq: 3, questionSet: latest });
  });
  const reason = "Open revision 3 to change this answer.";
  await screen.findByText("Seed, Water");
  await screen.findByText(reason);
  expect(askButton(/Seed/).disabled).toBe(true);
  expect(askButton("Soil").disabled).toBe(true);
  fireEvent.click(askButton("Add a note"));
  fireEvent.change(screen.getByRole("textbox", { name: "Note" }), { target: { value: "Try again" } });
  expect(askButton("Save note").disabled).toBe(true);
  fireEvent.click(askButton("Cancel"));
  fireEvent.click(screen.getByRole("tab", { name: /^Comments/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Edit comment" }), { target: { value: "Try again" } });
  expect(askButton("Save changes").disabled).toBe(true);
  await screen.findByText(reason);
  expect(writes).toEqual([]);
});

test("Comments on the newest revision never points back to an earlier question", async () => {
  newest = 2;
  openAsk(1280, "?tab=comments", (fixture) => {
    const thread = questionThread("start");
    thread.placement = { status: "unplaced", reason: "block-gone" };
    fixture.threads.push(thread);
    fixture.set.questions = fixture.set.questions.filter((q) => q.id !== "start");
    client.setQueryData(askRevisionKey, { ...revision, questionSet: askFixture().set });
  });
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  await screen.findByText("This question is no longer asked in the newest revision.");
  expect(askButton("Save changes").disabled).toBe(true);
});

test.each(["missing", "incompatible"])(
  "a %s newest question never sends the reader through intervening revisions",
  async (state) => {
    newest = 8;
    openAsk(1280, "?rev=1", (fixture) => {
      onlyManyWithAnswer(fixture);
      fixture.threads[0]?.comments[0]?.answer?.choices.push({ id: "water", label: "Water" });
      if (state === "missing")
        client.setQueryData(["revision", id, newest], { ...revision, seq: newest, questionSet: undefined });
    });
    const reason = "This question is no longer asked in the newest revision.";
    await screen.findByText(reason);
    expect(askButton("Soil").disabled).toBe(true);
    fireEvent.click(screen.getByRole("tab", { name: /^Comments/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    await screen.findByText(reason);
    expect(askButton("Save changes").disabled).toBe(true);
    expect(fetchMock.mock.calls.filter(([path]) => /\/revisions\/[2-7]$/.test(path))).toEqual([]);
    expect(fetchMock.mock.calls.filter(([path]) => path.endsWith("/revisions/8"))).toHaveLength(
      state === "missing" ? 0 : 1,
    );
  },
);

test("a text-only answer allows the upward swipe but ignores answer swipes", async () => {
  newest = 2;
  const { writes } = openAsk(390, "?rev=1", (fixture) => {
    onlyStart(fixture);
    const thread = questionThread("start");
    for (const comment of thread.comments) comment.answer = { choices: [{ id: "seed", label: "Seed" }] };
    fixture.threads.push(thread);
    client.setQueryData(["revision", id, 2], { ...revision, seq: 2, questionSet: undefined });
  });
  const card = await screen.findByRole("region", { name: "Question 1 of 1" });
  expect(within(card).getByText("Seed")).toBeTruthy();
  vi.spyOn(card, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 390, 700));
  const touch = { pointerId: 1, pointerType: "touch", isPrimary: true };
  for (const x of [200, -200, 0]) {
    const end = { ...touch, clientX: 200 + x, clientY: x ? 300 : 50 };
    fireEvent.pointerDown(card, { ...touch, clientX: 200, clientY: 300 });
    fireEvent.pointerMove(card, end);
    expect(card.querySelector(".em-question-word")?.textContent).toBe(x ? "" : "Later");
    fireEvent.pointerUp(card, end);
  }
  await screen.findByRole("region", { name: "Question summary" });
  expect(writes).toEqual([]);
});

test("a card note edit never selects an offered set-aside choice", async () => {
  const { writes } = openAsk(1280, "", (fixture) => {
    onlyManyWithAnswer(fixture);
    for (const c of fixture.threads.flatMap((t) => t.comments)) {
      c.body = "Keep dry";
      if (c.answer) c.answer.dropped = [{ id: "soil", label: "Soil" }];
    }
  });
  fireEvent.click(await screen.findByRole("button", { name: "Edit note" }));
  const note = await screen.findByDisplayValue("Keep dry");
  const save = askButton("Save note");
  expect(save.disabled).toBe(true);
  fireEvent.change(note, { target: { value: "Change" } });
  expect(save.disabled).toBe(false);
  fireEvent.change(note, { target: { value: "Keep dry" } });
  fireEvent.keyDown(note, { key: "Enter", ctrlKey: true });
  await act(async () => {});
  expect(save.disabled).toBe(true);
  expect(writes).toEqual([]);
  fireEvent.change(note, { target: { value: "Before rain" } });
  fireEvent.click(save);
  await screen.findByRole("button", { name: "Edit note" });
  expect(writes).toMatchObject([{ method: "PATCH", payload: { body: "Before rain", answer: { choices: ["seed"] } } }]);
  expect(cachedAsk()?.threads[0]?.comments[0]?.answer).not.toHaveProperty("dropped");
});

const carriedReason = "An answer with set-aside choices needs a choice or a note.";

test("unticking the last choice explains why a carried answer snaps back", async () => {
  const { writes } = openAsk(390, "", (fixture) => {
    onlyManyWithAnswer(fixture);
    for (const t of fixture.threads)
      for (const c of t.comments) if (c.answer) c.answer.dropped = [{ id: "old", label: "Old choice" }];
  });
  const seed = await screen.findByRole("button", { name: /Seed/ });
  fireEvent.click(seed);
  const reason = await screen.findByText(carriedReason);
  expect(seed.getAttribute("aria-pressed")).toBe("true");
  expect(seed.getAttribute("aria-describedby")).toBe(reason.id);
  expect(writes).toEqual([]);
  fireEvent.click(askButton("Soil"));
  await waitFor(() => expect(screen.queryByText(carriedReason)).toBeNull());
  expect(seed.hasAttribute("aria-describedby")).toBe(false);
});

test("a note with only set-aside choices can change but cannot be emptied", async () => {
  const { writes } = openAsk(390, "", (fixture) => {
    onlyStart(fixture);
    const thread = questionThread("start");
    for (const c of thread.comments) {
      c.body = "Carried note";
      c.answer = { choices: [], dropped: [{ id: "old", label: "Old choice" }] };
    }
    fixture.threads.push(thread);
  });
  fireEvent.click(await screen.findByRole("button", { name: "Edit note" }));
  fireEvent.change(await screen.findByRole("textbox", { name: "Edit note" }), { target: { value: " " } });
  expect(askButton("Save note").disabled).toBe(true);
  expect(askButton("Save note").getAttribute("aria-describedby")).toBe(screen.getByText(carriedReason).id);
  fireEvent.click(askButton("Save note"));
  expect(writes).toEqual([]);
  fireEvent.change(screen.getByRole("textbox", { name: "Edit note" }), { target: { value: "Edited" } });
  expect(askButton("Save note").disabled).toBe(false);
  fireEvent.click(askButton("Save note"));
  await screen.findByRole("button", { name: "Edit note" });
  expect(writes).toMatchObject([{ method: "PATCH", payload: { body: "Edited", answer: { choices: [] } } }]);
});

test("a review remembers the current question and summary across tab switches and reloads", async () => {
  openAsk(1280, "", ({ set }) => {
    set.questions = set.questions.slice(0, 2);
  });
  fireEvent.click(await screen.findByRole("button", { name: "Later" }));
  await screen.findByText("What comes first?");
  fireEvent.click(screen.getByRole("tab", { name: /^Comments/ }));
  await waitFor(() => expect(screen.queryByText("What comes first?")).toBeNull());
  fireEvent.click(screen.getByRole("tab", { name: "Questions" }));
  await screen.findByText("What comes first?");
  expect(loadReadingPosition(readingPositionKey(id, "questions"))?.id).toBe("question:first");
  expect(loadReadingPosition(readingPositionKey("another", "questions"))).toBeUndefined();
  cleanup();
  client.clear();
  mount(`/r/${id}`);
  await screen.findByText("What comes first?");
  fireEvent.click(askButton("Later"));
  await screen.findByRole("region", { name: "Question summary" });
  cleanup();
  client.clear();
  mount(`/r/${id}`);
  await screen.findByRole("region", { name: "Question summary" });
});

test("a remembered question outside the deck falls back to the first card", async () => {
  const { set } = openAsk(390);
  await askCard(1);
  fireEvent.click(askButton("Later"));
  await askCard(2);
  cleanup();
  client.clear();
  set.questions = set.questions.filter((q) => q.id !== "first");
  mount(`/r/${id}`);
  await screen.findByText("Start planting?");
  expect(loadReadingPosition(readingPositionKey(id, "questions"))?.id).toBe("question:start");
});

test("Retry loads Questions again after the lazy import fails", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const attempt = Promise.withResolvers<never>();
  const load = vi.spyOn(questionsLoader, "loadQuestions").mockReturnValueOnce(attempt.promise);
  openAsk(390);
  await screen.findByText("Loading questions…");
  const closeTarget = () => screen.getByRole("link", { name: "Close questions" }).getAttribute("href");
  const loadingTarget = screen.queryByRole("link", { name: "Close questions" })?.getAttribute("href");
  attempt.reject(new Error("Synthetic outage"));
  await screen.findByText("Could not load questions.");
  expect(closeTarget()).toBe("/");
  expect(loadingTarget).toBe("/");
  fireEvent.click(askButton("Retry"));
  await askCard(1);
  expect(closeTarget()).toBe("/");
  expect(load).toHaveBeenCalledTimes(2);
});

test("the revision's base gives Questions its own tab even when there are no diff files", async () => {
  review = { ...item, kind: "ask" };
  openingRevision({ base: "a".repeat(40), questionSet: askFixture().set, writeup: { sections: [] } });
  mount(`/r/${id}`);
  await screen.findByRole("tab", { name: /^Comments/ });
  await waitFor(() => expect(client.getQueryData(["revision", id, 1])).toBeTruthy());
  const tab = screen.getByRole("tab", { name: "Questions 5 open questions" });
  expect(tab.getAttribute("aria-selected")).toBe("false");
  expect(
    itemTabs()
      .get(/^Comments/)
      .getAttribute("aria-selected"),
  ).toBe("false");
  fireEvent.click(tab);
  await askCard(1);
});

test("Ask text stays literal on the card, in the summary and in Answered, with only server-rendered blocks and replies as markup", async () => {
  const hostile = '<script>alert(1)</script><img src=x onerror=alert(2)><a href="javascript:alert(3)">link</a>';
  const escaped = hostile.replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const safe = (element: Element) => {
    expect(element.querySelector('script, img, [onerror], a[href^="javascript:"]')).toBeNull();
  };
  openAsk(390, "", ({ set, threads }) => {
    const question = set.questions.find((q) => q.type === "many");
    if (!question?.options?.[0]) throw new Error("Missing choices");
    set.questions = [question];
    question.prompt = hostile;
    question.options[0] = { id: "seed", label: hostile };
    set.intro = [
      { ...draftBlock, section: "qs", id: "qs-12345678", text: hostile, html: `<p><em>Intro ${escaped}</em></p>` },
    ];
    question.context = [
      {
        ...draftBlock,
        section: "q-both",
        id: "q-both-12345678",
        text: hostile,
        html: `<p><strong>Context ${escaped}</strong></p>`,
      },
    ];
    const thread = questionThread(question.id, true);
    for (const c of thread.comments) c.answer = { choices: [{ id: "seed", label: hostile }] };
    const reply = { id: crypto.randomUUID(), author: "agent" as const, body: hostile, sent: false, sentOn: null };
    thread.comments.push({ ...reply, html: `<p><em>Reply ${escaped}</em></p>` }, { ...reply, id: crypto.randomUUID() });
    threads.push(thread);
  });
  const card = await screen.findByRole("region", { name: "Question 1 of 1" });
  expect(card.querySelector("h2")?.textContent).toBe(hostile);
  const option = within(card).getByRole("button", { name: hostile });
  expect(option.textContent).toBe(hostile);
  expect(card.querySelector(".em-prose em")?.textContent).toBe(`Intro ${hostile}`);
  expect(card.querySelector(".em-prose strong")?.textContent).toBe(`Context ${hostile}`);
  safe(card);
  fireEvent.click(option);
  await waitFor(() => expect(askButton("Next").disabled).toBe(false));
  fireEvent.click(askButton("Next"));
  const summary = await screen.findByRole("region", { name: "Question summary" });
  const row = summary.querySelector("li button");
  expect(row?.textContent?.split(hostile)).toHaveLength(3);
  fireEvent.click(within(summary).getByText("Answered (1)"));
  const history = summary.querySelector("details");
  expect(history?.querySelector("h3")?.textContent).toBe(hostile);
  expect(history?.querySelector("li > p")?.textContent).toBe(hostile);
  expect(history?.querySelector(".em-comment-html em")?.textContent).toBe(`Reply ${hostile}`);
  expect(history?.querySelector(".em-card > p")?.textContent).toBe(hostile);
  safe(summary);
});

test.each([
  { outside: true, isPrimary: false },
  { outside: true, isPrimary: true },
  { outside: false, isPrimary: false },
])(
  "a second touch starting on a card cannot answer (outside $outside, primary $isPrimary)",
  async ({ outside, isPrimary }) => {
    const { writes } = openAsk(390);
    const card = await askCard(1);
    const header = screen.getByRole("link", { name: "Close questions" });
    const first = { pointerType: "touch", pointerId: 1, isPrimary: true };
    const second = { pointerType: "touch", pointerId: 2, isPrimary, clientY: 100 };
    if (outside) fireEvent.pointerDown(header, first);
    fireEvent.pointerDown(card, { ...second, clientX: 10 });
    fireEvent.pointerMove(card, { ...second, clientX: 240 });
    fireEvent.pointerUp(card, { ...second, clientX: 250 });
    if (outside) fireEvent.pointerUp(header, first);
    await act(async () => {});
    expect(writes).toEqual([]);
    expect(card.style.transform).toBe("");
    expect(await askCard(1)).toBe(card);
  },
);

test("resuming a note only overrides the remembered question once", async () => {
  const key = draftKey(id, { kind: "question", path: "round.json", questionId: "start" });
  saveDraft(key, "Keep this note");
  openAsk(1280, "?tab=comments");
  fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
  const note = await screen.findByDisplayValue("Keep this note");
  fireEvent.keyDown(note, { key: "Escape" });
  fireEvent.click(askButton("Later"));
  await askCard(2);
  fireEvent.click(screen.getByRole("tab", { name: /^Comments/ }));
  await screen.findByRole("button", { name: "Resume" });
  fireEvent.click(screen.getByRole("tab", { name: "Questions" }));
  await screen.findByRole("progressbar");
  expect(screen.getByRole("progressbar").getAttribute("value")).toBe("2");
  expect(loadReadingPosition(readingPositionKey(id, "questions"))?.id).toBe("question:first");
  expect(localStorage.getItem(key)).toBe("Keep this note");
});

function failAskRefresh() {
  const fetch = fetchMock.getMockImplementation();
  if (!fetch) throw new Error("Missing test transport");
  fetchMock.mockImplementation(async (path, init) => {
    if (path === `/api/v1/reviews/${id}` || path.includes("/revisions/")) return new Response(null, { status: 503 });
    return fetch(path, init);
  });
  return () => fetchMock.mockImplementation(fetch);
}

function onlyManyWithAnswer({ set, threads }: ReturnType<typeof askFixture>) {
  set.questions = set.questions.filter((q) => q.type === "many");
  for (const q of set.questions) q.open = false;
  const thread = questionThread("both");
  for (const c of thread.comments) c.answer = { choices: [{ id: "seed", label: "Seed" }] };
  threads.push(thread);
}

test.each([390, 1280])("a failed comment refresh blocks Ask Send until Retry at %i px", async (size) => {
  const { threads } = openAsk(size, "?tab=comments", (fixture) => {
    onlyStart(fixture);
    fixture.threads.push(questionThread("start"));
  });
  const more = await screen.findByRole("button", { name: size === 390 ? "More" : "More review actions" });
  fireEvent.keyDown(more, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Comment on review" }));
  const field = await screen.findByRole("textbox", { name: "Comment" });
  fireEvent.change(field, { target: { value: "Look again" } });
  const restore = failAskRefresh();
  fireEvent.click(askButton("Save comment"));
  await waitFor(() => expect(client.getQueryState(askRevisionKey)?.status).toBe("error"));
  expect(threads).toHaveLength(2);
  if (size === 390) {
    const reason = await screen.findByText("Could not load the latest feedback.");
    expect(askButton("Send").disabled).toBe(true);
    expect(askButton("Send").getAttribute("aria-describedby")?.split(" ")).toContain(reason.id);
  }
  restore();
  const bar = within(screen.getByRole("region", { name: size === 390 ? "Send and approve" : "Send feedback" }));
  fireEvent.click(await bar.findByRole("button", { name: "Retry" }));
  if (size === 390) {
    fireEvent.click(screen.getByRole("link", { name: "Questions" }));
    await waitFor(() => expect(askButton("Next").disabled).toBe(false));
    fireEvent.click(askButton("Next"));
  }
  await waitFor(() => expect(askButton("Send 1 comment and 1 answer").disabled).toBe(false));
  fireEvent.click(askButton("Send 1 comment and 1 answer"));
  await sentToast();
  expect(threads.flatMap((t) => t.comments.map((c) => c.sent))).toEqual([true, true]);
});

test("a refused last toggle keeps unsaved text available through Add a note, Show and Resume", async () => {
  const { threads } = openAsk(1280, "", onlyManyWithAnswer);
  const edit = editDraftKey(id, threads[0]?.comments[0]?.id ?? "");
  const key = draftKey(id, { kind: "question", path: "round.json", questionId: "both" });
  fireEvent.click(await screen.findByRole("button", { name: "Add a note" }));
  const note = screen.getByRole("textbox", { name: "Note" });
  fireEvent.change(note, { target: { value: "Keep my words" } });
  expect(localStorage.getItem(edit)).toBeNull();
  expect(localStorage.getItem(key)).toBe("Keep my words");
  fireEvent.click(askButton(/Seed/));
  await screen.findByText("Save or discard your note before clearing the last choice.");
  expect(threads).toHaveLength(1);
  expect(localStorage.getItem(key)).toBe("Keep my words");
  expect(localStorage.getItem(edit)).toBeNull();
  fireEvent.keyDown(screen.getByDisplayValue("Keep my words"), { key: "Escape" });
  fireEvent.click(askButton("Add a note"));
  fireEvent.keyDown(screen.getByDisplayValue("Keep my words"), { key: "Escape" });
  fireEvent.click(screen.getByRole("tab", { name: /^Comments/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
  fireEvent.keyDown(await screen.findByDisplayValue("Keep my words"), { key: "Escape" });
  act(() => resize(390));
  fireEvent.click(await screen.findByRole("button", { name: "Next" }));
  fireEvent.click(await screen.findByRole("button", { name: "Show" }));
  await screen.findByDisplayValue("Keep my words");
  fireEvent.click(askButton("Save note"));
  await screen.findByRole("button", { name: "Edit note" });
  fireEvent.click(askButton("Next"));
  const send = await screen.findByRole<HTMLButtonElement>("button", { name: "Send 1 answer" });
  expect(send.disabled).toBe(false);
  expect(localStorage.getItem(key)).toBeNull();
});

test("split mode shows Questions beside the diff at tab=diff", async () => {
  layoutStore.update({ pane: { desktop: "split", tablet: "tabs" } });
  review = { ...item, kind: "ask", unsentCount: 0 };
  openingRevision({ questionSet: askFixture().set, writeup: { sections: [] }, files: [{ ...diffFile, topic: null }] });
  mount(`/r/${id}?tab=diff`);
  await waitFor(() => expect(document.querySelector(".em-diff-pane")).toBeTruthy());
  expect(screen.getByTestId("reading-pane").contains(await askCard(1))).toBe(true);
  expect(itemTabs().current()).toBe(itemTabs().get("Questions"));
});

test("a full-screen phone Ask returns focus to the summary heading after Send with a question left for later", async () => {
  openAsk(390, "", ({ set }) => {
    set.questions = set.questions.filter((q) => q.type === "yes-no");
  });
  fireEvent.click(await screen.findByRole("button", { name: "Yes" }));
  await screen.findByRole("region", { name: "Question 2 of 2" });
  fireEvent.click(askButton("Later"));
  const send = await screen.findByRole<HTMLButtonElement>("button", { name: "Send 1 answer" });
  act(() => send.focus());
  act(() => {
    fireEvent.click(send);
    // Simulate the browser's blur before Happy DOM starts ignoring blur on the disabled button.
    send.blur();
  });
  expect(send.disabled).toBe(true);
  await sentToast();
  const heading = await screen.findByRole("heading", { name: "0 answered · 1 for later" });
  expect(askButton("Send answers").disabled).toBe(true);
  expect(document.activeElement).toBe(heading);
});

test.each(["Send", "Open comments"])("an empty phone deck sends its last comment with focus on %s", async (control) => {
  const { threads } = openAsk(390, "", (fixture) => {
    onlyStart(fixture);
    for (const q of fixture.set.questions) q.open = false;
    fixture.threads.push(questionThread("start", true), reviewComment());
  });
  await screen.findByText("No open questions.");
  expect(askButton("Send 1 comment").disabled).toBe(false);
  fireEvent.click(askButton("Show"));
  await screen.findByText("Check again");
  fireEvent.click(screen.getByRole("link", { name: "Questions" }));
  const send = await screen.findByRole("button", { name: "Send 1 comment" });
  const other = askButton("Open comments");
  act(() => (control === "Send" ? send : other).focus());
  fireEvent.click(send);
  await sentToast();
  expect(threads[1]?.comments[0]?.sent).toBe(true);
  await waitFor(() => expect(send.isConnected).toBe(false));
  expect(document.activeElement).toBe(
    control === "Send" ? screen.getByRole("heading", { name: "No open questions." }) : other,
  );
});

test("a locked card claims shortcuts through the write and read", async () => {
  const { history, writes } = openAsk(1280, "", onlyStart);
  const card = await screen.findByRole("region", { name: "Question 1 of 1" });
  const hold = holdAnswerSave();
  fireEvent.keyDown(card, { key: "ArrowRight" });
  await waitFor(() => expect(hold.writing).toHaveBeenCalledOnce());
  expect(document.activeElement).toBe(card);
  for (const key of ["1", "2", "3", "4", "5", "6", "n", "ArrowLeft", "ArrowRight", "ArrowUp", "Enter", "Backspace"])
    expect(fireEvent.keyDown(card, { key })).toBe(false);
  await act(async () => hold.write.resolve());
  await waitFor(() => expect(hold.reading).toHaveBeenCalledOnce());
  expect(fireEvent.keyDown(card, { key: "4" })).toBe(false);
  expect(history.location.search).not.toContain("comments");
  expect(screen.queryByRole("textbox", { name: "Note" })).toBeNull();
  await act(async () => hold.read.resolve());
  await screen.findByRole("region", { name: "Question summary" });
  expect(writes).toHaveLength(1);
});

test("arrow keys on a question context link leave the answer and card alone", async () => {
  const { writes } = openAsk(1280, "", ({ set }) => {
    const first = set.questions[0];
    if (!first) throw new Error("Missing test question");
    first.context = [
      {
        ...draftBlock,
        section: "q-start",
        id: "q-start-12345678",
        text: "Guide",
        html: '<p><a href="https://example.org/">Guide</a></p>',
      },
    ];
  });
  const card = await askCard(1);
  const link = within(card).getByRole("link", { name: "Guide" });
  link.focus();
  expect(fireEvent.keyDown(link, { key: "ArrowRight" })).toBe(true);
  expect(fireEvent.keyDown(link, { key: "ArrowUp" })).toBe(true);
  await act(async () => {});
  expect(document.activeElement).toBe(link);
  expect(writes).toEqual([]);
  expect(await askCard(1)).toBe(card);
});

test("Shift with digit 4 picks option four without opening Comments", async () => {
  const { writes, history } = openAsk(1280, "", ({ set }) => {
    set.questions = set.questions.filter((q) => q.type === "many");
    set.questions[0]?.options?.push({ id: "pot", label: "Pot" }, { id: "water", label: "Water" });
  });
  const card = await screen.findByRole("region", { name: "Question 1 of 1" });
  const shortcut = vi.fn();
  document.addEventListener("keydown", shortcut);
  try {
    const soil = askButton("Soil");
    soil.focus();
    fireEvent.keyDown(soil, { key: "4", shiftKey: true });
    expect(document.activeElement).toBe(card);
    await waitFor(() => expect(askButton("Water").getAttribute("aria-pressed")).toBe("true"));
    expect(shortcut).not.toHaveBeenCalled();
    expect(writes).toMatchObject([{ payload: { answer: { choices: ["water"] } } }]);
    expect(history.location.search).not.toContain("comments");
  } finally {
    document.removeEventListener("keydown", shortcut);
  }
});

test("a dropped question with an existing answer resumes its note in the same summary row", async () => {
  const thread = questionThread("removed");
  thread.placement = { status: "unplaced", reason: "block-gone" };
  const key = draftKey(id, thread.target);
  saveDraft(key, "Keep this edit");
  const { writes } = openAsk(1280, "?tab=comments", (fixture) => fixture.threads.push(thread));
  fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
  const row = (await screen.findByText("No longer asked")).closest("li");
  expect(row?.textContent).toContain("Keep this edit");
  expect(row?.textContent).toContain("Yes");
  expect(row?.querySelectorAll("button")).toHaveLength(1);
  fireEvent.click(askButton("Discard"));
  expect(localStorage.getItem(key)).toBeNull();
  expect(writes).toEqual([]);
});

test("a pending yes pick ignores an upward drag", async () => {
  const { writes } = openAsk(390);
  const card = await askCard(1);
  const pending = Promise.withResolvers<void>();
  const fetch = fetchMock.getMockImplementation();
  fetchMock.mockImplementationOnce(async (path, init) => {
    await pending.promise;
    return fetch?.(path, init) as Promise<Response>;
  });
  fireEvent.click(askButton("Yes"));
  const touch = { pointerType: "touch", pointerId: 1, isPrimary: true, clientX: 100 };
  fireEvent.pointerDown(card, { ...touch, clientY: 360 });
  fireEvent.pointerMove(card, { ...touch, clientY: 60 });
  const word = card.querySelector(".em-question-word")?.textContent;
  fireEvent.pointerUp(card, { ...touch, clientY: 60 });
  await act(async () => pending.resolve());
  await askCard(2);
  expect(writes.map((w) => w.payload.answer.choices)).toEqual([["yes"]]);
  expect(word).toBe("");
});

function opinionThread(label: string, body: string, base: ThreadView = diffThread): ThreadView {
  return {
    ...base,
    id: crypto.randomUUID(),
    comments: [
      {
        id: crypto.randomUUID(),
        author: "contributor",
        contributor: { name: "Workshop", label },
        body,
        sent: false,
        sentOn: null,
      },
    ],
  };
}

test.each([1280, 390])("contributor filters separate tab, group, file and diff counts at %i px", async (size) => {
  width = size;
  const first = opinionThread("Routes", "Check the path");
  const second = opinionThread("Storage", "Check the file");
  const mixed = opinionThread("Routes", "Already adopted");
  mixed.comments.push(...diffThread.comments);
  withDiff([first, second, mixed]);
  const { container, unmount } = mount(`/r/${id}?tab=comments`);
  const summary = await screen.findByText("3 from 2 contributors", { selector: "summary" });
  const tab = (name: RegExp) => screen.getByRole(size < 768 ? "link" : "tab", { name });
  expect(tab(/Comments/).textContent).toContain("1 / 1 / 1");
  expect(tab(/^Comments .*2 from 2 contributors/)).toBeTruthy();
  expect(screen.getByRole("heading", { name: /new.txt/ }).textContent).toContain("2 from 2 contributors");
  fireEvent.click(summary);
  const row = screen.getByText("Routes", { selector: "details bdi" }).closest("li");
  if (!row) throw new Error("Missing contributor row");
  const routes = within(row);
  expect(routes.getByText("2 comments")).toBeTruthy();
  fireEvent.click(routes.getByRole("button", { name: "Hide" }));
  expect(summary.textContent).toContain("2 hidden");
  const group = within(screen.getByRole("region", { name: /new.txt/ }));
  expect(group.queryByText("Check the path")).toBeNull();
  expect(group.queryByText("Already adopted")).toBeNull();
  expect(group.getByText("Diff thread")).toBeTruthy();
  expect(group.getByText("Check the file")).toBeTruthy();
  expect(tab(/Comments/).textContent).toContain("1 from a contributor");
  fireEvent.click(routes.getByRole("button", { name: "Show" }));
  expect(group.getByText("Already adopted")).toBeTruthy();
  fireEvent.click(routes.getByRole("button", { name: "Hide" }));
  fireEvent.click(tab(/Files/));
  expect(
    await screen.findByRole("button", { name: /Open diff for new.txt.*1 thread, 1 from a contributor/ }),
  ).toBeTruthy();
  fireEvent.click(tab(/Diff/));
  const diff = within(await screen.findByTestId("diff-pane"));
  expect(await diff.findByText("Check the file")).toBeTruthy();
  expect(diff.queryByText("Check the path")).toBeNull();
  expect(diff.queryByText("Already adopted")).toBeNull();
  expect(diff.getByText("Diff thread")).toBeTruthy();
  for (const selector of ["[data-file-header]", "[data-topic-header]"]) {
    const header = container.querySelector(selector);
    expect(header?.textContent).toContain("1 thread");
    expect(header?.textContent).toContain("1 from a contributor");
  }
  unmount();
  mount(`/r/${id}?tab=comments`);
  const reloaded = within(await screen.findByRole("region", { name: /new.txt/ }));
  expect(reloaded.getByText("Check the file")).toBeTruthy();
  expect(reloaded.queryByText("Check the path")).toBeNull();
});

test("hiding a contributor keeps Reply, Resolve and r for an unsent adoption", async () => {
  const thread = opinionThread("Routes", "Review routing", reviewComment());
  thread.comments.push(...reviewComment().comments);
  openingRevision({ threads: [thread] });
  mount(`/r/${id}?tab=comments`);
  fireEvent.click(await screen.findByText("1 from a contributor", { selector: "summary" }));
  fireEvent.click(screen.getByRole("button", { name: "Hide" }));
  expect(screen.queryByText("Review routing")).toBeNull();
  const reply = screen.getByRole("button", { name: "Reply" });
  const resolve = screen.getByRole<HTMLButtonElement>("button", { name: "Resolve" });
  expect(resolve.disabled).toBe(false);
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
  act(() => reply.focus());
  expect(fireEvent.keyDown(reply, { key: "r" })).toBe(false);
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/v1/threads/${thread.id}/resolve`,
      expect.objectContaining({ method: "POST" }),
    ),
  );
});

test.each(["Close", "Escape"])(
  "closing the phone sheet with %s after Adopt leaves no draft and Send enabled",
  async (action) => {
    width = 390;
    review = { ...item, unsentCount: 0 };
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([
      new DOMRect(0, 100, 200, 20),
    ] as unknown as DOMRectList);
    const thread = opinionThread("Routes", "Check the seeds", {
      ...reviewComment(),
      target: draftTarget,
      placement: { status: "placed", location: { kind: "writeup-span", blockId: draftBlock.id, start: 8, end: 12 } },
    });
    openingRevision({
      threads: [thread],
      writeupEmpty: false,
      writeup: { sections: [{ key: "overview", label: "Overview", topic: null, blocks: [draftBlock] }] },
    });
    mount(`/r/${id}?tab=writeup`);
    const chip = await screen.findByRole("button", { name: "1 from a contributor" });
    fireEvent.click(chip);
    const sheet = within(await screen.findByRole("dialog", { name: "Comment thread" }));
    const field = sheet.getByRole<HTMLTextAreaElement>("textbox", { name: "Reply" });
    fireEvent.click(sheet.getByRole("button", { name: "Adopt" }));
    expect(field.value).toBe("I agree with this comment. Please address it.");
    if (action === "Escape") fireEvent.keyDown(field, { key: "Escape" });
    else fireEvent.click(sheet.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(listDrafts(id)).toEqual([]);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send" }).disabled).toBe(false);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Approve" }).disabled).toBe(false);
    fireEvent.click(chip);
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Reply" }).value).toBe("");
  },
);

test("Send leaves an open unedited Adopt reply for the reviewer to save afterwards", async () => {
  const thread = opinionThread("Routes", "Please check", reviewComment());
  const sentence = "I agree with this comment. Please address it.";
  review = { ...item, unsentCount: 0 };
  saveDraft(instructionKey(id), "Please continue");
  openingRevision({ threads: [thread] });
  const fallback = fetchMock.getMockImplementation();
  const send = `/api/v1/reviews/${id}/sends`;
  const reply = `/api/v1/threads/${thread.id}/comments`;
  fetchMock.mockImplementation(async (url, init) => {
    if (url === send || url === reply) return new Response(null, { status: 201 });
    return fallback?.(url, init) ?? Response.error();
  });
  mount(`/r/${id}?tab=comments`);
  fireEvent.click(await screen.findByRole("button", { name: "Adopt" }));
  const field = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Reply" });
  expect(field.value).toBe(sentence);
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await sentToast();
  expect(fetchMock).toHaveBeenCalledWith(send, expect.objectContaining({ method: "POST" }));
  expect(fetchMock.mock.calls.some(([url]) => url === reply)).toBe(false);
  expect(field.isConnected).toBe(true);
  expect(field.value).toBe(sentence);
  fireEvent.click(screen.getByRole("button", { name: "Save comment" }));
  await waitFor(() => expect(field.isConnected).toBe(false));
  expect(fetchMock).toHaveBeenCalledWith(
    reply,
    expect.objectContaining({ method: "POST", body: JSON.stringify({ body: sentence }) }),
  );
});

test("Adopt saves an editable, unsent reviewer reply", async () => {
  const thread = opinionThread("Routes", "Please check", reviewComment());
  review = { ...item, unsentCount: 0 };
  openingRevision({ threads: [thread] });
  const fallback = fetchMock.getMockImplementation();
  const path = `/api/v1/threads/${thread.id}/comments`;
  fetchMock.mockImplementation(async (url, init) => {
    if (url !== path) return fallback?.(url, init) ?? Response.error();
    const commentId = crypto.randomUUID();
    thread.comments.push({
      id: commentId,
      author: "user",
      body: JSON.parse(String(init?.body)).body,
      sent: false,
      sentOn: null,
    });
    review = { ...review, unsentCount: 1 };
    return Response.json({ commentId }, { status: 201 });
  });
  mount(`/r/${id}?tab=comments`);
  fireEvent.click(await screen.findByRole("button", { name: "Adopt" }));
  const field = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Reply" });
  expect(field.value).toBe("I agree with this comment. Please address it.");
  expect(document.activeElement).toBe(field);
  expect(fetchMock.mock.calls.some(([url]) => url === path)).toBe(false);
  fireEvent.change(field, { target: { value: "Please check the route." } });
  fireEvent.click(screen.getByRole("button", { name: "Save comment" }));
  const reply = await screen.findByText("Please check the route.", { selector: ".em-comment__body" });
  expect(document.activeElement).toBe(reply.closest("article"));
  expect(fetchMock).toHaveBeenCalledWith(
    path,
    expect.objectContaining({ method: "POST", body: JSON.stringify({ body: "Please check the route." }) }),
  );
  expect(screen.getByRole("tab", { name: "Comments 1 unsent, 1 not resolved, 1 thread in all" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Resolve" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Adopt" })).toBeNull();
  expect(screen.getByText("You")).toBeTruthy();
});

test.each(["reply", "button", "elsewhere", "phone"])(
  "a live reply arriving before Save preserves focus (%s)",
  async (focus) => {
    if (focus === "phone") width = 390;
    const thread = opinionThread("Routes", "Please check", reviewComment());
    openingRevision({ threads: [thread] });
    const fallback = fetchMock.getMockImplementation();
    const pending = Promise.withResolvers<Response>();
    const path = `/api/v1/threads/${thread.id}/comments`;
    fetchMock.mockImplementation(async (url, init) => {
      if (url !== path) return fallback?.(url, init) ?? Response.error();
      thread.comments.push(...reviewComment().comments);
      return pending.promise;
    });
    mount(`/r/${id}?tab=comments`);
    fireEvent.click(await screen.findByRole("button", { name: "Adopt" }));
    const field = screen.getByRole("textbox", { name: "Reply" });
    fireEvent.change(field, { target: { value: "Check again" } });
    const save = screen.getByRole<HTMLButtonElement>("button", { name: "Save comment" });
    if (focus === "button") act(() => save.focus());
    act(() => {
      save.click();
      // Simulate the blur when the browser disables the focused submit button.
      if (focus === "button") save.blur();
    });
    await waitFor(() => expect(thread.comments).toHaveLength(2));
    act(() => Events.opened[0]?.emit("thread", { reviewId: id, revision: 1, threadId: thread.id }));
    const reply = await screen.findByText("Check again", { selector: ".em-comment__body" });
    expect(document.activeElement).toBe(field);
    const destination =
      focus === "elsewhere" ? screen.getByRole("tab", { name: /^Comments/ }) : reply.closest("article");
    if (focus === "elsewhere") act(() => destination?.focus());
    await act(async () => pending.resolve(new Response(null, { status: 201 })));
    await waitFor(() => expect(field.isConnected).toBe(false));
    await waitFor(() => expect(document.activeElement === destination).toBe(true));
  },
);

test.each([false, true])("Resume and save a reply under Dismissed (focus moved=%s)", async (move) => {
  const thread = opinionThread("Routes", "Review routing", reviewComment());
  openingRevision({ threads: [thread] });
  const fallback = fetchMock.getMockImplementation();
  const path = `/api/v1/threads/${thread.id}`;
  fetchMock.mockImplementation(async (url, init) => {
    if (url === `${path}/resolve`) {
      thread.state = "resolved";
      return new Response(null, { status: 204 });
    }
    if (url === `${path}/comments`) {
      thread.state = "open";
      const commentId = crypto.randomUUID();
      thread.comments.push({
        id: commentId,
        author: "user",
        body: JSON.parse(String(init?.body)).body,
        sent: false,
        sentOn: null,
      });
      return Response.json({ commentId }, { status: 201 });
    }
    return fallback?.(url, init) ?? Response.error();
  });
  mount(`/r/${id}?tab=comments`);
  fireEvent.click(await screen.findByRole("button", { name: "Adopt" }));
  const text = "I agree with this comment. Please address it. Check redirects too.";
  fireEvent.change(screen.getByRole("textbox", { name: "Reply" }), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  await screen.findByText("Comment dismissed");
  const fold = (await screen.findByText("Dismissed (1)")).closest("details");
  expect(fold?.open).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Resume" }));
  await waitFor(() => expect(screen.getByText("Dismissed (1)").closest("details")?.open).toBe(true));
  const reply = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Reply" });
  expect(reply.closest("details")?.open).toBe(true);
  expect(reply.value).toBe(text);
  expect(document.activeElement).toBe(reply);
  fireEvent.keyDown(reply, { key: "Escape" });
  fireEvent.click(screen.getByText("Dismissed (1)"));
  fireEvent.click(screen.getByRole("button", { name: "Resume" }));
  const again = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Reply" });
  expect(again.closest("details")?.open).toBe(true);
  expect(again.value).toBe(text);
  const elsewhere = screen.getByRole("tab", { name: /^Comments/ });
  fireEvent.click(screen.getByRole("button", { name: "Save comment" }));
  if (move) act(() => elsewhere.focus());
  const saved = await screen.findByText(text, { selector: ".em-comment__body" });
  expect(document.activeElement === (move ? elsewhere : saved.closest("article"))).toBe(true);
  expect(screen.queryByText("Dismissed (1)")).toBeNull();
  expect(screen.getByRole("button", { name: "Resolve" })).toBeTruthy();
  expect(listDrafts(id)).toEqual([]);
});

test.each([1280, 390].flatMap((size) => [false, true].map((move) => ({ size, move }))))(
  "Undo in a passage returns to the restored chip without reopening it at $size px (moved=$move)",
  async ({ size, move }) => {
    width = size;
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([
      new DOMRect(0, 100, 200, 20),
    ] as unknown as DOMRectList);
    const thread = opinionThread("Routes", "Check the seeds", {
      ...reviewComment(),
      target: draftTarget,
      placement: { status: "placed", location: { kind: "writeup-span", blockId: draftBlock.id, start: 8, end: 12 } },
    });
    openingRevision({
      threads: [thread],
      writeupEmpty: false,
      writeup: { sections: [{ key: "overview", label: "Overview", topic: null, blocks: [draftBlock] }] },
    });
    const fallback = fetchMock.getMockImplementation();
    const path = `/api/v1/threads/${thread.id}`;
    fetchMock.mockImplementation(async (url, init) => {
      if (url !== `${path}/resolve` && url !== `${path}/reopen`) return fallback?.(url, init) ?? Response.error();
      thread.state = url.endsWith("/resolve") ? "resolved" : "open";
      return new Response(null, { status: 204 });
    });
    mount(`/r/${id}?tab=writeup`);
    const chip = await screen.findByRole("button", { name: "1 from a contributor" });
    fireEvent.click(chip);
    const dialog = screen.getByRole("dialog", { name: "Comment thread" });
    const dismiss = within(dialog).getByRole("button", { name: "Dismiss" });
    act(() => dismiss.focus());
    fireEvent.click(dismiss);
    const undo = await screen.findByRole("button", { name: "Undo" });
    await waitFor(() => {
      expect(dialog.isConnected).toBe(false);
      expect(document.activeElement?.matches(".em-reading-column")).toBe(true);
    });
    expect(chip.isConnected).toBe(false);
    const elsewhere = screen.getByRole(size < 768 ? "link" : "tab", { name: "Writeup" });
    act(() => undo.focus());
    fireEvent.click(undo);
    if (move) act(() => elsewhere.focus());
    const restored = await screen.findByRole("button", { name: "1 from a contributor" });
    await waitFor(() => expect(document.activeElement === (move ? elsewhere : restored)).toBe(true));
    expect(screen.queryByRole("dialog", { name: "Comment thread" })).toBeNull();
  },
);

test("Dismiss and r resolve one opinion, focus its neighbour and support Undo and Restore", async () => {
  const thread = opinionThread("Routes", "Review routing", reviewComment());
  const other = opinionThread("Storage", "Check storage", reviewComment());
  openingRevision({ threads: [thread, other] });
  const fallback = fetchMock.getMockImplementation();
  const path = `/api/v1/threads/${thread.id}`;
  fetchMock.mockImplementation(async (url, init) => {
    if (url !== `${path}/resolve` && url !== `${path}/reopen`) return fallback?.(url, init) ?? Response.error();
    thread.state = url.endsWith("/resolve") ? "resolved" : "open";
    return new Response(null, { status: 204 });
  });
  mount(`/r/${id}?tab=comments`);
  for (const action of ["Undo", "Restore"]) {
    const card = (await screen.findByText("Review routing")).closest("article");
    if (!card) throw new Error("Missing opinion card");
    const button = within(card).getByRole("button", {
      name: "Dismiss",
    });
    act(() => button.focus());
    if (action === "Undo") fireEvent.click(button);
    else expect(fireEvent.keyDown(button, { key: "r" })).toBe(false);
    const summary = await screen.findByText("Dismissed (1)");
    expect(summary.closest("details")?.open).toBe(false);
    expect(screen.getByText("Review routing").closest("details")).toBe(summary.closest("details"));
    expect(screen.getByText("Check storage").closest("details")).toBeNull();
    await screen.findByText("Comment dismissed");
    await waitFor(() => expect(document.activeElement?.id).toBe(`thread-${other.id}`));
    if (action === "Restore") fireEvent.click(summary);
    const reopen = screen.getByRole("button", { name: action });
    act(() => reopen.focus());
    fireEvent.click(reopen);
    await waitFor(() => expect(screen.queryByText("Dismissed (1)")).toBeNull());
    const group = within(screen.getByRole("region", { name: "Whole review" }));
    const restored = group.getByText("Review routing");
    expect(restored.closest("details")).toBeNull();
    if (action === "Restore") expect(document.activeElement).toBe(restored.closest("article"));
  }
  for (const name of ["resolve", "reopen"])
    expect(
      fetchMock.mock.calls.filter(([url, init]) => url === `${path}/${name}` && init?.method === "POST"),
    ).toHaveLength(2);
});

test.each(["Restore", "Undo"])(
  "%s follows the only opinion into its group unless the reader moves focus",
  async (action) => {
    const thread = opinionThread("Routes", "Review routing", reviewComment());
    openingRevision({ threads: [thread] });
    const fallback = fetchMock.getMockImplementation();
    const path = `/api/v1/threads/${thread.id}`;
    fetchMock.mockImplementation(async (url, init) => {
      if (url !== `${path}/resolve` && url !== `${path}/reopen`) return fallback?.(url, init) ?? Response.error();
      thread.state = url.endsWith("/resolve") ? "resolved" : "open";
      return new Response(null, { status: 204 });
    });
    mount(`/r/${id}?tab=comments`);
    await screen.findByText("1 from a contributor", { selector: "summary" });
    const elsewhere = screen.getByRole("tab", { name: /^Comments/ });
    for (const move of [true, false]) {
      const dismiss = within(screen.getByRole("region", { name: "Whole review" })).getByRole("button", {
        name: "Dismiss",
      });
      act(() => dismiss.focus());
      fireEvent.click(dismiss);
      await screen.findByText("Comment dismissed");
      const summary = await screen.findByText("Dismissed (1)");
      summary.tabIndex = 0;
      act(() => summary.focus());
      if (action === "Restore") fireEvent.click(summary);
      const button = screen.getByRole("button", { name: action });
      act(() => button.focus());
      // Let a frame run before the query observer's next task can commit the replacement.
      const frame = vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((callback) => {
        queueMicrotask(() => callback(performance.now()));
        return 1;
      });
      fireEvent.click(button);
      if (move) act(() => elsewhere.focus());
      await waitFor(() => expect(summary.isConnected).toBe(false));
      const card = screen.getByText("Review routing").closest("article");
      expect(card?.closest("section")?.getAttribute("aria-label")).toBe("Whole review");
      if (move) expect(document.activeElement === elsewhere).toBe(true);
      else expect(document.activeElement?.id).toBe(card?.id);
      frame.mockRestore();
    }
  },
);

test.each(["Delete all", "remote clear"])(
  "%s leaves deleted-thread replies available to copy and discard",
  async (action) => {
    const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    const thread = opinionThread("Routes", "Review routing");
    const prefilled = opinionThread("Routes", "Second point", reviewComment());
    const threads = [thread, prefilled];
    const text = "Keep this reply.\nSecond line.\nInclude the last line too.";
    saveDraft(draftKey(id, thread.target, thread.id), text);
    withDiff(threads);
    const fallback = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (url, init) => {
      if (!url.endsWith("/contributors/clear")) return fallback?.(url, init) ?? Response.error();
      threads.length = 0;
      return Response.json({ deleted: 2 });
    });
    mount(`/r/${id}?tab=comments`);
    const summary = await screen.findByText("2 from a contributor", { selector: "summary" });
    fireEvent.click(screen.getByRole("button", { name: "Adopt" }));
    expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();
    if (action === "Delete all") {
      fireEvent.click(summary);
      fireEvent.click(screen.getByRole("button", { name: "Delete all…" }));
      fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete all" }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    } else {
      threads.length = 0;
      fetchMock.mockClear();
      act(() => Events.opened[0]?.emit("thread", { reviewId: id, revision: 1, threadId: thread.id }));
      await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => url === "/api/v1/reviews")).toBe(true));
    }
    await waitFor(() => expect(summary.isConnected).toBe(false));
    const drafts = within(screen.getByRole("region", { name: "Unsaved comments" }));
    expect(drafts.queryAllByRole("button", { name: "Resume" })).toHaveLength(0);
    expect(listDrafts(id)).toMatchObject([{ threadId: thread.id }]);
    expect(drafts.getByText(text, { collapseWhitespace: false }).closest("p")?.className).not.toContain("line-clamp");
    fireEvent.click(drafts.getByRole("button", { name: "Copy text" }));
    await drafts.findByText("Text copied");
    expect(copy).toHaveBeenCalledWith(text);
    fireEvent.click(drafts.getByRole("button", { name: "Discard" }));
    expect(listDrafts(id)).toEqual([]);
  },
);

test("a tab missing the thread keeps a stored reply equal to the Adopt sentence", async () => {
  const key = draftKey(id, draftTarget, id);
  const sentence = "I agree with this comment. Please address it.";
  mount(`/r/${id}?tab=comments`);
  await screen.findByText("No comments yet.");
  localStorage.setItem(key, sentence);
  act(() => window.dispatchEvent(new StorageEvent("storage", { key, newValue: sentence, storageArea: localStorage })));
  expect(localStorage.getItem(key)).toBe(sentence);
  expect(screen.getByText(sentence)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Copy text" })).toBeTruthy();
});

test.each([1, 2])(
  "a deleted reply keeps Copy text, Discard and focus through a refetch on revision %i",
  async (seq) => {
    newest = 2;
    const thread = opinionThread("Routes", "Hidden point", reviewComment());
    const missing = opinionThread("Routes", "Deleted point", reviewComment());
    const removed = draftKey(id, missing.target, missing.id);
    const text = "Keep this reply";
    saveDraft(draftKey(id, thread.target, thread.id), "Reply to a hidden contributor");
    saveDraft(removed, text);
    localStorage.setItem(
      hiddenContributorsKey,
      JSON.stringify([[id, contributorKey({ name: "Workshop", label: "Routes" })]]),
    );
    openingRevision({ threads: [thread] });
    mount(`/r/${id}?rev=${seq}&tab=comments`);
    await screen.findByText(/1 hidden/, { selector: "summary" });
    const drafts = within(screen.getByRole("region", { name: "Unsaved comments" }));
    const article = within(drafts.getByText(text).closest("article") as HTMLElement);
    const copy = article.getByRole("button", { name: "Copy text" });
    const discard = article.getByRole("button", { name: "Discard" });
    expect(drafts.getByRole("button", { name: "Resume" }).closest("article")?.textContent).toContain(
      "Reply to a hidden",
    );
    const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    act(() => copy.focus());
    fireEvent.click(copy);
    await article.findByText("Text copied");
    expect(write).toHaveBeenCalledWith(text);
    const response = Promise.withResolvers<Response>();
    const queryKey = ["revision", id, seq];
    fetchMock.mockImplementationOnce(() => response.promise);
    await act(async () => {
      void client.invalidateQueries({ queryKey });
      // Let the query observer deliver the fetching state before the response arrives.
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(client.isFetching({ queryKey })).toBe(1);
    expect(document.activeElement === copy).toBe(true);
    expect(article.getByRole("button", { name: "Copied" })).toBe(copy);
    expect(article.getByRole("button", { name: "Discard" })).toBe(discard);
    await act(async () => {
      response.resolve(Response.json({ ...revision, seq, threads: [thread] }));
      await queriesIdle();
    });
    expect(document.activeElement === copy).toBe(true);
    fireEvent.click(discard);
    expect(localStorage.getItem(removed)).toBeNull();
  },
);

test.each([true, false])("Delete all confirms one contributor and preserves replies (failure=%s)", async (fails) => {
  const first = opinionThread("Routes", "First", reviewComment());
  const mixed = opinionThread("Routes", "Second", reviewComment());
  mixed.comments.push(...reviewComment().comments);
  const other = opinionThread("Storage", "Other point", reviewComment());
  const threads = [first, mixed, other];
  openingRevision({ threads });
  const fallback = fetchMock.getMockImplementation();
  const path = `/api/v1/reviews/${id}/contributors/clear`;
  fetchMock.mockImplementation(async (url, init) => {
    if (url !== path) return fallback?.(url, init) ?? Response.error();
    if (fails) return new Response(null, { status: 409 });
    threads.shift();
    mixed.comments.shift();
    return Response.json({ deleted: 2 });
  });
  mount(`/r/${id}?tab=comments`);
  fireEvent.click(await screen.findByText("3 from 2 contributors", { selector: "summary" }));
  const row = screen.getByText("Routes", { selector: "details bdi" }).closest("li");
  if (!row) throw new Error("Missing contributor row");
  fireEvent.click(within(row).getByRole("button", { name: "Delete all…" }));
  const dialog = await screen.findByRole("alertdialog", { name: /Delete all comments/ });
  expect(dialog.textContent).toContain("Your own replies stay");
  expect(dialog.textContent).toContain("Picks you followed stay.");
  expect(dialog.textContent).toContain("Workshop calls itself “Routes”");
  expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(fetchMock.mock.calls.some(([url]) => url === path)).toBe(false);
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete all" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(fetchMock).toHaveBeenCalledWith(
    path,
    expect.objectContaining({ method: "POST", body: JSON.stringify({ name: "Workshop", label: "Routes" }) }),
  );
  if (fails) {
    expect(await screen.findByText("The request failed. Try again.")).toBeTruthy();
    expect(screen.getByText("First")).toBeTruthy();
  } else {
    expect(screen.queryByText("First")).toBeNull();
    expect(screen.queryByText("Second")).toBeNull();
  }
  expect(screen.getByText("Other point")).toBeTruthy();
  expect(screen.getByText("Check again")).toBeTruthy();
});

test.each(["copy", "diff", "reply"])("a dismissed contributor link opens its fold in Comments (%s)", async (kind) => {
  const thread = opinionThread("Routes", "Dismissed route");
  thread.state = "resolved";
  withDiff([thread]);
  localStorage.setItem(
    hiddenContributorsKey,
    JSON.stringify([[id, contributorKey({ name: "Workshop", label: "Routes" })]]),
  );
  const link =
    kind === "copy"
      ? `tab=comments&from=1#thread-${thread.id}`
      : kind === "diff"
        ? `tab=diff#diff-thread-${thread.id}`
        : `tab=comments&thread=${thread.id}`;
  const { history } = mount(`/r/${id}?${link}`);
  const summary = await screen.findByText("Dismissed (1)");
  await waitFor(() => expect(history.location.hash).toBe(`#thread-${thread.id}`));
  expect(history.location.search).toContain("tab=comments");
  expect(summary.closest("details")?.open).toBe(true);
  expect(screen.getByText("Dismissed route").closest("details")).toBe(summary.closest("details"));
  expect(screen.getByRole("button", { name: "Restore" })).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: "Reply" })).toBeNull();
  expect(screen.getByRole("tab", { name: "Comments" })).toBeTruthy();
});

test("a hidden contributor link reveals only the addressed thread through the diff redirect", async () => {
  const thread = opinionThread("Routes", "Linked route");
  withDiff([thread, opinionThread("Routes", "Another route")]);
  localStorage.setItem(
    hiddenContributorsKey,
    JSON.stringify([[id, contributorKey({ name: "Workshop", label: "Routes" })]]),
  );
  const { history } = mount(`/r/${id}?tab=comments&from=1#thread-${thread.id}`);
  await waitFor(() => expect(history.location.hash).toBe(`#diff-thread-${thread.id}`));
  await waitFor(() => expect(history.location.search).toContain("tab=diff"));
  await within(screen.getByTestId("diff-pane")).findByText("Linked route");
  expect(screen.queryByText("Another route")).toBeNull();
  fireEvent.click(screen.getByRole("tab", { name: /Comments/ }));
  await screen.findByText("2 from a contributor · 2 hidden", { selector: "summary" });
  expect(screen.queryByText("Linked route")).toBeNull();
});

test.each(["markdown", "source"] as const)("%s documents show only visible second opinions", async (kind) => {
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([
    new DOMRect(0, 100, 200, 20),
  ] as unknown as DOMRectList);
  const block = { ...draftBlock, id: "doc-12345678-12345678", section: "doc-12345678" };
  const path = kind === "markdown" ? "plan.md" : "notes.log";
  const source = { kind: "source-lines", path, start: 1, end: 1 } as const;
  const base: ThreadView = {
    ...diffThread,
    target:
      kind === "markdown"
        ? { ...draftTarget, kind: "doc-span", path, blockId: block.id }
        : { ...source, lines: [block.text], before: [], after: [] },
    placement: {
      status: "placed",
      location: kind === "markdown" ? { kind: "doc-span", path, blockId: block.id, start: 8, end: 12 } : source,
    },
  };
  openingRevision({
    docs: [
      kind === "markdown"
        ? { kind, path, blocks: [block] }
        : { kind, path, language: "text", lines: [[{ text: block.text }]] },
      { kind: "markdown", path: "other.md", blocks: [] },
    ],
    threads: [
      opinionThread("Routes", "Check the seeds", base),
      opinionThread("Storage", "Hidden feedback", base),
      { ...opinionThread("Routes", "Dismissed feedback", base), state: "resolved" },
    ],
  });
  localStorage.setItem(
    hiddenContributorsKey,
    JSON.stringify([[id, contributorKey({ name: "Workshop", label: "Storage" })]]),
  );
  mount(`/r/${id}?tab=docs&doc=${path}`);
  fireEvent.click(await screen.findByRole("button", { name: "Docs" }));
  const menu = within(await screen.findByRole("dialog", { name: "Docs" }));
  expect(menu.getByRole("button", { name: /0 open comments 1 from a contributor/ })).toBeTruthy();
  fireEvent.click(menu.getByRole("button", { name: "Close" }));
  if (kind === "markdown") {
    fireEvent.click(await screen.findByRole("button", { name: "1 from a contributor" }));
    const stepper = screen.getByRole("navigation", { name: "Comment navigation" });
    expect(within(stepper).getByRole("status").textContent).toBe("1 of 1");
  }
  expect((await screen.findByText("Check the seeds")).closest("[data-contributor-only]")).toBeTruthy();
  expect(screen.queryByText("Hidden feedback")).toBeNull();
  expect(screen.queryByText("Dismissed feedback")).toBeNull();
});

test("HTML opinion highlights and document counts omit hidden and dismissed threads", async () => {
  const base: ThreadView = {
    ...diffThread,
    target: htmlTarget,
    placement: { status: "placed", location: { kind: "html-span", path: "seed.html", start: 0, end: 4 } },
  };
  const shown = opinionThread("Routes", "Show route", base);
  const hidden = opinionThread("Storage", "Hide storage", base);
  const dismissed = opinionThread("Routes", "Dismissed route", base);
  dismissed.state = "resolved";
  openingRevision({
    docs: [{ kind: "html", path: "seed.html", contentUrl: "/content/synthetic/seed.html" }],
    threads: [shown, hidden, dismissed],
  });
  localStorage.setItem(
    hiddenContributorsKey,
    JSON.stringify([[id, contributorKey({ name: "Workshop", label: "Storage" })]]),
  );
  mount(`/r/${id}?tab=docs&doc=seed.html`);
  const button = await screen.findByRole("button", { name: "Comments (0), 1 from a contributor" });
  const frame = document.querySelector<HTMLIFrameElement>('iframe[title="seed.html"]');
  if (!frame) throw new Error("Missing HTML frame");
  const post = vi.fn();
  Object.defineProperty(frame, "contentWindow", { value: { postMessage: post } });
  fireEvent(window, new MessageEvent("message", { source: frame.contentWindow, data: { type: "recense:ready" } }));
  await waitFor(() =>
    expect(post).toHaveBeenCalledWith(
      { type: "recense:highlight", anchors: [{ threadId: shown.id, quote: "seed", prefix: "", suffix: "" }] },
      "*",
    ),
  );
  fireEvent.click(button);
  const sheet = within(await screen.findByRole("dialog", { name: "Comments" }));
  expect(sheet.getByText("Show route")).toBeTruthy();
  expect(sheet.queryByText("Hide storage")).toBeNull();
  expect(sheet.queryByText("Dismissed route")).toBeNull();
});

async function openRows(
  kinds: Parameters<typeof needsYouFixture>[0],
  prepare?: (rows: Awaited<ReturnType<typeof needsYouFixture>>) => void,
  tab = "writeup",
  questionSet?: RevisionView["questionSet"],
) {
  const rows = await needsYouFixture(kinds);
  prepare?.(rows);
  const refresh = () => {
    const unsentCount = rows.threads.flatMap((t) => t.comments).filter((c) => c.author === "user" && !c.sent).length;
    const needsYouCount = rows.view().writeup.needsYou?.filter((row) => row.question?.open).length ?? null;
    review = { ...item, unsentCount, needsYouCount, pendingSend: false };
  };
  refresh();
  openingRevision(() => ({ ...rows.view(), writeupEmpty: false, questionSet }));
  const fallback = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, init) => {
    if (init?.method === "DELETE" || (init?.body && init.method)) {
      const result = rows.write(path, init.method, String(init.body ?? "{}"));
      refresh();
      return result;
    }
    return fallback?.(path, init) as Promise<Response>;
  });
  return { ...rows, ...mount(`/r/${id}?tab=${tab}`) };
}

async function pressChoice(button: HTMLElement, pressed: boolean) {
  fireEvent.click(button);
  await waitFor(() => {
    expect(button.getAttribute("aria-pressed")).toBe(String(pressed));
    expect(button.getAttribute("aria-disabled")).not.toBe("true");
  });
}

const platformDecision = {
  kind: "decide" as const,
  options: [
    { id: "both", label: "Both platforms", recommended: true as const },
    { id: "east", label: "East only" },
  ],
};

test("a decision replaces and clears a single pick, keeping a saved note", async () => {
  const { writes, threads } = await openRows([platformDecision, "accept"]);
  const both = await screen.findByRole("button", { name: /Both platforms Recommended/ });
  const east = askButton("East only");
  const row = within(both.parentElement as HTMLElement);
  expect(row.getAllByRole("button", { pressed: false })).toEqual([both, east]);
  expect(row.getByRole("button", { name: "Comment" })).toBeTruthy();
  expect(askButton("Accept")).toBeTruthy();
  expect(askButton("Decline")).toBeTruthy();
  const badgeLine = both.parentElement?.lastElementChild;
  expect(badgeLine?.classList.contains("basis-full")).toBe(true);
  expect(badgeLine?.classList.contains("min-h-5")).toBe(true);
  await pressChoice(both, true);
  expect(row.getByText("Unsent").parentElement).toBe(badgeLine);
  await pressChoice(east, true);
  expect(both.getAttribute("aria-pressed")).toBe("false");
  await pressChoice(east, false);
  expect(writes.map((write) => write.method)).toEqual(["POST", "PATCH", "DELETE"]);
  expect(threads).toHaveLength(0);
  fireEvent.click(row.getByRole("button", { name: "Comment" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Note" }), { target: { value: "Try the west platform." } });
  fireEvent.click(askButton("Save note"));
  await row.findByRole("button", { name: "Edit note" });
  expect(writes.at(-1)?.payload.answer.choices).toEqual([]);
  await pressChoice(both, true);
  await pressChoice(both, false);
  expect(threads[0]?.comments).toMatchObject([{ body: "Try the west platform.", answer: { choices: [] } }]);
  expect(askButton("Approve revision 1").disabled).toBe(true);
});

test("a nonrecommended Needs you pick needs Send and shows its label afterwards", async () => {
  const { threads } = await openRows([platformDecision]);
  await pressChoice(await screen.findByRole("button", { name: "East only" }), true);
  const approve = askButton("Approve revision 1");
  expect(approve.disabled).toBe(true);
  expect(document.getElementById(approve.getAttribute("aria-describedby") ?? "")?.textContent).toBe(
    "Send your answers under Needs you first. The agent has to act on them.",
  );
  fireEvent.click(askButton("Send 1 answer"));
  await screen.findByRole("button", { name: "Change answer" });
  expect(threads[0]?.comments[0]?.sentOn).toBe(1);
  expect(screen.getByText("East only").tagName).toBe("BDI");
  expect(screen.queryByText("Accepted")).toBeNull();
});

const openRecommendation = "For an open row with a recommended option, the agent goes with that option.";

test.each([true, false])(
  "Needs you approval explains an open recommendation only when present (%s)",
  async (recommended) => {
    const options = recommended
      ? platformDecision.options
      : platformDecision.options.map(({ id, label }) => ({ id, label }));
    const { writes } = await openRows([{ kind: "decide", options }]);
    fireEvent.click(await screen.findByRole("button", { name: "Approve revision 1" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent?.includes(openRecommendation)).toBe(recommended);
    fireEvent.click(within(dialog).getByRole("button", { name: "Approve" }));
    await waitFor(() =>
      expect(writes.at(-1)?.payload).toEqual(
        recommended ? { revision: 1, kind: "approve", optionsShown: true } : { revision: 1, kind: "approve" },
      ),
    );
  },
);

test("Needs you approval explains why two unsent recommendations need Send", async () => {
  await openRows([platformDecision], ({ add }) => {
    const thread = add("decide");
    const first = thread.comments[0];
    if (!first) throw new Error("Missing draft");
    thread.comments.push({ ...first, id: crypto.randomUUID() });
  });
  const approve = await screen.findByRole<HTMLButtonElement>("button", { name: "Approve revision 1" });
  expect(approve.disabled).toBe(true);
  expect(document.getElementById(approve.getAttribute("aria-describedby") ?? "")?.textContent).toBe(
    "Send your answers under Needs you first. The agent has to act on them.",
  );
});

test("approval includes a recommended decision without a note", async () => {
  const { writes } = await openRows([platformDecision]);
  await pressChoice(await screen.findByRole("button", { name: /Both platforms Recommended/ }), true);
  fireEvent.click(askButton("Approve revision 1"));
  const dialog = within(await screen.findByRole("alertdialog"));
  expect(dialog.getByText("Your answer to 1 row goes out with the approval.")).toBeTruthy();
  expect(dialog.queryByText(openRecommendation)).toBeNull();
  fireEvent.click(dialog.getByRole("button", { name: "Approve" }));
  await screen.findByRole("button", { name: "Change answer" });
  expect(screen.getByText("Both platforms")).toBeTruthy();
  expect(writes.at(-1)?.payload).toEqual({ revision: 1, kind: "approve" });
});

test.each(["both", "west"])(
  "an older Needs you row shows a saved label it cannot resubmit (viewed id %s)",
  async (optionId) => {
    const rows = await needsYouFixture([platformDecision]);
    rows.add("decide", false, "Keep the evening service.");
    const current = rows.view();
    const previous = structuredClone(current);
    const option = previous.writeup.needsYou?.[0]?.options?.[0];
    if (!option) throw new Error("Missing option");
    option.id = optionId;
    option.label = "West only";
    newest = 2;
    review = { ...item, unsentCount: 1 };
    openingRevision({ ...current, writeupEmpty: false }, { ...previous, writeupEmpty: false });
    mount(`/r/${id}?rev=1&tab=writeup`);
    const west = await screen.findByRole("button", { name: /West only Recommended/ });
    const row = within(west.closest("dd") as HTMLElement);
    expect(row.getByText("Both platforms").tagName).toBe("BDI");
    expect(row.getAllByRole("button", { pressed: false })).toHaveLength(2);
    expect(row.getByRole("button", { name: "Edit note" }).getAttribute("aria-disabled")).toBe("true");
    await row.findByText("Open revision 2 to change this answer.");
    fireEvent.click(screen.getByRole("tab", { name: /^Comments/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Edit comment" }), { target: { value: "Count again." } });
    expect(askButton("Save changes").disabled).toBe(true);
    expect(screen.getByText("Open revision 2 to change this answer.")).toBeTruthy();
  },
);

test("a changed Needs you label stays set aside when saving a note", async () => {
  const label = "<b>West only</b>";
  const { writes } = await openRows([platformDecision], ({ add }) => {
    const thread = add("decide");
    thread.questionChanged = true;
    const comment = thread.comments[0];
    if (comment) comment.answer = { choices: [], dropped: [{ id: "both", label }] };
  });
  const both = await screen.findByRole("button", { name: /Both platforms Recommended/ });
  const row = within(both.closest("dd") as HTMLElement);
  expect(row.getAllByRole("button", { pressed: false })).toHaveLength(2);
  expect(row.getByText(/^Set aside:/).querySelector("bdi")?.textContent).toBe(label);
  fireEvent.click(row.getByRole("button", { name: "Comment" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Note" }), { target: { value: "Check both." } });
  fireEvent.click(askButton("Save note"));
  await row.findByRole("button", { name: "Edit note" });
  expect(writes[0]?.payload).toMatchObject({ body: "Check both.", answer: { choices: [] } });
  expect(row.getByText(/^Set aside:/).querySelector("bdi")?.textContent).toBe(label);
  expect(both.getAttribute("aria-pressed")).toBe("false");
});

test("a previous Accept stays Accepted when the decision gains options", async () => {
  await openRows([platformDecision], ({ add }) => {
    const comment = add("decide", true).comments[0];
    if (comment) comment.answer = { choices: [NEEDS_YOU_OPTIONS[0]] };
  });
  await screen.findByText("Accepted");
  fireEvent.click(askButton("Change answer"));
  expect(askButton("East only").getAttribute("aria-pressed")).toBe("false");
});

test("phone decision buttons isolate six full labels as plain text", async () => {
  width = 390;
  const labels = ["<script>", "<img onerror>", "[x](javascript:run())", "`code`", "East", "West"];
  const options = labels.map((label, index) => ({ id: String(index), label: label.padEnd(120, "x") }));
  await openRows([{ kind: "decide", options }]);
  const first = await screen.findByRole("button", { name: options[0]?.label });
  const row = first.closest("dd");
  expect(Array.from(row?.querySelectorAll("button bdi") ?? [], (node) => node.textContent)).toEqual(
    options.map((o) => o.label),
  );
  expect(row?.querySelector("button :is(img, script, a, code)")).toBeNull();
});

test("Needs you row updates a single draft and keeps its note when the choice clears", async () => {
  const { threads, writes } = await openRows(["decide"]);
  const accept = await screen.findByRole("button", { name: "Accept" });
  expect(screen.queryByRole("tab", { name: "Questions" })).toBeNull();
  expect(accept.closest(".em-reading-block")).toBeNull();
  const decline = askButton("Decline");
  const comment = askButton("Comment");
  for (const control of [accept, decline, comment])
    expect(document.getElementById(control.getAttribute("aria-describedby") ?? "")?.textContent).toContain(
      "Keep both platforms open?",
    );
  await pressChoice(accept, true);
  expect(screen.getByRole("heading", { name: "Needs you · 1 of 1 answered" })).toBeTruthy();
  expect(screen.getByText("All 1 answered")).toBeTruthy();
  await pressChoice(decline, true);
  expect(accept.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(comment);
  const note = screen.getByRole("textbox", { name: "Note" });
  expect(document.activeElement).toBe(note);
  fireEvent.change(note, { target: { value: "Wait for <platform> repairs." } });
  fireEvent.click(askButton("Save note"));
  await screen.findByRole("button", { name: "Edit note" });
  await waitFor(() => expect(document.activeElement).toBe(comment));
  expect(threads[0]?.comments).toHaveLength(1);
  expect(writes.map((w) => w.method)).toEqual(["POST", "PATCH", "PATCH"]);
  expect(writes[2]?.payload).toMatchObject({ body: "Wait for <platform> repairs.", answer: { choices: ["no"] } });
  expect(threads[0]?.comments[0]).toMatchObject({
    sent: false,
    body: "Wait for <platform> repairs.",
    answer: { choices: [{ id: "no", label: "Decline" }] },
  });
  await pressChoice(decline, false);
  expect(writes[3]?.payload).toMatchObject({ body: "Wait for <platform> repairs.", answer: { choices: [] } });
  const row = within(accept.closest("dd") as HTMLElement);
  expect(row.getByText("Wait for <platform> repairs.")).toBeTruthy();
  expect(row.getByText("Unsent")).toBeTruthy();
  expect(row.getByRole("button", { name: "Edit note" })).toBe(comment);
  expect(threads[0]?.comments).toHaveLength(1);
});

test("Needs you row retains focus and refuses extra presses until the write settles", async () => {
  const { writes } = await openRows(["confirm-drift"]);
  const accept = await screen.findByRole("button", { name: "Accept" });
  const inboxCount = () => document.querySelector("[data-needs-you-count]")?.textContent;
  await waitFor(() => expect(inboxCount()).toBe("1 decision"));
  const pending = Promise.withResolvers<Response>();
  fetchMock.mockImplementationOnce(() => pending.promise);
  fireEvent.click(accept);
  await waitFor(() => expect(accept.getAttribute("aria-disabled")).toBe("true"));
  expect(accept.hasAttribute("disabled")).toBe(false);
  fireEvent.click(accept);
  fireEvent.click(askButton("Decline"));
  fireEvent.click(askButton("Comment"));
  expect(screen.queryByRole("textbox", { name: "Note" })).toBeNull();
  expect(document.activeElement).toBe(accept);
  pending.resolve(new Response(null, { status: 500 }));
  const row = within(accept.closest("dd") as HTMLElement);
  expect((await row.findByRole("alert")).textContent).toContain("The request failed");
  expect(accept.getAttribute("aria-pressed")).toBe("false");
  expect(writes).toEqual([]);
  expect(document.activeElement).toBe(accept);
  expect(inboxCount()).toBe("1 decision");
  await pressChoice(accept, true);
  await waitFor(() => expect(inboxCount()).toBe("Nothing needs a decision"));
  await pressChoice(accept, false);
  await waitFor(() => expect(inboxCount()).toBe("1 decision"));
  expect(writes.at(-1)?.method).toBe("DELETE");
  expect(row.queryByText("Unsent")).toBeNull();
  expect(screen.getByRole("heading", { name: "Needs you · 0 of 1 answered" })).toBeTruthy();
});

test.each([1280, 390])("Needs you row saves and clears only a written answer at %i px", async (size) => {
  width = size;
  const { writes } = await openRows(["answer"]);
  const opener = await screen.findByRole("button", { name: "Write an answer" });
  const row = within(opener.closest("dd") as HTMLElement);
  expect(row.queryByRole("button", { name: /^(Accept|Decline|Comment)$/ })).toBeNull();
  fireEvent.click(opener);
  const input = await screen.findByRole("textbox", { name: "Write an answer" });
  expect(!!input.closest('[role="dialog"]')).toBe(size === 390);
  fireEvent.change(input, { target: { value: "  " } });
  expect(askButton("Save answer").disabled).toBe(true);
  fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
  expect(writes).toHaveLength(0);
  fireEvent.change(input, { target: { value: "At the library." } });
  fireEvent.click(askButton("Save answer"));
  await waitFor(() => expect(document.activeElement).toBe(opener));
  expect(writes[0]?.payload).toEqual({
    revision: 1,
    target: needsYouTarget("answer"),
    body: "At the library.",
    answer: { choices: [] },
  });
  expect(row.getByText("At the library.")).toBeTruthy();
  expect(row.queryByRole("button", { name: /^(Accept|Decline|Comment)$/ })).toBeNull();
  fireEvent.click(askButton("Edit answer"));
  fireEvent.change(await screen.findByRole("textbox", { name: "Edit answer" }), { target: { value: "" } });
  fireEvent.click(askButton("Save answer"));
  await screen.findByRole("button", { name: "Write an answer" });
  expect(writes[1]?.method).toBe("DELETE");
  expect(row.queryByText("At the library.")).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(opener));
});

test("Needs you row reopens a sent written answer without overwriting it", async () => {
  const { threads } = await openRows(["answer"], ({ add }) => add("answer", true, "By the station."));
  fireEvent.click(await screen.findByRole("button", { name: "Change answer" }));
  const opener = askButton("Write an answer");
  expect(document.activeElement).toBe(opener);
  fireEvent.click(opener);
  const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Write an answer" });
  expect(input.value).toBe("");
  fireEvent.change(input, { target: { value: "At the market." } });
  fireEvent.click(askButton("Save answer"));
  await screen.findByText("At the market.");
  expect(screen.getByText("By the station.")).toBeTruthy();
  expect(threads[0]?.comments).toMatchObject([
    { sent: true, body: "By the station." },
    { sent: false, body: "At the market.", answer: { choices: [] } },
  ]);
});

test("Needs you row keeps sent answers and agent replies when changing the answer", async () => {
  const { writes } = await openRows(["accept"], ({ add }) => {
    const thread = add("accept", true, "Add a shelter.");
    thread.comments.push({
      id: crypto.randomUUID(),
      author: "agent",
      body: "Shelter added.",
      html: "<p><em>Shelter added.</em></p>",
      outcome: "fixed",
      sent: false,
      sentOn: null,
    });
  });
  const change = await screen.findByRole("button", { name: "Change answer" });
  expect(screen.getByText("Accepted")).toBeTruthy();
  expect(screen.getByText("Add a shelter.")).toBeTruthy();
  expect(screen.getByText("Fixed")).toBeTruthy();
  expect(screen.getByText("Shelter added.").tagName).toBe("EM");
  expect(screen.queryByRole("button", { name: "Decline" })).toBeNull();
  fireEvent.click(change);
  await pressChoice(askButton("Decline"), true);
  expect(writes[0]?.path).toMatch(/\/threads\/[^/]+\/comments$/);
  expect(screen.getByText("Accepted")).toBeTruthy();
  expect(screen.getByText("Shelter added.")).toBeTruthy();
});

test.each(["choice", "note"])("Needs you keeps focus when clearing a changed %s after a tab switch", async (kind) => {
  const { writes } = await openRows(["decide"], ({ add }) => add("decide", true));
  fireEvent.click(await screen.findByRole("button", { name: "Change answer" }));
  expect(document.activeElement).toBe(askButton("Accept"));
  if (kind === "choice") await pressChoice(askButton("Decline"), true);
  else {
    fireEvent.click(askButton("Comment"));
    fireEvent.change(screen.getByRole("textbox", { name: "Note" }), { target: { value: "Only until May." } });
    fireEvent.click(askButton("Save note"));
    await screen.findByRole("button", { name: "Edit note" });
  }
  fireEvent.click(screen.getByRole("tab", { name: /^Comments/ }));
  await screen.findByText("Needs you · Decide");
  fireEvent.click(screen.getByRole("tab", { name: "Writeup" }));
  const button = await screen.findByRole("button", { name: kind === "choice" ? "Decline" : "Edit note" });
  const row = within(button.closest("dd") as HTMLElement);
  expect(row.getByText("Unsent")).toBeTruthy();
  fireEvent.click(button);
  if (kind === "choice") expect(document.activeElement).toBe(button);
  else {
    const note = screen.getByRole("textbox", { name: "Edit note" });
    expect(document.activeElement).toBe(note);
    fireEvent.change(note, { target: { value: "" } });
    fireEvent.click(askButton("Save note"));
  }
  await waitFor(() => expect(row.queryByText("Unsent")).toBeNull());
  expect(writes.at(-1)?.method).toBe("DELETE");
  expect(document.activeElement).toBe(button);
  expect(askButton(kind === "choice" ? "Decline" : "Comment")).toBe(button);
});

test("Send delivers a Needs you Decline with its note and a plain Accept together", async () => {
  const { writes, threads } = await openRows(["decide", "accept"], ({ add }) => {
    add("accept");
    add("decide", false, "One lift is closed.");
  });
  await pressChoice(
    await screen.findByRole("button", { name: "Decline", description: "Keep both platforms open?" }),
    true,
  );
  fireEvent.click(askButton("Send 2 answers"));
  await screen.findByText("Declined");
  expect(screen.getByText("Accepted")).toBeTruthy();
  expect(screen.getByText("One lift is closed.")).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "Change answer" })).toHaveLength(2);
  expect(writes.at(-1)?.payload).toMatchObject({ kind: "go", revision: 1 });
  expect(threads.map((thread) => thread.comments[0]?.sentOn)).toEqual([1, 1]);
});

test.each([true, false])("Needs you row removed with other rows present=%s has a deletable draft", async (present) => {
  const { writes } = await openRows(present ? ["decide"] : [], ({ add }) => {
    const removed = add("answer", false, "At the museum.");
    const saved = removed.comments[0];
    if (!saved) throw new Error("Missing answer");
    removed.comments.unshift({ ...saved, id: crypto.randomUUID(), body: "At the pier." });
  });
  const card = within(await screen.findByRole("region", { name: /^Needs you/ }));
  expect(card.getByText("No longer asked")).toBeTruthy();
  expect(card.getByText("Answer")).toBeTruthy();
  expect(card.getByText("Where should the bus stop?")).toBeTruthy();
  expect(card.getByText("At the museum.")).toBeTruthy();
  expect(card.getByText("At the pier.")).toBeTruthy();
  expect(card.queryByRole("button", { name: "Accept" }) !== null).toBe(present);
  fireEvent.click(card.getByRole("button", { name: "Delete", description: /At the museum/ }));
  const dialog = await screen.findByRole("alertdialog", { name: "Delete this answer?" });
  expect(within(dialog).getByText("At the museum.")).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(card.getAllByRole("button", { name: "Delete" })).toHaveLength(1));
  expect(writes[0]?.method).toBe("DELETE");
  expect(card.queryByText(/At the museum/)).toBeNull();
  expect(card.getByText("At the pier.")).toBeTruthy();
});

test("a new revision keeps an unchanged Needs you draft and sets aside an Accept on a row changed to Answer", async () => {
  const rows = await needsYouFixture(["decide", "accept"]);
  rows.add("decide");
  rows.add("accept", false, "Keep the evening service.");
  const first = rows.view();
  const second = structuredClone(first);
  const row = second.writeup.needsYou?.[0];
  const thread = second.threads[0];
  const answer = thread?.comments[0]?.answer;
  if (!row || !thread?.needsYou || !answer) throw new Error("Missing proposal");
  row.kind = "answer";
  thread.needsYou.kind = "answer";
  thread.questionChanged = true;
  answer.dropped = answer.choices;
  answer.choices = [];
  newest = 2;
  review = { ...item, unsentCount: 2 };
  openingRevision({ ...second, writeupEmpty: false }, { ...first, writeupEmpty: false });
  mount(`/r/${id}?rev=1&tab=writeup`);
  expect(await screen.findAllByRole("button", { name: "Accept", pressed: true })).toHaveLength(2);
  await chooseRevision(2);
  const write = await screen.findByRole("button", {
    name: "Write an answer",
    description: "Keep both platforms open?",
  });
  const changed = within(write.closest("dd") as HTMLElement);
  expect(changed.getAllByText("Question changed").length).toBeGreaterThan(0);
  expect(changed.getByText(/^Set aside:/).textContent).toBe("Set aside: Accept");
  expect(changed.getByText("Unsent")).toBeTruthy();
  expect(changed.queryByRole("button", { name: /^(Accept|Decline)$/ })).toBeNull();
  const kept = screen.getByRole("button", { name: "Accept", pressed: true });
  expect(within(kept.closest("dd") as HTMLElement).getByText("Keep the evening service.")).toBeTruthy();
  expect(screen.queryByText("No longer asked")).toBeNull();
  expect(askButton("Approve revision 2").disabled).toBe(true);
});

test.each(NEEDS_YOU_OPTIONS)("an older Answer row shows a live unsent $label without thumbs", async (choice) => {
  const rows = await needsYouFixture(["decide"]);
  const answer = rows.add("decide").comments[0]?.answer;
  if (!answer) throw new Error("Missing answer");
  answer.choices = [choice];
  const current = rows.view();
  const middle = structuredClone(current);
  const row = middle.writeup.needsYou?.[0];
  const thread = middle.threads[0];
  if (!row?.question || !thread?.needsYou) throw new Error("Missing row");
  row.kind = "answer";
  thread.needsYou.kind = "answer";
  row.question.open = true;
  newest = 3;
  review = { ...item, unsentCount: 1 };
  openingRevision((seq) => ({ ...(seq === 2 ? middle : current), writeupEmpty: false }));
  mount(`/r/${id}?rev=2&tab=writeup`);
  const card = within(await screen.findByRole("region", { name: /^Needs you/ }));
  expect(card.getByText("Unsent")).toBeTruthy();
  expect(card.getByText(choice.id === "yes" ? "Accepted" : "Declined")).toBeTruthy();
  expect(card.queryByRole("button", { name: /^(Accept|Decline)$/ })).toBeNull();
});

test("revision one does not list a draft on a Needs you row first asked in revision two", async () => {
  const first = await needsYouFixture([]);
  const second = await needsYouFixture(["decide"]);
  const thread = second.add("decide");
  thread.createdOn = 2;
  first.threads.push({ ...thread, placement: { status: "unplaced", reason: "block-gone" } });
  newest = 2;
  review = { ...item, unsentCount: 1 };
  openingRevision({ ...second.view(), writeupEmpty: false }, { ...first.view(), writeupEmpty: false });
  mount(`/r/${id}?rev=1&tab=writeup`);
  await screen.findByText("Reroute the morning service.");
  expect(screen.queryByText("No longer asked")).toBeNull();
  expect(screen.queryByText("Keep both platforms open?")).toBeNull();
  await chooseRevision(2);
  expect(await screen.findByRole("button", { name: "Accept", pressed: true })).toBeTruthy();
});

test("Needs you keeps the Writeup tab for removed answers when the revision omits the writeup", async () => {
  const rows = await needsYouFixture([]);
  rows.add("answer", false, "Beside the harbour.");
  rows.add("decide", false, "Keep the platform lights on.");
  rows.add("accept", true, "Already settled.");
  review = { ...item, unsentCount: 2, kind: "publish" };
  openingRevision({
    writeup: { sections: [] },
    docs: [{ path: "timetable.md", kind: "markdown", blocks: [] }],
    threads: rows.threads,
  });
  mount(`/r/${id}?tab=docs`);
  fireEvent.click(await screen.findByRole("tab", { name: "Writeup" }));
  const card = within(await screen.findByRole("region", { name: "Needs you" }));
  expect(card.getAllByText("No longer asked")).toHaveLength(2);
  expect(card.getByText("Where should the bus stop?")).toBeTruthy();
  expect(card.getByText("Keep both platforms open?")).toBeTruthy();
  expect(card.getAllByRole("button", { name: "Delete" })).toHaveLength(2);
  expect(card.queryByText(/Already settled/)).toBeNull();
  expect(screen.queryByRole("tab", { name: "Questions" })).toBeNull();
});

test("Needs you row approval names the open and accepted rows and explains a blocker", async () => {
  await openRows(["accept", "decide", "answer", "confirm-drift"], ({ add }) => {
    add("accept");
    add("decide");
  });
  const approve = await screen.findByRole<HTMLButtonElement>("button", { name: "Approve revision 1" });
  await waitFor(() => expect(approve.disabled).toBe(false));
  expect(screen.getByRole("heading", { name: "Needs you · 2 of 4 answered" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "2 of 4 answered" })).toBeTruthy();
  fireEvent.click(approve);
  const dialog = await screen.findByRole("alertdialog");
  expect(dialog.textContent).toContain("2 of 4 Needs you rows are still open.");
  expect(dialog.textContent).toContain("Your answers to 2 rows go out with the approval.");
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await pressChoice(screen.getByRole("button", { name: "Accept", description: "Keep the new departure time?" }), true);
  expect(screen.getByRole("heading", { name: "Needs you · 3 of 4 answered" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "3 of 4 answered" })).toBeTruthy();
  fireEvent.click(approve);
  const updated = await screen.findByRole("alertdialog");
  expect(updated.textContent).toContain("1 of 4 Needs you rows is still open.");
  expect(updated.textContent).toContain("Your answers to 3 rows go out with the approval.");
  fireEvent.click(within(updated).getByRole("button", { name: "Cancel" }));
  await pressChoice(screen.getByRole("button", { name: "Decline", description: "Accept the longer journey." }), true);
  expect(approve.disabled).toBe(true);
  expect(document.getElementById(approve.getAttribute("aria-describedby") ?? "")?.textContent).toBe(
    "Send your answers under Needs you first. The agent has to act on them.",
  );
});

test.each(["note", "Accept with a note", "written answer", "ordinary comment"])(
  "Approve explains the blocker alongside a plain Needs you Accept (%s)",
  async (blocker) => {
    await openRows(["accept", "decide", "answer"], ({ add, threads }) => {
      add("accept");
      if (blocker === "ordinary comment") threads.push(reviewComment());
      else if (blocker === "written answer") add("answer", false, "At the east gate.");
      else {
        const note = add("decide", false, "Check the timetable.").comments[0];
        if (!note) throw new Error("Missing note");
        if (blocker === "note") note.answer = { choices: [] };
      }
    });
    const approve = await screen.findByRole<HTMLButtonElement>("button", { name: "Approve revision 1" });
    expect(approve.disabled).toBe(true);
    expect(document.getElementById(approve.getAttribute("aria-describedby") ?? "")?.textContent).toBe(
      blocker === "ordinary comment"
        ? "Send or delete before approving"
        : "Send your answers under Needs you first. The agent has to act on them.",
    );
    expect(askButton(/^Send .*answers?$/).disabled).toBe(false);
  },
);

test("Needs you row approval sends a single Accept and leaves the other row open", async () => {
  const { threads, writes } = await openRows(["decide", "answer"]);
  await pressChoice(await screen.findByRole("button", { name: "Accept" }), true);
  fireEvent.click(askButton("Approve revision 1"));
  const dialog = within(await screen.findByRole("alertdialog"));
  expect(dialog.getByText("1 of 2 Needs you rows is still open.")).toBeTruthy();
  expect(dialog.getByText("Your answer to 1 row goes out with the approval.")).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Approve" }));
  await screen.findByText("Accepted");
  expect(writes.at(-1)?.payload).toEqual({ revision: 1, kind: "approve" });
  expect(threads[0]?.comments[0]?.sentOn).toBe(1);
  expect(screen.getByRole("heading", { name: "Needs you · 1 of 2 answered" })).toBeTruthy();
});

test("the Questions tab and approval count set questions separately from Needs you rows", async () => {
  const fixture = askFixture();
  twoQuestions(fixture);
  await openRows(["decide"], undefined, "writeup", fixture.set);
  await screen.findByRole("button", { name: "Accept" });
  expect(itemTabs().get("Questions 2 open questions")).toBeTruthy();
  fireEvent.click(askButton("Approve revision 1"));
  const dialog = within(await screen.findByRole("alertdialog"));
  expect(dialog.getByText("1 of 1 Needs you row is still open.")).toBeTruthy();
  expect(dialog.getByText("2 questions are unanswered.")).toBeTruthy();
});

test("Comments opens a Needs you row in Writeup and keeps the Questions summary for file answers", async () => {
  const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
  const set = askFixture().set;
  set.questions = set.questions.filter((q) => q.id === "start" || q.id === "water");
  for (const question of set.questions) question.open = false;
  const { history } = await openRows(
    ["decide", "answer"],
    ({ add, threads }) => {
      add("decide", false, "Keep the ramp.");
      add("answer", true, "Beside the station.");
      add("accept", false, "A removed row.");
      threads.push(questionThread("start"), questionThread("water", true));
    },
    "comments",
    set,
  );
  const group = within(await screen.findByRole("region", { name: "Writeup · Needs you" }));
  expect(group.getByText("Needs you · Decide")).toBeTruthy();
  expect(group.getByText("Keep both platforms open?").tagName).toBe("MARK");
  expect(itemTabs().get("Questions")).toBeTruthy();
  const questions = within(screen.getByRole("region", { name: "Questions" }));
  const start = questions.getByText("Question · start").closest("article");
  if (!start) throw new Error("Missing file question thread");
  fireEvent.click(within(start).getByRole("button", { name: "Answer on the card" }));
  expect(await screen.findByText("Start planting?")).toBeTruthy();
  expect(itemTabs().current()).toBe(itemTabs().get("Questions"));
  expect(screen.getByRole("region", { name: "Question 1 of 1" })).toBeTruthy();
  fireEvent.click(askButton("Next"));
  const summary = await screen.findByRole("region", { name: "Question summary" });
  expect(within(summary).getByText("1 answered · 0 for later")).toBeTruthy();
  expect(within(summary).getByText("Answered (1)")).toBeTruthy();
  expect(summary.textContent).toContain("Water now?");
  expect(summary.textContent).not.toMatch(/Keep the ramp|Beside the station|A removed row|No longer asked/);
  fireEvent.click(itemTabs().get(/^Comments/));
  const decision = (await screen.findByText("Needs you · Decide")).closest("article");
  if (!decision) throw new Error("Missing decision thread");
  fireEvent.click(within(decision).getByRole("button", { name: "Answer on the card" }));
  const accept = await screen.findByRole("button", { name: "Accept" });
  expect(history.location.href).toContain("tab=writeup");
  expect(history.location.hash).toContain(accept.getAttribute("aria-describedby"));
  const block = document.getElementById(accept.getAttribute("aria-describedby") ?? "");
  expect(block).toBeTruthy();
  await waitFor(() => expect(scroll.mock.instances).toContain(block));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByText("Beside the station.")).toBeTruthy();
  expect(screen.getByText(/A removed row/)).toBeTruthy();
  expect(loadReadingPosition(readingPositionKey(id, "questions"))?.id).toBe("questions:summary:1");
});

test.each([1280, 390])("Answer on the card focuses the Needs you row once per press at %i px", async (size) => {
  width = size;
  await openRows(["answer", "decide"], ({ add }) => add("decide"), "comments");
  const open = async () => {
    const button = await screen.findByRole("button", { name: "Answer on the card" });
    act(() => button.focus());
    fireEvent.click(button);
    const accept = await screen.findByRole("button", { name: "Accept" });
    expect(button.isConnected).toBe(false);
    expect(document.activeElement).toBe(accept.closest('[tabindex="-1"]'));
  };
  await open();
  const role = size === 390 ? "link" : "tab";
  fireEvent.click(screen.getByRole(role, { name: /^Comments/ }));
  await screen.findByRole("button", { name: "Answer on the card" });
  const writeup = screen.getByRole(role, { name: "Writeup" });
  act(() => writeup.focus());
  fireEvent.click(writeup);
  await screen.findByRole("button", { name: "Accept" });
  expect(document.activeElement).toBe(writeup);
  fireEvent.click(screen.getByRole(role, { name: /^Comments/ }));
  await open();
});

test("Answer on the card focuses an already mounted row on each press and never on a later tab visit", async () => {
  // Keep the Comments action beside the writeup so the destination stays mounted.
  const { Writeup } = writeupView;
  vi.spyOn(writeupView, "Writeup").mockImplementation((props) => (
    <>
      <Writeup {...props} />
      {props.threads[0] && <ThreadCard {...props} thread={props.threads[0]} surface="comments" />}
    </>
  ));
  await openRows(["decide", "accept"], ({ add }) => {
    add("decide");
    add("accept", true);
  });
  const accept = await screen.findByRole("button", { name: "Accept" });
  const row = accept.closest('[tabindex="-1"]');
  fireEvent.click(askButton("Change answer"));
  for (let press = 0; press < 2; press++) {
    const button = askButton("Answer on the card");
    act(() => button.focus());
    fireEvent.click(button);
    await waitFor(() => expect(document.activeElement).toBe(row));
    expect(accept.isConnected).toBe(true);
  }
  fireEvent.click(screen.getByRole("tab", { name: /^Comments/ }));
  await screen.findByRole("region", { name: "Writeup · Needs you" });
  const writeup = screen.getByRole("tab", { name: "Writeup" });
  act(() => writeup.focus());
  fireEvent.click(writeup);
  await screen.findByRole("button", { name: "Accept" });
  expect(document.activeElement).toBe(writeup);
});

test("the Questions tab leaves removed Needs you answers in Comments and out of its summary", async () => {
  const rows = await needsYouFixture([]);
  rows.add("answer", false, "Beside the station.");
  rows.add("accept", true, "Keep the old sign.");
  newest = 2;
  openAsk(1280, "?rev=2", ({ set, threads }) => {
    set.questions = set.questions.filter((q) => q.id === "start");
    threads.push(...rows.threads);
  });
  await screen.findByRole("region", { name: "Question 1 of 1" });
  expect(screen.getByRole("tab", { name: "Questions" }).getAttribute("aria-selected")).toBe("true");
  fireEvent.click(askButton("Later"));
  const summary = await screen.findByRole("region", { name: "Question summary" });
  expect(within(summary).getByText("0 answered · 1 for later")).toBeTruthy();
  expect(summary.textContent).not.toMatch(/Beside the station|Keep the old sign|No longer asked|Answered \(/);
  fireEvent.click(screen.getByRole("tab", { name: /^Comments/ }));
  const previous = (await screen.findByText("Needs you · Answer")).closest("article");
  if (!previous) throw new Error("Missing removed answer");
  expect(previous.textContent).toContain("No longer asked");
  expect(previous.textContent).toContain("Where should the bus stop?");
  expect(previous.textContent).toContain("Beside the station.");
  expect(within(previous).getByRole("button", { name: "Delete" })).toBeTruthy();
  expect(within(previous).queryByRole("button", { name: "Answer on the card" })).toBeNull();
});

test("resuming a removed file question note never opens a Needs you row with the same id", async () => {
  const key = draftKey(id, { kind: "question", path: "round.json", questionId: "decide" });
  saveDraft(key, "Plant after the rain.");
  await openRows(["decide"], undefined, "comments");
  fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
  const summary = within(await screen.findByRole("region", { name: "Question summary" }));
  expect(summary.getByText("No longer asked")).toBeTruthy();
  expect(summary.getByText("Plant after the rain.")).toBeTruthy();
  fireEvent.click(summary.getByRole("button", { name: "Discard" }));
  expect(listDrafts(id)).toHaveLength(0);
});

test("Needs you threads respect Hide resolved, Show in place and the comment jump keys", async () => {
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([
    new DOMRect(0, 100, 200, 20),
  ] as unknown as DOMRectList);
  const { history } = await openRows(
    ["decide", "accept", "answer"],
    ({ add }) => {
      add("answer", false, "At the square.");
      add("accept", true).state = "resolved";
      add("decide");
    },
    "comments",
  );
  const hide = await screen.findByRole("checkbox", { name: "Hide resolved" });
  expect(screen.getByText("Needs you · Accept")).toBeTruthy();
  fireEvent.click(hide);
  expect(screen.queryByText("Needs you · Accept")).toBeNull();
  const first = screen.getByText("Needs you · Decide").closest("article");
  if (!first) throw new Error("Missing row thread");
  fireEvent.click(within(first).getByRole("link", { name: "Show in place" }));
  const dialog = await screen.findByRole("dialog");
  expect(history.location.href).toContain("tab=writeup");
  expect(history.location.hash).toContain(first.id);
  expect(within(dialog).getByText("Needs you · Decide")).toBeTruthy();
  fireEvent.keyDown(document.body, { key: "." });
  expect(within(screen.getByRole("dialog")).getByText("Needs you · Answer")).toBeTruthy();
  fireEvent.keyDown(document.body, { key: "," });
  expect(within(screen.getByRole("dialog")).getByText("Needs you · Decide")).toBeTruthy();
});

test.each([true, false])("Needs you row resumes a local note when present=%s", async (present) => {
  const key = draftKey(id, needsYouTarget("decide"));
  saveDraft(key, "Keep a spare platform.");
  const { history } = await openRows(present ? ["decide"] : [], undefined, "comments");
  fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
  if (present) {
    const note = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Note" });
    expect(note.value).toBe("Keep a spare platform.");
    expect(document.activeElement).toBe(note);
    expect(history.location.href).toContain("tab=writeup");
    expect(history.location.hash).toContain(askButton("Comment").getAttribute("aria-describedby"));
    fireEvent.keyDown(note, { key: "Escape" });
    expect(document.activeElement).toBe(askButton("Comment"));
    expect(askButton("Approve revision 1").disabled).toBe(true);
    expect(listDrafts(id)).toHaveLength(1);
  } else {
    const card = within(await screen.findByRole("region", { name: "Needs you" }));
    expect(screen.queryByRole("textbox", { name: "Comment" })).toBeNull();
    expect(card.getByText("No longer asked")).toBeTruthy();
    expect(card.getByText("Keep a spare platform.")).toBeTruthy();
    expect(card.getAllByRole("button")).toEqual([card.getByRole("button", { name: "Discard" })]);
    fireEvent.click(card.getByRole("button", { name: "Discard" }));
    expect(listDrafts(id)).toHaveLength(0);
  }
});

test("a removed Needs you note scrolls and takes focus once per Resume across tab switches", async () => {
  saveDraft(draftKey(id, needsYouTarget("decide")), "Keep a spare platform.");
  const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
  await openRows([], undefined, "comments");
  const resume = async () => {
    fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
    const entry = (await screen.findByText("No longer asked")).closest('[tabindex="-1"]');
    expect(document.activeElement).toBe(entry);
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(scroll.mock.instances[0]).toBe(entry);
  };
  await resume();
  fireEvent.click(screen.getByRole("tab", { name: /^Comments/ }));
  await screen.findByRole("button", { name: "Resume" });
  const writeup = screen.getByRole("tab", { name: "Writeup" });
  act(() => writeup.focus());
  scroll.mockClear();
  fireEvent.click(writeup);
  await screen.findByText("No longer asked");
  expect(document.activeElement).toBe(writeup);
  expect(scroll).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("tab", { name: /^Comments/ }));
  await resume();
});

test("Needs you row restores a typed note after reload and blocks Send and Approve until saved", async () => {
  const { unmount, writes } = await openRows(["decide"], ({ add }) => add("decide"));
  const decision = await screen.findByRole("button", { name: "Comment" });
  expect(askButton("Approve revision 1").disabled).toBe(false);
  expect(askButton("Send 1 answer").disabled).toBe(false);
  fireEvent.click(decision);
  fireEvent.change(screen.getByRole("textbox", { name: "Note" }), { target: { value: "Only until May." } });
  expect(askButton("Send 1 answer").disabled).toBe(true);
  expect(askButton("Approve revision 1").disabled).toBe(true);
  unmount();
  client.clear();
  window.dispatchEvent(new StorageEvent("storage", { key: null, storageArea: localStorage }));
  mount(`/r/${id}?tab=comments`);
  fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
  const note = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Note" });
  expect(note.value).toBe("Only until May.");
  expect(askButton("Send 1 answer").disabled).toBe(true);
  expect(askButton("Approve revision 1").disabled).toBe(true);
  fireEvent.click(askButton("Save note"));
  await waitFor(() => expect(askButton("Send 1 answer").disabled).toBe(false));
  expect(askButton("Approve revision 1").disabled).toBe(true);
  expect(writes).toMatchObject([
    { method: "PATCH", payload: { body: "Only until May.", answer: { choices: ["yes"] } } },
  ]);
});

test("a phone Needs you row opens Comment and Edit note in a sheet and returns focus", async () => {
  width = 390;
  const { writes } = await openRows(["confirm-drift"]);
  const comment = await screen.findByRole("button", { name: "Comment" });
  expect(screen.queryByRole("link", { name: "Questions" })).toBeNull();
  fireEvent.click(comment);
  const sheet = within(await screen.findByRole("dialog", { name: "Note" }));
  fireEvent.change(sheet.getByRole("textbox"), { target: { value: "Check the school run." } });
  fireEvent.click(sheet.getByRole("button", { name: "Save note" }));
  await waitFor(() => expect(document.activeElement).toBe(comment));
  expect(writes[0]?.payload).toMatchObject({ answer: { choices: [] }, body: "Check the school run." });
  fireEvent.click(askButton("Edit note"));
  const edit = within(await screen.findByRole("dialog", { name: "Edit note" }));
  expect(edit.getByRole<HTMLTextAreaElement>("textbox").value).toBe("Check the school run.");
  fireEvent.click(edit.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(document.activeElement).toBe(comment));
  expect(writes).toHaveLength(1);
});

test("a removed Needs you row note stays in Comments when the new revision only has Questions", async () => {
  saveDraft(draftKey(id, needsYouTarget("decide")), "Keep both platforms.");
  openAsk(1280, "?tab=comments");
  fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
  const drafts = within(screen.getByRole("region", { name: "Unsaved comments" }));
  expect(drafts.getByText("No longer asked")).toBeTruthy();
  expect(drafts.getByText("Keep both platforms.")).toBeTruthy();
  expect(drafts.queryByRole("button", { name: "Resume" })).toBeNull();
  fireEvent.click(drafts.getByRole("button", { name: "Discard" }));
  expect(listDrafts(id)).toHaveLength(0);
  expect(screen.queryByRole("region", { name: "Unsaved comments" })).toBeNull();
  expect(document.activeElement).toBe(document.querySelector("[data-comments-list]"));
});

test("discarding a removed Needs you note focuses Unsaved comments while another draft remains", async () => {
  saveDraft(draftKey(id, needsYouTarget("decide")), "Keep both platforms.");
  saveDraft(draftKey(id, { kind: "review" }), "Check the timetable.");
  openAsk(1280, "?tab=comments");
  const note = (await screen.findByText("Keep both platforms.")).closest("article");
  if (!note) throw new Error("Missing note");
  fireEvent.click(within(note).getByRole("button", { name: "Resume" }));
  const entry = screen.getByText("No longer asked").closest('[tabindex="-1"]');
  if (!(entry instanceof HTMLElement)) throw new Error("Missing removed row");
  fireEvent.click(within(entry).getByRole("button", { name: "Discard" }));
  expect(listDrafts(id)).toHaveLength(1);
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: /Unsaved comments/ }));
});

test("Needs you row preserves a local edit across a choice and typing during save", async () => {
  const { writes } = await openRows(["decide"]);
  fireEvent.click(await screen.findByRole("button", { name: "Comment" }));
  const note = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Note" });
  fireEvent.change(note, { target: { value: "Wait for repairs." } });
  const accept = askButton("Accept");
  await pressChoice(accept, true);
  expect(document.activeElement).toBe(accept);
  expect(note.value).toBe("Wait for repairs.");
  expect(writes[0]?.payload.body).toBe("");
  const gate = Promise.withResolvers<void>();
  const fetch = fetchMock.getMockImplementation();
  if (!fetch) throw new Error("Missing mock");
  fetchMock.mockImplementationOnce(async (path, init) => {
    await gate.promise;
    return fetch(path, init);
  });
  const save = askButton("Save note");
  save.focus();
  fireEvent.click(save);
  await waitFor(() => expect(accept.getAttribute("aria-disabled")).toBe("true"));
  expect(save.disabled).toBe(false);
  expect(save.getAttribute("aria-disabled")).toBe("true");
  expect(document.activeElement).toBe(save);
  fireEvent.click(save);
  note.focus();
  fireEvent.change(note, { target: { value: "Wait for the inspection." } });
  gate.resolve();
  await waitFor(() => expect(accept.getAttribute("aria-disabled")).not.toBe("true"));
  expect(note.value).toBe("Wait for the inspection.");
  fireEvent.click(askButton("Save note"));
  await waitFor(() => expect(listDrafts(id)).toHaveLength(0));
  expect(writes.map((w) => w.payload.body)).toEqual(["", "Wait for repairs.", "Wait for the inspection."]);
});
