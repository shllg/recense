// @vitest-environment-options {"settings":{"disableIframePageLoading":true}}

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type RenderedBlock, SHORTCUT_DEFAULTS, type ThreadView, WriteupSpanTarget } from "@recense/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { type Element as HappyElement, PropertySymbol } from "happy-dom";
import { type ContextType, type ReactNode, StrictMode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { makeSpan, placeSpan } from "../../../../../packages/core/src/place/span.ts";
import { renderCommentHtml, renderMarkdownWithBudget } from "../../../../../packages/core/src/render/markdown.ts";
import { normalizeText } from "../../../../../packages/core/src/render/normalize.ts";
import { viewportForSpan } from "../../lib/block-ranges.ts";
import { claimDraft } from "../../lib/composer-owner.ts";
import { docHeading, findDocHeadings } from "../../lib/doc-navigation.ts";
import { draftKey, editDraftKey, saveDraft } from "../../lib/drafts.ts";
import { setChangeLevel } from "../../lib/layout-store.ts";
import { applyAnchor, findAnchor } from "../../lib/reading-position.ts";
import { revealReadingTarget } from "../../lib/reading-reveal.ts";
import { ReviewIssues } from "../../lib/review-issues.ts";
import { blockAnchor } from "../../lib/selection.ts";
import { useReadingPosition } from "../../lib/use-reading-position.ts";
import type { ReadingEntry } from "../../lib/use-reading-trail.ts";
import { ShortcutHintKeys, ShortcutProvider } from "../../lib/use-shortcut.tsx";
import { CommentSurface } from "../../test/comment-surface.tsx";
import { resolveInSheet } from "../../test/resolve-in-sheet.ts";
import { tabTo } from "../../test/tab-to.ts";
import { ThreadCard } from "../threads/ThreadCard.tsx";
import { ToastProvider } from "../ui/Toast.tsx";
import { BlockReader, type ReaderGroup } from "./BlockReader.tsx";

const block: RenderedBlock = {
  id: "overview-12345678",
  section: "overview",
  kind: "paragraph",
  text: "Plant a seed today.",
  html: '<p>Plant a <strong>seed</strong> <a href="https://example.com">today.</a></p>',
};
const diffPair: RenderedBlock = {
  ...block,
  text: "Before After Diff More room for seeds.",
  html: `<p class="recense-media-row recense-media-pair recense-media-pair-diff"><span class="recense-media"><img src="/api/v1/media/${"a".repeat(64)}" alt="Before"><span class="recense-media-caption">Before</span></span> <span class="recense-media"><img src="/api/v1/media/${"b".repeat(64)}" alt="After"><span class="recense-media-caption">After</span></span> <span class="recense-media recense-media-diff"><img src="/api/v1/media/${"c".repeat(64)}" alt="Diff"><span class="recense-media-caption">Diff</span></span>\n<span class="recense-media-effect">More room for seeds.</span></p>`,
};
function mountPairStyles() {
  // Load the production hide rules directly without needing the app stylesheet bundle.
  const css = readFileSync(resolve(import.meta.dirname, "../../styles/prose.css"), "utf8");
  const modes = css.slice(css.indexOf('.em-prose[data-pair-mode="before"]'), css.indexOf(".em-prose > :first-child"));
  if (!modes) throw new Error("Missing screenshot mode styles");
  render(<style>{modes}</style>);
}
function mediaDisplay(element: HTMLElement) {
  // happy-dom misses ancestor attribute changes in cached descendant-selector matches.
  // Clear its caches so each mode checks the production CSS against the current DOM.
  const cache = (element as unknown as HappyElement)[PropertySymbol.cache];
  cache.matches.clear();
  cache.computedStyle = null;
  return getComputedStyle(element).display;
}
const thread: ThreadView = {
  id: "11111111-1111-4111-8111-111111111111",
  createdOn: 1,
  state: "open",
  target: { kind: "writeup-span", blockId: block.id, quote: "seed", prefix: "Plant a ", suffix: " today." },
  placement: { status: "placed", location: { kind: "writeup-span", blockId: block.id, start: 8, end: 12 } },
  comments: [
    { id: "22222222-2222-4222-8222-222222222222", author: "user", body: "A synthetic comment", sent: true, sentOn: 1 },
  ],
};
const second: ThreadView = {
  ...thread,
  id: "33333333-3333-4333-8333-333333333333",
  placement: { status: "placed", location: { kind: "writeup-span", blockId: block.id, start: 0, end: 18 } },
};
let client: QueryClient;
let phone: boolean;
let highlights: Map<string, Set<Range>>;
let resize: () => void;
class MockHighlight extends Set<Range> {
  priority = 0;
}
const rect = (y = 100) => new DOMRect(50, y, 200, 20);
beforeEach(() => {
  phone = false;
  localStorage.clear();
  window.dispatchEvent(new StorageEvent("storage", { key: null }));
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  highlights = new Map();
  vi.stubGlobal("CSS", { highlights });
  vi.stubGlobal("Highlight", MockHighlight);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: !phone && 1280 >= Number(query.match(/\d+/)?.[0]),
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(Range.prototype, "getClientRects").mockImplementation(() => [rect()] as unknown as DOMRectList);
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(() => [rect()] as unknown as DOMRectList);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("em-reading-column") || this.hasAttribute("data-reading-scroll")
      ? new DOMRect(0, 0, 600, 700)
      : rect();
  });
  vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function ReadingMemory({ entry }: { entry: ReadingEntry }) {
  useReadingPosition({
    storageKey: "thread-marks",
    selector: "[data-block-id]",
    active: true,
    intentState: () => ({ current: false, epoch: 0 }),
    entry,
  });
  return null;
}
function mount(
  threads = [thread],
  groups: ReaderGroup[] = [{ key: "overview", blocks: [block] }],
  jump?: string,
  options: {
    resumedBlockId?: string;
    entry?: ReadingEntry;
    issues?: ContextType<typeof ReviewIssues>;
    changes?: string[];
  } = {},
) {
  const revision = options.changes ? 2 : 1;
  client.setQueryData(["revision", thread.id, revision], { threads });
  const ui = (items: ThreadView[], jumpId?: string) => (
    <BlockReader
      reviewId={thread.id}
      revision={revision}
      changedBlocks={options.changes?.map((blockId) => ({ blockId, revision: 2 })) ?? []}
      threads={items}
      groups={groups}
      resumedBlockId={options.resumedBlockId}
      threadJump={jumpId ? { threadId: jumpId, token: {} } : undefined}
    />
  );
  const wrap = (children: ReactNode) => (
    <StrictMode>
      <QueryClientProvider client={client}>
        <ToastProvider>
          <div data-reading-scroll>
            {options.entry && <ReadingMemory entry={options.entry} />}
            <ShortcutHintKeys value={SHORTCUT_DEFAULTS}>
              <ReviewIssues value={options.issues ?? null}>
                <CommentSurface>{children}</CommentSurface>
              </ReviewIssues>
            </ShortcutHintKeys>
          </div>
        </ToastProvider>
      </QueryClientProvider>
    </StrictMode>
  );
  const view = render(wrap(ui(threads, jump)));
  return { ...view, update: (items: ThreadView[], jumpId?: string) => view.rerender(wrap(ui(items, jumpId))) };
}
const chip = (count = 1) => screen.getByRole("button", { name: `${count} comment${count === 1 ? "" : "s"}` });
const dialog = () => screen.getByRole("dialog", { name: "Comment thread" });

const fixed: ThreadView = {
  ...thread,
  state: "answered",
  comments: [
    ...thread.comments,
    { id: "agent", author: "agent", body: "Updated", outcome: "fixed", sent: false, sentOn: null },
  ],
};
test.each([false, true])(
  "a writeup run opens the first unresolved request in passage order in Full and Quiet (phone=%s)",
  async (small) => {
    phone = small;
    const last = { ...block, id: "overview-23456789" };
    const there = (item: ThreadView, start: number): ThreadView => ({
      ...item,
      placement: { status: "placed", location: { kind: "writeup-span", blockId: last.id, start, end: start + 4 } },
    });
    const early = there({ ...fixed, id: "early" }, 0);
    const late = there({ ...fixed, id: "late" }, 8);
    const first: ThreadView = { ...fixed, state: "resolved" };
    const view = mount([late, early, first, second], [{ key: "overview", blocks: [block, last] }], undefined, {
      changes: [block.id, last.id],
    });
    const name = "Changed in revision 2. Show the first of 3 comments that asked for this change";
    const button = screen.getByRole("button", { name });
    expect(within(button).getByText("Changed in rev 2")).toBeTruthy();
    fireEvent.click(button);
    expect(within(dialog()).getByRole("article").id).toBe("thread-early");
    expect(within(dialog()).getByRole("link", { name: "Changed in revision 2" }).getAttribute("href")).toContain(
      `#block-${last.id}`,
    );
    fireEvent.click(within(dialog()).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    act(() => setChangeLevel("quiet"));
    const labels = screen.getAllByRole("button", { name });
    expect(labels).toHaveLength(2);
    const label = labels[1] as HTMLElement;
    if (small) {
      const text = view.container.querySelector(`[data-block-id="${last.id}"]`) as HTMLElement;
      fireEvent.pointerUp(text, { pointerType: "touch" });
      expect(label.closest("[data-tapped]")).toBeTruthy();
      fireEvent.pointerDown(label, { pointerType: "touch" });
      fireEvent.pointerUp(label, { pointerType: "touch" });
    } else {
      act(() => label.focus());
      expect(label.closest("[data-focused]")).toBeTruthy();
    }
    fireEvent.click(label);
    expect(within(dialog()).getByRole("article").id).toBe("thread-early");
    act(() => setChangeLevel("off"));
    expect(screen.queryByRole("button", { name })).toBeNull();
  },
);

test("only a revealed Quiet button can intercept the pointer, including on the way from text to label", () => {
  const css = readFileSync(resolve(import.meta.dirname, "../../styles/reading.css"), "utf8");
  expect(css).toMatch(/\.em-reading-block__overlay\s*\{[^}]*pointer-events: none/);
  expect(css).toMatch(
    /\.em-reading-block__overlay:is\(\[data-focused\], \[data-tapped\]\) > button\s*\{[^}]*pointer-events: auto/,
  );
  expect(css).toMatch(/\.em-reading-block__overlay\[data-hovered\] > button\s*\{[^}]*pointer-events: auto/);
  expect(css).not.toMatch(/\.em-reading-block__overlay > button\s*\{[^}]*pointer-events: auto/);
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  act(() => setChangeLevel("quiet"));
  mount([fixed], undefined, undefined, { changes: [block.id] });
  const text = screen.getByText("seed");
  const label = screen.getByRole("button", { name: /^Changed in revision/ });
  expect(label.closest("[data-hovered]")).toBeNull();
  fireEvent.pointerOver(text, { pointerType: "mouse" });
  fireEvent.pointerOut(text, { pointerType: "mouse", relatedTarget: label });
  expect(label.parentElement?.hasAttribute("data-hovered")).toBe(true);
  fireEvent.click(label);
  expect(within(dialog()).getByRole("article").id).toBe(`thread-${fixed.id}`);
});

test.each([false, true])(
  "a Markdown marker skips same-revision answers and still opens the first resolved request (phone=%s)",
  (small) => {
    phone = small;
    const path = "garden.md";
    const doc = (id: string, sentOn: number): ThreadView => ({
      ...fixed,
      id,
      state: "resolved",
      target: { kind: "doc-span", path, blockId: block.id, quote: "seed", prefix: "Plant a ", suffix: " today." },
      placement: { status: "placed", location: { kind: "doc-span", path, blockId: block.id, start: 8, end: 12 } },
      comments: fixed.comments.map((c) => (c.author === "user" ? { ...c, sentOn } : c)),
    });
    const now = doc("now", 2);
    const view = mount([now], [{ key: "doc", blocks: [block], path }], undefined, { changes: [block.id] });
    expect(screen.getByText("Changed in rev 2").closest("button")).toBeNull();
    view.update([now, doc("then", 1)]);
    fireEvent.click(
      screen.getByRole("button", { name: "Changed in revision 2. Show the comment that asked for this change" }),
    );
    expect(within(dialog()).getByRole("article").id).toBe("thread-then");
    expect(within(dialog()).getByRole("button", { name: "Reopen" })).toBeTruthy();
  },
);

test.each([false, true])(
  "Resolve skips resolved passages, closes without wrapping and Reopen survives unmount (phone=%s)",
  async (small) => {
    phone = small;
    const fetcher = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetcher);
    const between: ThreadView = {
      ...second,
      id: "resolved",
      state: "resolved",
      placement: { status: "placed", location: { kind: "writeup-span", blockId: block.id, start: 5, end: 7 } },
    };
    mount([thread, between, second]);
    fireEvent.click(chip(2));
    expect(within(dialog()).getByRole("article").id).toBe(`thread-${second.id}`);
    const resolve = () => within(dialog()).getByRole("button", { name: "Resolve" });
    expect(resolve().getAttribute("aria-keyshortcuts")).toBe(small ? null : "R");
    fireEvent.click(resolve());
    await waitFor(() => expect(within(dialog()).getByRole("article").id).toBe(`thread-${thread.id}`));
    expect(fetcher).toHaveBeenCalledWith(
      `/api/v1/threads/${second.id}/resolve`,
      expect.objectContaining({ method: "POST" }),
    );
    fireEvent.click(resolve());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(chip(2)));
    expect(screen.getByText("Thread resolved")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reopen" }));
    await waitFor(() =>
      expect(fetcher).toHaveBeenLastCalledWith(
        `/api/v1/threads/${thread.id}/reopen`,
        expect.objectContaining({ method: "POST" }),
      ),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  },
);

test.each([false, true])(
  "focus returns to the reader when the resolved chip disappears on refresh (phone=%s)",
  async (small) => {
    phone = small;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 204 })),
    );
    const view = mount();
    fireEvent.click(chip());
    fireEvent.click(within(dialog()).getByRole("button", { name: "Resolve" }));
    await waitFor(() => expect(document.activeElement).toBe(chip()));
    view.update([{ ...thread, state: "resolved" }]);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("group", { name: "Paragraphs" })));
  },
);

