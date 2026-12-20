import { PdfFromFrame, type PdfToFrame } from "@recense/contract";
import { createContext, type ReactNode, use, useCallback, useLayoutEffect, useRef, useState } from "react";
import type { PdfResource, ReadingDoc } from "../../lib/doc-view.ts";
import { fetchPdf } from "./pdf-bytes.ts";

const THUMB_WIDTH = 96;
const DRAW_TIMEOUT_MS = 20_000;
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

export type Thumbnail = Pick<
  Extract<PdfFromFrame, { type: "recense:pdf-thumb-drawn" }>,
  "png" | "pages" | "width" | "height"
>;
type Job = { request: number; url: string; resolve: (result: Thumbnail | null) => void };
type Previews = {
  resources: ReadonlyMap<string, PdfResource>;
  draw: (path: string) => Promise<Thumbnail | null>;
};
const Context = createContext<Previews | null>(null);
export const usePdfPreviews = () => use(Context);

/** Keyed by review and revision. Only declared resources enter the queue, at one fixed CSS width. */
export function PdfPreviews({ docs, children }: { docs: ReadingDoc[]; children: ReactNode }) {
  const [queue, setQueue] = useState<Job[]>([]);
  const [generation, setGeneration] = useState(0);
  const [previews] = useState<Previews>(() => {
    const resources = new Map(docs.filter((doc) => doc.kind === "pdf").map((doc) => [doc.path, doc]));
    const cache = new Map<string, Promise<Thumbnail | null>>();
    function draw(path: string) {
      const resource = resources.get(path);
      if (!resource) return Promise.resolve(null);
      const { url } = resource;
      const cached = cache.get(url);
      if (cached) return cached;
      const result = new Promise<Thumbnail | null>((resolve) => {
        const job = { request: cache.size + 1, url, resolve };
        setQueue((pending) => [...pending, job]);
      });
      cache.set(url, result);
      return result;
    }
    return { resources, draw };
  });
  const complete = useCallback((job: Job, result: Thumbnail | null) => {
    job.resolve(result);
    if (!result) setGeneration((n) => n + 1);
    setQueue((pending) => pending.slice(1));
  }, []);
  return (
    <Context value={previews}>
      {children}
      {queue[0] && <ThumbnailFrame key={generation} job={queue[0]} complete={complete} />}
    </Context>
  );
}

function ThumbnailFrame({ job, complete }: { job: Job; complete: (job: Job, result: Thumbnail | null) => void }) {
  const iframe = useRef<HTMLIFrameElement>(null);
  const loaded = useRef(false);
  const ready = useRef(false);
  useLayoutEffect(() => {
    const frame = iframe.current;
    if (!frame) return;
    const controller = new AbortController();
    const { signal } = controller;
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
        const message: PdfToFrame = { type: "recense:pdf-thumb", request: job.request, data, width: THUMB_WIDTH };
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
        if (ready.current) return fail();
        ready.current = true;
        void send();
      } else if (sent && "request" in message && message.request === job.request) {
        if (message.type === "recense:pdf-thumb-failed") return fail();
        const bytes = new Uint8Array(message.png);
        if (PNG_SIGNATURE.every((byte, i) => bytes[i] === byte)) finish(message);
      }
    };
    frame.addEventListener(
      "load",
      () => {
        if (loaded.current) fail();
        loaded.current = true;
      },
      { signal },
    );
    window.addEventListener("message", receive, { signal });
    if (ready.current) void send();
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
