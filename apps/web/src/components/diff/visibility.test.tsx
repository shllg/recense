import type { FileDiffProps } from "@pierre/diffs/react";
import type { FileView, RevisionView, Target, ThreadView } from "@recense/contract";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { draftKey, saveDraft } from "../../lib/drafts.ts";
import { createLayoutStore } from "../../lib/layout-store.ts";
import { ToastProvider } from "../ui/Toast.tsx";
import { DiffPane, type DiffPaneProps } from "./DiffPane.tsx";
import { linesTarget } from "./linesTarget.ts";
import { parsePair } from "./parse.worker.ts";
import type { DiffParser } from "./parse-client.ts";

// Keep the actual renderer. Worker transport is exercised separately against the built worker.
const renderer = vi.hoisted(() => ({ props: undefined as FileDiffProps<ReactElement, undefined> | undefined }));
vi.mock("@pierre/diffs/react", async (original) => {
  const actual = await original<typeof import("@pierre/diffs/react")>();
  return {
    ...actual,
    WorkerPoolContextProvider: ({ children }: { children: ReactNode }) => children,
    FileDiff: (props: FileDiffProps<ReactElement, undefined>) => {
      renderer.props = props;
      return <actual.FileDiff {...props} />;
    },
  };
});
const reviewId = "11111111-1111-4111-8111-111111111111";
test.each(["old", "new"] as const)(
  "agent notes use the %s end-line slot before threads, render as text and compose the same range",
  async (side) => {
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    fetchMock.mockImplementation(async (path: string, init?: RequestInit) =>
      init?.method === "POST"
        ? Response.json({}, { status: 201 })
        : new Response(path.endsWith("/old") ? "one\nold\nthree\n" : "one\nnew\nthree\n"),
    );
    const note = {
      id: crypto.randomUUID(),
      side,
      start: 1,
      end: 2,
      summary: "<script>alert(1)</script>",
      rationale: hostileComment,
      ref: "A",
    };
    const location: Target = { ...target, path: side === "old" ? "old.txt" : "new.txt", side };
    const value = file({ notes: [note] });
    await mount(revision([value], [thread("Reviewer thread", location)]));
    near("new.txt");
    const slot = `annotation-${side === "old" ? "deletions" : "additions"}-2`;
    await waitFor(() =>
      expect(document.getElementById(`diff-note-${note.id}`)?.closest("[slot]")?.getAttribute("slot")).toBe(slot),
    );
    const card = document.getElementById(`diff-note-${note.id}`);
    if (!card) throw new Error("Missing card");
    const annotation = card.closest(".em-diff-annotation");
    if (!annotation) throw new Error("Missing annotation");
    expect(annotation.firstElementChild).toBe(card);
    expect(within(card).getByText(note.summary)).toBeTruthy();
    expect(within(card).getByText(note.rationale)).toBeTruthy();
    expect(card.querySelector(".em-card__body")?.querySelector("script,img,svg,[onerror],[onload]")).toBeNull();
    expect(within(card).queryByRole("button", { name: /Reply|Resolve/ })).toBeNull();
    fireEvent.click(within(card).getByRole("button", { name: "Comment on these lines" }));
    const input = await screen.findByRole("textbox", { name: "Comment" });
    expect(input.closest("[slot]")?.getAttribute("slot")).toBe(slot);
    fireEvent.change(input, { target: { value: "Inspect this decision" } });
    fireEvent.click(screen.getByRole("button", { name: "Save comment" }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(true));
    const sent = fetchMock.mock.calls.find(([, init]) => init?.method === "POST")?.[1];
    expect(JSON.parse(String(sent?.body)).target).toMatchObject({ side, start: 1, end: 2, path: location.path });
    fireEvent.click(screen.getByRole("button", { name: "Agent notes" }));
    expect(document.getElementById(`diff-note-${note.id}`)).toBeNull();
    expect(createLayoutStore().getSnapshot().notes).toBe(false);
    expect(screen.getByText("Reviewer thread")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Agent notes" }));
    await waitFor(() =>
      expect(document.getElementById(`diff-note-${note.id}`)?.closest("[slot]")?.getAttribute("slot")).toBe(slot),
    );
  },
);

test("a note on unchanged lines expands collapsed context on both ends of its range", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  const lines = Array.from({ length: 100 }, (_, i) => `line ${i + 1}`);
  fetchMock.mockImplementation(
    async (path: string) =>
      new Response(lines.map((line, i) => (path.endsWith("/new") && i === 94 ? "changed" : line)).join("\n")),
  );
  const note = {
    id: crypto.randomUUID(),
    side: "new" as const,
    start: 40,
    end: 45,
    summary: "Context carries the decision.",
  };
  await mount(revision([file({ notes: [note] })], []));
  near("new.txt");
  await waitFor(() =>
    expect(document.getElementById(`diff-note-${note.id}`)?.closest("[slot]")?.getAttribute("slot")).toBe(
      "annotation-additions-45",
    ),
  );
  const shadow = document.querySelector("diffs-container")?.shadowRoot;
  expect(shadow?.querySelector('slot[name="annotation-additions-45"]')).toBeTruthy();
  expect(shadow?.textContent).toContain("line 40");
});

test.each([
  { noteStart: undefined, firstLine: 90 },
  { noteStart: 98, firstLine: 90 },
  { noteStart: 80, firstLine: 80 },
])(
  "a resumed range draft reveals line $firstLine in collapsed context (note starts at $noteStart)",
  async ({ noteStart, firstLine }) => {
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    const lines = Array.from({ length: 110 }, (_, i) => `line ${i + 1}`);
    const changed = lines.with(99, "changed").join("\n");
    fetchMock.mockImplementation(
      async (path: string) => new Response(path.endsWith("/new") ? changed : lines.join("\n")),
    );
    const value = file({
      notes: noteStart ? [{ id: crypto.randomUUID(), side: "new", start: noteStart, end: 99, summary: "Context" }] : [],
    });
    const range = linesTarget(value, "new", 90, 99, changed);
    if ("error" in range) throw new Error(range.error);
    const key = draftKey(reviewId, range);
    saveDraft(key, "Check this range");
    await mount(revision([value], []), { resume: { key, target: range } });
    near("new.txt");
    await waitFor(() =>
      expect(screen.getByDisplayValue("Check this range").closest('[slot="annotation-additions-99"]')).toBeTruthy(),
    );
    const shadow = document.querySelector("diffs-container")?.shadowRoot;
    expect(shadow?.querySelector(`[data-line="${firstLine}"]`)?.textContent).toBe(`line ${firstLine}`);
  },
);

const hostileComment = "<script>alert(1)</script><img src=x onerror=alert(1)><svg onload=alert(1)>javascript:alert(1)";
const file = (values: Partial<FileView> = {}): FileView => ({
  id: crypto.randomUUID(),
  path: "new.txt",
  oldPath: "old.txt",
  role: "diff",
  status: "renamed",
  topic: "topic",
  order: 0,
  mediaType: "text/plain",
  flag: null,
  hasOld: true,
  hasNew: true,
  ...values,
});
const target: Extract<Target, { kind: "lines" }> = {
  kind: "lines",
  path: "new.txt",
  side: "new",
  start: 2,
  end: 2,
  lines: ["two"],
  before: ["one"],
  after: [],
};
const thread = (body: string, value: Extract<Target, { kind: "lines" | "file" | "topic" }> = target): ThreadView => ({
  id: crypto.randomUUID(),
  target: value,
  placement: { status: "placed", location: value },
  state: "open",
  createdOn: 1,
  comments: [{ id: crypto.randomUUID(), author: "user", body, sent: false, sentOn: null }],
});
const revision = (files: FileView[], threads: ThreadView[], title = "Topic"): RevisionView => ({
  seq: 1,
  base: null,
  head: null,
  main: null,
  viewedTopics: [],
  writeupEmpty: false,
  files,
  threads,
  topics: [{ slug: "topic", title, summary: "", importance: 1 }],
  writeup: { sections: [] },
  docs: [],
  changedBlocks: [],
});
let client: QueryClient;
let callbacks: Map<Element, (entries: Partial<IntersectionObserverEntry>[]) => void>;
let fetchMock: ReturnType<typeof vi.fn>;
const originalBounds = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "getBoundingClientRect");
type PaneProps = Pick<DiffPaneProps, "parser" | "resume">;
function Pane({ parser = parsePair, resume }: PaneProps) {
  const { data } = useQuery<RevisionView>({ queryKey: ["revision", reviewId, 1], staleTime: Infinity, enabled: false });
  return data && <DiffPane reviewId={reviewId} revision={data} parser={parser} resume={resume} />;
}
async function mount(value: RevisionView, props: PaneProps = {}) {
  client.setQueryData(["revision", reviewId, value.seq], value);
  const root = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <Pane {...props} />
      </QueryClientProvider>
    ),
  });
  const router = createRouter({ routeTree: root, history: createMemoryHistory({ initialEntries: ["/"] }) });
  render(<RouterProvider router={router} />, { wrapper: ToastProvider });
  await screen.findByRole("heading", { name: "Diff" });
}
function near(path: string, value = true) {
  const section = screen.getByRole("region", { name: `File ${path}` });
  act(() => callbacks.get(section)?.([{ isIntersecting: value, target: section }]));
}
beforeEach(() => {
  // These visibility tests need a visible pane; zero-width behavior has dedicated coverage.
  const bounds = HTMLElement.prototype.getBoundingClientRect;
  Object.defineProperty(HTMLElement.prototype, "getBoundingClientRect", {
    configurable: true,
    writable: true,
    value(this: HTMLElement) {
      return this.classList.contains("em-diff-pane") ? new DOMRect(0, 0, 600, 600) : bounds.call(this);
    },
  });
  renderer.props = undefined;
  localStorage.clear();
  window.dispatchEvent(new StorageEvent("storage", { key: null, storageArea: localStorage }));
  callbacks = new Map();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      private callback: (entries: Partial<IntersectionObserverEntry>[]) => void;
      constructor(callback: (entries: Partial<IntersectionObserverEntry>[]) => void) {
        this.callback = callback;
      }
      observe(element: Element) {
        callbacks.set(element, this.callback);
      }
      disconnect() {}
    },
  );
  fetchMock = vi.fn(async () => new Response("one\ntwo\n"));
  vi.stubGlobal("fetch", fetchMock);
});