test("the reading popover skips a thread resolved in the cache before React commits", async () => {
  const pending = Promise.withResolvers<Response>();
  vi.stubGlobal("fetch", () => pending.promise);
  const middle: ThreadView = {
    ...second,
    id: "middle",
    placement: { status: "placed", location: { kind: "writeup-span", blockId: block.id, start: 5, end: 7 } },
  };
  mount([second, middle, thread]);
  fireEvent.click(chip(3));
  fireEvent.click(within(dialog()).getByRole("button", { name: "Resolve" }));
  client.setQueryData(["revision", thread.id, 1], {
    threads: [{ ...second, state: "resolved" }, { ...middle, state: "resolved" }, thread],
  });
  await act(async () => pending.resolve(new Response(null, { status: 204 })));
  expect(within(dialog()).getByRole("article").id).toBe(`thread-${thread.id}`);
});

test("a failed Resolve leaves the open thread and its inline error in place", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({ error: { code: "not_found", message: "Cannot resolve this thread." } }, { status: 404 }),
    ),
  );
  mount([thread, second]);
  fireEvent.click(chip(2));
  fireEvent.click(within(dialog()).getByRole("button", { name: "Resolve" }));
  expect((await within(dialog()).findByRole("alert")).textContent).toBe("Cannot resolve this thread.");
  expect(within(dialog()).getByRole("article").id).toBe(`thread-${second.id}`);
  expect(screen.queryByText("Thread resolved")).toBeNull();
});

test.each([true, false])("phone thread Resolve follows Radix focus repair (next=%s)", async (next) => {
  phone = true;
  const rest = next ? [thread] : [];
  const view = mount([second, ...rest]);
  fireEvent.click(chip(1 + rest.length));
  const sheet = dialog();
  await resolveInSheet(sheet, () => view.update([{ ...second, state: "resolved" }, ...rest]));
  if (next) expect(within(dialog()).getByRole("article").id).toBe(`thread-${thread.id}`);
  else expect(sheet.isConnected).toBe(false);
});

test("a phone Resolve starts the next thread at the top of the sheet body", async () => {
  phone = true;
  vi.stubGlobal("fetch", async () => new Response(null, { status: 204 }));
  mount([thread, second]);
  fireEvent.click(chip(2));
  const body = dialog().querySelector("[data-reading-thread-sheet]")?.parentElement;
  if (!body) throw new Error("Missing sheet body");
  body.scrollTop = 500;
  fireEvent.click(within(dialog()).getByRole("button", { name: "Resolve" }));
  await waitFor(() => expect(within(dialog()).getByRole("article").id).toBe(`thread-${thread.id}`));
  expect(body.scrollTop).toBe(0);
});

test.each([false, true])("a late Resolve keeps a textarea outside the card focused (phone=%s)", async (small) => {
  phone = small;
  const pending = Promise.withResolvers<Response>();
  vi.stubGlobal("fetch", () => pending.promise);
  mount([thread, second]);
  if (!small) render(<textarea aria-label="Other reply" />);
  fireEvent.click(chip(2));
  fireEvent.click(within(dialog()).getByRole("button", { name: "Resolve" }));
  const field = screen.getByRole("textbox");
  act(() => field.focus());
  fireEvent.change(field, { target: { value: "Still typing" } });
  await act(async () => pending.resolve(new Response(null, { status: 204 })));
  await screen.findByText("Thread resolved");
  expect(document.activeElement).toBe(field);
  expect(within(dialog()).getByRole("article").id).toBe(`thread-${second.id}`);
});

test.each(["Next", "Close"])("a pending Resolve cannot override %s", async (action) => {
  const pending = Promise.withResolvers<Response>();
  vi.stubGlobal(
    "fetch",
    vi.fn(() => pending.promise),
  );
  mount([thread, second]);
  fireEvent.click(chip(2));
  fireEvent.click(within(dialog()).getByRole("button", { name: "Resolve" }));
  fireEvent.click(within(dialog()).getByRole("button", { name: action }));
  await act(async () => pending.resolve(new Response(null, { status: 204 })));
  await screen.findByText("Thread resolved");
  if (action === "Close") expect(screen.queryByRole("dialog")).toBeNull();
  else expect(within(dialog()).getByRole("article").id).toBe(`thread-${thread.id}`);
});

test("R and its hint follow focus across panes and refuse a second write while pending", async () => {
  const pending = Promise.withResolvers<Response>();
  const fetcher = vi
    .fn()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetcher);
  client.setQueryDefaults(["settings"], { enabled: false });
  client.setQueryData(["revision", thread.id, 2], { threads: [thread, second] });
  render(
    <QueryClientProvider client={client}>
      <CommentSurface>
        <ShortcutProvider>
          <BlockReader
            reviewId={thread.id}
            revision={2}
            changedBlocks={[]}
            threads={[thread]}
            groups={[{ key: "overview", blocks: [block] }]}
          />
          <div data-thread-surface tabIndex={-1}>
            <ThreadCard reviewId={thread.id} revision={2} thread={second} changedBlocks={[]} surface="diff" />
            <ThreadCard
              reviewId={thread.id}
              revision={2}
              thread={{ ...second, id: "done", state: "resolved" }}
              changedBlocks={[]}
              surface="diff"
            />
          </div>
        </ShortcutProvider>
      </CommentSurface>
    </QueryClientProvider>,
  );
  const press = () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "r" });
  expect(press()).toBe(true);
  const inline = screen.getByRole("button", { name: "Resolve" });
  expect(inline.hasAttribute("aria-keyshortcuts")).toBe(false);
  fireEvent.click(chip());
  const popover = within(dialog()).getByRole("button", { name: "Resolve" });
  expect(popover.getAttribute("aria-keyshortcuts")).toBe("R");
  act(() => screen.getByRole("button", { name: "Reopen" }).focus());
  expect(press()).toBe(true);
  expect(popover.hasAttribute("aria-keyshortcuts")).toBe(false);
  const card = inline.closest("article") as HTMLElement;
  expect(card.getAttribute("tabindex")).toBe("-1");
  act(() => card.focus());
  expect(inline.getAttribute("aria-keyshortcuts")).toBe("R");
  expect(press()).toBe(false);
  await waitFor(() => expect(inline.hasAttribute("disabled")).toBe(true));
  expect(inline.hasAttribute("aria-keyshortcuts")).toBe(false);
  expect(press()).toBe(true);
  expect(fetcher).toHaveBeenCalledOnce();
  expect(fetcher.mock.calls[0]?.[0]).toBe(`/api/v1/threads/${second.id}/resolve`);
  await act(async () => pending.resolve(new Response(null, { status: 204 })));
  expect(popover.getAttribute("aria-keyshortcuts")).toBe("R");
  expect(press()).toBe(false);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(fetcher.mock.calls[1]?.[0]).toBe(`/api/v1/threads/${thread.id}/resolve`);
});

