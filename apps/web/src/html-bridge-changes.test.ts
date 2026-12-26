// @vitest-environment node
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { LIMITS } from "@recense/contract";
import {
  type DOMRect,
  type Element,
  type HTMLDivElement,
  type HTMLElement,
  type HTMLSpanElement,
  type Node,
  type Range,
  type ShadowRoot,
  Window,
} from "happy-dom";
import dynamicIconImports from "lucide-react/dynamicIconImports.mjs";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { HTML_PART_TAGS, htmlPartTexts } from "../../../packages/core/src/html-parts.ts";
import { parseDocHtml } from "../../../packages/core/src/place/html.ts";
import { normalizeText } from "../../../packages/core/src/render/normalize.ts";

const corpus: { name: string; old: string; new: string }[] = JSON.parse(
  readFileSync(new URL("../../../packages/core/src/place/corpus/html.json", import.meta.url), "utf8"),
);
const source = readFileSync(new URL("../../recense/src/server/content/bridge.gen.ts", import.meta.url), "utf8");
const script = runInNewContext(`${source.replace("export const", "const")}; BRIDGE_SOURCE;`);
const windows: Window[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const window of windows.splice(0)) await window.happyDOM.close();
});

function required<T>(value: T | null | undefined): T {
  if (value == null) throw new Error("Missing fixture element");
  return value;
}

function bridge(html: string, prepare?: (window: Window) => void) {
  const window = new Window({
    url: `http://127.0.0.1:3636/content/${"k".repeat(43)}${"a".repeat(32)}/docs/seed.html`,
    settings: { enableJavaScriptEvaluation: false },
  });
  windows.push(window);
  window.document.write(html);
  // Browser Node.textContent includes elements; happy-dom implements it on Element instead.
  const textContent = Object.getOwnPropertyDescriptor(window.Element.prototype, "textContent")?.get;
  if (!textContent) throw new Error("missing textContent getter");
  vi.spyOn(window.Node.prototype, "textContent", "get").mockImplementation(function (this: Element) {
    return textContent.call(this);
  });
  // happy-dom lacks assignedSlot; browsers return null for an unslotted element or text node.
  for (const prototype of [window.Element.prototype, window.Text.prototype])
    if (!("assignedSlot" in prototype))
      Object.defineProperty(prototype, "assignedSlot", { configurable: true, get: () => null });
  // The bridge reads geometry from Element, which happy-dom puts on HTMLElement.
  for (const name of ["clientWidth", "clientHeight", "clientLeft", "clientTop"] as const) {
    const metric = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, name);
    if (metric && !(name in window.Element.prototype)) {
      Object.defineProperty(window.Element.prototype, name, metric);
      onTestFinished(() => {
        Reflect.deleteProperty(window.Element.prototype, name);
      });
    }
  }
  const post = vi.fn();
  const parent = { postMessage: post };
  Object.defineProperty(window, "parent", { value: parent });
  const shadows = vi.spyOn(window.Element.prototype, "attachShadow");
  const setStyle = vi.spyOn(window.CSSStyleDeclaration.prototype, "setProperty");
  const rects = new Map<Element, DOMRect>();
  const rect = (element: Element, left: number, top: number, height: number, width = 100) =>
    rects.set(element, new window.DOMRect(left, top, width, height));
  const measure = vi.spyOn(window.Element.prototype, "getBoundingClientRect").mockImplementation(function (
    this: Element,
  ) {
    return rects.get(this) ?? new window.DOMRect(0, 0, 100, 20);
  });
  const hidden = new Set<Element>();
  vi.spyOn(window.Element.prototype, "checkVisibility").mockImplementation(function (this: Element) {
    return !hidden.has(this);
  });
  prepare?.(window);
  runInNewContext(script, {
    window,
    document: window.document,
    CSSStyleSheet: window.CSSStyleSheet,
    // Message data in this harness comes from this realm, as it does after a browser's structured clone.
    Object,
    Intl,
  });
  window.document.dispatchEvent(new window.Event("DOMContentLoaded"));
  expect(post).toHaveBeenCalledWith({ type: "recense:ready" }, "*");
  const message = (data: unknown, sender: unknown = parent) =>
    window.dispatchEvent(new window.MessageEvent("message", { data, source: sender as Window }));
  const select = (element: Element) => {
    const range = window.document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    window.document.dispatchEvent(new window.Event("mouseup"));
    return post.mock.calls.findLast(([data]) => data.type === "recense:anchor")?.[0];
  };
  const rootOf = (host: Element) =>
    shadows.mock.results[shadows.mock.instances.indexOf(host)]?.value as ShadowRoot | undefined;
  const overlay = () => window.document.querySelector<HTMLElement>("html > div[aria-hidden=true]");
  const marked = () => {
    const host = overlay();
    return Array.from((host && rootOf(host)?.querySelectorAll<HTMLDivElement>("div")) || []);
  };
  const labelSpan = (host: Element) => rootOf(host)?.querySelector<HTMLSpanElement>("span");
  const labels = () =>
    shadows.mock.instances.filter(
      (host): host is HTMLDivElement =>
        host instanceof window.HTMLDivElement &&
        host.ownerDocument === window.document &&
        host.parentElement !== window.document.documentElement &&
        host.isConnected &&
        !!labelSpan(host),
    );
  const labelText = (host: Element) => labelSpan(host)?.querySelector("span[aria-hidden]")?.textContent;
  const query = (selector: string) => required(window.document.querySelector<HTMLElement>(selector));
  const mark = (parts: number, ...indices: number[]) =>
    message({
      type: "recense:changed",
      parts,
      marks: indices.map((index) => ({ index, revision: 2 })),
    });
  return {
    window,
    post,
    message,
    select,
    marked,
    labels,
    labelSpan,
    labelText,
    rootOf,
    shadows,
    setStyle,
    query,
    mark,
    measure,
    rect,
    hidden,
    overlay,
  };
}

const partTags = new Set(HTML_PART_TAGS);
function ownText(element: Element): string {
  const text: string[] = [];
  const visit = (node: Node) => {
    if (node.nodeType === 3) text.push(node.textContent);
    else if (node.nodeType === 1) {
      const child = node as Element;
      if (["script", "style", "template", "noscript"].includes(child.localName)) return;
      if (child.namespaceURI === "http://www.w3.org/1999/xhtml" && partTags.has(child.localName)) return;
      for (const descendant of child.childNodes) visit(descendant);
    }
  };
  for (const child of element.childNodes) visit(child);
  return normalizeText(text.join(""));
}

type Bridge = ReturnType<typeof bridge>;
const light = { line: "oklch(0.6 0.16 295)", background: "oklch(0.97 0.02 295)", text: "oklch(0.44 0.14 295)" };
const darkColors = {
  line: "oklch(0.7 0.13 295)",
  background: "oklch(0.6 0.16 295 / 0.14)",
  text: "oklch(0.7 0.13 295)",
};

// happy-dom drops OKLCH and some CSS shorthands. Check the actual inline writes on each element.
function expectStyles(b: Bridge, element: HTMLElement, properties: Record<string, string>) {
  const calls = b.setStyle.mock.calls.filter((_, i) => b.setStyle.mock.contexts[i] === element.style);
  for (const [name, value] of Object.entries(properties)) {
    expect(calls.findLast(([key]) => key === name)).toEqual([name, value, "important"]);
  }
}
function expectMarkColors(b: Bridge, colors: typeof light) {
  for (const bar of b.marked()) expectStyles(b, bar, { background: colors.line });
  for (const host of b.labels())
    expectStyles(b, required(b.labelSpan(host)), { background: colors.background, color: colors.text });
}

function expectLabelTargets(b: Bridge, expected: string[]) {
  expect(b.marked()).toHaveLength(expected.length);
  expect(b.labels().map((host) => ownText(required(host.parentElement)))).toEqual(expected);
}

function expectPartOrder(html: string, expected: string[]) {
  // Give every part its own run.
  const b = bridge(html);
  const elements = [...b.window.document.body.querySelectorAll(HTML_PART_TAGS.join(","))];
  for (const [index, element] of elements.entries()) b.rect(element, 40, 30 * index + 30, 20);
  b.message({
    type: "recense:changed",
    parts: expected.length,
    marks: expected.map((_, index) => ({ index, revision: index + 1 })),
  });
  const targets = b.marked().map((bar) => {
    const bottom = Number.parseFloat(bar.style.top) + Number.parseFloat(bar.style.height);
    return required(elements[(bottom - 50) / 30]);
  });
  expect(targets.map(ownText)).toEqual(expected);
}

test.each([
  ...corpus.flatMap((entry) => [
    { name: `${entry.name} old`, html: entry.old },
    { name: `${entry.name} new`, html: entry.new },
  ]),
  { name: "nested own text", html: "<ul><li><p>First</p></li><li>Own<ul><li>Nested</li></ul> tail</li></ul>" },
  { name: "inline and body text", html: "Dropped<span>too</span><div>A <b>bold</b> bit</div><p> </p>" },
  { name: "parent starts first", html: "<section><p>Child</p>Parent tail</section><p>Cafe\u0301\u0085seed</p>" },
  { name: "FEFF-only part", html: "<p>&#xfeff;</p><p>Changed</p>" },
  { name: "FEFF with whitespace and leading FEFF", html: "<p> &#xfeff; </p><p>&#xfeff;Lead</p>" },
  { name: "table parts", html: "<table><caption>Caption</caption><tr><th>Head</th><td>Cell</td></tr></table>" },
  // SVG scripts stay in core tests: happy-dom drops following SVG nodes when script evaluation is disabled.
  { name: "foreign content", html: "<div>Own<svg><text> SVG</text></svg></div>" },
])("bridge parts match core: $name", ({ html }) => {
  expectPartOrder(html, htmlPartTexts(parseDocHtml(html)));
});

test("changed paragraphs around a heading both receive marks", () => {
  const b = bridge("<p>Changed before</p><h2>Heading</h2><p>Changed after</p>");
  b.message({
    type: "recense:changed",
    parts: 3,
    marks: [
      { index: 0, revision: 2 },
      { index: 2, revision: 2 },
    ],
  });
  expectLabelTargets(b, ["Changed before", "Changed after"]);
  expect(b.labels().map(b.labelText)).toEqual(["Changed in rev 2", "Changed in rev 2"]);
});

test("every core part tag is marked in order, including inline text in a part", () => {
  const samples = HTML_PART_TAGS.map((tag) => {
    const element = `<${tag}>Part ${tag}</${tag}>`;
    switch (tag) {
      case "li":
        return `<ul>${element}</ul>`;
      case "dt":
      case "dd":
        return `<dl>${element}</dl>`;
      case "td":
      case "th":
        return `<table><tbody><tr>${element}</tr></tbody></table>`;
      case "caption":
        return `<table>${element}</table>`;
      case "legend":
        return `<fieldset>${element}</fieldset>`;
      case "summary":
        return `<details>${element}</details>`;
      case "figcaption":
        return `<figure>${element}</figure>`;
      default:
        return element;
    }
  });
  const html = `${samples.join("")}<p>With <span>inline</span> <b>bold</b> <a>link</a></p>`;
  const expected = htmlPartTexts(parseDocHtml(html));
  expect(expected).toEqual([...HTML_PART_TAGS.map((tag) => `Part ${tag}`), "With inline bold link"]);
  expectPartOrder(html, expected);
});

test.each(["recense", "custom"])("%s pages mark changed and added paragraphs with isolated labels", (look) => {
  const b = bridge(
    `<meta name="recense-look" content="${look}"><p>Stable</p><p>Changed</p><p>Stable too</p><p>Added</p>`,
  );
  // Reading the sheets materializes happy-dom's lazy layout-fallback sheet before we watch writes.
  const sheets = b.window.document.styleSheets;
  const replaceSync = vi.spyOn(b.window.CSSStyleSheet.prototype, "replaceSync");
  expect(b.marked()).toEqual([]);
  b.message({
    type: "recense:changed",
    parts: 4,
    marks: [
      { index: 1, revision: 2 },
      { index: 3, revision: 2 },
    ],
  });
  expectLabelTargets(b, ["Changed", "Added"]);
  expect(b.labels().map(b.labelText)).toEqual(["Changed in rev 2", "Changed in rev 2"]);
  for (const host of b.labels()) {
    expect(host.shadowRoot).toBeNull();
    expect(host.childNodes).toHaveLength(0);
    expect(host.parentElement?.firstChild).toBe(host);
    expect(host.style.getPropertyPriority("display")).toBe("important");
  }
  expect(b.shadows.mock.calls.every(([options]) => options.mode === "closed")).toBe(true);
  expectMarkColors(b, light);
  expect(b.window.document.styleSheets).toEqual(sheets);
  expect(replaceSync).not.toHaveBeenCalled();
});