test.each(["before", "after"])("Resolve keeps focus on a line moved into its slot %s the response", async (when) => {
  const pending = Promise.withResolvers<Response>();
  fetchMock.mockImplementation(async (path: string, init?: RequestInit) =>
    init?.method === "POST" ? pending.promise : new Response(path.endsWith("/old") ? "one\nold\n" : "one\ntwo\n"),
  );
  const first = thread("Check the file", { kind: "file", path: "new.txt" });
  first.comments = first.comments.map((comment) => ({ ...comment, sent: true, sentOn: 1 }));
  const next = thread("Check the line");
  await mount(revision([file()], [first, next]));
  const destination = () => screen.getByText("Check the line").closest("article");
  expect(destination()?.closest(".em-diff-discussion")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Resolve" }));
  const finish = async () => {
    await act(async () => pending.resolve(new Response(null, { status: 204 })));
    await screen.findByText("Thread resolved");
  };
  if (when === "after") {
    await finish();
    expect(document.activeElement).toBe(destination());
  }
  near("new.txt");
  await waitFor(() => expect(destination()?.closest("[slot]")).toBeTruthy());
  if (when === "before") await finish();
  expect(document.activeElement).toBe(destination());
});

test("Resolve follows the newly displayed slot order when a diff loads during the request", async () => {
  const pending = Promise.withResolvers<Response>();
  fetchMock.mockImplementation(async (path: string, init?: RequestInit) =>
    init?.method === "POST" ? pending.promise : new Response(path.endsWith("/old") ? "old\nold\n" : "one\ntwo\n"),
  );
  const first = thread("Check the file", { kind: "file", path: "new.txt" });
  first.comments = first.comments.map((comment) => ({ ...comment, sent: true, sentOn: 1 }));
  const one = thread("Line 1", { ...target, start: 1, end: 1 });
  const two = thread("Line 2");
  await mount(revision([file()], [first, two, one]));
  const card = (name: string) => screen.getByText(name).closest("article") as HTMLElement;
  const place = (name: string, top: number) =>
    vi.spyOn(card(name), "getBoundingClientRect").mockReturnValue(new DOMRect(0, top, 300, 80));
  place("Line 2", 100);
  place("Line 1", 200);
  fireEvent.click(screen.getByRole("button", { name: "Resolve" }));
  near("new.txt");
  await waitFor(() => expect(card("Line 1").closest("[slot]")).toBeTruthy());
  place("Line 1", 100);
  place("Line 2", 200);
  await act(async () => pending.resolve(new Response(null, { status: 204 })));
  expect(document.activeElement?.id).toBe(card("Line 1").id);
});

test("Resolve follows displayed diff slots even when the light DOM has the opposite order", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  fetchMock.mockImplementation(async (path: string, init?: RequestInit) =>
    init?.method === "POST"
      ? new Response(null, { status: 204 })
      : new Response(path.endsWith("/old") ? "old\nold\n" : "one\ntwo\n"),
  );
  const sent = (line: number) => {
    const item = thread(`Line ${line}`, { ...target, start: line, end: line });
    return { ...item, comments: item.comments.map((comment) => ({ ...comment, sent: true, sentOn: 1 })) };
  };
  await mount(revision([file()], [sent(2), sent(1)]));
  near("new.txt");
  await waitFor(() => expect(screen.getByText("Line 1").closest("[slot]")).toBeTruthy());
  const first = screen.getByText("Line 1").closest("article") as HTMLElement;
  const second = screen.getByText("Line 2").closest("article") as HTMLElement;
  vi.spyOn(first, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 100, 300, 120));
  vi.spyOn(second, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 250, 300, 120));
  fireEvent.click(within(first).getByRole("button", { name: "Resolve" }));
  await waitFor(() => expect(document.activeElement).toBe(second));
  fireEvent.click(within(second).getByRole("button", { name: "Resolve" }));
  await waitFor(() => expect(document.activeElement).toBe(second.closest(".em-diff-pane")));
});