test("a picked heading copies its section link and its saved thread opens on that heading", async () => {
  const heading = {
    ...block,
    id: "overview-00000000",
    kind: "heading" as const,
    text: "Planting",
    html: "<h2>Planting</h2>",
  };
  const blocks = [block, heading];
  const view = mount([], [{ key: "overview", blocks }]);
  const element = screen.getByRole("heading", { name: heading.text });
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  const save = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.json({ threadId: thread.id, commentId: thread.id }, { status: 201 }));
  vi.stubGlobal("fetch", save);
  fireEvent.pointerDown(element, { pointerType: "touch" });
  fireEvent.pointerUp(element, { pointerType: "touch" });
  expect(screen.getByText("1 heading picked")).toBeTruthy();
  const copy = screen.getByRole("button", { name: "Copy link" });
  tabTo(copy);
  expect((await screen.findByRole("tooltip")).textContent).toBe("Copy a link to the picked heading");
  fireEvent.click(copy);
  expect(write).toHaveBeenCalledExactlyOnceWith(
    `${location.origin}/r/${thread.id}?tab=writeup&from=1#block-${heading.id}`,
  );
  fireEvent.click(screen.getByRole("button", { name: "Comment" }));
  const body = "Explain planting";
  fireEvent.change(screen.getByRole("textbox", { name: "Comment" }), { target: { value: body } });
  fireEvent.click(screen.getByRole("button", { name: "Save comment" }));
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Comment" })).toBeNull());
  const target = WriteupSpanTarget.parse(JSON.parse(String(save.mock.calls[0]?.[1]?.body)).target);
  expect(target).toEqual({ kind: "writeup-span", blockId: heading.id, quote: heading.text, prefix: "", suffix: "" });
  view.update([
    {
      ...thread,
      target,
      placement: placeSpan(blocks, target),
      comments: [{ id: thread.id, author: "user", body, sent: false, sentOn: null }],
    },
  ]);
  const range = [...(highlights.get("recense-comment") ?? [])][0];
  expect(element.contains(range?.startContainer ?? null)).toBe(true);
  fireEvent.click(chip());
  expect(within(dialog()).getByText(body)).toBeTruthy();
});

test("passages starting on the same line share a count chip and resolved threads have no mark", () => {
  const view = mount([thread, second, { ...thread, id: "resolved", state: "resolved" }]);
  expect(chip(2).getAttribute("aria-haspopup")).toBe("dialog");
  expect(screen.queryByRole("button", { name: "1 comment" })).toBeNull();
  expect(view.container.querySelector("[data-thread-card]")).toBeNull();
  view.update([{ ...thread, state: "resolved" }]);
  expect(screen.queryByRole("button", { name: /comments?$/ })).toBeNull();
});
test.each(["diagram", "unmapped", "unsupported"])("a %s thread has a chip at its block", (kind) => {
  if (kind === "unsupported") vi.stubGlobal("Highlight", undefined);
  const value = kind === "diagram" ? { ...block, kind: "diagram" as const, source: "graph TD; A-->B" } : block;
  const item =
    kind === "unmapped"
      ? {
          ...thread,
          placement: {
            status: "placed" as const,
            location: { kind: "writeup-span" as const, blockId: block.id, start: 999, end: 1000 },
          },
        }
      : thread;
  mount([item], [{ key: "overview", blocks: [value] }]);
  expect(chip().style.top).toBe("100px");
});
test("after a Changed marker closes, period and Escape return to the new thread's chip", () => {
  client.setQueryDefaults(["settings"], { enabled: false });
  render(
    <QueryClientProvider client={client}>
      <CommentSurface>
        <ShortcutProvider>
          <BlockReader
            reviewId={thread.id}
            revision={2}
            changedBlocks={[{ blockId: block.id, revision: 2 }]}
            threads={[fixed, second]}
            groups={[{ key: "overview", blocks: [block] }]}
          />
        </ShortcutProvider>
      </CommentSurface>
    </QueryClientProvider>,
  );
  const marker = screen.getByRole("button", { name: /^Changed in revision/ });
  fireEvent.click(marker);
  expect(within(dialog()).getByRole("article").id).toBe(`thread-${fixed.id}`);
  fireEvent.click(within(dialog()).getByRole("button", { name: "Close" }));
  expect(document.activeElement).toBe(marker);
  fireEvent.keyDown(marker, { key: "." });
  expect(within(dialog()).getByRole("article").id).toBe(`thread-${second.id}`);
  fireEvent.keyDown(dialog(), { key: "Escape" });
  expect(document.activeElement === chip(2)).toBe(true);
});