test("doc CSS does not change the inline line, palette or label styles", () => {
  const b = bridge(`<html data-theme="dark"><head><style>
    :root { --changed-line: transparent; --changed-bg: transparent; --changed-fg: transparent; }
    html > div, div, * { position: fixed !important; left: 99px !important; color: red !important; }
    html > div, div { display: none !important; background: red !important; margin: 99px !important; }
    </style></head><body><p>Changed</p></body></html>`);
  b.message({ type: "recense:changed", parts: 1, marks: [{ index: 0, revision: 2 }] });
  expectLabelTargets(b, ["Changed"]);
  expect(b.labels().map(b.labelText)).toEqual(["Changed in rev 2"]);
  expectMarkColors(b, light);
  for (const host of b.labels()) {
    expect(host.style.getPropertyValue("all")).toBe("initial");
    expect(host.style.getPropertyPriority("all")).toBe("important");
    expect(host.style.getPropertyValue("display")).toBe("block");
    expect(host.style.getPropertyPriority("display")).toBe("important");
    expectStyles(b, host, { margin: "0 0 6px" });
    expect(host.shadowRoot).toBeNull();
  }
  const overlay = required(b.overlay());
  expect(overlay.previousElementSibling).toBe(b.window.document.body);
  expect(overlay.shadowRoot).toBeNull();
  expectStyles(b, overlay, {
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
  expectStyles(b, required(b.marked()[0]), {
    position: "absolute",
    width: "2px",
    left: "0px",
    "pointer-events": "none",
  });
  expect(b.window.document.adoptedStyleSheets).toEqual([]);
});

test.each(["", "important"])("applying and clearing marks preserves inline box-shadow (priority: %s)", (priority) => {
  const b = bridge(`<p style="box-shadow: 1px 2px 3px 4px #123456${priority ? " !important" : ""}">One</p><p>Two</p>`);
  const paragraphs = Array.from(b.window.document.querySelectorAll<HTMLElement>("p"));
  const before = paragraphs.map((element) => ({
    value: element.style.getPropertyValue("box-shadow"),
    priority: element.style.getPropertyPriority("box-shadow"),
  }));
  expect(before[0]?.value).not.toBe("");
  expect(before[0]?.priority).toBe(priority);
  for (const revision of [2, 3]) {
    b.message({ type: "recense:changed", parts: 2, marks: [0, 1].map((index) => ({ index, revision })) });
    expect(b.marked()).toHaveLength(1);
    expect(
      paragraphs.map((element) => ({
        value: element.style.getPropertyValue("box-shadow"),
        priority: element.style.getPropertyPriority("box-shadow"),
      })),
    ).toEqual(before);
    expectMarkColors(b, light);
  }
  b.message({ type: "recense:changed", parts: 2, marks: [] });
  expect(b.marked()).toEqual([]);
  expect(b.labels()).toEqual([]);
  expect(
    paragraphs.map((element) => ({
      value: element.style.getPropertyValue("box-shadow"),
      priority: element.style.getPropertyPriority("box-shadow"),
    })),
  ).toEqual(before);
  expect(paragraphs[1]?.getAttribute("style") ?? "").not.toContain("box-shadow");
});

test.each([false, true])("marks follow valid theme messages (theme first: %s)", (themeFirst) => {
  const b = bridge("<p>Changed</p>");
  const dark = { type: "recense:theme", mode: "dark", scales: {}, tokens: {} };
  if (themeFirst) b.message(dark);
  b.message({ type: "recense:changed", parts: 1, marks: [{ index: 0, revision: 2 }] });
  expect(b.marked()).toHaveLength(1);
  expect(b.labels().map(b.labelText)).toEqual(["Changed in rev 2"]);
  if (!themeFirst) {
    expectMarkColors(b, light);
    b.message(dark);
  }
  expectMarkColors(b, darkColors);
  const darkLabel = b.labels()[0];
  b.message({ ...dark, mode: "light", tokens: { bad: "url(x)" } });
  b.message({ ...dark, mode: "light" }, {});
  expect(b.labels()).toEqual([darkLabel]);
  expectMarkColors(b, darkColors);
  b.message({ ...dark, mode: "light" });
  expectMarkColors(b, light);
  expect(b.labels().map(b.labelText)).toEqual(["Changed in rev 2"]);
  expect(darkLabel?.parentNode).toBeNull();
});

test("consecutive marks share a label only within the same revision", () => {
  const b = bridge("<p>One</p><p>Two</p><p>Three</p><p>Four</p><p>Five</p>");
  b.message({
    type: "recense:changed",
    parts: 5,
    marks: [
      { index: 0, revision: 2 },
      { index: 1, revision: 2 },
      { index: 2, revision: 3 },
      { index: 4, revision: 3 },
    ],
  });
  expect(b.marked()).toHaveLength(3);
  expect(b.labels().map(b.labelText)).toEqual(["Changed in rev 2", "Changed in rev 3", "Changed in rev 3"]);
});

test("new messages replace marks, empty marks and count mismatches clear them", () => {
  const b = bridge("<p>One</p><p>Two</p>");
  b.message({ type: "recense:changed", parts: 2, marks: [{ index: 0, revision: 2 }] });
  const oldLabel = b.labels()[0];
  b.message({ type: "recense:changed", parts: 2, marks: [{ index: 1, revision: 3 }] });
  expectLabelTargets(b, ["Two"]);
  expect(b.labels().map(b.labelText)).toEqual(["Changed in rev 3"]);
  expect(oldLabel?.parentNode).toBeNull();
  b.message({ type: "recense:changed", parts: 2, marks: [] });
  expect(b.marked()).toEqual([]);
  expect(b.labels()).toEqual([]);
  b.message({ type: "recense:changed", parts: 2, marks: [{ index: 0, revision: 2 }] });
  b.message({ type: "recense:changed", parts: 3, marks: [{ index: 2, revision: 3 }] });
  expect(b.marked()).toEqual([]);
  expect(b.labels()).toEqual([]);
  expect(b.window.document.adoptedStyleSheets).toHaveLength(0);
});

test("invalid messages and non-parent sources leave the previous marks untouched", () => {
  const b = bridge("<p>One</p><p>Two</p>");
  const good = { type: "recense:changed", parts: 2, marks: [{ index: 0, revision: 2 }] };
  b.message(good);
  expectLabelTargets(b, ["One"]);
  const label = b.labels()[0];
  const bad = [
    { ...good, level: undefined, marks: [] },
    { ...good, extra: true },
    { ...good, level: "off", extra: true },
    ...[null, 0, {}, ["quiet"], "FULL", "<img onerror='bad'>"].map((level) => ({ ...good, level })),
    { ...good, level: "quiet", marks: [{ index: 0, revision: "<svg>" }] },
    { ...good, parts: -1 },
    { ...good, parts: 2.5 },
    { ...good, parts: LIMITS.htmlPartsPerDoc + 1 },
    { ...good, marks: {} },
    {
      ...good,
      marks: [
        { index: 1, revision: 3 },
        { index: 0, revision: 3 },
      ],
    },
    {
      ...good,
      marks: [
        { index: 0, revision: 3 },
        { index: 0, revision: 3 },
      ],
    },
    { ...good, marks: [{ index: 2, revision: 3 }] },
    { ...good, marks: [{ index: 0.5, revision: 3 }] },
    { ...good, marks: [{ index: 0, revision: 1.5 }] },
    { ...good, marks: [{ index: 0, revision: 0 }] },
    { ...good, marks: [{ index: 0, revision: Number.MAX_SAFE_INTEGER + 1 }] },
    { ...good, marks: [{ index: 0, revision: 3, extra: true }] },
    { ...good, marks: [Object.assign(new Date(), { index: 0, revision: 3 })] },
    { ...good, marks: [Object.assign(Object.create({ inherited: true }), { index: 0, revision: 3 })] },
    { ...good, marks: [null] },
    { ...good, marks: Array(1) },
    { ...good, marks: Array.from({ length: 3 }, (_, index) => ({ index, revision: 3 })) },
  ];
  for (const data of bad) {
    b.message(data);
    expectLabelTargets(b, ["One"]);
    expect(b.labels()).toEqual([label]);
  }
  b.message({ ...good, marks: [] }, {});
  expect(b.labels()).toEqual([label]);
});

function answered(index: number, quote: string, on = 1, resolved = false) {
  return {
    threadId: `00000000-0000-4000-8000-00000000000${index}`,
    quote,
    prefix: "",
    suffix: "",
    asked: { on, resolved },
  };
}

test("labels count matching passages and follow the first unresolved in document order as answers change", () => {
  const b = bridge("<p>First line</p><p>Second line</p><p>Last line</p>");
  b.mark(3, 0, 1, 2);
  const first = answered(1, "First", 1, true);
  const second = answered(2, "Second");
  const last = answered(3, "Last");
  const click = (expected: string, count: number, ...anchors: unknown[]) => {
    b.message({ type: "recense:highlight", anchors });
    const button = required(b.rootOf(required(b.labels()[0]))?.querySelector("button"));
    expect(button.getAttribute("aria-label")).toBe(
      `Changed in revision 2. Show the first of ${count} comments that asked for this change`,
    );
    button.click();
    expect(b.post).toHaveBeenLastCalledWith({ type: "recense:thread-click", threadId: expected }, "*");
  };
  click(second.threadId, 3, last, second, first);
  click(last.threadId, 3, last, answered(2, "Second", 1, true), first);
  click(first.threadId, 3, answered(3, "Last", 1, true), answered(2, "Second", 1, true), first);
  click(first.threadId, 2, answered(2, "Second", 1, true), first);
});

test.each(["marks", "highlights"])(
  "linked labels use the first eligible passage in document order with %s first",
  (first) => {
    const b = bridge("<p>Before</p><p>First line</p><p>Second line</p><h2>Reading</h2><h2>Next</h2>");
    const position = readingPosition(b, () => 300 + b.labels().length * 26);
    const early = answered(1, "First");
    const late = answered(2, "Second");
    const highlight = (...anchors: unknown[]) => b.message({ type: "recense:highlight", anchors });
    if (first === "marks") b.mark(5, 1, 2);
    highlight(answered(3, "Before"), late, answered(4, "First line", 2), early);
    if (first === "highlights") b.mark(5, 1, 2);
    const button = () => b.rootOf(required(b.labels()[0]))?.querySelector("button");
    const linked = required(button());
    expect(linked.type).toBe("button");
    expect(linked.getAttribute("aria-label")).toContain("Changed in revision 2");
    expect(linked.textContent).toContain("Changed in rev 2");
    expect(position()).toEqual({ scroll: 326, fraction: 0.25 });
    b.message({ type: "recense:show-thread", threadId: late.threadId, reveal: false });
    highlight(late, answered(1, "First", 0));
    expect(button()).toBe(linked);
    linked.click();
    const clicks = () => b.post.mock.calls.filter(([data]) => data.type === "recense:thread-click");
    expect(clicks()).toEqual([[{ type: "recense:thread-click", threadId: early.threadId }, "*"]]);
    highlight(answered(1, "First", 2), late);
    required(button()).click();
    expect(clicks().at(-1)?.[0].threadId).toBe(late.threadId);
    b.mark(5, 1);
    expect(button()).toBeNull();
    highlight(early);
    expect(button()).toBeTruthy();
    highlight();
    expect(button()).toBeNull();
    expect(b.labelText(required(b.labels()[0]))).toBe("Changed in rev 2");
    expect(position()).toEqual({ scroll: 326, fraction: 0.25 });
  },
);

test("a change label reveals the distant passage before posting the click", () => {
  const scroll = vi.fn();
  const b = bridge("<p>Start</p><details><summary>More</summary><p>Seeds</p></details>", (window) => {
    vi.spyOn(window.Element.prototype, "scrollTo").mockImplementation(scroll);
    const metrics = window.Element.prototype as typeof window.HTMLElement.prototype;
    vi.spyOn(metrics, "clientWidth", "get").mockReturnValue(320);
    vi.spyOn(metrics, "clientHeight", "get").mockReturnValue(400);
    vi.spyOn(window.Range.prototype, "getBoundingClientRect").mockReturnValue(new window.DOMRect(10, 1200, 40, 20));
  });
  const anchor = answered(1, "Seeds");
  b.message({ type: "recense:highlight", anchors: [anchor] });
  b.mark(3, 0, 1, 2);
  const button = required(b.rootOf(required(b.labels()[0]))?.querySelector("button"));
  b.post.mockClear();
  scroll.mockClear();
  button.click();
  expect(b.query("details").hasAttribute("open")).toBe(true);
  expect(scroll).toHaveBeenCalledExactlyOnceWith({ left: 0, top: 820, behavior: "instant" });
  expect(scroll).toHaveBeenCalledBefore(b.post);
  expect(b.post).toHaveBeenCalledWith({ type: "recense:thread-click", threadId: anchor.threadId }, "*");
});

test("an unlinked label inside a doc link still navigates as anchors and marks change", () => {
  const b = bridge('<a href="other.html"><p>Seeds</p><p>Leaves</p></a>', (window) => {
    vi.spyOn(window.Node.prototype, "baseURI", "get").mockReturnValue(window.location.href);
  });
  const anchor = answered(1, "Seeds");
  b.message({ type: "recense:docs", paths: ["docs/other.html"] });
  const clickLabel = (linked: boolean) => {
    const shadow = required(b.rootOf(required(b.labels()[0])));
    const label = required(shadow.querySelector(linked ? "button" : "span"));
    b.post.mockClear();
    label.dispatchEvent(new b.window.MouseEvent("click", { bubbles: true, cancelable: true, composed: true }));
    expect(b.post).toHaveBeenCalledExactlyOnceWith(
      linked
        ? { type: "recense:thread-click", threadId: anchor.threadId }
        : { type: "recense:navigate", path: "docs/other.html", fragment: "" },
      "*",
    );
  };
  b.mark(2, 0);
  clickLabel(false);
  b.message({ type: "recense:highlight", anchors: [anchor] });
  clickLabel(true);
  b.mark(2, 1);
  clickLabel(false);
  b.mark(2, 0);
  clickLabel(true);
  b.message({ type: "recense:highlight", anchors: [] });
  clickLabel(false);
});

test("a label inside a link only opens its thread and cancels native navigation", () => {
  const b = bridge('<a href="other.html"><p>Seeds</p></a>', (window) => {
    vi.spyOn(window.Node.prototype, "baseURI", "get").mockReturnValue(window.location.href);
  });
  const anchor = answered(1, "Seeds");
  b.message({ type: "recense:docs", paths: ["docs/other.html"] });
  b.query("a").click();
  expect(b.post).toHaveBeenCalledWith(expect.objectContaining({ type: "recense:navigate" }), "*");
  b.message({ type: "recense:highlight", anchors: [anchor] });
  b.mark(1, 0);
  b.message({ type: "recense:show-thread", threadId: anchor.threadId, reveal: false });
  const button = required(b.rootOf(required(b.labels()[0]))?.querySelector("button"));
  b.post.mockClear();
  const click = new b.window.MouseEvent("click", { bubbles: true, cancelable: true, composed: true });
  button.dispatchEvent(click);
  expect(click.defaultPrevented).toBe(true);
  expect(b.post).toHaveBeenCalledExactlyOnceWith({ type: "recense:thread-click", threadId: anchor.threadId }, "*");
  const middle = new b.window.MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true, composed: true });
  button.dispatchEvent(middle);
  expect(middle.defaultPrevented).toBe(true);
  expect(b.post).toHaveBeenCalledOnce();
});

test("only the button of a linked Full label takes pointer input across its row", () => {
  const b = bridge("<p>Seeds</p>");
  b.mark(1, 0);
  const plain = required(b.labels()[0]);
  expect(plain.style.pointerEvents).toBe("");
  expect(required(b.labelSpan(plain)).style.pointerEvents).toBe("");
  b.message({ type: "recense:highlight", anchors: [answered(1, "Seeds")] });
  const linked = required(b.labels()[0]);
  expectStyles(b, linked, { "pointer-events": "none" });
  expectStyles(b, required(b.rootOf(linked)?.querySelector("button")), { "pointer-events": "auto" });
});

function coarsePointer(window: Window) {
  const match = window.matchMedia.bind(window);
  vi.spyOn(window, "matchMedia").mockImplementation((query) => {
    const media = match(query);
    Object.defineProperty(media, "matches", { value: query === "(pointer: coarse)" });
    return media;
  });
}

