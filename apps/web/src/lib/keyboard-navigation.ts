import { isReadingFocusMove } from "./reading-focus.ts";

// A focus ring can outlast the key that moved focus. Only pass focus to tooltips
// during the navigation itself, including the browser's default Tab action.
const navigationKeys = new Set([
  "Tab",
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);
let navigation: number | undefined;
let pendingTab: { target: EventTarget; open: () => void } | undefined;
let focusOrigin: "frame" | "pointer" | undefined;
let focusFromFrame = false;

function isAppFrame(target: EventTarget | null) {
  return target instanceof HTMLIFrameElement && target.ownerDocument === document;
}

function clearNavigation() {
  window.clearTimeout(navigation);
  navigation = undefined;
  pendingTab = undefined;
}

document.addEventListener(
  "keydown",
  (event) => {
    clearNavigation();
    if (navigationKeys.has(event.key)) navigation = window.setTimeout(clearNavigation, 0);
  },
  true,
);
document.addEventListener(
  "keyup",
  (event) => {
    const pending = pendingTab;
    clearNavigation();
    if (event.key === "Tab" && pending && pending.target === event.target && pending.target === document.activeElement)
      pending.open();
  },
  true,
);
document.addEventListener(
  "focusout",
  (event) => {
    pendingTab = undefined;
    // A pointer press on the destination precedes the frame's focusout.
    if (focusOrigin !== "pointer") focusOrigin = isAppFrame(event.target) ? "frame" : undefined;
  },
  true,
);
document.addEventListener(
  "focusin",
  (event) => {
    // Consume the origin on the first focus, even if it has no tooltip.
    focusFromFrame =
      focusOrigin !== "pointer" && (event.relatedTarget ? isAppFrame(event.relatedTarget) : focusOrigin === "frame");
    focusOrigin = undefined;
  },
  true,
);
document.addEventListener(
  "pointerdown",
  () => {
    clearNavigation();
    focusOrigin = "pointer";
  },
  true,
);
window.addEventListener("blur", () => {
  clearNavigation();
  // Focus can pass straight into the child document without an event on its iframe.
  if (isAppFrame(document.activeElement)) focusOrigin = "frame";
});

export function onKeyboardFocus(event: FocusEvent, open: () => void) {
  if (!(event.target instanceof Element) || isReadingFocusMove(event.target)) return;
  if (navigation !== undefined) open();
  // Tab out of a sandboxed frame has no keydown here and can hide relatedTarget.
  // Only its keyup on the same control confirms that this was keyboard navigation.
  else if (focusFromFrame) pendingTab = { target: event.target, open };
}