test("opening a chip inserts no card into the block flow and Escape restores chip focus", () => {
  const view = mount();
  const blockNode = view.container.querySelector("[data-block-id]");
  const before = blockNode?.parentElement?.childElementCount;
  fireEvent.click(chip());
  expect(dialog().getAttribute("aria-modal")).toBe("false");
  expect(document.activeElement).toBe(dialog());
  expect(dialog().parentElement?.classList.contains("em-reading-column")).toBe(true);
  expect(blockNode?.parentElement?.childElementCount).toBe(before);
  expect(blockNode?.parentElement?.querySelector("[data-thread-card]")).toBeNull();
  fireEvent.keyDown(dialog(), { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(chip());
});
test("a tinted point opens the shortest overlapping passage and ignores outside, selections and links", () => {
  const view = mount([second, thread]);
  const text = view.container.querySelector("strong") as HTMLElement;
  fireEvent.click(text, { clientX: 20, clientY: 20 });
  expect(screen.queryByRole("dialog")).toBeNull();
  const selection = window.getSelection();
  const range = document.createRange();
  range.selectNodeContents(text);
  selection?.addRange(range);
  fireEvent.click(text, { clientX: 60, clientY: 110 });
  expect(screen.queryByRole("dialog")).toBeNull();
  selection?.removeAllRanges();
  fireEvent.click(view.container.querySelector("a") as HTMLElement, { clientX: 60, clientY: 110 });
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(text, { clientX: 60, clientY: 110 });
  expect(within(dialog()).getByRole("article").id).toBe(`thread-${thread.id}`);
});
test("tapping a recording leaves its caption thread and the paragraph pick alone", () => {
  const clip = {
    ...block,
    html: `<p><span class="recense-media recense-media-recording"><video controls></video><span class="recense-media-caption">${block.text}</span></span></p>`,
  };
  const { container } = mount([thread], [{ key: "overview", blocks: [clip] }]);
  const video = container.querySelector("video");
  if (!video) throw new Error("Missing recording");
  const point = { pointerType: "touch", clientX: 60, clientY: 110 };
  const tap = () => {
    fireEvent.pointerDown(video, point);
    fireEvent.pointerUp(video, point);
    fireEvent.click(video, point);
  };
  tap();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByText("1 paragraph picked")).toBeNull();
  fireEvent.click(screen.getByText(block.text), point);
  expect(within(dialog()).getByRole("article").id).toBe(`thread-${thread.id}`);
  tap();
  expect(within(dialog()).getByRole("article").id).toBe(`thread-${thread.id}`);
});
test("tapping the highlighted range opens its thread and clears a previous paragraph pick", () => {
  const passage = mount().getByText("seed");
  const tap = (x: number, y: number) => {
    const point = { pointerType: "touch", clientX: x, clientY: y };
    fireEvent.pointerDown(passage, point);
    fireEvent.pointerUp(passage, point);
    fireEvent.click(passage, point);
  };
  tap(20, 20);
  expect(screen.getByText("1 paragraph picked")).toBeTruthy();
  tap(60, 110);
  expect(within(dialog()).getByRole("article").id).toBe(`thread-${thread.id}`);
  expect(screen.queryByRole("region", { name: "Comment actions" })).toBeNull();
});

test.each([false, true])("continuation clicks cannot step through a newly opened thread with phone=%s", (isPhone) => {
  phone = isPhone;
  const view = mount([
    thread,
    {
      ...second,
      placement: { status: "placed", location: { kind: "writeup-span", blockId: block.id, start: 13, end: 18 } },
    },
  ]);
  fireEvent.click(view.container.querySelector("strong") as HTMLElement, { clientX: 60, clientY: 110, detail: 1 });
  expect(within(dialog()).getByRole("article").id).toBe(`thread-${thread.id}`);
  const next = within(dialog()).getByRole("button", { name: "Next" });
  expect(fireEvent.click(next, { detail: 2 })).toBe(false);
  expect(within(dialog()).getByRole("article").id).toBe(`thread-${thread.id}`);
  fireEvent.click(next, { detail: 1 });
  expect(within(dialog()).getByRole("article").id).toBe(`thread-${second.id}`);
  const previous = within(dialog()).getByRole("button", { name: "Previous" });
  fireEvent.click(previous, { detail: 2 });
  expect(within(dialog()).getByRole("article").id).toBe(`thread-${thread.id}`);
  // Keyboard activation dispatches a click with detail 0.
  fireEvent.click(within(dialog()).getByRole("button", { name: "Next" }), { detail: 0 });
  expect(within(dialog()).getByRole("article").id).toBe(`thread-${second.id}`);
});
test.each([false, true])("a double-click started on Next steps twice with phone=%s", (isPhone) => {
  phone = isPhone;
  const thirdId = "44444444-4444-4444-8444-444444444444";
  const view = mount([
    thread,
    {
      ...second,
      placement: { status: "placed", location: { kind: "writeup-span", blockId: block.id, start: 12, end: 18 } },
    },
    {
      ...second,
      id: thirdId,
      placement: { status: "placed", location: { kind: "writeup-span", blockId: block.id, start: 13, end: 18 } },
    },
  ]);
  fireEvent.click(view.container.querySelector("strong") as HTMLElement, { clientX: 60, clientY: 110, detail: 1 });
  const next = within(dialog()).getByRole("button", { name: "Next" });
  expect(fireEvent.click(next, { detail: 2 })).toBe(false);
  expect(within(dialog()).getByRole("article").id).toBe(`thread-${thread.id}`);
  fireEvent.click(next, { detail: 1 });
  expect(within(dialog()).getByRole("article").id).toBe(`thread-${second.id}`);
  fireEvent.click(next, { detail: 2 });
  expect(within(dialog()).getByRole("article").id).toBe(`thread-${thirdId}`);
});
test("clicking a different tinted passage resets a sequence that started inside the open popover", () => {
  vi.mocked(Range.prototype.getClientRects).mockImplementation(function (this: Range) {
    return [rect(this.toString() === "seed" ? 160 : 100)] as unknown as DOMRectList;
  });
  const view = mount([thread, second]);
  const passage = view.container.querySelector("strong") as HTMLElement;
  fireEvent.click(passage, { clientX: 60, clientY: 170, detail: 1 });
  expect(within(dialog()).getByRole("article").id).toBe(`thread-${thread.id}`);
  fireEvent.click(within(dialog()).getByRole("button", { name: "Previous" }), { detail: 1 });
  expect(within(dialog()).getByRole("article").id).toBe(`thread-${second.id}`);
  fireEvent.click(passage, { clientX: 60, clientY: 170, detail: 1 });
  expect(within(dialog()).getByRole("article").id).toBe(`thread-${thread.id}`);
  const previous = within(dialog()).getByRole("button", { name: "Previous" });
  expect(fireEvent.click(previous, { detail: 2 })).toBe(false);
  expect(within(dialog()).getByRole("article").id).toBe(`thread-${thread.id}`);
  fireEvent.click(previous, { detail: 1 });
  expect(within(dialog()).getByRole("article").id).toBe(`thread-${second.id}`);
});
test.each([0, 1])("continuation clicks cannot open Reply but activation with detail=%s can", (detail) => {
  const view = mount();
  fireEvent.click(view.container.querySelector("strong") as HTMLElement, { clientX: 60, clientY: 110, detail: 1 });
  const reply = within(dialog()).getByRole("button", { name: "Reply" });
  expect(fireEvent.click(reply, { detail: 2 })).toBe(false);
  expect(within(dialog()).queryByRole("textbox", { name: "Reply" })).toBeNull();
  fireEvent.click(reply, { detail });
  expect(within(dialog()).getByRole("textbox", { name: "Reply" })).toBeTruthy();
});
test("stepping follows range order with disabled ends and one dialog", () => {
  mount([thread, second]);
  fireEvent.click(chip(2));
  expect(within(dialog()).getByText("1 of 2")).toBeTruthy();
  expect(within(dialog()).getByRole("button", { name: "Previous" }).hasAttribute("disabled")).toBe(true);
  fireEvent.click(within(dialog()).getByRole("button", { name: "Next" }));
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  expect(within(dialog()).getByText("2 of 2")).toBeTruthy();
  expect(within(dialog()).getByRole("button", { name: "Next" }).hasAttribute("disabled")).toBe(true);
  fireEvent.click(within(dialog()).getByRole("button", { name: "Previous" }));
  expect(within(dialog()).getByText("1 of 2")).toBeTruthy();
});
test.each([
  ["Previous", 1, ","],
  ["Next", 0, "."],
] as const)("%s shows its shortcut only while it can step", async (name, index, key) => {
  mount([thread, second]);
  fireEvent.click(chip(2));
  if (index === 1) fireEvent.click(within(dialog()).getByRole("button", { name: "Next" }));
  const button = within(dialog()).getByRole("button", { name });
  expect(button.getAttribute("aria-keyshortcuts")).toBe(key);
  tabTo(button);
  expect((await screen.findByRole("tooltip")).textContent).toBe(`${name} comment${key}`);
  fireEvent.click(button);
  const disabled = within(dialog()).getByRole<HTMLButtonElement>("button", { name });
  expect(disabled.disabled).toBe(true);
  expect(disabled.hasAttribute("aria-keyshortcuts")).toBe(false);
  if (!disabled.parentElement) throw new Error("Missing disabled button wrapper");
  fireEvent.pointerMove(disabled.parentElement, { pointerType: "mouse" });
  expect((await screen.findByRole("tooltip")).textContent).toBe(`${name} comment`);
});
test("one Escape closes the comment popover with the Next tooltip open", async () => {
  mount([thread, second]);
  fireEvent.click(chip(2));
  const next = within(dialog()).getByRole("button", { name: "Next" });
  tabTo(next);
  expect((await screen.findByRole("tooltip")).textContent).toBe("Next comment.");
  fireEvent.keyDown(next, { key: "Escape" });
  expect(screen.queryByRole("dialog", { name: "Comment thread" })).toBeNull();
  expect(document.activeElement).toBe(chip(2));
  expect(screen.queryByRole("tooltip")).toBeNull();
});

test("the Delete dialog takes Escape before the comment popover", async () => {
  mount([{ ...thread, comments: thread.comments.map((comment) => ({ ...comment, sent: false, sentOn: null })) }]);
  fireEvent.click(chip());
  fireEvent.click(within(dialog()).getByRole("button", { name: "Delete" }));
  const confirm = screen.getByRole("alertdialog", { name: "Delete this comment?" });
  fireEvent.keyDown(within(confirm).getByRole("button", { name: "Cancel" }), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(within(dialog()).getByRole("article").id).toBe(`thread-${thread.id}`);
});

test("Escape dismisses a hovered issue card before its focused comment popover", async () => {
  const repoUrl = "https://github.com/example/app";
  const body = "See #42.";
  const html = await renderCommentHtml(body, repoUrl);
  mount(
    [{ ...thread, comments: thread.comments.map((comment) => ({ ...comment, body, html })) }],
    undefined,
    undefined,
    {
      issues: { repoUrl, refs: [{ number: 42, title: "Retry the build", state: "open" }] },
    },
  );
  fireEvent.click(chip());
  const popover = dialog();
  fireEvent.pointerOver(within(popover).getByRole("link", { name: "#42" }), { pointerType: "mouse" });
  const issueCard = { name: "#42 Retry the build" };
  expect(await within(popover).findByRole("dialog", issueCard)).toBeTruthy();
  expect(document.activeElement).toBe(popover);

  fireEvent.keyDown(popover, { key: "Escape" });
  expect(screen.queryByRole("dialog", issueCard)).toBeNull();
  expect(dialog()).toBe(popover);
  expect(document.activeElement).toBe(popover);
  fireEvent.keyDown(popover, { key: "Escape" });
  expect(screen.queryByRole("dialog", { name: "Comment thread" })).toBeNull();
  expect(document.activeElement).toBe(chip());
});

test("a jump opens even a resolved thread and removing its data closes the dialog", () => {
  const view = mount([{ ...thread, state: "resolved" }], undefined, thread.id);
  expect(within(dialog()).getByRole("article").id).toBe(`thread-${thread.id}`);
  expect(within(dialog()).getByRole("button", { name: "Reopen" })).toBeTruthy();
  view.update([]);
  expect(screen.queryByRole("dialog")).toBeNull();
});
test("a new jump token reveals an already open thread immediately without replaying after a data refresh", () => {
  const threads = [thread];
  const view = mount(threads, undefined, thread.id);
  const passage = view.container.querySelector("[data-block-id]");
  const scroll = vi.mocked(HTMLElement.prototype.scrollIntoView);
  expect(within(dialog()).getByRole("article").id).toBe(`thread-${thread.id}`);
  expect(scroll.mock.instances).toContain(passage);
  expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
  scroll.mockClear();
  // Keep the thread data stable so only the new jump token can trigger the reveal.
  view.update(threads, thread.id);
  expect(scroll).toHaveBeenCalledExactlyOnceWith({ block: "nearest" });
  expect(scroll.mock.instances[0]).toBe(passage);
  scroll.mockClear();
  view.update([...threads]);
  expect(scroll).not.toHaveBeenCalled();
  expect(within(dialog()).getByRole("article").id).toBe(`thread-${thread.id}`);
});
test("a thread jump to the After caption switches a Before-only pair to Side by side", () => {
  const pair: RenderedBlock = {
    ...block,
    text: "Before After",
    html: `<p class="recense-media-row recense-media-pair"><span class="recense-media"><img src="/api/v1/media/${"a".repeat(64)}" alt="Before"><span class="recense-media-caption">Before</span></span> <span class="recense-media"><img src="/api/v1/media/${"b".repeat(64)}" alt="After"><span class="recense-media-caption">After</span></span></p>`,
  };
  const after: ThreadView = {
    ...thread,
    target: { kind: "writeup-span", blockId: pair.id, quote: "After", prefix: "Before ", suffix: "" },
    placement: { status: "placed", location: { kind: "writeup-span", blockId: pair.id, start: 7, end: 12 } },
  };
  const view = mount([after], [{ key: "overview", blocks: [pair] }]);
  const prose = view.container.querySelector("[data-block-id]") as HTMLElement;
  fireEvent.click(screen.getByRole("button", { name: "Before" }));
  expect(prose.getAttribute("data-pair-mode")).toBe("before");
  const modesAtScroll: (string | null)[] = [];
  vi.spyOn(prose, "scrollIntoView").mockImplementation(() => {
    modesAtScroll.push(prose.getAttribute("data-pair-mode"));
  });
  view.update([after], after.id);
  expect(modesAtScroll).toEqual(["side"]);
  expect(within(dialog()).getByRole("article").id).toBe(`thread-${after.id}`);
  expect(prose.getAttribute("data-pair-mode")).toBe("side");
  expect(screen.getByRole("button", { name: "Side by side" }).getAttribute("aria-pressed")).toBe("true");
});

function pairViewport(name: string) {
  const image = (hash: string, label: string) =>
    `<span class="recense-media"><img src="/api/v1/media/${hash.repeat(64)}" alt="${label}"><span class="recense-media-caption">${label}</span></span>`;
  return `<span class="recense-media-view" data-recense-view="${name}">${image("a", `Before, ${name}`)} ${image("b", `After, ${name}`)}</span>`;
}
const viewportPair: RenderedBlock = {
  ...block,
  text: "Before, Desktop After, Desktop Before, phone After, phone",
  html: `<p class="recense-media-row recense-media-pair recense-media-views">${pairViewport("Desktop")} ${pairViewport("phone")}</p>`,
};
const phoneTarget: WriteupSpanTarget = {
  kind: "writeup-span",
  blockId: viewportPair.id,
  quote: "After, phone",
  prefix: "Before, phone ",
  suffix: "",
};
const phoneThread: ThreadView = { ...thread, target: phoneTarget, placement: placeSpan([viewportPair], phoneTarget) };

const highlightSupport = ["with highlights", "without Highlight", "without Intl.Segmenter"] as const;
function stubHighlightSupport(support: (typeof highlightSupport)[number]) {
  if (support === "without Highlight") vi.stubGlobal("Highlight", undefined);
  if (support === "without Intl.Segmenter") {
    const intl = Object.create(Object.getPrototypeOf(Intl), Object.getOwnPropertyDescriptors(Intl));
    delete intl.Segmenter;
    vi.stubGlobal("Intl", intl);
  }
}

test.each(highlightSupport)('a jump to "After, phone" shows phone side by side before scrolling (%s)', (support) => {
  stubHighlightSupport(support);
  mountPairStyles();
  const view = mount([phoneThread], [{ key: "overview", blocks: [viewportPair] }]);
  const caption = screen.getByText("After, phone");
  const media = caption.closest<HTMLElement>(".recense-media");
  const phoneView = caption.closest<HTMLElement>(".recense-media-view");
  const prose = caption.closest<HTMLElement>("[data-block-id]");
  if (!media || !phoneView || !prose) throw new Error("Missing phone caption");
  const state = () => ({
    viewport: prose.querySelector("[data-recense-active]")?.getAttribute("data-recense-view"),
    mode: prose.dataset.pairMode,
    visible: [phoneView, media, caption].every((element) => mediaDisplay(element) !== "none"),
  });
  fireEvent.click(screen.getByRole("button", { name: "Before" }));
  expect(state()).toEqual({ viewport: "Desktop", mode: "before", visible: false });
  const atScroll: ReturnType<typeof state>[] = [];
  vi.spyOn(prose, "scrollIntoView").mockImplementation(() => {
    atScroll.push(state());
  });
  view.update([phoneThread], phoneThread.id);
  expect(atScroll).toEqual([{ viewport: "phone", mode: "side", visible: true }]);
  expect(screen.getByRole("button", { name: "phone", pressed: true })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Side by side", pressed: true })).toBeTruthy();
  expect(within(dialog()).getByRole("article").id).toBe(`thread-${phoneThread.id}`);
});

for (const support of highlightSupport) {
  test.each([
    { first: "Desktop", caption: "Phone view", expected: "Phone" },
    { first: "Desktop", caption: "single pair", expected: "Desktop" },
    { first: "Phone", caption: "Phone view", expected: "Phone" },
    { first: "Phone", caption: "single pair", expected: "Desktop" },
  ])(
    `a list item jump to "After, Phone" on the $caption selects $expected before scrolling ($first first, ${support})`,
    async ({ first, caption, expected }) => {
      stubHighlightSupport(support);
      const desktop = "![Before, Desktop](c.png) ![After, Desktop](d.png)";
      const mobile = "![Before, Phone](e.png) ![After, Phone](f.png)";
      const views = first === "Desktop" ? [desktop, mobile] : [mobile, desktop];
      const markdown = `- ![Before, Phone](a.png) ![After, Phone](b.png)

  ${views.join("\n  ")}`;
      const media = new Map(Array.from("abcdef", (id) => [`${id}.png`, id.repeat(64)]));
      const [listItem] = await renderMarkdownWithBudget(
        markdown,
        "overview",
        { highlightedBytes: 0 },
        undefined,
        media,
      );
      if (listItem?.kind !== "item") throw new Error("Missing list item");
      const text = normalizeText(listItem.text);
      const quote = "After, Phone";
      const start = caption === "single pair" ? text.indexOf(quote) : text.lastIndexOf(quote);
      const target: WriteupSpanTarget = { kind: "writeup-span", ...makeSpan(listItem, start, start + quote.length) };
      const item: ThreadView = { ...thread, target, placement: placeSpan([listItem], target) };
      const view = mount([item], [{ key: "overview", blocks: [listItem] }]);
      const prose = view.container.querySelector<HTMLElement>("[data-block-id]");
      if (!prose) throw new Error("Missing list item block");
      expect(within(prose).getAllByText(quote)).toHaveLength(2);
      const state = () => ({
        viewport: prose.querySelector<HTMLElement>("[data-recense-active]")?.dataset.recenseView,
        mode: prose.dataset.pairMode,
      });
      fireEvent.click(screen.getByRole("button", { name: "Desktop" }));
      fireEvent.click(screen.getByRole("button", { name: "Before" }));
      expect(state()).toEqual({ viewport: "Desktop", mode: "before" });
      const atScroll: ReturnType<typeof state>[] = [];
      vi.spyOn(prose, "scrollIntoView").mockImplementation(() => {
        atScroll.push(state());
      });
      view.update([item], item.id);
      expect(atScroll).toEqual([{ viewport: expected, mode: "side" }]);
      expect(screen.getByRole("button", { name: expected, pressed: true })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Side by side", pressed: true })).toBeTruthy();
      expect(within(dialog()).getByRole("article").id).toBe(`thread-${item.id}`);
    },
  );
}

test.each(highlightSupport)(
  "a list item jump survives a combining sequence split across inline nodes (%s)",
  async (support) => {
    stubHighlightSupport(support);
    mountPairStyles();
    const markdown = `- Caf**e**\u0301 seed

  ![Before, Desktop](a.png) ![After, Desktop](b.png)
  ![Before, Phone](c.png) ![After, Phone](d.png)`;
    const media = new Map(["a", "b", "c", "d"].map((id) => [`${id}.png`, id.repeat(64)]));
    const [listItem] = await renderMarkdownWithBudget(markdown, "overview", { highlightedBytes: 0 }, undefined, media);
    if (listItem?.kind !== "item") throw new Error("Missing list item");
    expect(listItem.text).toContain("Cafe\u0301 seed");
    const text = normalizeText(listItem.text);
    const quote = "After, Phone";
    const start = text.lastIndexOf(quote);
    const target: WriteupSpanTarget = { kind: "writeup-span", ...makeSpan(listItem, start, start + quote.length) };
    const item: ThreadView = { ...thread, target, placement: placeSpan([listItem], target) };
    const view = mount([item], [{ key: "overview", blocks: [listItem] }]);
    const prose = view.container.querySelector<HTMLElement>("[data-block-id]");
    if (!prose) throw new Error("Missing list item block");
    const state = () => ({
      viewport: prose.querySelector<HTMLElement>("[data-recense-active]")?.dataset.recenseView,
      mode: prose.dataset.pairMode,
    });
    fireEvent.click(screen.getByRole("button", { name: "Desktop" }));
    fireEvent.click(screen.getByRole("button", { name: "Before" }));
    expect(state()).toEqual({ viewport: "Desktop", mode: "before" });
    const atScroll: ReturnType<typeof state>[] = [];
    vi.spyOn(prose, "scrollIntoView").mockImplementation(() => {
      atScroll.push(state());
    });
    view.update([item], item.id);
    expect(atScroll).toEqual([{ viewport: "Phone", mode: "side" }]);
    expect(screen.getByRole("button", { name: "Phone", pressed: true })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Side by side", pressed: true })).toBeTruthy();
  },
);

test.each(["whole block", "passage across viewports"])(
  "a comment on the %s keeps the selected viewport",
  async (scope) => {
    const markdown = `![Before, Desktop](a.png) ![After, Desktop](b.png)
![Before, phone](c.png) ![After, phone](d.png)`;
    const media = new Map(["a", "b", "c", "d"].map((id) => [`${id}.png`, id.repeat(64)]));
    const [pair] = await renderMarkdownWithBudget(markdown, "overview", { highlightedBytes: 0 }, undefined, media);
    if (!pair) throw new Error("Missing viewport pair");
    expect(pair.text).toBe("Before, Desktop After, Desktop\nBefore, phone After, phone");
    const target: WriteupSpanTarget = {
      kind: "writeup-span",
      ...(scope === "whole block"
        ? blockAnchor(pair)
        : {
            blockId: pair.id,
            quote: "After, Desktop Before, phone",
            prefix: "Before, Desktop ",
            suffix: " After, phone",
          }),
    };
    const item: ThreadView = { ...thread, target, placement: placeSpan([pair], target) };
    const view = mount([item], [{ key: "overview", blocks: [pair] }]);
    fireEvent.click(screen.getByRole("button", { name: "phone" }));
    expect(screen.getByRole("button", { name: "phone", pressed: true })).toBeTruthy();
    view.update([item], item.id);
    expect(within(dialog()).getByRole("article").id).toBe(`thread-${item.id}`);
    expect(screen.getByRole("button", { name: "phone", pressed: true })).toBeTruthy();
  },
);

test("viewport lookup distinguishes repeated captions and excludes the effect line", () => {
  const prose = document.createElement("p");
  prose.dataset.blockText = "Same  shot\nSame shot\nEffect";
  expect(viewportForSpan(prose, 0, 9)).toBeUndefined();
  const first = document.createElement("span");
  first.className = "recense-media-view";
  first.textContent = "Same  shot";
  const next = first.cloneNode(true);
  prose.append(first, "\n", next, "\nEffect");
  expect(viewportForSpan(prose, 0, 9)).toBe(first);
  expect(viewportForSpan(prose, 10, 19)).toBe(next);
  expect(viewportForSpan(prose, 0, 19)).toBeUndefined();
  expect(viewportForSpan(prose, 10, 10)).toBeUndefined();
  expect(viewportForSpan(prose, 10, 26)).toBeUndefined();
  expect(viewportForSpan(prose, 20, 26)).toBeUndefined();
});

test("viewport offsets skip earlier identical text and collapse whitespace across text nodes", () => {
  const prose = document.createElement("p");
  const view = document.createElement("span");
  view.className = "recense-media-view";
  view.append("\tCafe\u0301 ", "\u0085shot\n");
  prose.append("  Café shot\n", view, " Effect ");
  expect(viewportForSpan(prose, 10, 19)).toBeUndefined();
  prose.dataset.blockText = "Café shot Café shot Effect";
  expect(viewportForSpan(prose, 0, 9)).toBeUndefined();
  expect(viewportForSpan(prose, 10, 19)).toBe(view);
  expect(viewportForSpan(prose, 9, 19)).toBeUndefined();
  expect(viewportForSpan(prose, 10, 20)).toBeUndefined();
  prose.append("extra");
  expect(viewportForSpan(prose, 10, 19)).toBeUndefined();
});

test("viewport offsets normalize a sequence split outside the view", () => {
  const prose = document.createElement("p");
  const view = document.createElement("span");
  const emphasis = document.createElement("strong");
  emphasis.textContent = "e";
  view.className = "recense-media-view";
  prose.append("Caf", emphasis, "\u0301 ", view);
  view.textContent = "Before";
  prose.dataset.blockText = "Caf\u00e9 Before";
  expect(viewportForSpan(prose, 5, 11)).toBe(view);
});

test("viewport offsets count UTF-16 units after trimming byte order marks", () => {
  const prose = document.createElement("p");
  const view = document.createElement("span");
  view.className = "recense-media-view";
  view.textContent = "🌱";
  prose.append("\ufeff  Seed ", view, " \ufeff");
  prose.dataset.blockText = "Seed 🌱";
  expect(viewportForSpan(prose, 5, 7)).toBe(view);
});

test.each(["  ", "Missing"])("viewport lookup rejects a block with a mismatched caption (%j)", (caption) => {
  const { container } = render(
    <p data-block-text="Before After">
      <span className="recense-media-view">Before</span> <span className="recense-media-view">{caption}</span>
    </p>,
  );
  const prose = container.querySelector("p");
  if (!prose) throw new Error("Missing viewport pair");
  expect(viewportForSpan(prose, 0, 6)).toBeUndefined();
});

test("viewport and mode changes remeasure a caption marker without a resize", async () => {
  const measure = vi.mocked(Range.prototype.getClientRects);
  measure.mockReturnValue([] as unknown as DOMRectList);
  mount([phoneThread], [{ key: "overview", blocks: [viewportPair] }]);
  expect(screen.queryByRole("button", { name: "1 comment" })).toBeNull();
  measure.mockReturnValue([rect()] as unknown as DOMRectList);
  fireEvent.click(screen.getByRole("button", { name: "phone" }));
  await screen.findByRole("button", { name: "1 comment" });
  measure.mockReturnValue([] as unknown as DOMRectList);
  fireEvent.click(screen.getByRole("button", { name: "Before" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "1 comment" })).toBeNull());
});

for (const support of highlightSupport) {
  test.each([
    { initial: "Before", mode: "before", quote: "Diff", hidden: true },
    { initial: "Before", mode: "before", quote: "Diff More room for seeds.", hidden: true },
    { initial: "Before", mode: "before", quote: "After", hidden: true },
    { initial: "Diff", mode: "diff", quote: "Diff", hidden: false },
    { initial: "Diff", mode: "diff", quote: "Diff More room for seeds.", hidden: false },
    { initial: "Diff", mode: "diff", quote: "After", hidden: true },
  ])(
    `a thread jump to "$quote" switches a diff pair from $initial to Side by side (${support})`,
    ({ initial, mode, quote, hidden }) => {
      stubHighlightSupport(support);
      mountPairStyles();
      const start = diffPair.text.indexOf(quote);
      const end = start + quote.length;
      const item: ThreadView = {
        ...thread,
        target: {
          kind: "writeup-span",
          blockId: diffPair.id,
          quote,
          prefix: diffPair.text.slice(0, start),
          suffix: diffPair.text.slice(end),
        },
        placement: { status: "placed", location: { kind: "writeup-span", blockId: diffPair.id, start, end } },
      };
      const view = mount([item], [{ key: "overview", blocks: [diffPair] }]);
      const prose = view.container.querySelector("[data-block-id]") as HTMLElement;
      const diff = prose.querySelector<HTMLElement>(".recense-media-diff");
      const target = prose.querySelector(`img[alt="${quote === "After" ? "After" : "Diff"}"]`)?.parentElement;
      if (!diff || !target) throw new Error("Missing pair image");
      if (support === "with highlights") expect(highlights.get("recense-comment")?.size).toBe(1);
      else expect(highlights.size).toBe(0);
      fireEvent.click(screen.getByRole("button", { name: initial }));
      expect(prose.getAttribute("data-pair-mode")).toBe(mode);
      expect(mediaDisplay(target) === "none").toBe(hidden);
      const modesAtScroll: (string | null)[] = [];
      const hiddenAtScroll: boolean[] = [];
      vi.spyOn(prose, "scrollIntoView").mockImplementation(() => {
        modesAtScroll.push(prose.getAttribute("data-pair-mode"));
        hiddenAtScroll.push(mediaDisplay(diff) === "none" || mediaDisplay(target) === "none");
      });
      view.update([item], item.id);
      expect(modesAtScroll).toEqual(["side"]);
      expect(hiddenAtScroll).toEqual([false]);
      expect(within(dialog()).getByRole("article").id).toBe(`thread-${item.id}`);
      expect(prose.getAttribute("data-pair-mode")).toBe("side");
      expect(mediaDisplay(diff)).not.toBe("none");
      expect(mediaDisplay(target)).not.toBe("none");
      expect(screen.getByRole("button", { name: "Side by side" }).getAttribute("aria-pressed")).toBe("true");
    },
  );
}

test.each([
  ["Before", "before", "after"],
  ["Side by side", "side", "side"],
])("revealing the After image synchronously updates a pair in %s mode", (label, initial, expected) => {
  const pair: RenderedBlock = {
    ...block,
    text: "Before After",
    html: `<p class="recense-media-row recense-media-pair"><span class="recense-media"><img src="/api/v1/media/${"a".repeat(64)}" alt="Before"><span class="recense-media-caption">Before</span></span> <span class="recense-media"><img src="/api/v1/media/${"b".repeat(64)}" alt="After"><span class="recense-media-caption">After</span></span></p>`,
  };
  const view = mount([], [{ key: "overview", blocks: [pair] }]);
  const prose = view.container.querySelector("[data-block-id]") as HTMLElement;
  fireEvent.click(screen.getByRole("button", { name: label }));
  expect(prose.getAttribute("data-pair-mode")).toBe(initial);
  revealReadingTarget(screen.getByAltText("After"));
  expect(prose.getAttribute("data-pair-mode")).toBe(expected);
});
test("outside presses close a thread and starting a block comment closes it", () => {
  mount();
  fireEvent.click(chip());
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(chip());
  fireEvent.click(screen.getByRole("button", { name: "Comment on block" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("textbox", { name: "Comment" })).toBeTruthy();
});
test("resizing remeasures a chip and a hidden passage has no chip", () => {
  mount();
  vi.mocked(Range.prototype.getClientRects).mockReturnValue([rect(180)] as unknown as DOMRectList);
  act(() => resize());
  expect(chip().style.top).toBe("180px");
  vi.mocked(Range.prototype.getClientRects).mockReturnValue([] as unknown as DOMRectList);
  act(() => resize());
  expect(screen.queryByRole("button", { name: "1 comment" })).toBeNull();
});
test("a popover never becomes a remembered reading anchor", () => {
  const view = mount();
  fireEvent.click(chip());
  const scroller = view.container.querySelector<HTMLElement>("[data-reading-scroll]") as HTMLElement;
  scroller.scrollTop = 1;
  expect(findAnchor(scroller, '[id^="thread-"]')).toBeNull();
});
test.each([false, true])("hostile quotes and bodies stay literal in the thread with phone=%s", (isPhone) => {
  phone = isPhone;
  const hostile = '<script>evil()</script><img onerror="evil()">';
  mount([
    {
      ...thread,
      target: { ...thread.target, kind: "writeup-span", blockId: block.id, quote: hostile, prefix: "", suffix: "" },
      comments: [{ ...thread.comments[0], id: thread.id, author: "user", body: hostile, sent: true, sentOn: 1 }],
    },
  ]);
  fireEvent.click(chip());
  expect(within(dialog()).getAllByText(hostile)).toHaveLength(2);
  expect(dialog().querySelector("script, img, [onerror]")).toBeNull();
});
test("a phone sheet shows a clamped quote and an unfocused inline reply field without nesting sheets", async () => {
  phone = true;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(null, { status: 201 })),
  );
  mount();
  fireEvent.click(chip());
  const sheet = dialog();
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  expect(sheet.querySelector(".em-thread-quote")?.classList.contains("line-clamp-2")).toBe(true);
  const input = within(sheet).getByRole("textbox", { name: "Reply" });
  expect(document.activeElement).not.toBe(input);
  expect(input.closest("footer")?.parentElement).toBe(sheet);
  expect(within(sheet).queryByRole("button", { name: "Reply" })).toBeNull();
  expect(within(sheet).getByRole("button", { name: "Resolve" })).toBeTruthy();
  fireEvent.change(input, { target: { value: "Another synthetic comment" } });
  fireEvent.click(within(sheet).getByRole("button", { name: "Save comment" }));
  await waitFor(() => expect((input as HTMLTextAreaElement).value).toBe(""));
  expect(screen.getByRole("textbox", { name: "Reply" })).toBe(input);
});

test("the phone reply footer can shrink and scroll in a short viewport", () => {
  phone = true;
  mount();
  fireEvent.click(chip());
  const footer = within(dialog()).getByRole("textbox", { name: "Reply" }).closest("footer");
  expect(footer?.classList.contains("min-h-0")).toBe(true);
  expect(footer?.classList.contains("overflow-y-auto")).toBe(true);
  expect(footer?.classList.contains("shrink-0")).toBe(false);
  const body = footer?.previousElementSibling;
  expect(body?.classList.contains("flex-[1_1000000_0%]")).toBe(true);
  expect(body?.classList.contains("flex-1")).toBe(false);
});

test.each([0, 1])("the phone reply footer ignores continuation clicks but saves with detail=%s", async (detail) => {
  phone = true;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(null, { status: 201 })),
  );
  const view = mount();
  fireEvent.click(view.container.querySelector("strong") as HTMLElement, { clientX: 60, clientY: 110, detail: 1 });
  const input = within(dialog()).getByRole<HTMLTextAreaElement>("textbox", { name: "Reply" });
  fireEvent.change(input, { target: { value: "Synthetic reply" } });
  const save = within(dialog()).getByRole("button", { name: "Save comment" });
  expect(fireEvent.click(save, { detail: 2 })).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
  expect(input.value).toBe("Synthetic reply");
  fireEvent.click(save, { detail });
  await waitFor(() => expect(input.value).toBe(""));
  expect(fetch).toHaveBeenCalledTimes(1);
});

test("a popover fits above a passage near the visible bottom", () => {
  vi.mocked(Range.prototype.getClientRects).mockReturnValue([rect(670)] as unknown as DOMRectList);
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(300);
  mount();
  fireEvent.click(chip());
  expect(dialog().style.top).toBe("362px");
  expect(dialog().style.maxHeight).toBe("448px");
});

test("resizing only the reading scroller repositions and constrains the open popover", () => {
  const observers: { callback: () => void; elements: Set<Element> }[] = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      entry: (typeof observers)[number];
      constructor(callback: () => void) {
        this.entry = { callback, elements: new Set() };
        observers.push(this.entry);
      }
      observe(element: Element) {
        this.entry.elements.add(element);
      }
      disconnect() {
        this.entry.elements.clear();
      }
    },
  );
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(600);
  const view = mount();
  fireEvent.click(chip());
  expect(dialog().style.top).toBe("128px");
  expect(dialog().style.maxHeight).toBe("448px");
  const scroller = view.container.querySelector<HTMLElement>("[data-reading-scroll]") as HTMLElement;
  const observer = observers.find((entry) => entry.elements.has(scroller) && entry.elements.has(dialog()));
  expect(observer).toBeTruthy();
  scroller.getBoundingClientRect = () => new DOMRect(0, 0, 600, 300);
  act(() => observer?.callback());
  expect(dialog().style.top).toBe("8px");
  expect(dialog().style.maxHeight).toBe("284px");
  fireEvent.click(within(dialog()).getByRole("button", { name: "Close" }));
  expect(observer?.elements.size).toBe(0);
});