test("Full labels measure together and fit their 40px hit areas at the document top", () => {
  const b = bridge("<p>Seeds</p><p>Leaves</p><p>Flowers</p>", coarsePointer);
  const anchors = [answered(1, "Seeds"), answered(2, "Leaves"), answered(3, "Flowers")];
  b.message({ type: "recense:highlight", anchors });
  // The last label is at the viewport top only because the document scrolled.
  b.window.document.documentElement.scrollTop = 80;
  const tops = [0, 7, 80];
  const measure = required(b.measure.getMockImplementation());
  b.measure.mockImplementation(function (this: Element) {
    if (this.localName !== "button") return measure.call(this);
    const index = b.labels().findIndex((host) => b.rootOf(host)?.querySelector("button") === this);
    return new b.window.DOMRect(0, required(tops[index]) - b.window.scrollY, 100, 20);
  });
  const marks = tops.map((_, index) => ({ index, revision: index + 2 }));
  b.message({ type: "recense:changed", parts: 3, marks });
  const buttons = b.labels().map((host) => required(b.rootOf(host)?.querySelector("button")));
  expect(buttons).toHaveLength(3);
  const hits = buttons.map((button, index) => {
    expectStyles(b, button, { height: "20px" });
    const hit = required(button.querySelector<HTMLSpanElement>("span:last-child[aria-hidden]"));
    expectStyles(b, hit, {
      position: "absolute",
      left: "0",
      right: "0",
      height: "40px",
      bottom: required(["-20px", "-13px", "-6px"][index]),
    });
    return hit;
  });
  const reads = b.measure.mock.invocationCallOrder.filter((_, i) =>
    buttons.some((button) => b.measure.mock.contexts[i] === button),
  );
  const writes = b.setStyle.mock.invocationCallOrder.filter(
    (_, i) =>
      b.setStyle.mock.calls[i]?.[0] === "bottom" && hits.some((hit) => hit.style === b.setStyle.mock.contexts[i]),
  );
  expect(reads).toHaveLength(3);
  expect(Math.max(...reads)).toBeLessThan(Math.min(...writes));
  required(hits[0]).click();
  expect(b.post).toHaveBeenCalledWith({ type: "recense:thread-click", threadId: anchors[0]?.threadId }, "*");
});

test("a Quiet label keeps its 40px hit area inside the frame as it reaches the top", () => {
  const b = bridge("<p>Seeds</p>", coarsePointer);
  b.message({ type: "recense:changed", parts: 1, marks: [{ index: 0, revision: 2 }], level: "quiet" });
  const host = required(b.overlay());
  const anchor = answered(1, "Seeds");
  b.message({ type: "recense:highlight", anchors: [anchor] });
  const overlay = required(b.rootOf(host));
  const button = required(overlay.querySelector("button"));
  const bar = required(overlay.querySelector("div"));
  b.rect(button, 0, 0, 16);
  b.rect(bar, 0, -30, 100);
  button.focus();
  expectStyles(b, button, { height: "16px", top: "0px" });
  const hit = required(button.querySelector<HTMLSpanElement>("span:last-child[aria-hidden]"));
  expectStyles(b, hit, { position: "absolute", left: "0", right: "0", bottom: "-24px", height: "40px" });
  b.rect(bar, 0, 22, 100);
  b.window.document.dispatchEvent(new b.window.Event("scroll"));
  expectStyles(b, hit, { bottom: "-18px" });
  b.rect(bar, 0, 100, 100);
  b.window.document.dispatchEvent(new b.window.Event("scroll"));
  expectStyles(b, hit, { bottom: "-6px" });
  hit.click();
  expect(b.post).toHaveBeenCalledWith({ type: "recense:thread-click", threadId: anchor.threadId }, "*");
});

test.each(["dismissed", "focused"])("an offscreen Quiet button stays tabbable when %s", (state) => {
  const b = bridge("<p>Seeds</p>");
  b.message({ type: "recense:changed", parts: 1, marks: [{ index: 0, revision: 2 }], level: "quiet" });
  const shadow = required(b.rootOf(required(b.overlay())));
  b.message({ type: "recense:highlight", anchors: [answered(1, "Seeds")] });
  const button = required(shadow.querySelector("button"));
  const bar = required(shadow.querySelector("div"));
  const scroll = (top: number) => {
    b.rect(bar, 0, top, 40);
    b.window.document.dispatchEvent(new b.window.Event("scroll"));
  };
  button.focus();
  expectStyles(b, button, { opacity: "1", "pointer-events": "auto" });
  scroll(-80);
  if (state === "dismissed") {
    button.blur();
    b.message({ type: "recense:clear-selection" });
    scroll(80);
  }
  expect(button.style.display).toBe("inline-flex");
  expect(button.tabIndex).toBe(0);
  expectStyles(b, button, { opacity: "0", "pointer-events": "none" });
  if (state === "focused") {
    expect(shadow.activeElement === button).toBe(true);
    scroll(80);
  } else button.focus();
  expect(shadow.activeElement === button).toBe(true);
  expectStyles(b, button, { opacity: "1", "pointer-events": "auto" });
});

function linkedRuns(level: string) {
  const b = bridge("<p>Seeds Sprout</p><p>Leaves</p><p>Flowers</p>");
  const marks = [0, 1, 2].map((index) => ({ index, revision: index + 2 }));
  b.message({ type: "recense:changed", parts: 3, marks, level });
  const shadow = required(b.rootOf(required(b.overlay())));
  const first = answered(1, "Seeds");
  const middle = answered(2, "Leaves");
  const last = answered(3, "Flowers");
  const highlight = (...anchors: ReturnType<typeof answered>[]) => b.message({ type: "recense:highlight", anchors });
  const buttons = () =>
    level === "quiet"
      ? [...shadow.querySelectorAll("button")]
      : [...b.window.document.querySelectorAll("p")].flatMap((p) => {
          const button = b.rootOf(required(p.firstElementChild))?.querySelector("button");
          return button ? [button] : [];
        });
  return { b, first, middle, last, highlight, buttons };
}

test.each(["full", "quiet"])("changing another %s marker keeps the focused button and run order", (level) => {
  const { b, first, middle, last, highlight, buttons } = linkedRuns(level);
  highlight(first, last);
  const original = buttons();
  const focused = required(original[1]);
  const root = focused.getRootNode() as ShadowRoot;
  focused.focus();
  highlight(first, middle, last);
  const updated = buttons();
  expect(updated).toHaveLength(3);
  expect(updated[2] === focused).toBe(true);
  expect(updated[0] === original[0]).toBe(true);
  expect(root.activeElement === focused).toBe(true);
  required(updated[1]).click();
  expect(b.post).toHaveBeenCalledWith({ type: "recense:thread-click", threadId: middle.threadId }, "*");
  highlight(first, last);
  expect(buttons()[1] === focused).toBe(true);
  expect(root.activeElement === focused).toBe(true);
});

test.each(["full", "quiet"])("a changed %s marker hands focus to its replacement without scrolling", (level) => {
  const { b, first, middle, last, highlight, buttons } = linkedRuns(level);
  highlight(first, middle, last);
  const button = required(buttons()[0]);
  button.focus();
  const focus = vi.spyOn(b.window.HTMLElement.prototype, "focus");
  const extra = answered(4, "Sprout");
  highlight(first, extra, middle, last);
  const counted = required(buttons()[0]);
  expect(counted.getAttribute("aria-label")).toContain("first of 2 comments");
  expect((counted.getRootNode() as ShadowRoot).activeElement === counted).toBe(true);
  expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
  highlight(answered(1, "Seeds", 1, true), extra, middle, last);
  const replacement = required(buttons()[0]);
  expect((replacement.getRootNode() as ShadowRoot).activeElement === replacement).toBe(true);
  expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
  replacement.click();
  expect(b.post).toHaveBeenLastCalledWith({ type: "recense:thread-click", threadId: extra.threadId }, "*");
});

test("linked Quiet labels stay clickable as the pointer moves from a widget into its closed overlay", () => {
  const b = bridge("<aside data-recense-widget><p>First</p><p>Second</p></aside><p>Outside</p>", finePointer);
  const anchor = answered(1, "Second");
  b.message({ type: "recense:changed", parts: 3, marks: [{ index: 0, revision: 2 }], level: "quiet" });
  const host = required(b.overlay());
  const point = (target: Element, type: string, relatedTarget?: Element) => {
    const event = new b.window.PointerEvent(type, { bubbles: true, pointerType: "mouse" });
    Object.defineProperty(event, "relatedTarget", { value: relatedTarget });
    target.dispatchEvent(event);
  };
  point(b.query("p"), "pointerover");
  b.message({ type: "recense:highlight", anchors: [anchor] });
  const button = required(b.rootOf(host)?.querySelector("button"));
  point(b.query("p"), "pointerout", host);
  point(host, "pointerover");
  expectStyles(b, button, { "pointer-events": "auto", opacity: "1" });
  button.click();
  expect(b.post).toHaveBeenCalledWith({ type: "recense:thread-click", threadId: anchor.threadId }, "*");
  point(host, "pointerout", b.query("body > p"));
  expectStyles(b, button, { "pointer-events": "none", opacity: "0" });
});

test("linked Quiet labels accept taps only when shown and reveal on keyboard focus", () => {
  const b = bridge('<p aria-description="Original">Upload</p><p>Other</p>');
  const marks = { type: "recense:changed", level: "quiet", parts: 2, marks: [{ index: 0, revision: 2 }] };
  const anchor = answered(1, "Upload");
  b.message(marks);
  const host = required(b.overlay());
  const shadow = required(b.rootOf(host));
  b.message({ type: "recense:highlight", anchors: [anchor] });
  expect(host.hasAttribute("aria-hidden")).toBe(false);
  const button = required(shadow.querySelector("button"));
  expectStyles(b, button, { "pointer-events": "none", opacity: "0" });
  button.focus();
  expectStyles(b, button, { "pointer-events": "auto", opacity: "1" });
  button.click();
  expect(b.post).toHaveBeenCalledWith({ type: "recense:thread-click", threadId: anchor.threadId }, "*");
  b.message({ type: "recense:clear-selection" });
  expectStyles(b, button, { "pointer-events": "none", opacity: "0" });
  const tap = (target: Element) => {
    for (const type of ["pointerdown", "pointerup"])
      target.dispatchEvent(new b.window.PointerEvent(type, { bubbles: true, composed: true, pointerType: "touch" }));
  };
  tap(b.query("p"));
  tap(button);
  expectStyles(b, button, { "pointer-events": "auto", opacity: "1" });
  b.post.mockClear();
  button.click();
  expect(b.post).toHaveBeenCalledWith({ type: "recense:thread-click", threadId: anchor.threadId }, "*");
  b.message({ type: "recense:highlight", anchors: [] });
  expect(shadow.querySelector("button")).toBeNull();
  expect(host.getAttribute("aria-hidden")).toBe("true");
  expect(shadow.textContent).toContain("Changed in rev 2");
  expectStyles(b, required(shadow.querySelector("span")), { "pointer-events": "none" });
  b.message({ ...marks, level: "off" });
  expect(shadow.childNodes).toHaveLength(0);
  expect(b.query("p").getAttribute("aria-description")).toBe("Original");
});

function finePointer(window: Window) {
  const matchMedia = window.matchMedia.bind(window);
  vi.spyOn(window, "matchMedia").mockImplementation((query) => {
    const media = matchMedia(query);
    Object.defineProperty(media, "matches", { value: query === "(hover: hover) and (pointer: fine)" });
    return media;
  });
}

test("Quiet paints thin bars and reveals a visible label only in the overlay; Off and Full replace it", () => {
  const b = bridge("<p><span>First</span><button>Action</button></p><p>Middle</p><p>Last</p>", finePointer);
  const message = {
    type: "recense:changed",
    parts: 3,
    marks: [
      { index: 0, revision: 2 },
      { index: 2, revision: 3 },
    ],
  };
  b.message({ ...message, level: "quiet" });
  expect(b.labels()).toEqual([]);
  expect(b.marked()).toHaveLength(2);
  for (const bar of b.marked()) expectStyles(b, bar, { width: "1px", opacity: "0.55" });
  const overlay = required(b.rootOf(required(b.overlay())));
  const bar = required(b.marked()[0]);
  b.window.happyDOM.setWindowSize({ width: 390, height: 844 });
  b.rect(bar, 385, 12, 60, 1);
  const label = () => overlay.querySelector("span[aria-hidden=true]")?.textContent;
  const point = (selector: string, type: string, pointerType: string) => {
    const event = new b.window.PointerEvent(type, { bubbles: true, cancelable: true, pointerType });
    b.query(selector).dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  };
  expect(label()).toBeUndefined();
  point("p span", "pointerover", "mouse");
  expect(label()).toBe("Changed in rev 2");
  const badge = required(overlay.querySelector<HTMLSpanElement>("span"));
  expectStyles(b, badge, { position: "absolute", height: "16px", "pointer-events": "none", left: "290px", top: "0px" });
  point("p span", "pointerout", "mouse");
  expect(label()).toBeUndefined();
  point("p span", "pointerover", "touch");
  expect(label()).toBeUndefined();
  point("p span", "pointerover", "pen");
  expect(label()).toBe("Changed in rev 2");
  point("p span", "pointerout", "pen");
  expect(label()).toBeUndefined();
  point("p", "pointerup", "touch");
  expect(label()).toBe("Changed in rev 2");
  point("p:last-child", "pointerup", "pen");
  expect(label()).toBe("Changed in rev 3");
  point("button", "pointerup", "touch");
  expect(label()).toBeUndefined();
  point("p:last-child", "pointerup", "touch");
  expect(b.select(b.query("p span"))).toMatchObject({ quote: "First" });
  point("p", "pointerup", "touch");
  expect(label()).toBe("Changed in rev 3");
  point("button", "pointerup", "touch");
  expect(b.window.getSelection()?.toString()).toBe("First");
  expect(label()).toBeUndefined();
  point("p", "pointerup", "touch");
  expect(label()).toBeUndefined();
  b.window.getSelection()?.removeAllRanges();
  point("p:nth-child(2)", "pointerup", "touch");
  expect(label()).toBeUndefined();
  point("p", "pointerup", "touch");
  b.message({ ...message, level: "off" });
  expect(overlay.childNodes).toHaveLength(0);
  expect(b.labels()).toEqual([]);
  b.message({ ...message, level: "full" });
  expect(b.marked()).toHaveLength(2);
  expect(b.labels().map(b.labelText)).toEqual(["Changed in rev 2", "Changed in rev 3"]);
  for (const host of b.labels()) expectStyles(b, required(b.labelSpan(host)), { height: "20px" });
  for (const bar of b.marked()) expectStyles(b, bar, { width: "2px" });
});

test("in an HTML doc a link tap keeps the Quiet label only inside the tapped block, even within one run", () => {
  const b = bridge('<p>First <a href="#first">Link</a></p><p>Second <a href="#second">Link</a></p>');
  b.message({
    type: "recense:changed",
    level: "quiet",
    parts: 2,
    marks: [0, 1].map((index) => ({ index, revision: 2 })),
  });
  const overlay = required(b.rootOf(required(b.overlay())));
  const tap = (selector: string) => {
    const target = b.query(selector);
    for (const type of ["pointerdown", "pointerup"])
      target.dispatchEvent(new b.window.PointerEvent(type, { bubbles: true, pointerType: "touch" }));
    if (target.localName === "a") target.focus();
  };
  tap("p");
  const label = required(overlay.querySelector("span"));
  tap("p a");
  expect(overlay.querySelector("span")).toBe(label);
  tap("p + p a");
  expect(overlay.querySelector("span")).toBeNull();
  expect(b.window.document.activeElement).toBe(b.query("p + p a"));
});