test.each(["deletions", "additions"] as const)(
  "the %s composer shares its end-line slot with saved threads, focuses, and closes on save or cancel",
  async (side) => {
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    fetchMock.mockImplementation(async (path: string, init?: RequestInit) =>
      init?.method === "POST"
        ? Response.json({}, { status: 201 })
        : new Response(path.endsWith("/old") ? "one\nold\nthree\n" : "one\ntwo\nthree\n"),
    );
    const location: Target = {
      ...target,
      path: side === "deletions" ? "old.txt" : "new.txt",
      side: side === "deletions" ? "old" : "new",
    };
    await mount(revision([file()], [thread("Saved first", location), thread(hostileComment, location)]));
    near("new.txt");
    await waitFor(() => expect(screen.getByText("Saved first").closest("diffs-container")).toBeTruthy());
    const select = () => act(() => renderer.props?.options?.onLineSelectionEnd?.({ side, start: 1, end: 2 }));
    select();
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Comment" }).closest(".em-diff-annotation")).toBeTruthy(),
    );
    const input = screen.getByRole("textbox", { name: "Comment" });
    const annotation = input.closest(".em-diff-annotation");
    expect(input.closest("form")?.hasAttribute("data-anchored")).toBe(true);
    expect(annotation?.closest("[slot]")?.getAttribute("slot")).toBe(`annotation-${side}-2`);
    expect(annotation?.querySelectorAll("[data-thread-card]")).toHaveLength(2);
    expect(annotation?.textContent).toContain(hostileComment);
    expect(
      screen.getByText(hostileComment).querySelector("script,img,svg,[onerror],[onload],[href^='javascript:']"),
    ).toBeNull();
    expect(annotation?.lastElementChild).toBe(input.closest("form"));
    expect(document.querySelectorAll(`[slot="annotation-${side}-2"]`)).toHaveLength(1);
    expect(screen.queryByRole("region", { name: "Line comment" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(input));
    fireEvent.change(input, { target: { value: "New inline comment" } });
    fireEvent.click(screen.getByRole("button", { name: "Save comment" }));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Comment" })).toBeNull());
    expect(screen.getByText("Saved first").closest(".em-diff-annotation")).toBe(annotation);
    select();
    await screen.findByRole("textbox", { name: "Comment" });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Comment" })).toBeNull());
  },
);

test("a selection without a saved thread creates its own annotation and receives focus", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  fetchMock.mockImplementation(
    async (path: string) => new Response(path.endsWith("/old") ? "one\nold\n" : "one\ntwo\n"),
  );
  await mount(revision([file()], []));
  near("new.txt");
  await waitFor(() => expect(renderer.props).toBeDefined());
  act(() => renderer.props?.options?.onLineSelectionEnd?.({ side: "additions", start: 2, end: 2 }));
  await waitFor(() =>
    expect(screen.getByRole("textbox", { name: "Comment" }).closest('[slot="annotation-additions-2"]')).toBeTruthy(),
  );
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Comment" })));
});