test("window resize repositions a popover without a reading scroller", () => {
  vi.stubGlobal("innerHeight", 700);
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(600);
  const view = mount();
  view.container.querySelector("[data-reading-scroll]")?.removeAttribute("data-reading-scroll");
  fireEvent.click(chip());
  expect(dialog().style.top).toBe("128px");
  expect(dialog().style.maxHeight).toBe("448px");
  vi.stubGlobal("innerHeight", 300);
  fireEvent(window, new Event("resize"));
  expect(dialog().style.top).toBe("8px");
  expect(dialog().style.maxHeight).toBe("284px");
});

test("clicking a different chip switches the dialog and Escape dismisses the reply before the popover", () => {
  vi.mocked(Range.prototype.getClientRects).mockImplementation(function (this: Range) {
    return [rect(this.toString() === "seed" ? 160 : 100)] as unknown as DOMRectList;
  });
  mount([thread, second]);
  const chips = screen.getAllByRole("button", { name: "1 comment" });
  fireEvent.click(chips[0] as HTMLElement);
  fireEvent.pointerDown(chips[1] as HTMLElement);
  fireEvent.click(chips[1] as HTMLElement);
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  expect(within(dialog()).getByRole("article").id).toBe(`thread-${thread.id}`);
  fireEvent.click(within(dialog()).getByRole("button", { name: "Reply" }));
  fireEvent.keyDown(within(dialog()).getByRole("textbox", { name: "Reply" }), { key: "Escape" });
  expect(within(dialog()).queryByRole("textbox", { name: "Reply" })).toBeNull();
  expect(within(dialog()).getByRole("article").id).toBe(`thread-${thread.id}`);
  fireEvent.keyDown(within(dialog()).getByRole("button", { name: "Reply" }), { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(chips[1]);
});

test("stepping reveals folded topic Details and a closed glossary before opening their passages", () => {
  const folded = { ...block, id: "t-garden-body-12345678", section: "t-garden-body" };
  const glossary = { ...block, id: "glossary-12345678", section: "glossary" };
  const placed = (id: string, value: RenderedBlock): ThreadView => ({
    ...thread,
    id,
    target: { ...thread.target, kind: "writeup-span", blockId: value.id, quote: "seed", prefix: "", suffix: "" },
    placement: { status: "placed", location: { kind: "writeup-span", blockId: value.id, start: 8, end: 12 } },
  });
  mount(
    [placed("glossary", glossary), placed("folded", folded), thread],
    [
      { key: "overview", blocks: [block] },
      {
        key: "garden",
        heading: "Garden",
        topic: { slug: "garden", title: "Garden", importance: 1, summary: "Synthetic plants", attention: "skim" },
        blocks: [],
        subsections: [{ key: "t-garden-body", kind: "body", heading: "Details", blocks: [folded] }],
      },
      { key: "glossary", presentation: "glossary", blocks: [glossary] },
    ],
  );
  expect(screen.getAllByRole("button", { name: "1 comment" })).toHaveLength(1);
  fireEvent.click(chip());
  fireEvent.click(within(dialog()).getByRole("button", { name: "Next" }));
  expect(screen.getByRole("button", { name: "Garden" }).getAttribute("aria-expanded")).toBe("true");
  expect(within(dialog()).getByRole("article").id).toBe("thread-folded");
  expect(document.querySelector<HTMLDetailsElement>("details.em-writeup-details")?.open).toBe(true);
  fireEvent.click(within(dialog()).getByRole("button", { name: "Next" }));
  expect(document.querySelector<HTMLDetailsElement>("details.em-writeup-glossary")?.open).toBe(true);
  expect(within(dialog()).getByRole("article").id).toBe("thread-glossary");
  expect(within(dialog()).getByText("3 of 3")).toBeTruthy();
});

test.each(["resolved", "unsent"])("a phone %s thread has no reply field", (state) => {
  phone = true;
  const item: ThreadView =
    state === "resolved"
      ? { ...thread, state }
      : { ...thread, comments: thread.comments.map((comment) => ({ ...comment, sent: false, sentOn: null })) };
  mount([item], undefined, thread.id);
  expect(within(dialog()).queryByRole("textbox", { name: "Reply" })).toBeNull();
});

test("resolving an open thread removes its chip but keeps it in the stepper until closed", () => {
  const view = mount([thread, second]);
  fireEvent.click(chip(2));
  view.update([thread, { ...second, state: "resolved" }]);
  expect(chip()).toBeTruthy();
  expect(within(dialog()).getByText("1 of 2")).toBeTruthy();
  fireEvent.keyDown(dialog(), { key: "Escape" });
  expect(document.activeElement?.classList.contains("em-reading-column")).toBe(true);
});

test("pointer movement hit tests once per animation frame and restores the ordinary cursor outside a tint", () => {
  const view = mount();
  const callbacks: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callbacks.push(callback);
    return callbacks.length;
  });
  const root = view.container.querySelector<HTMLElement>(".em-reading-column") as HTMLElement;
  const text = root.querySelector("strong") as HTMLElement;
  fireEvent.pointerMove(text, { clientX: 60, clientY: 110 });
  fireEvent.pointerMove(text, { clientX: 70, clientY: 110 });
  expect(callbacks).toHaveLength(1);
  act(() => callbacks[0]?.(0));
  expect(root.style.cursor).toBe("pointer");
  fireEvent.pointerMove(text, { clientX: 20, clientY: 20 });
  act(() => callbacks[1]?.(0));
  expect(root.style.cursor).toBe("");
});

