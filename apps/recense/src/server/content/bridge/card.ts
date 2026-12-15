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
  createText,
  documentValue,
  dom,
  elementCall,
  listen,
  nodeValue,
  post,
  read,
  styleCall,
  styleOf,
  write,
} from "./dom.ts";
import { glossary, termMarks } from "./glossary.ts";
import { issueFor, repoHost } from "./issues.ts";
import { schedulePosition, scroll } from "./position.ts";

// The card: text only, in a closed shadow root on a host the doc's markup cannot reach.
export let card:
  | {
      host: HTMLElement;
      dialog: HTMLElement;
      term: HTMLElement;
      state: Text;
      definition: HTMLElement;
      control: HTMLElement;
    }
  | undefined;
let openMark: Node | undefined;
let pendingOpen: { mark: Node; timer: number } | undefined;
let leaveTimer: number | undefined;
let pointerTarget: EventTarget | null = null,
  restoringFocus = false;
const markFor = (node: EventTarget | null) => {
  for (let current = node as Node | null; current; current = nodeValue("parentNode", current))
    if (termMarks.has(current) || issueFor(current)) return current;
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
  !!openMark && isNode(target) && (dom(window.Node.prototype, "contains", openMark, target) || insideCard(target));
const activeElement = () => documentValue("activeElement");
const focusedOpen = (target: EventTarget | null = activeElement()) => insideOpen(target);
const cardFocused = () => !!card && activeElement() === card.host;
const hoveredOpen = () =>
  !!pointerTarget && nodeValue("isConnected", pointerTarget as Node) && insideOpen(pointerTarget);
const clearOpenTimer = (mark?: Node | null) => {
  if (!pendingOpen || (mark !== undefined && pendingOpen.mark !== mark)) return;
  window.clearTimeout(pendingOpen.timer);
  pendingOpen = undefined;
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
  const term = createElement("strong");
  elementCall("setAttribute", term, "id", "term");
  const state = createText("");
  const definition = createElement("p");
  elementCall("setAttribute", definition, "id", "title");
  const control = createElement("button");
  elementCall("setAttribute", control, "type", "button");
  for (const element of [term, definition, control]) elementCall("setAttribute", element, "dir", "auto");
  for (const element of [term, state, definition, control]) dom(window.Node.prototype, "appendChild", dialog, element);
  dom(window.Node.prototype, "appendChild", shadow, dialog);
  dom(window.Node.prototype, "appendChild", body(), host);
  listen(control, "click", () => {
    if (!openMark) return;
    const issue = issueFor(openMark);
    if (issue) post({ type: "recense:issue", number: issue.number });
    else {
      const term = glossaryFor(openMark);
      if (term && nodeValue("isConnected", term.dt)) {
        scroll(term.dt);
        schedulePosition();
      }
    }
    closeCard();
  });
  card = { host, dialog, term, state, definition, control };
  return card;
}
function positionCard() {
  if (!openMark || !card) return;
  const anchor = bounds(openMark);
  const size = bounds(card.dialog);
  const { left, top } = cardPosition(anchor, size, window.innerWidth, window.innerHeight);
  const style = styleOf(card.dialog);
  styleCall("setProperty", style, "left", `${left}px`);
  styleCall("setProperty", style, "top", `${top}px`);
}
function glossaryFor(mark: Node) {
  const index = termMarks.get(mark);
  return index === undefined ? undefined : glossary[index];
}
const stateWords = { open: "Open", closed: "Closed", merged: "Merged" };
export function showCard(mark: Node, focus = false) {
  const issue = issueFor(mark);
  const term = glossaryFor(mark);
  if ((!issue && !term) || !nodeValue("isConnected", mark)) return;
  clearOpenTimer();
  clearCloseTimer();
  if (openMark && openMark !== mark) elementCall("setAttribute", openMark, "aria-expanded", "false");
  const view = ensureCard();
  elementCall("setAttribute", view.dialog, "aria-labelledby", issue ? "term title" : "term");
  if (issue) {
    write(window.Element.prototype, "textContent", view.term, `#${issue.number}`);
    write(window.CharacterData.prototype, "textContent", view.state, ` ${stateWords[issue.state]}`);
    write(window.Element.prototype, "textContent", view.definition, issue.title);
    write(window.Element.prototype, "textContent", view.control, `View on ${repoHost}`);
  } else if (term) {
    write(window.Element.prototype, "textContent", view.term, term.term);
    write(window.CharacterData.prototype, "textContent", view.state, "");
    write(window.Element.prototype, "textContent", view.definition, term.definition);
    write(window.Element.prototype, "textContent", view.control, "Glossary");
  }
  openMark = mark;
  elementCall("setAttribute", mark, "aria-expanded", "true");
  styleCall("setProperty", styleOf(view.host), "display", "block", "important");
  positionCard();
  if (focus) focusElement(view.control);
}
export function closeCardFor(mark: Node) {
  clearOpenTimer(mark);
  if (openMark === mark) closeCard();
}
function closeCard(restore = false) {
  // delayOpen can be waiting on a different mark while this one closes.
  clearCloseTimer();
  const current = openMark;
  openMark = undefined;
  if (!current || !card) return;
  elementCall("setAttribute", current, "aria-expanded", "false");
  styleCall("setProperty", styleOf(card.host), "display", "none", "important");
  if (restore && nodeValue("isConnected", current)) {
    restoringFocus = true;
    try {
      focusElement(current);
    } finally {
      restoringFocus = false;
    }
  }
}
function delayOpen(mark: Node) {
  clearOpenTimer();
  if (openMark === mark) return;
  const timer = window.setTimeout(() => {
    pendingOpen = undefined;
    showCard(mark);
  }, CARD_OPEN_DELAY);
  pendingOpen = { mark, timer };
}
// Behaviour matches apps/web/src/components/reading/GlossaryTerms.tsx.
let listening = false;
export function startCards() {
  if (listening) return;
  listening = true;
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
      if (openMark === mark) clearCloseTimer();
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
      const mark = markFor(target);
      if (!mark && !insideCard(target)) return;
      clearOpenTimer(mark);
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
      const target = eventTarget(event);
      clearOpenTimer(markFor(target));
      if (insideOpen(target) && !focusedOpen(event.relatedTarget) && !hoveredOpen()) closeCard();
    },
    true,
  );
  listen(document, "click", (event) => {
    if (event.defaultPrevented) return;
    const mark = markFor(eventTarget(event));
    if (!mark || !termMarks.has(mark)) return;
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
      if (event.key !== "Escape" || !openMark) return;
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
      if (openMark && !insideOpen(eventTarget(event))) closeCard();
    },
    true,
  );
  listen(window, "resize", positionCard, { passive: true });
  listen(window, "scroll", positionCard, { capture: true, passive: true });
}
