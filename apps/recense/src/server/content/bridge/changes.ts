import type { ChangeLevel } from "@recense/contract";
import { type DescriptionPart, setDescriptions } from "./description.ts";
import { type Diagram, diagrams } from "./diagram-source.ts";
import {
  body,
  bounds,
  createElement,
  documentElement,
  documentValue,
  dom,
  elementCall,
  getComputedStyle,
  htmlElement,
  important,
  laidOut,
  listen,
  localName,
  matchMedia,
  nodeValue,
  post,
  ResizeObserverClass,
  rangeCall,
  read,
  requestAnimationFrame,
  scroller,
  shown,
  styleCall,
  write,
} from "./dom.ts";
import { parts } from "./headings.ts";
import type { ParentMessage } from "./messages.ts";
import { holdPosition, holdTextPosition } from "./position.ts";
import { revealThread } from "./selection.ts";

type Mark = ParentMessage<"recense:changed">["marks"][number];
export type ChangeAnchor = {
  threadId: string;
  asked: NonNullable<ParentMessage<"recense:highlight">["anchors"][number]["asked"]>;
  start: number;
  range: Range;
};
type Target = {
  element: Element;
  source: Element;
  changedParts: Element[];
  flow: Element;
  pane: Element | null;
};
type Run = {
  revision: number;
  targets: Target[];
  request?: { threadId: string; count: number };
  button?: HTMLElement;
  label?: HTMLElement;
  descriptionSite?: Element;
  bar?: HTMLElement;
};
type Pane = { x: boolean; y: boolean; parent: Element | null };
type Computed = (el: Element) => CSSStyleDeclaration;

function memoize<T>(measure: (el: Element) => T) {
  const cache = new Map<Element, T>();
  return (el: Element) => {
    const value = cache.get(el);
    if (value !== undefined) return value;
    const measured = measure(el);
    cache.set(el, measured);
    return measured;
  };
}
const palettes = {
  light: {
    line: "oklch(0.6 0.16 295)",
    background: "oklch(0.97 0.02 295)",
    quietBackground: "oklch(0.97 0.02 295)",
    color: "oklch(0.44 0.14 295)",
  },
  dark: {
    line: "oklch(0.7 0.13 295)",
    background: "oklch(0.6 0.16 295 / 0.14)",
    quietBackground: "oklch(0.26 0.04 295)",
    color: "oklch(0.7 0.13 295)",
  },
};
let themeMode = "light";
const palette = () => (themeMode === "dark" ? palettes.dark : palettes.light);
let keptMarks: Mark[] = [];
let level: ChangeLevel = "full";
let runs: Run[] = [];
let anchors: ChangeAnchor[] = [];
const labelHosts = new WeakSet<EventTarget>();
const touchHits = new WeakMap<HTMLElement, HTMLElement>();
export const isChangeLabelHost = (node: EventTarget) => labelHosts.has(node);
const quietTargets = new Map<Element, Run>();
let activeBlock: Element | null = null;
let touchFocus = false;
let quietLabel: HTMLElement | undefined;
const markedDiagrams = new Map<Diagram, { run: Run; target: Target; alternatePane: Element | null }>();
const panes = new Map<Element, Pane>();
const observed = new Map<Element, number>();
let overlay: { host: HTMLElement; shadow: ShadowRoot } | undefined;
let observer: ResizeObserver | undefined;
let framePending = false;

const blockFlow = new Set(["block", "flow-root", "list-item", "inline-block", "table-cell", "table-caption"]);
const flowNames = new Set(["ul", "ol", "menu", "dl", "blockquote", "figure", "fieldset", "details"]);
const parentOf = (el: Element): Element | null => nodeValue("parentElement", el);
function ancestorLookup(boundary: Element | null, matches: (el: Element) => boolean, order: "nearest" | "outermost") {
  const lookup = memoize((el): Element | null => {
    if (el === boundary) return null;
    if (order === "nearest" && matches(el)) return el;
    const parent = parentOf(el);
    const ancestor = parent && lookup(parent);
    return ancestor ?? (order === "outermost" && matches(el) ? el : null);
  });
  return lookup;
}

