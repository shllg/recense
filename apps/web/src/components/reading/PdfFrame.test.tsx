// @vitest-environment-options {"settings":{"disableIframePageLoading":true}}
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { PdfFrame } from "./PdfFrame.tsx";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function mount() {
  const view = render(<PdfFrame title="Synthetic PDF" url="/api/v1/media/synthetic" />);
  const frame = screen.getByTitle<HTMLIFrameElement>("Synthetic PDF");
  const post = vi.fn();
  Object.defineProperty(frame, "contentWindow", { value: { postMessage: post } });
  const send = (data: unknown, source = frame.contentWindow) =>
    fireEvent(window, new MessageEvent("message", { source, data }));
  return { ...view, send, post, frame };
}

test("only its ready frame receives transferred bytes and can request an allowed link", async () => {
  const bytes = new TextEncoder().encode("%PDF-1.7").buffer;
  const fetchPdf = vi.fn(async () => ({ ok: true, arrayBuffer: async () => bytes }));
  vi.stubGlobal("fetch", fetchPdf);
  const popup = vi.spyOn(window, "open").mockReturnValue(null);
  const { send, post, frame } = mount();
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
  expect(frame.getAttribute("src")).toBe("/pdf-frame.html");
  expect(screen.getByText("Loading PDF…")).toBeTruthy();
  const ready = { type: "recense:pdf-ready" };
  const link = { type: "recense:pdf-link", url: "https://example.com/" };
  send(ready, window);
  send(link);
  expect(fetchPdf).not.toHaveBeenCalled();
  expect(popup).not.toHaveBeenCalled();
  fireEvent.load(frame);
  send(ready);
  await waitFor(() =>
    expect(post).toHaveBeenCalledWith(
      { type: "recense:pdf-open", data: bytes, theme: expect.stringMatching(/^light$|^dark$/) },
      "*",
      [bytes],
    ),
  );
  expect(fetchPdf).toHaveBeenCalledOnce();
  send({ type: "recense:pdf-loaded", pages: 1 });
  expect(screen.queryByText("Loading PDF…")).toBeNull();
  send(link, window);
  send({ ...link, url: "javascript:alert(1)" });
  send({ ...link, extra: true });
  expect(popup).not.toHaveBeenCalled();
  send(link);
  expect(popup).toHaveBeenCalledExactlyOnceWith(link.url, "_blank", "noopener,noreferrer");
  fireEvent.load(frame);
  send(ready);
  send(link);
  expect(popup).toHaveBeenCalledOnce();
  expect(fetchPdf).toHaveBeenCalledOnce();
  expect(screen.getByRole("alert")).toBeTruthy();
});

test.each(["unmount", "second ready"])("%s aborts a pending fetch before the transfer", async (leave) => {
  const pending = Promise.withResolvers<Response>();
  const fetchPdf = vi.fn((_url: string, _options: RequestInit) => pending.promise);
  vi.stubGlobal("fetch", fetchPdf);
  const { unmount, send, post } = mount();
  send({ type: "recense:pdf-ready" });
  if (leave === "unmount") unmount();
  else send({ type: "recense:pdf-ready" });
  expect(fetchPdf.mock.calls[0]?.[1].signal?.aborted).toBe(true);
  pending.resolve(new Response(new ArrayBuffer(4)));
  await pending.promise;
  expect(post).not.toHaveBeenCalled();
});