test("Quiet describes each run at its Full label site and preserves the widget's first child", () => {
  const b = bridge(
    '<section class="tldr" data-recense-widget><h2>One</h2></section><p>Two</p>' +
      "<details data-recense-widget><summary>Three</summary></details>",
  );
  const message = {
    type: "recense:changed",
    parts: 3,
    marks: [0, 1, 2].map((index) => ({ index, revision: index === 2 ? 3 : 2 })),
  };
  const authored = () => [...b.window.document.body.querySelectorAll("*")];
  const elements = authored();
  b.message(message);
  const sites = b.labels().map((label) => label.parentElement);
  expect(sites).toEqual([b.query("section"), b.query("summary")]);
  b.message({ ...message, level: "off" });
  const firstHeading = "section.tldr > :is(h2, h3):first-child";
  const heading = b.query(firstHeading);
  b.message({ ...message, level: "quiet" });
  expect(authored()).toEqual(elements);
  expect(b.query(firstHeading)).toBe(heading);
  expect([...b.window.document.querySelectorAll("[aria-description]")]).toEqual(sites);
  expect(sites.map((site) => site?.getAttribute("aria-description"))).toEqual([
    "Changed in revision 2",
    "Changed in revision 3",
  ]);
  expect(b.select(heading)?.quote).toBe("One");
  b.message({ ...message, level: "off" });
  expect(b.window.document.querySelector("[aria-description]")).toBeNull();
});

test("Quiet restores absent, empty and authored descriptions on reapply, level change and clear", () => {
  const b = bridge('<p>One</p><p aria-description="">Two</p><p>Three</p>');
  const sites = [...b.window.document.querySelectorAll("p")];
  const original = '  <script> <img onerror="bad"> javascript: <svg> <b>raw</b> click A "link"  ';
  const third = required(sites[2]);
  third.setAttribute("aria-description", original);
  // A named property on the document's element cannot replace the bridge's attribute setter.
  Object.defineProperty(third, "setAttribute", { value: b.query("p") });
  const values = () => sites.map((site) => site.getAttribute("aria-description"));
  const marks = sites.map((_, index) => ({ index, revision: index + 2 }));
  const message = { type: "recense:changed", level: "quiet", parts: 3, marks };
  for (const next of ["full", "off"]) {
    b.message(message);
    expect(values()).toEqual(["Changed in revision 2", "Changed in revision 3", `${original}. Changed in revision 4`]);
    b.message({ ...message, marks: [{ index: 2, revision: 5 }] });
    b.message({ ...message, marks: [{ index: 2, revision: original }] });
    expect(values()).toEqual([null, "", `${original}. Changed in revision 5`]);
    expect(third.children).toHaveLength(0);
    b.message({ ...message, level: next });
    expect(values()).toEqual([null, "", original]);
  }
  b.message(message);
  b.message({ ...message, marks: [] });
  expect(values()).toEqual([null, "", original]);
});

test("Full replaces a removed label when a link arrives", () => {
  const b = bridge("<p>Seeds</p>");
  b.mark(1, 0);
  required(b.labels()[0]).remove();
  b.message({ type: "recense:highlight", anchors: [answered(1, "Seeds")] });
  expectLabelTargets(b, ["Seeds"]);
  expect(b.rootOf(required(b.labels()[0]))?.querySelector("button")).toBeTruthy();
});

test("Full moves a label out of closed details to the visible changed block when a link arrives", () => {
  const b = bridge("<details open><summary>Fold</summary><p>Seeds</p></details><p>Leaves</p>");
  b.mark(3, 1, 2);
  expectLabelTargets(b, ["Seeds"]);
  b.query("details").removeAttribute("open");
  b.hidden.add(b.query("details p"));
  b.hidden.add(required(b.labels()[0]));
  b.message({ type: "recense:highlight", anchors: [answered(1, "Leaves")] });
  expectLabelTargets(b, ["Leaves"]);
  expect(b.rootOf(required(b.labels()[0]))?.querySelector("button")).toBeTruthy();
});

test("Full keeps the button order in a summary shared by two runs when the details link changes", () => {
  const b = bridge("<details open>Seeds Sprout<summary>Fold</summary></details>");
  const summary = b.query("summary");
  const fold = answered(1, "Fold", 2);
  const seeds = answered(2, "Seeds");
  const sprout = answered(3, "Sprout");
  b.message({ type: "recense:highlight", anchors: [fold, seeds] });
  b.message({
    type: "recense:changed",
    level: "full",
    parts: 2,
    marks: [0, 1].map((index) => ({ index, revision: index + 2 })),
  });
  const buttons = () => [...summary.children].map((host) => required(b.rootOf(host)?.querySelector("button")));
  const order = () => buttons().map((button) => button.querySelector("span[aria-hidden]")?.textContent);
  expect(order()).toEqual(["Changed in rev 3", "Changed in rev 2"]);
  const first = buttons()[0];
  b.message({ type: "recense:highlight", anchors: [fold, sprout] });
  expect(order()).toEqual(["Changed in rev 3", "Changed in rev 2"]);
  expect(buttons()[0] === first).toBe(true);
  required(buttons()[1]).click();
  expect(b.post).toHaveBeenLastCalledWith({ type: "recense:thread-click", threadId: sprout.threadId }, "*");
});

test("Full keeps a hidden summary's label order when both links change and then only one changes", () => {
  const b = scrollPaneBridge(
    "<details><summary>More</summary><details open>Seeds Sprout<summary>Fold</summary></details></details>",
  );
  const outer = b.query("details");
  const inner = b.query("details details");
  const summary = b.query("details details > summary");
  vi.mocked(b.window.Element.prototype.checkVisibility).mockImplementation(function (this: Element) {
    return outer.hasAttribute("open") || !inner.contains(this);
  });
  b.message({
    type: "recense:changed",
    level: "full",
    parts: 3,
    marks: [
      { index: 1, revision: 2 },
      { index: 2, revision: 3 },
    ],
  });
  const order = () =>
    [...summary.children].map((host) => b.rootOf(host)?.querySelector("span[aria-hidden]")?.textContent);
  const original = order();
  expect(original).toEqual(["Changed in rev 3", "Changed in rev 2"]);
  const fold = answered(1, "Fold", 2);
  b.message({ type: "recense:highlight", anchors: [fold, answered(2, "Seeds")] });
  expect(order()).toEqual(original);
  const buttons = () => [...summary.children].map((host) => required(b.rootOf(host)?.querySelector("button")));
  const [unchanged, changed] = buttons();
  b.message({ type: "recense:highlight", anchors: [fold, answered(3, "Sprout")] });
  expect(order()).toEqual(original);
  expect(buttons()[0] === unchanged).toBe(true);
  expect(buttons()[1] === changed).toBe(false);
  expect(b.marked()).toHaveLength(0);
  outer.setAttribute("open", "");
  b.redrawAfterScroll(outer);
  expect(b.marked()).toHaveLength(2);
  expect(order()).toEqual(original);
});

test("Quiet restores a summary shared by its own run and a changed details run", () => {
  const b = bridge('<details>Details<summary aria-description="Author">Fold</summary></details>');
  const summary = b.query("summary");
  const message = {
    type: "recense:changed",
    level: "quiet",
    parts: 2,
    marks: [0, 1].map((index) => ({ index, revision: index + 2 })),
  };
  b.message(message);
  expect(summary.getAttribute("aria-description")).toBe("Author. Changed in revision 2. Changed in revision 3");
  b.message({ ...message, marks: [] });
  expect(summary.getAttribute("aria-description")).toBe("Author");
});

test.each(["recense:clear-selection", "blur"])("a tapped Quiet label is dismissed by %s", (action) => {
  const b = bridge("<p>Marked</p>");
  b.message({ type: "recense:changed", level: "quiet", parts: 1, marks: [{ index: 0, revision: 2 }] });
  b.query("p").dispatchEvent(new b.window.PointerEvent("pointerup", { bubbles: true, pointerType: "touch" }));
  const overlay = required(b.rootOf(required(b.overlay())));
  expect(overlay.textContent).toContain("Changed in rev 2");
  if (action === "blur") b.window.dispatchEvent(new b.window.Event("blur"));
  else {
    b.message({ type: action }, {});
    expect(overlay.textContent).toContain("Changed in rev 2");
    b.message({ type: action });
  }
  expect(overlay.querySelector("span")).toBeNull();
});

test.each([
  ["light", light.background],
  ["dark", "oklch(0.26 0.04 295)"],
])("keyboard focus reveals the opaque %s Quiet label until focus leaves its run", (mode, background) => {
  const b = bridge("<p><button>One</button></p><p><button>Two</button></p><button>Outside</button>");
  b.message({ type: "recense:theme", mode, scales: {}, tokens: {} });
  b.message({
    type: "recense:changed",
    level: "quiet",
    parts: 2,
    marks: [0, 1].map((index) => ({ index, revision: 2 })),
  });
  const overlay = required(b.rootOf(required(b.overlay())));
  const first = b.query("p > button"),
    second = b.query("p + p > button");
  first.dispatchEvent(new b.window.FocusEvent("focusin", { bubbles: true }));
  const badge = required(overlay.querySelector<HTMLSpanElement>("span"));
  expect(badge.textContent).toContain("Changed in rev 2");
  expectStyles(b, badge, { background, height: "16px", display: "inline-flex" });
  first.dispatchEvent(new b.window.FocusEvent("focusout", { bubbles: true, relatedTarget: second }));
  expect(overlay.querySelector("span")).toBe(badge);
  second.dispatchEvent(new b.window.FocusEvent("focusout", { bubbles: true, relatedTarget: b.query("body > button") }));
  expect(overlay.querySelector("span")).toBeNull();
});

test("label text never enters an anchor quote, including selection across parts", () => {
  const b = bridge("<p>First paragraph.</p> <p>Second paragraph.</p>");
  b.message({
    type: "recense:changed",
    parts: 2,
    marks: [
      { index: 0, revision: 2 },
      { index: 1, revision: 3 },
    ],
  });
  expect(b.labels().map(b.labelText)).toEqual(["Changed in rev 2", "Changed in rev 3"]);
  expect(b.select(b.window.document.body)).toEqual({
    type: "recense:anchor",
    quote: "First paragraph. Second paragraph.",
    prefix: "",
    suffix: "",
  });
});

test("hostile HTML remains inert while its static text receives marks", () => {
  const b = bridge(
    '<p>Safe<script>window.docRan = true</script><img src="x" onerror="window.docRan = true">' +
      '<a href="javascript:window.docRan=true"> link</a><svg onload="window.docRan=true"><text> SVG</text></svg></p>',
  );
  b.message({ type: "recense:changed", parts: 1, marks: [{ index: 0, revision: 2 }] });
  expectLabelTargets(b, ["Safe link SVG"]);
  expect(Reflect.get(b.window, "docRan")).toBeUndefined();
  expect(b.labels().map(b.labelText)).toEqual(["Changed in rev 2"]);
});

test("bridge cap matches the contract and over-nested documents expose no parts", () => {
  expect(Number(/htmlPartsPerDoc: ([\de]+)/.exec(script)?.[1])).toBe(LIMITS.htmlPartsPerDoc);
  const b = bridge(Array.from({ length: LIMITS.htmlPartsPerDoc + 1 }, (_, index) => `<p>Part ${index}</p>`).join(""));
  b.message({
    type: "recense:changed",
    parts: LIMITS.htmlPartsPerDoc,
    marks: [{ index: LIMITS.htmlPartsPerDoc - 1, revision: 2 }],
  });
  expectLabelTargets(b, [`Part ${LIMITS.htmlPartsPerDoc - 1}`]);
  const deep = bridge(`${"<div>".repeat(513)}<p>Too deep</p>${"</div>".repeat(513)}`);
  deep.message({ type: "recense:changed", parts: 1, marks: [{ index: 0, revision: 2 }] });
  expect(deep.marked()).toEqual([]);
});

test.each([2, 20])("a diagram swap replaces only its run's label and observations among %i runs", (count) => {
  const b = bridge(
    "<p>Before</p><p>Stable</p>".repeat(count - 1) +
      '<details open><pre class="mermaid">graph TD; A--&gt;B</pre></details>',
    (window) => {
      vi.spyOn(window, "getComputedStyle");
      vi.spyOn(window.ResizeObserver.prototype, "observe");
      vi.spyOn(window.ResizeObserver.prototype, "unobserve");
    },
  );
  const styled = vi.mocked(b.window.getComputedStyle);
  const observe = vi.mocked(b.window.ResizeObserver.prototype.observe);
  const unobserve = vi.mocked(b.window.ResizeObserver.prototype.unobserve);
  const pre = b.query("pre");
  const request = b.post.mock.calls.findLast(([data]) => data.type === "recense:diagrams")?.[0].request;
  expect(request).toBe(1);
  b.mark(count * 2 - 1, ...Array.from({ length: count }, (_, i) => i * 2));
  const otherLabels = b.labels().slice(0, -1);
  expect(b.labels().at(-1)).toBe(pre.firstChild);
  const insert = vi.spyOn(b.window.Element.prototype, "prepend");
  let previous = pre;
  for (const render of [true, false]) {
    const oldLabel = previous.firstChild;
    for (const spy of [styled, insert, observe, unobserve]) spy.mockClear();
    b.message({
      type: "recense:diagram",
      request,
      index: 0,
      ...(render ? { svg: "<svg/>", width: 100, height: 50 } : { svg: null }),
    });
    const target = render ? b.query("[data-recense-diagram]") : pre;
    const label = target.firstChild;
    expect(b.marked()).toHaveLength(count);
    expect(b.labels()).toEqual([...otherLabels, label]);
    expect(oldLabel?.isConnected).toBe(false);
    expect(target.parentElement).toBe(b.query("details"));
    expect(target.children).toHaveLength(1);
    if (render) {
      expect([...target.childNodes]).toEqual([label]);
      expect(pre.children).toHaveLength(0);
    }
    expect(styled.mock.calls.every(([el]) => el === target || el === target.parentElement)).toBe(true);
    expect(styled.mock.calls.length).toBeLessThanOrEqual(2);
    expect(insert.mock.calls.some(([el]) => otherLabels.some((other) => el === other))).toBe(false);
    expect(unobserve.mock.calls).toEqual([[previous]]);
    expect(observe.mock.calls).toEqual([[target]]);
    expect(pre.textContent).toBe("graph TD; A-->B");
    previous = target;
  }
});

test("a hidden source places its Full label on the diagram when it arrives", () => {
  const b = bridge('<style>pre.mermaid {display:none}</style><pre class="mermaid">graph TD; A--&gt;B</pre>');
  const pre = b.query("pre");
  const visibility = vi.mocked(b.window.Element.prototype.checkVisibility);
  b.hidden.add(pre);
  b.mark(1, 0);
  expect(b.labels()).toEqual([pre.firstChild]);
  expect(b.marked()).toHaveLength(0);
  expect(visibility.mock.contexts).not.toContain(pre.firstChild);
  visibility.mockClear();
  b.message({ type: "recense:diagram", request: 1, index: 0, svg: "<svg/>", width: 100, height: 50 });
  const label = b.query("[data-recense-diagram]").firstChild;
  expect(b.labels()).toEqual([label]);
  expect(visibility.mock.contexts).toContain(label);
  expect(b.marked()).toHaveLength(1);
  b.message({ type: "recense:diagram", request: 1, index: 0, svg: null });
  expect(b.labels()).toEqual([pre.firstChild]);
  expect(b.marked()).toHaveLength(0);
});