const paneDisplays = new Set([...blockFlow, "flex", "inline-flex", "grid", "inline-grid"]);
function paneLookup(boundary: Element, computed: Computed) {
  const value = (el: Element, name: string) => styleCall("getPropertyValue", computed(el), name);
  const nonDefault = (el: Element, name: string, initial: string) => {
    const property = value(el, name);
    return !!property && property !== initial;
  };
  const transformed = memoize((el) =>
    ["transform", "filter", "perspective"].some((name) => nonDefault(el, name, "none")),
  );
  const fixedBlock = ancestorLookup(boundary, transformed, "nearest");
  const absoluteBlock = ancestorLookup(
    boundary,
    (el) => nonDefault(el, "position", "static") || transformed(el),
    "nearest",
  );
  const paneOf = memoize((el): Element | null => {
    let parent = parentOf(el);
    if (!parent || parent === boundary) return null;
    const position = value(el, "position");
    if (position === "absolute") parent = absoluteBlock(parent);
    else if (position === "fixed") parent = fixedBlock(parent);
    return parent && childPane(parent);
  });
  // The nearest pane for an in-flow child. Continue from each ancestor using its own position.
  const childPane = memoize((el): Element | null => {
    if (el === boundary) return null;
    const parent = paneOf(el);
    if (!paneDisplays.has(value(el, "display"))) return parent;
    const x = nonDefault(el, "overflow-x", "visible");
    const y = nonDefault(el, "overflow-y", "visible");
    if (!x && !y) return parent;
    panes.set(el, { parent, x, y });
    return el;
  });
  return { paneOf, childPane };
}

function changeRuns(computed: Computed) {
  const boundary = body();
  const outerWidget = ancestorLookup(
    null,
    (el) =>
      htmlElement(el) &&
      elementCall("hasAttribute", el, "data-recense-widget") &&
      styleCall("getPropertyValue", computed(el), "display") !== "contents",
    "outermost",
  );
  const outerFlow = ancestorLookup(boundary, (el) => htmlElement(el) && flowNames.has(localName(el)), "outermost");
  const { paneOf, childPane } = paneLookup(boundary, computed);
  const byPre = new Map(diagrams.map((diagram) => [diagram.pre, diagram]));
  const revisions = new Map(keptMarks.map(({ index, revision }) => [index, revision]));
  const blocks: { element: Element; revision: number; changedParts: Element[] }[] = [];
  for (const [index, part] of (parts as Element[]).entries()) {
    const element = outerWidget(part) ?? part;
    const revision = revisions.get(index) ?? 0;
    let block = blocks.at(-1);
    if (!block || block.element !== element) {
      block = { element, revision: 0, changedParts: [] };
      blocks.push(block);
    }
    if (revision > 0) {
      block.revision = Math.max(block.revision, revision);
      block.changedParts.push(part);
    }
  }

  const result: Run[] = [];
  let run: Run | undefined;
  for (const { element: source, revision, changedParts } of blocks) {
    if (!revision) {
      run = undefined;
      continue;
    }
    if (run?.revision !== revision) {
      run = { revision, targets: [] };
      result.push(run);
    }
    const diagram = byPre.get(source);
    const element = diagram?.host ?? source;
    const prePane = paneOf(source);
    const hostPane = diagram ? childPane(parentOf(source) as Element) : null;
    const target = {
      element,
      source,
      changedParts,
      flow: outerFlow(element) ?? element,
      pane: diagram?.host ? hostPane : prePane,
    };
    run.targets.push(target);
    if (level === "quiet") quietTargets.set(element, run);
    if (diagram) markedDiagrams.set(diagram, { run, target, alternatePane: diagram.host ? prePane : hostPane });
  }
  return result;
}

function threadFor(run: Run) {
  const matches = anchors.filter(
    ({ asked, range }) =>
      asked.on < run.revision && run.targets.some(({ source }) => rangeCall("intersectsNode", range, source)),
  );
  const first = matches.find(({ asked }) => !asked.resolved) ?? matches[0];
  if (first) return { threadId: first.threadId, count: matches.length };
}

