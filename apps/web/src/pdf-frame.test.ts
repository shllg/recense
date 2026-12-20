import { LIMITS, PDF_PAGE_LIMIT, PDF_THUMB_LIMITS } from "@recense/contract";
import { waitFor } from "@testing-library/react";
import { expect, onTestFinished, test, vi } from "vitest";
import html from "../pdf-frame.html?raw";
import { BundledPdfData, canvasSize, clampZoom, fitZoom, focusScroll, startPdfFrame } from "../pdf-frame.ts";

const { getDocument } = vi.hoisted(() => ({ getDocument: vi.fn() }));
vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({ getDocument, AnnotationMode: { ENABLE: 1 } }));
vi.mock("pdfjs-dist/legacy/build/pdf.worker.mjs", () => ({ WorkerMessageHandler: {} }));

test("fits, clamps and preserves the page coordinate under a moving pinch", () => {
  expect(fitZoom(100, 800)).toBe(0.125);
  expect(fitZoom(600, 800)).toBe(0.75);
  expect(fitZoom(0, 800)).toBe(0.05);
  expect(fitZoom(390, 100000)).toBe(0.05);
  expect(clampZoom(0.1, 0.125)).toBe(0.125);
  expect(clampZoom(6, 0.25)).toBe(5);
  // A point 300 units across the page, under a finger now at x=240 in the pane.
  expect(focusScroll(300, 2, 0, 240)).toBe(360);
  expect(focusScroll(300, 0.5, 120, 240)).toBe(30);
});

function frame({ numPages = 1, pageWidth = 800, pageHeight = 1000, paneWidth = 100, paneHeight = 0 } = {}) {
  const root = new DOMParser().parseFromString(html, "text/html").body;
  const post = vi.spyOn(window.parent, "postMessage").mockImplementation(() => {});
  onTestFinished(() => post.mockRestore());
  const observe = vi.fn();
  let intersect!: (entries: { isIntersecting: boolean; target: Element }[]) => void;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: typeof intersect) {
        intersect = callback;
      }
      observe = observe;
      disconnect = vi.fn();
    },
  );
  const appearance = { promise: Promise.resolve(), cancel: vi.fn() };
  const page = {
    getViewport: () => ({
      width: pageWidth,
      height: pageHeight,
      convertToViewportPoint: (x: number, y: number) => [x, y],
    }),
    render: vi.fn(() => appearance),
    getAnnotations: vi.fn(async () => [
      { subtype: "Link", url: "https://example.com/", rect: [1, 2, 10, 20] },
      { subtype: "Link", url: "javascript:alert(1)", rect: [1, 2, 10, 20] },
      { subtype: "Widget", url: "https://example.com/", rect: [1, 2, 10, 20] },
    ]),
    cleanup: vi.fn(),
  };
  const pdf = {
    numPages,
    getPage: vi.fn(async () => page),
    getAttachments: vi.fn(),
    getJSActions: vi.fn(),
    getFieldObjects: vi.fn(),
    saveDocument: vi.fn(),
  };
  getDocument.mockClear().mockReturnValue({ promise: Promise.resolve(pdf), destroy: vi.fn() });
  const stop = startPdfFrame(root);
  onTestFinished(stop);
  const send = (buffer: unknown, source: Window | null = window.parent) =>
    window.dispatchEvent(
      new MessageEvent("message", { source, data: { type: "recense:pdf-open", data: buffer, theme: "dark" } }),
    );
  const pane = root.querySelector<HTMLElement>("#viewport");
  if (!pane) throw new Error("Missing viewport");
  Object.defineProperties(pane, {
    clientWidth: { value: paneWidth, configurable: true },
    clientHeight: { value: paneHeight },
  });
  return { root, pane, post, observe, intersect, send, page, pdf };
}