test("Quiet moves the description between a hidden source and its rendered diagram", () => {
  const b = bridge('<pre class="mermaid" aria-description="Source">graph TD; A--&gt;B</pre>');
  const pre = b.query("pre");
  b.hidden.add(pre);
  b.message({ type: "recense:changed", level: "quiet", parts: 1, marks: [{ index: 0, revision: 2 }] });
  expect(pre.getAttribute("aria-description")).toBe("Source. Changed in revision 2");
  b.message({ type: "recense:diagram", request: 1, index: 0, svg: "<svg/>", width: 100, height: 50 });
  const diagram = b.query("[data-recense-diagram]");
  expect(pre.getAttribute("aria-description")).toBe("Source");
  expect(diagram.getAttribute("aria-description")).toBe("Changed in revision 2");
  expect(diagram.children).toHaveLength(0);
  expect(b.marked()).toHaveLength(1);
  b.message({ type: "recense:diagram", request: 1, index: 0, svg: null });
  expect(diagram.hasAttribute("aria-description")).toBe(false);
  expect(pre.getAttribute("aria-description")).toBe("Source. Changed in revision 2");
  expect(b.marked()).toHaveLength(0);
});

test("marks applied after a diagram arrives put its label inside the host in closed details", () => {
  const b = bridge('<details><summary>Fold</summary><pre class="mermaid">graph TD; A--&gt;B</pre></details>');
  b.message({ type: "recense:diagram", request: 1, index: 0, svg: "<svg/>", width: 100, height: 50 });
  const host = b.query("[data-recense-diagram]");
  b.hidden.add(host);
  b.mark(2, 1);
  expect(b.labels()).toEqual([host.firstChild]);
  expect(host.childNodes).toHaveLength(1);
  expect(host.parentElement).toBe(b.query("details"));
  expect(b.marked()).toHaveLength(0);
});

test.each([
  [390, 844, 40, 26],
  [1600, 1000, 288, 274],
  [390, 844, 6, 0],
])("a %i × %i frame draws the bar beside a paragraph at %i", (width, height, left, x) => {
  const b = bridge("<p>Changed</p>");
  b.window.happyDOM.setWindowSize({ width, height });
  const paragraph = b.query("p");
  b.rect(paragraph, left, 70, 45);
  b.mark(1, 0);
  expect(b.marked()).toHaveLength(1);
  const bar = required(b.marked()[0]);
  expect(bar.style.left).toBe(`${x}px`);
  expect(bar.style.width).toBe("2px");
  if (left >= 14) expect(left - Number.parseFloat(bar.style.left) - Number.parseFloat(bar.style.width)).toBe(12);
  expectStyles(b, bar, { top: "70px", height: "45px" });
  expect(paragraph.getAttribute("style")).toBeNull();
});

test("one continuous bar spans all three changed list items", () => {
  const b = bridge("<ul><li>First</li><li>Second</li><li>Third</li></ul>");
  const list = b.query("ul");
  b.rect(list, 50, 100, 200);
  for (const [index, item] of [...list.children].entries()) b.rect(item, 80, 130 + 60 * index, 32);
  b.mark(3, 0, 1, 2);
  expect(b.labels()).toEqual([b.query("li").firstChild]);
  expect(b.marked()).toHaveLength(1);
  expectStyles(b, required(b.marked()[0]), { left: "36px", top: "130px", height: "152px" });
});

function mockup(marker: string) {
  // Each button's wrapper owns its part text.
  return (
    `<div id="mockup" ${marker}><div style="display:flex"><div><button>Open</button></div>` +
    '<div id="save"><button>Save</button></div><div><button>Close</button></div></div>' +
    "<article><h2>Page</h2><p>First</p><p>Second</p></article><ul><li>Draft</li><li>Published</li></ul></div>"
  );
}

test("a marked mockup gets one bar beside the whole box at the highest revision", () => {
  const b = bridge(mockup("data-recense-widget"));
  const widget = b.query("#mockup");
  const contents = [...widget.querySelectorAll("*")];
  b.rect(widget, 120, 80, 240);
  b.message({
    type: "recense:changed",
    parts: 8,
    marks: [
      { index: 1, revision: 7 },
      { index: 7, revision: 3 },
    ],
  });
  expect(b.labels()).toEqual([widget.firstChild]);
  expect(b.labels().map(b.labelText)).toEqual(["Changed in rev 7"]);
  expect([...widget.querySelectorAll("*")]).toEqual([widget.firstChild, ...contents]);
  expect(b.marked()).toHaveLength(1);
  expectStyles(b, required(b.marked()[0]), { left: "106px", top: "80px", height: "240px" });
});

test("an unmarked mockup gives its changed button and list item their own bars", () => {
  const b = bridge(mockup(""));
  b.mark(8, 1, 7);
  expect(b.labels()).toEqual([b.query("#save").firstChild, b.query("li:last-child").firstChild]);
  expect(b.marked()).toHaveLength(2);
});

test("the outermost widget supplies the target for its own and nested parts", () => {
  const b = bridge(
    '<div data-recense-widget="false">Outer<section data-recense-widget>Inner<p>Text</p></section></div>',
  );
  b.mark(3, 0, 2);
  expect(b.labels()).toEqual([b.query("[data-recense-widget]").firstChild]);
  expect(b.marked()).toHaveLength(1);
});

test("an unslotted label moves to the widget's first laid-out changed part", () => {
  const b = bridge(
    '<div data-recense-widget>Card<p slot="body">Stable</p><p>Hidden change</p>' +
      '<h3 slot="body">First visible change</h3><p slot="body">Later change</p></div>',
  );
  const widget = b.query("[data-recense-widget]");
  vi.mocked(b.window.Element.prototype.checkVisibility).mockImplementation(function (this: Element) {
    return this.parentElement !== widget || this.hasAttribute("slot");
  });
  b.mark(5, 0, 2, 3, 4);
  expect(b.labels()).toEqual([b.query("h3").firstChild]);
  expectStyles(b, required(b.labels()[0]), { margin: "0 0 14px" });
  expect(b.marked()).toHaveLength(1);
});

test.each(["canvas", "video", "details"])("a %s keeps its label when all changed parts are hidden", (tag) => {
  const b = bridge(`<${tag} data-recense-widget><p>First</p><p>Second</p></${tag}>`);
  const widget = b.query(tag);
  vi.mocked(b.window.Element.prototype.checkVisibility).mockImplementation(function (this: Element) {
    return this === widget || !widget.contains(this);
  });
  b.mark(2, 0, 1);
  expect(b.labels()).toEqual([widget.firstChild]);
  expect(b.marked()).toHaveLength(1);
});

test("a marker on a contents wrapper leaves its parts as separate targets", () => {
  const b = bridge('<aside style="display:contents" data-recense-widget><p>A</p><p>Stable</p><p>B</p></aside>');
  b.mark(3, 0, 2);
  expectLabelTargets(b, ["A", "B"]);
});

test("widget and pane lookups read each computed style once", () => {
  const b = bridge(mockup("data-recense-widget"), (window) => {
    vi.spyOn(window, "getComputedStyle");
  });
  const styled = vi.mocked(b.window.getComputedStyle);
  styled.mockClear();
  b.mark(8, 1, 7);
  const reads = styled.mock.calls.map(([el]) => el);
  expect(reads).toContain(b.query("#mockup"));
  expect(new Set(reads).size).toBe(reads.length);
});

test.each([
  ["first in the document", "", "<p>Changed</p>", "<p>After</p>", 0],
  ["holding an h1", "<p>Before</p>", "<h1>Title</h1>", "<p>After</p>", 1],
  ["holding main", "<p>Before</p>", "<main><p>Changed</p></main>", "<p>After</p>", 1],
  ["holding every part", "", "<p>Changed</p><p>Stable</p>", "", 0],
] as const)("a marked box %s takes the label and bar", (_, before, content, after, index) => {
  const html = `${before}<div data-recense-widget>${content}</div>${after}`;
  const b = bridge(html);
  const widget = b.query("[data-recense-widget]");
  b.rect(widget, 50, 80, 160);
  b.mark(htmlPartTexts(parseDocHtml(html)).length, index);
  expect(b.labels()).toEqual([widget.firstChild]);
  expect(b.marked()).toHaveLength(1);
  expectStyles(b, required(b.marked()[0]), { left: "36px", top: "80px", height: "160px" });
});

test("an unmarked grid keeps its children in order when its layout changes after apply", () => {
  const b = scrollPaneBridge('<main style="display:grid"><p>A</p><p>B</p><p>C</p><p>D</p></main>');
  const main = b.query("main");
  const children = [...main.children];
  b.mark(4, 1, 3);
  const labels = b.labels();
  expect(labels).toEqual([children[1]?.firstChild, children[3]?.firstChild]);
  expect([...main.children]).toEqual(children);
  expect(b.marked()).toHaveLength(2);
  main.style.display = "flex";
  b.redrawAfterScroll(main);
  expect(b.labels()).toEqual(labels);
  expect(labels).toEqual([children[1]?.firstChild, children[3]?.firstChild]);
  expect([...main.children]).toEqual(children);
  expect(b.marked()).toHaveLength(2);
});

test("a flex-column pane keeps the label in the changed heading below its stable heading", () => {
  const b = bridge(
    '<section style="display:flex;flex-direction:column;overflow-y:auto"><h2>Stable</h2><h3>Changed</h3></section>',
  );
  b.rect(b.query("section"), 20, 50, 150);
  b.rect(b.query("h3"), 20, 120, 40);
  b.mark(2, 1);
  expect(b.labels()).toEqual([b.query("h3").firstElementChild]);
  expectStyles(b, required(b.marked()[0]), { top: "120px", height: "40px" });
});

test("a flex summary takes the label before its text", () => {
  const b = bridge('<details><summary style="display:flex">Fold</summary><p>Text</p></details>');
  b.mark(2, 0);
  expect(b.labels()).toEqual([b.query("summary").firstChild]);
  expect(b.query("summary").textContent).toBe("Fold");
});

test.each([
  ["p", "<p>Text</p>", 6],
  ["h1", "<h1>Heading</h1>", 6],
  ["h2", "<h2>Heading</h2>", 14],
  ["h3", "<h3>Heading</h3>", 14],
  ["h4", "<h4>Heading</h4>", 14],
  ["h5", "<h5>Heading</h5>", 6],
  ["h6", "<h6>Heading</h6>", 6],
  ["li", "<ul><li>Item</li></ul>", 6],
  ["td", "<table><tr><td>Cell</td></tr></table>", 6],
] as const)("a %s takes the label as its first child with the text gap", (tag, html, gap) => {
  const b = bridge(html);
  b.mark(1, 0);
  expect(b.labels()).toEqual([b.query(tag).firstChild]);
  expectStyles(b, required(b.labels()[0]), { all: "initial", display: "block", margin: `0 0 ${gap}px` });
});

test.each([
  ["table", "<table data-recense-widget><tr><td>A</td><td>B</td></tr></table>", "td"],
  ["captioned table", "<table data-recense-widget><caption>A</caption><tr><td>B</td></tr></table>", "caption"],
  ["thead", "<table><thead data-recense-widget><tr><th>A</th><td>B</td></tr></thead></table>", "th"],
  ["tbody", "<table><tbody data-recense-widget><tr><td>A</td><td>B</td></tr></tbody></table>", "td"],
  ["tfoot", "<table><tfoot data-recense-widget><tr><td>A</td><td>B</td></tr></tfoot></table>", "td"],
  ["tr", "<table><tr data-recense-widget><td>A</td><td>B</td></tr></table>", "td"],
])("a marked %s puts the label inside its first caption or cell", (_, html, tag) => {
  const b = bridge(html);
  const widget = b.query("[data-recense-widget]");
  b.rect(widget, 50, 80, 160);
  b.mark(2, 1);
  expect(b.labels()).toEqual([b.query(tag).firstChild]);
  expectStyles(b, required(b.marked()[0]), { left: "36px", top: "80px", height: "160px" });
});

test("a marked table skips a 1 × 1 caption and keeps the first site when every cell is hidden", () => {
  const b = bridge("<table data-recense-widget><caption>Title</caption><tr><td>Cell</td></tr></table>");
  const caption = b.query("caption");
  const cell = b.query("td");
  b.rect(caption, 0, 0, 1, 1);
  b.mark(2, 1);
  expect(b.labels()).toEqual([cell.firstChild]);
  b.hidden.add(cell);
  b.mark(2, 1);
  expect(b.labels()).toEqual([caption.firstChild]);
});

test("a marked table skips a hidden header cell even when the first laid-out cell is unchanged", () => {
  const b = bridge(
    '<table data-recense-widget><thead style="display:none"><tr><th>Header</th></tr></thead>' +
      "<tbody><tr><td>Stable</td><td>Changed</td></tr></tbody></table>",
  );
  b.hidden.add(b.query("th"));
  b.mark(3, 2);
  expect(b.labels()).toEqual([b.query("td").firstChild]);
});

test("a paragraph's label folds and unfolds with it inside details", () => {
  const b = scrollPaneBridge("<details><summary>Fold</summary><p>Paragraph</p></details>");
  const details = b.query("details"),
    target = b.query("p");
  b.hidden.add(target);
  b.mark(2, 1);
  const label = required(b.labels()[0]);
  expect(target.firstChild).toBe(label);
  expect(b.query("summary").children).toHaveLength(0);
  expect(b.marked()).toHaveLength(0);
  details.setAttribute("open", "");
  b.hidden.delete(target);
  b.redrawAfterScroll(details);
  expect(target.firstChild).toBe(label);
  expect(b.marked()).toHaveLength(1);
});

test.each([
  [
    "its first direct summary",
    "<details>Text<details><summary>Nested</summary></details><summary>Fold</summary></details>",
    "body > details > summary",
    3,
  ],
  ["itself without a summary", "<details>Text</details>", "details", 1],
] as const)("a changed details part places the label inside %s", (_, html, selector, count) => {
  const b = bridge(html);
  b.mark(count, 0);
  expect(b.labels()).toEqual([b.query(selector).firstChild]);
});

test("a hidden first target leaves the label in the next visible target", () => {
  const b = bridge('<p style="display:none">Hidden</p><p id="visible">Visible</p>');
  b.hidden.add(b.query("p"));
  b.rect(b.query("#visible"), 60, 100, 30);
  b.mark(2, 0, 1);
  expect(b.labels()).toEqual([b.query("#visible").firstChild]);
  expect(b.marked()).toHaveLength(1);
  expectStyles(b, required(b.marked()[0]), { left: "46px", top: "100px", height: "30px" });
});