export function setChangeAnchors(next: ChangeAnchor[]) {
  anchors = next;
  const changed = new Set<Run>();
  for (const run of runs) {
    const request = threadFor(run);
    if (run.request?.threadId === request?.threadId && run.request?.count === request?.count) continue;
    run.request = request;
    changed.add(run);
  }
  if (!changed.size || !overlay) return;
  const batch = [...changed];
  // Full buttons have individual closed roots. Quiet buttons share the overlay's root.
  const active =
    level === "quiet"
      ? read(window.ShadowRoot.prototype, "activeElement", overlay.shadow)
      : documentValue("activeElement");
  const focused = batch.find((run) => active && (level === "quiet" ? run.button : run.label) === active);
  holdPosition(() => {
    if (level === "quiet") {
      const current = activeBlock && quietTargets.get(activeBlock);
      const restore = current && changed.has(current) ? activeBlock : null;
      if (restore) hideQuietLabel();
      placeQuietButtons(changed);
      redraw(batch);
      if (restore) showQuietLabel(restore);
    } else {
      placeLabels(batch, []);
      redraw(batch);
    }
  });
  if (focused?.button) dom(window.HTMLElement.prototype, "focus", focused.button, { preventScroll: true });
}

function historyIcon() {
  const svgElement = (name: string) =>
    dom(window.Document.prototype, "createElementNS", document, "http://www.w3.org/2000/svg", name);
  const svg = svgElement("svg");
  for (const [name, value] of Object.entries({
    width: "11",
    height: "11",
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "1.75",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
  }))
    elementCall("setAttribute", svg, name, value);
  for (const d of ["M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8", "M3 3v5h5", "M12 7v5l4 2"]) {
    const path = svgElement("path");
    elementCall("setAttribute", path, "d", d);
    dom(window.Node.prototype, "appendChild", svg, path);
  }
  return svg;
}
const tableContainers = new Set(["table", "thead", "tbody", "tfoot", "tr"]);
function labelParent(el: Element, view: ReturnType<typeof geometry>) {
  const tag = localName(el);
  if (tag === "details") return elementCall("querySelector", el, ":scope > summary") ?? el;
  if (tableContainers.has(tag)) {
    const sites = elementCall("querySelectorAll", el, "caption, td, th");
    for (const site of sites) {
      if (!view.laidOut(site)) continue;
      const { width, height } = view.rectOf(site);
      if (width > 1 && height > 1) return site;
    }
    return sites[0];
  }
  return el;
}

const fullHeight = 20;
const quietHeight = 16;
const touchHeight = 40;
function placeTouchHit(label: HTMLElement, top: number, height: number) {
  const hit = touchHits.get(label);
  if (!hit) return;
  // Normally 6px below the label. Shift any overhang at the top edge down instead.
  const below = Math.max(6, touchHeight - height - Math.max(0, top));
  important(hit, { bottom: `-${below}px` });
}

const revisionText = ({ revision }: Run) => `Changed in revision ${revision}`;
function changeLabel(run: Run) {
  const { request } = run;
  const label = createElement(request ? "button" : "span");
  if (request) {
    const { threadId, count } = request;
    const which = count === 1 ? "the comment" : `the first of ${count} comments`;
    elementCall("setAttribute", label, "type", "button");
    elementCall("setAttribute", label, "aria-label", `${revisionText(run)}. Show ${which} that asked for this change`);
    important(label, { border: "0", appearance: "none", cursor: "pointer" });
    listen(label, "pointerup", (event) => dom(window.Event.prototype, "stopPropagation", event));
    listen(label, "click", (event) => {
      dom(window.Event.prototype, "preventDefault", event);
      dom(window.Event.prototype, "stopPropagation", event);
      revealThread(threadId);
      post({ type: "recense:thread-click", threadId });
    });
  }
  const { background, color } = palette();
  important(label, {
    display: "inline-flex",
    position: "relative",
    "align-items": "center",
    gap: "5px",
    height: `${fullHeight}px`,
    "box-sizing": "border-box",
    padding: "0 7px 0 6px",
    "border-radius": "5px",
    font: '500 11.5px/1 "JetBrains Mono", ui-monospace, "SF Mono", Menlo, monospace',
    "font-feature-settings": '"calt" 0',
    "white-space": "nowrap",
    "user-select": "none",
    "text-align": "left",
    "letter-spacing": "normal",
    "text-transform": "none",
    "vertical-align": "top",
    background,
    color,
  });
  const visible = createElement("span");
  elementCall("setAttribute", visible, "aria-hidden", "true");
  write(window.Element.prototype, "textContent", visible, `Changed in rev ${run.revision}`);
  dom(window.Node.prototype, "appendChild", label, historyIcon());
  dom(window.Node.prototype, "appendChild", label, visible);
  const accessible = createElement("span");
  write(window.Element.prototype, "textContent", accessible, revisionText(run));
  important(accessible, {
    position: "absolute",
    width: "1px",
    height: "1px",
    overflow: "hidden",
    clip: "rect(0 0 0 0)",
    "white-space": "nowrap",
  });
  dom(window.Node.prototype, "appendChild", label, accessible);
  if (request && matchMedia.call(window, "(pointer: coarse)").matches) {
    // Match ChangedMarker's --touch-min without adding height to the document.
    important(label, { overflow: "visible" });
    const hit = createElement("span");
    elementCall("setAttribute", hit, "aria-hidden", "true");
    important(hit, { position: "absolute", left: "0", right: "0", height: `${touchHeight}px` });
    touchHits.set(label, hit);
    dom(window.Node.prototype, "appendChild", label, hit);
  }
  return label;
}

