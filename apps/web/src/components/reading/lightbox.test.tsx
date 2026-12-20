import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { RenderedBlock, RevisionView, ThreadView } from "@recense/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { type Element as HappyElement, PropertySymbol } from "happy-dom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { mapBlockText } from "../../lib/block-ranges.ts";
import { revealReadingTarget } from "../../lib/reading-reveal.ts";
import { blockAnchor, selectionToAnchor } from "../../lib/selection.ts";
import { shortDate } from "../../lib/time.ts";
import { CommentSurface } from "../../test/comment-surface.tsx";
import { ToastProvider } from "../ui/Toast.tsx";
import { BlockReader, type ReaderGroup } from "./BlockReader.tsx";
import { DIAGRAM_DRAW_TIMEOUT_MS } from "./MermaidBlock.tsx";

const reviewId = "11111111-1111-4111-8111-111111111111";
const media = (hash: string) => `/api/v1/media/${hash.repeat(64)}`;
const imageHtml = (hash: string, caption: string, alt = caption) =>
  `<span class="recense-media"><img src="${media(hash)}" alt="${alt}"><span class="recense-media-caption">${caption}</span></span>`;
const row: RenderedBlock = {
  id: "overview-11111111",
  section: "overview",
  kind: "paragraph",
  text: "Before After",
  html: `<p class="recense-media-row">${imageHtml("a", "Before")}${imageHtml("b", "After")}</p>`,
};
const pair: RenderedBlock = {
  ...row,
  text: "Before After\nMore room for seeds.",
  html: `<p class="recense-media-row recense-media-pair">${imageHtml("a", "Before")} ${imageHtml("b", "After")}\n<span class="recense-media-effect">More room for seeds.</span></p>`,
};
const diffPair: RenderedBlock = {
  ...pair,
  text: "Before After Diff\nMore room for seeds.",
  html: `<p class="recense-media-row recense-media-pair recense-media-pair-diff">${imageHtml("a", "Before")} ${imageHtml("b", "After")} ${imageHtml("c", "Diff").replace('class="recense-media"', 'class="recense-media recense-media-diff"')}\n<span class="recense-media-effect">More room for seeds.</span></p>`,
};
const mixedPairs: RenderedBlock = {
  ...diffPair,
  kind: "quote",
  text: `${diffPair.text}\n${pair.text}`,
  html: `<blockquote>${diffPair.html}${pair.html}</blockquote>`,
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
const paragraph: RenderedBlock = {
  id: "overview-22222222",
  section: "overview",
  kind: "paragraph",
  text: "Plant a seed.",
  html: "<p>Plant a seed.</p>",
};
const later: RenderedBlock = {
  id: "overview-33333333",
  section: "overview",
  kind: "paragraph",
  text: "garden.png",
  html: `<p>${imageHtml("c", "garden.png", "")}<span class="recense-media"><img alt="No source"></span><span class="recense-media"><img src="/other.png" alt="Other source"></span></p>`,
};
const groups: ReaderGroup[] = [
  { key: "overview", blocks: [row, paragraph] },
  { key: "details", blocks: [], subsections: [{ key: "body", kind: "body", heading: "Details", blocks: [later] }] },
];
let client: QueryClient;
let fetchMock: ReturnType<typeof vi.fn>;
let stageSize: { width: number; height: number };
let resize: () => void;
function viewport(phone: boolean) {
  vi.stubGlobal("matchMedia", () => ({ matches: !phone, addEventListener() {}, removeEventListener() {} }));
}
beforeEach(() => {
  localStorage.clear();
  window.getSelection()?.removeAllRanges();
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  fetchMock = vi.fn(async () => Response.json({ threadId: reviewId, commentId: reviewId }, { status: 201 }));
  vi.stubGlobal("fetch", fetchMock);
  viewport(false);
  stageSize = { width: 832, height: 632 };
  const rect = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return this.hasAttribute("data-lightbox-stage")
      ? { ...stageSize, x: 0, y: 0, top: 0, left: 0, right: stageSize.width, bottom: stageSize.height, toJSON() {} }
      : rect.call(this);
  });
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
});
afterEach(() => {
  cleanup();
  client.clear();
  window.getSelection()?.removeAllRanges();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
function mount(
  readerGroups = groups,
  {
    threads = [],
    strict,
    removedMedia,
  }: { threads?: ThreadView[]; strict?: boolean; removedMedia?: RevisionView["removedMedia"] } = {},
) {
  const ui = (next: ReaderGroup[], id = reviewId, revision = 1, nextRemovedMedia = removedMedia) => (
    <QueryClientProvider client={client}>
      <ToastProvider>
        <BlockReader
          removedMedia={nextRemovedMedia}
          reviewId={id}
          revision={revision}
          changedBlocks={[]}
          threads={threads}
          groups={next}
        />
      </ToastProvider>
    </QueryClientProvider>
  );
  const result = render(ui(readerGroups), { wrapper: CommentSurface, reactStrictMode: strict });
  return {
    ...result,
    replace: (...args: Parameters<typeof ui>) => result.rerender(ui(...args)),
  };
}
function open(name = "Before") {
  const opener = screen.getByRole("button", { name: `Open screenshot: ${name}` });
  act(() => opener.focus());
  fireEvent.click(opener);
  return opener;
}
const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
function expectUnavailable(control: HTMLButtonElement) {
  expect(control.getAttribute("aria-disabled")).toBe("true");
  expect(control.hasAttribute("disabled")).toBe(false);
}
function enter(control: HTMLButtonElement) {
  fireEvent.keyDown(control, { key: "Enter" });
  // happy-dom does not synthesize the native button click from a keyboard event.
  fireEvent.click(control, { detail: 0 });
  fireEvent.keyUp(control, { key: "Enter" });
}
const dialog = () => screen.getByRole("dialog");
const stage = () => {
  const element = dialog().querySelector<HTMLElement>("[data-lightbox-stage]");
  if (!element) throw new Error("Missing stage");
  return element;
};
function load() {
  const image = dialog().querySelector("img");
  if (!image) throw new Error("Missing image");
  Object.defineProperties(image, {
    naturalWidth: { configurable: true, value: 1600 },
    naturalHeight: { configurable: true, value: 1200 },
  });
  fireEvent.load(image);
  return image;
}
function drag(element: Element, from: [number, number], to: [number, number], pointerType = "touch", pointerId = 1) {
  fireEvent.pointerDown(element, { pointerId, pointerType, button: 0, clientX: from[0], clientY: from[1] });
  fireEvent.pointerMove(element, { pointerId, pointerType, clientX: to[0], clientY: to[1] });
  fireEvent.pointerUp(element, { pointerId, pointerType, clientX: to[0], clientY: to[1] });
}

function dispatchAt(element: Element, event: Event, timeStamp: number) {
  Object.defineProperty(event, "timeStamp", { value: timeStamp });
  fireEvent(element, event);
}
const pointer = (type: string) =>
  new PointerEvent(type, {
    bubbles: true,
    pointerId: 1,
    pointerType: "touch",
    button: 0,
    clientX: 400,
    clientY: 300,
  });
const clickOnly = () => new MouseEvent("click", { bubbles: true, detail: 0, clientX: 400, clientY: 300 });

test("marks only direct, declared media images, and refreshes marks when block HTML changes", () => {
  const { container, replace } = mount();
  const images = [...container.querySelectorAll("img")];
  for (const [index, caption] of ["Before", "After", "garden.png"].entries()) {
    expect(images[index]?.tabIndex).toBe(0);
    expect(images[index]?.getAttribute("role")).toBe("button");
    expect(images[index]?.getAttribute("aria-haspopup")).toBe("dialog");
    expect(images[index]?.getAttribute("aria-label")).toBe(`Open screenshot: ${caption}`);
  }
  for (const image of images.slice(3)) {
    expect(image.hasAttribute("tabindex")).toBe(false);
    expect(image.hasAttribute("role")).toBe(false);
    fireEvent.click(image);
    expect(screen.queryByRole("dialog")).toBeNull();
  }
  replace([{ key: "overview", blocks: [{ ...row, html: `<p>${imageHtml("a", "Updated")}</p>` }] }]);
  expect(button("Open screenshot: Updated").tabIndex).toBe(0);
});

test.each([
  "/api/v1/media/short",
  `/api/v1/media/${"A".repeat(64)}`,
  `${media("a")}?size=2`,
  `//localhost${media("a")}`,
  `${media("a")}/extra`,
])("rejects non-exact media src %s", (src) => {
  const { container } = mount([
    {
      key: "overview",
      blocks: [{ ...row, html: `<span class="recense-media"><img src="${src}" alt="Invalid"></span>` }],
    },
  ]);
  const image = container.querySelector("img");
  expect(image?.hasAttribute("role")).toBe(false);
});

test("ignores unwrapped images, nested images and author-prefixed wrappers", () => {
  const { container } = mount([
    {
      key: "overview",
      blocks: [
        {
          ...row,
          html: `<p><img src="${media("a")}"><span class="recense-media"><span><img src="${media("b")}"></span></span><span class="user-content-recense-media"><img src="${media("c")}"></span></p>`,
        },
      ],
    },
  ]);
  expect(container.querySelectorAll("img[role]")).toHaveLength(0);
});

test("opens in the shared reader with a plain caption and counter", () => {
  const { container } = mount(groups);
  open();
  expect(dialog().getAttribute("aria-modal")).toBe("true");
  expect(within(dialog()).getByRole("heading", { name: "Before" })).toBeTruthy();
  expect(within(dialog()).getByText("1 of 3")).toBeTruthy();
  expect(container.contains(dialog())).toBe(false);
  expect(document.activeElement).toBe(button("Close"));
});

test.each(["Enter", " "])("%s opens a focused screenshot and prevents the default action", (key) => {
  mount();
  const image = button("Open screenshot: After");
  act(() => image.focus());
  expect(fireEvent.keyDown(image, { key })).toBe(false);
  expect(within(dialog()).getByRole("heading", { name: "After" })).toBeTruthy();
  expect(within(dialog()).getByText("2 of 3")).toBeTruthy();
});

test("arrows and buttons navigate DOM order without wrapping; focus remains on the toolbar", () => {
  mount();
  open();
  expectUnavailable(button("Previous screenshot"));
  fireEvent.keyDown(dialog(), { key: "ArrowLeft" });
  fireEvent.keyDown(dialog(), { key: "ArrowRight" });
  expect(within(dialog()).getByRole("heading", { name: "After" })).toBeTruthy();
  const next = button("Next screenshot");
  act(() => next.focus());
  fireEvent.click(next);
  expect(within(dialog()).getByText("3 of 3")).toBeTruthy();
  expect(within(dialog()).getByRole("heading", { name: "garden.png" })).toBeTruthy();
  expect(next.isConnected).toBe(true);
  expectUnavailable(next);
  fireEvent.keyDown(dialog(), { key: "ArrowRight" });
  expect(within(dialog()).getByText("3 of 3")).toBeTruthy();
  fireEvent.keyDown(dialog(), { key: "ArrowLeft" });
  fireEvent.click(button("Previous screenshot"));
  expect(within(dialog()).getByText("1 of 3")).toBeTruthy();
});

test.each([
  ["Previous screenshot", "1 of 3", "ArrowRight"],
  ["Next screenshot", "3 of 3", "ArrowLeft"],
])("%s retains focus at the end and arrow navigation still works", (name, position, key) => {
  mount();
  open("After");
  const control = button(name);
  act(() => control.focus());
  enter(control);
  expect(within(dialog()).getByText(position)).toBeTruthy();
  expectUnavailable(control);
  expect(document.activeElement).toBe(control);
  enter(control);
  expect(within(dialog()).getByText(position)).toBeTruthy();
  expect(document.activeElement).toBe(control);
  fireEvent.keyDown(document.activeElement as HTMLElement, { key });
  expect(within(dialog()).getByText("2 of 3")).toBeTruthy();
  expect(control.getAttribute("aria-disabled")).toBe("false");
  expect(document.activeElement).toBe(control);
});

test.each(["Zoom in", "Zoom out", /^Fit to screen/])(
  "%s keeps focus through navigation and loading, and arrows keep working",
  (name) => {
    mount();
    open();
    load();
    fireEvent.click(button("Zoom in"));
    const control = button(name);
    act(() => control.focus());
    expect(control.getAttribute("aria-disabled")).toBe("false");
    fireEvent.click(button(/^Fit to screen/));
    expect(document.activeElement).toBe(control);
    fireEvent.keyDown(control, { key: "ArrowRight" });
    expect(within(dialog()).getByText("2 of 3")).toBeTruthy();
    expectUnavailable(control);
    expect(document.activeElement).toBe(control);
    enter(control);
    expect(dialog().querySelector("img")?.style.visibility).toBe("hidden");
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "ArrowRight" });
    expect(within(dialog()).getByText("3 of 3")).toBeTruthy();
    expect(document.activeElement).toBe(control);
    expect(load().style.transform).toContain("scale(0.5)");
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "ArrowLeft" });
    expect(within(dialog()).getByText("2 of 3")).toBeTruthy();
    expect(document.activeElement).toBe(control);
  },
);