test.each(["opacity:0", "visibility:hidden"])("a target under %s keeps its layout box but draws no bar", (style) => {
  const b = bridge(`<aside style="${style}"><p>Concealed</p></aside><p id="shown">Shown</p>`);
  const concealed = b.query("aside p"),
    shown = b.query("#shown");
  const visibility = vi.mocked(b.window.Element.prototype.checkVisibility);
  visibility.mockImplementation(function (this: Element, options) {
    if (this !== concealed) return true;
    return style === "opacity:0" ? !options?.opacityProperty : !options?.visibilityProperty;
  });
  b.rect(concealed, 20, 30, 40);
  b.rect(shown, 60, 100, 30);
  b.mark(2, 0);
  expect(visibility).toHaveBeenCalledWith({
    opacityProperty: true,
    visibilityProperty: true,
    checkOpacity: true,
    checkVisibilityCSS: true,
  });
  expect(b.labels()).toEqual([concealed.firstChild]);
  expect(b.marked()).toEqual([]);
  b.mark(2, 0, 1);
  expect(b.labels()).toEqual([shown.firstChild]);
  expect(b.marked()).toHaveLength(1);
  expectStyles(b, required(b.marked()[0]), { left: "46px", top: "100px", height: "30px" });
});

test("a hidden widget keeps its label inside", () => {
  const b = bridge('<p>Before</p><aside data-recense-widget style="display:none"><p>Hidden</p></aside><p>After</p>');
  const widget = b.query("aside");
  b.hidden.add(widget);
  b.mark(3, 1);
  expect(b.labels()).toEqual([widget.firstChild]);
  expect(b.marked()).toHaveLength(0);
});

test("a nested list ends at the outer item's bottom", () => {
  const b = bridge("<ul><li>First<ul><li>Inner</li></ul>Tail</li></ul>");
  b.rect(b.query("li"), 60, 100, 200);
  b.rect(b.query("li li"), 80, 150, 30);
  b.mark(2, 0, 1);
  expect(b.marked()).toHaveLength(1);
  expectStyles(b, required(b.marked()[0]), { top: "100px", height: "200px" });
});

test("label typography, accessible text and History paths match ChangedMarker", async () => {
  const b = bridge("<h2>Guide</h2>");
  const heading = b.query("h2");
  b.mark(1, 0);
  const host = required(b.labels()[0]);
  expect(heading.firstChild).toBe(host);
  expect(heading.textContent).toBe("Guide");
  expect(heading.children).toHaveLength(1);
  const label = required(b.labelSpan(host));
  expectStyles(b, label, {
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
    background: light.background,
    color: light.text,
  });
  expect([...label.children].map((child) => child.localName)).toEqual(["svg", "span", "span"]);
  const [svg, visible, accessible] = label.children;
  expect(svg?.namespaceURI).toBe("http://www.w3.org/2000/svg");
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
    expect(svg?.getAttribute(name)).toBe(value);
  const { __iconData } = await dynamicIconImports.history();
  expect([...required(svg).children].map((path) => [path.localName, path.getAttribute("d")])).toEqual(
    __iconData.node.map(([name, attributes]) => [name, attributes.d]),
  );
  expect(visible?.getAttribute("aria-hidden")).toBe("true");
  expect(visible?.textContent).toBe("Changed in rev 2");
  expect(accessible?.textContent).toBe("Changed in revision 2");
  expectStyles(b, required(accessible) as HTMLElement, {
    position: "absolute",
    width: "1px",
    height: "1px",
    overflow: "hidden",
    clip: "rect(0 0 0 0)",
    "white-space": "nowrap",
  });
});

test.each([2, 20])("applying %i runs batches label insertion, render checks, moves and bar drawing", (count) => {
  const b = bridge("<aside data-recense-widget><p>Marked</p></aside><p>Stable</p>".repeat(count), (window) => {
    vi.spyOn(window, "getComputedStyle");
  });
  const insert = vi.spyOn(b.window.Element.prototype, "prepend");
  const computed = vi.mocked(b.window.getComputedStyle);
  const visibility = vi.mocked(b.window.Element.prototype.checkVisibility);
  visibility.mockImplementation(function (this: Element) {
    return !(this.localName === "div" && this.parentElement?.localName === "aside");
  });
  for (const spy of [computed, visibility, b.measure, b.setStyle]) spy.mockClear();
  b.mark(count * 2, ...Array.from({ length: count }, (_, i) => i * 2));

  const labels = b.labels(),
    bars = b.marked();
  expect(labels).toHaveLength(count);
  expect(bars).toHaveLength(count);
  expect(insert.mock.contexts).toEqual([
    ...b.window.document.querySelectorAll("aside"),
    ...b.window.document.querySelectorAll("aside > p"),
  ]);
  const insertions = insert.mock.invocationCallOrder.slice(0, count);
  const moves = insert.mock.invocationCallOrder.slice(count);
  const renderChecks = visibility.mock.invocationCallOrder.filter((_, i) =>
    labels.some((label) => label === visibility.mock.contexts[i]),
  );
  const labelWrites = b.setStyle.mock.invocationCallOrder.filter((_, i) =>
    labels.some((el) => el.style === b.setStyle.mock.contexts[i]),
  );
  const barWrites = b.setStyle.mock.invocationCallOrder.filter((_, i) =>
    bars.some((el) => el.style === b.setStyle.mock.contexts[i]),
  );
  expect(insertions).toHaveLength(count);
  expect(renderChecks).toHaveLength(count);
  expect(moves).toHaveLength(count);
  expect(Math.max(...insertions)).toBeLessThan(Math.min(...renderChecks));
  expect(Math.max(...renderChecks)).toBeLessThan(Math.min(...moves));
  expect(labelWrites.length).toBeGreaterThanOrEqual(count);
  expect(Math.max(...computed.mock.invocationCallOrder)).toBeLessThan(Math.min(...labelWrites));
  expect(Math.max(...b.measure.mock.invocationCallOrder)).toBeLessThan(Math.min(...barWrites));
  const log = [
    ...[
      ...computed.mock.invocationCallOrder,
      ...visibility.mock.invocationCallOrder,
      ...b.measure.mock.invocationCallOrder,
    ].map((order) => ({ order, phase: "read" })),
    ...[...labelWrites, ...insertions, ...moves, ...barWrites].map((order) => ({ order, phase: "write" })),
  ].sort((a, b) => a.order - b.order);
  expect(log.filter((entry, i) => entry.phase !== log[i - 1]?.phase).map(({ phase }) => phase)).toEqual([
    "read",
    "write",
    "read",
    "write",
    "read",
    "write",
  ]);
});

function scrollPaneBridge(html: string, prepare?: (window: Window) => void) {
  let frame: FrameRequestCallback | undefined;
  const b = bridge(html, (window) => {
    Object.defineProperty(window, "requestAnimationFrame", {
      configurable: true,
      value: (callback: FrameRequestCallback) => {
        frame = callback;
        return 1;
      },
    });
    prepare?.(window);
  });
  function redrawAfterScroll(pane: Element) {
    pane.dispatchEvent(new b.window.Event("scroll"));
    required(frame)(0);
    frame = undefined;
  }
  return { ...b, redrawAfterScroll };
}

test("a scroll pane clips its changed paragraph and bar vertically to the border box", () => {
  const b = scrollPaneBridge(
    `<section style="overflow:auto;overflow-y:auto;height:120px">${"<p>Paragraph</p>".repeat(20)}</section>`,
  );
  const pane = b.query("section"),
    paragraph = b.query("p:nth-child(15)");
  b.rect(pane, 40, 100, 124);
  const measure = required(b.measure.getMockImplementation());
  b.measure.mockImplementation(function (this: Element) {
    if (this === paragraph) return new b.window.DOMRect(48, 400 - pane.scrollTop, 80, 150);
    return measure.call(this);
  });
  b.mark(20, 14);
  expect(b.labels()).toHaveLength(1);
  expect(b.marked()).toHaveLength(0);
  pane.scrollTop = 288;
  b.redrawAfterScroll(pane);
  expect(b.marked()).toHaveLength(1);
  expectStyles(b, required(b.marked()[0]), { left: "34px", top: "112px", height: "112px" });
  pane.scrollTop = 500;
  b.redrawAfterScroll(pane);
  expect(b.marked()).toHaveLength(0);
});

test.each(["inline", "contents"])("an overflowing %s wrapper does not clip a paragraph", (display) => {
  const b = bridge(`<span style="display:${display};overflow:hidden;overflow-y:hidden"><p>Changed</p></span>`);
  b.rect(b.query("span"), 0, 0, 1);
  b.rect(b.query("p"), 40, 100, 20);
  b.mark(1, 0);
  expect(b.marked()).toHaveLength(1);
  expectStyles(b, required(b.marked()[0]), { left: "26px" });
});

test("overflow-x clip clamps only the horizontal axis", () => {
  const b = scrollPaneBridge('<section style="overflow-x:clip;overflow-y:visible"><p>Changed</p></section>');
  const pane = b.query("section"),
    target = b.query("p");
  b.rect(pane, 80, 100, 20);
  b.rect(target, 60, 200, 10);
  b.mark(1, 0);
  expectStyles(b, required(b.marked()[0]), { left: "66px" });
  b.rect(target, 190, 200, 10);
  b.redrawAfterScroll(pane);
  expect(b.marked()).toHaveLength(0);
});

test.each([
  ["absolute", "position:static", 1],
  ["absolute", "position:relative", 0],
  ["fixed", "position:relative", 1],
  ["fixed", "transform:translateX(0)", 0],
] as const)("a %s target follows its containing block through a pane with %s", (position, paneStyle, bars) => {
  const b = bridge(
    `<section style="overflow:hidden;overflow-y:hidden;${paneStyle}"><div><p style="position:${position}">Changed</p></div></section>`,
  );
  b.rect(b.query("section"), 20, 100, 25);
  b.rect(b.query("p"), 25, 135, 10);
  b.mark(1, 0);
  expect(b.marked()).toHaveLength(bars);
});

test("after reaching a containing block, clipping follows that block's own position", () => {
  const b = bridge(
    '<section style="overflow-y:hidden"><div style="position:absolute"><p style="position:absolute">Changed</p></div></section>',
  );
  b.rect(b.query("section"), 20, 100, 25);
  b.rect(b.query("p"), 25, 135, 10);
  b.mark(1, 0);
  expect(b.marked()).toHaveLength(1);
});

test("a scaled pane clips at its transformed border box", () => {
  const b = bridge('<section style="transform:scale(0.5);overflow-y:auto;height:50px"><p>Changed</p></section>');
  b.rect(b.query("section"), 20, 100, 25);
  b.rect(b.query("p"), 25, 135, 10);
  b.mark(1, 0);
  expect(b.marked()).toHaveLength(0);
});

test("a diagram host uses its in-flow pane and restores the absolute source's pane on removal", () => {
  const b = bridge(
    '<section style="overflow-y:hidden"><pre class="mermaid" style="position:absolute">graph TD; A--&gt;B</pre></section>',
  );
  const pane = b.query("section");
  b.rect(pane, 0, 100, 25);
  b.mark(1, 0);
  expect(b.marked()).toHaveLength(1);
  const observe = vi.spyOn(b.window.ResizeObserver.prototype, "observe");
  const unobserve = vi.spyOn(b.window.ResizeObserver.prototype, "unobserve");
  b.message({ type: "recense:diagram", request: 1, index: 0, svg: "<svg/>", width: 100, height: 50 });
  expect(b.marked()).toHaveLength(0);
  expect(observe).toHaveBeenCalledWith(pane);
  b.message({ type: "recense:diagram", request: 1, index: 0, svg: null });
  expect(b.marked()).toHaveLength(1);
  expect(unobserve).toHaveBeenCalledWith(pane);
});

test("500 targets share 300 nested panes during apply and redraw", () => {
  const depth = 300,
    count = 500;
  const html =
    '<section style="overflow:auto">'.repeat(depth) + "<p>Changed</p>".repeat(count) + "</section>".repeat(depth);
  const b = scrollPaneBridge(html, (window) => {
    // Supply computed values directly so the test counts the bridge's work independently of the CSS engine.
    const block = window.document.createElement("div").style;
    block.setProperty("display", "block");
    const pane = window.document.createElement("div").style;
    pane.setProperty("display", "block");
    pane.setProperty("overflow-x", "auto");
    pane.setProperty("overflow-y", "auto");
    vi.spyOn(window, "getComputedStyle").mockImplementation((el) => (el.localName === "section" ? pane : block));
  });
  const panes = new Set<Element>(b.window.document.querySelectorAll("section"));
  const observe = vi.fn();
  vi.spyOn(b.window.ResizeObserver.prototype, "observe").mockImplementation(observe);
  const parents = vi.spyOn(b.window.Node.prototype, "parentElement", "get");
  const styled = vi.mocked(b.window.getComputedStyle);
  styled.mockClear();
  b.mark(count, ...Array.from({ length: count }, (_, i) => i));
  expect(styled.mock.calls.length).toBeLessThanOrEqual(count + depth + 2);
  expect(parents.mock.calls.length).toBeLessThan(12 * (count + depth));
  const watched = observe.mock.calls.map(([el]) => el);
  expect(watched).toHaveLength(count + depth + 2);
  expect(new Set(watched).size).toBe(watched.length);
  b.measure.mockClear();
  styled.mockClear();
  b.redrawAfterScroll(b.query("section"));
  expect(styled).not.toHaveBeenCalled();
  expect(b.measure.mock.contexts.filter((el) => panes.has(el as Element))).toHaveLength(depth);
  expect(b.measure.mock.calls.length).toBeLessThanOrEqual(count + depth + 3);
  expect(b.marked()).toHaveLength(1);
});

test.each([false, true])(
  "a run from a pane to the page anchors at the first visible target (clipped: %s)",
  (clipped) => {
    const b = bridge('<section style="overflow-y:auto"><p>In pane</p></section><p id="outside">On page</p>');
    const pane = b.query("section"),
      first = b.query("section p"),
      second = b.query("#outside");
    b.rect(pane, 400, 100, 120);
    b.rect(first, 400, clipped ? 60 : 150, 20);
    b.rect(second, 20, 300, 20);
    b.mark(2, 0, 1);
    const anchor = clipped ? second : first;
    expect(b.labels()).toEqual([anchor.firstChild]);
    expectStyles(b, required(b.marked()[0]), { left: "6px", top: clipped ? "300px" : "150px" });
  },
);

test("scrolling past the anchor keeps the bar beside the visible part of its run", () => {
  const b = scrollPaneBridge(
    '<main style="display:grid;overflow-x:clip;overflow-y:clip"><aside data-recense-widget style="display:flex"><p>Card</p></aside><p>Later</p></main>',
  );
  const pane = b.query("main"),
    card = b.query("aside");
  b.rect(pane, 40, 100, 120);
  b.rect(card, 20, 90, 50);
  b.rect(b.query("main > p"), 55, 180, 25);
  b.mark(2, 0, 1);
  const label = required(b.labels()[0]);
  expect(card.firstChild).toBe(label);
  b.rect(required(b.overlay()), 8, 12, 0);
  b.redrawAfterScroll(pane);
  expectStyles(b, required(b.marked()[0]), { left: "18px", top: "88px", height: "105px" });
  b.rect(card, 20, 30, 50);
  b.redrawAfterScroll(pane);
  expectStyles(b, required(b.marked()[0]), { left: "33px", top: "168px", height: "25px" });
  b.rect(card, 20, 105, 50);
  b.redrawAfterScroll(pane);
  expectStyles(b, required(b.marked()[0]), { left: "18px", top: "93px", height: "100px" });
  expect(b.labels()).toEqual([label]);
  expect(card.firstChild).toBe(label);
});