function clearLabel(run: Run, updates: DescriptionPart[]) {
  if (run.descriptionSite) {
    updates.push({ site: run.descriptionSite, source: run });
    run.descriptionSite = undefined;
  }
  if (run.label) {
    elementCall("remove", run.label);
    run.label = undefined;
    run.button = undefined;
  }
}
function placeLabels(batch: Run[], updates: DescriptionPart[]) {
  const view = geometry();
  const margin = (el: Element | null | undefined) => (el && /^h[234]$/.test(localName(el)) ? "0 0 14px" : "0 0 6px");
  const placements = batch.map((run) => {
    const visible = run.targets.find(({ element, pane }) => view.visibleRect(element, pane));
    const anchor = visible ?? run.targets.find(({ element }) => view.laidOut(element)) ?? (run.targets[0] as Target);
    const parent = labelParent(anchor.element, view);
    const existing = run.label && nodeValue("isConnected", run.label) ? run.label : undefined;
    const current = existing && parentOf(existing);
    if (existing && current && view.laidOut(existing))
      return { run, parent: current, margin: margin(current), replace: existing };
    // A closed outer details can hide a shared summary. Keep its labels in order even without a box.
    const replace = current === parent ? existing : undefined;
    const fallback =
      visible && level === "full"
        ? anchor.changedParts.find((part) => part !== parent && view.laidOut(part))
        : undefined;
    return { run, visible, parent, margin: margin(parent), replace, fallback, fallbackMargin: margin(fallback) };
  });
  const touchLabels: HTMLElement[] = [];
  for (const { run, parent, margin, replace } of placements) {
    if (!parent) continue;
    if (level === "quiet") {
      run.descriptionSite = parent;
      updates.push({ site: parent, source: run, text: revisionText(run) });
      continue;
    }
    const host = createElement("div");
    important(host, { all: "initial", display: "block", margin });
    const shadow = elementCall("attachShadow", host, { mode: "closed" });
    const label = changeLabel(run);
    run.button = run.request ? label : undefined;
    if (run.request) {
      labelHosts.add(host);
      important(host, { "pointer-events": "none" });
      important(label, { "pointer-events": "auto" });
      if (touchHits.has(label)) touchLabels.push(label);
    }
    dom(window.Node.prototype, "appendChild", shadow, label);
    if (replace) elementCall("replaceWith", replace, host);
    else {
      if (run.label) elementCall("remove", run.label);
      elementCall("prepend", parent, host);
    }
    run.label = host;
  }
  const moves = placements.filter(({ run, visible }) => visible && run.label && !laidOut(run.label));
  for (const { run, fallback, margin, fallbackMargin } of moves) {
    if (!fallback || !run.label) continue;
    if (fallbackMargin !== margin) important(run.label, { margin: fallbackMargin });
    elementCall("prepend", fallback, run.label);
  }
  // Measure after all fallback moves, in document coordinates, before writing any offsets.
  const positions = touchLabels.map((label) => ({ label, top: bounds(label).top + window.scrollY }));
  for (const { label, top } of positions) placeTouchHit(label, top, fullHeight);
}

