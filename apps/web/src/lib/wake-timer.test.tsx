import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useWakeTimer } from "./wake-timer.ts";

const start = new Date("2026-11-04T12:00:00.000Z");
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(start);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function Probe({
  times,
  onWake,
  source,
}: {
  times: (string | null)[];
  onWake: (passed: string[]) => void;
  source?: "review" | "query";
}) {
  useWakeTimer(times, onWake, source);
  return null;
}
const after = (seconds: number) => new Date(start.getTime() + seconds * 1000).toISOString();

test("a query deadline already past at commit wakes once, even if a cached page returns", () => {
  const onWake = vi.fn();
  const probe = (...times: string[]) => <Probe times={times} onWake={onWake} source="query" />;
  const view = render(probe(after(-2)));
  expect(onWake.mock.calls).toEqual([[[after(-2)]]]);
  view.rerender(probe(after(-2)));
  view.rerender(probe(after(1)));
  view.rerender(probe(after(-2), after(1)));
  act(() => void vi.advanceTimersByTime(2_000));
  view.rerender(probe(after(1)));
  expect(onWake.mock.calls).toEqual([[[after(-2)]], [[after(1)]]]);
  expect(vi.getTimerCount()).toBe(0);
});

test("mounted timers share one pair of resume listeners until the last timer unmounts", () => {
  using addPage = vi.spyOn(window, "addEventListener");
  using addVisibility = vi.spyOn(document, "addEventListener");
  using removePage = vi.spyOn(window, "removeEventListener");
  using removeVisibility = vi.spyOn(document, "removeEventListener");
  const a = vi.fn();
  const b = vi.fn();
  const first = render(<Probe times={[after(1)]} onWake={a} />);
  const second = render(<Probe times={[after(2)]} onWake={b} />);
  const pages = addPage.mock.calls.filter(([name]) => name === "pageshow");
  const visibility = addVisibility.mock.calls.filter(([name]) => name === "visibilitychange");
  expect(pages).toHaveLength(1);
  expect(visibility).toHaveLength(1);
  vi.setSystemTime(after(3));
  act(() => window.dispatchEvent(new Event("pageshow")));
  expect(a).toHaveBeenCalledExactlyOnceWith([after(1)]);
  expect(b).toHaveBeenCalledExactlyOnceWith([after(2)]);
  first.unmount();
  expect(removePage.mock.calls).not.toContainEqual(pages[0]);
  expect(removeVisibility.mock.calls).not.toContainEqual(visibility[0]);
  second.unmount();
  expect(removePage.mock.calls.filter(([name]) => name === "pageshow")).toEqual(pages);
  expect(removeVisibility.mock.calls.filter(([name]) => name === "visibilitychange")).toEqual(visibility);
});

test("calls back once when the earliest future wake time passes, then waits for the next", () => {
  const onWake = vi.fn();
  render(<Probe times={[null, after(120), after(60)]} onWake={onWake} />);
  act(() => void vi.advanceTimersByTime(59_000));
  expect(onWake).not.toHaveBeenCalled();
  act(() => void vi.advanceTimersByTime(2_000));
  expect(onWake).toHaveBeenCalledOnce();
  expect(onWake).toHaveBeenLastCalledWith([after(60)]);
  act(() => void vi.advanceTimersByTime(60_000));
  expect(onWake).toHaveBeenCalledTimes(2);
  expect(onWake).toHaveBeenLastCalledWith([after(120), after(60)]);
  act(() => void vi.advanceTimersByTime(600_000));
  expect(onWake).toHaveBeenCalledTimes(2);
});

test("schedules nothing for null or long past times", () => {
  const onWake = vi.fn();
  render(<Probe times={[null, after(-3600)]} onWake={onWake} />);
  act(() => void vi.advanceTimersByTime(24 * 3600_000));
  expect(onWake).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

test.each(["pageshow", "visibilitychange"])("a resume via %s catches missed times once and re-arms", (event) => {
  const onWake = vi.fn();
  render(<Probe times={[after(-10), after(1), after(2), after(10)]} onWake={onWake} />);
  const visibility = vi.spyOn(document, "visibilityState", "get");
  try {
    visibility.mockReturnValue("hidden");
    vi.setSystemTime(after(5));
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(onWake).not.toHaveBeenCalled();
    visibility.mockReturnValue("visible");
    act(() => (event === "pageshow" ? window : document).dispatchEvent(new Event(event)));
    act(() => window.dispatchEvent(new Event("pageshow")));
    expect(onWake.mock.calls).toEqual([[[after(1), after(2)]]]);
    act(() => void vi.advanceTimersByTime(6000));
    expect(onWake).toHaveBeenCalledTimes(2);
    expect(onWake.mock.lastCall?.[0]).toContain(after(10));
  } finally {
    visibility.mockRestore();
  }
});

test("a changed list re-arms the timer, and unmounting clears it", () => {
  const onWake = vi.fn();
  const view = render(<Probe times={[after(600)]} onWake={onWake} />);
  view.rerender(<Probe times={[after(30)]} onWake={onWake} />);
  act(() => void vi.advanceTimersByTime(31_000));
  expect(onWake).toHaveBeenCalledOnce();
  view.rerender(<Probe times={[after(900)]} onWake={onWake} />);
  view.unmount();
  expect(vi.getTimerCount()).toBe(0);
});

test("a wake time beyond the longest timer delay is reached in steps", () => {
  const onWake = vi.fn();
  const far = new Date(start.getTime() + 40 * 24 * 3600_000).toISOString();
  render(<Probe times={[far]} onWake={onWake} />);
  act(() => void vi.advanceTimersByTime(30 * 24 * 3600_000));
  expect(onWake).not.toHaveBeenCalled();
  act(() => void vi.advanceTimersByTime(10 * 24 * 3600_000 + 1_000));
  expect(onWake).toHaveBeenCalledOnce();
});
