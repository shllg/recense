import { FRAME_LIMITS } from "@recense/contract/rules";
import { type Diagram, diagrams } from "./diagram-source.ts";
import {
  body,
  bounds,
  createElement,
  documentElement,
  dom,
  elementCall,
  elementValue,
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
type Target = { element: Element; flow: Element; clips: Element[]; diagram?: Diagram };
type Placement = { anchor: Target; at: Element; inside: boolean };
type Run = { revision: number; targets: Target[]; placement?: Placement; label?: HTMLElement; bar?: HTMLElement };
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
const markedDiagrams = new Map<Diagram, { run: Run; target: Target }>();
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

const flowNames = new Set(["ul", "ol", "menu", "dl", "blockquote", "figure", "fieldset", "details"]);
function changeRuns(computed: Computed) {
  const boundary = body();
  const frames = new Set<Element>();
  for (const part of parts) {
    if (part !== parts[0] && !/^h[12]$/.test(localName(part))) continue;
    for (
      let el: Element | null = part as Element;
      el && el !== boundary && !frames.has(el);
      el = nodeValue("parentElement", el)
    )
      frames.add(el);
  }
  const widgets = new Map<Element, Element | null>();
  function outerWidget(el: Element | null): Element | null {
    if (!el || el === boundary) return null;
    const cached = widgets.get(el);
    if (cached !== undefined) return cached;
    let widget = outerWidget(nodeValue("parentElement", el));
    if (!widget && !frames.has(el) && htmlElement(el) && isBox(computed(el))) widget = el;
    widgets.set(el, widget);
    return widget;
  }
  const byPre = new Map(diagrams.map((diagram) => [diagram.pre, diagram]));
  const revisions = new Map(keptMarks.map(({ index, revision }) => [index, revision]));
  const blocks: { element: Element; revision: number }[] = [];
  for (const [index, part] of parts.entries()) {
    // With no enclosing widget, a part (including a widget itself) stands at its own position.
    const element = outerWidget(nodeValue("parentElement", part)) ?? (part as Element);
    const revision = revisions.get(index) ?? 0;
    const previous = blocks.at(-1);
    if (previous?.element === element) previous.revision = Math.max(previous.revision, revision);
    else blocks.push({ element, revision });
  }

  const clipsChildren = memoize((el) => {
    const style = computed(el);
    return ["overflow-x", "overflow-y"].some((name) => {
      const overflow = styleCall("getPropertyValue", style, name);
      return overflow && overflow !== "visible";
    });
  });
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
    let flow = element;
    const clips: Element[] = [];
    for (let el: Element | null = element; el && el !== boundary; el = nodeValue("parentElement", el)) {
      if (htmlElement(el) && flowNames.has(localName(el))) flow = el;
      if (el !== element && clipsChildren(el)) clips.push(el);
    }
    const target = { element, flow, clips, diagram };
    run.targets.push(target);
    if (diagram) markedDiagrams.set(diagram, { run, target });
  }
  for (const run of result) run.placement = labelPlacement(run, computed, outerWidget);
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
const blockFlow = new Set(["block", "flow-root", "list-item", "inline-block", "table-cell", "table-caption"]);
function labelPlacement(
  run: Run,
  computed: Computed,
  outerWidget: (el: Element) => Element | null,
): Placement | undefined {
  const visible = run.targets.find(({ element }) => laidOut(element));
  const anchor = visible ?? (run.targets[0] as Target);
  const inFlow = (el: Element) => blockFlow.has(styleCall("getPropertyValue", computed(el), "display"));
  for (let el = anchor.element; el !== body(); ) {
    const parent = nodeValue("parentElement", el);
    if (!parent || parent === documentElement()) return;
    const name = localName(el);
    if (insideTargets.has(name) && el !== anchor.diagram?.host) return { anchor, at: el, inside: true };
    const parentName = localName(parent);
    const restricted = liftParents.has(parentName);
    const sibling = !restricted && inFlow(parent);
    if (!sibling && !restricted && inFlow(el)) {
      const diagramTarget = anchor.diagram && el === anchor.element;
      if (!diagramTarget && !/^h[1-6]$/.test(name) && !outerWidget(el)) return { anchor, at: el, inside: true };
    }

    // A closed details element hides a sibling along with the rest of its content.
    if (!visible && laidOut(parent)) {
      const folded = parentName === "details" && !elementCall("hasAttribute", parent, "open");
      if (!folded || !sibling) return;
    }
    if (sibling) return { anchor, at: el, inside: false };
    el = parent;
  }
}

function insertLabel(run: Run, { at, inside }: Placement) {
  const host = createElement("div");
  important(host, { all: "initial", display: "block" });
  const shadow = elementCall("attachShadow", host, { mode: "closed" });
  const label = createElement("span");
  const { background, color } = themeMode === "dark" ? palettes.dark : palettes.light;
  important(label, {
    display: "inline-flex",
    position: "relative",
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
  write(window.Element.prototype, "textContent", visible, `Changed in rev ${run.revision}`);
  const accessible = createElement("span");
  important(accessible, {
    position: "absolute",
    width: "1px",
    height: "1px",
    overflow: "hidden",
    clip: "rect(0 0 0 0)",
    "white-space": "nowrap",
  });
  write(window.Element.prototype, "textContent", accessible, `Changed in revision ${run.revision}`);
  for (const child of [historyIcon(), visible, accessible]) dom(window.Node.prototype, "appendChild", label, child);
  dom(window.Node.prototype, "appendChild", shadow, label);
  const parent = inside ? at : (nodeValue("parentElement", at) as Element);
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
function geometry() {
  const rectOf = memoize(bounds);
  const paddingBox = memoize((el) => {
    const rect = rectOf(el);
    const left = rect.left + elementValue("clientLeft", el);
    const top = rect.top + elementValue("clientTop", el);
    return { left, top, right: left + elementValue("clientWidth", el), bottom: top + elementValue("clientHeight", el) };
  });
  function visibleRect(element: Element, clips: Element[]) {
    if (!laidOut(element)) return;
    const rect = rectOf(element);
    let { top, bottom } = rect;
    let clipLeft = -Infinity,
      clipRight = Infinity;
    for (const el of clips) {
      const box = paddingBox(el);
      top = Math.max(top, box.top);
      bottom = Math.min(bottom, box.bottom);
      clipLeft = Math.max(clipLeft, box.left);
      clipRight = Math.min(clipRight, box.right);
      if (bottom <= top || Math.min(rect.right, clipRight) <= Math.max(rect.left, clipLeft)) return;
    }
    return { top, bottom, clipLeft };
  }
  return { rectOf, visibleRect };
}

function runBounds(run: Run, view: ReturnType<typeof geometry>) {
  let left = Infinity,
    top = Infinity,
    bottom = -Infinity;
  for (const { element, flow, clips } of run.targets) {
    const rect = view.visibleRect(element, clips);
    if (!rect) continue;
    top = Math.min(top, rect.top);
    bottom = Math.max(bottom, rect.bottom);
    left = Math.min(left, Math.max(view.rectOf(flow).left, rect.clipLeft));
  }
  if (top === Infinity) return;
  if (run.placement && !run.placement.inside && run.label) {
    const label = view.visibleRect(run.label, run.placement.anchor.clips);
    if (label) top = Math.min(top, label.top);
  }
  return { left, top, bottom };
}

function labelMargins(
  run: Run,
  computed: Computed,
  view: ReturnType<typeof geometry>,
): { host: HTMLElement; margins: Record<string, string> } | undefined {
  if (!run.label || !run.placement) return;
  const { at, inside, anchor } = run.placement;
  if (inside) return { host: run.label, margins: { margin: "0 0 6px" } };
  const gap = /^h[234]$/.test(localName(at)) ? 14 : 6;
  const top = Number.parseFloat(styleCall("getPropertyValue", computed(at), "margin-top")) || 0;
  const left = runBounds(run, view)?.left ?? view.rectOf(anchor.flow).left;
  return {
    host: run.label,
    margins: {
      "margin-left": `${Math.min(0, left - view.rectOf(run.label).left)}px`,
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
function applyChanged() {
  if (observer) dom(ResizeObserverClass.prototype, "disconnect", observer);
  for (const { label } of runs) {
    if (label) elementCall("remove", label);
  }
  if (overlay) dom(window.DocumentFragment.prototype, "replaceChildren", overlay.shadow);
  runs = [];
  markedDiagrams.clear();
  if (!keptMarks.length) return;
  // Computed styles are live, including a target's margin after its label becomes its sibling.
  const computed = memoize((el) => getComputedStyle.call(window, el));
  runs = changeRuns(computed);

  overlay ??= createOverlay();
  for (const run of runs) if (run.placement) insertLabel(run, run.placement);

  const view = geometry();
  const margins = runs.map((run) => labelMargins(run, computed, view));
  for (const entry of margins) if (entry) important(entry.host, entry.margins);
  redraw();
  if (typeof ResizeObserverClass === "function" && typeof requestAnimationFrame === "function") {
    const active = observer ?? new ResizeObserverClass(redraw);
    observer = active;
    const observed = new Set<Element>([documentElement(), body()]);
    for (const run of runs) {
      for (const { element, clips } of run.targets) {
        observed.add(element);
        for (const clip of clips) observed.add(clip);
      }
      if (!run.placement?.inside && run.label) observed.add(run.label);
    }
    for (const el of observed) dom(ResizeObserverClass.prototype, "observe", active, el);
  }
}
export function diagramChanged(diagram: Diagram) {
  if (!runs.length) return;
  const marked = markedDiagrams.get(diagram);
  const element = diagram.host ?? (diagram.pre as Element);
  if (marked && marked.target.element !== element) {
    const { run, target } = marked;
    const previous = target.element;
    target.element = element;
    if (target.flow === previous) target.flow = element;
    if (observer) {
      dom(ResizeObserverClass.prototype, "unobserve", observer, previous);
      dom(ResizeObserverClass.prototype, "observe", observer, element);
    }
    // A lifted label already precedes the shared ancestor of the pre and host.
    const place = run.placement;
    if (place?.anchor === target && !place.inside && place.at === previous && run.label) {
      place.at = element;
      if (nodeValue("previousSibling", element) !== run.label)
        dom(window.Node.prototype, "insertBefore", nodeValue("parentElement", element) as Element, run.label, element);
      important(run.label, { "margin-left": "0px" });
      const entry = labelMargins(run, (el) => getComputedStyle.call(window, el), geometry());
      if (entry) important(entry.host, entry.margins);
    }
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