test("editing an unsent comment in the phone thread keeps a single sheet", () => {
  phone = true;
  mount([{ ...thread, comments: thread.comments.map((comment) => ({ ...comment, sent: false, sentOn: null })) }]);
  fireEvent.click(chip());
  fireEvent.click(within(dialog()).getByRole("button", { name: "Edit" }));
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  expect(within(dialog()).getByRole("textbox", { name: "Edit comment" })).toBeTruthy();
});

test("Escape closes the popover after focus moves elsewhere in the reader", () => {
  mount();
  fireEvent.click(chip());
  act(() => chip().focus());
  fireEvent.keyDown(chip(), { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(chip());
});

test("a saved reply stays closed without scrolling until its chip opens the restored editor", () => {
  saveDraft(draftKey(thread.id, thread.target, thread.id), "Retained surface draft");
  const view = mount();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(view.container.querySelector("[data-thread-card]")).toBeNull();
  expect(HTMLElement.prototype.scrollIntoView).not.toHaveBeenCalled();
  fireEvent.click(chip());
  expect(within(dialog()).getByRole<HTMLTextAreaElement>("textbox", { name: "Reply" }).value).toBe(
    "Retained surface draft",
  );
});

test.each(["reply", "edit"])("an explicit reading claim opens and reveals its %s editor", (kind) => {
  const item =
    kind === "edit"
      ? { ...thread, comments: thread.comments.map((comment) => ({ ...comment, sent: false, sentOn: null })) }
      : thread;
  const key =
    kind === "reply"
      ? draftKey(thread.id, thread.target, thread.id)
      : editDraftKey(thread.id, "22222222-2222-4222-8222-222222222222");
  saveDraft(key, "Retained surface draft");
  mount([item]);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(HTMLElement.prototype.scrollIntoView).not.toHaveBeenCalled();
  act(() => claimDraft(key, "reading"));
  expect(HTMLElement.prototype.scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
  const input = within(dialog()).getByRole<HTMLTextAreaElement>("textbox", {
    name: kind === "reply" ? "Reply" : "Edit comment",
  });
  expect(input.value).toBe("Retained surface draft");
  expect(document.activeElement).toBe(input);
});

test.each([
  { name: "a visible continuation", lines: [-300, -200, 100, 120], top: 148 },
  { name: "all visible passage lines", lines: [100, 120, 140], top: 168 },
  { name: "visible lines with later lines below the viewport", lines: [100, 120, 780], top: 148 },
  { name: "a multiline passage near the bottom", lines: [600, 620, 650], top: 292 },
  { name: "all lines when none are visible", lines: [800, 820], top: 492 },
])("the popover avoids $name and leaves the chip on the first line", ({ lines, top }) => {
  vi.mocked(Range.prototype.getClientRects).mockReturnValue(lines.map((y) => rect(y)) as unknown as DOMRectList);
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(300);
  const view = mount();
  const y = lines.find((y) => y >= 0 && y < 700);
  if (y === undefined) fireEvent.click(chip());
  else fireEvent.click(view.container.querySelector("strong") as HTMLElement, { clientX: 60, clientY: y + 10 });
  expect(dialog().style.top).toBe(`${top}px`);
  expect(chip().style.top).toBe(`${lines[0]}px`);
});

test("the popover anchors below the visible passage rather than lines behind the sticky doc bar", () => {
  vi.mocked(Range.prototype.getClientRects).mockReturnValue([
    rect(60),
    rect(80),
    rect(180),
    rect(200),
  ] as unknown as DOMRectList);
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(300);
  const view = mount();
  const bar = document.createElement("div");
  bar.className = "em-doc-bar";
  bar.getBoundingClientRect = () => new DOMRect(0, 0, 600, 160);
  view.container.querySelector("[data-reading-scroll]")?.prepend(bar);
  fireEvent.click(view.container.querySelector("strong") as HTMLElement, { clientX: 60, clientY: 190 });
  expect(dialog().style.top).toBe("228px");
});

test.each([
  { name: "fills", top: 0, height: 700, areaTop: 0 },
  { name: "covers most of", top: 20, height: 660, areaTop: 0 },
  { name: "fills a short viewport in", top: 600, height: 100, areaTop: 600 },
])("a passage that $name the visible area opens a usable popover inside it", ({ top, height, areaTop }) => {
  vi.mocked(Range.prototype.getClientRects).mockReturnValue([
    new DOMRect(50, top, 200, height),
  ] as unknown as DOMRectList);
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(600);
  const view = mount();
  if (areaTop) {
    const bar = document.createElement("div");
    bar.className = "em-doc-bar";
    bar.getBoundingClientRect = () => new DOMRect(0, 0, 600, areaTop);
    view.container.querySelector("[data-reading-scroll]")?.prepend(bar);
  }
  fireEvent.click(view.container.querySelector("strong") as HTMLElement, { clientX: 60, clientY: top + 10 });
  const popoverTop = Number.parseFloat(dialog().style.top);
  const maxHeight = Number.parseFloat(dialog().style.maxHeight);
  expect(maxHeight).toBeGreaterThanOrEqual(Math.min(192, 700 - areaTop - 16));
  expect(maxHeight).toBeLessThanOrEqual(448);
  expect(popoverTop).toBeGreaterThanOrEqual(areaTop);
  expect(popoverTop + maxHeight).toBeLessThanOrEqual(700);
  expect(document.activeElement).toBe(dialog());
});

test("stepping opens the next and previous thread at the top of the popover", () => {
  mount([thread, second]);
  fireEvent.click(chip(2));
  dialog().scrollTop = 220;
  fireEvent.click(within(dialog()).getByRole("button", { name: "Next" }));
  expect(dialog().scrollTop).toBe(0);
  dialog().scrollTop = 180;
  fireEvent.click(within(dialog()).getByRole("button", { name: "Previous" }));
  expect(dialog().scrollTop).toBe(0);
});

test.each(["chip", "passage"])("a %s opens a thread after starting a new comment", (trigger) => {
  const view = mount();
  fireEvent.click(chip());
  fireEvent.click(screen.getByRole("button", { name: "Comment on block" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("textbox", { name: "Comment" })).toBeTruthy();
  if (trigger === "chip") fireEvent.click(chip());
  else fireEvent.click(view.container.querySelector("strong") as HTMLElement, { clientX: 60, clientY: 110 });
  expect(dialog()).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "Comment" })).toBeTruthy();
});

test("a resumed block does not prevent opening or stepping through its threads", () => {
  mount([thread, second], undefined, undefined, { resumedBlockId: block.id });
  fireEvent.click(chip(2));
  expect(within(dialog()).getByText("1 of 2")).toBeTruthy();
  fireEvent.click(within(dialog()).getByRole("button", { name: "Next" }));
  expect(within(dialog()).getByText("2 of 2")).toBeTruthy();
});

test.each(["Cancel", "Escape", "Save changes"])("phone inline Edit returns focus to Edit after %s", async (action) => {
  phone = true;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(null, { status: 200 })),
  );
  mount([{ ...thread, comments: thread.comments.map((comment) => ({ ...comment, sent: false, sentOn: null })) }]);
  fireEvent.click(chip());
  fireEvent.click(within(dialog()).getByRole("button", { name: "Edit" }));
  const input = within(dialog()).getByRole("textbox", { name: "Edit comment" });
  act(() => input.focus());
  fireEvent.change(input, { target: { value: "A revised synthetic comment" } });
  if (action === "Escape") fireEvent.keyDown(input, { key: "Escape" });
  else fireEvent.click(within(dialog()).getByRole("button", { name: action }));
  await waitFor(() => expect(within(dialog()).queryByRole("textbox", { name: "Edit comment" })).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(within(dialog()).getByRole("button", { name: "Edit" })));
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
});