function createOverlay() {
  const host = createElement("div");
  labelHosts.add(host);
  important(host, {
    all: "initial",
    display: "block",
    position: "absolute",
    left: "0",
    top: "0",
    width: "0",
    height: "0",
    margin: "0",
    padding: "0",
    border: "0",
    overflow: "visible",
    "pointer-events": "none",
    "user-select": "none",
  });
  elementCall("setAttribute", host, "aria-hidden", "true");
  const shadow = elementCall("attachShadow", host, { mode: "closed" });
  dom(window.Node.prototype, "appendChild", documentElement(), host);
  return { host, shadow };
}
type Box = { top: number; bottom: number; left: number; right: number };
const unbounded = { top: -Infinity, bottom: Infinity, left: -Infinity, right: Infinity };
function geometry() {
  const rectOf = memoize(bounds);
  const isLaidOut = memoize(laidOut);
  const isShown = memoize(shown);
  const clipBox = memoize((el): Box => {
    const pane = panes.get(el) as Pane;
    const outer = pane.parent ? clipBox(pane.parent) : unbounded;
    const rect = rectOf(el);
    return {
      top: pane.y ? Math.max(outer.top, rect.top) : outer.top,
      bottom: pane.y ? Math.min(outer.bottom, rect.bottom) : outer.bottom,
      left: pane.x ? Math.max(outer.left, rect.left) : outer.left,
      right: pane.x ? Math.min(outer.right, rect.right) : outer.right,
    };
  });
  function visibleRect(element: Element, pane: Element | null) {
    if (!isShown(element)) return;
    const rect = rectOf(element);
    const clip = pane ? clipBox(pane) : unbounded;
    const top = Math.max(rect.top, clip.top);
    const bottom = Math.min(rect.bottom, clip.bottom);
    if (bottom <= top || Math.min(rect.right, clip.right) <= Math.max(rect.left, clip.left)) return;
    return { top, bottom, clipLeft: clip.left };
  }
  return { rectOf, visibleRect, laidOut: isLaidOut };
}

function runBounds(run: Run, view: ReturnType<typeof geometry>) {
  let left = Infinity,
    top = Infinity,
    bottom = -Infinity;
  for (const target of run.targets) {
    const rect = view.visibleRect(target.element, target.pane);
    if (!rect) continue;
    const visibleLeft = Math.max(view.rectOf(target.flow).left, rect.clipLeft);
    top = Math.min(top, rect.top);
    bottom = Math.max(bottom, rect.bottom);
    left = Math.min(left, visibleLeft);
  }
  if (top !== Infinity) return { left, top, bottom };
}

// Keep the transient label in the existing bar overlay, outside the document's selectable text.
function placeQuietLabel() {
  if (!quietLabel || !overlay) return;
  const run = activeBlock && quietTargets.get(activeBlock);
  const bar = run?.bar;
  const box = bar && bounds(bar);
  if (!box || box.bottom <= 0 || box.top >= window.innerHeight) {
    if (run?.button) concealButton(quietLabel);
    else important(quietLabel, { display: "none" });
    return;
  }
  if (run.button)
    important(quietLabel, {
      opacity: "1",
      width: "auto",
      height: `${quietHeight}px`,
      overflow: "visible",
      "pointer-events": "auto",
    });
  else important(quietLabel, { display: "inline-flex" });
  const origin = bounds(overlay.host);
  const label = bounds(quietLabel);
  const left = Math.max(0, Math.min(box.right, window.innerWidth - label.width));
  const top = Math.max(0, Math.min(box.top - label.height, window.innerHeight - label.height));
  important(quietLabel, { left: `${left - origin.left}px`, top: `${top - origin.top}px` });
  placeTouchHit(quietLabel, top, quietHeight);
}

function quietBlock(target: EventTarget | null) {
  // Events inside the closed overlay are retargeted to its host.
  if (target === overlay?.host || target === quietLabel) return activeBlock;
  let element = target instanceof window.Element ? target : null;
  while (element && !quietTargets.has(element)) element = parentOf(element);
  return element;
}

// Keep a Tab stop at the run even before hover or tap, without taking any pointer input.
function concealButton(button: HTMLElement) {
  important(button, { opacity: "0", "pointer-events": "none", width: "1px", height: "1px", overflow: "hidden" });
}

