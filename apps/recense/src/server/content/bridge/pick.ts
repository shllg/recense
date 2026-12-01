import { card } from "./card.ts";
import { diagrams } from "./diagram-source.ts";
import {
  body,
  createRange,
  descriptor,
  documentValue,
  dom,
  elementCall,
  elementValue,
  htmlElement,
  listen,
  localName,
  nodeType,
  post,
  rangeCall,
  read,
  requestAnimationFrame,
  shown,
  textData,
  write,
} from "./dom.ts";
import { termMarks } from "./glossary.ts";
import { nodes } from "./headings.ts";
import { capture, clearSelection, hasSelection, proposeQuote } from "./selection.ts";

const paragraphs = "p,li,dd,dt,blockquote,pre,figcaption,td,th";
const headings = "h1,h2,h3,h4,h5,h6";
const editable = "input,select,textarea,[contenteditable]:not([contenteditable=false])";
const interactive = [
  "a,area,button,summary,label,img,iframe,audio[controls],video[controls]",
  editable,
  "[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=menuitem]",
  "[role=menuitemradio],[role=menuitemcheckbox],[role=slider],[role=spinbutton],[role=textbox],[role=combobox]",
].join(",");
type Key = { key: string; mod: boolean; altKey: boolean; shiftKey: boolean | null };
let enabled = false;
let key: Key | null = null;
let candidates: HTMLElement[] = [];
const authorTabIndex = new Map<HTMLElement, string>();
let stop: HTMLElement | undefined;
let lastPick: HTMLElement | undefined;
let picked: { element: HTMLElement; ambiguous: boolean } | undefined;
let pointerFocus = false;
let styled = false;
let syncPending = false;

function validKey(value: unknown): value is Key {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const fields = value as Record<string, unknown>;
  return (
    Object.keys(fields).length === 4 &&
    typeof fields.key === "string" &&
    fields.key.length === 1 &&
    /^[!-~]$/.test(fields.key) &&
    fields.key === fields.key.toLowerCase() &&
    typeof fields.mod === "boolean" &&
    typeof fields.altKey === "boolean" &&
    (typeof fields.shiftKey === "boolean" ||
      (fields.shiftKey === null && !/[a-z]/.test(fields.key) && !fields.mod && !fields.altKey))
  );
}

function collectCandidates() {
  // Reverse document order lets one descendant rule out its ancestors, even with text between them.
  const found: HTMLElement[] = [];
  for (const element of Array.from(elementCall("querySelectorAll", body(), paragraphs)).reverse()) {
    if (!htmlElement(element) || elementCall("closest", element, `${interactive},${headings}`)) continue;
    if (found.length && dom(window.Node.prototype, "contains", element, found[found.length - 1] as HTMLElement))
      continue;
    for (const node of nodes(element)) {
      if (nodeType(node) === 3 && /[^\p{White_Space}\uFEFF]/u.test(textData(node))) {
        found.push(element as HTMLElement);
        break;
      }
    }
  }
  return found.reverse();
}

function setStop(next?: HTMLElement) {
  if (stop === next) return;
  if (stop) elementCall("removeAttribute", stop, "tabindex");
  stop = next;
  if (stop) elementCall("setAttribute", stop, "tabindex", "0");
}

export function clearPick(notify = false) {
  if (!picked) return;
  elementCall("removeAttribute", picked.element, "data-recense-picked");
  if (notify) post({ type: picked.ambiguous ? "recense:deselect" : "recense:unpick" });
  picked = undefined;
}

export function captureSelection(event?: Event) {
  if (hasSelection()) clearPick(true);
  // A compatibility mouseup or keyup after a pick has no selection to withdraw.
  else if (picked) return;
  return capture(event);
}

function stylePicks() {
  if (styled || typeof CSSStyleSheet === "undefined" || !descriptor(window.Document.prototype, "adoptedStyleSheets"))
    return;
  try {
    const sheet = new CSSStyleSheet();
    dom(
      window.CSSStyleSheet.prototype,
      "replaceSync",
      sheet,
      "@layer recense{[data-recense-picked]{background-color:color-mix(in srgb, currentColor 5%, transparent)!important}" +
        "[data-recense-picked]:focus-visible{outline:2px solid currentColor!important;outline-offset:2px}}",
    );
    write(window.Document.prototype, "adoptedStyleSheets", document, [...documentValue("adoptedStyleSheets"), sheet]);
    styled = true;
  } catch {
    /* The bar still identifies the pick without constructed stylesheets. */
  }
}

