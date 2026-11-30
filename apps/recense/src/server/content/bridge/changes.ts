import { FRAME_LIMITS } from "@recense/contract/rules";
import { type Diagram, diagrams } from "./diagram-source.ts";
import {
  body,
  bounds,
  createElement,
  createText,
  documentElement,
  dom,
  elementCall,
  getComputedStyle,
  htmlElement,
  integer,
  laidOut,
  localName,
  nodeValue,
  ResizeObserverClass,
  read,
  requestAnimationFrame,
  scroller,
  styleCall,
  styleOf,
  write,
} from "./dom.ts";
import { parts } from "./headings.ts";
import { holdPosition } from "./position.ts";

type Mark = { index: number; revision: number };
type Target = {
  element: Element;
  flow: Element;
  pane: Element | null;
  lifted: Element | null;
  layoutParent: Element | null;
  diagram?: Diagram;
};
type Placement = { anchor: Target; at: Element; kind: "sibling" | "inside" | "overlay" };
type Run = {
  revision: number;
  targets: Target[];
  placement?: Placement;
  label?: HTMLElement;
  overlayLabel?: HTMLElement;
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
  light: { line: "oklch(0.6 0.16 295)", background: "oklch(0.97 0.02 295)", color: "oklch(0.44 0.14 295)" },
  dark: { line: "oklch(0.7 0.13 295)", background: "oklch(0.6 0.16 295 / 0.14)", color: "oklch(0.7 0.13 295)" },
};
let themeMode = "light";
let keptMarks: Mark[] = [];
let runs: Run[] = [];
const markedDiagrams = new Map<Diagram, { run: Run; target: Target; alternatePane: Element | null }>();
const panes = new Map<Element, Pane>();
const observed = new Map<Element, number>();
let overlay: { host: HTMLElement; shadow: ShadowRoot } | undefined;
let observer: ResizeObserver | undefined;
let framePending = false;

function important(element: HTMLElement, properties: Record<string, string>) {
  const style = styleOf(element);
  for (const [key, value] of Object.entries(properties)) styleCall("setProperty", style, key, value, "important");
}
function transparent(colour: string) {
  if (!colour || colour === "transparent") return true;
  // Computed RGB can use four comma-separated channels. Modern colour functions use a slash.
  const alpha = colour.split("/")[1] ?? colour.split(",")[3];
  return alpha !== undefined && Number.parseFloat(alpha) === 0;
}
const layouts = new Set(["flex", "inline-flex", "grid", "inline-grid", "table", "inline-table"]);
function isBox(style: CSSStyleDeclaration) {
  const value = (name: string) => styleCall("getPropertyValue", style, name);
  const display = value("display");
  if (display === "contents" || display === "none") return false;
  const image = value("background-image");
  const shadow = value("box-shadow");
  if (
    !transparent(value("background-color")) ||
    (image && image !== "none") ||
    (shadow && shadow !== "none") ||
    layouts.has(display)
  )
    return true;
  return ["top", "right", "bottom", "left"].some((side) => {
    const border = `border-${side}-`;
    const stroke = value(`${border}style`);
    return (
      !!stroke &&
      stroke !== "none" &&
      stroke !== "hidden" &&
      Number.parseFloat(value(`${border}width`)) > 0 &&
      !transparent(value(`${border}color`))
    );
  });
}

const blockFlow = new Set(["block", "flow-root", "list-item", "inline-block", "table-cell", "table-caption"]);
const flowNames = new Set(["ul", "ol", "menu", "dl", "blockquote", "figure", "fieldset", "details"]);
const parentOf = (el: Element): Element | null => nodeValue("parentElement", el);
function ancestorLookup(boundary: Element, matches: (el: Element) => boolean, order: "nearest" | "outermost") {
  const lookup = memoize((el): Element | null => {
    if (el === boundary) return null;
    if (order === "nearest" && matches(el)) return el;
    const parent = parentOf(el);
    const ancestor = parent && lookup(parent);
    return ancestor ?? (order === "outermost" && matches(el) ? el : null);
  });
  return lookup;
}