test.each([
  ["Zoom out", 1, "scale(0.5)"],
  ["Zoom in", 6, "scale(4)"],
] as const)("%s retains focus and stops acting at its zoom limit", (name, presses, transform) => {
  mount();
  open();
  const image = load();
  if (name === "Zoom out") fireEvent.click(button("Zoom in"));
  const control = button(name);
  act(() => control.focus());
  for (let i = 0; i < presses; i++) enter(control);
  expect(image.style.transform).toContain(transform);
  expectUnavailable(control);
  expect(document.activeElement).toBe(control);
  const atLimit = image.style.transform;
  enter(control);
  expect(image.style.transform).toBe(atLimit);
  expect(document.activeElement).toBe(control);
});

test.each(["Zoom in", "Zoom out", /^Fit to screen/])("%s stays focusable and inert after an image error", (name) => {
  mount();
  open();
  const image = load();
  fireEvent.click(button("Zoom in"));
  const control = button(name);
  act(() => control.focus());
  const zoomBeforeError = button(/^Fit to screen/).textContent;
  fireEvent.error(image);
  expectUnavailable(control);
  expect(document.activeElement).toBe(control);
  enter(control);
  expect(button(/^Fit to screen/).textContent).toBe(zoomBeforeError);
  expect(within(dialog()).getByRole("status").textContent).toBe("The screenshot could not load.");
});

test.each(["Escape", "Close", "backdrop"])("%s closes and returns focus to the opener", async (method) => {
  mount();
  const opener = open();
  if (method === "Escape") fireEvent.keyDown(dialog(), { key: "Escape" });
  else if (method === "Close") fireEvent.click(button("Close"));
  else drag(stage(), [5, 5], [5, 5]);
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(opener));
});

test.each([false, true])(
  "comment handoff preserves textarea focus and cancellation restores the screenshot (phone=%s)",
  async (phone) => {
    viewport(phone);
    mount();
    const opener = open("After");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.click(button("Comment on screenshot"));
    const input = screen.getByRole("textbox", { name: "Comment" });
    // Let FocusScope's delayed unmount restoration run before checking the new editor.
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(document.activeElement).toBe(input);
    expect(screen.queryByRole("heading", { name: "After" })).toBeNull();
    expect(screen.getByText("Before After", { selector: "mark" })).toBeTruthy();
    if (phone) expect(screen.getByRole("dialog", { name: "New comment" })).toBeTruthy();
    else
      expect(input.closest(".em-reading-block")?.querySelector("[data-block-id]")?.getAttribute("data-block-id")).toBe(
        row.id,
      );
    vi.useRealTimers();
    fireEvent.click(button("Cancel"));
    await waitFor(() => expect(document.activeElement).toBe(opener));
  },
);

test.each(["skim topic", "glossary", "Details"])(
  "commenting on a gallery screenshot reveals its folded %s",
  async (kind) => {
    const folded: ReaderGroup = {
      key: "folded",
      heading: "Garden details",
      blocks: [later],
      ...(kind === "glossary"
        ? { presentation: "glossary" as const }
        : kind === "Details"
          ? {
              blocks: [],
              subsections: [{ key: "t-garden-body", kind: "body" as const, heading: "Details", blocks: [later] }],
            }
          : {
              topic: {
                slug: "garden",
                title: "Garden details",
                summary: "A synthetic garden",
                importance: 1,
                door: "two-way" as const,
                attention: "skim" as const,
              },
            }),
    };
    const { container } = mount([{ key: "overview", blocks: [row, paragraph] }, folded]);
    const section = container.querySelector<HTMLElement>('[data-reading-section="folded"]');
    if (!section) throw new Error("Missing folded group");
    const isFolded = () =>
      kind !== "skim topic"
        ? section.querySelector("details")?.open === false
        : section.querySelector('[hidden="until-found"]') !== null;
    expect(isFolded()).toBe(true);
    open();
    fireEvent.click(button("Next screenshot"));
    expect(within(dialog()).getByRole("heading", { name: "After" })).toBeTruthy();
    fireEvent.keyDown(dialog(), { key: "ArrowRight" });
    expect(within(dialog()).getByText("3 of 3")).toBeTruthy();
    expect(within(dialog()).getByRole("heading", { name: "garden.png" })).toBeTruthy();
    expect(isFolded()).toBe(true);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.click(button("Comment on screenshot"));
    const input = screen.getByRole("textbox", { name: "Comment" });
    expect(section.contains(input)).toBe(true);
    expect(isFolded()).toBe(false);
    expect(input.closest("[hidden], details:not([open])")).toBeNull();
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(document.activeElement).toBe(input);
    expect(screen.queryByRole("dialog")).toBeNull();
  },
);

test.each([
  ["revision", reviewId, 2],
  ["review", "22222222-2222-4222-8222-222222222222", 1],
] as const)("changing the %s closes the gallery snapshot", async (_kind, id, revision) => {
  const { replace } = mount();
  const opener = open();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  replace(groups, id, revision);
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(async () => {
    await vi.runAllTimersAsync();
  });
  expect(opener.isConnected).toBe(false);
  const nextOpener = open();
  expect(nextOpener).not.toBe(opener);
  expect(within(dialog()).getByText("1 of 3")).toBeTruthy();
});

test.each([undefined, "garden.md"])("comment submits the same block target with path %s", async (path) => {
  mount([{ key: "overview", blocks: [row], path }]);
  open("After");
  fireEvent.click(button("Comment on screenshot"));
  fireEvent.change(screen.getByRole("textbox", { name: "Comment" }), { target: { value: "A synthetic note" } });
  fireEvent.click(button("Save comment"));
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body).target).toEqual(
    path ? { kind: "doc-span", path, ...blockAnchor(row) } : { kind: "writeup-span", ...blockAnchor(row) },
  );
});

test("a screenshot in a heading can copy its section link and take a comment", async () => {
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  mount([{ key: "overview", blocks: [{ ...row, kind: "heading" }] }]);
  open();
  fireEvent.click(button("Copy link"));
  expect(write).toHaveBeenCalledExactlyOnceWith(`${location.origin}/r/${reviewId}?tab=writeup&from=1#block-${row.id}`);
  await screen.findByText("Link copied");
  expect(button("Comment on screenshot")).toBeTruthy();
});