function visible(element: HTMLElement) {
  return !elementCall("closest", element, "[hidden],[inert],details:not([open])") && shown(element);
}
export function syncStop() {
  if (!enabled) return;
  if (picked && !visible(picked.element)) clearPick(true);
  setStop(lastPick && visible(lastPick) ? lastPick : candidates.find(visible));
}

function scheduleSyncStop() {
  if (!enabled || syncPending) return;
  syncPending = true;
  requestAnimationFrame.call(window, () => {
    syncPending = false;
    syncStop();
  });
}

export function commenting(data: Record<string, unknown>) {
  if (Object.keys(data).length !== 3 || typeof data.enabled !== "boolean" || (data.key !== null && !validKey(data.key)))
    return;
  key = data.key;
  if (enabled === data.enabled) return;
  enabled = data.enabled;
  if (!enabled) {
    clearPick();
    setStop();
    for (const [element, value] of authorTabIndex) elementCall("setAttribute", element, "tabindex", value);
    authorTabIndex.clear();
    return;
  }
  for (const marked of dom(window.Document.prototype, "querySelectorAll", document, "[data-recense-picked]"))
    elementCall("removeAttribute", marked, "data-recense-picked");
  candidates = collectCandidates();
  for (const element of candidates) {
    const value = elementCall("getAttribute", element, "tabindex");
    if (value !== null) {
      authorTabIndex.set(element, value);
      elementCall("removeAttribute", element, "tabindex");
    }
  }
  stylePicks();
  syncStop();
}

function choose(element: HTMLElement) {
  if (!visible(element)) return;
  const range = createRange();
  rangeCall("selectNodeContents", range, element);
  const proposal = proposeQuote(range, "recense:pick");
  if (!proposal) return;
  clearPick();
  picked = { element, ambiguous: proposal === "recense:ambiguous" };
  lastPick = element;
  setStop(element);
  if (!picked.ambiguous) elementCall("setAttribute", element, "data-recense-picked", "");
}

function tapTarget(event: PointerEvent) {
  const path = dom(window.Event.prototype, "composedPath", event);
  const target = path[0];
  if (!(target instanceof window.Element) || diagrams.some(({ host }) => host && path.includes(host))) return;
  const candidate = elementCall("closest", target, paragraphs) as HTMLElement | null;
  if (!candidate || !candidates.includes(candidate)) return;
  let inside = true;
  for (const node of path) {
    if (node instanceof window.ShadowRoot || node === card?.host) return;
    if (!(node instanceof window.Element)) continue;
    if (termMarks.has(node) || elementCall("matches", node, `${interactive},${headings}`)) return;
    if (node === candidate) inside = false;
    if (inside && Number.parseInt(elementCall("getAttribute", node, "tabindex") ?? "", 10) >= 0) return;
  }
  return candidate;
}
function pointerUp(event: PointerEvent) {
  if (!enabled) return;
  if (event.pointerType === "mouse") {
    clearPick(true);
    return;
  }
  if (event.button !== 0 || (event.pointerType !== "pen" && event.pointerType !== "touch") || hasSelection()) return;
  const candidate = tapTarget(event);
  if (candidate) choose(candidate);
  else clearPick(true);
}

function matchesKey(event: KeyboardEvent, key: Key) {
  if (event.altKey !== key.altKey || (key.shiftKey !== null && event.shiftKey !== key.shiftKey)) return false;
  if (key.mod ? event.ctrlKey === event.metaKey : event.ctrlKey || event.metaKey) return false;
  if ((key.altKey || key.mod) && /[0-9]/.test(key.key)) {
    if (key.mod && dom(window.KeyboardEvent.prototype, "getModifierState", event, "AltGraph")) return false;
    if (event.code) return event.code === `Digit${key.key}`;
  }
  return event.key.toLowerCase() === key.key;
}

function closestSupported(element: Element, selector: string) {
  try {
    return elementCall("closest", element, selector);
  } catch {
    return null;
  }
}

