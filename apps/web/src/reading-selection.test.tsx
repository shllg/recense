// @vitest-environment-options {"settings":{"disableIframePageLoading":true}}

import { ok } from "node:assert/strict";
import { type RenderedBlock, SHORTCUT_DEFAULTS } from "@recense/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { BlockReader, type ReaderGroup, type ReaderProps } from "./components/reading/BlockReader.tsx";
import { ToastProvider } from "./components/ui/Toast.tsx";
import { draftKey } from "./lib/drafts.ts";
import { setChangeLevel } from "./lib/layout-store.ts";
import { ReadOnlyReview } from "./lib/read-only-review.ts";
import { revealReadingTarget } from "./lib/reading-reveal.ts";
import { ShortcutHintKeys } from "./lib/use-shortcut.tsx";
import { CommentSurface } from "./test/comment-surface.tsx";
import { tabTo } from "./test/tab-to.ts";

const id = "11111111-1111-4111-8111-111111111111";
const block: RenderedBlock = {
  id: "overview-12345678",
  section: "overview",
  kind: "paragraph",
  text: "seed",
  html: "<p>seed</p>",
};
const second: RenderedBlock = { ...block, id: "overview-87654321", text: "plant", html: "<p>plant</p>" };
function required<T>(value: T | undefined | null): T {
  ok(value != null);
  return value;
}
let client: QueryClient;
let fetchMock: ReturnType<typeof vi.fn>;
function mount(ui: ReactNode) {
  return render(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>
        <ToastProvider>
          <ShortcutHintKeys value={SHORTCUT_DEFAULTS}>
            <CommentSurface>{children}</CommentSurface>
          </ShortcutHintKeys>
        </ToastProvider>
      </QueryClientProvider>
    ),
  });
}
beforeEach(() => {
  localStorage.clear();
  window.dispatchEvent(new StorageEvent("storage", { key: null }));
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  for (const key of [["inbox"], ["review", id], ["revision", id, 1]]) client.setQueryData(key, {});
  fetchMock = vi.fn(async () => Response.json({ threadId: id, commentId: id, sendId: id }, { status: 201 }));
  vi.stubGlobal("fetch", fetchMock);
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  window.getSelection()?.removeAllRanges();
  cleanup();
  client.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const promptName = { name: "Comment" };
type ReaderRevision = Pick<ReaderProps, "revision" | "changedBlocks">;
function touchReader(
  groups: ReaderGroup[] = [{ key: "overview", blocks: [block, second] }],
  revision: ReaderRevision = { revision: 1, changedBlocks: [] },
) {
  const view = mount(
    <div>
      <p data-testid="outside">outside text</p>
      <BlockReader reviewId={id} {...revision} threads={[]} groups={groups} />
    </div>,
  );
  const paragraphs = [...view.container.querySelectorAll<HTMLElement>("[data-block-id] p")];
  const text = required(required(paragraphs[0]).firstChild);
  const select = (node: Node, from: number, to: number, endNode: Node = node) => {
    const range = document.createRange();
    range.setStart(node, from);
    range.setEnd(endNode, to);
    const selection = required(window.getSelection());
    selection.removeAllRanges();
    selection.addRange(range);
    return selection;
  };
  const settle = (ms = 250) => act(() => void vi.advanceTimersByTime(ms));
  const changed = () => document.dispatchEvent(new Event("selectionchange"));
  const mousePress = (element: HTMLElement, updateSelection: () => void, detail = 0) => {
    fireEvent.pointerDown(element, { pointerType: "mouse", button: 0, detail });
    fireEvent.mouseDown(element, { detail });
    updateSelection();
    changed();
    settle(120);
    fireEvent.pointerUp(element, { pointerType: "mouse" });
    fireEvent.mouseUp(element, { detail });
  };
  const mouseCollapse = (element: HTMLElement) =>
    mousePress(element, () => required(window.getSelection()).collapse(element, 0));
  const mouseClick = (element: HTMLElement, detail: number, updateSelection: () => void) => {
    mousePress(element, updateSelection, detail);
    fireEvent.click(element, { detail });
  };
  // A touch selection: no mouse events, only selectionchange, then the debounce.
  const reveal = () => {
    const selection = select(text, 1, 3);
    changed();
    settle();
    return { selection, prompt: screen.getByRole("button", promptName) };
  };
  return { ...view, paragraphs, text, select, settle, changed, reveal, mouseCollapse, mouseClick };
}
test("a touch selection shows the comment prompt from selectionchange alone", () => {
  const { select, text, changed, settle } = touchReader();
  select(text, 1, 3);
  changed();
  expect(screen.queryByRole("button", promptName)).toBeNull();
  settle();
  expect(screen.getByRole("button", promptName)).toBeTruthy();
});
test("the Comment tooltip names the current offer and its key", () => {
  const { paragraphs, reveal, settle } = touchReader();
  tap(required(paragraphs[0]));
  const comment = screen.getByRole("button", promptName);
  expect(comment.getAttribute("aria-keyshortcuts")).toBe("C");
  fireEvent.pointerMove(comment, { pointerType: "mouse" });
  settle(350);
  expect(screen.getByRole("tooltip").textContent).toBe("Comment on the picked paragraphC");
  reveal();
  expect(screen.getByRole("tooltip").textContent).toBe("Comment on the selected textC");
});

test.each(["hover", "focus"])("one Escape cancels the offer with the Comment tooltip open on %s", (trigger) => {
  const { reveal, settle } = touchReader();
  const { prompt, selection } = reveal();
  if (trigger === "focus") tabTo(prompt);
  else {
    fireEvent.pointerMove(prompt, { pointerType: "mouse" });
    settle(350);
  }
  expect(screen.getByRole("tooltip").textContent).toBe("Comment on the selected textC");
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
  expect(screen.queryByRole("region", { name: "Comment actions" })).toBeNull();
  expect(selection.isCollapsed).toBe(true);
});

test("a selection outside the reader retires a visible prompt", () => {
  const { getByTestId, reveal, select, changed, settle } = touchReader();
  reveal();
  select(required(getByTestId("outside").firstChild), 0, 4);
  changed();
  settle();
  expect(screen.queryByRole("button", promptName)).toBeNull();
});
test("a collapsed selection retires a visible prompt once no press guards it", () => {
  const { reveal, text, changed, settle } = touchReader();
  const { selection } = reveal();
  selection.collapse(text, 0);
  changed();
  settle();
  expect(screen.queryByRole("button", promptName)).toBeNull();
});
test.each([
  { name: "writeup", path: undefined },
  { name: "Markdown doc", path: "docs/seed.md" },
])("a held mouse click outside a $name retires its selection prompt on release", ({ path }) => {
  const { reveal, getByTestId, mouseCollapse } = touchReader([{ key: "overview", blocks: [block], path }]);
  reveal();
  mouseCollapse(getByTestId("outside"));
  expect(screen.queryByRole("button", promptName)).toBeNull();
});

function tripleClickParagraph(path?: string, revision?: ReaderRevision) {
  const first = { ...block, text: "red seed grows", html: "<p>red seed grows</p>" };
  const next = { ...second, text: "blue plant", html: "<p>blue plant</p>" };
  const { paragraphs, text, select, settle, mouseClick } = touchReader(
    [{ key: "overview", path, blocks: [first, next] }],
    revision,
  );
  const paragraph = required(paragraphs[0]);
  const actions = () => within(screen.getByRole("region", { name: "Comment actions" }));

  mouseClick(paragraph, 1, () => required(window.getSelection()).collapse(text, 5));
  settle(60);
  mouseClick(paragraph, 2, () => select(text, 4, 8));
  fireEvent.dblClick(paragraph, { detail: 2 });
  expect(within(actions().getByRole("status")).getByText("seed")).toBeTruthy();
  expect(actions().getByRole("button", promptName)).toBeTruthy();
  settle(60);
  mouseClick(paragraph, 3, () => select(text, 0, 0, required(paragraphs[1])));
  settle(250);
  return { first, actions: actions() };
}

test.each([
  { name: "writeup", path: undefined },
  { name: "Markdown doc", path: "docs/plan.md" },
])("a triple-click in the $name lets the reviewer comment on the whole paragraph", async ({ path }) => {
  const { first, actions } = tripleClickParagraph(path);
  expect(within(actions.getByRole("status")).getByText(first.text)).toBeTruthy();
  fireEvent.click(actions.getByRole("button", promptName));

  vi.useRealTimers();
  fireEvent.change(screen.getByRole("textbox", { name: "Comment" }), { target: { value: "Review this paragraph" } });
  fireEvent.click(screen.getByRole("button", { name: "Save comment" }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
  const request = fetchMock.mock.calls[0]?.[1];
  expect(request.method).toBe("POST");
  expect(JSON.parse(request.body).target).toEqual({
    ...(path ? { kind: "doc-span", path } : { kind: "writeup-span" }),
    blockId: first.id,
    quote: first.text,
    prefix: "",
    suffix: "",
  });
});

test.each(["full", "quiet"] as const)("a triple-click before a %s change label offers the whole paragraph", (level) => {
  act(() => setChangeLevel(level));
  onTestFinished(() => act(() => setChangeLevel("full")));
  const { first, actions } = tripleClickParagraph(undefined, {
    revision: 2,
    changedBlocks: [{ blockId: second.id, revision: 2 }],
  });
  expect(actions.getByRole("button", promptName)).toBeTruthy();
  expect(within(actions.getByRole("status")).getByText(first.text)).toBeTruthy();
});

test("the comment row keeps its height between clicks of a double-click on another word", () => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return this.getAttribute("aria-label") === "Comment actions" ? new DOMRect(0, 0, 800, 57) : new DOMRect();
  });
  const { paragraphs, container, select, settle, reveal, mouseClick } = touchReader();
  const { selection } = reveal();
  const paragraph = required(paragraphs[1]);
  const word = required(paragraph.firstChild);
  mouseClick(paragraph, 1, () => selection.collapse(word, 2));
  settle(60);
  expect(container.querySelector('[aria-label="Comment actions"]')).toBeNull();
  const placeholder = container.querySelector<HTMLElement>('[aria-hidden="true"][inert]');
  expect(placeholder?.style.height).toBe("57px");
  expect(placeholder?.childNodes.length).toBe(0);

  mouseClick(paragraph, 2, () => select(word, 0, second.text.length));
  fireEvent.dblClick(paragraph, { detail: 2 });
  const actions = within(screen.getByRole("region", { name: "Comment actions" }));
  expect(within(actions.getByRole("status")).getByText(second.text)).toBeTruthy();
  expect(actions.getByRole("button", promptName)).toBeTruthy();
  expect(container.querySelector('[aria-hidden="true"][inert]')).toBeNull();
});

test.each(["a single click", "a later press and release"])("the comment row expires 800 ms after %s", (gesture) => {
  const { paragraphs, container, text, settle, reveal, mouseClick } = touchReader();
  const { selection } = reveal();
  mouseClick(required(paragraphs[0]), 1, () => selection.collapse(text, 0));
  const placeholder = () => container.querySelector('[aria-hidden="true"][inert]');
  settle(799);
  expect(placeholder()).toBeTruthy();
  if (gesture === "a later press and release") {
    fireEvent.pointerDown(document.body, { pointerType: "mouse" });
    settle(799);
    expect(placeholder()).toBeTruthy();
    fireEvent.pointerUp(document.body, { pointerType: "mouse" });
    settle(799);
    expect(placeholder()).toBeTruthy();
  }
  settle(1);
  expect(placeholder()).toBeNull();
});

test("the comment row stays through a held press and expires 800 ms after release", () => {
  const { paragraphs, container, text, settle, reveal, mouseClick } = touchReader();
  const { selection } = reveal();
  mouseClick(required(paragraphs[0]), 1, () => selection.collapse(text, 0));
  fireEvent.pointerDown(document.body, { pointerType: "mouse" });
  settle(1000);
  const placeholder = required(container.querySelector('[aria-hidden="true"][inert]'));
  fireEvent.pointerUp(document.body, { pointerType: "mouse" });
  settle(799);
  expect(placeholder.isConnected).toBe(true);
  settle(1);
  expect(placeholder.isConnected).toBe(false);
});

function selectOutsideClosedFold(fold: string) {
  const group: ReaderGroup =
    fold === "topic"
      ? {
          key: "seeds",
          heading: "Seeds",
          topic: { slug: "seeds", title: "Seeds", importance: 1, summary: "" },
          blocks: [block],
        }
      : { key: "seeds", blocks: [], subsections: [{ key: "body", kind: "body", heading: "Details", blocks: [block] }] };
  const { reveal, paragraphs, select, changed, settle, mouseCollapse } = touchReader([
    group,
    { key: "other", blocks: [second] },
  ]);
  const toggle = fold === "topic" ? screen.getByRole("button", { name: "Seeds" }) : screen.getByText("Details");
  const toggleFold = () => {
    mouseCollapse(toggle);
    fireEvent.click(toggle);
  };
  if (fold === "details") toggleFold();
  const { prompt } = reveal();
  mouseCollapse(prompt);
  fireEvent.click(prompt);
  settle(600);
  const editor = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Comment" });
  fireEvent.change(editor(), { target: { value: "Keep these letters" } });
  const selectOther = (end = 4) => {
    select(required(required(paragraphs[1]).firstChild), 0, end);
    changed();
    settle();
  };
  selectOther();
  expect(screen.queryByRole("button", promptName)).toBeNull();
  toggleFold();
  selectOther();
  expect(screen.getByRole("button", promptName)).toBeTruthy();
  return { toggle, toggleFold, paragraph: required(paragraphs[0]), editor, selectOther };
}

test.each(["topic", "details"])("a form inside a closed %s fold keeps its draft and allows a new selection", (fold) => {
  const { toggleFold, editor, selectOther } = selectOutsideClosedFold(fold);
  toggleFold();
  expect(screen.queryByRole("button", promptName)).toBeNull();
  expect(editor().value).toBe("Keep these letters");
  expect(editor().closest("[data-commenting]")?.getAttribute("data-pick-block")).toBe(block.id);
  toggleFold();
  selectOther();
  fireEvent.click(screen.getByRole("button", promptName));
  expect(editor().closest("[data-commenting]")?.getAttribute("data-pick-block")).toBe(second.id);
  expect(editor().value).toBe("");
  const firstDraft = draftKey(id, { kind: "writeup-span", blockId: block.id, quote: "ee", prefix: "s", suffix: "d" });
  expect(localStorage.getItem(firstDraft)).toBe("Keep these letters");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("button", promptName)).toBeNull();
  selectOther(5);
  expect(screen.getByRole("button", promptName)).toBeTruthy();
});