test.each([
  { message: { type: "recense:pdf-open", theme: "dark" }, maxImageSize: 134_217_728 },
  {
    message: { type: "recense:pdf-thumb", width: 96, request: 1, imagePixels: 134_217_728 },
    maxImageSize: 134_217_728,
  },
  { message: { type: "recense:pdf-thumb", width: 96, request: 1, imagePixels: 16_777_216 }, maxImageSize: 16_777_216 },
])("$message.type shares all getDocument options except maxImageSize ($maxImageSize)", ({ message, maxImageSize }) => {
  frame();
  const data = new ArrayBuffer(16);
  window.dispatchEvent(new MessageEvent("message", { source: window.parent, data: { ...message, data } }));
  expect(getDocument).toHaveBeenCalledExactlyOnceWith({
    data,
    enableXfa: false,
    useWasm: false,
    useSystemFonts: true,
    stopAtErrors: false,
    disableAutoFetch: true,
    disableStream: true,
    disableRange: true,
    useWorkerFetch: false,
    cMapPacked: true,
    BinaryDataFactory: BundledPdfData,
    cMapUrl: null,
    standardFontDataUrl: null,
    wasmUrl: null,
    iccUrl: null,
    maxImageSize,
  });
});

test("only parent bytes reach the static renderer and only nearby pages keep canvases and link overlays", async () => {
  const { root, post, observe, intersect, send, page, pdf } = frame({ numPages: 40 });
  expect(post).toHaveBeenCalledWith({ type: "recense:pdf-ready" }, "*");
  const data = new ArrayBuffer(16);
  send(data, null);
  send(new Uint8Array(2));
  send(new ArrayBuffer(LIMITS.assetBytes + 1));
  expect(getDocument).not.toHaveBeenCalled();
  send(data);
  // Separate task turns can see and interact with successive partial batches.
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  const shown = root.querySelectorAll(".page").length;
  expect(shown).toBeGreaterThan(0);
  expect(shown).toBeLessThan(pdf.numPages);
  expect(pdf.getPage.mock.calls.length).toBeLessThan(pdf.numPages);
  root.querySelector<HTMLElement>("#minus")?.click();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  expect(root.querySelectorAll(".page").length).toBeGreaterThan(shown);
  expect(pdf.getPage.mock.calls.length).toBeLessThan(pdf.numPages);
  await waitFor(() => expect(observe).toHaveBeenCalledTimes(pdf.numPages));
  expect(post).toHaveBeenCalledWith({ type: "recense:pdf-loaded", pages: pdf.numPages }, "*");
  expect(root.querySelector<HTMLElement>("#bounds")?.style.width).toBe("100px");
  root.querySelector<HTMLElement>("#fit")?.click();
  expect(root.querySelector<HTMLElement>("#bounds")?.style.width).toBe("100px");
  expect(root.querySelector("canvas")).toBeNull();
  const target = root.querySelector(".page");
  if (!target) throw new Error("Missing first page");
  intersect([{ target, isIntersecting: true }]);
  await waitFor(() => expect(root.querySelectorAll('[role="link"]')).toHaveLength(1));
  expect(page.render).toHaveBeenCalledWith(expect.objectContaining({ annotationMode: 1 }));
  expect(page.getAnnotations).toHaveBeenCalledWith({ intent: "display" });
  expect(root.querySelector("a[href], input, form")).toBeNull();
  const link = root.querySelector<HTMLElement>('[role="link"]');
  if (!link) throw new Error("Missing page link");
  expect(link.title).toBe("https://example.com/");
  expect(link.tabIndex).toBe(0);
  link.click();
  link.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
  expect(post.mock.calls.filter(([m]) => m.type === "recense:pdf-link")).toHaveLength(2);
  intersect([{ target, isIntersecting: false }]);
  expect(target.children).toHaveLength(0);
  expect(page.cleanup).toHaveBeenCalledOnce();
  for (const method of [pdf.getAttachments, pdf.getJSActions, pdf.getFieldObjects, pdf.saveDocument])
    expect(method).not.toHaveBeenCalled();
});