test.each([
  { style: "split", side: "deletions", position: "covered" },
  { style: "unified", side: "additions", position: "covered" },
  { style: "unified", side: "deletions", position: "visible" },
  { style: "split", side: "additions", position: "visible" },
  { style: "unified", side: "additions", position: "long" },
  { style: "unified", side: "additions", position: "tight" },
] as const)(
  "a $position $style range keeps the first $side line and field in view",
  async ({ style, side, position }) => {
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    localStorage.setItem("recense.layout.v1", JSON.stringify({ diffStyle: style }));
    fetchMock.mockImplementation(
      async (path: string) =>
        new Response(path.endsWith("/old") ? "first\nold A\nold B\nlast\n" : "first\nnew A\nnew B\nlast\n"),
    );
    const bounds = HTMLElement.prototype.getBoundingClientRect;
    // Three 40 px headers leave 180 px for a 176 px range and composer.
    const height = position === "tight" ? 300 : 500;
    let shift = 0;
    let pane: HTMLElement;
    const lineType = side === "deletions" ? "change-deletion" : "change-addition";
    const first = `[data-line="2"][data-line-type="${lineType}"]`;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("em-diff-pane")) return new DOMRect(0, 100, 1200, height);
      if (this.matches("[data-diff-toolbar], [data-topic-header], [data-file-header]"))
        return new DOMRect(0, 0, 1200, 40);
      if (pane && this.matches(`${first}, .em-composer, .em-composer__input`)) {
        const row = 1200 + shift - pane.scrollTop;
        if (this.matches(first)) return new DOMRect(0, row, 500, 20);
        // The temporary fallback is above the file body, outside the visible pane.
        const offset = position === "long" ? 600 : position === "tight" ? 84 : 60;
        const field = this.closest("[slot]") ? row + offset : row - 500;
        return this.matches("textarea") ? new DOMRect(0, field, 500, 40) : new DOMRect(0, field - 8, 500, 100);
      }
      return bounds.call(this);
    });
    await mount(revision([file()], []));
    pane = document.querySelector(".em-diff-pane") as HTMLElement;
    pane.dataset.diffScroll = "";
    Object.defineProperties(pane, { clientHeight: { value: height }, scrollHeight: { value: 3200 } });
    pane.scrollTop = position === "covered" || position === "tight" ? 1000 : 900;
    const scroll = vi.spyOn(pane, "scrollTo").mockImplementation((options?: ScrollToOptions | number) => {
      if (typeof options === "object") pane.scrollTop = options.top ?? 0;
    });
    near("new.txt");
    const row = () => document.querySelector("diffs-container")?.shadowRoot?.querySelector(first);
    await waitFor(() => expect(row()).toBeTruthy());
    expect(renderer.props?.options?.diffStyle).toBe(style);
    act(() => renderer.props?.options?.onLineSelectionEnd?.({ side, start: 2, end: 3 }));
    const input = await screen.findByRole("textbox", { name: "Comment" });
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(input.closest("[slot]")?.getAttribute("slot")).toBe(`annotation-${side}-3`);
    if (position === "visible") expect(scroll).not.toHaveBeenCalled();
    else if (position === "long") expect(input.getBoundingClientRect().top).toBe(228);
    else if (position === "tight") {
      expect(row()?.getBoundingClientRect().top).toBe(224);
      expect(input.closest("form")?.getBoundingClientRect().bottom).toBe(400);
    } else {
      expect(row()?.getBoundingClientRect().top).toBe(228);
      shift = 70;
      await waitFor(() => expect(row()?.getBoundingClientRect().top).toBe(228));
    }
    expect(input.getBoundingClientRect().bottom).toBeLessThanOrEqual(100 + height);
  },
);

