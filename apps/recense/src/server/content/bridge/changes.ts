import { FRAME_LIMITS } from "@recense/contract/rules";
import { diagrams } from "./diagram-source.ts";
import {
  body,
  bounds,
  createElement,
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
type Target = { element: Element; flow: Element };
type Run = { revision: number; targets: Target[]; label?: HTMLElement; sibling?: boolean; bar?: HTMLElement };
const palettes = {
  light: { line: "oklch(0.6 0.16 295)", background: "oklch(0.97 0.02 295)", color: "oklch(0.44 0.14 295)" },
  dark: { line: "oklch(0.7 0.13 295)", background: "oklch(0.6 0.16 295 / 0.14)", color: "oklch(0.7 0.13 295)" },
};
let themeMode = "light";
let keptMarks: Mark[] = [];
let runs: Run[] = [];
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
  const image = value("background-image");
  const shadow = value("box-shadow");
  if (
    !transparent(value("background-color")) ||
    (image && image !== "none") ||
    (shadow && shadow !== "none") ||
    layouts.has(value("display"))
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
function changeRuns(computed: (element: Element) => CSSStyleDeclaration) {
  const boundary = body();
  const counts = new Map<Element, number>();
  const sections = new Set<Element>();
  for (const part of parts) {
    const heading = /^h[12]$/.test(localName(part));
    for (let el: Element | null = part as Element; el && el !== boundary; el = nodeValue("parentElement", el)) {
      counts.set(el, (counts.get(el) ?? 0) + 1);
      if (heading) sections.add(el);
    }
  }
  const widgets = new Map<Element, Element | null>();
  function outerWidget(el: Element | null): Element | null {
    if (!el || el === boundary) return null;
    const cached = widgets.get(el);
    if (cached !== undefined) return cached;
    let widget = outerWidget(nodeValue("parentElement", el));
    if (
      !widget &&
      !sections.has(el) &&
      (counts.get(el) as number) <= parts.length / 2 &&
      htmlElement(el) &&
      isBox(computed(el))
    )
      widget = el;
    widgets.set(el, widget);
    return widget;
  }
  const hosts = new Map(diagrams.map(({ pre, host }) => [pre, host]));
  const revisions = new Map(keptMarks.map(({ index, revision }) => [index, revision]));
  const blocks: { element: Element; revision: number }[] = [];
  for (const [index, part] of parts.entries()) {
    // With no enclosing widget, a part (including a widget itself) stands at its own position.
    const element = outerWidget(nodeValue("parentElement", part)) ?? hosts.get(part) ?? (part as Element);
    const revision = revisions.get(index) ?? 0;
    const previous = blocks.at(-1);
    if (previous?.element === element) previous.revision = Math.max(previous.revision, revision);
    else blocks.push({ element, revision });
  }

  const result: Run[] = [];
  let run: Run | undefined;
  for (const { element, revision } of blocks) {
    if (!revision) {
      run = undefined;
      continue;
    }
    if (run?.revision !== revision) {
      run = { revision, targets: [] };
      result.push(run);
    }
    let flow = element;
    for (let el: Element | null = element; el && el !== boundary; el = nodeValue("parentElement", el))
      if (htmlElement(el) && flowNames.has(localName(el))) flow = el;
    run.targets.push({ element, flow });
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
const insideParents = new Set([
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "colgroup",
  "details",
  "select",
  "optgroup",
  "ruby",
  "picture",
]);
const insideTargets = new Set(["summary", "caption", "legend", "td", "th"]);
function placeLabel(run: Run, computed: (element: Element) => CSSStyleDeclaration) {
  const target = (run.targets[0] as Target).element;
  const parent = nodeValue("parentElement", target) as Element;
  const name = localName(target);
  const inside = insideTargets.has(name) || insideParents.has(localName(parent));
  if (!inside && !laidOut(target)) return;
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
  const gap = /^h[1-6]$/.test(name) ? 14 : 6;
  if (inside) {
    important(host, { margin: `0 0 ${gap}px` });
    dom(window.Node.prototype, "insertBefore", target, host, nodeValue("firstChild", target));
  } else {
    dom(window.Node.prototype, "insertBefore", parent, host, target);
    const top = Number.parseFloat(styleCall("getPropertyValue", computed(target), "margin-top")) || 0;
    important(host, { "margin-top": `${top}px`, "margin-bottom": `${top >= gap ? gap - top : gap}px` });
    run.sibling = true;
  }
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
function runBounds(run: Run, rectOf: (el: Element) => DOMRect) {
  let left = Infinity,
    top: number | undefined,
    bottom = 0;
  for (const { element, flow } of run.targets) {
    if (!laidOut(element)) continue;
    const rect = rectOf(element);
    top ??= rect.top;
    bottom = rect.bottom;
    left = Math.min(left, rectOf(flow).left);
  }
  if (top === undefined) return;
  if (run.sibling && run.label && laidOut(run.label)) top = rectOf(run.label).top;
  return { left, top, bottom };
}
function redraw() {
  if (!overlay || !runs.length) return;
  const origin = bounds(overlay.host);
  const pageLeft = -window.scrollX;
  const line = (themeMode === "dark" ? palettes.dark : palettes.light).line;
  // Measure shared flow containers once and finish reading layout before moving any bars.
  const rects = new Map<Element, DOMRect>();
  const rectOf = (el: Element) => {
    let rect = rects.get(el);
    if (!rect) {
      rect = bounds(el);
      rects.set(el, rect);
    }
    return rect;
  };
  for (const { run, box } of runs.map((run) => ({ run, box: runBounds(run, rectOf) }))) {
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
export function applyChanged() {
  if (observer) dom(ResizeObserverClass.prototype, "disconnect", observer);
  for (const { label } of runs) {
    if (label) elementCall("remove", label);
  }
  if (overlay) dom(window.DocumentFragment.prototype, "replaceChildren", overlay.shadow);
  runs = [];
  if (!keptMarks.length) return;
  // Computed styles are live, including a target's margin after its label becomes its sibling.
  const styles = new Map<Element, CSSStyleDeclaration>();
  const computed = (el: Element) => {
    let style = styles.get(el);
    if (!style) {
      style = getComputedStyle.call(window, el);
      styles.set(el, style);
    }
    return style;
  };
  runs = changeRuns(computed);
  overlay ??= createOverlay();
  for (const run of runs) placeLabel(run, computed);
  redraw();
  if (typeof ResizeObserverClass === "function" && typeof requestAnimationFrame === "function") {
    const active = observer ?? new ResizeObserverClass(redraw);
    observer = active;
    const observe = (el: Element) => dom(ResizeObserverClass.prototype, "observe", active, el);
    observe(documentElement());
    observe(body());
    for (const run of runs) {
      for (const { element } of run.targets) observe(element);
      if (run.sibling && run.label) observe(run.label);
    }
  }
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
    if (keptMarks.length) applyChanged();
  }
}