test("saving the phone footer reply returns focus to the sheet and keeps the empty field", async () => {
  phone = true;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(null, { status: 201 })),
  );
  mount();
  fireEvent.click(chip());
  const input = within(dialog()).getByRole<HTMLTextAreaElement>("textbox", { name: "Reply" });
  act(() => input.focus());
  fireEvent.change(input, { target: { value: "Synthetic reply" } });
  fireEvent.click(within(dialog()).getByRole("button", { name: "Save comment" }));
  await waitFor(() => expect(input.value).toBe(""));
  await waitFor(() => expect(document.activeElement).toBe(dialog()));
  expect(within(dialog()).getByRole("textbox", { name: "Reply" })).toBe(input);
});

test("a pending phone footer save preserves focus moved to another editor", async () => {
  phone = true;
  let finish = () => {};
  const response = new Promise<Response>((resolve) => {
    finish = () => resolve(new Response(null, { status: 201 }));
  });
  const fetch = vi.fn(() => response);
  vi.stubGlobal("fetch", fetch);
  mount([
    {
      ...thread,
      comments: [
        ...thread.comments,
        { id: second.id, author: "user", body: "Unsent synthetic comment", sent: false, sentOn: null },
      ],
    },
  ]);
  fireEvent.click(chip());
  fireEvent.click(within(dialog()).getByRole("button", { name: "Edit" }));
  const reply = within(dialog()).getByRole<HTMLTextAreaElement>("textbox", { name: "Reply" });
  const edit = within(dialog()).getByRole("textbox", { name: "Edit comment" });
  act(() => reply.focus());
  fireEvent.change(reply, { target: { value: "Synthetic reply" } });
  fireEvent.click(within(dialog()).getByRole("button", { name: "Save comment" }));
  await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  act(() => edit.focus());
  await act(async () => finish());
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(reply.value).toBe("");
  expect(document.activeElement).toBe(edit);
});