function frameElements(boundary: Element) {
  const frames = new Set<Element>();
  function add(el: Element | null) {
    while (el && el !== boundary && !frames.has(el)) {
      frames.add(el);
      el = parentOf(el);
    }
  }
  const nearestMain = ancestorLookup(boundary, (el) => htmlElement(el) && localName(el) === "main", "nearest");
  for (const part of parts as Element[]) {
    if (/^h[12]$/.test(localName(part))) add(part);
    add(nearestMain(part));
  }
  // A main without parts can still frame a sibling's content.
  for (const main of elementCall("querySelectorAll", boundary, "main")) if (htmlElement(main)) add(main);
  const firstPath = new Set<Element>();
  for (let el = parts[0] as Element | undefined | null; el && el !== boundary; el = parentOf(el)) firstPath.add(el);
  let common = parts.at(-1) as Element | undefined | null;
  while (common && common !== boundary && !firstPath.has(common)) common = parentOf(common);
  add(common ?? null);
  return frames;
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
  const frames = frameElements(boundary);
  const outerWidget = ancestorLookup(
    boundary,
    (el) => !frames.has(el) && htmlElement(el) && isBox(computed(el)),
    "outermost",
  );
  const outerFlow = ancestorLookup(boundary, (el) => htmlElement(el) && flowNames.has(localName(el)), "outermost");
  const layoutParent = ancestorLookup(
    documentElement(),
    (el) => styleCall("getPropertyValue", computed(el), "display") !== "contents",
    "nearest",
  );
  const labelSite = memoize((el): Element => {
    const parent = parentOf(el);
    return parent && !insideTargets.has(localName(el)) && liftParents.has(localName(parent)) ? labelSite(parent) : el;
  });
  const { paneOf, childPane } = paneLookup(boundary, computed);
  const byPre = new Map(diagrams.map((diagram) => [diagram.pre, diagram]));
  const revisions = new Map(keptMarks.map(({ index, revision }) => [index, revision]));
  const blocks: { element: Element; revision: number }[] = [];
  for (const [index, part] of parts.entries()) {
    // With no enclosing widget, a part (including a widget itself) stands at its own position.
    const element = outerWidget(nodeValue("parentElement", part) as Element) ?? (part as Element);
    const revision = revisions.get(index) ?? 0;
    const previous = blocks.at(-1);
    if (previous?.element === element) previous.revision = Math.max(previous.revision, revision);
    else blocks.push({ element, revision });
  }

  const result: Run[] = [];
  let run: Run | undefined;
  for (const { element: source, revision } of blocks) {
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
    const parent = parentOf(source) as Element;
    const prePane = paneOf(source);
    const hostPane = diagram ? childPane(parent) : null;
    const site = labelSite(source);
    const labelParent = parentOf(site);
    const target = {
      element,
      flow: outerFlow(element) ?? element,
      diagram,
      pane: diagram?.host ? hostPane : prePane,
      lifted: site === source ? null : site,
      layoutParent: labelParent && layoutParent(labelParent),
    };
    run.targets.push(target);
    if (diagram) markedDiagrams.set(diagram, { run, target, alternatePane: diagram.host ? prePane : hostPane });
  }
  return result;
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
const liftParents = new Set([
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "colgroup",
  "select",
  "optgroup",
  "ruby",
  "picture",
]);
const insideTargets = new Set(["summary", "caption", "legend", "td", "th"]);
function labelPlacement(run: Run, computed: Computed, view: ReturnType<typeof geometry>): Placement | undefined {
  const visible = run.targets.find(({ element, pane }) => view.visibleRect(element, pane));
  const laid = visible ?? run.targets.find(({ element }) => view.laidOut(element));
  const anchor = laid ?? (run.targets[0] as Target);
  const at = anchor.lifted ?? anchor.element;
  const parent = parentOf(at);
  if (at === body() || !parent || parent === documentElement()) return;
  const display = (el: Element) => styleCall("getPropertyValue", computed(el), "display");
  if (!insideTargets.has(localName(at)) && anchor.layoutParent && blockFlow.has(display(anchor.layoutParent))) {
    if (!laid && view.laidOut(parent)) {
      if (
        localName(parent) !== "details" ||
        elementCall("hasAttribute", parent, "open") ||
        display(anchor.element) === "none"
      )
        return;
    }
    return { anchor, at, kind: "sibling" };
  }
  const own = at !== anchor.diagram?.host && blockFlow.has(display(at));
  return { anchor, at, kind: own ? "inside" : "overlay" };
}

const hiddenText = {
  position: "absolute",
  width: "1px",
  height: "1px",
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  "white-space": "nowrap",
};
function labelSpan(revision: number, floating: boolean) {
  const label = createElement("span");
  const { background, color } = themeMode === "dark" ? palettes.dark : palettes.light;
  important(label, {
    display: "inline-flex",
    position: floating ? "absolute" : "relative",
    "align-items": "center",
    gap: "5px",
    height: "20px",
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
  write(window.Element.prototype, "textContent", visible, `Changed in rev ${revision}`);
  dom(window.Node.prototype, "appendChild", label, historyIcon());
  dom(window.Node.prototype, "appendChild", label, visible);
  if (!floating) {
    const accessible = createElement("span");
    important(accessible, hiddenText);
    write(window.Element.prototype, "textContent", accessible, `Changed in revision ${revision}`);
    dom(window.Node.prototype, "appendChild", label, accessible);
  }
  return label;
}

function insertLabel(run: Run) {
  if (!run.placement) return;
  const { at, kind } = run.placement;
  const host = createElement("div");
  const floating = kind === "overlay";
  important(host, floating ? { all: "initial", ...hiddenText } : { all: "initial", display: "block" });
  const shadow = elementCall("attachShadow", host, { mode: "closed" });
  const content = floating ? createText(`Changed in revision ${run.revision}`) : labelSpan(run.revision, false);
  dom(window.Node.prototype, "appendChild", shadow, content);
  const inside = kind === "inside";
  const parent = inside ? at : (parentOf(at) as Element);
  dom(window.Node.prototype, "insertBefore", parent, host, inside ? nodeValue("firstChild", at) : at);
  run.label = host;
}

function createOverlay() {
  const host = createElement("div");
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
    if (!isLaidOut(element)) return;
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
  let floating: { left: number; top: number } | undefined;
  for (const target of run.targets) {
    const rect = view.visibleRect(target.element, target.pane);
    if (!rect) continue;
    const visibleLeft = Math.max(view.rectOf(target.flow).left, rect.clipLeft);
    top = Math.min(top, rect.top);
    bottom = Math.max(bottom, rect.bottom);
    left = Math.min(left, visibleLeft);
    if (run.placement?.kind === "overlay" && target === run.placement.anchor) {
      floating = { left: visibleLeft, top: rect.top - 6 - 20 };
      top = Math.min(top, floating.top);
    }
  }
  if (top === Infinity) return;
  if (run.placement?.kind === "sibling" && run.label) {
    const label = view.visibleRect(run.label, run.placement.anchor.pane);
    if (label) top = Math.min(top, label.top);
  }
  return { left, top, bottom, floating };
}

function labelMargins(
  run: Run,
  computed: Computed,
  view: ReturnType<typeof geometry>,
): { host: HTMLElement; margins: Record<string, string> } | undefined {
  if (!run.label || !run.placement) return;
  const { at, kind, anchor } = run.placement;
  if (kind === "overlay") return;
  const gap = /^h[234]$/.test(localName(at)) ? 14 : 6;
  if (kind === "inside") return { host: run.label, margins: { margin: `0 0 ${gap}px` } };
  const top = Number.parseFloat(styleCall("getPropertyValue", computed(at), "margin-top")) || 0;
  const left = view.rectOf(anchor.flow).left - view.rectOf(run.label).left;
  return {
    host: run.label,
    margins: {
      "margin-left": `${left}px`,
      "margin-top": `${top}px`,
      "margin-bottom": `${top >= gap ? gap - top : gap}px`,
    },
  };
}

function redraw() {
  if (!overlay || !runs.length) return;
  const origin = bounds(overlay.host);
  const pageLeft = -window.scrollX;
  const line = (themeMode === "dark" ? palettes.dark : palettes.light).line;
  const view = geometry();
  for (const { run, box } of runs.map((run) => ({ run, box: runBounds(run, view) }))) {
    if (box?.floating) {
      if (!run.overlayLabel) {
        run.overlayLabel = labelSpan(run.revision, true);
        dom(window.Node.prototype, "appendChild", overlay.shadow, run.overlayLabel);
      }
      important(run.overlayLabel, {
        left: `${box.floating.left - origin.left}px`,
        top: `${box.floating.top - origin.top}px`,
      });
    } else if (run.overlayLabel) {
      elementCall("remove", run.overlayLabel);
      run.overlayLabel = undefined;
    }
    if (!box) {
      if (run.bar) dom(window.Node.prototype, "removeChild", overlay.shadow, run.bar);
      run.bar = undefined;
      continue;
    }
    if (!run.bar) {
      run.bar = createElement("div");
      important(run.bar, { position: "absolute", width: "2px", background: line, "pointer-events": "none" });
      dom(window.Node.prototype, "appendChild", overlay.shadow, run.bar);
    }
    important(run.bar, {
      left: `${Math.max(pageLeft, box.left - 14) - origin.left}px`,
      top: `${box.top - origin.top}px`,
      height: `${Math.max(0, box.bottom - box.top)}px`,
    });
  }
}
export function onChangeScroll(event: Event) {
  if (!observer || !runs.length || framePending) return;
  const target = read(window.Event.prototype, "target", event);
  if (!(target instanceof window.Element) || target === scroller()) return;
  framePending = true;
  requestAnimationFrame.call(window, () => {
    framePending = false;
    redraw();
  });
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
function labelToObserve(run: Run) {
  return run.placement?.kind === "inside" ? null : (run.label ?? null);
}
const computedStyles = () => memoize((el) => getComputedStyle.call(window, el));
function placeLabels(batch: Run[], computed: Computed) {
  const before = geometry();
  for (const run of batch) run.placement = labelPlacement(run, computed, before);
  for (const run of batch) insertLabel(run);
  const after = geometry();
  const margins = batch.map((run) => labelMargins(run, computed, after));
  for (const entry of margins) if (entry) important(entry.host, entry.margins);
}
function applyChanged() {
  if (observer) dom(ResizeObserverClass.prototype, "disconnect", observer);
  observed.clear();
  for (const { label } of runs) {
    if (label) elementCall("remove", label);
  }
  if (overlay) dom(window.DocumentFragment.prototype, "replaceChildren", overlay.shadow);
  runs = [];
  markedDiagrams.clear();
  panes.clear();
  if (!keptMarks.length) return;
  // Computed styles are live, including a target's margin after its label becomes its sibling.
  const computed = computedStyles();
  runs = changeRuns(computed);
  placeLabels(runs, computed);
  overlay ??= createOverlay();
  redraw();
  if (typeof ResizeObserverClass === "function" && typeof requestAnimationFrame === "function") {
    observer ??= new ResizeObserverClass(redraw);
    observe(documentElement(), 1);
    observe(body(), 1);
    for (const run of runs) {
      for (const { element, pane } of run.targets) {
        observe(element, 1);
        observe(pane, 1);
      }
      observe(labelToObserve(run), 1);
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
    const previousLabel = labelToObserve(run);
    if (run.label) elementCall("remove", run.label);
    if (run.overlayLabel) elementCall("remove", run.overlayLabel);
    run.label = run.overlayLabel = undefined;
    target.element = element;
    target.pane = marked.alternatePane;
    marked.alternatePane = previousPane;
    if (target.flow === previous) target.flow = element;
    placeLabels([run], computedStyles());
    observe(element, 1);
    observe(target.pane, 1);
    observe(labelToObserve(run), 1);
    observe(previous, -1);
    observe(previousPane, -1);
    observe(previousLabel, -1);
  }
  redraw();
}
export function changed(data: Record<string, unknown>) {
  const keys = Reflect.ownKeys(data);
  if (
    keys.length !== 3 ||
    keys.some((key) => !(["type", "parts", "marks"] as PropertyKey[]).includes(key)) ||
    !integer(data.parts) ||
    data.parts < 0 ||
    data.parts > FRAME_LIMITS.htmlPartsPerDoc ||
    !Array.isArray(data.marks) ||
    data.marks.length > data.parts
  )
    return;
  let previous = -1;
  for (const mark of data.marks as Partial<Mark>[]) {
    if (!mark || typeof mark !== "object" || Array.isArray(mark)) return;
    const prototype = Object.getPrototypeOf(mark);
    if (prototype !== null && prototype !== Object.prototype) return;
    const keys = Reflect.ownKeys(mark);
    if (
      keys.length !== 2 ||
      keys.some((key) => key !== "index" && key !== "revision") ||
      !integer(mark.index) ||
      mark.index < 0 ||
      mark.index >= data.parts ||
      mark.index <= previous ||
      !Number.isSafeInteger(mark.revision) ||
      (mark.revision as number) < 1
    )
      return;
    previous = mark.index;
  }
  keptMarks = data.parts === parts.length ? (data.marks as Mark[]) : [];
  holdPosition(applyChanged);
}
export function changeThemeMode(mode: string) {
  if (themeMode !== mode) {
    themeMode = mode;
    if (keptMarks.length) holdPosition(applyChanged);
  }
}