test.each([
  { fold: "topic", reopen: "click" },
  { fold: "details", reopen: "click" },
  { fold: "topic", reopen: "navigation" },
])("reopening a $fold fold by $reopen retires the prompt and preserves the form", async ({ fold, reopen }) => {
  const { toggle, paragraph, editor } = selectOutsideClosedFold(fold);
  await act(async () => {
    if (reopen === "navigation") revealReadingTarget(paragraph);
    else toggle.click();
  });
  expect(screen.queryByRole("button", promptName)).toBeNull();
  expect(editor().value).toBe("Keep these letters");
  expect(editor().closest("[data-commenting]")?.getAttribute("data-pick-block")).toBe(block.id);
});
test("a touch tap opens the composer once with the latched text, though the selection clears in between", async () => {
  const { reveal, text, changed, settle } = touchReader();
  const { selection, prompt } = reveal();
  expect(fireEvent.pointerDown(prompt, { pointerType: "touch" })).toBe(false);
  selection.collapse(text, 0);
  changed();
  settle();
  expect(prompt.isConnected).toBe(true);
  fireEvent.pointerUp(prompt, { pointerType: "touch" });
  fireEvent.click(prompt);
  expect(screen.getAllByRole("textbox", { name: "Comment" })).toHaveLength(1);
  vi.useRealTimers();
  fireEvent.change(screen.getByRole("textbox", { name: "Comment" }), { target: { value: "The selected letters" } });
  fireEvent.click(screen.getByRole("button", { name: "Save comment" }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
  expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body).target).toMatchObject({ quote: "ee" });
});
test("a collapse while the pointer is still down keeps the prompt", () => {
  const { reveal, text, changed, settle } = touchReader();
  const { selection, prompt } = reveal();
  fireEvent.pointerDown(prompt, { pointerType: "touch" });
  selection.collapse(text, 0);
  changed();
  settle(1000);
  expect(screen.getByRole("button", promptName)).toBe(prompt);
});
test("a mouse click on the prompt opens the composer", () => {
  const { reveal } = touchReader();
  const { prompt } = reveal();
  fireEvent.click(prompt);
  expect(screen.getByRole("textbox", { name: "Comment" })).toBeTruthy();
});
test("keyboard activation after an earlier touch tap opens the composer", () => {
  const { reveal, settle } = touchReader();
  const { prompt } = reveal();
  fireEvent.pointerDown(prompt, { pointerType: "touch" });
  fireEvent.pointerUp(prompt, { pointerType: "touch" });
  settle(700);
  fireEvent.click(prompt);
  expect(screen.getByRole("textbox", { name: "Comment" })).toBeTruthy();
});
test("a mouse drag across paragraphs flashes no error until the button is released", () => {
  const { paragraphs, text, select, changed, settle } = touchReader();
  const end = required(required(paragraphs[1]).firstChild);
  fireEvent.pointerDown(required(paragraphs[0]), { pointerType: "mouse" });
  select(text, 1, 3, end);
  changed();
  settle();
  expect(screen.queryByText("Select text within one paragraph")).toBeNull();
  fireEvent.pointerUp(required(paragraphs[1]), { pointerType: "mouse" });
  fireEvent.mouseUp(required(paragraphs[1]));
  expect(screen.getByText("Select text within one paragraph")).toBeTruthy();
  const bar = within(screen.getByRole("region", { name: "Comment actions" }));
  expect(bar.queryByRole("button", { name: "Copy link" })).toBeNull();
  expect(bar.queryByRole("button", promptName)).toBeNull();
  fireEvent.click(bar.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("region", { name: "Comment actions" })).toBeNull();
  expect(window.getSelection()?.isCollapsed).toBe(true);
});