test("only parent thumbnail jobs within bounds load and invalid page counts fail before rendering", async () => {
  const { pdf, post, page } = frame({ numPages: PDF_PAGE_LIMIT + 1 });
  const other = { postMessage: vi.fn() } as unknown as Window;
  const send = (width: number, source = window.parent, imagePixels = 134_217_728) =>
    window.dispatchEvent(
      new MessageEvent("message", {
        source,
        data: { type: "recense:pdf-thumb", width, request: 9, imagePixels, data: new ArrayBuffer(16) },
      }),
    );
  send(96, other);
  send(PDF_THUMB_LIMITS.maxWidth + 1);
  send(PDF_THUMB_LIMITS.minWidth - 1);
  send(96, window.parent, 16_777_215);
  send(96, window.parent, 134_217_729);
  expect(getDocument).not.toHaveBeenCalled();
  send(96);
  await waitFor(() => expect(post).toHaveBeenCalledWith({ type: "recense:pdf-thumb-failed", request: 9 }, "*"));
  expect(getDocument).toHaveBeenCalledOnce();
  expect(getDocument.mock.results[0]?.value.destroy).toHaveBeenCalledOnce();
  for (const method of [
    pdf.getPage,
    page.render,
    pdf.getAttachments,
    pdf.getJSActions,
    pdf.getFieldObjects,
    pdf.saveDocument,
  ])
    expect(method).not.toHaveBeenCalled();
});

test("the parent controls page picks, marks and jumps independently of canvas redraws", async () => {
  const { root, pane, post, send, intersect } = frame({ numPages: 3 });
  const message = (data: unknown, source: Window | null = window.parent) =>
    window.dispatchEvent(new MessageEvent("message", { source, data }));
  const state = { type: "recense:pdf-comments", commenting: true, picked: 3, marks: [{ page: 3, count: 2 }] };
  const jump = { type: "recense:pdf-goto", page: 3 };
  message(jump);
  message({ ...state, picked: 2, marks: [{ page: 2, count: 1 }] });
  message(state);
  send(new ArrayBuffer(16));
  await waitFor(() => expect(root.querySelectorAll(".page")).toHaveLength(3));
  const page = root.querySelectorAll<HTMLElement>(".page")[2];
  if (!page) throw new Error("Missing page");
  expect(pane.scrollTop).toBe(0);
  expect(root.querySelectorAll("[data-picked]")).toHaveLength(1);
  expect(page.hasAttribute("data-picked")).toBe(true);
  expect(page.getAttribute("aria-label")).toBe("Page 3");
  expect(page.getAttribute("role")).toBe("button");
  expect(page.tabIndex).toBe(0);
  const press = () => {
    page.click();
    for (const key of ["Enter", " "]) page.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  };
  press();
  const picks = () => post.mock.calls.filter(([m]) => m.type === "recense:pdf-pick");
  expect(picks()).toEqual([
    [{ type: "recense:pdf-pick", page: 3, keyboard: false }, "*"],
    [{ type: "recense:pdf-pick", page: 3, keyboard: true }, "*"],
    [{ type: "recense:pdf-pick", page: 3, keyboard: true }, "*"],
  ]);
  const marker = root.querySelector<HTMLButtonElement>(".mark");
  expect(marker?.getAttribute("aria-label")).toBe("2 comments on page 3");
  const bubble = marker?.querySelector("svg");
  expect(bubble?.getAttribute("aria-hidden")).toBe("true");
  expect(bubble?.getAttribute("fill")).toBe("none");
  expect(bubble?.getAttribute("stroke")).toBe("currentColor");
  expect(bubble?.querySelector("path")?.namespaceURI).toBe("http://www.w3.org/2000/svg");
  expect(bubble?.nextSibling?.textContent).toBe("2");
  marker?.click();
  expect(post).toHaveBeenCalledWith({ type: "recense:pdf-mark", page: 3 }, "*");
  intersect([{ target: page, isIntersecting: true }]);
  await waitFor(() => expect(page.querySelector('[role="link"]')).toBeTruthy());
  const link = page.querySelector<HTMLElement>('[role="link"]');
  link?.click();
  link?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  expect(picks()).toHaveLength(3);
  intersect([{ target: page, isIntersecting: false }]);
  expect(root.querySelector(".mark")).toBe(marker);
  intersect([{ target: page, isIntersecting: true }]);
  expect(root.querySelector(".mark")).toBe(marker);
  message(jump, null);
  message({ ...jump, extra: true });
  expect(pane.scrollTop).toBe(0);
  message(jump);
  expect(pane.scrollTop).toBe(2 * 1008 * 0.125);
  const touches = [0, 60].map((clientX, identifier) => new Touch({ target: pane, identifier, clientX }));
  pane.dispatchEvent(new TouchEvent("touchstart", { touches, cancelable: true }));
  pane.dispatchEvent(new Event("touchend"));
  page.click();
  expect(picks()).toHaveLength(3);
  expect(root.querySelector(".mark")).toBe(marker);
  const disabled = {
    ...state,
    commenting: false,
    picked: null,
    marks: [
      { page: 1, count: 1 },
      { page: 4, count: 2 },
    ],
  };
  message(disabled, null);
  message({ ...disabled, extra: true });
  expect(root.querySelector(".mark")).toBe(marker);
  message(disabled);
  expect(root.querySelectorAll(".mark")).toHaveLength(1);
  expect(root.querySelector(".mark")?.getAttribute("aria-label")).toBe("1 comment on page 1");
  expect(root.querySelector("[data-picked]")).toBeNull();
  expect(page.hasAttribute("role")).toBe(false);
  expect(page.hasAttribute("tabindex")).toBe(false);
  expect(page.getAttribute("aria-label")).toBe("Page 3");
  pane.dispatchEvent(new Event("pointerdown"));
  press();
  expect(picks()).toHaveLength(3);
});

