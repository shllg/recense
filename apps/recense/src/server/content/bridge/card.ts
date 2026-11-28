import {
  CARD_CLOSE_DELAY,
  CARD_OPEN_DELAY,
  cardPosition,
  hoverPointer,
} from "../../../../../../packages/core/src/hover-card.ts";
import {
  body,
  bounds,
  createElement,
  documentValue,
  dom,
  elementCall,
  listen,
  nodeValue,
  read,
  styleCall,
  styleOf,
  write,
} from "./dom.ts";
import { glossary, termMarks } from "./glossary.ts";
import { schedulePosition, scroll } from "./position.ts";

// The card: text only, in a closed shadow root on a host the doc's markup cannot reach.
export let card:
  | { host: HTMLElement; dialog: HTMLElement; term: HTMLElement; definition: HTMLElement; control: HTMLElement }
  | undefined;
let openTerm: { mark: Node; index: number } | undefined;
let hoverTimer: number | undefined, leaveTimer: number | undefined;
let pointerTarget: EventTarget | null = null,
  restoringFocus = false;
const markFor = (node: EventTarget | null) => {
  for (let current = node as Node | null; current; current = nodeValue("parentNode", current))
    if (termMarks.has(current)) return current;
  return null;
};
const isNode = (value: unknown): value is Node => value instanceof window.Node;
const insideCard = (target: EventTarget | null) =>
  !!card &&
  isNode(target) &&
  (target === card.host ||
    dom(window.Node.prototype, "contains", card.host, target) ||
    dom(window.Node.prototype, "contains", card.dialog, target));
const insideOpen = (target: EventTarget | null) =>
  !!openTerm && isNode(target) && (dom(window.Node.prototype, "contains", openTerm.mark, target) || insideCard(target));
const activeElement = () => documentValue("activeElement");
const focusedOpen = (target: EventTarget | null = activeElement()) => insideOpen(target);
const cardFocused = () => !!card && activeElement() === card.host;
const hoveredOpen = () =>
  !!pointerTarget && nodeValue("isConnected", pointerTarget as Node) && insideOpen(pointerTarget);
const clearOpenTimer = () => {
  window.clearTimeout(hoverTimer);
  hoverTimer = undefined;
};
const clearCloseTimer = () => {
  window.clearTimeout(leaveTimer);
  leaveTimer = undefined;
};
const focusElement = (element: Node, options?: FocusOptions) =>
  dom(window.HTMLElement.prototype, "focus", element as HTMLElement, options);