function tap(element: Element, pointerType = "touch") {
  fireEvent.pointerDown(element, { button: 0, pointerType });
  fireEvent.pointerUp(element, { button: 0, pointerType });
}

test.each([undefined, "docs/seed.md"])(
  "a pick and a selection share the bar and keep the icon's anchor (path %s)",
  async (path) => {
    const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    const url = `${location.origin}/r/${id}?${path ? "tab=docs&doc=docs%2Fseed.md" : "tab=writeup"}&from=1#block-${block.id}`;
    const { paragraphs, reveal, settle } = touchReader([{ key: "overview", blocks: [block], path }]);
    const paragraph = required(paragraphs[0]);
    const wrapper = required(paragraph.closest("[data-pick-block]"));
    const icon = screen.getByRole("button", { name: "Comment on block" });
    expect(icon.tabIndex).toBe(-1);
    tap(paragraph);
    expect(wrapper.getAttribute("aria-current")).toBe("true");
    const bar = screen.getByRole("region", { name: "Comment actions" });
    expect(screen.getByText("1 paragraph picked")).toBeTruthy();
    expect(bar.querySelector("bdi")?.textContent).toBe("seed");
    expect(bar.querySelector("bdi")?.dir).toBe("auto");
    expect(screen.getByRole("group", { name: "Paragraphs" }).contains(bar)).toBe(false);
    const copy = within(bar).getByRole("button", { name: "Copy link" });
    expect(
      within(bar)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Cancel", "Copy link", "Comment"]);
    fireEvent.pointerMove(copy, { pointerType: "mouse" });
    settle(350);
    expect(screen.getByRole("tooltip").textContent).toBe("Copy a link to the picked paragraph");
    await act(async () => fireEvent.click(copy));
    expect(write).toHaveBeenCalledExactlyOnceWith(url);
    expect(screen.getByText("Link copied")).toBeTruthy();
    expect(wrapper.hasAttribute("data-picked")).toBe(true);

    const { selection } = reveal();
    expect(bar.querySelector("bdi")?.textContent).toBe("ee");
    expect(screen.getByText("Text selected")).toBeTruthy();
    tabTo(copy);
    expect(screen.getByRole("tooltip").textContent).toBe("Copy a link to the selected text");
    await act(async () => fireEvent.click(copy));
    expect(write).toHaveBeenNthCalledWith(2, url);
    expect(selection.toString()).toBe("ee");
    write.mockRejectedValueOnce(new Error("denied"));
    await act(async () => fireEvent.click(copy));
    expect(screen.getByText("Could not copy the link.")).toBeTruthy();
    expect(bar.isConnected).toBe(true);
    expect(wrapper.hasAttribute("data-picked")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(selection.isCollapsed).toBe(true);
    expect(bar.isConnected).toBe(false);

    vi.useRealTimers();
    const save = async (count: number) => {
      fireEvent.change(screen.getByRole("textbox", { name: "Comment" }), { target: { value: "Review these seeds" } });
      fireEvent.click(screen.getByRole("button", { name: "Save comment" }));
      await waitFor(() => expect(screen.queryByRole("textbox", { name: "Comment" })).toBeNull());
      expect(fetchMock).toHaveBeenCalledTimes(count);
      return JSON.parse(fetchMock.mock.calls[count - 1]?.[1]?.body).target;
    };
    tap(paragraph, "pen");
    fireEvent.click(screen.getByRole("button", promptName));
    expect(wrapper.hasAttribute("data-picked")).toBe(false);
    expect(wrapper.hasAttribute("data-commenting")).toBe(true);
    const pickedTarget = await save(1);
    await waitFor(() => expect(document.activeElement === wrapper).toBe(true));
    expect(screen.queryByRole("region", { name: "Comment actions" })).toBeNull();
    expect(wrapper.hasAttribute("data-picked")).toBe(false);
    fireEvent.click(icon);
    expect(await save(2)).toEqual(pickedTarget);
    expect(pickedTarget).toEqual({
      ...(path ? { kind: "doc-span", path } : { kind: "writeup-span" }),
      blockId: block.id,
      quote: block.text,
      prefix: "",
      suffix: "",
    });
  },
);

test("a pending save from a paragraph pick keeps focus in the field the reviewer moved to", async () => {
  vi.useRealTimers();
  const pending = Promise.withResolvers<Response>();
  fetchMock.mockReturnValueOnce(pending.promise);
  const { paragraphs, container } = touchReader();
  const otherField = container.appendChild(document.createElement("input"));
  tap(required(paragraphs[0]));
  fireEvent.click(screen.getByRole("button", promptName));
  const editor = screen.getByRole("textbox", { name: "Comment" });
  fireEvent.change(editor, { target: { value: "Review these seeds" } });
  fireEvent.click(screen.getByRole("button", { name: "Save comment" }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  act(() => otherField.focus());
  await act(async () => pending.resolve(Response.json({ threadId: id, commentId: id }, { status: 201 })));
  await waitFor(() => expect(editor.isConnected).toBe(false));
  expect(document.activeElement).toBe(otherField);
});

test("the gutter menu opens at the paragraph Tab stop and returns focus after copying", async () => {
  vi.useRealTimers();
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  const { paragraphs } = touchReader();
  const first = required(paragraphs[0]?.closest<HTMLElement>("[data-pick-block]"));
  const next = required(paragraphs[1]?.closest<HTMLElement>("[data-pick-block]"));
  const menuButton = (block: HTMLElement) => within(block).getByRole("button", { name: "Block actions" });
  expect(menuButton(first).tabIndex).toBe(0);
  expect(menuButton(next).tabIndex).toBe(-1);
  act(() => first.focus());
  fireEvent.keyDown(first, { key: "ArrowDown" });
  expect(document.activeElement).toBe(next);
  expect(menuButton(first).tabIndex).toBe(-1);
  // happy-dom leaves native Tab traversal to the browser. The menu is the next tabbable descendant.
  expect(fireEvent.keyDown(next, { key: "Tab" })).toBe(true);
  expect(next.querySelector('[tabindex="0"]')).toBe(menuButton(next));
  act(() => menuButton(next).focus());
  fireEvent.keyDown(menuButton(next), { key: "Enter" });
  const menu = await screen.findByRole("menu");
  expect(menu.contains(document.activeElement)).toBe(true);
  expect(within(menu).getByRole("menuitem", { name: "Comment" })).toBeTruthy();
  fireEvent.click(within(menu).getByRole("menuitem", { name: "Copy link" }));
  expect(write).toHaveBeenCalledExactlyOnceWith(`${location.origin}/r/${id}?tab=writeup&from=1#block-${second.id}`);
  await waitFor(() => expect(document.activeElement).toBe(menuButton(next)));

  fireEvent.pointerDown(menuButton(first), { button: 0, pointerType: "mouse" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Comment" }));
  const editor = await screen.findByRole("textbox", { name: "Comment" });
  expect(first.contains(editor)).toBe(true);
  expect(document.activeElement).toBe(editor);
});

test("taps move or clear the pick and leave links, scrolling and mouse input alone", () => {
  const linked = { ...second, text: "plant seeds", html: '<p>plant <a href="#seeds">seeds</a></p>' };
  const { paragraphs, getByTestId } = touchReader([{ key: "overview", blocks: [block, linked] }]);
  const [first, next] = [required(paragraphs[0]), required(paragraphs[1])];
  const picked = () => document.querySelector("[data-picked]");
  tap(first);
  expect(picked()?.contains(first)).toBe(true);
  tap(next, "pen");
  expect(picked()?.contains(next)).toBe(true);
  const link = screen.getByRole("link", { name: "seeds" });
  act(() => link.focus());
  expect(picked()?.contains(next)).toBe(true);
  tap(link);
  expect(picked()).toBeNull();
  expect(fireEvent.click(link)).toBe(true);
  tap(first);
  tap(getByTestId("outside"));
  expect(picked()).toBeNull();
  fireEvent.pointerDown(first, { pointerType: "touch" });
  fireEvent.scroll(document);
  fireEvent.pointerUp(first, { pointerType: "touch" });
  expect(picked()).toBeNull();
  fireEvent.pointerDown(first, { pointerType: "mouse" });
  act(() => first.closest<HTMLElement>("[data-pick-block]")?.focus());
  fireEvent.pointerUp(first, { pointerType: "mouse" });
  fireEvent.click(first);
  expect(picked()).toBeNull();
  tap(first);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(picked()).toBeNull();
});

test("a paragraph under a focusable main picks except on a focusable descendant", () => {
  const inner = {
    ...block,
    text: "control text",
    html: '<p><b tabindex="0"><i tabindex="-2">control</i></b> <span tabindex="-2">text</span></p>',
  };
  const { container } = mount(
    // biome-ignore lint/a11y/noNoninteractiveTabindex: reproduce a focusable ancestor of the reader.
    <main tabIndex={0}>
      <BlockReader
        reviewId={id}
        revision={1}
        changedBlocks={[]}
        threads={[]}
        groups={[{ key: "overview", blocks: [inner] }]}
      />
    </main>,
  );
  tap(screen.getByText("control"));
  expect(container.querySelector("[data-picked]")).toBeNull();
  tap(screen.getByText("text"));
  expect(container.querySelector("[data-picked]")?.textContent).toContain(inner.text);
});

test("fields and overlays retire a selection on focus, and Escape on body clears its own offer", () => {
  const { reveal, container } = touchReader();
  const { selection, prompt } = reveal();
  const field = container.appendChild(document.createElement("input"));
  act(() => field.focus());
  expect(fireEvent.keyDown(field, { key: "Escape" })).toBe(true);
  expect(prompt.isConnected).toBe(false);
  expect(document.activeElement).toBe(field);
  field.blur();
  expect(document.activeElement).toBe(document.body);
  const second = reveal();
  const layer = container.appendChild(document.createElement("div"));
  layer.setAttribute("role", "dialog");
  layer.tabIndex = -1;
  expect(fireEvent.keyDown(document.body, { key: "Escape" })).toBe(true);
  expect(second.prompt.isConnected).toBe(true);
  act(() => layer.focus());
  expect(second.prompt.isConnected).toBe(false);
  layer.remove();
  reveal();
  expect(fireEvent.keyDown(document.body, { key: "Escape" })).toBe(false);
  expect(selection.isCollapsed).toBe(true);
  expect(screen.queryByRole("region", { name: "Comment actions" })).toBeNull();
});

test("a mouse press on Comment keeps the keyboard pick when the paragraph blurs to body", () => {
  const { paragraphs } = touchReader();
  const first = required(paragraphs[0]?.closest<HTMLElement>("[data-pick-block]"));
  act(() => first.focus());
  expect(first.hasAttribute("data-picked")).toBe(true);
  const comment = screen.getByRole("button", promptName);
  fireEvent.pointerDown(comment, { pointerType: "mouse" });
  // Safari blurs the paragraph without focusing the pressed button (relatedTarget is null).
  act(() => first.blur());
  expect(document.activeElement).toBe(document.body);
  fireEvent.pointerUp(comment, { pointerType: "mouse" });
  fireEvent.click(comment);
  const editor = screen.getByRole("textbox", { name: "Comment" });
  expect(editor.closest("[data-commenting]")).toBe(first);
});

test.each(["pick", "selection"])("Cancel in the bar restores the %s's paragraph as the roving stop", (kind) => {
  const { paragraphs, select } = touchReader();
  const first = required(paragraphs[0]?.closest<HTMLElement>("[data-pick-block]"));
  const second = required(paragraphs[1]?.closest<HTMLElement>("[data-pick-block]"));
  if (kind === "pick") {
    act(() => first.focus());
    fireEvent.keyDown(first, { key: "ArrowDown" });
  } else {
    select(required(paragraphs[1]?.firstChild), 1, 3);
    fireEvent.mouseUp(second);
  }
  const cancel = screen.getByRole("button", { name: "Cancel" });
  act(() => cancel.focus());
  fireEvent.click(cancel);
  expect(document.activeElement).toBe(second);
  expect(second.tabIndex).toBe(0);
  expect(first.hasAttribute("tabindex")).toBe(false);
  expect(second.hasAttribute("data-picked")).toBe(false);
  expect(window.getSelection()?.isCollapsed).toBe(true);
  expect(screen.queryByRole("region", { name: "Comment actions" })).toBeNull();
  fireEvent.keyDown(second, { key: "ArrowUp" });
  expect(document.activeElement).toBe(first);
});

test("Cancel in the bar restores the reading pane when the selected block has folded", () => {
  const { container, paragraphs, reveal } = touchReader();
  container.dataset.readingScroll = "";
  container.tabIndex = -1;
  reveal();
  const cancel = screen.getByRole("button", { name: "Cancel" });
  act(() => cancel.focus());
  required(paragraphs[0]?.closest<HTMLElement>("[data-pick-block]")).hidden = true;
  fireEvent.click(cancel);
  expect(document.activeElement).toBe(container);
});

test("folding a keyboard pick while Cancel has focus restores the reading pane", async () => {
  vi.useRealTimers();
  const { container, paragraphs } = touchReader();
  container.dataset.readingScroll = "";
  container.tabIndex = -1;
  const block = required(paragraphs[0]?.closest<HTMLElement>("[data-pick-block]"));
  act(() => block.focus());
  const cancel = screen.getByRole("button", { name: "Cancel" });
  act(() => cancel.focus());
  block.hidden = true;
  await waitFor(() => expect(cancel.isConnected).toBe(false));
  expect(document.activeElement).toBe(container);
});

test.each([
  { name: "writeup", path: undefined },
  { name: "Markdown doc", path: "docs/seed.md" },
])("the $name paragraph stop describes its keys outside the selectable text", ({ path }) => {
  const groups = [{ key: "overview", path, blocks: [block, second] }];
  const reader = (key: string | null, readOnly = false) => (
    <ReadOnlyReview value={readOnly}>
      <ShortcutHintKeys value={{ ...SHORTCUT_DEFAULTS, "thread.comment": key }}>
        <BlockReader reviewId={id} revision={1} changedBlocks={[]} threads={[]} groups={groups} />
      </ShortcutHintKeys>
    </ReadOnlyReview>
  );
  const { rerender } = mount(reader("c"));
  const root = screen.getByRole("group", { name: "Paragraphs" });
  const first = required(root.querySelector<HTMLElement>('[data-pick-block][tabindex="0"]'));
  const hint = required(document.getElementById(required(first.getAttribute("aria-describedby"))));
  expect(hint.hidden).toBe(true);
  expect(root.contains(hint)).toBe(false);
  expect(hint.textContent).toBe("Press C to comment. Up and Down move between paragraphs.");
  act(() => first.focus());
  fireEvent.keyDown(first, { key: "ArrowDown" });
  const next = required(root.querySelector<HTMLElement>('[data-pick-block][tabindex="0"]'));
  expect(next).toBe(document.activeElement);
  expect(next.getAttribute("aria-describedby")).toBe(hint.id);
  expect(first.hasAttribute("aria-describedby")).toBe(false);
  rerender(reader("r"));
  expect(next.getAttribute("aria-describedby")).toBe(hint.id);
  expect(hint.textContent).toBe("Press R to comment. Up and Down move between paragraphs.");
  rerender(reader(null));
  expect(hint.textContent).toBe("Up and Down move between paragraphs.");
  rerender(reader(null, true));
  expect(root.querySelector("[aria-describedby]")).toBeNull();
  expect(next.hasAttribute("tabindex")).toBe(false);
});

test("keyboard focus picks the roving paragraph, arrows include headings, and Escape keeps focus", () => {
  const heading = { ...block, id: "overview-00000000", kind: "heading" as const, html: "<h2>Grow</h2>" };
  const { paragraphs, reveal } = touchReader([{ key: "overview", blocks: [block, heading, second] }]);
  const first = required(paragraphs[0]?.closest<HTMLElement>("[data-pick-block]"));
  const next = required(paragraphs[1]?.closest<HTMLElement>("[data-pick-block]"));
  const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
  expect(first.tabIndex).toBe(0);
  expect(next.hasAttribute("tabindex")).toBe(false);
  act(() => first.focus());
  expect(first.hasAttribute("data-picked")).toBe(true);
  expect(fireEvent.keyDown(first, { key: "ArrowDown" })).toBe(false);
  const headingStop = required(screen.getByRole("heading", { name: "Grow" }).closest<HTMLElement>("[data-pick-block]"));
  expect(document.activeElement).toBe(headingStop);
  expect(screen.getByText("1 heading picked")).toBeTruthy();
  expect(fireEvent.keyDown(headingStop, { key: "ArrowDown" })).toBe(false);
  expect(document.activeElement).toBe(next);
  expect(next.getAttribute("aria-current")).toBe("true");
  expect(first.hasAttribute("tabindex")).toBe(false);
  expect(scroll).toHaveBeenCalledWith({ block: "nearest", behavior: "instant" });
  expect(fireEvent.keyDown(next, { key: "Escape" })).toBe(false);
  expect(document.activeElement).toBe(next);
  expect(next.tabIndex).toBe(0);
  expect(next.hasAttribute("data-picked")).toBe(false);
  expect(fireEvent.keyDown(next, { key: "ArrowUp" })).toBe(false);
  expect(document.activeElement).toBe(headingStop);
  fireEvent.keyDown(headingStop, { key: "ArrowUp" });
  expect(document.activeElement).toBe(first);
  const { selection } = reveal();
  expect(first.hasAttribute("data-picked")).toBe(false);
  expect(fireEvent.keyDown(first, { key: "Escape" })).toBe(false);
  expect(selection.isCollapsed).toBe(true);
  expect(screen.queryByRole("button", promptName)).toBeNull();
});
