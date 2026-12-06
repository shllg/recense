import {
  body,
  bounds,
  createRange,
  documentElement,
  dom,
  elementCall,
  elementValue,
  getComputedStyle,
  htmlElement,
  integer,
  laidOut,
  localName,
  namespace,
  nodeType,
  nodeValue,
  post,
  rangeCall,
  read,
  renderedParent,
  scroller,
  styleCall,
} from "./dom.ts";
import { headings } from "./headings.ts";

type Section = { top: number; bottom: number };
type View = { sections: (Section | null)[]; heading: number | null; line: number; end: number; changed: boolean };
type Position = { heading: number | null; fraction: number };
type Step = { container: Node; before: number; moved: number };
function isShownSummary(details: Node, child: Node | null) {
  if (!child || !htmlElement(child) || localName(child) !== "summary") return false;
  for (let item = elementValue("firstElementChild", details); item; item = elementValue("nextElementSibling", item)) {
    if (htmlElement(item) && localName(item) === "summary") return item === child;
  }
  return false;
}
export function reveal(element: Node, summaryShows = false) {
  let previous: Node | null = null;
  for (let node: Node | null = element; node; node = renderedParent(node)) {
    if (htmlElement(node) && localName(node) === "details" && !(summaryShows && isShownSummary(node, previous)))
      elementCall("setAttribute", node, "open", "");
    previous = node;
  }
}
export function scroll(element: Node) {
  releasePin();
  reveal(element);
  elementCall("scrollIntoView", element, { block: "start", behavior: "instant" });
}
export const scrollTo = (top: number, container: Node = scroller()) =>
  (window.Element.prototype.scrollTo as (options: ScrollToOptions) => void).call(container, {
    top,
    behavior: "instant",
  });
const readingLine = () => Math.round(window.innerHeight / 4);
function measure(previous?: View): View {
  const line = readingLine();
  const bodyElement = body();
  const end =
    Math.max(
      elementValue("scrollHeight", documentElement()),
      bodyElement ? elementValue("scrollHeight", bodyElement) : 0,
    ) - window.scrollY;
  const sections = [];
  let heading = null,
    last = null,
    changed = !previous || previous.end !== end || previous.line !== line;
  // One visibility check and one rect per laid-out heading; no ancestor or style lookup.
  for (const [index, { element }] of headings.entries()) {
    const top = laidOut(element) ? bounds(element).top : null;
    const section = top === null ? null : { top, bottom: end };
    if (section) {
      if (last) last.bottom = section.top;
      last = section;
      if (section.top <= line) heading = index;
    }
    if (top !== (previous?.sections[index]?.top ?? null)) changed = true;
    sections.push(section);
  }
  return { sections, heading, end, line, changed };
}
const sectionHeight = (section: Section) => Math.max(1, section.bottom - section.top);
function position(view: View) {
  const section = view.heading === null ? undefined : view.sections[view.heading];
  const fraction = section ? Math.max(0, Math.min(1, (view.line - section.top) / sectionHeight(section))) : 0;
  return { heading: view.heading, fraction };
}
let positionTimer: number | undefined;
let previousView: View | undefined;
let previousPosition: Position | undefined,
  lastPosted: Position | undefined,
  pinnedPosition: Position | undefined,
  landing: Position | undefined;
let remainingSamples = 0;
let positionRequested = false;
let scrollSeen = false;
// The same heading and a fraction within 0.002 is the same position.
const samePosition = (first: Position, second: Position) =>
  first.heading === second.heading && Math.abs(first.fraction - second.fraction) <= 0.002;
