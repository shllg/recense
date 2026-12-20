import { PDF_FULL_IMAGE_PIXELS, PDF_THUMB_LIMITS } from "@recense/contract";
import { waitFor } from "@testing-library/react";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import html from "../pdf-frame.html?raw";
import { startPdfFrame } from "../pdf-frame.ts";
import { FixturePdf, hostilePdf } from "./test/pdf.ts";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function twoPages() {
  const pdf = new FixturePdf();
  pdf.page("", "", "/MediaBox [0 0 600 750]");
  pdf.page("", "", "/MediaBox [0 0 800 600]");
  return pdf.finish().buffer;
}

function frame() {
  const root = new DOMParser().parseFromString(html, "text/html").body;
  const post = vi.spyOn(window.parent, "postMessage").mockImplementation(() => {});
  onTestFinished(startPdfFrame(root));
  post.mockClear();
  const send = (data: ArrayBuffer) =>
    window.dispatchEvent(
      new MessageEvent("message", {
        source: window.parent,
        data: { type: "recense:pdf-thumb", request: 17, data, width: 96, imagePixels: PDF_FULL_IMAGE_PIXELS },
      }),
    );
  return { root, send, post };
}

// happy-dom has no canvas backend. Leave PDF parsing, page selection and rendering to pdf.js.
function canvasBackend() {
  const fillRect = vi.fn();
  const fillText = vi.fn();
  const noop = () => {};
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    return new Proxy(
      {
        canvas: this,
        fillRect,
        fillText,
        getTransform: () => new DOMMatrix(),
        getLineDash: () => [],
        measureText: () => ({ width: 1 }),
      },
      { get: (target, key) => Reflect.get(target, key) ?? noop },
    ) as unknown as CanvasRenderingContext2D;
  });
  // A single white pixel.
  const png = Uint8Array.from(
    atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGP4DwABAQEAsTj2FAAAAABJRU5ErkJggg=="),
    (c) => c.charCodeAt(0),
  );
  const encode = vi
    .spyOn(HTMLCanvasElement.prototype, "toBlob")
    .mockImplementation((callback) => callback(new Blob([png], { type: "image/png" })));
  return { fillRect, fillText, encode, png };
}

test("draws only page one at bounded density, transfers the PNG and leaves the viewer untouched", async () => {
  const { root, send, post } = frame();
  vi.stubGlobal("devicePixelRatio", 4);
  const { fillRect, encode, png } = canvasBackend();
  send(twoPages());
  await waitFor(() => expect(post).toHaveBeenCalledOnce());
  expect(post).toHaveBeenCalledWith(
    { type: "recense:pdf-thumb-drawn", request: 17, png: png.buffer, width: 192, height: 240, pages: 2 },
    "*",
    [png.buffer],
  );
  expect(encode).toHaveBeenCalledExactlyOnceWith(expect.any(Function), "image/png");
  expect(encode.mock.instances[0]).toMatchObject({ width: 0, height: 0 });
  expect(fillRect).toHaveBeenCalledExactlyOnceWith(0, 0, 192, 240);
  expect(root.querySelector("#pages")?.childElementCount).toBe(0);
});

test.each(["broken", "oversized PNG", "encoding error"])("thumbnail failure for %s", async (reason) => {
  const { root, send, post } = frame();
  const { encode } = canvasBackend();
  encode.mockImplementation((callback) =>
    callback(reason === "encoding error" ? null : new Blob([new ArrayBuffer(PDF_THUMB_LIMITS.pngBytes + 1)])),
  );
  send(reason === "broken" ? new TextEncoder().encode("%PDF-broken").buffer : twoPages());
  await waitFor(() =>
    expect(post).toHaveBeenCalledExactlyOnceWith({ type: "recense:pdf-thumb-failed", request: 17 }, "*"),
  );
  expect(encode).toHaveBeenCalledTimes(reason === "broken" ? 0 : 1);
  expect(root.querySelector("#error")?.textContent).toBe("");
});

test("hostile PDF thumbnails run no actions, expose no forms or links and never navigate", async () => {
  const { root, send, post } = frame();
  const alert = vi.fn();
  vi.stubGlobal("alert", alert);
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const before = window.location.href;
  const { fillText, encode, png } = canvasBackend();
  send(hostilePdf().buffer);
  await waitFor(() => expect(post).toHaveBeenCalledOnce());
  expect(post).toHaveBeenCalledWith(
    expect.objectContaining({ type: "recense:pdf-thumb-drawn", request: 17, png: png.buffer, pages: 1 }),
    "*",
    [png.buffer],
  );
  expect(fillText).toHaveBeenCalled();
  expect(encode).toHaveBeenCalledExactlyOnceWith(expect.any(Function), "image/png");
  expect(root.querySelector('a, [role="link"], input, form, canvas')).toBeNull();
  expect(window.location.href).toBe(before);
  expect(alert).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});