const eventTarget = (event: Event) => read(window.Event.prototype, "target", event);
const pointerKind = (event: PointerEvent) => hoverPointer(event.pointerType);
function ensureCard() {
  if (card) return card;
  const host = createElement("recense-term-card");
  const hostStyle = styleOf(host);
  for (const [name, value] of [
    ["position", "fixed"],
    ["left", "0"],
    ["top", "0"],
    ["width", "0"],
    ["height", "0"],
    ["margin", "0"],
    ["padding", "0"],
    ["border", "0"],
    ["display", "none"],
    ["z-index", "2147483647"],
  ] as const)
    styleCall("setProperty", hostStyle, name, value, "important");
  const shadow = elementCall("attachShadow", host, { mode: "closed" });
  // The theme's variables where the frame defines them, the frame's own colour scheme otherwise.
  const css =
    ".card{position:fixed;left:0;top:0;box-sizing:border-box;width:min(20rem,calc(100vw - 16px));" +
    "max-height:calc(100vh - 16px);overflow:auto;margin:0;padding:12px;background:var(--bg-raised,Canvas);" +
    "color:var(--fg-1,CanvasText);border:1px solid var(--border-1,GrayText);border-radius:8px;" +
    "box-shadow:0 4px 16px rgba(0,0,0,.25);font:400 14px/1.5 var(--font-sans,system-ui,sans-serif);" +
    "text-align:start;text-transform:none;letter-spacing:normal;text-indent:0;white-space:normal;overflow-wrap:anywhere}" +
    "p{margin:6px 0}strong{font-weight:600}" +
    "button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;text-decoration:underline;cursor:pointer}" +
    "button:focus-visible{outline:2px solid currentColor;outline-offset:2px}";
  try {
    const sheet = new CSSStyleSheet();
    dom(window.CSSStyleSheet.prototype, "replaceSync", sheet, css);
    write(window.ShadowRoot.prototype, "adoptedStyleSheets", shadow, [sheet]);
  } catch {
    /* The card stays usable, only plain, without constructed stylesheet support. */
  }
  const dialog = createElement("div");
  elementCall("setAttribute", dialog, "class", "card");
  elementCall("setAttribute", dialog, "role", "dialog");
  elementCall("setAttribute", dialog, "aria-labelledby", "term");
  const term = createElement("strong");
  elementCall("setAttribute", term, "id", "term");
  const definition = createElement("p");
  const control = createElement("button");
  elementCall("setAttribute", control, "type", "button");
  write(window.Element.prototype, "textContent", control, "Glossary");
  for (const element of [term, definition, control]) elementCall("setAttribute", element, "dir", "auto");
  for (const element of [term, definition, control]) dom(window.Node.prototype, "appendChild", dialog, element);
  dom(window.Node.prototype, "appendChild", shadow, dialog);
  dom(window.Node.prototype, "appendChild", body(), host);
  listen(control, "click", () => {
    const entry = openTerm && glossary[openTerm.index];
    if (!entry) return;
    if (nodeValue("isConnected", entry.dt)) {
      scroll(entry.dt);
      schedulePosition();
    }
    closeCard();
  });
  card = { host, dialog, term, definition, control };
  return card;
}
function positionCard() {
  if (!openTerm || !card) return;
  const anchor = bounds(openTerm.mark);
  const size = bounds(card.dialog);
  const { left, top } = cardPosition(anchor, size, window.innerWidth, window.innerHeight);
  const style = styleOf(card.dialog);
  styleCall("setProperty", style, "left", `${left}px`);
  styleCall("setProperty", style, "top", `${top}px`);
}
function showCard(mark: Node, focus = false) {
  const index = termMarks.get(mark);
  if (index === undefined) return;
  const entry = glossary[index];
  if (!entry || !nodeValue("isConnected", mark)) return;
  clearOpenTimer();
  clearCloseTimer();
  if (openTerm && openTerm.mark !== mark) elementCall("setAttribute", openTerm.mark, "aria-expanded", "false");
  const view = ensureCard();
  write(window.Element.prototype, "textContent", view.term, entry.term);
  write(window.Element.prototype, "textContent", view.definition, entry.definition);
  openTerm = { mark, index };
  elementCall("setAttribute", mark, "aria-expanded", "true");
  styleCall("setProperty", styleOf(view.host), "display", "block", "important");
  positionCard();
  if (focus) focusElement(view.control);
}
function closeCard(restore = false) {
  clearOpenTimer();
  clearCloseTimer();
  const current = openTerm;
  openTerm = undefined;
  if (!current || !card) return;
  elementCall("setAttribute", current.mark, "aria-expanded", "false");
  styleCall("setProperty", styleOf(card.host), "display", "none", "important");
  if (restore && nodeValue("isConnected", current.mark)) {
    restoringFocus = true;
    try {
      focusElement(current.mark);
    } finally {
      restoringFocus = false;
    }
  }
}
function delayOpen(mark: Node) {
  clearOpenTimer();
  if (openTerm && openTerm.mark === mark) return;
  hoverTimer = window.setTimeout(() => {
    hoverTimer = undefined;
    showCard(mark);
  }, CARD_OPEN_DELAY);
}
// Behaviour matches apps/web/src/components/reading/GlossaryTerms.tsx.
export function startGlossary() {
  listen(
    document,
    "pointerover",
    (event) => {
      if (!pointerKind(event)) return;
      const target = eventTarget(event);
      pointerTarget = target;
      if (insideCard(target)) {
        clearCloseTimer();
        return;
      }
      const mark = markFor(target);
      if (!mark) return;
      if (openTerm && openTerm.mark === mark) clearCloseTimer();
      if (!(isNode(event.relatedTarget) && dom(window.Node.prototype, "contains", mark, event.relatedTarget)))
        delayOpen(mark);
    },
    true,
  );
  listen(
    document,
    "pointerout",
    (event) => {
      if (!pointerKind(event)) return;
      const target = eventTarget(event);
      if (event.relatedTarget === null) pointerTarget = null;
      if (!markFor(target) && !insideCard(target)) return;
      clearOpenTimer();
      if (insideOpen(event.relatedTarget)) {
        clearCloseTimer();
        return;
      }
      if (insideOpen(target) && !focusedOpen()) {
        clearCloseTimer();
        leaveTimer = window.setTimeout(() => {
          leaveTimer = undefined;
          if (!hoveredOpen() && !focusedOpen()) closeCard();
        }, CARD_CLOSE_DELAY);
      }
    },
    true,
  );
  listen(
    document,
    "focusin",
    (event) => {
      if (restoringFocus) return;
      const target = eventTarget(event);
      if (focusedOpen(target)) clearCloseTimer();
      const mark = markFor(target);
      if (mark) delayOpen(mark);
    },
    true,
  );
  listen(
    document,
    "focusout",
    (event) => {
      clearOpenTimer();
      if (insideOpen(eventTarget(event)) && !focusedOpen(event.relatedTarget) && !hoveredOpen()) closeCard();
    },
    true,
  );
  listen(document, "click", (event) => {
    if (event.defaultPrevented) return;
    const mark = markFor(eventTarget(event));
    if (!mark) return;
    const selection = dom(window.Document.prototype, "getSelection", document);
    if (!selection || read(window.Selection.prototype, "isCollapsed", selection)) showCard(mark);
  });
  listen(document, "keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const target = eventTarget(event);
    if (!termMarks.has(target as Node)) return;
    dom(window.Event.prototype, "preventDefault", event);
    showCard(target as Node, true);
  });
  listen(
    document,
    "keydown",
    (event) => {
      if (event.key !== "Escape" || !openTerm) return;
      const inCard = cardFocused();
      if (focusedOpen()) {
        dom(window.Event.prototype, "preventDefault", event);
        dom(window.Event.prototype, "stopPropagation", event);
      }
      closeCard(inCard);
    },
    true,
  );
  listen(
    document,
    "pointerdown",
    (event) => {
      if (openTerm && !insideOpen(eventTarget(event))) closeCard();
    },
    true,
  );
  listen(window, "resize", positionCard, { passive: true });
  listen(window, "scroll", positionCard, { capture: true, passive: true });
}
