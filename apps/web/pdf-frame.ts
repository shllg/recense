import "./src/lib/browser-validation-boot.ts";
import "./src/pdf-polyfills.ts";
import { type PdfFromFrame, PdfToFrame, pdfLinkUrl } from "@recense/contract";
import type { PageViewport, PDFDocumentLoadingTask, PDFPageProxy, RenderTask } from "pdfjs-dist";
import { AnnotationMode, getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { WorkerMessageHandler } from "pdfjs-dist/legacy/build/pdf.worker.mjs";

Object.assign(globalThis, { pdfjsWorker: { WorkerMessageHandler } });

const bundledCMaps = import.meta.glob<string>("./node_modules/pdfjs-dist/cmaps/*.bcmap", {
  eager: true,
  exhaustive: true,
  query: "?url&inline",
  import: "default",
});

// pdf.js 6 requests packed CMaps by filename through its binary data factory.
export class BundledPdfData {
  async fetch({ kind, filename }: { kind: string; filename: string }) {
    const url = bundledCMaps[`./node_modules/pdfjs-dist/cmaps/${filename}`];
    if (kind !== "cMapUrl" || !url) throw new Error("Missing bundled PDF character map");
    return Uint8Array.from(atob(url.slice(url.indexOf(",") + 1)), (c) => c.charCodeAt(0));
  }
}

const MAX_CANVAS_PIXELS = 16_777_216;
const MAX_DRAWN_PAGES = 24;
const MAX_DRAWN_PIXELS = 2 * MAX_CANVAS_PIXELS;
const MIN_FIT = 0.05;
const GAP = 8;
export const clampZoom = (value: number, floor: number) => Math.min(5, Math.max(floor, value));
export const fitZoom = (width: number, pageWidth: number) => clampZoom(width / pageWidth, MIN_FIT);

// Coordinates in the unscaled page stack stay fixed throughout a pinch, including
// when the narrower stack is centered in the viewport.
export const focusScroll = (point: number, scale: number, margin: number, finger: number) =>
  point * scale + margin - finger;

type Point = { x: number; y: number };
type Page = {
  pdf: PDFPageProxy;
  viewport: PageViewport;
  element: HTMLDivElement;
  top: number;
  canvas?: HTMLCanvasElement;
  task?: RenderTask;
};

const post = (message: PdfFromFrame) => window.parent.postMessage(message, "*");

function isRectangle(value: unknown): value is [number, number, number, number] {
  return Array.isArray(value) && value.length === 4 && value.every(Number.isFinite);
}

export function addPdfLinks(
  page: HTMLElement,
  viewport: PageViewport,
  annotations: {
    subtype: string;
    url?: unknown;
    rect?: number[];
  }[],
) {
  for (const annotation of annotations) {
    const url = annotation.subtype === "Link" && pdfLinkUrl(annotation.url);
    const rect = annotation.rect;
    if (!url || !isRectangle(rect)) continue;
    const [x1, y1] = viewport.convertToViewportPoint(rect[0], rect[1]);
    const [x2, y2] = viewport.convertToViewportPoint(rect[2], rect[3]);
    const link = document.createElement("span");
    link.setAttribute("role", "link");
    link.setAttribute("aria-label", url);
    link.title = url;
    link.tabIndex = 0;
    Object.assign(link.style, {
      left: `${Math.min(x1, x2)}px`,
      top: `${Math.min(y1, y2)}px`,
      width: `${Math.abs(x2 - x1)}px`,
      height: `${Math.abs(y2 - y1)}px`,
    });
    const activate = () => post({ type: "recense:pdf-link", url });
    link.addEventListener("click", activate);
    link.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        activate();
      }
    });
    page.append(link);
  }
}

function release(page: Page) {
  page.task?.cancel();
  page.task = undefined;
  if (page.canvas) {
    page.canvas.width = page.canvas.height = 0;
    page.canvas = undefined;
    page.element.replaceChildren();
    page.pdf.cleanup();
  }
}

type Size = { width: number; height: number };

export function canvasSize({ width, height }: Size, zoom: number, pixelRatio: number): Size {
  const density = Math.min(
    zoom * Math.min(pixelRatio || 1, 2),
    Math.sqrt(MAX_CANVAS_PIXELS / (width * height)),
    16384 / Math.max(width, height),
  );
  return { width: Math.max(1, Math.floor(width * density)), height: Math.max(1, Math.floor(height * density)) };
}

async function draw(page: Page, size: Size) {
  const { width, height } = page.viewport;
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  page.canvas = canvas;
  page.element.replaceChildren(canvas);
  try {
    page.task = page.pdf.render({
      canvas,
      viewport: page.viewport,
      transform: [canvas.width / width, 0, 0, canvas.height / height, 0, 0],
      annotationMode: AnnotationMode.ENABLE,
    });
    await page.task.promise;
    if (canvas !== page.canvas) return;
    const annotations = await page.pdf.getAnnotations({ intent: "display" });
    if (canvas === page.canvas) addPdfLinks(page.element, page.viewport, annotations);
  } catch (error) {
    if (canvas === page.canvas) throw error;
  }
}

