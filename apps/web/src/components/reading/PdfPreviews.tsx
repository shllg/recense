import { PDF_FULL_IMAGE_PIXELS, PDF_LIGHT_IMAGE_PIXELS, PdfFromFrame, type PdfToFrame } from "@recense/contract";
import { isPdfPreviewPng } from "@recense/contract/rules";
import { createContext, type ReactNode, use, useCallback, useLayoutEffect, useRef, useState } from "react";
import { PDF_PICTURE_WIDTH } from "../../../../../packages/core/src/render/pdf-card.ts";
import type { PdfResource, ReadingDoc } from "../../lib/doc-view.ts";
import { usePdfPreviewMode } from "../../lib/layout-store.ts";
import { fetchPdf } from "./pdf-bytes.ts";

const DRAW_TIMEOUT_MS = 20_000;
const imageLimits = { full: PDF_FULL_IMAGE_PIXELS, light: PDF_LIGHT_IMAGE_PIXELS, off: null };

export type Thumbnail = Pick<
  Extract<PdfFromFrame, { type: "recense:pdf-thumb-drawn" }>,
  "png" | "pages" | "width" | "height"
>;
type Job = { request: number; url: string; imagePixels: number; resolve: (result: Thumbnail | null) => void };
type Previews = {
  resources: ReadonlyMap<string, PdfResource>;
  imagePixels: number | null;
  cached: (url: string) => Thumbnail | null | undefined;
  draw: (path: string) => Promise<Thumbnail | null>;
};
const Context = createContext<Previews | null>(null);
export const usePdfPreviews = () => use(Context);

/** Keyed by review and revision. Only declared resources enter the queue, at one fixed CSS width. */
export function PdfPreviews({ docs, children }: { docs: ReadingDoc[]; children: ReactNode }) {
  const imagePixels = imageLimits[usePdfPreviewMode()];
  const [resources] = useState(() => new Map(docs.filter((doc) => doc.kind === "pdf").map((doc) => [doc.path, doc])));
  const [queue, setQueue] = useState<Job[]>([]);
  const request = useRef(0);
  function createPreviews(): Previews {
    const cache = new Map<string, Promise<Thumbnail | null>>();
    const completed = new Map<string, Thumbnail | null>();
    function draw(path: string) {
      const resource = resources.get(path);
      if (!resource || imagePixels === null) return Promise.resolve(null);
      const { url } = resource;
      const cached = cache.get(url);
      if (cached) return cached;
      const result = new Promise<Thumbnail | null>((resolve) => {
        const job = { request: ++request.current, url, imagePixels, resolve };
        setQueue((pending) => [...pending, job]);
      }).then((preview) => {
        completed.set(url, preview);
        return preview;
      });
      cache.set(url, result);
      return result;
    }
    return { resources, imagePixels, draw, cached: (url) => (imagePixels === null ? null : completed.get(url)) };
  }
  const [previews, setPreviews] = useState(createPreviews);
  // Discard pending draws with their queue, keeping the request counter and reader alive.
  if (previews.imagePixels !== imagePixels) {
    setQueue([]);
    setPreviews(createPreviews());
  }
  const complete = useCallback((job: Job, result: Thumbnail | null) => {
    job.resolve(result);
    setQueue((pending) => pending.slice(1));
  }, []);
  return (
    <Context value={previews}>
      {children}
      {queue[0] && <ThumbnailFrame key={queue[0].request} job={queue[0]} complete={complete} />}
    </Context>
  );
}

function ThumbnailFrame({ job, complete }: { job: Job; complete: (job: Job, result: Thumbnail | null) => void }) {
  const iframe = useRef<HTMLIFrameElement>(null);
  useLayoutEffect(() => {
    const frame = iframe.current;
    if (!frame) return;
    const controller = new AbortController();
    const { signal } = controller;
    let loaded = false;
    let ready = false;
    let sent = false;
    const finish = (result: Thumbnail | null) => {
      if (signal.aborted) return;
      controller.abort();
      clearTimeout(timer);
      complete(job, result);
    };
    const fail = () => finish(null);
    const timer = setTimeout(fail, DRAW_TIMEOUT_MS);
    async function send() {
      try {
        const data = await fetchPdf(job.url, signal);
        if (signal.aborted) return;
        const message: PdfToFrame = {
          type: "recense:pdf-thumb",
          request: job.request,
          data,
          width: PDF_PICTURE_WIDTH,
          imagePixels: job.imagePixels,
        };
        frame?.contentWindow?.postMessage(message, "*", [data]);
        sent = true;
      } catch {
        fail();
      }
    }
    const receive = (event: MessageEvent) => {
      if (!event.source || event.source !== frame.contentWindow) return;
      const parsed = PdfFromFrame.safeParse(event.data);
      if (!parsed.success) return;
      const message = parsed.data;
      if (message.type === "recense:pdf-ready") {
        if (ready) return fail();
        ready = true;
        void send();
      } else if (sent && "request" in message && message.request === job.request) {
        if (message.type === "recense:pdf-thumb-failed") return fail();
        if (isPdfPreviewPng(message.png)) finish(message);
      }
    };
    frame.addEventListener(
      "load",
      () => {
        if (loaded) fail();
        loaded = true;
      },
      { signal },
    );
    window.addEventListener("message", receive, { signal });
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [job, complete]);
  // Like the Mermaid renderer, keep a hidden box at the viewport edge. Browsers can
  // suspend pdf.js's animation frames in an entirely offscreen opaque frame.
  return (
    <iframe
      ref={iframe}
      src="/pdf-frame.html"
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      title="PDF preview renderer"
      aria-hidden="true"
      tabIndex={-1}
      className="invisible pointer-events-none fixed top-0 left-0 h-px w-px border-0"
    />
  );
}