test("updating a page marker keeps its button focused until the last comment goes away", async () => {
  const { pane, send } = frame();
  document.body.append(pane);
  onTestFinished(() => pane.remove());
  const comments = (count: number) =>
    window.dispatchEvent(
      new MessageEvent("message", {
        source: window.parent,
        data: {
          type: "recense:pdf-comments",
          commenting: true,
          picked: null,
          marks: count ? [{ page: 1, count }] : [],
        },
      }),
    );
  comments(1);
  send(new ArrayBuffer(16));
  const marker = await waitFor(() => {
    const button = pane.querySelector<HTMLButtonElement>(".mark");
    if (!button) throw new Error("Missing marker");
    return button;
  });
  marker.focus();
  expect(document.activeElement).toBe(marker);
  comments(2);
  expect(pane.querySelector(".mark")).toBe(marker);
  expect(marker.isConnected).toBe(true);
  expect(document.activeElement).toBe(marker);
  expect(marker.textContent).toBe("2");
  expect(marker.getAttribute("aria-label")).toBe("2 comments on page 1");
  comments(0);
  expect(marker.isConnected).toBe(false);
  expect(pane.querySelector(".mark")).toBeNull();
});

test("a jump after the load report waits for its page to join the stack", async () => {
  const { root, send, pane, post } = frame({ numPages: 20, paneHeight: 200 });
  post.mockImplementation((message) => {
    if (message.type !== "recense:pdf-loaded") return;
    expect(root.querySelectorAll(".page")).toHaveLength(1);
    window.dispatchEvent(
      new MessageEvent("message", {
        source: window.parent,
        data: { type: "recense:pdf-goto", page: 19 },
      }),
    );
  });
  send(new ArrayBuffer(16));
  await waitFor(() => expect(pane.scrollTop).toBe(18 * 1008 * 0.125));
  const bounds = root.querySelector<HTMLElement>("#bounds");
  expect(bounds?.style.height).toBe(`${(19 * 1008 + 1000) * 0.125}px`);
  expect(bounds?.style.minHeight).toBe("");
});