test("a table keeps its bar outside the pane as its left edge scrolls out of view", () => {
  const b = scrollPaneBridge(
    '<p>Intro</p><div style="overflow-x:auto"><table data-recense-widget><tr><td>Changed</td></tr></table><div style="width:800px"></div></div>',
  );
  const pane = b.query("div"),
    table = b.query("table"),
    intro = b.query("p");
  b.rect(pane, 40, 100, 120);
  b.rect(intro, 80, 40, 20);
  const measure = required(b.measure.getMockImplementation());
  b.measure.mockImplementation(function (this: Element) {
    if (this === table) return new b.window.DOMRect(80 - pane.scrollLeft, 130, 400, 60);
    return measure.call(this);
  });

  b.mark(2, 1);
  expect(b.labels()).toEqual([b.query("td").firstChild]);
  const label = required(b.labels()[0]);
  expect(b.marked().map((bar) => bar.style.left)).toEqual(["66px"]);
  pane.scrollLeft = 100;
  b.redrawAfterScroll(pane);
  expect(b.marked().map((bar) => bar.style.left)).toEqual(["26px"]);

  expect(b.labels()).toEqual([label]);

  // The intro anchors its own label even when the table sets the left edge of the bar.
  b.mark(2, 0, 1);
  expect(b.labels()).toEqual([intro.firstChild]);
  expect(b.marked().map((bar) => bar.style.left)).toEqual(["26px"]);
  pane.scrollLeft = 440;
  b.redrawAfterScroll(pane);
  expect(b.marked().map((bar) => bar.style.left)).toEqual(["66px"]);
});

test("resize and nested scroll update only bar geometry in overlay coordinates", () => {
  const observe = vi.fn(),
    disconnect = vi.fn();
  let resize: (() => void) | undefined, frame: FrameRequestCallback | undefined;
  const request = vi.fn((callback: FrameRequestCallback) => {
    frame = callback;
    return 1;
  });
  const b = bridge(
    '<section id="pane"><p>First</p><p>Second</p></section><form id="ResizeObserver"><input name="requestAnimationFrame"></form>',
    (window) => {
      Object.defineProperty(window, "ResizeObserver", {
        configurable: true,
        value: class {
          constructor(callback: () => void) {
            resize = callback;
          }
          observe(element: Element) {
            observe(element);
          }
          disconnect() {
            disconnect();
          }
        },
      });
      Object.defineProperty(window, "requestAnimationFrame", { configurable: true, value: request });
    },
  );
  // Simulate named properties shadowing the instance after the bridge captured its APIs.
  Object.defineProperty(b.window, "ResizeObserver", { value: b.query("form") });
  Object.defineProperty(b.window, "requestAnimationFrame", { value: b.query("input") });
  const pane = b.query("#pane"),
    first = b.query("p"),
    last = b.query("p + p");
  b.mark(2, 0, 1);
  const bar = required(b.marked()[0]),
    label = required(b.labels()[0]),
    overlay = required(b.overlay());
  expect(observe.mock.calls.map(([el]) => el)).toEqual([
    b.window.document.documentElement,
    b.window.document.body,
    first,
    last,
  ]);
  Object.defineProperty(b.window, "scrollX", { value: 15 });
  b.rect(overlay, 7, 12, 0);
  b.rect(first, 70, 90, 20);
  b.rect(last, 80, 150, 20);
  b.measure.mockClear();
  required(resize)();
  expect(b.measure.mock.contexts).not.toContain(label);
  expectStyles(b, bar, { left: "49px", top: "78px", height: "80px" });
  b.rect(last, -8, 130, 20);
  for (const target of [b.window, b.window.document, b.window.document.documentElement])
    target.dispatchEvent(new b.window.Event("scroll"));
  expect(request).not.toHaveBeenCalled();
  pane.dispatchEvent(new b.window.Event("scroll"));
  pane.dispatchEvent(new b.window.Event("scroll"));
  expect(request).toHaveBeenCalledTimes(1);
  expect(bar.style.height).toBe("80px");
  required(frame)(0);
  expectStyles(b, bar, { left: "-22px", top: "78px", height: "60px" });
  expect(b.labels()).toEqual([label]);
  expect(b.marked()).toEqual([bar]);
  b.mark(2);
  expect(disconnect).toHaveBeenCalledOnce();
  required(resize)();
  expect(b.marked()).toEqual([]);
  expect(b.labels()).toEqual([]);
  b.mark(2, 1);
  expect(b.overlay()).toBe(overlay);
});

test("layout events elsewhere in a fixed-height pane redraw moved bars together on the next frame", () => {
  const request = vi.fn<(callback: FrameRequestCallback) => number>().mockReturnValue(1);
  const b = bridge(
    '<section style="height:200px;overflow-y:auto"><details><summary>Fold</summary></details><img><p>Marked</p></section>',
    (window) => Object.defineProperty(window, "requestAnimationFrame", { configurable: true, value: request }),
  );
  const events = [
    ["details", "toggle"],
    ["img", "load"],
    ["details", "transitionend"],
    ["details", "transitioncancel"],
    ["details", "animationend"],
    ["details", "animationcancel"],
  ] as const;
  const target = b.query("p");
  b.rect(b.query("section"), 0, 0, 200);
  b.rect(target, 40, 20, 15);
  b.mark(2, 1);
  const bar = required(b.marked()[0]);
  let top = 20;
  for (const [selector, type] of events) {
    b.rect(target, 40, top + 10, 15);
    b.query(selector).dispatchEvent(new b.window.Event(type, { bubbles: false }));
    expect(request).toHaveBeenCalledOnce();
    b.query("img").dispatchEvent(new b.window.Event("load"));
    b.query("details").dispatchEvent(new b.window.Event("toggle"));
    expect(request).toHaveBeenCalledOnce();
    expect(bar.style.top).toBe(`${top}px`);
    required(request.mock.calls[0])[0](0);
    top += 10;
    expect(bar.style.top).toBe(`${top}px`);
    request.mockClear();
  }
  b.mark(2);
  for (const [selector, type] of events) b.query(selector).dispatchEvent(new b.window.Event(type, { bubbles: false }));
  expect(request).not.toHaveBeenCalled();
});

test.each(["ResizeObserver", "requestAnimationFrame"])("draws at apply time with no %s", (missing) => {
  const b = bridge("<main><p>Changed</p></main>", (window) =>
    Object.defineProperty(window, missing, { value: window.document.createElement("input") }),
  );
  b.rect(b.query("p"), 44, 80, 25);
  b.mark(1, 0);
  b.query("main").dispatchEvent(new b.window.Event("scroll"));
  expectStyles(b, required(b.marked()[0]), { left: "30px", top: "80px", height: "25px" });
});

function stubScrolling(b: Bridge, ...scrollers: Element[]) {
  return vi.spyOn(b.window.Element.prototype, "scrollTo").mockImplementation(function (
    this: Element,
    options: number | ScrollToOptions | undefined,
  ) {
    if (scrollers.includes(this) && typeof options === "object")
      this.scrollTop = Math.max(0, Math.round(options.top ?? 0));
  });
}

function readingPosition(b: Bridge, headingTop: () => number, sectionHeight = () => 400, frameHeight = 400) {
  const root = b.window.document.documentElement;
  const heading = b.query("h2"),
    next = b.query("h2:last-child");
  Object.defineProperty(b.window, "innerHeight", { value: frameHeight });
  const offset = (el: Element) => (el === heading ? headingTop() : el === next ? headingTop() + sectionHeight() : 0);
  b.measure.mockImplementation(function (this: Element) {
    return new b.window.DOMRect(40, offset(this) - root.scrollTop, 100, 20);
  });
  vi.spyOn(b.window.Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) {
    root.scrollTop = offset(this);
  });
  stubScrolling(b, root);
  root.scrollTop = 300;
  return () => {
    const top = heading.getBoundingClientRect().top;
    return {
      scroll: root.scrollTop,
      fraction: (Math.round(frameHeight / 4) - top) / (next.getBoundingClientRect().top - top),
    };
  };
}

function scrolledChangeRuns(spaceBeforeHeading = 300) {
  const b = bridge('<p id="before">Before</p><h2>Reading</h2><p id="current">Current line</p><h2>Next</h2>');
  const message = { type: "recense:changed", parts: 4, marks: [0, 2].map((index) => ({ index, revision: 2 })) };
  const level = (level: string) => b.message({ ...message, level });
  const before = b.query("#before"),
    current = b.query("#current");
  const text = required(current.firstChild);
  level("full");
  const flowHeight = (part: HTMLElement) => {
    const host = part.firstElementChild as HTMLElement | null;
    return host && host.style.position !== "absolute" ? 26 : 0;
  };
  const root = b.window.document.documentElement;
  const layoutShift = () => (root.getAttribute("data-recense-layout") === "wide" ? 40 : 0);
  const headingTop = () => spaceBeforeHeading + flowHeight(before) + layoutShift();
  const position = readingPosition(b, headingTop, () => 400 + flowHeight(current));
  root.scrollTop = 352;
  const textTop = () => headingTop() + 92 + flowHeight(current) - root.scrollTop;
  vi.spyOn(b.window.Range.prototype, "getBoundingClientRect").mockImplementation(function (this: Range) {
    expect(this.startContainer).toBe(text);
    expect(this.startOffset).toBe(4);
    return new b.window.DOMRect(40, textTop(), 0, 16);
  });
  return { b, level, position, text, textTop };
}

test.each(["caretPositionFromPoint", "caretRangeFromPoint"])(
  "%s holds the same text at the reading line across level switches",
  (method) => {
    const { b, level, text, textTop } = scrolledChangeRuns();
    // A reader who scrolls away from a goto must immediately get the text hold.
    b.message({ type: "recense:goto", heading: 0, label: "Reading", fraction: 0.25 });
    const root = b.window.document.documentElement;
    root.scrollTop = 352;
    class Caret {
      get offsetNode() {
        return text;
      }
      get offset() {
        return 4;
      }
    }
    Object.defineProperty(b.window, "CaretPosition", { configurable: true, value: Caret });
    const hit = vi.fn((_x: number, y: number) => {
      expect(y).toBe(100);
      expect(textTop()).toBeLessThanOrEqual(y);
      expect(textTop() + 16).toBeGreaterThan(y);
      if (method === "caretPositionFromPoint") return new Caret();
      const range = b.window.document.createRange();
      range.setStart(text, 4);
      range.collapse(true);
      return range;
    });
    Object.defineProperty(b.window.Document.prototype, method, { configurable: true, value: hit });
    // A named document property cannot replace the native hit test.
    Object.defineProperty(b.window.document, method, { value: b.query("p") });
    const initial = textTop();
    for (const next of ["quiet", "off", "full", "quiet", "full"]) {
      level(next);
      expect(Math.abs(textTop() - initial)).toBeLessThanOrEqual(1);
      // Only Full contributes the two 26px label hosts to the document's flow.
      expect(root.scrollTop).toBe(next === "full" ? 352 : 300);
    }
    expect(hit).toHaveBeenCalledTimes(5);
  },
);

test.each(["live", "scrolled away"])(
  "level switches hold the text and the next layout respects a %s goto pin",
  async (pin) => {
    const { b, level, position, text, textTop } = scrolledChangeRuns(4);
    Object.defineProperty(b.window.Document.prototype, "caretRangeFromPoint", {
      configurable: true,
      value: (_x: number, y: number) => {
        expect(textTop()).toBeLessThanOrEqual(y);
        expect(textTop() + 16).toBeGreaterThan(y);
        const range = b.window.document.createRange();
        range.setStart(text, 4);
        range.collapse(true);
        return range;
      },
    });
    const fraction = pin === "live" ? 122 / 426 : 0.5;
    b.message({ type: "recense:goto", heading: 0, label: "Reading", fraction });
    if (pin === "scrolled away") b.window.document.documentElement.scrollTop = 52;
    const initial = textTop();
    expect(initial).toBe(96);
    for (const next of ["quiet", "off", "full", "quiet"]) {
      level(next);
      expect(Math.abs(textTop() - initial)).toBeLessThanOrEqual(1);
    }
    // At zero scroll, only a live pin will trigger the return after layout.
    const held = position();
    expect(held.scroll).toBe(0);
    expect(held.fraction).not.toBeCloseTo(fraction);
    await b.window.happyDOM.waitUntilComplete();
    expect(b.post).toHaveBeenLastCalledWith({ type: "recense:position", heading: 0, fraction: held.fraction }, "*");
    b.message({ type: "recense:layout", wide: true });
    if (pin === "scrolled away") {
      expect(position().scroll).toBe(0);
      return;
    }
    expect(position()).toEqual({ scroll: 40, fraction: held.fraction });
    expect(Math.abs(textTop() - initial)).toBeLessThanOrEqual(1);
  },
);

function stubCaretPositions(b: Bridge, nodeAt: (x: number, y: number) => Node | null, textOffset: number) {
  class Caret {
    readonly node: Node;
    constructor(node: Node) {
      this.node = node;
    }
    get offsetNode() {
      return this.node;
    }
    get offset() {
      return this.node.nodeType === 3 ? textOffset : 0;
    }
  }
  const hit = vi.fn((x: number, y: number) => {
    const node = nodeAt(x, y);
    return node && new Caret(node);
  });
  Object.defineProperty(b.window, "CaretPosition", { configurable: true, value: Caret });
  Object.defineProperty(b.window.Document.prototype, "caretPositionFromPoint", { configurable: true, value: hit });
  return hit;
}

test.each([163, 26])("a gap after a goto at scrollTop %i holds the paragraph and re-aims the pin", async (start) => {
  const b = bridge('<h2>Reading</h2><p id="changed">Changed</p><p id="current">Last line</p><h2>Next</h2>');
  const marks = { type: "recense:changed", parts: 4, marks: [{ index: 1, revision: 2 }] };
  b.message({ ...marks, level: "full" });
  const changed = b.query("#changed"),
    heading = b.query("h2"),
    next = b.query("h2:last-child");
  const labelHeight = () => (changed.firstElementChild ? 26 : 0);
  const root = b.window.document.documentElement;
  const position = readingPosition(
    b,
    () => start + (root.dataset.recenseLayout === "wide" ? 40 : 0),
    () => 106 + labelHeight(),
  );
  const text = required(b.query("#current").firstChild),
    nextText = required(next.firstChild);
  const textTop = () => heading.getBoundingClientRect().top + 56 + labelHeight();
  vi.spyOn(b.window.Range.prototype, "getBoundingClientRect").mockImplementation(function (this: Range) {
    if (this.startContainer === nextText) return next.getBoundingClientRect();
    expect(this.startContainer).toBe(text);
    return new b.window.DOMRect(40, textTop(), 0, 16);
  });
  // The last line ends at 98. In the gap the caret snaps to the heading at 132.
  const hit = stubCaretPositions(b, (_x, y) => (y < 98 ? text : nextText), 0);
  b.message({ type: "recense:goto", heading: 0, label: "Reading" });
  expect(root.scrollTop).toBe(start);
  const initial = textTop();
  expect(initial).toBe(82);
  await b.window.happyDOM.waitUntilComplete();
  expect(b.post).toHaveBeenLastCalledWith({ type: "recense:position", heading: 0, fraction: 0 }, "*");

  b.message({ ...marks, level: "quiet" });
  expect(hit.mock.calls.map(([, y]) => y)).toEqual([100, 100, 100, 92]);
  expect(Math.abs(textTop() - initial)).toBeLessThanOrEqual(1);
  const held = position();
  expect(held).toEqual({ scroll: start - 26, fraction: 74 / 106 });
  await b.window.happyDOM.waitUntilComplete();
  expect(b.post).toHaveBeenLastCalledWith({ type: "recense:position", heading: 0, fraction: held.fraction }, "*");

  // At start = 26 the scroll is now zero, so only a live pin restores it after layout.
  b.message({ type: "recense:layout", wide: true });
  expect(position()).toEqual({ scroll: held.scroll + 40, fraction: held.fraction });
  expect(Math.abs(textTop() - initial)).toBeLessThanOrEqual(1);
});