function inOverlay(element: Element) {
  return (
    element === card?.host ||
    elementCall("closest", element, "dialog[open],[role=dialog],[role=alertdialog],[role=menu]") ||
    closestSupported(element, ":popover-open")
  );
}

function browserHandlesEscape(element: Element) {
  return (
    closestSupported(element, "dialog:modal") ||
    closestSupported(element, ':popover-open:is([popover=""],[popover="auto" i],[popover="hint" i])')
  );
}

function focusInsideShadow(focus: Element | null) {
  if (!focus) return false;
  const root = elementValue("shadowRoot", focus);
  if (root) return !!read(window.ShadowRoot.prototype, "activeElement", root);
  // Focus inside a closed tree is retargeted to its host, even if the host cannot itself take focus.
  return (
    focus instanceof window.HTMLElement &&
    focus !== body() &&
    !elementCall("hasAttribute", focus, "tabindex") &&
    read(window.HTMLElement.prototype, "tabIndex", focus) < 0 &&
    (localName(focus).includes("-") ||
      elementCall(
        "matches",
        focus,
        "article,aside,blockquote,div,footer,h1,h2,h3,h4,h5,h6,header,main,nav,p,section,span",
      ))
  );
}

function keydown(event: KeyboardEvent) {
  pointerFocus = false;
  if (!enabled || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
  const focus = documentValue("activeElement");
  if (focusInsideShadow(focus)) return;
  const path = dom(window.Event.prototype, "composedPath", event);
  if (
    path.some(
      (node) => node === card?.host || (node instanceof window.Element && elementCall("matches", node, editable)),
    )
  )
    return;
  const selected = hasSelection();
  const canComment = (picked && !picked.ambiguous) || selected;
  if (key && !event.repeat && canComment && matchesKey(event, key)) {
    // A touch selection can still be waiting for its debounced selectionchange.
    if (selected && !captureSelection(event)) return;
    post({ type: "recense:comment" });
    dom(window.Event.prototype, "preventDefault", event);
    return;
  }
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
  if (event.key === "Escape" && (picked || selected)) {
    if (focus && browserHandlesEscape(focus)) return;
    clearPick(true);
    if (selected) {
      clearSelection();
      post({ type: "recense:deselect" });
    }
  } else if (
    stop &&
    (path[0] === stop || (picked && (path[0] === body() || path[0] === document))) &&
    (event.key === "ArrowUp" || event.key === "ArrowDown")
  ) {
    const step = event.key === "ArrowDown" ? 1 : -1;
    let index = candidates.indexOf(stop) + step;
    while (candidates[index] && !visible(candidates[index] as HTMLElement)) index += step;
    const next = candidates[index] ?? stop;
    if (selected) clearSelection();
    setStop(next);
    if (focus === next) choose(next);
    else dom(window.HTMLElement.prototype, "focus", next, { preventScroll: true });
    elementCall("scrollIntoView", next, { block: "nearest", behavior: "instant" });
  } else return;
  dom(window.Event.prototype, "preventDefault", event);
}

export function listenForPicks() {
  for (const type of ["pointerdown", "mousedown", "pointerup", "pointercancel", "mouseup"] as const)
    listen(
      document,
      type,
      () => {
        pointerFocus = type.endsWith("down");
      },
      true,
    );
  listen(document, "pointerup", pointerUp);
  listen(document, "focusin", (event) => {
    if (!enabled) return;
    const target = read(window.Event.prototype, "target", event);
    if (!(target instanceof window.Element)) return;
    const inShadow = focusInsideShadow(documentValue("activeElement"));
    if (!inShadow && target instanceof window.HTMLElement && candidates.includes(target)) {
      if (pointerFocus || target !== stop) return;
      if (hasSelection()) clearSelection();
      choose(target);
    } else if (inShadow || elementCall("closest", target, `${editable},form`) || inOverlay(target)) {
      clearPick(true);
      if (hasSelection()) {
        clearSelection();
        post({ type: "recense:deselect" });
      }
    }
  });
  listen(document, "keydown", keydown);
  listen(document, "toggle", syncStop, true);
  listen(window, "resize", syncStop);
  // Only defer a sync for events that moving tabindex cannot itself trigger.
  for (const type of ["change", "input", "click"] as const) listen(document, type, scheduleSyncStop, true);
  listen(window, "hashchange", scheduleSyncStop, true);
}