test.each([
  { style: "split", side: "deletions", line: 3 },
  { style: "split", side: "additions", line: 4 },
  { style: "unified", side: "deletions", line: 3 },
  { style: "unified", side: "additions", line: 4 },
] as const)(
  "$style gutter keeps the hovered $side line $line after composer render and replacement",
  async ({ style, side, line }) => {
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    const bounds = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("em-diff-pane") ? new DOMRect(0, 0, 1200, 600) : bounds.call(this);
    });
    localStorage.setItem("recense.layout.v1", JSON.stringify({ diffStyle: style }));
    fetchMock.mockImplementation(
      async (path: string) =>
        new Response(
          path.endsWith("/old")
            ? "start\nold one\nold two\nold three\nend\n"
            : "inserted prefix\nstart\nnew one\nnew two\nnew three\nend\n",
        ),
    );
    await mount(revision([file()], []));
    near("new.txt");
    await waitFor(() =>
      expect(document.querySelector("diffs-container")?.shadowRoot?.querySelector("[data-line]")).toBeTruthy(),
    );
    expect(renderer.props?.options?.diffStyle).toBe(style);
    const host = document.querySelector("diffs-container");
    const shadow = host?.shadowRoot;
    const lineType = side === "deletions" ? "change-deletion" : "change-addition";
    for (const replace of [false, true]) {
      if (replace) {
        const otherSide = side === "deletions" ? "additions" : "deletions";
        act(() => renderer.props?.options?.onLineSelectionEnd?.({ side: otherSide, start: 1, end: 2 }));
        await waitFor(() =>
          expect(
            screen.getByRole("textbox", { name: "Comment" }).closest(`[slot="annotation-${otherSide}-2"]`),
          ).toBeTruthy(),
        );
      }
      const row = shadow?.querySelector(`[data-line-type="${lineType}"][data-line="${line}"]`);
      if (!row) throw new Error("Missing hovered row");
      fireEvent.pointerMove(row, { pointerType: "mouse", pointerId: 1 });
      const button = within(host as HTMLElement).getByRole("button", { name: /Comment on line/ });
      fireEvent.pointerEnter(button, { pointerType: "mouse" });
      fireEvent.pointerDown(button, { pointerType: "mouse", pointerId: 1 });
      fireEvent.pointerUp(button, { pointerType: "mouse", pointerId: 1 });
      fireEvent.click(button);
      await waitFor(() =>
        expect(
          screen.getByRole("textbox", { name: "Comment" }).closest(`[slot="annotation-${side}-${line}"]`),
        ).toBeTruthy(),
      );
      expect(renderer.props?.selectedLines).toEqual({ side, start: line, end: line });
      const number = shadow?.querySelector(`[data-line-type="${lineType}"][data-column-number="${line}"]`);
      const utility = shadow?.querySelector("[data-gutter-utility-slot]");
      expect(utility?.parentElement).toBe(number);
      expect(shadow?.querySelectorAll("[data-gutter-utility-slot]")).toHaveLength(1);
      // It may be hidden after render, but cannot be visible on another row.
      for (const shown of shadow?.querySelectorAll("[data-column-number][data-hovered] [data-gutter-utility-slot]") ??
        [])
        expect(shown.parentElement).toBe(number);
    }
  },
);

