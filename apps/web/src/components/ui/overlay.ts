import type { KeyboardEvent } from "react";

export const overlayClass = "fixed inset-0 z-(--z-sheet) animate-[em-fade_var(--dur-2)_var(--ease-out)] bg-overlay";

export function activeSheet() {
  return document.querySelector<HTMLElement>('[data-recense-sheet][data-state="open"]:not([aria-hidden="true"])');
}

export function inToast(target: EventTarget | null) {
  return target instanceof Element && !!target.closest("[data-recense-toast]");
}

function tabEdge(root: HTMLElement, last: boolean) {
  const controls = [...root.querySelectorAll<HTMLElement>("*")];
  if (last) controls.reverse();
  return controls.find(
    (control) =>
      control.tabIndex >= 0 &&
      !control.matches(":disabled, input[type=hidden]") &&
      !control.closest("[hidden], [inert]") &&
      (control.checkVisibility?.({ checkVisibilityCSS: true }) ??
        (control.getClientRects().length > 0 && getComputedStyle(control).visibility !== "hidden")),
  );
}

// Extend only the two ends of the sheet's normal Tab loop while a toast is visible.
export function tabBetweenSheetAndToast(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== "Tab" || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
  const toast = document.querySelector<HTMLElement>("[data-recense-toast] > div");
  if (!toast) return;
  const sheet = activeSheet();
  if (!sheet) return;
  const [from, to] = toast.contains(event.target as Node) ? [toast, sheet] : [sheet, toast];
  if (event.target !== tabEdge(from, !event.shiftKey)) return;
  const destination = tabEdge(to, event.shiftKey);
  if (!destination) return;
  event.preventDefault();
  destination.focus();
}

// Radix can dispatch pointerDownOutside on click, after the toast has unmounted.
const toastPresses = new WeakSet<Event>();

export function recordToastPress(event: PointerEvent) {
  toastPresses.add(event);
}

export function isToastInteraction(event: CustomEvent<{ originalEvent: Event }>) {
  return toastPresses.has(event.detail.originalEvent) || inToast(event.target);
}