export const releasePin = () => {
  pinnedPosition = undefined;
  landing = undefined;
};
function checkPosition() {
  positionTimer = undefined;
  if (!laidOut(documentElement())) {
    lastPosted = undefined;
    scrollSeen = false;
    return;
  }
  const view = measure(previousView);
  const current = position(view);
  const moved = !previousPosition || !samePosition(current, previousPosition);
  // The pin holds only while the view stays where the goto left it.
  if (pinnedPosition && !samePosition(current, landing as Position)) releasePin();
  // A scroll event restarts the budget only when the position moved since the last sample.
  if (scrollSeen && moved) remainingSamples = 5;
  scrollSeen = false;
  remainingSamples--;
  const report = pinnedPosition || current;
  if (!lastPosted || !samePosition(report, lastPosted)) {
    post({ type: "recense:position", ...report });
    lastPosted = report;
  }
  const follow = positionRequested || view.changed;
  positionRequested = false;
  previousView = view;
  previousPosition = current;
  // Follow momentum, but never let animation alone keep the timer alive.
  if (follow && remainingSamples > 0) positionTimer = window.setTimeout(checkPosition, 200);
}
export function schedulePosition() {
  positionRequested = true;
  remainingSamples = 5;
  if (positionTimer === undefined) positionTimer = window.setTimeout(checkPosition, 200);
}
export function onScroll() {
  if (positionTimer !== undefined) {
    scrollSeen = true;
    return;
  }
  if (!laidOut(documentElement())) {
    lastPosted = undefined;
    return;
  }
  // Unchanged positions start nothing, except for the first report after a hidden frame returns.
  if (lastPosted && previousPosition && samePosition(position(measure()), previousPosition)) return;
  scrollSeen = true;
  remainingSamples = 5;
  positionTimer = window.setTimeout(checkPosition, 200);
}
function offsetHeading(element: Node, top: number, distance: number, path: Step[]) {
  const start = top;
  const root = scroller();
  const move = (container: Node, target: number) => {
    const before = elementValue("scrollTop", container);
    scrollTo(target, container);
    const after = bounds(element).top;
    if (after === top) {
      scrollTo(before, container);
    } else {
      const moved = top - after;
      distance -= moved;
      top = after;
      return { container, before, moved };
    }
  };
  // Backtrack along the same scroll path: undo outer movement before inner movement.
  // Otherwise one total distance could name different layouts and invalidate the bracket.
  for (let last = path.at(-1); last && distance * last.moved < 0; last = path.at(-1)) {
    const complete = Math.abs(distance) >= Math.abs(last.moved);
    const undo = move(last.container, complete ? last.before : elementValue("scrollTop", last.container) + distance);
    if (!undo) return start - top;
    last.moved += undo.moved;
    if (complete || last.moved === 0) path.pop();
  }
  const forward = (container: Node) => {
    if (distance === 0) return;
    const step = move(container, elementValue("scrollTop", container) + distance);
    if (step) path.push(step);
  };
  for (let node = renderedParent(element); node; node = renderedParent(node))
    if (nodeType(node) === 1 && node !== root) forward(node);
  forward(root);
  return start - top;
}

export function goTo(data: Record<string, unknown>) {
  if (
    !integer(data.heading) ||
    data.heading < 0 ||
    data.heading >= headings.length ||
    typeof data.label !== "string" ||
    data.label !== headings[data.heading]?.label ||
    (data.fraction !== undefined &&
      (typeof data.fraction !== "number" || !Number.isFinite(data.fraction) || data.fraction < 0 || data.fraction > 1))
  )
    return;
  const { element } = headings[data.heading] as (typeof headings)[number];
  reveal(element);
  if (!laidOut(documentElement()) || !laidOut(element)) return;
  elementCall("scrollIntoView", element, { block: "start", behavior: "instant" });
  if (data.fraction !== undefined) {
    // Bracket the target in total measured distance from the scrollIntoView landing.
    const path: Step[] = [];
    type Sample = { total: number; fraction: number };
    let total = 0;
    let previous: Sample | undefined, lower: Sample | undefined, upper: Sample | undefined;
    for (let pass = 0; pass < 16; pass++) {
      const view = measure();
      const current = position(view);
      if (current.heading === data.heading && Math.abs(current.fraction - data.fraction) <= 0.002) break;
      const section = view.sections[data.heading];
      if (!section) break;
      const fraction = (view.line - section.top) / sectionHeight(section);
      const sample = { total, fraction };
      if (fraction < data.fraction) {
        if (!lower || total > lower.total) lower = sample;
      } else if (!upper || total < upper.total) upper = sample;
      let proposal = total + section.top - view.line + data.fraction * sectionHeight(section);
      if (previous) {
        const step = total - previous.total;
        const slope = (fraction - previous.fraction) / step;
        proposal = total + (data.fraction - fraction) / slope;
        if (!upper) proposal = total + 2 * Math.abs(step);
        else if (!lower) {
          if (!(slope > 0) || !Number.isFinite(proposal) || proposal >= upper.total)
            proposal = total - 2 * Math.abs(step);
        } else if (!(slope > 0) || !Number.isFinite(proposal) || proposal <= lower.total || proposal >= upper.total) {
          proposal = (lower.total + upper.total) / 2;
        }
      }
      previous = sample;
      const moved = offsetHeading(element, section.top, proposal - total, path);
      if (!moved) break;
      total += moved;
    }
  }
  pinnedPosition = { heading: data.heading, fraction: data.fraction ?? 0 };
  landing = position(measure());
  schedulePosition();
}
function onScrolledPath(start: Node, root: Element) {
  for (let node: Node | null = start; node; node = renderedParent(node)) {
    if (nodeType(node) === 1 && elementValue("scrollTop", node) !== 0) return true;
    if (node === root) break;
  }
  return false;
}

