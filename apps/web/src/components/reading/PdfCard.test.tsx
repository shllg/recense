// @vitest-environment-options {"settings":{"disableIframePageLoading":true}}
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { LIMITS, PDF_THUMB_LIMITS, type ThreadView } from "@recense/contract";
import { act, cleanup, fireEvent, isInaccessible, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { placeSpan } from "../../../../../packages/core/src/place/span.ts";
import { renderDoc } from "../../../../../packages/core/src/render/markdown.ts";
import { mapBlockText } from "../../lib/block-ranges.ts";
import type { PdfResource } from "../../lib/doc-view.ts";
import { setPdfPreviews } from "../../lib/layout-store.ts";
import { blockAnchor, selectionToAnchor } from "../../lib/selection.ts";
import { BlockView } from "./BlockView.tsx";
import { PdfPreviews } from "./PdfPreviews.tsx";
import { readerThreadRanges, threadChips } from "./reader-thread-ranges.ts";

afterEach(() => {
  cleanup();
  setPdfPreviews("full");
  window.getSelection()?.removeAllRanges();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const guide: PdfResource = {
  kind: "pdf",
  path: "docs/guide.pdf",
  title: "Garden guide",
  pages: 8,
  bytes: 42,
  url: `/api/v1/media/${"a".repeat(64)}`,
};
const other = { ...guide, path: "plan.pdf", title: null, pages: null, url: `/api/v1/media/${"b".repeat(64)}` };
const ready = { type: "recense:pdf-ready" };
const drawn = {
  type: "recense:pdf-thumb-drawn",
  request: 1,
  width: 96,
  height: 128,
  pages: 1,
  png: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]).buffer,
};
const frameTitle = "PDF preview renderer";
// happy-dom doesn't apply cascade layers.
const prose = readFileSync(resolve(import.meta.dirname, "../../styles/prose.css"), "utf8")
  .replace("@layer components {", "")
  .replace(/}\s*$/, "");

function cards(...paths: string[]) {
  const html = paths
    .map((path) => `<a class="recense-pdf-card" href="?tab=docs&amp;doc=${encodeURIComponent(path)}"></a>`)
    .join("");
  return (
    <PdfPreviews docs={[guide, other]}>
      <BlockView
        block={{
          kind: "paragraph",
          id: "doc-11111111-12345678",
          section: "doc-11111111",
          text: "See  next",
          html: `<p>See ${html} next</p>`,
        }}
      />
    </PdfPreviews>
  );
}

test.each([
  { ...guide, heading: "Garden guide" },
  { ...guide, path: "ארכיון/סקרים/2026/guide.pdf", heading: "Garden guide" },
  { ...guide, title: null, heading: "guide.pdf" },
  { ...guide, title: "guide.pdf", heading: "guide.pdf" },
  { ...guide, path: "guide.pdf", heading: "Garden guide" },
  { ...guide, path: "guide.pdf", title: null, heading: "guide.pdf" },
])("a card-only paragraph pick marks the visible path for $path (title $title)", async ({ heading, ...resource }) => {
  vi.stubGlobal("CSS", { highlights: new Map() });
  vi.stubGlobal("Highlight", Set);
  const path = "plan.md";
  const [block] = await renderDoc(`![guide](${resource.path})`, path, undefined, new Map([[resource.path, new Map()]]));
  if (!block) throw new Error("Missing card block");
  const target = { kind: "doc-span" as const, path, ...blockAnchor(block) };
  const thread: ThreadView = {
    id: "11111111-1111-4111-8111-111111111111",
    createdOn: 1,
    state: "open",
    target,
    placement: placeSpan([block], target),
    comments: [],
  };
  const { container } = render(
    <PdfPreviews docs={[resource]}>
      <style>{prose}</style>
      <BlockView block={block} />
    </PdfPreviews>,
  );
  const link = screen.getByRole("link", { name: `Open PDF ${heading}, 8 pages` });
  const fallback = link.querySelector<HTMLElement>(".recense-pdf-fallback");
  if (!fallback) throw new Error("Missing card fallback");
  const folder = fallback.querySelector(".recense-pdf-folder");
  const inner = folder?.querySelector(".recense-pdf-folder-text");
  const file = fallback.querySelector(".recense-pdf-file");
  if (!file) throw new Error("Missing file name");
  expect(file.textContent).toBe("guide.pdf");
  if (!resource.path.includes("/")) expect(folder).toBeNull();
  else expect(inner?.textContent).toBe(resource.path.slice(0, resource.path.lastIndexOf("/") + 1));
  expect(fallback.textContent).toBe(resource.path);
  expect(fallback.dir).toBe("auto");
  expect(getComputedStyle(link).display).toBe("grid");
  expect(isInaccessible(fallback)).toBe(false);
  const title = link.querySelector(".recense-pdf-title");
  if (!title) throw new Error("Missing card title");
  expect(title.textContent).toBe(heading);
  expect(getComputedStyle(title).order).toBe("-1");
  expect(link.querySelector(".recense-pdf-name")).toBe(heading === resource.path ? null : fallback);
  if (heading !== resource.path) {
    expect(getComputedStyle(fallback).display).toBe("flex");
    expect(getComputedStyle(fallback).direction).toBe("ltr");
    expect(getComputedStyle(file).unicodeBidi).toBe("isolate");
    if (folder && inner) {
      expect(getComputedStyle(folder).direction).toBe("rtl");
      expect(getComputedStyle(folder).textAlign).toBe("left");
      expect(getComputedStyle(inner).direction).toBe("ltr");
      expect(getComputedStyle(inner).unicodeBidi).toBe("isolate");
    }
  } else expect(title).toBe(fallback);
  expect(link.textContent).toContain("PDF · 8 pages");
  const { entries, highlights } = readerThreadRanges(container, new Map([[block.id, [thread]]]), new Map());
  const range = highlights[0]?.get(thread.id);
  if (!range) throw new Error("Missing card highlight");
  expect(range.toString()).toBe(block.text);
  expect(range.startContainer).toBe((inner ?? file).firstChild);
  expect(range.endContainer).toBe(file.firstChild);
  // happy-dom has no layout. Give the visible path one line for the margin marker.
  vi.spyOn(range, "getClientRects").mockReturnValue([new DOMRect(100, 30, 60, 16)] as unknown as DOMRectList);
  expect(threadChips(entries, container)).toEqual([{ top: 30, entries }]);
});

