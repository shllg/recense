import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { type FrameMessageHandlers, useFrameMessages } from "./use-frame-messages.ts";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function makeHandlers() {
  return {
    ready: vi.fn(),
    away: vi.fn(),
    navigate: vi.fn(),
    jumped: vi.fn(),
    issue: vi.fn(),
    position: vi.fn(),
    diagrams: vi.fn(),
    pdfEmbeds: vi.fn(),
    image: vi.fn(),
    threadClick: vi.fn(),
    threadRect: vi.fn(),
    deselect: vi.fn(),
    unpick: vi.fn(),
    comment: vi.fn(),
    ambiguous: vi.fn(),
    span: vi.fn(),
  } satisfies FrameMessageHandlers;
}

function mount() {
  const frame = { current: document.createElement("iframe") };
  Object.defineProperty(frame.current, "contentWindow", { value: {} });
  const trust = { gone: { current: false }, readyNow: { current: false } };
  const handlers = makeHandlers();
  const { rerender, unmount } = renderHook((next) => useFrameMessages(frame, trust, next), { initialProps: handlers });
  const send = (data: unknown, source = frame.current.contentWindow) =>
    window.dispatchEvent(new MessageEvent("message", { data, source }));
  return { trust, handlers, send, rerender, unmount };
}

const ready = { type: "recense:ready" };
const navigate = { type: "recense:navigate", path: "guide.html", fragment: "overview" };
const deselect = { type: "recense:deselect" };

test("drops a message from another window", () => {
  const { send, handlers } = mount();
  send(ready, window);
  for (const handler of Object.values(handlers)) expect(handler).not.toHaveBeenCalled();
});

test("drops unknown message types and extra fields", () => {
  const { send, handlers } = mount();
  send({ type: "recense:unknown" });
  send({ ...ready, extra: true });
  for (const handler of Object.values(handlers)) expect(handler).not.toHaveBeenCalled();
});

test("accepts navigation before ready and waits for ready before dispatching deselect", () => {
  const { send, handlers, trust } = mount();
  send(navigate);
  send(deselect);
  expect(handlers.navigate).toHaveBeenCalledExactlyOnceWith(navigate);
  expect(handlers.deselect).not.toHaveBeenCalled();
  trust.readyNow.current = true;
  send(deselect);
  expect(handlers.deselect).toHaveBeenCalledOnce();
});

test("dispatches ready or away according to the current ready ref", () => {
  const { send, handlers, trust } = mount();
  send(ready);
  expect(handlers.ready).toHaveBeenCalledOnce();
  expect(handlers.away).not.toHaveBeenCalled();
  trust.readyNow.current = true;
  send(ready);
  expect(handlers.ready).toHaveBeenCalledOnce();
  expect(handlers.away).toHaveBeenCalledOnce();
});

test("drops all messages once the frame has navigated away", () => {
  const { send, handlers, trust } = mount();
  trust.gone.current = true;
  send(ready);
  send(navigate);
  trust.readyNow.current = true;
  send(ready);
  send(deselect);
  for (const handler of Object.values(handlers)) expect(handler).not.toHaveBeenCalled();
});

test("dispatches anchors and picks with their span kind and full message", () => {
  const { send, handlers, trust } = mount();
  trust.readyNow.current = true;
  const anchor = { type: "recense:anchor", quote: "Sample passage", prefix: "", suffix: "" };
  const pick = { ...anchor, type: "recense:pick" };
  send(anchor);
  send(pick);
  expect(handlers.span.mock.calls).toEqual([
    ["selection", anchor],
    ["pick", pick],
  ]);
});

test("uses the latest handlers with one listener until unmount", () => {
  const added = vi.spyOn(window, "addEventListener");
  const { send, handlers, rerender, unmount } = mount();
  send(navigate);
  const next = makeHandlers();
  rerender(next);
  send(navigate);
  expect(handlers.navigate).toHaveBeenCalledExactlyOnceWith(navigate);
  expect(next.navigate).toHaveBeenCalledExactlyOnceWith(navigate);
  expect(added.mock.calls.filter(([type]) => type === "message")).toHaveLength(1);
  unmount();
  send(navigate);
  expect(next.navigate).toHaveBeenCalledOnce();
});
