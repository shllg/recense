// @vitest-environment-options {"settings":{"disableIframePageLoading":true}}
import { LIMITS, PDF_THUMB_LIMITS } from "@recense/contract";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { mapBlockText } from "../../lib/block-ranges.ts";
import type { PdfResource } from "../../lib/doc-view.ts";
import { selectionToAnchor } from "../../lib/selection.ts";
import { BlockView } from "./BlockView.tsx";
import { PdfPreviews } from "./PdfPreviews.tsx";

afterEach(() => {
  cleanup();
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
    expect(link.querySelector(".recense-pdf-name")?.textContent).toBe("guide.pdf");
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
    expect(post).toHaveBeenCalledExactlyOnceWith({ type: "recense:pdf-thumb", request: 1, width: 96, data }, "*", [
      data,
    ]),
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
  await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
  expect(fetch).toHaveBeenCalledOnce();
  expect(screen.queryByTitle(frameTitle)).toBeNull();
  unmount();
  expect(revoke).toHaveBeenCalledTimes(2);
});

test("success reuses the ready renderer for the queue, ignoring a stale reply", async () => {
  const { fetch } = mount(guide.path, other.path);
  const { frame, post, send } = renderer();
  fireEvent.load(frame);
  send(ready);
  await waitFor(() => expect(post).toHaveBeenCalledOnce());
  expect(fetch).toHaveBeenCalledOnce();
  send(drawn);
  await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
  expect(screen.getByTitle(frameTitle)).toBe(frame);
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([guide.url, other.url]);
  send(drawn);
  expect(screen.getByTitle(frameTitle)).toBe(frame);
  send({ ...drawn, request: 2, pages: 3 });
  expect(await screen.findByRole("link", { name: "Open PDF plan.pdf, 3 pages" })).toBeTruthy();
  expect(screen.queryByTitle(frameTitle)).toBeNull();
});

test("a failure keeps the filename and uses a fresh frame for the next job and its page count", async () => {
  const { fetch } = mount(guide.path, other.path);
  const first = renderer();
  first.send(ready);
  await waitFor(() => expect(first.post).toHaveBeenCalledOnce());
  first.send({ type: "recense:pdf-thumb-failed", request: 1 });
  const link = screen.getByRole("link", { name: /Garden guide/ });
  await waitFor(() => expect(link.querySelector(".recense-pdf-picture svg")).toBeTruthy());
  expect(link.textContent).toContain("guide.pdf");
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
  expect(screen.getByText("guide.pdf")).toBeTruthy();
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