test("a selection in an identical file keeps a focused fallback above the diff body", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  await mount(revision([file()], []));
  near("new.txt");
  await waitFor(() => expect(renderer.props).toBeDefined());
  act(() => renderer.props?.options?.onLineSelectionEnd?.({ side: "additions", start: 1, end: 2 }));
  const fallback = await screen.findByRole("region", { name: "Line comment" });
  expect(within(fallback).getByText("new.txt · lines 1–2").closest("header")).toBeTruthy();
  expect(fallback.parentElement?.nextElementSibling?.className).toBe("em-diff-body");
  expect(fallback.closest("[data-slot-pending]")).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(within(fallback).getByRole("textbox", { name: "Comment" })));
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
  if (originalBounds) Object.defineProperty(HTMLElement.prototype, "getBoundingClientRect", originalBounds);
  vi.unstubAllGlobals();
});
test.each([false, true])("identical rename preserves line thread under the header (split=%s)", async (split) => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: split && query === "(min-width: 768px)",
    addEventListener() {},
    removeEventListener() {},
  }));
  await mount(revision([file()], [thread("Rename comment")]));
  near("new.txt");
  await waitFor(() => expect(document.querySelector("diffs-container")).toBeTruthy());
  const header = screen.getByText("Rename comment").closest(".em-diff-discussion");
  expect(header).toBeTruthy();
  expect(header?.previousElementSibling?.hasAttribute("data-file-header")).toBe(true);
  expect(within(header as HTMLElement).getByText("new.txt · line 2")).toBeTruthy();
  expect(screen.getAllByText("Rename comment")).toHaveLength(1);
});
test.each([{ path: "pnpm-lock.yaml" }])("collapsed $path preserves line comments", async (values) => {
  await mount(revision([file(values)], [thread("Hidden diff comment", { ...target, path: values.path })]));
  near(values.path);
  expect(screen.getByText("Hidden diff comment").closest(".em-diff-discussion")).toBeTruthy();
  expect(screen.getByText(`${values.path} · line 2`)).toBeTruthy();
  expect(fetchMock).not.toHaveBeenCalled();
});
test("a flagged file keeps a line comment on its shown text side", async () => {
  const value = file({ path: "binary.txt", flag: "binary", hasOld: false, hasNew: true });
  await mount(revision([value], [thread("Shown side comment", { ...target, path: value.path })]));
  near(value.path);
  const section = screen.getByRole("region", { name: "File binary.txt" });
  await waitFor(() => expect(section.querySelector("diffs-container")).toBeTruthy());
  expect(within(section).getByText("Shown side comment")).toBeTruthy();
  expect(within(section).getByText("binary.txt · line 2")).toBeTruthy();
  expect(within(section).getByText("Before not shown: binary file")).toBeTruthy();
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([`/api/v1/files/${value.id}/new`]);
});
test("placed threads with missing sections join the top list with target labels", async () => {
  const targets: Extract<Target, { kind: "lines" | "file" | "topic" }>[] = [
    { kind: "file", path: "gone.txt" },
    { kind: "topic", slug: "gone" },
    { ...target, path: "gone.txt" },
  ];
  await mount(
    revision(
      [],
      targets.map((target, i) => thread(`Missing ${i}`, target)),
    ),
  );
  const list = within(screen.getByRole("region", { name: "Unplaced comments" }));
  for (let i = 0; i < 3; i++) expect(list.getByText(`Missing ${i}`)).toBeTruthy();
  expect(list.getByText("gone.txt")).toBeTruthy();
  expect(list.getByText("Topic · gone")).toBeTruthy();
  expect(list.getByText("gone.txt · line 2")).toBeTruthy();
});
test("header threads and unplaced threads retain their visible locations", async () => {
  const unplaced = thread("Unplaced line comment");
  unplaced.placement = { status: "unplaced", reason: "lines-gone" };
  await mount(
    revision(
      [file()],
      [
        thread("File comment", { kind: "file", path: "new.txt" }),
        thread("Topic comment", { kind: "topic", slug: "topic" }),
        thread("Old range comment", { ...target, path: "old.txt", side: "old", start: 1 }),
        unplaced,
      ],
    ),
  );
  near("new.txt");
  await waitFor(() => expect(document.querySelector("diffs-container")).toBeTruthy());
  expect(screen.getByText("File comment").closest(".em-diff-discussion")).toBeTruthy();
  expect(screen.getByText("Topic comment").closest(".em-diff-discussion")).toBeTruthy();
  const header = screen.getByText("Old range comment").closest(".em-diff-discussion");
  expect(within(header as HTMLElement).getByText("old.txt · lines 1–2 (old)")).toBeTruthy();
  expect(
    within(screen.getByRole("region", { name: "Unplaced comments" })).getByText("Unplaced line comment"),
  ).toBeTruthy();
});
test("real slots place line threads and adding a same-line thread keeps the existing editor", async () => {
  fetchMock.mockImplementation(
    async (path: string) => new Response(path.endsWith("/old") ? "one\nold\n" : "one\ntwo\n"),
  );
  const first = thread("First line comment");
  first.comments = first.comments.map((comment) => ({ ...comment, sent: true, sentOn: 1 }));
  const value = revision([file()], [first]);
  await mount(value);
  near("new.txt");
  await waitFor(() =>
    expect(document.getElementById(`diff-thread-${first.id}`)?.closest("diffs-container")).toBeTruthy(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Reply" }));
  const original = within(document.getElementById(`diff-thread-${first.id}`) as HTMLElement).getByLabelText("Reply");
  fireEvent.focus(original);
  fireEvent.change(original, { target: { value: "Follow-up" } });
  act(() =>
    client.setQueryData(["revision", reviewId, value.seq], {
      ...value,
      threads: [first, thread("Second line comment")],
    }),
  );
  await screen.findByText("Second line comment");
  expect(within(document.getElementById(`diff-thread-${first.id}`) as HTMLElement).getByLabelText("Reply")).toBe(
    original,
  );
  expect((original as HTMLTextAreaElement).value).toBe("Follow-up");
});
test("hostile topic, path and rename remain exact text in the headers and jump menu", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  const path = "src/<script>evil()<img src=x onerror=evil()>.txt";
  const oldPath = "old/<img src=x onerror=evil()><script>old()</script>.txt";
  const title = "<script>evil()</script><img src=x onerror=evil()>";
  await mount(revision([file({ path, oldPath, flag: "binary" })], [], title));
  expect(screen.getByRole("heading", { level: 4 }).textContent).toBe(path);
  expect(screen.getByRole("heading", { level: 3 }).textContent).toBe(title);
  expect(screen.getByTitle(`Renamed from ${oldPath}`).textContent).toBe(`Renamed from ${oldPath}`);
  fireEvent.keyDown(screen.getByRole("button", { name: "1 topic · 1 file" }), { key: "ArrowDown" });
  const menu = await screen.findByRole("menu");
  expect(within(menu).getByText(`01 ${title}`).textContent).toBe(`01 ${title}`);
  const item = within(menu).getByRole("menuitem", { name: path.slice(4) });
  expect(item.textContent).toBe(path.slice(4));
  expect(item.title).toBe(path);
  expect(document.querySelector("script,img,[onerror]")).toBeNull();
});

test.each([false, true])("rename plus reused path resolves each side once (split=%s)", async (split) => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: split && query === "(min-width: 768px)",
    addEventListener() {},
    removeEventListener() {},
  }));
  const targets: Extract<Target, { kind: "lines" | "file" }>[] = [
    { ...target, path: "old.txt", side: "old" },
    { ...target, path: "old.txt", side: "new" },
    { kind: "file", path: "old.txt" },
  ];
  await mount(
    revision(
      [file(), file({ path: "old.txt", oldPath: null, status: "added", hasOld: false })],
      targets.map((value, index) => thread(`Side comment ${index}`, value)),
    ),
  );
  near("new.txt");
  near("old.txt");
  await waitFor(() => expect(document.querySelectorAll("diffs-container")).toHaveLength(2));
  for (const [index, path] of ["new.txt", "old.txt", "old.txt"].entries()) {
    expect(screen.getAllByText(`Side comment ${index}`)).toHaveLength(1);
    expect(
      within(screen.getByRole("region", { name: `File ${path}` })).getByText(`Side comment ${index}`),
    ).toBeTruthy();
  }
  const ids = [...document.querySelectorAll("[id]")].map((node) => node.id);
  expect(new Set(ids).size).toBe(ids.length);
});
test.each(["file", "old", "new"] as const)("ambiguous %s target appears only in the top list", async (kind) => {
  const value: Target =
    kind === "file" ? { kind: "file", path: "same.txt" } : { ...target, path: "same.txt", side: kind };
  await mount(
    revision(
      [file({ path: "same.txt", oldPath: null }), file({ path: "same.txt", oldPath: null })],
      [thread("Ambiguous comment", value)],
    ),
  );
  expect(screen.getAllByText("Ambiguous comment")).toHaveLength(1);
  expect(within(screen.getByRole("region", { name: "Unplaced comments" })).getByText("Ambiguous comment")).toBeTruthy();
});
test.each([
  { label: "Edit comment", text: "Unsaved replacement" },
  { label: "Reply", text: "Unsaved replacement" },
  { label: "Reply", text: "" },
])("$label with '$text' and focus survive fallback moving inline", async ({ label, text }) => {
  const pending: (() => void)[] = [];
  fetchMock.mockImplementation(
    (path: string) =>
      new Promise<Response>((resolve) => {
        pending.push(() => resolve(new Response(path.endsWith("/old") ? "one\nold\n" : "one\ntwo\n")));
      }),
  );
  const value = thread("Original comment");
  if (label === "Reply") value.comments = value.comments.map((comment) => ({ ...comment, sent: true, sentOn: 1 }));
  await mount(revision([file()], [value]));
  near("new.txt");
  await waitFor(() => expect(pending).toHaveLength(2));
  if (label === "Edit comment") fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  if (label === "Reply") fireEvent.click(screen.getByRole("button", { name: "Reply" }));
  const input = screen.getByLabelText(label);
  act(() => input.focus());
  if (text) fireEvent.change(input, { target: { value: text } });
  await act(async () => {
    for (const resolve of pending) resolve();
  });
  await waitFor(() =>
    expect(document.getElementById(`diff-thread-${value.id}`)?.closest("diffs-container")).toBeTruthy(),
  );
  const moved = screen.getByLabelText(label) as HTMLTextAreaElement;
  expect(moved.value).toBe(text);
  await waitFor(() => expect(document.activeElement).toBe(moved));
});

