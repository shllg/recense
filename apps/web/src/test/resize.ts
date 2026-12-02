import { vi } from "vitest";

/** Deliver a resize only to the observers currently watching its target. */
export function stubResizeObserver(onDisconnect?: () => void) {
  const observers = new Set<Observer>();
  class Observer implements ResizeObserver {
    readonly targets = new Set<Element>();
    readonly callback: ResizeObserverCallback;
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback;
    }
    observe(target: Element) {
      this.targets.add(target);
      observers.add(this);
    }
    unobserve(target: Element) {
      this.targets.delete(target);
    }
    disconnect() {
      this.targets.clear();
      observers.delete(this);
      onDisconnect?.();
    }
  }
  vi.stubGlobal("ResizeObserver", Observer);
  return (target: Element, contentRect: DOMRectReadOnly) => {
    const entry = { target, contentRect } as ResizeObserverEntry;
    for (const observer of observers) {
      if (observer.targets.has(target)) observer.callback([entry], observer);
    }
  };
}