test("card metadata leaves comment and highlight offsets in the surrounding prose intact", () => {
  const { container } = mount(guide.path);
  const block = container.querySelector<HTMLElement>("[data-block-id]");
  const selection = window.getSelection();
  if (!block || !selection) throw new Error("Missing selection or block");
  const range = mapBlockText(block)?.(4, 8);
  if (!range) throw new Error("Missing highlight");
  expect(range.toString()).toBe("next");
  selection.addRange(range);
  expect(selectionToAnchor(selection, container)).toMatchObject({ prefix: "See ", quote: "next" });
});

function mount(...paths: string[]) {
  const data = new ArrayBuffer(16);
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => ({ ok: true, arrayBuffer: async () => data }));
  vi.stubGlobal("fetch", fetch);
  const create = vi.spyOn(URL, "createObjectURL").mockReturnValueOnce("blob:first").mockReturnValue("blob:next");
  const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  return { ...render(cards(...paths)), fetch, create, revoke, data };
}

function renderer() {
  const frame = screen.getByTitle<HTMLIFrameElement>(frameTitle);
  const post = vi.fn();
  Object.defineProperty(frame, "contentWindow", { value: { postMessage: post } });
  const send = (data: unknown, source = frame.contentWindow) =>
    fireEvent(window, new MessageEvent("message", { source, data }));
  return { frame, post, send };
}