test("a reading line on a Full label skips the closed shadow and holds the block text below", () => {
  const { b, level, text, textTop } = scrolledChangeRuns();
  b.message({ type: "recense:goto", heading: 0, label: "Reading" });
  const host = required(b.query("#current").firstElementChild);
  const shadowText = required(b.labelSpan(host)?.querySelector("span[aria-hidden]")?.firstChild);
  const initial = textTop();
  expect(initial).toBe(118);
  const hit = stubCaretPositions(
    b,
    (x, y) => {
      if (y >= 92 && y < 112) return x < b.window.innerWidth / 2 ? shadowText : host;
      return y >= 116 ? text : null;
    },
    4,
  );
  level("quiet");
  expect(hit.mock.calls.at(-1)).toEqual([b.window.innerWidth / 2, 116]);
  expect(host.isConnected).toBe(false);
  expect(Math.abs(textTop() - initial)).toBeLessThanOrEqual(1);
});

test.each(["live goto pin", "no pin"])("a tall image stays at the reading line with %s", async (pin) => {
  const b = bridge('<h2>Reading</h2><p>Changed</p><img alt="Diagram" height="600"><h2>Next</h2>');
  const marks = { type: "recense:changed", parts: 3, marks: [{ index: 1, revision: 2 }] };
  b.message({ ...marks, level: "full" });
  const root = b.window.document.documentElement;
  const image = b.query("img");
  const changed = b.query("p");
  const labelHeight = () => (changed.firstElementChild ? 26 : 0);
  const headingTop = () => 26 + (root.dataset.recenseLayout === "wide" ? 40 : 0);
  const position = readingPosition(b, headingTop, () => 700 + labelHeight(), 800);
  const measure = required(b.measure.getMockImplementation());
  b.measure.mockImplementation(function (this: Element) {
    if (this === image)
      return new b.window.DOMRect(0, headingTop() + 40 + labelHeight() - root.scrollTop, b.window.innerWidth, 600);
    return measure.call(this);
  });
  const imageTop = () => image.getBoundingClientRect().top;
  const caret = stubCaretPositions(b, () => null, 0);
  const elementHit = vi.spyOn(b.window.Document.prototype, "elementFromPoint").mockReturnValue(image);
  Object.defineProperty(b.window.document, "elementFromPoint", { value: image });
  if (pin === "live goto pin") b.message({ type: "recense:goto", heading: 0, label: "Reading" });
  else root.scrollTop = 90;
  const initial = imageTop();
  const scrollBefore = root.scrollTop;
  expect(scrollBefore).toBe(pin === "live goto pin" ? 26 : 90);
  expect(labelHeight()).toBe(26);
  vi.mocked(b.window.Element.prototype.scrollIntoView).mockClear();
  b.message({ ...marks, level: "quiet" });
  expect(labelHeight()).toBe(0);
  expect(b.window.Element.prototype.scrollIntoView).not.toHaveBeenCalled();
  expect(root.scrollTop).toBe(scrollBefore - 26);
  expect(Math.abs(imageTop() - initial)).toBeLessThanOrEqual(1);
  const rows = [200];
  for (let distance = 8; distance <= 96; distance += 8) rows.push(200 - distance, 200 + distance);
  expect(caret.mock.calls).toEqual(rows.flatMap((y) => [0.5, 0.25, 0.75].map((x) => [x * b.window.innerWidth, y])));
  expect(elementHit.mock.calls).toEqual([[b.window.innerWidth / 2, 200]]);
  const held = position();
  await b.window.happyDOM.waitUntilComplete();
  expect(b.post).toHaveBeenLastCalledWith({ type: "recense:position", heading: 0, fraction: held.fraction }, "*");
  if (pin === "live goto pin") {
    // At zero scroll only a live pin restores the image after the layout moves both headings.
    expect(held).toEqual({ scroll: 0, fraction: 174 / 700 });
    b.message({ type: "recense:layout", wide: true });
    expect(position()).toEqual({ scroll: 40, fraction: held.fraction });
    expect(Math.abs(imageTop() - initial)).toBeLessThanOrEqual(1);
  }
});

test("a level switch holds a container hit between its children when no text is near the reading line", () => {
  const b = bridge("<p>Changed</p><section><img><img></section>");
  b.mark(1, 0);
  const changed = b.query("p");
  const container = b.query("section");
  const root = b.window.document.documentElement;
  Object.defineProperty(b.window, "innerHeight", { value: 400 });
  root.scrollTop = 70;
  stubScrolling(b, root);
  stubCaretPositions(b, () => null, 0);
  vi.spyOn(b.window.Document.prototype, "elementFromPoint").mockReturnValue(container);
  const top = () => 110 + (changed.firstElementChild ? 26 : 0) - root.scrollTop;
  const measure = required(b.measure.getMockImplementation());
  b.measure.mockImplementation(function (this: Element) {
    return this === container ? new b.window.DOMRect(0, top(), 400, 200) : measure.call(this);
  });
  expect(top()).toBe(66);
  b.message({ type: "recense:changed", parts: 1, marks: [{ index: 0, revision: 2 }], level: "quiet" });
  expect(changed.firstElementChild).toBeNull();
  expect(root.scrollTop).toBe(44);
  expect(top()).toBe(66);
});

test("a layout hit on a Full label holds the label host's top", () => {
  const { b } = scrolledChangeRuns();
  const label = required(b.query("#current").firstElementChild);
  const root = b.window.document.documentElement;
  const measure = required(b.measure.getMockImplementation());
  b.measure.mockImplementation(function (this: Element) {
    if (this !== label) return measure.call(this);
    // The label moves 56 px with reflow while the heading moves 40 px.
    const offset = root.dataset.recenseLayout === "wide" ? 502 : 446;
    return new b.window.DOMRect(0, offset - root.scrollTop, b.window.innerWidth, 20);
  });
  stubCaretPositions(b, () => null, 0);
  vi.spyOn(b.window.Document.prototype, "elementFromPoint").mockReturnValue(label);
  expect(label.getBoundingClientRect().top).toBe(94);
  b.message({ type: "recense:layout", wide: true });
  expect(label.getBoundingClientRect().top).toBe(94);
  expect(b.window.Element.prototype.scrollIntoView).not.toHaveBeenCalled();
});

test.each(["body", "Full label"])("only the %s at the reading line leaves the scroll offset alone", (atLine) => {
  const { b, level } = scrolledChangeRuns();
  const root = b.window.document.documentElement;
  b.message({ type: "recense:goto", heading: 0, label: "Reading" });
  const label = required(b.query("#current").firstElementChild);
  const hit = vi
    .spyOn(b.window.Document.prototype, "elementFromPoint")
    .mockReturnValue(atLine === "body" ? b.window.document.body : label);
  const scroll = root.scrollTop;
  vi.mocked(b.window.Element.prototype.scrollIntoView).mockClear();
  vi.mocked(b.window.Element.prototype.scrollTo).mockClear();
  level("quiet");
  expect(label.isConnected).toBe(false);
  expect(hit.mock.calls).toEqual([0.5, 0.25, 0.75].map((x) => [x * b.window.innerWidth, 100]));
  expect(b.window.Element.prototype.scrollIntoView).not.toHaveBeenCalled();
  expect(b.window.Element.prototype.scrollTo).not.toHaveBeenCalled();
  expect(root.scrollTop).toBe(scroll);
});

test.each([
  { where: "above the pane", indices: [0], paneScroll: 0, documentShift: 26, insideShift: 0 },
  { where: "inside a scrolled pane", indices: [1], paneScroll: 40, documentShift: 0, insideShift: 26 },
  { where: "both above and inside a pane", indices: [0, 1], paneScroll: 40, documentShift: 26, insideShift: 26 },
  {
    where: "inside an overflow-hidden pane",
    indices: [1],
    overflowY: "hidden",
    paneScroll: 0,
    documentShift: 26,
    insideShift: 0,
    paneTopAfter: 54,
  },
])(
  "adding Full labels $where keeps the pane and its text in view",
  ({ indices, overflowY = "auto", paneScroll, documentShift, insideShift, paneTopAfter = 80 }) => {
    const b = bridge(
      `<style>section {height:160px; overflow-y:${overflowY}}</style><p id="outside">Outside</p>` +
        '<section><p id="inside">Inside</p><p id="current">Reading</p><div style="height:600px"></div></section>',
    );
    const marks = {
      type: "recense:changed",
      parts: 3,
      marks: indices.map((index) => ({ index, revision: index + 1 })),
    };
    b.message({ ...marks, level: "quiet" });
    const root = b.window.document.documentElement;
    const pane = b.query("section"),
      outside = b.query("#outside"),
      inside = b.query("#inside"),
      current = b.query("#current");
    const text = required(current.firstChild);
    Object.defineProperty(b.window, "innerHeight", { value: 400 });
    root.scrollTop = 160;
    pane.scrollTop = paneScroll;
    // Scripted scrolling works even on an overflowing pane with overflow-y: hidden.
    stubScrolling(b, root, pane);
    const paneTop = () => 240 + (outside.firstElementChild ? 26 : 0) - root.scrollTop;
    const textTop = () => paneTop() + 20 + paneScroll + (inside.firstElementChild ? 26 : 0) - pane.scrollTop;
    b.measure.mockImplementation(function (this: Element) {
      if (this === current) return new b.window.DOMRect(40, textTop(), 100, 16);
      if (this === pane) return new b.window.DOMRect(30, paneTop(), 180, 160);
      return new b.window.DOMRect(0, -root.scrollTop, 200, 400);
    });
    stubCaretPositions(b, () => text, 0);
    vi.spyOn(b.window.Range.prototype, "getBoundingClientRect").mockImplementation(function (this: Range) {
      expect(this.startContainer).toBe(text);
      return current.getBoundingClientRect();
    });
    expect(paneTop()).toBe(80);
    expect(textTop()).toBe(100);
    b.message({ ...marks, level: "full" });
    expect(pane.scrollTop).toBe(paneScroll + insideShift);
    expect(root.scrollTop).toBe(160 + documentShift);
    expect(Math.abs(paneTop() - paneTopAfter)).toBeLessThanOrEqual(1);
    expect(Math.abs(textTop() - 100)).toBeLessThanOrEqual(1);
  },
);

test.each([
  { transform: "scale(2)", height: 160, boxHeight: 320, scrollScale: 2, runs: 1 },
  { transform: "none", height: 100.48, boxHeight: 100.48, scrollScale: 1, runs: 40 },
  { transform: "skewY(45deg)", height: 160, boxHeight: 360, scrollScale: 1, runs: 1 },
])(
  "Full labels hold the reading line in a $height px pane with transform $transform when the document cannot scroll",
  ({ transform, height, boxHeight, scrollScale, runs }) => {
    const b = bridge(
      `<section style="height:${height}px; overflow-y:auto; transform:${transform}">${"<p>Changed</p>".repeat(runs)}<p>Reading</p></section>`,
    );
    const marks = {
      type: "recense:changed",
      parts: runs + 1,
      marks: Array.from({ length: runs }, (_, index) => ({ index, revision: 2 + (index % 2) })),
    };
    b.message({ ...marks, level: "quiet" });
    const pane = b.query("section"),
      current = b.query("p:last-child");
    const text = required(current.firstChild);
    Object.defineProperty(b.window, "innerHeight", { value: 400 });
    stubScrolling(b, pane);
    const initialScroll = 10;
    pane.scrollTop = initialScroll;
    vi.spyOn(b.window.HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
      return this === pane ? Math.round(height) : 0;
    });
    const textTop = () => 100 + scrollScale * (b.labels().length * 26 + initialScroll - pane.scrollTop);
    b.measure.mockImplementation(function (this: Element) {
      if (this === pane) return new b.window.DOMRect(0, 50, 200, boxHeight);
      return new b.window.DOMRect(0, this === current ? textTop() : 0, 200, 16 * scrollScale);
    });
    stubCaretPositions(b, () => text, 0);
    vi.spyOn(b.window.Range.prototype, "getBoundingClientRect").mockImplementation(() =>
      current.getBoundingClientRect(),
    );
    expect(textTop()).toBe(100);
    b.message({ ...marks, level: "full" });
    expect(b.labels()).toHaveLength(runs);
    expect(Math.abs(textTop() - 100)).toBeLessThanOrEqual(1);
    expect(pane.scrollTop).toBe(initialScroll + 26 * runs);
    // In the scaled pane the first scroll on label removal clamps at zero.
    b.message({ ...marks, level: "quiet" });
    expect(Math.abs(textTop() - 100)).toBeLessThanOrEqual(1);
  },
);

test("arriving and changing marks hold the current heading and fraction as the label moves", () => {
  const b = bridge("<p>Before</p><h2>Reading</h2><p>After</p><h2>Next</h2>");
  const position = readingPosition(b, () =>
    b.labels().some((label) => label.parentElement === b.query("p")) ? 326 : 300,
  );
  // The reading line (100px) is a quarter of the way from Reading to Next.
  for (const [index, scroll] of [
    [0, 326],
    [2, 300],
  ] as const) {
    b.mark(4, index);
    expect(position()).toEqual({ scroll, fraction: 0.25 });
  }
});

test("regrouping marks in a widget on theme change holds the reading heading and fraction", () => {
  const b = bridge(
    "<style>html[data-theme=dark] {--widget-display:block} aside {display:var(--widget-display, contents)}</style><p>Start</p>" +
      "<aside data-recense-widget><p>A</p><p>Stable</p><p>B</p></aside><h2>Reading</h2><h2>Next</h2>",
  );
  const position = readingPosition(b, () => 300 + b.labels().length * 26);
  b.mark(6, 1, 3);
  expect(b.labels()).toHaveLength(2);
  expect(position()).toEqual({ scroll: 352, fraction: 0.25 });
  b.message({ type: "recense:theme", mode: "dark", scales: {}, tokens: {} });
  expect(b.labels()).toEqual([b.query("aside").firstChild]);
  expect(position()).toEqual({ scroll: 326, fraction: 0.25 });
});