function placeQuietButtons(changed?: Set<Run>) {
  if (!overlay) return;
  // Insert before the next button so unchanged runs never leave the Tab order.
  let next: HTMLElement | null = null;
  for (let i = runs.length - 1; i >= 0; i--) {
    const run = runs[i] as Run;
    if (!changed || changed.has(run)) {
      if (run.button) elementCall("remove", run.button);
      run.button = undefined;
      if (run.request) {
        const button = changeLabel(run);
        run.button = button;
        important(button, { position: "absolute" });
        concealButton(button);
        listen(button, "focus", () => showQuietLabel(run.targets[0]?.element ?? null));
        dom(window.Node.prototype, "insertBefore", overlay.shadow, button, next);
      }
    }
    if (run.button) next = run.button;
  }
  if (next) {
    // A visible plain label may have relied on the overlay being hidden until its first link arrived.
    if (quietLabel && localName(quietLabel) === "span") elementCall("setAttribute", quietLabel, "aria-hidden", "true");
    elementCall("removeAttribute", overlay.host, "aria-hidden");
  } else elementCall("setAttribute", overlay.host, "aria-hidden", "true");
}

function showQuietLabel(block: Element | null) {
  const previous = activeBlock && quietTargets.get(activeBlock);
  const run = block && quietTargets.get(block);
  activeBlock = block;
  if (previous === run) return;
  if (quietLabel) {
    if (previous?.button === quietLabel) concealButton(quietLabel);
    else elementCall("remove", quietLabel);
  }
  quietLabel = undefined;
  if (!run || !overlay) return;
  quietLabel = run.button ?? changeLabel(run);
  important(quietLabel, {
    position: "absolute",
    height: `${quietHeight}px`,
    "pointer-events": "none",
    background: palette().quietBackground,
  });
  if (!run.button) {
    if (!elementCall("hasAttribute", overlay.host, "aria-hidden"))
      elementCall("setAttribute", quietLabel, "aria-hidden", "true");
    dom(window.Node.prototype, "appendChild", overlay.shadow, quietLabel);
  }
  placeQuietLabel();
}

export const hideQuietLabel = () => showQuietLabel(null);
export const resumeChangeFocus = () => {
  touchFocus = false;
};
export function onChangeFocus(event: FocusEvent) {
  if (level === "quiet" && !touchFocus)
    showQuietLabel(
      quietBlock(event.type === "focusout" ? event.relatedTarget : read(window.Event.prototype, "target", event)),
    );
}

export function onChangePointer(event: PointerEvent) {
  if (level !== "quiet" || !quietTargets.size) return;
  const tapPointer = event.pointerType === "touch" || event.pointerType === "pen";
  if (event.type === "pointerdown") {
    touchFocus = tapPointer || matchMedia.call(window, "(hover: none)").matches;
    return;
  }
  const target = read(window.Event.prototype, "target", event);
  if (event.type === "pointerup") {
    if (target === overlay?.host || target === quietLabel) return;
    if (event.button !== 0) return;
    if (!tapPointer && !matchMedia.call(window, "(hover: none)").matches) return;
    touchFocus = true;
    if (
      target instanceof window.Element &&
      elementCall("closest", target, "a, button, summary, input, select, textarea, [contenteditable], [role=button]")
    ) {
      if (quietBlock(target) !== activeBlock) hideQuietLabel();
      return;
    }
    const selection = dom(window.Document.prototype, "getSelection", document);
    if (selection && !read(window.Selection.prototype, "isCollapsed", selection)) return;
  } else if (event.pointerType === "touch" || !matchMedia.call(window, "(hover: hover) and (pointer: fine)").matches)
    return;
  showQuietLabel(quietBlock(event.type === "pointerout" ? event.relatedTarget : target));
}