test("a phone reply claimed by another surface stays a placeholder until the reviewer takes it over", () => {
  phone = true;
  const key = draftKey(thread.id, thread.target, thread.id);
  saveDraft(key, "Reply from another surface");
  claimDraft(key, "comments");
  mount();
  fireEvent.click(chip());
  expect(within(dialog()).queryByRole("textbox", { name: "Reply" })).toBeNull();
  fireEvent.click(within(dialog()).getByRole("button", { name: "Reply" }));
  const input = within(dialog()).getByRole<HTMLTextAreaElement>("textbox", { name: "Reply" });
  expect(input.value).toBe("Reply from another surface");
  expect(document.activeElement).toBe(input);
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
});

test("the popover stacks above the text and chips but below sticky reading bars", () => {
  const css = readFileSync(resolve(import.meta.dirname, "../../styles/threads.css"), "utf8");
  const rule = css.match(/\.em-reading-thread-popover\s*\{([^}]+)\}/)?.[1];
  expect(rule).toMatch(/z-index:\s*calc\(var\(--z-sticky\) - 1\)/);
});

test.each([false, true])(
  "sanitized agent HTML stays outside reading targets and hit tests with phone=%s",
  (isPhone) => {
    phone = isPhone;
    const entry: ReadingEntry = { title: "Synthetic doc", revision: 1, folds: new Map(), positions: new Map() };
    const item: ThreadView = {
      ...second,
      comments: [
        {
          id: "agent",
          author: "agent",
          sent: false,
          sentOn: null,
          body: "Synthetic rendered comment",
          html: '<h2 id="user-content-seed">Comment heading</h2><p>Rendered agent text</p><p><a href="https://example.com/seed" rel="noopener noreferrer nofollow">Comment link</a> &lt;script&gt;evil()&lt;/script&gt;&lt;img onerror="evil()"&gt;</p>',
        },
      ],
    };
    const heading: RenderedBlock = {
      id: "doc-heading",
      section: "overview",
      kind: "heading",
      text: "Document heading",
      html: '<h2 id="user-content-document">Document heading</h2>',
    };
    const view = mount([thread, item], [{ key: "overview", blocks: [block, heading] }], undefined, { entry });
    fireEvent.click(chip(2));
    const sheet = dialog();
    expect(within(sheet).getByRole("article").id).toBe(`thread-${second.id}`);
    const link = within(sheet).getByRole("link", { name: "Comment link" });
    expect(link.getAttribute("rel")).toBe("noopener noreferrer nofollow");
    expect(sheet.querySelector("script, img, [onerror]")).toBeNull();
    expect(sheet.textContent).toContain('<script>evil()</script><img onerror="evil()">');
    // Prevent navigation in the fixture while allowing the reader's click listener to receive it.
    link.addEventListener("click", (event) => event.preventDefault());
    fireEvent.click(link, { clientX: 60, clientY: 110 });
    expect(within(dialog()).getByRole("article").id).toBe(`thread-${second.id}`);
    fireEvent.click(within(sheet).getByText("Rendered agent text"), { clientX: 60, clientY: 110 });
    expect(within(dialog()).getByRole("article").id).toBe(`thread-${second.id}`);
    act(() => link.focus());
    expect(entry.focus).toBeUndefined();
    const scroller = view.container.querySelector<HTMLElement>("[data-reading-scroll]") as HTMLElement;
    const column = scroller.querySelector<HTMLElement>(".em-reading-column") as HTMLElement;
    column.dataset.readingDoc = "seed.md";
    const doc = {
      path: "seed.md",
      blocks: [block, heading],
      headings: [
        { level: 2 as const, id: "user-content-seed", text: "Seed" },
        { level: 2 as const, id: "user-content-document", text: "Document heading" },
      ],
    };
    const ownHeading = column.querySelector<HTMLElement>("h2") as HTMLElement;
    expect(docHeading(scroller, doc, "user-content-document")).toBe(ownHeading);
    expect(docHeading(scroller, doc, "user-content-seed")).toBeUndefined();
    expect([...findDocHeadings(scroller, doc).keys()]).toEqual(["user-content-document"]);
    scroller.scrollTop = 42;
    expect(applyAnchor(scroller, { id: "h-user-content-seed", fraction: 0 }, doc)).toBeUndefined();
    expect(scroller.scrollTop).toBe(42);
    ownHeading.getBoundingClientRect = () => new DOMRect(0, 400 - scroller.scrollTop, 400, 24);
    expect(applyAnchor(scroller, { id: "h-user-content-document", fraction: 0 }, doc)).toBe(400);
  },
);

test("Details thread chips follow the native fold and thread jumps reveal it", async () => {
  const view = mount(
    [thread],
    [
      {
        key: "garden",
        blocks: [],
        subsections: [{ key: "t-garden-body", kind: "body", heading: "Details", blocks: [block] }],
      },
    ],
  );
  const summary = screen.getByText("Details", { selector: "summary" });
  expect(summary.closest("details")?.open).toBe(false);
  expect(screen.queryByRole("button", { name: "1 comment" })).toBeNull();
  fireEvent.click(summary);
  await screen.findByRole("button", { name: "1 comment" });
  fireEvent.click(summary);
  await waitFor(() => expect(screen.queryByRole("button", { name: "1 comment" })).toBeNull());
  view.update([thread], thread.id);
  expect(summary.closest("details")?.open).toBe(true);
  expect(within(dialog()).getByRole("article").id).toBe(`thread-${thread.id}`);
});