function scrolledHeading(current: Position, root: Element) {
  const heading = current.heading === null ? undefined : headings[current.heading];
  if (heading && onScrolledPath(heading.element, root)) return current;
}

function restoreHeading(held: Position) {
  if (held.heading !== null) goTo({ ...held, label: (headings[held.heading] as (typeof headings)[number]).label });
}

function changeAtPosition(change: () => void, held?: Position) {
  change();
  if (held) restoreHeading(held);
  schedulePosition();
}

export function holdPosition(change: () => void, changed = true) {
  const root = documentElement();
  let held: Position | undefined;
  if (changed && root && headings.length && laidOut(root)) {
    const current = position(measure());
    if (pinnedPosition && samePosition(current, landing as Position)) held = pinnedPosition;
    else held = scrolledHeading(current, root);
  }
  changeAtPosition(change, held);
}

function textAtRow(y: number) {
  const proto = window.Document.prototype;
  for (const x of [0.5, 0.25, 0.75]) {
    const left = window.innerWidth * x;
    let range: Range | null = null;
    if (typeof proto.caretPositionFromPoint === "function") {
      const caret = dom(proto, "caretPositionFromPoint", document, left, y);
      if (!caret) continue;
      const node = read(window.CaretPosition.prototype, "offsetNode", caret);
      if (nodeType(node) !== 3) continue;
      range = createRange();
      rangeCall("setStart", range, node, read(window.CaretPosition.prototype, "offset", caret));
      rangeCall("collapse", range, true);
    } else if (typeof proto.caretRangeFromPoint === "function") {
      range = dom(proto, "caretRangeFromPoint", document, left, y);
    }
    if (!range) continue;
    const node = read(window.Range.prototype, "startContainer", range);
    if (nodeType(node) !== 3 || dom(window.Node.prototype, "getRootNode", node) !== document) continue;
    const rect = rangeCall("getBoundingClientRect", range);
    if (rect.height > 0 && rect.top - rect.height <= y && rect.bottom + rect.height >= y)
      return { range, node, top: rect.top };
  }
}

function textAtReadingLine() {
  const line = readingLine();
  let anchor = textAtRow(line);
  // At most 25 rows × 3 caret calls, probing above first at each distance.
  for (let distance = 8; !anchor && distance <= 96; distance += 8)
    anchor = textAtRow(line - distance) ?? textAtRow(line + distance);
  return anchor;
}

const mediaElements = new Set(["video", "audio", "picture", "canvas", "object"]);
const svgNamespace = "http://www.w3.org/2000/svg";
function layoutElement(hit: Element) {
  if (htmlElement(hit) && mediaElements.has(localName(hit))) return hit;
  if (namespace(hit) === svgNamespace) {
    for (let node: Element | null = hit; node; node = nodeValue("parentElement", node))
      if (localName(node) === "svg" && namespace(node) === svgNamespace) return node;
  }
  if (elementValue("childElementCount", hit) === 0 && elementValue("shadowRoot", hit) === null) return hit;
}

