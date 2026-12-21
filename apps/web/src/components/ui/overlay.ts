export const overlayClass = "fixed inset-0 z-(--z-sheet) animate-[em-fade_var(--dur-2)_var(--ease-out)] bg-overlay";

// Radix can dispatch pointerDownOutside on click, after the toast has unmounted.
const toastPresses = new WeakSet<Event>();

export function recordToastPress(event: PointerEvent) {
  toastPresses.add(event);
}

export function isToastInteraction(event: CustomEvent<{ originalEvent: Event }>) {
  return (
    toastPresses.has(event.detail.originalEvent) ||
    (event.target instanceof Element && event.target.closest("[data-recense-toast]") !== null)
  );
}
