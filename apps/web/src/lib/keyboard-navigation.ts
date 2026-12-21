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

function clearNavigation() {
  window.clearTimeout(navigation);
  navigation = undefined;
}

document.addEventListener(
  "keydown",
  (event) => {
    clearNavigation();
    if (navigationKeys.has(event.key)) navigation = window.setTimeout(clearNavigation, 0);
  },
  true,
);
document.addEventListener("keyup", clearNavigation, true);
document.addEventListener("pointerdown", clearNavigation, true);
window.addEventListener("blur", clearNavigation);

export function isKeyboardNavigation() {
  return navigation !== undefined;
}