test("two embeds share one draw and image, keep their boxes and release the URL when the block changes", async () => {
  const { rerender, unmount, create, revoke, fetch, data } = mount(guide.path, guide.path);
  const links = screen.getAllByRole("link", { name: "Open PDF Garden guide, 8 pages" });
  expect(links).toHaveLength(2);
  const boxes = links.map((link) => link.querySelector(".recense-pdf-picture"));
  for (const link of links) {
    expect(link.className).toBe("recense-pdf-card");
    expect(link.querySelector(".recense-pdf-title")?.getAttribute("dir")).toBe("auto");
    const name = link.querySelector(".recense-pdf-name");
    expect(name?.querySelector(".recense-pdf-folder > .recense-pdf-folder-text")?.textContent).toBe("docs/");
    expect(name?.querySelector(".recense-pdf-file")?.textContent).toBe("guide.pdf");
    expect(name?.textContent).toBe(guide.path);
    expect(link.querySelector("img, svg")).toBeNull();
  }
  expect(screen.getAllByTitle(frameTitle)).toHaveLength(1);
  const { frame, post, send } = renderer();
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
  expect(frame.getAttribute("src")).toBe("/pdf-frame.html");
  expect(frame.getAttribute("aria-hidden")).toBe("true");
  send(ready, window);
  send(drawn);
  expect(fetch).not.toHaveBeenCalled();
  send(ready);
  await waitFor(() =>
    expect(post).toHaveBeenCalledExactlyOnceWith(
      { type: "recense:pdf-thumb", request: 1, width: 96, imagePixels: 134_217_728, data },
      "*",
      [data],
    ),
  );
  expect(fetch).toHaveBeenCalledExactlyOnceWith(guide.url, { signal: expect.any(AbortSignal) });
  send(drawn, window);
  send({ ...drawn, request: 2 });
  send({ ...drawn, png: new ArrayBuffer(8) });
  send({ ...drawn, png: new ArrayBuffer(PDF_THUMB_LIMITS.pngBytes + 1) });
  send({ ...drawn, extra: true });
  expect(create).not.toHaveBeenCalled();
  expect(screen.getByTitle(frameTitle)).toBe(frame);
  send(drawn);
  await waitFor(() => expect(create).toHaveBeenCalledOnce());
  expect(screen.queryByTitle(frameTitle)).toBeNull();
  for (const [i, link] of links.entries()) {
    expect(link.querySelector(".recense-pdf-picture")).toBe(boxes[i]);
    expect(link.querySelector("img")?.getAttribute("alt")).toBe("");
    expect(link.querySelector("img")?.getAttribute("src")).toBe("blob:first");
    expect(link.textContent).toContain("8 pages");
  }
  const image = links[0]?.querySelector("img");
  if (!image) throw new Error("Missing first page");
  fireEvent.error(image);
  expect(links[0]?.querySelector("img")).toBeNull();
  expect(revoke).not.toHaveBeenCalled();
  rerender(cards());
  expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:first");
  expect(screen.queryByRole("link")).toBeNull();
  rerender(cards(guide.path));
  // A cached draw is visible on the first render, before any promise callbacks run.
  expect(screen.getByRole("link").querySelector("img")?.src).toBe("blob:next");
  expect(create).toHaveBeenCalledTimes(2);
  expect(fetch).toHaveBeenCalledOnce();
  expect(screen.queryByTitle(frameTitle)).toBeNull();
  unmount();
  expect(revoke).toHaveBeenCalledTimes(2);
});

