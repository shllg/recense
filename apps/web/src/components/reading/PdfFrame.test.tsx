// @vitest-environment-options {"settings":{"disableIframePageLoading":true}}
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { PdfFrame } from "./PdfFrame.tsx";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount(goto?: { page: number; seq: number }) {
  const props = {
    title: "Synthetic PDF",
    url: "/api/v1/media/synthetic",
    commenting: true,
    picked: null,
    marks: [],
    onPick: vi.fn(),
    onMark: vi.fn(),
    onLoaded: vi.fn(),
    goto,
  };
  const view = render(<PdfFrame {...props} />);
  const frame = screen.getByTitle<HTMLIFrameElement>("Synthetic PDF");
  const post = vi.fn();
  Object.defineProperty(frame, "contentWindow", { value: { postMessage: post } });
  const send = (data: unknown, source = frame.contentWindow) =>
    fireEvent(window, new MessageEvent("message", { source, data }));
  return { ...view, send, post, frame, props };
}

test("page messages need this loaded frame and an existing page, and only enabled picks count", async () => {
  vi.stubGlobal("fetch", async () => new Response(new ArrayBuffer(4)));
  const { props, send, post, rerender, frame } = mount({ page: 3, seq: 1 });
  frame.focus();
  const pick = { type: "recense:pdf-pick", page: 3, keyboard: true };
  const mark = { type: "recense:pdf-mark", page: 3 };
  const loaded = { type: "recense:pdf-loaded", pages: 3 };
  send(loaded);
  send(pick);
  send(mark);
  send({ type: "recense:pdf-ready" });
  await waitFor(() => expect(post).toHaveBeenCalledOnce());
  send(loaded, window);
  send(pick);
  send(mark);
  expect(props.onLoaded).not.toHaveBeenCalled();
  send(loaded);
  expect(props.onLoaded).toHaveBeenCalledExactlyOnceWith(3);
  expect(post).toHaveBeenCalledWith(
    { type: "recense:pdf-comments", commenting: true, picked: null, marks: [] },
    "*",
    [],
  );
  const jumps = () => post.mock.calls.filter(([m]) => m.type === "recense:pdf-goto");
  expect(jumps()).toEqual([[{ type: "recense:pdf-goto", page: 3 }, "*", []]]);
  for (const message of [pick, mark]) {
    send(message, window);
    send({ ...message, page: 4 });
    send({ ...message, page: 0 });
    send({ ...message, extra: true });
  }
  expect(props.onPick).not.toHaveBeenCalled();
  expect(props.onMark).not.toHaveBeenCalled();
  send(pick);
  send(mark);
  expect(props.onPick).toHaveBeenCalledExactlyOnceWith(3, true);
  expect(props.onMark).toHaveBeenCalledExactlyOnceWith(3);
  const state = { commenting: false, picked: 3, marks: [{ page: 3, count: 1 }] };
  rerender(<PdfFrame {...props} {...state} goto={{ page: 3, seq: 1 }} />);
  expect(post).toHaveBeenLastCalledWith({ type: "recense:pdf-comments", ...state }, "*", []);
  expect(jumps()).toHaveLength(1);
  send(pick);
  send(mark);
  expect(props.onPick).toHaveBeenCalledOnce();
  expect(props.onMark).toHaveBeenCalledTimes(2);
  rerender(<PdfFrame {...props} goto={{ page: 3, seq: 2 }} />);
  expect(jumps()).toHaveLength(2);
  fireEvent.load(frame);
  fireEvent.load(frame);
  send(pick);
  send(mark);
  expect(props.onPick).toHaveBeenCalledOnce();
  expect(props.onMark).toHaveBeenCalledTimes(2);
});

test("picks and marks require frame focus and current user activation when reported", async () => {
  const userActivation = { isActive: false };
  vi.stubGlobal("navigator", { userActivation });
  vi.stubGlobal("fetch", async () => new Response(new ArrayBuffer(4)));
  const { props, send, post, frame } = mount();
  render(<button type="button">Cancel</button>);
  const cancel = screen.getByRole("button", { name: "Cancel" });
  send({ type: "recense:pdf-ready" });
  await waitFor(() => expect(post).toHaveBeenCalledOnce());
  send({ type: "recense:pdf-loaded", pages: 3 });
  const actions = () => {
    send({ type: "recense:pdf-pick", page: 3, keyboard: true });
    send({ type: "recense:pdf-mark", page: 3 });
  };
  frame.focus();
  actions();
  expect(props.onPick).not.toHaveBeenCalled();
  expect(props.onMark).not.toHaveBeenCalled();
  userActivation.isActive = true;
  cancel.focus();
  actions();
  expect(props.onPick).not.toHaveBeenCalled();
  expect(props.onMark).not.toHaveBeenCalled();
  frame.focus();
  actions();
  expect(props.onPick).toHaveBeenCalledExactlyOnceWith(3, true);
  expect(props.onMark).toHaveBeenCalledExactlyOnceWith(3);
  vi.stubGlobal("navigator", {});
  cancel.focus();
  actions();
  expect(props.onPick).toHaveBeenCalledOnce();
  expect(props.onMark).toHaveBeenCalledOnce();
  frame.focus();
  actions();
  expect(props.onPick).toHaveBeenCalledTimes(2);
  expect(props.onMark).toHaveBeenCalledTimes(2);
});

test("a second PDF load report cannot widen the range of accepted pages", async () => {
  vi.stubGlobal("fetch", async () => new Response(new ArrayBuffer(4)));
  const { props, send, post, frame } = mount();
  frame.focus();
  send({ type: "recense:pdf-ready" });
  await waitFor(() => expect(post).toHaveBeenCalledOnce());
  send({ type: "recense:pdf-loaded", pages: 1 });
  send({ type: "recense:pdf-loaded", pages: 3 });
  send({ type: "recense:pdf-mark", page: 3 });
  expect(props.onLoaded).toHaveBeenCalledExactlyOnceWith(1);
  expect(props.onMark).not.toHaveBeenCalled();
  expect(screen.getByRole("alert")).toBeTruthy();
});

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
