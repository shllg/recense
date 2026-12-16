import { LIMITS, PdfFromFrame, type PdfToFrame, pdfLinkUrl } from "@recense/contract";
import { useLayoutEffect, useRef, useState } from "react";
import { useResolvedTheme } from "../../lib/theme.ts";

export function PdfFrame({ url, title }: { url: string; title: string }) {
  const iframe = useRef<HTMLIFrameElement>(null);
  const theme = useResolvedTheme();
  const currentTheme = useRef(theme);
  const send = useRef<((message: PdfToFrame) => void) | null>(null);
  const [status, setStatus] = useState<"loading" | "loaded" | "error">("loading");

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
        else if (message.type === "recense:pdf-loaded") setStatus("loaded");
        else {
          const link = pdfLinkUrl(message.url);
          if (link) window.open(new URL(link).href, "_blank", "noopener,noreferrer");
        }
      }
    };
    frame.addEventListener("load", onLoad, { signal });
    window.addEventListener("message", receive, { signal });
    return () => {
      controller.abort();
      send.current = null;
    };
  }, [url]);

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