test.each(["empty", "removed"])("hides Comment and Copy link when the block is %s", (kind) => {
  const block = kind === "empty" ? { ...row, text: "" } : row;
  const view = mount([{ key: "overview", blocks: [block] }]);
  open();
  if (kind === "removed") view.replace([]);
  expect(screen.queryByRole("button", { name: "Comment on screenshot" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Copy link" })).toBeNull();
});

test("loading, zoom buttons, image clicks, wheel and fit update the natural-size transform", () => {
  mount();
  open();
  expect(dialog().querySelector("img")?.style.visibility).toBe("hidden");
  expectUnavailable(button("Zoom in"));
  const image = load();
  expect(image.style.visibility).toBe("visible");
  expect(image.style.transform).toContain("scale(0.5)");
  expectUnavailable(button("Zoom out"));
  fireEvent.click(button("Zoom in"));
  expect(image.style.transform).toContain("scale(0.75)");
  fireEvent.click(image, { clientX: 400, clientY: 300 });
  expect(image.style.transform).toContain("scale(1)");
  fireEvent.click(button(/^Fit to screen/));
  expect(image.style.transform).toContain("scale(0.5)");
  expect(fireEvent.wheel(stage(), { deltaY: -1000, clientX: 400, clientY: 300 })).toBe(false);
  expect(image.style.transform).not.toContain("scale(0.5)");
  fireEvent.wheel(stage(), { deltaY: -1000 });
  expect(image.style.transform).toContain("scale(4)");
  expectUnavailable(button("Zoom in"));
  fireEvent.click(button("Next screenshot"));
  expect(dialog().querySelector("img")?.style.visibility).toBe("hidden");
  expect(load().style.transform).toContain("scale(0.5)");
});

test("arrow keys pan a zoomed image and navigate screenshots after fitting", () => {
  mount();
  open();
  const image = load();
  const zoomIn = button("Zoom in");
  act(() => zoomIn.focus());
  enter(zoomIn);
  const position = () => {
    const values = image.style.transform.match(/^translate\(([-\d.]+)px, ([-\d.]+)px\)/);
    if (!values) throw new Error("Missing image translation");
    return { x: Number(values[1]), y: Number(values[2]) };
  };
  const initial = position();
  expect(fireEvent.keyDown(zoomIn, { key: "ArrowRight" })).toBe(false);
  expect(position().x).toBeCloseTo(initial.x - stageSize.width * 0.15);
  expect(within(dialog()).getByText("1 of 3")).toBeTruthy();
  expect(fireEvent.keyDown(zoomIn, { key: "ArrowDown" })).toBe(false);
  expect(position().y).toBeCloseTo(initial.y - stageSize.height * 0.15);
  expect(fireEvent.keyDown(zoomIn, { key: "ArrowLeft" })).toBe(false);
  expect(position().x).toBeCloseTo(initial.x);
  expect(fireEvent.keyDown(zoomIn, { key: "ArrowUp" })).toBe(false);
  expect(position().y).toBeCloseTo(initial.y);
  expect(within(dialog()).getByText(/when zoomed in, the arrow keys move the image/)).toBeTruthy();
  fireEvent.click(button(/^Fit to screen/));
  expect(fireEvent.keyDown(zoomIn, { key: "ArrowRight" })).toBe(false);
  expect(within(dialog()).getByText("2 of 3")).toBeTruthy();
  expect(document.activeElement).toBe(zoomIn);
  load();
  enter(zoomIn);
  fireEvent.click(button("Previous screenshot"));
  expect(within(dialog()).getByText("1 of 3")).toBeTruthy();
});

test("the fit button's accessible name includes its visible zoom percentage", () => {
  mount();
  open();
  const fit = button(/^Fit to screen/);
  expect(fit.textContent).toBe("Fit");
  expect(fit.getAttribute("aria-label")).toBe("Fit to screen");
  load();
  expect(fit.textContent).toBe("50%");
  expect(button("Fit to screen, 50%")).toBe(fit);
  fireEvent.click(button("Zoom in"));
  expect(fit.textContent).toBe("75%");
  expect(button("Fit to screen, 75%")).toBe(fit);
  fireEvent.click(button("Next screenshot"));
  expect(fit.textContent).toBe("Fit");
  expect(fit.getAttribute("aria-label")).toBe("Fit to screen");
});

test.each(["pointercancel", "lostpointercapture"])("%s does not swallow the next click-only activation", (type) => {
  mount();
  open();
  const image = load();
  dispatchAt(image, pointer("pointerdown"), 100);
  dispatchAt(image, pointer(type), 150);
  dispatchAt(image, clickOnly(), 151);
  expect(image.style.transform).toContain("scale(1)");
});

test("the compatibility click immediately after a handled tap is ignored", () => {
  mount();
  open();
  const image = load();
  dispatchAt(image, pointer("pointerdown"), 100);
  dispatchAt(image, pointer("pointerup"), 200);
  expect(image.style.transform).toContain("scale(1)");
  dispatchAt(stage(), clickOnly(), 201);
  expect(image.style.transform).toContain("scale(1)");
  expect(screen.getByRole("dialog")).toBeTruthy();
  dispatchAt(image, clickOnly(), 202);
  expect(image.style.transform).toContain("scale(0.5)");
});

test("click-only activation after the suppression window toggles on its first try", () => {
  mount();
  open();
  const image = load();
  dispatchAt(image, pointer("pointerdown"), 100);
  dispatchAt(image, pointer("pointerup"), 200);
  expect(image.style.transform).toContain("scale(1)");
  dispatchAt(image, clickOnly(), 701);
  expect(image.style.transform).toContain("scale(0.5)");
});

test("a new pointerdown clears pending compatibility-click suppression", () => {
  mount();
  open();
  const image = load();
  dispatchAt(image, pointer("pointerdown"), 100);
  dispatchAt(image, pointer("pointerup"), 200);
  dispatchAt(image, pointer("pointerdown"), 250);
  dispatchAt(image, pointer("pointercancel"), 260);
  dispatchAt(image, clickOnly(), 261);
  expect(image.style.transform).toContain("scale(0.5)");
});

test("resize refits at fit and clamps while zoomed, including without ResizeObserver", () => {
  vi.stubGlobal("ResizeObserver", undefined);
  mount();
  open();
  const image = load();
  stageSize = { width: 432, height: 332 };
  fireEvent(window, new Event("resize"));
  expect(image.style.transform).toContain("scale(0.25)");
  fireEvent.click(image);
  expect(image.style.transform).toContain("scale(1)");
  stageSize = { width: 832, height: 632 };
  fireEvent(window, new Event("resize"));
  expect(image.style.transform).toContain("scale(1)");
});

test("ResizeObserver refits the stage", () => {
  mount();
  open();
  const image = load();
  stageSize = { width: 432, height: 332 };
  act(() => resize());
  expect(image.style.transform).toContain("scale(0.25)");
});

test("swipes navigate at fit, vertical moves do not close, and zoomed drags pan", () => {
  mount();
  open();
  load();
  drag(stage(), [400, 300], [100, 310]);
  expect(within(dialog()).getByText("2 of 3")).toBeTruthy();
  load();
  drag(stage(), [400, 300], [410, 500]);
  expect(within(dialog()).getByText("2 of 3")).toBeTruthy();
  drag(stage(), [100, 300], [400, 310], "mouse");
  expect(within(dialog()).getByText("1 of 3")).toBeTruthy();
  const image = load();
  drag(image, [400, 300], [400, 300]);
  const before = image.style.transform;
  expect(before).toContain("scale(1)");
  drag(image, [400, 300], [300, 250]);
  expect(image.style.transform).not.toBe(before);
  expect(within(dialog()).getByText("1 of 3")).toBeTruthy();
});

test("two touch pointers pinch without tapping or swiping on release", () => {
  mount();
  open();
  const image = load();
  const pointer = (pointerId: number, clientX: number) => ({
    pointerId,
    pointerType: "touch",
    button: 0,
    clientX,
    clientY: 300,
  });
  fireEvent.pointerDown(image, pointer(1, 300));
  fireEvent.pointerDown(image, pointer(2, 500));
  fireEvent.pointerMove(image, pointer(2, 700));
  expect(image.style.transform).toContain("scale(1)");
  fireEvent.pointerUp(image, pointer(2, 700));
  fireEvent.pointerUp(image, pointer(1, 300));
  expect(image.style.transform).toContain("scale(1)");
  expect(within(dialog()).getByText("1 of 3")).toBeTruthy();
});

test("image errors retain the caption and navigation; a single image has no navigation", () => {
  mount([{ key: "overview", blocks: [later] }]);
  open("garden.png");
  const image = dialog().querySelector("img");
  if (!image) throw new Error("Missing image");
  fireEvent.error(image);
  expect(within(dialog()).getByRole("status").textContent).toBe("The screenshot could not load.");
  expect(within(dialog()).getByRole("heading", { name: "garden.png" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Previous screenshot" })).toBeNull();
  expect(screen.queryByText("1 of 1")).toBeNull();
});

const clip: RenderedBlock = {
  ...paragraph,
  text: "Walkthrough",
  html: `<p><span class="recense-media recense-media-recording"><video src="${media("d")}" controls preload="metadata" playsinline aria-label="Demo"></video><span class="recense-media-caption">Walkthrough</span></span></p>`,
};
const clipGroups: ReaderGroup[] = [{ key: "overview", blocks: [clip] }];
function videoIn(container: HTMLElement) {
  const video = container.querySelector("video");
  if (!video) throw new Error("Missing recording");
  return video;
}

test("each inline player keeps its native controls and gains one text-free Enlarge button", () => {
  const double = { ...clip, html: clip.html.repeat(2), text: clip.text.repeat(2) };
  const { container, replace } = mount([{ key: "overview", blocks: [double] }], { strict: true });
  expect(container.querySelector("[data-block-id]")?.textContent).toBe(double.text);
  const wrappers = container.querySelectorAll<HTMLElement>(".recense-media-recording");
  expect(wrappers).toHaveLength(2);
  for (const wrapper of wrappers) {
    const video = videoIn(wrapper);
    for (const attr of ["role", "tabindex", "aria-haspopup"]) expect(video.hasAttribute(attr)).toBe(false);
    expect(fireEvent.keyDown(video, { key: "Enter" })).toBe(true);
    expect(fireEvent.click(video)).toBe(true);
    const enlarge = within(wrapper).getByRole("button", { name: "Enlarge recording" });
    expect(enlarge.getAttribute("aria-haspopup")).toBe("dialog");
    expect(enlarge.parentElement?.className).toBe("recense-media-enlarge");
    expect(enlarge.parentElement?.textContent).toBe("");
  }
  expect(screen.queryByRole("dialog")).toBeNull();
  replace(clipGroups);
  expect(button("Enlarge recording")).toBeTruthy();
  for (const wrapper of wrappers) expect(wrapper.querySelector(".recense-media-enlarge")).toBeNull();
  replace([{ key: "overview", blocks: [paragraph] }]);
  expect(container.querySelector(".recense-media-enlarge")).toBeNull();
});

test.each(["Enter", " "])(
  "Tab reaches Enlarge recording, %s opens the player and Escape returns focus",
  async (key) => {
    const { container } = mount(clipGroups, { strict: true });
    const inline = videoIn(container);
    const enlarge = button("Enlarge recording");
    // happy-dom leaves native Tab traversal to the browser.
    expect(fireEvent.keyDown(inline, { key: "Tab" })).toBe(true);
    expect(inline.parentElement?.querySelector("button")).toBe(enlarge);
    expect(enlarge.disabled).toBe(false);
    expect(enlarge.tabIndex).toBe(0);
    act(() => enlarge.focus());
    expect(fireEvent.keyDown(enlarge, { key })).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    if (key === " ") fireEvent.keyUp(enlarge, { key });
    fireEvent.click(enlarge, { detail: 0 });
    if (key === "Enter") fireEvent.keyUp(enlarge, { key });
    expect(screen.getByRole("dialog", { name: clip.text })).toBeTruthy();
    expect(dialog().querySelector("footer")?.textContent).toBe(clip.text);
    const large = videoIn(dialog());
    expect(large).not.toBe(inline);
    expect(large.getAttribute("src")).toBe(media("d"));
    expect(large.getAttribute("aria-label")).toBe(clip.text);
    expect(large.controls).toBe(true);
    expect(large.hasAttribute("playsinline")).toBe(true);
    expect(large.getAttribute("preload")).toBe("auto");
    fireEvent.keyDown(dialog(), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(enlarge));
  },
);

test("Tab traverses a lone recording's native controls and wraps in both directions", () => {
  mount(clipGroups);
  fireEvent.click(button("Enlarge recording"));
  const large = videoIn(dialog());
  const first = button("Zoom out");
  expect(fireEvent.keyDown(button("Close"), { key: "Tab" })).toBe(true);
  act(() => large.focus());
  expect(fireEvent.keyDown(large, { key: "Tab" })).toBe(true);
  expect(document.activeElement).toBe(large);

  // happy-dom does not tab through native controls. Simulate leaving the last one.
  const guard = stage().nextElementSibling;
  if (!(guard instanceof HTMLElement)) throw new Error("Missing focus guard");
  expect(guard.tabIndex).toBe(0);
  act(() => guard.focus());
  expect(document.activeElement).toBe(first);
  expect(fireEvent.keyDown(first, { key: "Tab", shiftKey: true })).toBe(false);
  expect(document.activeElement).toBe(large);
});

test("a recording in a gallery is followed by Previous and Next in the tab order", () => {
  mount([{ key: "overview", blocks: [clip, row] }]);
  fireEvent.click(button("Enlarge recording"));
  const large = videoIn(dialog());
  const stops = [...dialog().querySelectorAll<HTMLElement>("*")].filter((element) => element.tabIndex >= 0);
  expect(stops.slice(-3)).toEqual([large, button("Previous"), button("Next")]);
});

test.each([false, true])(
  "StrictMode preserves time, playback settings and play state (playing=%s)",
  async (playing) => {
    const { container } = mount(clipGroups, { strict: true });
    const inline = videoIn(container);
    inline.currentTime = 5;
    inline.muted = true;
    inline.volume = 0.3;
    inline.playbackRate = 1.5;
    if (playing) await inline.play();
    fireEvent.click(button("Enlarge recording"));
    expect(inline.paused).toBe(true);
    const large = videoIn(dialog());
    expect(large.currentTime).toBe(0);
    expect(large.paused).toBe(true);
    expect(Number.parseFloat(large.style.aspectRatio)).toBe(16 / 10);
    Object.defineProperties(large, {
      videoWidth: { configurable: true, value: 360 },
      videoHeight: { configurable: true, value: 640 },
    });
    try {
      fireEvent.loadedMetadata(large);
      expect(Number.parseFloat(large.style.aspectRatio)).toBe(360 / 640);
      expect(large.currentTime).toBe(5);
      expect(large.paused).toBe(!playing);
      expect(large.muted).toBe(true);
      expect(large.volume).toBe(0.3);
      expect(large.playbackRate).toBe(1.5);
      large.currentTime = 13;
      large.muted = false;
      large.volume = 0.7;
      large.playbackRate = 0.75;
      fireEvent.click(button("Close"));
      expect(large.paused).toBe(true);
      expect(inline.currentTime).toBe(13);
      expect(inline.paused).toBe(true);
      expect(inline.muted).toBe(false);
      expect(inline.volume).toBe(0.7);
      expect(inline.playbackRate).toBe(0.75);
    } finally {
      Reflect.deleteProperty(large, "videoWidth");
      Reflect.deleteProperty(large, "videoHeight");
    }
  },
);

test("cached metadata restores the time even if the browser blocks resuming playback", async () => {
  const { container } = mount(clipGroups);
  const inline = videoIn(container);
  inline.currentTime = 8;
  await inline.play();
  const readyState = vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockReturnValue(1);
  const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockRejectedValue(new Error("Playback blocked"));
  try {
    fireEvent.click(button("Enlarge recording"));
    const large = videoIn(dialog());
    expect(large.currentTime).toBe(8);
    expect(large.paused).toBe(true);
    expect(play).toHaveBeenCalledOnce();
    expect(within(dialog()).queryByRole("status")).toBeNull();
  } finally {
    readyState.mockRestore();
    play.mockRestore();
  }
});

test("stepping between recordings hands time back only after metadata, even for the same source", async () => {
  const another = { ...clip, id: "overview-55555555" };
  const { container } = mount([{ key: "overview", blocks: [clip, another] }]);
  const [first, second] = container.querySelectorAll("video");
  if (!first || !second) throw new Error("Missing inline players");
  first.currentTime = 3;
  second.currentTime = 9;
  fireEvent.click(screen.getAllByRole("button", { name: "Enlarge recording" })[0] as HTMLElement);
  const large = videoIn(dialog());
  fireEvent.loadedMetadata(large);
  await large.play();
  large.currentTime = 12;
  large.playbackRate = 2;
  fireEvent.click(button("Next recording"));
  expect(first.currentTime).toBe(12);
  expect(first.playbackRate).toBe(2);
  expect(first.paused).toBe(true);
  expect(large.paused).toBe(true);
  const loading = videoIn(dialog());
  expect(loading).not.toBe(large);
  fireEvent.click(button("Previous recording"));
  expect(second.currentTime).toBe(9);
  fireEvent.loadedMetadata(loading);
  expect(loading.currentTime).toBe(0);
  const reopened = videoIn(dialog());
  fireEvent.loadedMetadata(reopened);
  expect(reopened.currentTime).toBe(12);
  expect(reopened.playbackRate).toBe(2);
  expect(reopened.paused).toBe(true);
});

test("closing before metadata or after inline removal never overwrites the inline time or settings", () => {
  const { container, replace } = mount(clipGroups);
  const inline = videoIn(container);
  inline.currentTime = 7;
  inline.volume = 0.4;
  fireEvent.click(button("Enlarge recording"));
  videoIn(dialog()).volume = 0.6;
  fireEvent.click(button("Close"));
  expect(inline.currentTime).toBe(7);
  expect(inline.volume).toBe(0.4);
  fireEvent.click(button("Enlarge recording"));
  const large = videoIn(dialog());
  fireEvent.loadedMetadata(large);
  large.currentTime = 16;
  large.volume = 0.8;
  replace([]);
  expect(inline.isConnected).toBe(false);
  fireEvent.click(button("Close"));
  expect(inline.currentTime).toBe(7);
  expect(inline.volume).toBe(0.4);
});

test.each([3, 4])("recording error %i hides Enlarge and excludes the item from the gallery", (code) => {
  const { container } = mount([{ key: "overview", blocks: [row, clip] }]);
  const video = videoIn(container);
  const enlarge = button("Enlarge recording");
  const host = enlarge.parentElement;
  const error = vi.spyOn(video, "error", "get").mockReturnValue({ code } as MediaError);
  try {
    fireEvent.click(enlarge);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.error(video);
    expect(host?.hidden).toBe(true);
    expect(screen.queryByRole("button", { name: "Enlarge recording" })).toBeNull();
    error.mockReturnValue(null);
    open();
    expect(within(dialog()).getByText("1 of 2")).toBeTruthy();
    fireEvent.click(button("Close"));
    fireEvent.canPlay(video);
    expect(host?.hidden).toBe(false);
    fireEvent.click(enlarge);
    expect(within(dialog()).getByText("3 of 3")).toBeTruthy();
  } finally {
    error.mockRestore();
  }
});

test.each([
  [3, "Escape"],
  [3, "Close"],
] as const)("large player error %i hides Enlarge and %s restores focus to the recording block", async (code, how) => {
  const { container } = mount([{ key: "overview", blocks: [row, clip] }]);
  const inline = videoIn(container);
  const block = inline.closest("[data-block-id]");
  const enlarge = button("Enlarge recording");
  act(() => enlarge.focus());
  fireEvent.click(enlarge);
  const large = videoIn(dialog());
  fireEvent.loadedMetadata(large);
  vi.spyOn(large, "error", "get").mockReturnValue({ code } as MediaError);
  fireEvent.error(large);
  expect(within(dialog()).getByRole("status").textContent).toBe("The recording could not play.");
  if (how === "Escape") fireEvent.keyDown(dialog(), { key: "Escape" });
  else fireEvent.click(button("Close"));
  expect(inline.parentElement?.hasAttribute("data-recense-unplayable")).toBe(true);
  expect(enlarge.parentElement?.hidden).toBe(true);
  await waitFor(() => expect(document.activeElement).toBe(block));
  fireEvent.loadedData(inline);
  fireEvent.canPlay(inline);
  expect(inline.parentElement?.hasAttribute("data-recense-unplayable")).toBe(true);
  expect(screen.queryByRole("button", { name: "Enlarge recording" })).toBeNull();
  open();
  expect(within(dialog()).getByText("1 of 2")).toBeTruthy();
});

test.each([2, 4])("lightbox error %i leaves the inline recording available", (code) => {
  const { container } = mount(clipGroups);
  const inline = videoIn(container);
  if (code === 4) fireEvent.loadedMetadata(inline);
  fireEvent.click(button("Enlarge recording"));
  const large = videoIn(dialog());
  vi.spyOn(large, "error", "get").mockReturnValue({ code } as MediaError);
  fireEvent.error(large);
  expect(within(dialog()).getByRole("status").textContent).toBe("The recording could not play.");
  fireEvent.click(button("Close"));
  expect(inline.parentElement?.hasAttribute("data-recense-unplayable")).toBe(false);
  expect(button("Enlarge recording")).toBeTruthy();
});

test.each(["disabled", "removed"])("focus finds a reading target when Enlarge is %s", async (reason) => {
  const { container, replace } = mount(clipGroups);
  const enlarge = button("Enlarge recording");
  act(() => enlarge.focus());
  fireEvent.click(enlarge);
  if (reason === "removed") replace([]);
  else enlarge.disabled = true;
  fireEvent.click(button("Close"));
  const target = container.querySelector(reason === "removed" ? ".em-reading-column" : "[data-block-id]");
  await waitFor(() => expect(document.activeElement).toBe(target));
});

test("after stepping, focus returns to the opening recording block when Enlarge is disabled", async () => {
  mount([{ key: "overview", blocks: [later, clip] }]);
  const enlarge = button("Enlarge recording");
  act(() => enlarge.focus());
  fireEvent.click(enlarge);
  fireEvent.click(button("Previous"));
  expect(within(dialog()).getByRole("heading").textContent).toBe(later.text);
  enlarge.disabled = true;
  fireEvent.click(button("Close"));
  await waitFor(() => expect(document.activeElement?.hasAttribute("data-block-id")).toBe(true));
  expect(document.activeElement?.getAttribute("data-block-id")).toBe(clip.id);
});

test.each([`${media("d")}?download`, `${media("d")} `, media("D"), "/api/v1/media/short"])(
  "rejects a recording with non-exact src %s on activation and in the gallery",
  (src) => {
    mount([{ key: "overview", blocks: [row, { ...clip, html: clip.html.replace(media("d"), src) }] }]);
    fireEvent.click(button("Enlarge recording"));
    expect(screen.queryByRole("dialog")).toBeNull();
    open();
    expect(within(dialog()).getByText("1 of 2")).toBeTruthy();
  },
);

test.each([
  [" ", "Demo", "Demo"],
  [" ", "", "Recording"],
  ["&lt;img src=x onerror=alert(1)&gt;", "Demo", "<img src=x onerror=alert(1)>"],
])("recording title uses plain caption %s, then the video label '%s', then a default", (caption, label, title) => {
  const html = clip.html.replace(clip.text, caption).replace("Demo", label);
  mount([{ key: "overview", blocks: [{ ...clip, html }] }]);
  fireEvent.click(button("Enlarge recording"));
  expect(within(dialog()).getByRole("heading").textContent).toBe(title);
  expect(videoIn(dialog()).getAttribute("aria-label")).toBe(title);
  expect(dialog().querySelector("img, [onerror]")).toBeNull();
});

test("recording failure keeps the caption and gallery navigation", () => {
  mount([{ key: "overview", blocks: [clip, row] }]);
  fireEvent.click(button("Enlarge recording"));
  fireEvent.error(videoIn(dialog()));
  expect(within(dialog()).getByRole("status").textContent).toBe("The recording could not play.");
  expect(within(dialog()).getByRole("heading").textContent).toBe(clip.text);
  fireEvent.click(button("Next"));
  expect(within(dialog()).getByRole("heading").textContent).toBe("Before");
});

test.each([undefined, "garden.md"])(
  "recording actions use the block and its unmodified caption with path %s",
  async (path) => {
    const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    mount([{ key: "overview", blocks: [clip], path }]);
    fireEvent.click(button("Enlarge recording"));
    fireEvent.click(button("Copy link"));
    expect(write).toHaveBeenCalledWith(expect.stringContaining(`#block-${clip.id}`));
    fireEvent.click(button("Comment on recording"));
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "Comment" }), { target: { value: "A synthetic note" } });
    fireEvent.click(button("Save comment"));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body).target).toEqual(
      path ? { kind: "doc-span", path, ...blockAnchor(clip) } : { kind: "writeup-span", ...blockAnchor(clip) },
    );
  },
);

test.each(["click", "Enter", " "])(
  "%s opens a screenshot after text selection and clears the selection prompt",
  (activation) => {
    const { container } = mount();
    const node = container.querySelector(`[data-block-id="${paragraph.id}"] p`)?.firstChild;
    if (!node) throw new Error("Missing paragraph");
    const range = document.createRange();
    range.setStart(node, 0);
    range.setEnd(node, 5);
    const selection = window.getSelection();
    selection?.addRange(range);
    fireEvent.mouseUp(node.parentElement as HTMLElement);
    expect(button("Comment")).toBeTruthy();
    expect(selection?.isCollapsed).toBe(false);
    const image = button("Open screenshot: Before");
    if (activation === "click") fireEvent.click(image);
    else {
      act(() => image.focus());
      expect(fireEvent.keyDown(image, { key: activation })).toBe(false);
    }
    expect(within(dialog()).getByRole("heading", { name: "Before" })).toBeTruthy();
    expect(selection?.rangeCount).toBe(0);
    expect(selection?.isCollapsed).toBe(true);
    expect(container.querySelector('[aria-label="Comment actions"]')).toBeNull();
  },
);

test.each([".recense-media-caption", "p.recense-media-row"])(
  "clicking %s does not open a screenshot or clear selection",
  (selector) => {
    const { container } = mount();
    const element = container.querySelector(selector);
    if (!element) throw new Error("Missing screenshot caption or row");
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection();
    selection?.addRange(range);
    fireEvent.click(element);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(selection?.isCollapsed).toBe(false);
  },
);

test.each(["ctrlKey", "metaKey", "altKey", "shiftKey"])("modifier %s does not open a screenshot", (modifier) => {
  mount();
  fireEvent.click(button("Open screenshot: Before"), { [modifier]: true });
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("hostile captions stay literal text and caption fallbacks remain accessible", () => {
  const hostile = "<img src=x onerror=alert(1)>";
  mount([
    { key: "overview", blocks: [{ ...row, html: `<p>${imageHtml("a", "&lt;img src=x onerror=alert(1)&gt;")}</p>` }] },
  ]);
  open(hostile);
  expect(within(dialog()).getByRole("heading").textContent).toBe(hostile);
  expect(dialog().querySelectorAll("img")).toHaveLength(1);
  expect(dialog().querySelector("[onerror]")).toBeNull();
  expect(dialog().querySelector("img")?.getAttribute("src")).toBe(media("a"));
});

test.each([
  ["Alternative", "Alternative"],
  ["", "Screenshot"],
])("missing caption falls back from alt '%s' to '%s'", (alt, name) => {
  mount([
    {
      key: "overview",
      blocks: [
        {
          ...row,
          html: `<span class="recense-media"><img src="${media("a")}" alt="${alt}"><span class="recense-media-caption"> </span></span>`,
        },
      ],
    },
  ]);
  open(name);
  expect(within(dialog()).getByRole("heading", { name })).toBeTruthy();
});

const diagramBlock: RenderedBlock = {
  id: "overview-44444444",
  section: "overview",
  kind: "diagram",
  text: "graph TD; A-->B",
  source: "graph TD; A-->B",
  html: "",
};
const mixedGroups: ReaderGroup[] = [
  {
    key: "overview",
    blocks: [
      { ...row, text: "Before", html: `<p>${imageHtml("a", "Before")}</p>` },
      diagramBlock,
      { ...later, text: "After", html: `<p>${imageHtml("b", "After")}</p>` },
    ],
  },
];
const allMedia: ReaderGroup[] = [{ key: "overview", blocks: [later, clip, diagramBlock] }];

test("gallery arrows follow reading order across screenshots, recordings and diagrams with toolbar focus", () => {
  mount(allMedia);
  open("garden.png");
  load();
  const zoom = button("Zoom in");
  act(() => zoom.focus());
  expect(within(dialog()).getByText(/between screenshots, diagrams and recordings/)).toBeTruthy();
  fireEvent.keyDown(zoom, { key: "ArrowRight" });
  fireEvent.loadedMetadata(videoIn(dialog()));
  expect(document.activeElement).toBe(zoom);
  expectUnavailable(zoom);
  expectUnavailable(button("Zoom out"));
  expectUnavailable(button("Fit to screen"));
  expect(within(dialog()).getByText("2 of 3")).toBeTruthy();
  expect(within(dialog()).getByText(/In the player, Left and Right arrows seek/)).toBeTruthy();
  expect(within(dialog()).queryByText(/zoomed in/)).toBeNull();
  fireEvent.keyDown(zoom, { key: "ArrowRight" });
  expect(within(dialog()).getByText("3 of 3")).toBeTruthy();
  expect(within(dialog()).getByRole("heading").textContent).toBe("Diagram");
  fireEvent.click(button("Previous"));
  expect(within(dialog()).getByRole("heading").textContent).toBe(clip.text);
});

test("the player keeps arrow keys, taps and drags while its backdrop can still swipe and close", () => {
  mount(allMedia);
  const icon = button("Enlarge recording").querySelector("svg");
  if (!icon) throw new Error("Missing Enlarge icon");
  fireEvent.click(icon);
  const large = videoIn(dialog());
  const capture = vi.fn();
  stage().setPointerCapture = capture;
  act(() => large.focus());
  expect(document.activeElement).toBe(large);
  for (const key of ["ArrowRight", "ArrowLeft"]) expect(fireEvent.keyDown(large, { key })).toBe(true);
  drag(large, [400, 300], [400, 300]);
  fireEvent.click(large);
  drag(large, [400, 300], [100, 300]);
  drag(large, [100, 300], [400, 300], "mouse");
  expect(capture).not.toHaveBeenCalled();
  expect(videoIn(dialog())).toBe(large);
  drag(stage(), [400, 30], [100, 30]);
  expect(within(dialog()).getByText("3 of 3")).toBeTruthy();
  fireEvent.click(button("Previous"));
  drag(stage(), [20, 20], [20, 20]);
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("Enlarge recording bypasses selection, paragraph picks and a thread on the caption", () => {
  vi.stubGlobal("CSS", { highlights: new Map() });
  vi.stubGlobal("Highlight", Set);
  vi.spyOn(Range.prototype, "getClientRects").mockReturnValue([new DOMRect(10, 10, 100, 30)] as unknown as DOMRectList);
  const thread: ThreadView = {
    id: reviewId,
    createdOn: 1,
    state: "open",
    target: { kind: "writeup-span", ...blockAnchor(clip) },
    placement: {
      status: "placed",
      location: { kind: "writeup-span", blockId: clip.id, start: 0, end: clip.text.length },
    },
    comments: [{ id: "22222222-2222-4222-8222-222222222222", author: "user", body: "A note", sent: true, sentOn: 1 }],
  };
  const { container } = mount(clipGroups, { threads: [thread] });
  const caption = screen.getByText(clip.text);
  const enlarge = button("Enlarge recording");
  const range = document.createRange();
  range.selectNodeContents(caption);
  window.getSelection()?.addRange(range);
  const release = vi.fn();
  container.addEventListener("mouseup", release);
  container.addEventListener("keyup", release);
  fireEvent.mouseUp(enlarge);
  fireEvent.keyUp(enlarge, { key: "Enter" });
  expect(release).not.toHaveBeenCalled();
  expect(screen.queryByRole("region", { name: "Comment actions" })).toBeNull();
  window.getSelection()?.removeAllRanges();
  const point = { pointerType: "touch", button: 0, clientX: 20, clientY: 20 };
  fireEvent.pointerDown(enlarge, point);
  fireEvent.pointerUp(enlarge, point);
  expect(container.querySelector("[data-picked]")).toBeNull();
  fireEvent.click(enlarge, point);
  expect(videoIn(dialog())).toBeTruthy();
  expect(container.querySelector("[data-reading-thread-popover]")).toBeNull();
  fireEvent.click(button("Close"));
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(caption, point);
  expect(screen.getByRole("dialog", { name: "Comment thread" })).toBeTruthy();
});

function diagramFrame() {
  const frame = dialog().querySelector("iframe");
  if (!frame) throw new Error("Missing diagram frame");
  const post = vi.fn();
  Object.defineProperty(frame, "contentWindow", { value: { postMessage: post } });
  return { frame, post };
}
function frameSize(frame: HTMLIFrameElement, data: unknown) {
  fireEvent(window, new MessageEvent("message", { source: frame.contentWindow, data }));
}
function diagramSubject() {
  const subject = dialog().querySelector<HTMLElement>("div[data-lightbox-subject]");
  if (!subject) throw new Error("Missing diagram subject");
  return subject;
}
function loadDiagram() {
  const { frame, post } = diagramFrame();
  fireEvent.load(frame);
  frameSize(frame, { type: "size", height: 200, natural: { width: 400, height: 200 } });
  return { frame, post, subject: diagramSubject() };
}

test("Enlarge joins screenshots and diagrams in DOM order, with mixed labels and arrow navigation", () => {
  mount(mixedGroups);
  const icon = button("Enlarge diagram").querySelector("svg");
  if (!icon) throw new Error("Missing Enlarge icon");
  fireEvent.click(icon);
  expect(within(dialog()).getByText("2 of 3")).toBeTruthy();
  expect(within(dialog()).getByRole("heading", { name: "Diagram" }).className).toBe("sr-only");
  expect(dialog().querySelector("footer")).toBeNull();
  expect(
    within(dialog()).getByText(
      "Diagram 2 of 3. Left and Right arrows move between screenshots and diagrams; when zoomed in, the arrow keys move the diagram. Escape closes.",
    ),
  ).toBeTruthy();
  expect(button("Next")).toBeTruthy();
  fireEvent.click(button("Previous"));
  expect(within(dialog()).getByText("1 of 3")).toBeTruthy();
  expect(within(dialog()).getByRole("heading", { name: "Before" })).toBeTruthy();
  expect(dialog().querySelector("footer")).not.toBeNull();
  expect(dialog().querySelector("iframe")).toBeNull();
  expect(load().style.transform).toContain("scale(0.5)");
  fireEvent.click(button("Next"));
  expect(within(dialog()).getByText("2 of 3")).toBeTruthy();
  const first = loadDiagram();
  expect(first.subject.style.transform).toContain("scale(2)");
  fireEvent.click(button("Next"));
  expect(within(dialog()).getByText("3 of 3")).toBeTruthy();
  expect(within(dialog()).getByRole("heading", { name: "After" })).toBeTruthy();
  expect(load().style.transform).toContain("scale(0.5)");
  fireEvent.keyDown(dialog(), { key: "ArrowLeft" });
  expect(within(dialog()).getByText("2 of 3")).toBeTruthy();
  expect(diagramSubject().style.visibility).toBe("hidden");
  expect(loadDiagram().frame).not.toBe(first.frame);
  fireEvent.keyDown(dialog(), { key: "ArrowLeft" });
  expect(within(dialog()).getByText("1 of 3")).toBeTruthy();
  fireEvent.keyDown(dialog(), { key: "ArrowRight" });
  fireEvent.keyDown(dialog(), { key: "ArrowRight" });
  expect(within(dialog()).getByText("3 of 3")).toBeTruthy();
});

test("lightbox frame sends only one render and accepts the first valid non-pending size from its own window", () => {
  const { container } = mount(mixedGroups);
  const inline = container.querySelector("iframe");
  fireEvent.click(button("Enlarge diagram"));
  const { frame, post } = diagramFrame();
  expect(frame).not.toBe(inline);
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
  expect(frame.getAttribute("src")).toBe("/mermaid-frame.html");
  expect(frame.getAttribute("tabindex")).toBe("-1");
  expect(frame.hasAttribute("loading")).toBe(false);
  for (const className of ["pointer-events-none", "block", "h-full", "w-full", "border-0", "bg-transparent"])
    expect(frame.classList.contains(className)).toBe(true);
  expect(post).not.toHaveBeenCalled();
  fireEvent.load(frame);
  fireEvent.load(frame);
  expect(post).toHaveBeenCalledExactlyOnceWith({ type: "render", source: diagramBlock.source, theme: "dark" }, "*");
  const subject = diagramSubject();
  const hidden = () => {
    expect(subject.style.visibility).toBe("hidden");
    expect(subject.style.width).toBe("100%");
    expect(subject.style.height).toBe("100%");
    expectUnavailable(button("Zoom in"));
  };
  hidden();
  fireEvent(
    window,
    new MessageEvent("message", {
      source: window,
      data: { type: "size", height: 200, natural: { width: 400, height: 200 } },
    }),
  );
  hidden();
  for (const data of [
    { type: "size", height: 200 },
    { type: "size", height: 200, natural: undefined },
    { type: "size", height: 200, natural: { width: 0, height: 200 } },
    { type: "size", height: 200, natural: { width: 400, height: Infinity } },
    { type: "size", height: 0, natural: { width: 400, height: 200 } },
    { type: "navigate", height: 200, natural: { width: 400, height: 200 } },
  ]) {
    frameSize(frame, data);
    hidden();
  }
  frameSize(frame, { type: "size", height: 200, natural: { width: 400, height: 200 } });
  expect(subject.style.width).toBe("400px");
  expect(subject.style.height).toBe("200px");
  expect(subject.style.visibility).toBe("visible");
  expect(subject.style.transform).toBe("translate(16px, 116px) scale(2)");
  fireEvent.click(button("Zoom in"));
  const zoomed = subject.style.transform;
  expect(zoomed).toContain("scale(3)");
  frameSize(frame, { type: "size", height: 400, natural: { width: 800, height: 400 } });
  frameSize(frame, { type: "size", height: 42, natural: null });
  expect(subject.style.transform).toBe(zoomed);
  expect(subject.style.width).toBe("400px");
  expect(subject.style.height).toBe("200px");
  expect(within(dialog()).queryByRole("status")).toBeNull();
  expect(post).toHaveBeenCalledTimes(1);
});

test("a failed diagram keeps its title, comment action and navigation", () => {
  mount(mixedGroups);
  fireEvent.click(button("Enlarge diagram"));
  const { frame } = diagramFrame();
  frameSize(frame, { type: "size", height: 42, natural: null });
  expect(within(dialog()).getByRole("status").textContent).toBe("The diagram could not be drawn.");
  expect(within(dialog()).getByRole("heading", { name: "Diagram" })).toBeTruthy();
  expect(button("Comment on diagram")).toBeTruthy();
  expectUnavailable(button("Zoom in"));
  expectUnavailable(button("Zoom out"));
  expectUnavailable(button(/^Fit to screen/));
  fireEvent.click(button("Next"));
  expect(within(dialog()).getByRole("heading", { name: "After" })).toBeTruthy();
});

test("diagram taps, clicks, wheel and toolbar zoom share fit, pan and navigation behavior", () => {
  mount(mixedGroups);
  fireEvent.click(button("Enlarge diagram"));
  const { subject } = loadDiagram();
  expectUnavailable(button("Zoom out"));
  fireEvent.click(subject, { clientX: 400, clientY: 300, detail: 0 });
  expect(subject.style.transform).toContain("scale(4)");
  fireEvent.click(subject, { clientX: 400, clientY: 300, detail: 0 });
  expect(subject.style.transform).toContain("scale(2)");
  drag(subject, [400, 300], [400, 300]);
  expect(subject.style.transform).toContain("scale(4)");
  const beforePan = subject.style.transform;
  drag(subject, [400, 300], [300, 250]);
  expect(subject.style.transform).not.toBe(beforePan);
  const beforeArrow = subject.style.transform;
  fireEvent.keyDown(dialog(), { key: "ArrowRight" });
  expect(subject.style.transform).not.toBe(beforeArrow);
  expect(within(dialog()).getByText("2 of 3")).toBeTruthy();
  fireEvent.click(button(/^Fit to screen/));
  expect(subject.style.transform).toContain("scale(2)");
  fireEvent.click(button("Zoom in"));
  expect(subject.style.transform).toContain("scale(3)");
  fireEvent.click(button("Zoom out"));
  expect(subject.style.transform).toContain("scale(2)");
  expect(fireEvent.wheel(subject, { deltaY: -100, clientX: 400, clientY: 300 })).toBe(false);
  expect(subject.style.transform).not.toContain("scale(2)");
  fireEvent.wheel(subject, { deltaY: -10000, clientX: 400, clientY: 300 });
  expect(subject.style.transform).toContain("scale(8)");
  expectUnavailable(button("Zoom in"));
  fireEvent.click(button(/^Fit to screen/));
  fireEvent.keyDown(dialog(), { key: "ArrowRight" });
  expect(within(dialog()).getByText("3 of 3")).toBeTruthy();
});

test.each([undefined, "garden.md"])(
  "diagram comment closes the gallery and saves its block target with path %s",
  async (path) => {
    const { container } = mount(mixedGroups.map((group) => ({ ...group, path })));
    // Each open Markdown doc has its own reader; neither gallery includes the other's items.
    mount([{ key: "other-doc", path: "other.md", blocks: [{ ...row, id: "other-11111111" }] }]);
    const enlarge = within(container).getByRole("button", { name: "Enlarge diagram" });
    act(() => enlarge.focus());
    fireEvent.click(enlarge);
    expect(within(dialog()).getByText("2 of 3")).toBeTruthy();
    fireEvent.click(button("Previous"));
    expect(within(dialog()).getByText("1 of 3")).toBeTruthy();
    expectUnavailable(button("Previous"));
    fireEvent.click(button("Next"));
    fireEvent.click(button("Next"));
    expect(within(dialog()).getByText("3 of 3")).toBeTruthy();
    expectUnavailable(button("Next"));
    fireEvent.click(button("Previous"));
    fireEvent.click(button("Comment on diagram"));
    expect(screen.queryByRole("dialog")).toBeNull();
    const input = screen.getByRole("textbox", { name: "Comment" });
    expect(input.closest(".em-reading-block")?.querySelector("[data-block-id]")?.getAttribute("data-block-id")).toBe(
      diagramBlock.id,
    );
    await waitFor(() => expect(document.activeElement).toBe(input));
    fireEvent.change(input, { target: { value: "A synthetic diagram note" } });
    fireEvent.click(button("Save comment"));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body).target).toEqual(
      path
        ? { kind: "doc-span", path, ...blockAnchor(diagramBlock) }
        : { kind: "writeup-span", ...blockAnchor(diagramBlock) },
    );
    await waitFor(() => expect(document.activeElement).toBe(enlarge));
  },
);

test("diagram-only galleries have diagram labels and an invisible title without a caption footer", () => {
  mount([{ key: "overview", blocks: [diagramBlock, { ...diagramBlock, id: "overview-55555555", source: undefined }] }]);
  fireEvent.click(screen.getAllByRole("button", { name: "Enlarge diagram" })[0] as HTMLElement);
  expect(screen.getByRole("dialog", { name: "Diagram" })).toBeTruthy();
  expect(within(dialog()).getByRole("heading").className).toBe("sr-only");
  expect(dialog().querySelector("footer")).toBeNull();
  expect(
    within(dialog()).getByText(
      "Diagram 1 of 2. Left and Right arrows move between diagrams; when zoomed in, the arrow keys move the diagram. Escape closes.",
    ),
  ).toBeTruthy();
  expectUnavailable(button("Previous diagram"));
  fireEvent.click(button("Next diagram"));
  expect(within(dialog()).getByText("2 of 2")).toBeTruthy();
  const { post } = loadDiagram();
  expect(post).toHaveBeenCalledExactlyOnceWith({ type: "render", source: diagramBlock.text, theme: "dark" }, "*");
  expectUnavailable(button("Next diagram"));
});

test.each(["Enter", " "])("native %s activates Enlarge once, through its click only", (key) => {
  mount(mixedGroups);
  const enlarge = button("Enlarge diagram");
  act(() => enlarge.focus());
  expect(fireEvent.keyDown(enlarge, { key })).toBe(true);
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(enlarge, { detail: 0 });
  const frame = dialog().querySelector("iframe");
  fireEvent.keyUp(enlarge, { key });
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  expect(dialog().querySelector("iframe")).toBe(frame);
  expect(within(dialog()).getByText("2 of 3")).toBeTruthy();
});

test.each(["ctrlKey", "metaKey", "altKey", "shiftKey"])("modifier %s does not enlarge a diagram", (modifier) => {
  mount(mixedGroups);
  fireEvent.click(button("Enlarge diagram"), { [modifier]: true });
  expect(screen.queryByRole("dialog")).toBeNull();
});

test.each(["unmarked", "non-diagram", "unknown-block", "outside-reader", "not-a-button", "prevented"])(
  "rejects %s diagram activation and excludes invalid entries from collection",
  (kind) => {
    const { container } = mount(mixedGroups);
    const real = button("Enlarge diagram");
    const block = real.closest("[data-block-id]");
    if (!block) throw new Error("Missing diagram block");
    const candidate = document.createElement(kind === "not-a-button" ? "span" : "button");
    candidate.textContent = "Invalid enlarge";
    if (kind !== "unmarked") candidate.setAttribute("data-lightbox-diagram", "");
    if (kind === "non-diagram") container.querySelector(`[data-block-id="${row.id}"]`)?.append(candidate);
    else if (kind === "unknown-block" || kind === "outside-reader") {
      const wrapper = document.createElement("div");
      wrapper.setAttribute("data-block-id", kind === "unknown-block" ? "unknown" : diagramBlock.id);
      wrapper.setAttribute("data-block-kind", "diagram");
      wrapper.append(candidate);
      (kind === "outside-reader" ? container : block).append(wrapper);
    } else block.append(candidate);
    const target = kind === "prevented" ? real : candidate;
    if (kind === "prevented") candidate.remove();
    const event = new MouseEvent("click", { bubbles: true, cancelable: true });
    if (kind === "prevented") event.preventDefault();
    fireEvent(target, event);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(real);
    expect(within(dialog()).getByText("2 of 3")).toBeTruthy();
  },
);

test("all-screenshot gallery description stays unchanged", () => {
  mount();
  open();
  expect(
    within(dialog()).getByText(
      "Screenshot 1 of 3. Left and Right arrows move between screenshots; when zoomed in, the arrow keys move the image. Escape closes.",
    ),
  ).toBeTruthy();
});

test("a diagram frame that never reports shows the failure after the draw timeout", () => {
  vi.useFakeTimers();
  try {
    mount(mixedGroups);
    fireEvent.click(button("Enlarge diagram"));
    const { frame } = diagramFrame();
    fireEvent.load(frame);
    expect(within(dialog()).queryByRole("status")).toBeNull();
    act(() => {
      vi.advanceTimersByTime(DIAGRAM_DRAW_TIMEOUT_MS);
    });
    expect(within(dialog()).getByRole("status").textContent).toBe("The diagram could not be drawn.");
  } finally {
    vi.useRealTimers();
  }
});

test("a size that arrives before the draw timeout keeps the diagram visible", () => {
  vi.useFakeTimers();
  try {
    mount(mixedGroups);
    fireEvent.click(button("Enlarge diagram"));
    const { subject } = loadDiagram();
    act(() => {
      vi.advanceTimersByTime(DIAGRAM_DRAW_TIMEOUT_MS * 2);
    });
    expect(within(dialog()).queryByRole("status")).toBeNull();
    expect(subject.style.visibility).toBe("visible");
    expect(subject.style.width).toBe("400px");
    expect(subject.style.height).toBe("200px");
  } finally {
    vi.useRealTimers();
  }
});

test("a size message from a stale lightbox frame is ignored", () => {
  mount(mixedGroups);
  fireEvent.click(button("Enlarge diagram"));
  const first = diagramFrame().frame;
  const stale = first.contentWindow;
  fireEvent.click(button("Next"));
  fireEvent.click(button("Previous"));
  const { frame } = diagramFrame();
  expect(frame).not.toBe(first);
  const subject = diagramSubject();
  fireEvent(
    window,
    new MessageEvent("message", {
      source: stale,
      data: { type: "size", height: 200, natural: { width: 400, height: 200 } },
    }),
  );
  expect(subject.style.visibility).toBe("hidden");
  expect(subject.style.width).toBe("100%");
  expect(subject.style.height).toBe("100%");
  expect(within(dialog()).queryByRole("status")).toBeNull();
  frameSize(frame, { type: "size", height: 200, natural: { width: 400, height: 200 } });
  expect(subject.style.visibility).toBe("visible");
  expect(subject.style.width).toBe("400px");
  expect(subject.style.height).toBe("200px");
});

test.each(["Close", "Escape"])("closing a diagram lightbox with %s returns focus to Enlarge", (how) => {
  mount(mixedGroups);
  const enlarge = button("Enlarge diagram");
  act(() => enlarge.focus());
  fireEvent.click(enlarge);
  expect(document.activeElement).not.toBe(enlarge);
  if (how === "Close") fireEvent.click(button("Close"));
  else fireEvent.keyDown(dialog(), { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  return waitFor(() => expect(document.activeElement).toBe(enlarge));
});

test("a pair keeps both lightbox images and its complete comment anchor after changing modes", async () => {
  mountPairStyles();
  const { container } = mount([{ key: "overview", blocks: [pair] }]);
  const control = screen.getByRole("group", { name: "Compare screenshots" });
  expect(
    within(control)
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["Before", "After", "Side by side"]);
  expect(within(control).queryByRole("button", { name: "Diff" })).toBeNull();
  const before = screen.getByRole("button", { name: "Open screenshot: Before" });
  fireEvent.click(within(control).getByRole("button", { name: "Before" }));
  expect(container.querySelector(".em-prose")?.getAttribute("data-pair-mode")).toBe("before");
  expect(screen.getByRole("button", { name: "Open screenshot: Before" })).toBe(before);
  open();
  expect(within(dialog()).getByText("1 of 2")).toBeTruthy();
  fireEvent.click(button("Next screenshot"));
  expect(within(dialog()).getByRole("heading", { name: "After" })).toBeTruthy();
  expect(within(dialog()).getByText("2 of 2")).toBeTruthy();
  fireEvent.click(button("Comment on screenshot"));
  expect(
    screen
      .getByRole("textbox", { name: "Comment" })
      .closest(".em-reading-block")
      ?.querySelector("[data-block-id]")
      ?.getAttribute("data-block-id"),
  ).toBe(row.id);
  const quote = screen.getByText("Before After More room for seeds.", { selector: "mark" });
  expect(quote.textContent).toBe(blockAnchor(pair).quote);
  fireEvent.change(screen.getByRole("textbox", { name: "Comment" }), { target: { value: "Explain the extra room." } });
  fireEvent.click(button("Save comment"));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  expect(JSON.parse(fetchMock.mock.calls[0]?.[1].body).target).toEqual({ kind: "writeup-span", ...blockAnchor(pair) });
});

function shotView(name: string, { diff = false, wipe = false } = {}) {
  const classes = [
    "recense-media-view",
    ...(diff ? ["recense-media-view-diff"] : []),
    ...(wipe ? ["recense-media-wipe"] : []),
  ];
  const images = [imageHtml("a", `Before, ${name}`), imageHtml("b", `After, ${name}`)];
  if (diff)
    images.push(
      imageHtml("c", `Diff, ${name}`).replace('class="recense-media"', 'class="recense-media recense-media-diff"'),
    );
  return `<span class="${classes.join(" ")}" data-recense-view="${name}">${images.join(" ")}</span>`;
}

function viewParagraph(...views: string[]) {
  return `<p class="recense-media-row recense-media-pair recense-media-views">${views.join("\n")}\n<span class="recense-media-effect">The bar moved.</span></p>`;
}

const viewPair = {
  ...pair,
  html: viewParagraph(
    shotView("Desktop", { wipe: true }),
    shotView("Phone", { diff: true, wipe: true }),
    shotView("Phone dark"),
  ),
};
const wipePair = {
  ...diffPair,
  html: diffPair.html.replace("recense-media-pair-diff", "recense-media-pair-diff recense-media-wipe"),
};
const comparisonButtons = () => within(screen.getByRole("group", { name: "Compare screenshots" }));
const viewportButtons = () => within(screen.getByRole("group", { name: "Viewport" }));
const selectMode = (name: string) => fireEvent.click(comparisonButtons().getByRole("button", { name }));
const selectViewport = (name: string) => fireEvent.click(viewportButtons().getByRole("button", { name }));
const slider = () => screen.getByRole("slider", { name: "Before and After divider" });

test("the reader leaves namespaced author spans untouched even inside sized media", () => {
  const forged =
    '<span class="user-content-recense-media-pins"><span class="user-content-recense-media-pin"></span></span>' +
    '<span class="user-content-recense-media-pin-notes">Fake</span>';
  const html = imageHtml("a", "Shot")
    .replace('class="recense-media"', 'class="recense-media recense-media-sized"')
    .replace("<img ", '<img width="640" height="480" ')
    .replace("Shot</span>", `Shot${forged}</span>`);
  const { container } = mount([{ key: "overview", blocks: [{ ...row, html, text: "ShotFake" }] }]);
  const spans = container.querySelectorAll<HTMLElement>('[class^="user-content-recense-media-pin"]');
  expect(spans).toHaveLength(3);
  for (const span of spans) {
    expect(span.hasAttribute("data-recense-invalid")).toBe(false);
    for (const key of ["x", "y", "w", "h"]) expect(span.style.getPropertyValue(`--recense-pin-${key}`)).toBe("");
  }
});

test("pinned shots validate percentages and keep notes selectable across viewport and Wipe changes", () => {
  mountPairStyles();
  const marker = (value: string) =>
    `<span class="recense-media-pin" data-recense-pin="${value}" data-recense-pin-number="1"></span>`;
  const values = ["12.345 100 0 0", "100.001 1 1 1", "1 2 3", "-1 2 3 4", "1 2 3.0001 4", "1 2 3 4;top:0"];
  const shot = imageHtml("b", "After, Phone");
  const pinned = shot
    .replace('class="recense-media"', 'class="recense-media recense-media-sized recense-media-pinned"')
    .replace("<img ", '<img width="640" height="480" ')
    .replace(
      '<span class="recense-media-caption">',
      `<span class="recense-media-pins" aria-hidden="true">${values.map(marker).join("")}</span><span class="recense-media-caption">`,
    );
  const notes =
    '<span class="recense-media-pin-notes"><span class="recense-media-pin-note" data-recense-pin-number="1"><span class="recense-media-pin-number">1</span> <span class="recense-media-pin-text">Save moved down.</span></span></span>';
  const phone = shotView("Phone", { wipe: true, diff: true })
    .replace(shot, pinned)
    .replace(/<\/span>$/, ` ${notes}</span>`);
  const html = viewParagraph(shotView("Wide", { wipe: true }), phone);
  const text = "Before, Wide After, Wide\nBefore, Phone After, Phone Diff, Phone 1 Save moved down.\nThe bar moved.";
  const { container } = mount([{ key: "overview", blocks: [{ ...pair, html, text }] }], { strict: true });
  const markers = [...container.querySelectorAll<HTMLElement>(".recense-media-pin")];
  const properties = (pin: HTMLElement) =>
    ["x", "y", "w", "h"].map((key) => pin.style.getPropertyValue(`--recense-pin-${key}`));
  expect(markers.map(properties)).toEqual([
    ["12.345%", "100%", "0%", "0%"],
    ...values.slice(1).map(() => ["", "", "", ""]),
  ]);
  for (const invalid of markers.slice(1)) expect(mediaDisplay(invalid)).toBe("none");
  selectMode("Wipe");
  selectViewport("Phone");
  expect(slider()).toBeTruthy();
  const note = screen.getByText("Save moved down.");
  const list = note.closest<HTMLElement>(".recense-media-pin-notes");
  const block = note.closest<HTMLElement>("[data-block-id]");
  if (!list || !block) throw new Error("Missing pin notes");
  expect(list.closest("[data-recense-active]")?.getAttribute("data-recense-view")).toBe("Phone");
  const start = text.indexOf("moved down");
  const range = mapBlockText(block)?.(start, start + "moved down".length);
  expect(range?.toString()).toBe("moved down");
  expect(range?.startContainer.parentElement).toBe(note);
  const selection = window.getSelection();
  if (!selection || !range) throw new Error("Missing pin note range");
  selection.addRange(range);
  expect(selectionToAnchor(selection, container)).toMatchObject({ blockId: pair.id, quote: "moved down" });
  selection.removeAllRanges();
  for (const mode of ["Before", "After", "Diff", "Side by side", "Wipe"]) {
    selectMode(mode);
    expect(mediaDisplay(list) === "none", mode).toBe(mode === "Before" || mode === "Diff");
  }
});

test("each viewport button label sets its own text direction", () => {
  mount([{ key: "overview", blocks: [viewPair] }]);
  for (const button of viewportButtons().getAllByRole("button")) {
    expect(button.querySelector("span.truncate")?.getAttribute("dir")).toBe("auto");
  }
});

test("viewport buttons preserve the mode when available and show Diff only on its view", () => {
  mountPairStyles();
  const { container } = mount([{ key: "overview", blocks: [viewPair] }]);
  const views = [...container.querySelectorAll<HTMLElement>(".recense-media-view")];
  const displays = () => views.map(mediaDisplay);
  expect(
    viewportButtons()
      .getAllByRole("button")
      .map((el) => el.textContent),
  ).toEqual(["Desktop", "Phone", "Phone dark"]);
  expect(viewportButtons().getByRole("button", { pressed: true }).textContent).toBe("Desktop");
  expect(displays()).toEqual(["contents", "none", "none"]);
  expect(comparisonButtons().queryByRole("button", { name: "Diff" })).toBeNull();
  selectMode("After");
  selectViewport("Phone");
  expect(comparisonButtons().getByRole("button", { pressed: true }).textContent).toBe("After");
  expect(displays()).toEqual(["none", "contents", "none"]);
  const images = [...container.querySelectorAll<HTMLElement>('[data-recense-view="Phone"] > .recense-media')];
  expect(images.map((el) => mediaDisplay(el) === "none")).toEqual([true, false, true]);
  expect(
    comparisonButtons()
      .getAllByRole("button")
      .map((el) => el.textContent),
  ).toEqual(["Before", "After", "Side by side", "Wipe", "Diff"]);
  selectMode("Diff");
  expect(images.map((el) => mediaDisplay(el) === "none")).toEqual([true, true, false]);
  selectViewport("Phone dark");
  expect(comparisonButtons().getByRole("button", { pressed: true }).textContent).toBe("Side by side");
  expect(comparisonButtons().queryByRole("button", { name: "Wipe" })).toBeNull();
  expect(container.querySelectorAll("img")).toHaveLength(7);
});

test("viewports form one ordered union, match normalized names and fall back per paragraph", () => {
  mountPairStyles();
  const other = viewParagraph(shotView("&lt;img&gt;"), shotView("PHONE   DARK", { diff: true }));
  const html = `<blockquote>${viewPair.html}${other}</blockquote>`;
  const { container } = mount([{ key: "overview", blocks: [{ ...viewPair, html }] }]);
  const active = () =>
    [...container.querySelectorAll<HTMLElement>("[data-recense-active]")].map((el) => el.dataset.recenseView);
  expect(
    viewportButtons()
      .getAllByRole("button")
      .map((el) => el.textContent),
  ).toEqual(["Desktop", "Phone", "Phone dark", "<img>"]);
  expect(screen.getByRole("group", { name: "Viewport" }).querySelector("img")).toBeNull();
  expect(active()).toEqual(["Desktop", "<img>"]);
  selectViewport("Phone dark");
  expect(active()).toEqual(["Phone dark", "PHONE   DARK"]);
  selectMode("Diff");
  const images = [...container.querySelectorAll<HTMLElement>("[data-recense-active] > .recense-media")];
  expect(images.map((el) => mediaDisplay(el) === "none")).toEqual([false, false, true, true, false]);
  selectViewport("<img>");
  expect(active()).toEqual(["Desktop", "<img>"]);
});

test.each(["recense", "emend"])("stored %s pairs with equal dimensions still have just four modes", (prefix) => {
  const html = diffPair.html
    .replaceAll("><img ", '><img width="640" height="480" ')
    .replaceAll('class="recense-media"', 'class="recense-media recense-media-sized"')
    .replaceAll("recense-media", `${prefix}-media`);
  const { container } = mount([{ key: "overview", blocks: [{ ...diffPair, html }] }]);
  expect(
    comparisonButtons()
      .getAllByRole("button")
      .map((el) => el.textContent),
  ).toEqual(["Before", "After", "Side by side", "Diff"]);
  expect(screen.queryByRole("group", { name: "Viewport" })).toBeNull();
  expect(container.querySelector('[role="slider"]')).toBeNull();
});

test("Wipe stacks only eligible pairs, hides their captions and Diff, and resets on replacement", () => {
  mountPairStyles();
  const html = `<blockquote>${wipePair.html}${pair.html}</blockquote>`;
  const { container, replace } = mount([{ key: "overview", blocks: [{ ...mixedPairs, html }] }], { strict: true });
  expect(screen.queryByRole("slider")).toBeNull();
  selectMode("Wipe");
  const hosts = container.querySelectorAll(".em-wipe-host");
  expect(hosts).toHaveLength(1);
  const wipe = container.querySelector<HTMLElement>(".recense-media-wipe");
  if (!wipe) throw new Error("Missing Wipe pair");
  expect(mediaDisplay(wipe)).toBe("grid");
  expect(
    [...container.querySelectorAll<HTMLElement>(".recense-media-caption")].map((el) => mediaDisplay(el) === "none"),
  ).toEqual([true, true, true, false, false]);
  expect(
    [...container.querySelectorAll<HTMLElement>(".recense-media")].map((el) => mediaDisplay(el) === "none"),
  ).toEqual([false, false, true, false, false]);
  const plainImage = container.querySelector<HTMLImageElement>("p:not(.recense-media-wipe) img");
  if (!plainImage) throw new Error("Missing plain image");
  act(() => revealReadingTarget(plainImage));
  expect(comparisonButtons().getByRole("button", { pressed: true }).textContent).toBe("Wipe");
  replace([{ key: "overview", blocks: [pair] }]);
  expect(comparisonButtons().getByRole("button", { pressed: true }).textContent).toBe("Side by side");
  expect(hosts[0]?.parentNode).toBeNull();
});

test("divider keys update the shared position, including on a newly visible viewport", () => {
  mountPairStyles();
  const { container } = mount([{ key: "overview", blocks: [viewPair] }]);
  selectMode("Wipe");
  const handle = slider();
  expect(handle.tabIndex).toBe(0);
  expect(handle.getAttribute("aria-valuemin")).toBe("0");
  expect(handle.getAttribute("aria-valuemax")).toBe("100");
  expect(handle.getAttribute("aria-valuenow")).toBe("50");
  for (const [key, value] of [
    ["ArrowLeft", 48],
    ["ArrowDown", 46],
    ["ArrowRight", 48],
    ["ArrowUp", 50],
    ["PageDown", 40],
    ["PageUp", 50],
    ["Home", 0],
    ["ArrowLeft", 0],
    ["End", 100],
    ["PageUp", 100],
    ["ArrowLeft", 98],
  ] as const) {
    expect(fireEvent.keyDown(handle, { key })).toBe(false);
    expect(handle.getAttribute("aria-valuenow")).toBe(String(value));
    expect(handle.getAttribute("aria-valuetext")).toBe(`${value}%`);
  }
  selectViewport("Phone");
  expect(slider()).not.toBe(handle);
  expect(slider().getAttribute("aria-valuenow")).toBe("98");
  for (const view of container.querySelectorAll<HTMLElement>(".recense-media-wipe")) {
    expect(view.style.getPropertyValue("--recense-wipe")).toBe("98%");
  }
  selectViewport("Phone dark");
  expect(comparisonButtons().getByRole("button", { pressed: true }).textContent).toBe("Side by side");
});

test.each(["mouse", "touch"])("only the handle captures a %s drag and the images still open", (pointerType) => {
  mountPairStyles();
  viewport(pointerType === "touch");
  const { container } = mount([{ key: "overview", blocks: [wipePair] }]);
  selectMode("Wipe");
  const handle = slider();
  const host = handle.parentElement;
  if (!host) throw new Error("Missing slider host");
  vi.spyOn(host, "getBoundingClientRect").mockReturnValue(new DOMRect(100, 0, 400, 200));
  const capture = vi.fn();
  handle.setPointerCapture = capture;
  const point = { pointerType, pointerId: 7, button: 0, clientX: 300 };
  fireEvent.pointerDown(handle, point);
  expect(capture).toHaveBeenCalledWith(7);
  for (const [clientX, value] of [
    [400, 75],
    [600, 100],
    [50, 0],
    [200, 25],
  ] as const) {
    fireEvent.pointerMove(handle, { ...point, clientX });
    expect(handle.getAttribute("aria-valuenow")).toBe(String(value));
  }
  fireEvent.pointerUp(handle, { ...point, clientX: 200 });
  fireEvent.pointerMove(handle, point);
  expect(handle.getAttribute("aria-valuenow")).toBe("25");
  const listener = vi.fn();
  for (const type of ["mouseup", "keyup", "click"]) container.addEventListener(type, listener);
  fireEvent.mouseUp(handle);
  fireEvent.keyUp(handle, { key: "ArrowRight" });
  fireEvent.click(handle);
  expect(listener).not.toHaveBeenCalled();
  expect(container.querySelector("[data-picked]")).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  const name = pointerType === "touch" ? "After" : "Before";
  open(name);
  expect(within(dialog()).getByRole("heading", { name })).toBeTruthy();
});

test.each([
  ["Before", "before"],
  ["After", "after"],
  ["Diff", "diff"],
])("reveal switches to a hidden view's %s image before measuring", (name, mode) => {
  mountPairStyles();
  const { container } = mount([{ key: "overview", blocks: [viewPair] }]);
  selectMode("Wipe");
  const prose = container.querySelector<HTMLElement>(".em-prose");
  const image = container.querySelector<HTMLImageElement>(`img[alt="${name}, Phone"]`);
  if (!image?.parentElement || !prose) throw new Error("Missing phone image");
  act(() => {
    revealReadingTarget(image);
    expect(image.closest("[data-recense-active]")?.getAttribute("data-recense-view")).toBe("Phone");
    expect(prose.dataset.pairMode).toBe(mode);
  });
  expect(mediaDisplay(image.parentElement)).not.toBe("none");
  expect(viewportButtons().getByRole("button", { pressed: true }).textContent).toBe("Phone");
  act(() => revealReadingTarget(prose));
  expect(prose.dataset.pairMode).toBe("side");
  expect(viewportButtons().getByRole("button", { pressed: true }).textContent).toBe("Phone");
});

test("a diff pair offers four modes and keeps all three images mounted", () => {
  mountPairStyles();
  const { container } = mount([{ key: "overview", blocks: [diffPair] }]);
  const control = screen.getByRole("group", { name: "Compare screenshots" });
  expect(
    within(control)
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["Before", "After", "Side by side", "Diff"]);
  const prose = container.querySelector(".em-prose");
  const images = [...container.querySelectorAll<HTMLElement>("p.recense-media-pair > .recense-media")];
  const mounted = [...container.querySelectorAll(".recense-media > img")];
  expect(mounted).toHaveLength(3);
  expect(prose?.getAttribute("data-pair-mode")).toBe("side");
  expect(images.map((image) => mediaDisplay(image) === "none")).toEqual([false, false, false]);
  for (const [mode, label, hidden] of [
    ["before", "Before", [false, true, true]],
    ["after", "After", [true, false, true]],
    ["diff", "Diff", [true, true, false]],
    ["side", "Side by side", [false, false, false]],
  ] as const) {
    const selected = within(control).getByRole("button", { name: label });
    fireEvent.click(selected);
    expect(prose?.getAttribute("data-pair-mode")).toBe(mode);
    expect(selected.getAttribute("aria-pressed")).toBe("true");
    expect(images.map((image) => mediaDisplay(image) === "none")).toEqual(hidden);
    expect([...container.querySelectorAll(".recense-media > img")]).toEqual(mounted);
    for (const image of mounted) expect(image.isConnected).toBe(true);
  }
  prose?.removeAttribute("data-pair-mode");
  expect(images.map((image) => mediaDisplay(image) === "none")).toEqual([false, false, false]);
});

test("Diff mode keeps both images visible in pairs without a diff in the same block", () => {
  mountPairStyles();
  const { container } = mount([{ key: "overview", blocks: [mixedPairs] }]);
  expect(screen.getAllByRole("group", { name: "Compare screenshots" })).toHaveLength(1);
  const control = screen.getByRole("group", { name: "Compare screenshots" });
  fireEvent.click(within(control).getByRole("button", { name: "Diff" }));
  const images = [...container.querySelectorAll<HTMLElement>("p.recense-media-pair > .recense-media")];
  expect(images).toHaveLength(5);
  expect(images.map((image) => mediaDisplay(image) === "none")).toEqual([true, true, false, false, false]);
  for (const image of images) expect(image.isConnected).toBe(true);
});

test("replacing a diff pair with a plain pair resets Diff mode to side by side", () => {
  mountPairStyles();
  const { container, replace } = mount([{ key: "overview", blocks: [diffPair] }]);
  fireEvent.click(
    within(screen.getByRole("group", { name: "Compare screenshots" })).getByRole("button", { name: "Diff" }),
  );
  expect(container.querySelector(".em-prose")?.getAttribute("data-pair-mode")).toBe("diff");
  replace([{ key: "overview", blocks: [pair] }]);
  const control = screen.getByRole("group", { name: "Compare screenshots" });
  expect(within(control).queryByRole("button", { name: "Diff" })).toBeNull();
  expect(within(control).getByRole("button", { name: "Side by side" }).getAttribute("aria-pressed")).toBe("true");
  expect(container.querySelector(".em-prose")?.getAttribute("data-pair-mode")).toBe("side");
  const images = [...container.querySelectorAll<HTMLElement>("p.recense-media-pair > .recense-media")];
  expect(images).toHaveLength(2);
  for (const image of images) expect(mediaDisplay(image)).not.toBe("none");
});

test.each([
  ["blockquote", "<blockquote>", "</blockquote>", 1],
  ["loose list", "<ul><li>", "</li></ul>", 1],
  ["multiple pairs", "<blockquote>", "</blockquote>", 2],
] as const)("one control hides the right images in a %s block", (name, start, end, count) => {
  mountPairStyles();
  const block: RenderedBlock = {
    ...pair,
    kind: name === "loose list" ? "item" : "quote",
    text: pair.text.repeat(count),
    html: `${start}${pair.html.repeat(count)}${end}`,
  };
  const { container } = mount([{ key: "overview", blocks: [block] }]);
  expect(screen.getAllByRole("group", { name: "Compare screenshots" })).toHaveLength(1);
  const control = screen.getByRole("group", { name: "Compare screenshots" });
  const images = [...container.querySelectorAll<HTMLElement>("p.recense-media-pair > .recense-media")];
  expect(images).toHaveLength(count * 2);
  for (const [mode, label] of [
    ["before", "Before"],
    ["after", "After"],
    ["side", "Side by side"],
  ]) {
    fireEvent.click(within(control).getByRole("button", { name: label }));
    expect(container.querySelector(".em-prose")?.getAttribute("data-pair-mode")).toBe(mode);
    for (const [index, image] of images.entries()) {
      const hidden = mode === "before" ? index % 2 === 1 : mode === "after" && index % 2 === 0;
      expect(image.isConnected, `${mode}: image ${index} stays mounted`).toBe(true);
      expect(mediaDisplay(image) === "none", `${mode}: image ${index} visibility`).toBe(hidden);
    }
  }
});

test.each([
  ["Before", "After", "after"],
  ["After", "Before", "before"],
  ["Side by side", "After", "side"],
  ["Before", "Before", "before"],
] as const)("revealing %s mode's %s image keeps the target visible", (initial, target, expected) => {
  mountPairStyles();
  const { container } = mount([
    { key: "overview", blocks: [{ ...pair, html: `<blockquote>${pair.html}</blockquote>` }] },
  ]);
  const control = screen.getByRole("group", { name: "Compare screenshots" });
  fireEvent.click(within(control).getByRole("button", { name: initial }));
  const image = container.querySelector<HTMLImageElement>(`img[alt="${target}"]`);
  if (!image?.parentElement) throw new Error("Missing pair image");
  act(() => revealReadingTarget(image));
  expect(container.querySelector(".em-prose")?.getAttribute("data-pair-mode")).toBe(expected);
  expect(mediaDisplay(image.parentElement)).not.toBe("none");
});

test.each([false, true])(
  "cancel after commenting on the hidden After image focuses it visibly (phone=%s)",
  async (phone) => {
    viewport(phone);
    mountPairStyles();
    const { container } = mount([{ key: "overview", blocks: [pair] }]);
    const control = screen.getByRole("group", { name: "Compare screenshots" });
    fireEvent.click(within(control).getByRole("button", { name: "Before" }));
    const after = container.querySelector<HTMLImageElement>('img[alt="After"]');
    if (!after?.parentElement) throw new Error("Missing After image");
    expect(mediaDisplay(after.parentElement)).toBe("none");
    open("Before");
    fireEvent.click(button("Next screenshot"));
    expect(within(dialog()).getByRole("heading", { name: "After" })).toBeTruthy();
    fireEvent.click(button("Comment on screenshot"));
    expect(screen.getByRole("textbox", { name: "Comment" })).toBeTruthy();
    expect(container.querySelector(".em-prose")?.getAttribute("data-pair-mode")).toBe("after");
    expect(mediaDisplay(after.parentElement)).not.toBe("none");
    fireEvent.click(button("Cancel"));
    await waitFor(() => expect(document.activeElement).toBe(after));
    expect(document.activeElement).not.toBe(document.body);
    expect(mediaDisplay(after.parentElement)).not.toBe("none");
  },
);

test.each([
  ["Side by side", "Diff", "side"],
  ["Before", "Diff", "diff"],
  ["After", "Diff", "diff"],
  ["Diff", "Before", "before"],
  ["Diff", "After", "after"],
  ["Diff", "Diff", "diff"],
  ["Side by side", "Before", "side"],
  ["Side by side", "After", "side"],
] as const)("revealing %s mode's %s image in a diff pair selects %s", (initial, target, expected) => {
  mountPairStyles();
  const { container } = mount([{ key: "overview", blocks: [diffPair] }]);
  const control = screen.getByRole("group", { name: "Compare screenshots" });
  fireEvent.click(within(control).getByRole("button", { name: initial }));
  const image = container.querySelector<HTMLImageElement>(`img[alt="${target}"]`);
  const wrapper = image?.parentElement;
  if (!image || !wrapper) throw new Error("Missing diff pair image");
  act(() => {
    revealReadingTarget(image);
    expect(container.querySelector(".em-prose")?.getAttribute("data-pair-mode")).toBe(expected);
    expect(mediaDisplay(wrapper)).not.toBe("none");
  });
  expect(container.querySelector(".em-prose")?.getAttribute("data-pair-mode")).toBe(expected);
  expect(mediaDisplay(wrapper)).not.toBe("none");
});

test.each(["Before", "After"])("revealing %s in a plain pair keeps a mixed block in Diff mode", (target) => {
  mountPairStyles();
  const { container } = mount([{ key: "overview", blocks: [mixedPairs] }]);
  const control = screen.getByRole("group", { name: "Compare screenshots" });
  fireEvent.click(within(control).getByRole("button", { name: "Diff" }));
  const image = container.querySelector<HTMLImageElement>(
    `p.recense-media-pair:not(.recense-media-pair-diff) img[alt="${target}"]`,
  );
  if (!image?.parentElement) throw new Error("Missing plain pair image");
  expect(mediaDisplay(image.parentElement)).not.toBe("none");
  act(() => revealReadingTarget(image));
  expect(container.querySelector(".em-prose")?.getAttribute("data-pair-mode")).toBe("diff");
  expect(mediaDisplay(image.parentElement)).not.toBe("none");
});

test.each([false, true])(
  "cancel after commenting on the hidden Diff image focuses it visibly (phone=%s)",
  async (phone) => {
    viewport(phone);
    mountPairStyles();
    const { container } = mount([{ key: "overview", blocks: [diffPair] }]);
    const control = screen.getByRole("group", { name: "Compare screenshots" });
    fireEvent.click(within(control).getByRole("button", { name: "Before" }));
    const diff = container.querySelector<HTMLImageElement>('img[alt="Diff"]');
    if (!diff?.parentElement) throw new Error("Missing Diff image");
    expect(mediaDisplay(diff.parentElement)).toBe("none");
    open("Before");
    expect(within(dialog()).getByText("1 of 3")).toBeTruthy();
    fireEvent.click(button("Next screenshot"));
    expect(within(dialog()).getByRole("heading", { name: "After" })).toBeTruthy();
    expect(within(dialog()).getByText("2 of 3")).toBeTruthy();
    fireEvent.click(button("Next screenshot"));
    expect(within(dialog()).getByRole("heading", { name: "Diff" })).toBeTruthy();
    expect(within(dialog()).getByText("3 of 3")).toBeTruthy();
    fireEvent.click(button("Comment on screenshot"));
    expect(screen.getByRole("textbox", { name: "Comment" })).toBeTruthy();
    expect(container.querySelector(".em-prose")?.getAttribute("data-pair-mode")).toBe("diff");
    expect(mediaDisplay(diff.parentElement)).not.toBe("none");
    fireEvent.click(button("Cancel"));
    await waitFor(() => expect(document.activeElement).toBe(diff));
    expect(document.activeElement).not.toBe(document.body);
    expect(mediaDisplay(diff.parentElement)).not.toBe("none");
  },
);

const removedBefore = (hash: string) =>
  `<span class="recense-media"><img data-removed="${hash.repeat(64)}" alt="Before"><span class="recense-media-caption">Before</span></span>`;

test("refetching removed media for the same revision closes the open gallery", () => {
  const { replace } = mount([{ key: "overview", blocks: [row] }], { removedMedia: [] });
  open();
  expect(dialog().querySelector("img")?.getAttribute("src")).toBe(media("a"));
  const updated = { ...row, html: row.html.replace(imageHtml("a", "Before"), removedBefore("a")) };
  const removed = [{ url: media("a"), removedAt: "2026-03-01T10:00:00Z" }];
  replace([{ key: "overview", blocks: [updated] }], reviewId, 1, removed);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("button", { name: "Open screenshot: Before" })).toBeNull();
});

test("new groups with unchanged removed media keep the gallery open on the same screenshot", () => {
  const { replace } = mount(groups, { removedMedia: [] });
  open("After");
  replace(groups.map((group) => ({ ...group })));
  expect(dialog().querySelector("img")?.getAttribute("src")).toBe(media("b"));
});

test("a legacy media wrapper shows the date for its removed hash and keeps the caption", () => {
  const removedAt = "2026-03-01T10:00:00Z";
  const legacy = { ...row, text: "Before", html: removedBefore("a").replaceAll("recense-media", "emend-media") };
  const { container } = mount([{ key: "overview", blocks: [legacy] }], {
    removedMedia: [{ url: media("a"), removedAt }],
  });
  expect(screen.getByText(`Image removed to free space on ${shortDate(removedAt)}`)).toBeTruthy();
  expect(screen.getByText("Before")).toBeTruthy();
  expect(container.querySelector("img[src]")).toBeNull();
  expect(screen.queryByRole("button", { name: "Open screenshot: Before" })).toBeNull();
});

test("the removed recording keeps its caption and quote offsets and is absent from the gallery", () => {
  const removedAt = "2026-03-01T10:00:00Z";
  const removedClip = {
    ...clip,
    html: `<p><span class="recense-media recense-media-recording"><video data-removed="${"d".repeat(64)}" controls></video><span class="recense-media-caption">Walkthrough</span></span></p>`,
  };
  const removedRow = { ...row, html: row.html.replace(imageHtml("a", "Before"), removedBefore("a")) };
  const { container } = mount([{ key: "overview", blocks: [removedClip, removedRow] }], {
    strict: true,
    removedMedia: [
      { url: media("d"), removedAt },
      { url: media("a"), removedAt },
    ],
  });
  expect(screen.getByText(`Recording removed to free space on ${shortDate(removedAt)}`)).toBeTruthy();
  expect(screen.getByText(`Image removed to free space on ${shortDate(removedAt)}`)).toBeTruthy();
  expect(container.querySelector("video[src], [data-recense-removed] [src], .recense-media-enlarge")).toBeNull();
  expect(screen.queryByRole("button", { name: "Open screenshot: Before" })).toBeNull();
  const caption = screen.getByText("Walkthrough");
  const block = caption.closest<HTMLElement>("[data-block-id]");
  if (!block) throw new Error("Missing recording block");
  const range = mapBlockText(block)?.(0, clip.text.length);
  const selection = window.getSelection();
  if (!selection || !range) throw new Error("Missing caption range");
  selection.addRange(range);
  expect(selectionToAnchor(selection, container)).toMatchObject({ blockId: clip.id, quote: clip.text });
  selection.removeAllRanges();
  open("After");
  expect(dialog().querySelector("img")?.getAttribute("src")).toBe(media("b"));
  expect(screen.queryByRole("button", { name: "Next screenshot" })).toBeNull();
});

test("a removed side keeps its notice visible when another comparison is wiped", () => {
  mountPairStyles();
  const html = `<blockquote>${wipePair.html}${wipePair.html.replace(imageHtml("a", "Before"), removedBefore("d"))}</blockquote>`;
  const { container } = mount([{ key: "overview", blocks: [{ ...mixedPairs, html }] }], {
    removedMedia: [{ url: media("d"), removedAt: "2026-03-01T10:00:00Z" }],
  });
  selectMode("Wipe");
  const removed = container.querySelector<HTMLElement>("[data-recense-removed]");
  if (!removed) throw new Error("Missing removed image");
  expect(removed.closest(".recense-media-wipe")).toBeNull();
  expect(mediaDisplay(removed)).not.toBe("none");
  expect(removed.textContent).toContain("Image removed to free space");
  expect(container.querySelectorAll(".em-wipe-host")).toHaveLength(1);
});