test.each(["no input", "scroll", "new jump"])("a clamped page jump after the next batch with %s", async (input) => {
  const { root, send, pane, pdf, page } = frame({
    numPages: 50,
    paneWidth: 390,
    paneHeight: 600,
    pageWidth: 780,
    pageHeight: 400,
  });
  const bounds = root.querySelector<HTMLElement>("#bounds");
  if (!bounds) throw new Error("Missing bounds");
  let top = 0;
  Object.defineProperties(pane, {
    scrollHeight: { get: () => Number.parseFloat(bounds.style.height) },
    scrollTop: {
      get: () => top,
      set: (value: number) => {
        top = Math.max(0, Math.min(value, pane.scrollHeight - pane.clientHeight));
      },
    },
  });
  const next = Promise.withResolvers<typeof page>();
  let afterNextBatch: number | undefined;
  pdf.getPage.mockImplementation(async () => {
    const number = pdf.getPage.mock.calls.length;
    if (number === 33) return next.promise;
    if (number === 49) afterNextBatch = pane.scrollTop;
    return page;
  });
  send(new ArrayBuffer(16));
  await waitFor(() => expect(pdf.getPage).toHaveBeenCalledTimes(33));
  const jump = (page: number) =>
    window.dispatchEvent(
      new MessageEvent("message", { source: window.parent, data: { type: "recense:pdf-goto", page } }),
    );
  const target = 31 * 408 * 0.5;
  jump(32);
  expect(pane.scrollTop).toBe(pane.scrollHeight - pane.clientHeight);
  expect(pane.scrollTop).toBeLessThan(target);
  pane.dispatchEvent(new Event("scroll"));
  if (input === "scroll") {
    pane.scrollTop = 100;
    pane.dispatchEvent(new Event("scroll"));
  } else if (input === "new jump") jump(1);
  next.resolve(page);
  await waitFor(() => expect(root.querySelectorAll(".page")).toHaveLength(50));
  const expected = input === "scroll" ? 100 : input === "new jump" ? 0 : target;
  expect(afterNextBatch).toBe(expected);
  expect(pane.scrollTop).toBe(expected);
});

test("manual zoom can return to a 12.5% Fit with every zoom control", async () => {
  const { root, pane, send } = frame();
  send(new ArrayBuffer(16));
  const width = () => root.querySelector<HTMLElement>("#bounds")?.style.width;
  await waitFor(() => expect(width()).toBe("100px"));
  root.querySelector<HTMLElement>("#minus")?.click();
  expect(width()).toBe("100px");
  const key = new KeyboardEvent("keydown", { key: "-", ctrlKey: true, cancelable: true });
  window.dispatchEvent(key);
  expect(key.defaultPrevented).toBe(true);
  expect(width()).toBe("100px");
  const wheel = Object.assign(new MouseEvent("wheel", { ctrlKey: true, cancelable: true }), { deltaY: 10 });
  pane.dispatchEvent(wheel);
  expect(wheel.defaultPrevented).toBe(true);
  expect(width()).toBe("100px");
  root.querySelector<HTMLElement>("#plus")?.click();
  expect(width()).toBe("125px");
  root.querySelector<HTMLElement>("#minus")?.click();
  expect(width()).toBe("100px");
  root.querySelector<HTMLElement>("#fit")?.click();
  for (const [type, distance] of [
    ["touchstart", 80],
    ["touchmove", 75],
  ] as const) {
    const touches = [0, distance].map((clientX, identifier) => new Touch({ target: pane, identifier, clientX }));
    const event = new TouchEvent(type, { touches, cancelable: true });
    pane.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(width()).toBe("100px");
  }
  pane.dispatchEvent(new Event("touchend"));
});

test("manual zoom out from a 50% Fit stops at 25%", async () => {
  const { root, send } = frame({ paneWidth: 400 });
  send(new ArrayBuffer(16));
  const width = () => root.querySelector<HTMLElement>("#bounds")?.style.width;
  await waitFor(() => expect(width()).toBe("400px"));
  const minus = root.querySelector<HTMLElement>("#minus");
  for (let i = 0; i < 4; i++) minus?.click();
  expect(width()).toBe("200px");
  minus?.click();
  expect(width()).toBe("200px");
});

test("manual zoom out after widening the pane never enlarges the page", async () => {
  let resize!: () => void;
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
  const { root, pane, send } = frame({ paneWidth: 100, pageWidth: 800 });
  send(new ArrayBuffer(16));
  const width = () => root.querySelector<HTMLElement>("#bounds")?.style.width;
  await waitFor(() => expect(width()).toBe("100px"));
  root.querySelector<HTMLElement>("#plus")?.click();
  expect(width()).toBe("125px");
  Object.defineProperty(pane, "clientWidth", { value: 600 });
  resize();
  expect(width()).toBe("125px");
  root.querySelector<HTMLElement>("#minus")?.click();
  expect(width()).toBe("125px");
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "-", ctrlKey: true }));
  expect(width()).toBe("125px");
  pane.dispatchEvent(Object.assign(new MouseEvent("wheel", { ctrlKey: true }), { deltaY: 10 }));
  expect(width()).toBe("125px");
  for (const [type, distance] of [
    ["touchstart", 80],
    ["touchmove", 40],
  ] as const) {
    const touches = [0, distance].map((clientX, identifier) => new Touch({ target: pane, identifier, clientX }));
    pane.dispatchEvent(new TouchEvent(type, { touches, cancelable: true }));
    expect(width()).toBe("125px");
  }
  pane.dispatchEvent(new Event("touchend"));
});