export function startPdfFrame(root: HTMLElement) {
  function control(id: string) {
    const element = root.querySelector<HTMLElement>(`#${id}`);
    if (!element) throw new Error(`Missing PDF viewer element: ${id}`);
    return element;
  }
  const view = control("viewport");
  const bounds = control("bounds");
  const stack = control("pages");
  const fit = control("fit");
  const indicator = control("indicator");
  const errorLine = control("error");
  const listeners = new AbortController();
  const { signal } = listeners;
  const pages: Page[] = [];
  const near = new Set<Page>();
  const drawn = new Set<Page>();
  let scrollFrame: number | undefined;
  let loading: PDFDocumentLoadingTask | undefined;
  let failed = false;
  let pageCount = 0;
  let width = 0;
  let height = 0;
  let scale = 1;
  let fitting = true;
  let pinch: { distance: number; scale: number; point: Point } | undefined;

  function fail(reason: "invalid" | "render") {
    if (failed || signal.aborted) return;
    failed = true;
    observer.disconnect();
    releaseDrawn();
    near.clear();
    errorLine.textContent = reason === "invalid" ? "Could not open this PDF." : "Could not draw this PDF.";
    errorLine.hidden = false;
    post({ type: "recense:pdf-error", reason });
  }

  const observer = new IntersectionObserver(
    (entries) => {
      if (failed || signal.aborted) return;
      for (const entry of entries) {
        const page = pages[Number((entry.target as HTMLElement).dataset.index)];
        if (!page) continue;
        if (entry.isIntersecting) near.add(page);
        else near.delete(page);
      }
      drawNearest();
    },
    { root: view, rootMargin: "200px 0px" },
  );

  function drawNearest() {
    const line = (view.scrollTop + view.clientHeight / 2) / scale;
    const distance = (page: Page) => Math.max(page.top - line, line - (page.top + page.viewport.height), 0);
    const picked = new Map<Page, Size>();
    let pixels = 0;
    for (const page of [...near].sort((a, b) => distance(a) - distance(b))) {
      // During a pinch an existing canvas keeps its resolution until the gesture ends.
      const size = page.canvas ?? canvasSize(page.viewport, scale, devicePixelRatio);
      const cost = size.width * size.height;
      if (picked.size && pixels + cost > MAX_DRAWN_PIXELS) break;
      picked.set(page, size);
      pixels += cost;
      if (picked.size === MAX_DRAWN_PAGES) break;
    }
    for (const page of drawn) {
      if (picked.has(page)) continue;
      release(page);
      drawn.delete(page);
    }
    for (const [page, size] of picked) {
      if (page.canvas) continue;
      drawn.add(page);
      void draw(page, size).catch(() => fail("render"));
    }
  }

  function releaseDrawn() {
    for (const page of drawn) release(page);
    drawn.clear();
  }
  function redraw() {
    releaseDrawn();
    drawNearest();
  }

  function showPage() {
    if (!pages.length) return;
    const line = (view.scrollTop + Math.min(view.clientHeight / 3, 120)) / scale;
    let lo = 0;
    let hi = pages.length;
    while (lo + 1 < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if ((pages[mid]?.top ?? Infinity) <= line) lo = mid;
      else hi = mid;
    }
    indicator.textContent = `${lo + 1} / ${pageCount}`;
  }
  function margin() {
    return Math.max(0, (view.clientWidth - width * scale) / 2);
  }
  function contentPoint(finger: Point) {
    return { x: (view.scrollLeft + finger.x - margin()) / scale, y: (view.scrollTop + finger.y) / scale };
  }
  function zoom(next: number, finger: Point, point = contentPoint(finger)) {
    if (!width) return;
    scale = next;
    bounds.style.width = `${width * scale}px`;
    bounds.style.height = `${height * scale}px`;
    stack.style.transform = `scale(${scale})`;
    view.scrollLeft = focusScroll(point.x, scale, margin(), finger.x);
    view.scrollTop = focusScroll(point.y, scale, 0, finger.y);
    fit.textContent = `${Math.round(scale * 100)}%`;
    fit.setAttribute("aria-pressed", String(fitting));
    showPage();
  }
  const center = () => ({ x: view.clientWidth / 2, y: view.clientHeight / 2 });
  const manualFloor = (start: number) => Math.min(start, 0.25, fitZoom(view.clientWidth, width));
  function setZoom(next?: number, finger = center()) {
    if (!width) return;
    fitting = next === undefined;
    const before = scale;
    zoom(next === undefined ? fitZoom(view.clientWidth, width) : clampZoom(next, manualFloor(scale)), finger);
    if (before !== scale) redraw();
  }
  view.addEventListener(
    "scroll",
    () => {
      if (scrollFrame !== undefined) return;
      scrollFrame = requestAnimationFrame(() => {
        scrollFrame = undefined;
        showPage();
        drawNearest();
      });
    },
    { signal, passive: true },
  );
  const resize = new ResizeObserver(() => {
    if (fitting) setZoom();
  });
  resize.observe(view);
  fit.addEventListener("click", () => setZoom(), { signal });
  control("minus").addEventListener("click", () => setZoom(scale / 1.25), { signal });
  control("plus").addEventListener("click", () => setZoom(scale * 1.25), { signal });
  window.addEventListener(
    "keydown",
    (event) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      switch (event.key) {
        case "+":
        case "=":
          setZoom(scale * 1.25);
          break;
        case "-":
          setZoom(scale / 1.25);
          break;
        case "0":
          setZoom();
          break;
        default:
          return;
      }
      event.preventDefault();
    },
    { signal },
  );
  view.addEventListener(
    "wheel",
    (event) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      const rect = view.getBoundingClientRect();
      setZoom(scale * Math.exp(-event.deltaY * 0.01), { x: event.clientX - rect.left, y: event.clientY - rect.top });
    },
    { passive: false, signal },
  );

  function touch(event: TouchEvent) {
    const [a, b] = Array.from(event.touches);
    if (event.touches.length !== 2 || !a || !b || !width) return;
    event.preventDefault();
    const rect = view.getBoundingClientRect();
    const finger = { x: (a.clientX + b.clientX) / 2 - rect.left, y: (a.clientY + b.clientY) / 2 - rect.top };
    const distance = Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY));
    pinch ??= { distance, scale, point: contentPoint(finger) };
    fitting = false;
    zoom(
      clampZoom((pinch.scale * distance) / pinch.distance, Math.min(manualFloor(pinch.scale), scale)),
      finger,
      pinch.point,
    );
  }
  function endPinch() {
    if (!pinch) return;
    pinch = undefined;
    redraw();
  }
  view.addEventListener("touchstart", touch, { signal, passive: false });
  view.addEventListener("touchmove", touch, { signal, passive: false });
  view.addEventListener("touchend", endPinch, { signal });
  view.addEventListener("touchcancel", endPinch, { signal });

  async function open(data: ArrayBuffer) {
    try {
      loading = getDocument({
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
        maxImageSize: 134_217_728,
      });
      const pdf = await loading.promise;
      if (pdf.numPages < 1 || pdf.numPages > 100000) throw new Error("Invalid page count");
      pageCount = pdf.numPages;
      const fragment = document.createDocumentFragment();
      for (let n = 1; n <= pdf.numPages; n++) {
        if (signal.aborted || failed) return;
        const page = await pdf.getPage(n);
        if (signal.aborted || failed) return;
        const viewport = page.getViewport({ scale: 96 / 72 });
        if (![viewport.width, viewport.height].every((v) => Number.isFinite(v) && v > 0))
          throw new Error("Invalid page size");
        const element = document.createElement("div");
        element.className = "page";
        element.dataset.index = String(n - 1);
        element.style.width = `${viewport.width}px`;
        element.style.height = `${viewport.height}px`;
        element.setAttribute("aria-label", `Page ${n}`);
        pages.push({ pdf: page, viewport, element, top: height });
        width = Math.max(width, viewport.width);
        height += viewport.height + (n === pdf.numPages ? 0 : GAP);
        fragment.append(element);
        observer.observe(element);
        if (n === 1 || n % 16 === 0 || n === pageCount) {
          stack.style.width = `${width}px`;
          stack.append(fragment);
          const before = scale;
          zoom(fitting ? fitZoom(view.clientWidth, width) : scale, { x: 0, y: 0 });
          if (before !== scale) redraw();
          else drawNearest();
          if (n === 1) post({ type: "recense:pdf-loaded", pages: pageCount });
          // The in-frame worker resolves page reads in microtasks. Give input and paint a turn.
          if (n < pageCount) await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }
      }
    } catch {
      fail("invalid");
    }
  }
  window.addEventListener(
    "message",
    (event) => {
      if (event.source !== window.parent || failed) return;
      const message = PdfToFrame.safeParse(event.data);
      if (!message.success) return;
      document.documentElement.dataset.theme = message.data.theme;
      if (message.data.type === "recense:pdf-open" && !loading) void open(message.data.data);
    },
    { signal },
  );
  post({ type: "recense:pdf-ready" });
  return () => {
    listeners.abort();
    observer.disconnect();
    resize.disconnect();
    if (scrollFrame !== undefined) cancelAnimationFrame(scrollFrame);
    releaseDrawn();
    void loading?.destroy();
  };
}

if (document.getElementById("viewport")) startPdfFrame(document.body);
