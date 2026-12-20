import { LIMITS, PdfFromFrame, type PdfToFrame, pdfLinkUrl } from "@recense/contract";
import { type RefObject, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { useResolvedTheme } from "../../lib/theme.ts";

function allowsPageAction(frame: HTMLIFrameElement) {
  if (document.activeElement !== frame) return false;
  // Our browser floor includes Firefox 114–119, which lack navigator.userActivation.
  const activation = navigator.userActivation;
  return activation === undefined || activation.isActive;
}

export function PdfFrame({
  ref,
  url,
  title,
  commenting,
  picked,
  marks,
  goto,
  onPick,
  onMark,
  onLoaded,
}: {
  ref?: RefObject<HTMLIFrameElement | null>;
  url: string;
  title: string;
  commenting: boolean;
  picked: number | null;
  marks: { page: number; count: number }[];
  goto?: { page: number; seq: number };
  onPick: (page: number, keyboard: boolean) => void;
  onMark: (page: number) => void;
  onLoaded: (pages: number) => void;
}) {
  const localFrame = useRef<HTMLIFrameElement>(null);
  const iframe = ref ?? localFrame;
  const theme = useResolvedTheme();
  const currentTheme = useRef(theme);
  const send = useRef<((message: PdfToFrame) => void) | null>(null);
  const [status, setStatus] = useState<"loading" | "loaded" | "error">("loading");
  const lastGoto = useRef<number>(undefined);
  const loadedPdf = useEffectEvent(onLoaded);
  const pick = useEffectEvent((page: number, keyboard: boolean) => {
    if (commenting) onPick(page, keyboard);
  });
  const mark = useEffectEvent(onMark);

  useLayoutEffect(() => {
    if (status === "loaded")
      send.current?.({
        type: "recense:pdf-comments",
        commenting,
        picked,
        marks: marks.map(({ page, count }) => ({ page, count })),
      });
  }, [status, commenting, picked, marks]);

  useLayoutEffect(() => {
    if (status !== "loaded" || !goto || lastGoto.current === goto.seq) return;
    lastGoto.current = goto.seq;
    send.current?.({ type: "recense:pdf-goto", page: goto.page });
  }, [status, goto]);

  useLayoutEffect(() => {
    currentTheme.current = theme;
    send.current?.({ type: "recense:pdf-theme", theme });
  }, [theme]);

  useLayoutEffect(() => {
    const frame = iframe.current;
    if (!frame) return;
    const controller = new AbortController();
    const { signal } = controller;
    let loaded = false;
    let ready = false;
    let opened = false;
    let pages = 0;

    function fail() {
      controller.abort();
      send.current = null;
      setStatus("error");
    }
    function onLoad() {
      if (loaded) fail();
      loaded = true;
    }
    const post = (message: PdfToFrame) => {
      if (!signal.aborted)
        frame.contentWindow?.postMessage(message, "*", message.type === "recense:pdf-open" ? [message.data] : []);
    };
    async function open() {
      try {
        const response = await fetch(url, { signal });
        if (!response.ok) throw new Error("PDF request failed");
        const data = await response.arrayBuffer();
        if (signal.aborted) return;
        if (data.byteLength > LIMITS.assetBytes) throw new Error("PDF exceeds size limit");
        post({ type: "recense:pdf-open", data, theme: currentTheme.current });
        opened = true;
      } catch {
        if (!signal.aborted) fail();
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
        send.current = post;
        void open();
      } else if (opened) {
        if (message.type === "recense:pdf-error") fail();
        else if (message.type === "recense:pdf-loaded") {
          if (pages) return fail();
          pages = message.pages;
          setStatus("loaded");
          loadedPdf(pages);
        } else if (message.type === "recense:pdf-link") {
          const link = pdfLinkUrl(message.url);
          if (link) window.open(new URL(link).href, "_blank", "noopener,noreferrer");
        } else if (message.page <= pages && allowsPageAction(frame)) {
          if (message.type === "recense:pdf-pick") pick(message.page, message.keyboard);
          else mark(message.page);
        }
      }
    };
    frame.addEventListener("load", onLoad, { signal });
    window.addEventListener("message", receive, { signal });
    return () => {
      controller.abort();
      send.current = null;
    };
  }, [iframe, url]);

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      {status === "loading" && (
        <p role="status" className="pointer-events-none absolute inset-x-0 top-0 z-1 p-3 text-fg-2">
          Loading PDF…
        </p>
      )}
      {status === "error" && (
        <p role="alert" className="p-3 text-fg-2">
          Could not display this PDF.
        </p>
      )}
      {status !== "error" && (
        <iframe
          ref={iframe}
          src="/pdf-frame.html"
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          title={title}
          className="min-h-0 w-full flex-1 border-0"
        />
      )}
    </div>
  );
}