test("pinching in after the pane widens mid-gesture never enlarges the page", async () => {
  const { root, pane, send } = frame({ paneWidth: 100, pageWidth: 800 });
  const width = () => root.querySelector<HTMLElement>("#bounds")?.style.width;
  const touch = (type: string, distance: number) => {
    const touches = [0, distance].map((clientX, identifier) => new Touch({ target: pane, identifier, clientX }));
    pane.dispatchEvent(new TouchEvent(type, { touches, cancelable: true }));
  };
  send(new ArrayBuffer(16));
  await waitFor(() => expect(width()).toBe("100px"));
  touch("touchstart", 40);
  touch("touchmove", 80);
  expect(width()).toBe("200px");
  pane.dispatchEvent(new Event("touchend"));

  touch("touchstart", 80);
  touch("touchmove", 40);
  expect(width()).toBe("100px");
  Object.defineProperty(pane, "clientWidth", { value: 600 });
  touch("touchmove", 20);
  expect(width()).toBe("100px");
  pane.dispatchEvent(new Event("touchend"));
});

test("200 intersecting short pages keep the 24 nearest the view centre, including after scrolling", async () => {
  const { root, pane, observe, intersect, send } = frame({ numPages: 200, pageHeight: 8, paneHeight: 100 });
  send(new ArrayBuffer(16));
  await waitFor(() => expect(observe).toHaveBeenCalledTimes(200));
  const pages = Array.from(root.querySelectorAll(".page"));
  intersect(pages.map((target) => ({ target, isIntersecting: true })));
  const drawn = () => pages.filter((page) => page.querySelector("canvas"));
  // At 12.5% Fit, successive tops are 2px apart. The centre line starts at page index 25.
  expect(drawn()).toEqual(pages.slice(13, 37));
  pane.scrollTop = 200;
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => frames.push(fn));
  pane.dispatchEvent(new Event("scroll"));
  pane.dispatchEvent(new Event("scroll"));
  expect(frames).toHaveLength(1);
  frames[0]?.(0);
  expect(drawn()).toEqual(pages.slice(113, 137));
  expect(pages[25]?.childElementCount).toBe(0);
});

test("intersecting pages share a 33,554,432-pixel budget at each zoom", async () => {
  vi.stubGlobal("devicePixelRatio", 1);
  const { root, send, intersect, observe } = frame({ numPages: 4, pageWidth: 2048, pageHeight: 2048, paneWidth: 4096 });
  send(new ArrayBuffer(16));
  await waitFor(() => expect(observe).toHaveBeenCalledTimes(4));
  intersect(Array.from(root.querySelectorAll(".page"), (target) => ({ target, isIntersecting: true })));
  const canvases = () => Array.from(root.querySelectorAll("canvas"));
  const pixels = () => canvases().reduce((sum, canvas) => sum + canvas.width * canvas.height, 0);
  expect(canvases()).toHaveLength(2);
  expect(pixels()).toBe(33_554_432);
  root.querySelector<HTMLElement>("#minus")?.click();
  expect(canvases()).toHaveLength(3);
  expect(pixels()).toBeLessThanOrEqual(33_554_432);
  root.querySelector<HTMLElement>("#plus")?.click();
  expect(canvases()).toHaveLength(2);
  expect(pixels()).toBe(33_554_432);
});

test("canvas dimensions respect density, area and edge limits before rounding to pixels", () => {
  expect(canvasSize({ width: 12.5, height: 4.75 }, 1, 3)).toEqual({ width: 25, height: 9 });
  expect(canvasSize({ width: 10000, height: 10000 }, 1, 1)).toEqual({ width: 4096, height: 4096 });
  expect(canvasSize({ width: 20000, height: 1 }, 1, 1)).toEqual({ width: 16384, height: 1 });
});