function readingAnchor(
  root: Element,
  isLabelHost: (element: Element) => boolean,
  selectElement: (hit: Element) => Element | undefined = (hit) => hit,
) {
  const text = textAtReadingLine();
  if (text)
    return { node: text.node, top: text.top, currentTop: () => rangeCall("getBoundingClientRect", text.range).top };
  const line = readingLine();
  for (const x of [0.5, 0.25, 0.75]) {
    const hit = dom(window.Document.prototype, "elementFromPoint", document, window.innerWidth * x, line);
    if (!hit || hit === root || hit === body() || dom(window.Node.prototype, "getRootNode", hit) !== document) continue;
    if (isLabelHost(hit)) continue;
    const element = selectElement(hit);
    if (element) return { node: element, top: bounds(element).top, currentTop: () => bounds(element).top };
  }
}

function holdAnchor(change: () => void, anchor: ReturnType<typeof readingAnchor>) {
  if (anchor) {
    const scrollRoot = scroller();
    const ancestors = new Map<Element, number>();
    for (let node = renderedParent(anchor.node); node; node = renderedParent(node)) {
      if (node instanceof window.Element) ancestors.set(node, bounds(node).top);
      if (node === scrollRoot) break;
    }
    change();
    let shift = anchor.currentTop() - anchor.top;
    // Each ancestor corrects only the shift inside its box. Measure again after each scroll.
    for (const [node, top] of ancestors) {
      if (shift === 0) break;
      const boxShift = () => (node === scrollRoot ? 0 : bounds(node).top - top);
      const own = shift - boxShift();
      if (own === 0) continue;
      if (node !== scrollRoot) {
        const overflowY = styleCall("getPropertyValue", getComputedStyle.call(window, node), "overflow-y");
        if (!["auto", "scroll", "overlay"].includes(overflowY)) continue;
      }
      const before = elementValue("scrollTop", node);
      scrollTo(before + own, node);
      const after = elementValue("scrollTop", node);
      const moved = after - before;
      if (moved === 0) continue;
      shift = anchor.currentTop() - anchor.top;
      const rest = shift - boxShift();
      if (rest === 0) continue;
      // Viewport pixels per scroll pixel, using the distance the box actually scrolled.
      const ratio = (own - rest) / moved;
      if (ratio > 0 && Number.isFinite(ratio)) {
        scrollTo(after + rest / ratio, node);
        shift = anchor.currentTop() - anchor.top;
      }
    }
    return Math.abs(shift) < 1;
  }
  change();
  return false;
}

export function holdLayoutPosition(change: () => void) {
  const root = documentElement();
  if (!root || !laidOut(root)) return changeAtPosition(change);
  const current = position(measure());
  if (pinnedPosition) {
    if (samePosition(current, landing as Position)) return changeAtPosition(change, pinnedPosition);
    releasePin();
  }
  const anchor = readingAnchor(root, () => false, layoutElement);
  let fallback: Position | undefined;
  if (anchor && onScrolledPath(anchor.node, scroller())) {
    if (!holdAnchor(change, anchor)) fallback = current;
  } else {
    if (!anchor) fallback = scrolledHeading(current, root);
    change();
  }
  if (fallback && fallback.heading !== null) {
    restoreHeading(fallback);
  }
  schedulePosition();
}

// Hold the same text or element across the insertion or removal of in-flow labels.
export function holdTextPosition(change: () => void, isLabelHost: (element: Element) => boolean) {
  const root = documentElement();
  if (!root || !laidOut(root)) return holdPosition(change);
  if (pinnedPosition && !samePosition(position(measure()), landing as Position)) releasePin();
  holdAnchor(change, readingAnchor(root, isLabelHost));
  if (pinnedPosition) {
    landing = position(measure());
    pinnedPosition = landing;
  }
  schedulePosition();
}