function redraw(batch = runs) {
  if (!overlay || !runs.length) return;
  const origin = bounds(overlay.host);
  const pageLeft = -window.scrollX;
  const { line } = palette();
  const width = level === "quiet" ? 1 : 2;
  const view = geometry();
  for (const { run, box } of batch.map((run) => ({ run, box: runBounds(run, view) }))) {
    if (!box) {
      if (run.bar) dom(window.Node.prototype, "removeChild", overlay.shadow, run.bar);
      run.bar = undefined;
      if (level === "quiet" && run.button) important(run.button, { display: "none" });
      continue;
    }
    if (!run.bar) {
      run.bar = createElement("div");
      important(run.bar, {
        position: "absolute",
        width: `${width}px`,
        background: line,
        "pointer-events": "none",
      });
      if (level === "quiet") important(run.bar, { opacity: "0.55" });
      dom(window.Node.prototype, "appendChild", overlay.shadow, run.bar);
    }
    important(run.bar, {
      left: `${Math.max(pageLeft, box.left - 12 - width) - origin.left}px`,
      top: `${box.top - origin.top}px`,
      height: `${Math.max(0, box.bottom - box.top)}px`,
    });
    if (level === "quiet" && run.button)
      important(run.button, {
        display: "inline-flex",
        left: `${Math.max(pageLeft, box.left - 12) - origin.left}px`,
        top: `${box.top - origin.top}px`,
      });
  }
  if (batch === runs) placeQuietLabel();
}
function scheduleRedraw() {
  if (!observer || !runs.length || framePending) return;
  framePending = true;
  requestAnimationFrame.call(window, () => {
    framePending = false;
    redraw();
  });
}
export function onChangeLayout() {
  scheduleRedraw();
}
export function onChangeScroll(event: Event) {
  const target = read(window.Event.prototype, "target", event);
  if (target instanceof window.Element && target !== scroller()) scheduleRedraw();
  else placeQuietLabel();
}
// Targets can share a pane, and a target can itself clip another target.
// Follow a pane's parent only when it first gains or finally loses an observer.
function observe(el: Element | null, delta: 1 | -1) {
  if (!observer) return;
  while (el) {
    const count = observed.get(el) ?? 0;
    if (count + delta === 0) {
      observed.delete(el);
      dom(ResizeObserverClass.prototype, "unobserve", observer, el);
    } else {
      observed.set(el, count + delta);
      if (count) return;
      dom(ResizeObserverClass.prototype, "observe", observer, el);
    }
    el = panes.get(el)?.parent ?? null;
  }
}
function applyChanged() {
  const updates: DescriptionPart[] = [];
  for (const run of runs) clearLabel(run, updates);
  if (observer) dom(ResizeObserverClass.prototype, "disconnect", observer);
  observed.clear();
  if (overlay) {
    dom(window.DocumentFragment.prototype, "replaceChildren", overlay.shadow);
    elementCall("setAttribute", overlay.host, "aria-hidden", "true");
  }
  quietTargets.clear();
  activeBlock = null;
  quietLabel = undefined;
  runs = [];
  markedDiagrams.clear();
  panes.clear();
  if (!keptMarks.length || level === "off") return setDescriptions(updates);
  runs = changeRuns(memoize((el) => getComputedStyle.call(window, el)));
  for (const run of runs) run.request = threadFor(run);
  placeLabels(runs, updates);
  setDescriptions(updates);
  overlay ??= createOverlay();
  if (level === "quiet") placeQuietButtons();
  redraw();
  if (typeof ResizeObserverClass === "function" && typeof requestAnimationFrame === "function") {
    observer ??= new ResizeObserverClass(() => redraw());
    observe(documentElement(), 1);
    observe(body(), 1);
    for (const run of runs) {
      for (const { element, pane } of run.targets) {
        observe(element, 1);
        observe(pane, 1);
      }
    }
  }
}
export function diagramChanged(diagram: Diagram) {
  if (!runs.length) return;
  const marked = markedDiagrams.get(diagram);
  const element = diagram.host ?? (diagram.pre as Element);
  if (marked && marked.target.element !== element) {
    const { run, target } = marked;
    const previous = target.element;
    const previousPane = target.pane;
    const updates: DescriptionPart[] = [];
    clearLabel(run, updates);
    target.element = element;
    target.pane = marked.alternatePane;
    marked.alternatePane = previousPane;
    if (target.flow === previous) target.flow = element;
    placeLabels([run], updates);
    setDescriptions(updates);
    if (level === "quiet") {
      quietTargets.delete(previous);
      quietTargets.set(element, run);
      if (activeBlock === previous) activeBlock = element;
    }
    observe(element, 1);
    observe(target.pane, 1);
    observe(previous, -1);
    observe(previousPane, -1);
  }
  redraw();
}
export function changed(data: ParentMessage<"recense:changed">) {
  const next = data.level ?? "full";
  keptMarks = data.parts === parts.length ? data.marks : [];
  const switching = level !== next;
  level = next;
  if (switching) holdTextPosition(applyChanged, (element) => runs.some((run) => run.label === element));
  else holdPosition(applyChanged);
}
export function changeThemeMode(mode: string) {
  if (themeMode !== mode) {
    themeMode = mode;
    if (keptMarks.length) holdPosition(applyChanged);
  }
}
