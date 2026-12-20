import { PDF_THUMB_LIMITS } from "@recense/contract";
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
        data: { type: "recense:pdf-thumb", request: 17, data, width: 96 },
      }),
    );
  return { root, send, post };
}

// happy-dom has no canvas backend. Leave PDF parsing, page selection and rendering to pdf.js.
function canvasBackend() {
  const fillRect = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    return {
      canvas: this,
      fillRect,
      save: vi.fn(),
      restore: vi.fn(),
      transform: vi.fn(),
      getTransform: () => new DOMMatrix(),
    } as unknown as CanvasRenderingContext2D;
  });
  const encode = vi.spyOn(HTMLCanvasElement.prototype, "toBlob");
  return { fillRect, encode };
}

test("draws only page one at bounded density, transfers the PNG and leaves the viewer untouched", async () => {
  const { root, send, post } = frame();
  vi.stubGlobal("devicePixelRatio", 4);
  const { fillRect, encode } = canvasBackend();
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  encode.mockImplementation((callback) => callback(new Blob([png], { type: "image/png" })));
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
  canvasBackend().encode.mockImplementation((callback) => callback(null));
  send(hostilePdf().buffer);
  await waitFor(() => expect(post).toHaveBeenCalledOnce());
  expect(post.mock.calls[0]?.[0].type).toMatch(/^recense:pdf-thumb-(drawn|failed)$/);
  expect(root.querySelector('a, [role="link"], input, form, canvas')).toBeNull();
  expect(alert).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});