test("Off keeps the card and glyph without fetching a PDF or starting a renderer", async () => {
  setPdfPreviews("off");
  const { fetch } = mount(guide.path);
  const link = screen.getByRole("link", { name: "Open PDF Garden guide, 8 pages" });
  await waitFor(() => expect(link.querySelector(".recense-pdf-picture svg")).toBeTruthy());
  expect(link.querySelector("img")).toBeNull();
  expect(screen.queryByTitle(frameTitle)).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

test("Lighter redraws an existing card with a smaller image limit and Off releases the picture", async () => {
  const { fetch, revoke, data } = mount(guide.path);
  const link = screen.getByRole("link", { name: /Garden guide/ });
  const full = renderer();
  full.send(ready);
  await waitFor(() => expect(full.post).toHaveBeenCalledOnce());
  full.send(drawn);
  await waitFor(() => expect(link.querySelector("img")?.src).toBe("blob:first"));

  act(() => setPdfPreviews("light"));
  const light = renderer();
  expect(light.frame).not.toBe(full.frame);
  expect(link.querySelector("img")).toBeNull();
  expect(revoke).toHaveBeenCalledWith("blob:first");
  light.send(ready);
  await waitFor(() =>
    expect(light.post).toHaveBeenCalledExactlyOnceWith(
      { type: "recense:pdf-thumb", request: 2, width: 96, imagePixels: 16_777_216, data },
      "*",
      [data],
    ),
  );
  light.send(drawn);
  expect(screen.getByTitle(frameTitle)).toBe(light.frame);
  expect(link.querySelector("img")).toBeNull();
  light.send({ ...drawn, request: 2, png: drawn.png.slice(0) });
  await waitFor(() => expect(link.querySelector("img")?.src).toBe("blob:next"));
  act(() => setPdfPreviews("off"));
  await waitFor(() => expect(link.querySelector(".recense-pdf-picture svg")).toBeTruthy());
  expect(revoke).toHaveBeenCalledWith("blob:next");
  expect(screen.queryByTitle(frameTitle)).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(2);
});

test("switching to Off aborts the current fetch and discards queued jobs", async () => {
  const { fetch } = mount(guide.path, other.path);
  fetch.mockImplementation(() => new Promise(() => {}));
  const first = renderer();
  first.send(ready);
  act(() => setPdfPreviews("off"));
  expect(fetch.mock.calls[0]?.[1].signal?.aborted).toBe(true);
  expect(screen.queryByTitle(frameTitle)).toBeNull();
  for (const link of screen.getAllByRole("link"))
    await waitFor(() => expect(link.querySelector(".recense-pdf-picture svg")).toBeTruthy());
  expect(fetch).toHaveBeenCalledOnce();
});

test("switching modes mid-draw gives the new frame a fresh request and ignores the old page count", async () => {
  mount(other.path);
  const full = renderer();
  full.send(ready);
  await waitFor(() => expect(full.post).toHaveBeenCalledOnce());
  act(() => setPdfPreviews("light"));
  const light = renderer();
  expect(light.frame).not.toBe(full.frame);
  light.send(ready);
  await waitFor(() => expect(light.post).toHaveBeenCalledOnce());
  expect(full.post.mock.calls[0]?.[0].request).toBe(1);
  expect(light.post.mock.calls[0]?.[0].request).toBe(2);
  full.send(drawn);
  expect(screen.getByRole("link", { name: "Open PDF plan.pdf" }).querySelector("img")).toBeNull();
  light.send({ ...drawn, request: 2, pages: 4 });
  expect(await screen.findByRole("link", { name: "Open PDF plan.pdf, 4 pages" })).toBeTruthy();
});

test("success gives the next job a fresh renderer that needs its own ready and ignores stale replies", async () => {
  const { fetch } = mount(guide.path, other.path);
  const { frame, post, send } = renderer();
  fireEvent.load(frame);
  send(ready);
  await waitFor(() => expect(post).toHaveBeenCalledOnce());
  expect(fetch).toHaveBeenCalledOnce();
  send(drawn);
  const next = renderer();
  expect(next.frame).not.toBe(frame);
  expect(frame.isConnected).toBe(false);
  send(ready);
  expect(fetch).toHaveBeenCalledOnce();
  next.send(ready);
  await waitFor(() => expect(next.post).toHaveBeenCalledOnce());
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([guide.url, other.url]);
  send({ ...drawn, request: 2 });
  next.send(drawn);
  expect(screen.getByTitle(frameTitle)).toBe(next.frame);
  next.send({ ...drawn, request: 2, pages: 3 });
  expect(await screen.findByRole("link", { name: "Open PDF plan.pdf, 3 pages" })).toBeTruthy();
  expect(screen.queryByTitle(frameTitle)).toBeNull();
});

test("a failure keeps the path and uses a fresh frame for the next job and its page count", async () => {
  const { fetch } = mount(guide.path, other.path);
  const first = renderer();
  first.send(ready);
  await waitFor(() => expect(first.post).toHaveBeenCalledOnce());
  first.send({ type: "recense:pdf-thumb-failed", request: 1 });
  const link = screen.getByRole("link", { name: /Garden guide/ });
  await waitFor(() => expect(link.querySelector(".recense-pdf-picture svg")).toBeTruthy());
  expect(link.textContent).toContain(guide.path);
  expect(link.querySelector("img")).toBeNull();
  const next = renderer();
  expect(next.frame).not.toBe(first.frame);
  expect(fetch).toHaveBeenCalledOnce();
  expect(screen.getByRole("link", { name: "Open PDF plan.pdf" })).toBeTruthy();
  next.send(ready);
  await waitFor(() => expect(next.post).toHaveBeenCalledOnce());
  next.send({ ...drawn, request: 2 });
  const plan = await screen.findByRole("link", { name: "Open PDF plan.pdf, 1 page" });
  expect(plan.textContent).toContain("1 page");
  expect(plan.querySelector("img")).toBeTruthy();
  expect(fetch).toHaveBeenCalledTimes(2);
});

test("a timeout aborts the fetch and the next job needs a new ready", async () => {
  vi.useFakeTimers();
  const { fetch } = mount(guide.path, other.path);
  fetch.mockImplementation(() => new Promise(() => {}));
  const first = renderer();
  first.send(ready);
  await act(async () => vi.advanceTimersByTimeAsync(20_000));
  expect(fetch.mock.calls[0]?.[1].signal?.aborted).toBe(true);
  expect(first.post).not.toHaveBeenCalled();
  expect(screen.getByTitle(frameTitle)).not.toBe(first.frame);
  expect(fetch).toHaveBeenCalledOnce();
  const link = screen.getByRole("link", { name: /Garden guide/ });
  expect(link.querySelector(".recense-pdf-name")?.textContent).toBe(guide.path);
});

test("unlisted paths never fetch and a PDF over the size limit never crosses the frame boundary", async () => {
  const { fetch, rerender } = mount("unknown.pdf");
  expect(screen.queryByTitle(frameTitle)).toBeNull();
  rerender(cards(other.path));
  fetch.mockResolvedValue({ ok: true, arrayBuffer: async () => new ArrayBuffer(LIMITS.assetBytes + 1) });
  const { post, send } = renderer();
  send(ready);
  await waitFor(() => expect(screen.queryByTitle(frameTitle)).toBeNull());
  expect(fetch).toHaveBeenCalledOnce();
  expect(post).not.toHaveBeenCalled();
  expect(screen.getByText(other.path)).toBeTruthy();
});