test("R8 manual file collapse returns a real annotation to the fallback and reopening restores its slot once", async () => {
  fetchMock.mockImplementation(
    async (path: string) => new Response(path.endsWith("/old") ? "one\nold\n" : "one\ntwo\n"),
  );
  const value = thread("Collapsible annotation");
  await mount(revision([file()], [value]));
  near("new.txt");
  await waitFor(() =>
    expect(document.getElementById(`diff-thread-${value.id}`)?.closest("diffs-container")).toBeTruthy(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Collapse file" }));
  await waitFor(() => expect(document.querySelector("diffs-container")).toBeNull());
  const fallback = screen.getByText("Collapsible annotation").closest(".em-diff-discussion");
  expect(fallback?.previousElementSibling?.hasAttribute("data-file-header")).toBe(true);
  expect(screen.getAllByText("Collapsible annotation")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Expand file" }));
  await waitFor(() =>
    expect(document.getElementById(`diff-thread-${value.id}`)?.closest("diffs-container")).toBeTruthy(),
  );
  expect(screen.getAllByText("Collapsible annotation")).toHaveLength(1);
});

test("R8 fix4 returning to an inline replacement preserves focus and text outside the lazy range", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  fetchMock.mockImplementation(
    async (path: string) => new Response(path.endsWith("/old") ? "one\nold\n" : "one\ntwo\n"),
  );
  const pending = Promise.withResolvers<ReturnType<typeof parsePair>>();
  const parser = vi.fn<DiffParser>((pair) => (pair.newFile?.name === "new.txt" ? pending.promise : parsePair(pair)));
  const value = thread("Reply in file A");
  value.comments = value.comments.map((comment) => ({ ...comment, sent: true, sentOn: 1 }));
  await mount(revision([file(), file({ path: "other.txt", oldPath: null, status: "modified", order: 1 })], [value]), {
    parser,
  });
  near("new.txt");
  await waitFor(() => expect(parser).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole("button", { name: "Reply" }));
  const fallback = document.getElementById(`diff-thread-${value.id}`) as HTMLElement;
  const original = within(fallback).getByRole("textbox", { name: "Reply" });
  expect(fallback.closest("[data-slot-pending]")).toBeTruthy();

  const otherFile = within(screen.getByRole("region", { name: "File other.txt" }));
  fireEvent.click(otherFile.getByRole("button", { name: "Comment on file" }));
  const newer = otherFile.getByRole("textbox", { name: "Comment" });
  expect(document.activeElement).toBe(newer);
  await act(async () =>
    pending.resolve(
      parsePair({
        oldFile: { name: "old.txt", contents: "one\nold\n" },
        newFile: { name: "new.txt", contents: "one\ntwo\n" },
      }),
    ),
  );
  await waitFor(() =>
    expect(document.getElementById(`diff-thread-${value.id}`)?.closest("diffs-container")).toBeTruthy(),
  );
  const replacement = screen.getByRole("textbox", { name: "Reply" }) as HTMLTextAreaElement;
  expect(replacement).not.toBe(original);
  expect(original.isConnected).toBe(false);
  expect(document.activeElement).toBe(newer);

  act(() => replacement.focus());
  fireEvent.change(replacement, { target: { value: "Continue after the reply moved" } });
  expect(document.activeElement).toBe(replacement);
  near("new.txt", false);
  const outside = screen.getByRole("textbox", { name: "Reply" }) as HTMLTextAreaElement;
  expect(outside.value).toBe("Continue after the reply moved");
  expect(document.activeElement).toBe(outside);
  near("new.txt");
  await waitFor(() =>
    expect(document.getElementById(`diff-thread-${value.id}`)?.closest("diffs-container")).toBeTruthy(),
  );
  const returned = screen.getByRole("textbox", { name: "Reply" }) as HTMLTextAreaElement;
  expect(returned.value).toBe("Continue after the reply moved");
  expect(document.activeElement).toBe(returned);
});
