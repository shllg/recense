// @vitest-environment node
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { LIMITS } from "@recense/contract";
import {
  type CSSStyleDeclaration,
  type DOMRect,
  type Element,
  type HTMLDivElement,
  type HTMLElement,
  type HTMLSpanElement,
  type Node,
  type ShadowRoot,
  Window,
} from "happy-dom";
import dynamicIconImports from "lucide-react/dynamicIconImports.mjs";
import { afterEach, expect, test, vi } from "vitest";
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
  // happy-dom lacks assignedSlot; browsers return null for an unslotted element.
  if (!Object.getOwnPropertyDescriptor(window.Element.prototype, "assignedSlot"))
    Object.defineProperty(window.Element.prototype, "assignedSlot", { configurable: true, get: () => null });
  const post = vi.fn();
  const parent = { postMessage: post };
  Object.defineProperty(window, "parent", { value: parent });
  const shadows = vi.spyOn(window.Element.prototype, "attachShadow");
  const setStyle = vi.spyOn(window.CSSStyleDeclaration.prototype, "setProperty");
  const rects = new Map<Element, DOMRect>();
  const rect = (element: Element, left: number, top: number, height: number) =>
    rects.set(element, new window.DOMRect(left, top, 100, height));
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
  const floatingLabels = () => {
    const host = overlay();
    const root = host && rootOf(host);
    return Array.from(root?.children ?? []).filter((el): el is HTMLSpanElement => el instanceof window.HTMLSpanElement);
  };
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
    floatingLabels,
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

function expectSiblingTargets(b: Bridge, expected: string[]) {
  expect(b.marked()).toHaveLength(expected.length);
  expect(b.labels().map((host) => ownText(required(host.nextElementSibling)))).toEqual(expected);
}

function expectPartOrder(html: string, expected: string[]) {
  // Give every part its own run and remove the UA's table layout so even cells are individual targets.
  const b = bridge(`<style>* { display: block }</style>${html}`);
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
  expectSiblingTargets(b, ["Changed before", "Changed after"]);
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
  expectSiblingTargets(b, ["Changed", "Added"]);
  expect(b.labels().map(b.labelText)).toEqual(["Changed in rev 2", "Changed in rev 2"]);
  for (const host of b.labels()) {
    expect(host.shadowRoot).toBeNull();
    expect(host.childNodes).toHaveLength(0);
    expect(host.parentNode).toBe(b.window.document.body);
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
  expectSiblingTargets(b, ["Changed"]);
  expect(b.labels().map(b.labelText)).toEqual(["Changed in rev 2"]);
  expectMarkColors(b, light);
  for (const host of b.labels()) {
    expect(host.style.getPropertyValue("all")).toBe("initial");
    expect(host.style.getPropertyPriority("all")).toBe("important");
    expect(host.style.getPropertyValue("display")).toBe("block");
    expect(host.style.getPropertyPriority("display")).toBe("important");
    expect(host.style.getPropertyPriority("margin-top")).toBe("important");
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
  expectSiblingTargets(b, ["Two"]);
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
  const label = b.labels()[0];
  const bad = [
    { ...good, extra: true },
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
    expectSiblingTargets(b, ["One"]);
    expect(b.labels()).toEqual([label]);
  }
  b.message({ ...good, marks: [] }, {});
  expect(b.labels()).toEqual([label]);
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
  expectSiblingTargets(b, ["Safe link SVG"]);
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
  expectSiblingTargets(b, [`Part ${LIMITS.htmlPartsPerDoc - 1}`]);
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
  const insert = vi.spyOn(b.window.Node.prototype, "insertBefore");
  let previous = pre;
  for (const render of [true, false]) {
    const oldLabel = previous.previousElementSibling;
    for (const spy of [styled, insert, observe, unobserve]) spy.mockClear();
    b.message({
      type: "recense:diagram",
      request,
      index: 0,
      ...(render ? { svg: "<svg/>", width: 100, height: 50 } : { svg: null }),
    });
    const target = render ? b.query("[data-recense-diagram]") : pre;
    const label = target.previousElementSibling;
    expect(b.marked()).toHaveLength(count);
    expect(b.labels()).toEqual([...otherLabels, label]);
    expect(oldLabel?.isConnected).toBe(false);
    expect(target.parentElement).toBe(b.query("details"));
    expect(target.children).toHaveLength(0);
    expect(styled.mock.calls.every(([el]) => el === target || el === target.parentElement)).toBe(true);
    expect(styled.mock.calls.length).toBeLessThanOrEqual(2);
    expect(insert.mock.calls.some(([el]) => otherLabels.some((other) => el === other))).toBe(false);
    expect(unobserve.mock.calls).toEqual([[previous], [oldLabel]]);
    expect(observe.mock.calls).toEqual([[target], [label]]);
    expect(pre.textContent).toBe("graph TD; A-->B");
    previous = target;
  }
});

test("a diagram arriving for a hidden source gains a sibling label and a bar", () => {
  const b = bridge('<style>pre.mermaid {display:none}</style><pre class="mermaid">graph TD; A--&gt;B</pre>');
  const pre = b.query("pre");
  b.hidden.add(pre);
  b.mark(1, 0);
  expect(b.labels()).toHaveLength(0);
  expect(b.marked()).toHaveLength(0);
  b.message({ type: "recense:diagram", request: 1, index: 0, svg: "<svg/>", width: 100, height: 50 });
  expect(b.labels()).toEqual([b.query("[data-recense-diagram]").previousElementSibling]);
  expect(b.marked()).toHaveLength(1);
  b.message({ type: "recense:diagram", request: 1, index: 0, svg: null });
  expect(b.labels()).toHaveLength(0);
  expect(b.marked()).toHaveLength(0);
});

test("marks applied after a diagram arrives put its label before the host in closed details", () => {
  const b = bridge('<details><summary>Fold</summary><pre class="mermaid">graph TD; A--&gt;B</pre></details>');
  b.message({ type: "recense:diagram", request: 1, index: 0, svg: "<svg/>", width: 100, height: 50 });
  const host = b.query("[data-recense-diagram]");
  b.hidden.add(host);
  b.mark(2, 1);
  expect(b.labels()).toEqual([host.previousElementSibling]);
  expect(host.children).toHaveLength(0);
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
  const measure = required(b.measure.getMockImplementation());
  b.measure.mockImplementation(function (this: Element) {
    if (this.nextElementSibling === paragraph) return new b.window.DOMRect(left, 44, 100, 20);
    return measure.call(this);
  });
  b.rect(paragraph, left, 70, 45);
  b.mark(1, 0);
  expect(b.marked()).toHaveLength(1);
  const bar = required(b.marked()[0]);
  expect(bar.style.left).toBe(`${x}px`);
  expect(bar.style.width).toBe("2px");
  if (left >= 14) expect(left - Number.parseFloat(bar.style.left) - Number.parseFloat(bar.style.width)).toBe(12);
  expectStyles(b, required(b.labels()[0]), { "margin-left": "0px" });
  expect(paragraph.getAttribute("style")).toBeNull();
});

test("one continuous bar spans the list from the sibling label to the last item", () => {
  const b = bridge("<ul><li>First</li><li>Second</li><li>Third</li></ul>");
  const list = b.query("ul");
  b.rect(list, 50, 100, 200);
  for (const [index, item] of [...list.children].entries()) b.rect(item, 80, 130 + 60 * index, 32);
  const measure = required(b.measure.getMockImplementation());
  b.measure.mockImplementation(function (this: Element) {
    if (this.parentElement === list && this.localName === "div") return new b.window.DOMRect(80, 104, 150, 20);
    return measure.call(this);
  });
  b.mark(3, 0, 1, 2);
  expect(b.labels()).toEqual([list.firstElementChild]);
  expectStyles(b, required(b.labels()[0]), { "margin-left": "-30px" });
  expect(b.labels()[0]?.nextElementSibling).toBe(b.query("li"));
  expect(b.marked()).toHaveLength(1);
  expectStyles(b, required(b.marked()[0]), { left: "36px", top: "104px", height: "178px" });
});

const mockup =
  '<div id="mockup" style="border: 1px solid black"><div style="background-color: white">' +
  '<div style="display: flex"><button>Open</button><button>Save</button></div>' +
  '<ul><li>Draft</li><li>Published</li></ul><div style="box-shadow: 0 1px 2px black"><p>Popup</p></div></div></div>';
test.each([
  [1, 2, 3, 4],
  [2, 4],
])("a mockup groups all its changed pieces at the highest revision (%j)", (...indices) => {
  const b = bridge(`<h1>Manual</h1>${mockup}<h2>Editing</h2><p>A</p><p>B</p><h2>Sharing</h2><p>C</p>`);
  const widget = b.query("#mockup");
  const contents = [...widget.querySelectorAll("*")];
  b.rect(widget, 120, 80, 240);
  b.message({
    type: "recense:changed",
    parts: 10,
    marks: indices.map((index) => ({ index, revision: index === 2 ? 7 : 3 })),
  });
  expect(b.labels()).toEqual([widget.previousElementSibling]);
  expect(b.labels().map(b.labelText)).toEqual(["Changed in rev 7"]);
  expect([...widget.querySelectorAll("*")]).toEqual(contents);
  expect(b.marked()).toHaveLength(1);
  expectStyles(b, required(b.marked()[0]), { left: "106px", top: "0px", height: "320px" });
});

test("widget detection reads each computed style once and respects serialized alpha", () => {
  const colours = [
    ["transparent", "p"],
    ["rgba(10, 20, 30, 0)", "p"],
    ["rgb(10 20 30 / 0%)", "p"],
    ["color(display-p3 1 0 0 / 0)", "p"],
    ["oklch(0.7 0.12 295 / 0.00)", "p"],
    ["rgb(10, 20, 0)", "aside"],
    ["oklch(0.7 0.12 295 / 0.01)", "aside"],
  ] as const;
  const html = colours.map(([colour]) => `<aside data-colour="${colour}"><p>First</p><p>Second</p></aside>`).join("");
  const reads: Element[] = [];
  const b = bridge(html, (window) => {
    // happy-dom's CSS parser doesn't serialize modern colours. Supply the browser's computed values.
    const backgrounds = new Map<CSSStyleDeclaration, string>();
    const computed = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((el) => {
      reads.push(el);
      const style = computed(el);
      const colour = el.getAttribute("data-colour");
      if (colour) backgrounds.set(style, colour);
      return style;
    });
    const get = window.CSSStyleDeclaration.prototype.getPropertyValue;
    vi.spyOn(window.CSSStyleDeclaration.prototype, "getPropertyValue").mockImplementation(function (
      this: CSSStyleDeclaration,
      key: string,
    ) {
      return (key === "background-color" ? backgrounds.get(this) : undefined) ?? get.call(this, key);
    });
  });
  b.message({
    type: "recense:changed",
    parts: 2 * colours.length,
    marks: colours.map((_, i) => ({ index: 2 * i, revision: i + 1 })),
  });
  expect(b.labels().map((host) => host.nextElementSibling?.localName)).toEqual(colours.map(([, tag]) => tag));
  expect(new Set(reads).size).toBe(reads.length);
});

test("a card holding three of five parts gets one bar and label outside the card", () => {
  const b = bridge(
    '<p>Before</p><aside style="border:1px solid black"><div style="display:flex"><button>Open</button>' +
      "<button>Save</button></div><ul><li>One</li><li>Two</li></ul></aside><p>After</p>",
  );
  const card = b.query("aside");
  const children = [...card.querySelectorAll("*")];
  b.rect(card, 50, 80, 160);
  b.mark(5, 1, 3);
  expect(b.labels()).toEqual([card.previousElementSibling]);
  expect([...card.querySelectorAll("*")]).toEqual(children);
  expect(b.marked()).toHaveLength(1);
  expectStyles(b, required(b.marked()[0]), { left: "36px", height: "240px" });
});

test("a leading card groups its changed button and last list item before four plain paragraphs", () => {
  // The contents wrappers give each button its own part while the buttons lay out in one flex row.
  const buttons = ["Open", "Save", "Close"].map(
    (text) => `<div style="display:contents"><button>${text}</button></div>`,
  );
  const b = bridge(
    `<aside style="border:1px solid black"><div style="display:flex">${buttons.join("")}</div>` +
      `<ul><li>First</li><li>Last</li></ul></aside>${"<p>Plain</p>".repeat(4)}`,
  );
  const card = b.query("aside");
  const children = [...card.querySelectorAll("*")];
  b.rect(card, 50, 80, 160);
  b.mark(9, 1, 4);
  expect(b.labels()).toEqual([card.previousElementSibling]);
  expect([...card.querySelectorAll("*")]).toEqual(children);
  expect(b.marked()).toHaveLength(1);
  expectStyles(b, required(b.marked()[0]), { left: "36px", height: "240px" });
});

test.each(["grid", "flex"])("a %s frame containing an h2 keeps its parts separate", (display) => {
  const b = bridge(`<p>Preamble</p><div style="display:${display}"><h2>Section</h2><p>Changed</p></div><p>A</p>`);
  const paragraph = b.query("div > p");
  b.rect(paragraph, 150, 90, 30);
  b.mark(4, 2);
  expect(b.labels()).toEqual([paragraph.firstElementChild]);
  expectStyles(b, required(b.marked()[0]), { left: "136px", top: "90px", height: "30px" });
});

test.each([
  ["a grid main", '<p>Intro</p><aside style="background:blue"><main style="display:grid">', "</main></aside>", 1],
  ["a whole-document box", '<div style="display:grid">', "</div>", 0],
] as const)("%s keeps two changed block children in separate runs", (_, start, end, offset) => {
  const b = bridge(`${start}<p>A</p><p id="b">B</p><p>C</p><p id="d">D</p>${end}`);
  const second = b.query("#b"),
    fourth = b.query("#d");
  b.mark(4 + offset, 1 + offset, 3 + offset);
  expect(b.marked()).toHaveLength(2);
  expect(b.labels()).toEqual([second.firstElementChild, fourth.firstElementChild]);
});

test("a grid main keeps each heading's label and bar in its own run", () => {
  const b = bridge('<main style="display:grid"><h2>First</h2><p>Stable</p><h3>Second</h3></main>');
  const first = b.query("h2"),
    second = b.query("h3");
  b.rect(first, 80, 100, 40);
  b.rect(second, 90, 300, 30);
  b.mark(3, 0, 2);
  expect(b.labels()).toEqual([first.firstElementChild, second.firstElementChild]);
  expect(b.marked().map((bar) => [bar.style.top, bar.style.height])).toEqual([
    ["100px", "40px"],
    ["300px", "30px"],
  ]);
  for (const label of b.labels()) expectStyles(b, label, { margin: "0 0 14px" });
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

test("a block card in a grid takes its label inside", () => {
  const b = bridge(
    '<main style="display:grid"><h2>Guide</h2><aside style="background:blue"><p>Changed</p></aside></main>',
  );
  b.mark(2, 1);
  expect(b.labels()).toEqual([b.query("aside").firstElementChild]);
  expect(b.query("main").children).toHaveLength(2);
});

test("in a flex body a heading takes its label inside and a flex card takes a floating label", () => {
  const b = bridge(
    '<body style="display:flex"><h3>Changed</h3><p>Stable</p><aside style="display:flex;border:1px solid"><p>Card</p></aside></body>',
  );
  const heading = b.query("h3"),
    card = b.query("aside");
  b.rect(heading, 40, 60, 30);
  b.rect(card, 80, 220, 40);
  b.mark(3, 0, 2);
  expect(b.labels()).toEqual([heading.firstElementChild]);
  expectStyles(b, required(b.labels()[0]), { margin: "0 0 14px" });
  expect(heading.textContent).toBe("Changed");
  expect(card.children).toHaveLength(1);
  const hidden = required(card.previousElementSibling) as HTMLElement;
  expect(hidden.childNodes).toHaveLength(0);
  expect(hidden.shadowRoot).toBeNull();
  expect(b.rootOf(hidden)?.childNodes).toHaveLength(1);
  expect(b.rootOf(hidden)?.firstChild?.nodeValue).toBe("Changed in revision 2");
  expectStyles(b, hidden, {
    all: "initial",
    position: "absolute",
    width: "1px",
    height: "1px",
    overflow: "hidden",
    clip: "rect(0 0 0 0)",
    "white-space": "nowrap",
  });
  const floating = required(b.floatingLabels()[0]);
  expect(floating.textContent).toBe("Changed in rev 2");
  expectStyles(b, floating, {
    position: "absolute",
    left: "80px",
    top: "194px",
    background: light.background,
    color: light.text,
  });
  expect(b.marked().map((bar) => [bar.style.top, bar.style.height])).toEqual([
    ["60px", "30px"],
    ["194px", "66px"],
  ]);
  expect(b.select(card)?.quote).toBe("Card");
  b.mark(3, 0);
  expect(b.floatingLabels()).toHaveLength(0);
  expect(hidden.isConnected).toBe(false);
});

test("a flex summary takes a floating label and leaves its content intact", () => {
  const b = bridge('<details><summary style="display:flex">Fold</summary><p>Text</p></details>');
  b.mark(2, 0);
  expect(b.query("summary").children).toHaveLength(0);
  expect(b.rootOf(required(b.query("summary").previousElementSibling))?.firstChild?.nodeValue).toBe(
    "Changed in revision 2",
  );
  expect(b.floatingLabels()).toHaveLength(1);
});

test("a contents wrapper in block flow takes a sibling label before the paragraph", () => {
  const b = bridge('<p>First</p><aside style="display:contents;background-color:red"><p>A</p><p>B</p></aside>');
  b.rect(b.query("aside"), 0, 0, 0);
  const paragraph = b.query("aside > p");
  b.rect(paragraph, 60, 40, 20);
  b.rect(b.query("aside > p + p"), 60, 100, 20);
  b.mark(3, 1, 2);
  expect(b.labels()).toEqual([paragraph.previousElementSibling]);
  expect(b.labels()[0]?.parentElement).toBe(b.query("aside"));
  expect(b.marked()).toHaveLength(1);
  expectStyles(b, required(b.marked()[0]), { left: "46px", top: "0px", height: "120px" });
});

function tableDisplays(window: Window) {
  // happy-dom drops table-cell and table-caption even from its own UA stylesheet.
  const defaults = new Map<CSSStyleDeclaration, string>();
  for (const el of window.document.querySelectorAll("td, th, caption"))
    defaults.set(window.getComputedStyle(el), el.localName === "caption" ? "table-caption" : "table-cell");
  const get = window.CSSStyleDeclaration.prototype.getPropertyValue;
  vi.spyOn(window.CSSStyleDeclaration.prototype, "getPropertyValue").mockImplementation(function (
    this: CSSStyleDeclaration,
    name: string,
  ) {
    return get.call(this, name) || (name === "display" ? (defaults.get(this) ?? "") : "");
  });
}

test.each([
  ["summary", "<details><summary>Summary</summary></details>"],
  ["caption", "<table><caption>Caption</caption></table>"],
  ["td", "<table><tr><td>Cell</td></tr></table>"],
  ["legend", "<fieldset><legend>Legend</legend></fieldset>"],
])("a %s with a restricted insertion point keeps the label inside, even when hidden", (tag, html) => {
  const b = bridge(html, tableDisplays);
  const target = b.query(tag);
  b.hidden.add(target);
  b.mark(1, 0);
  expect(b.labels()).toEqual([target.firstElementChild]);
  expectStyles(b, required(b.labels()[0]), { margin: "0 0 6px" });
  expect(b.marked()).toHaveLength(0);
});

test("a changed cell in a table frame takes its label inside the cell", () => {
  const b = bridge("<table><caption>First part</caption><tr><td>Changed</td></tr></table>", tableDisplays);
  b.mark(2, 1);
  expect(b.labels()).toEqual([b.query("td").firstElementChild]);
  expect(b.marked()).toHaveLength(1);
});

test("a sibling label inside closed details folds with its paragraph", () => {
  const b = bridge("<details><summary>Fold</summary><p>Paragraph</p></details>");
  const target = b.query("p");
  b.hidden.add(target);
  b.mark(2, 1);
  expect(b.labels()).toEqual([target.previousElementSibling]);
  expect(b.labels()[0]?.parentElement).toBe(b.query("details"));
  expect(b.query("summary").children).toHaveLength(0);
  expect(b.marked()).toHaveLength(0);
});

test("a paragraph hidden by its own display in a closed fold gets no sibling label", () => {
  const b = bridge('<details><summary>Fold</summary><p style="display:none">Hidden</p></details>');
  b.hidden.add(b.query("p"));
  b.mark(2, 1);
  b.query("details").setAttribute("open", "");
  expect(b.labels()).toHaveLength(0);
  expect(b.marked()).toHaveLength(0);
});

test("a hidden first target leaves the label before the next visible target", () => {
  const b = bridge('<p style="display:none">Hidden</p><p id="visible">Visible</p>');
  b.hidden.add(b.query("p"));
  b.rect(b.query("#visible"), 60, 100, 30);
  b.mark(2, 0, 1);
  expect(b.labels()).toEqual([b.query("#visible").previousElementSibling]);
  expect(b.marked()).toHaveLength(1);
  expectStyles(b, required(b.marked()[0]), { left: "46px", height: "130px" });
});

test("a hidden widget among visible siblings has no orphan label or bar", () => {
  const b = bridge('<p>Before</p><aside style="display:flex"><p>Hidden</p></aside><p>After</p>');
  b.hidden.add(b.query("aside"));
  b.mark(3, 1);
  expect(b.labels()).toHaveLength(0);
  expect(b.marked()).toHaveLength(0);
});

test("a nested list ends at the outer item's bottom", () => {
  const b = bridge("<ul><li>First<ul><li>Inner</li></ul>Tail</li></ul>");
  b.rect(b.query("li"), 60, 100, 200);
  b.rect(b.query("li li"), 80, 150, 30);
  b.mark(2, 0, 1);
  expect(b.marked()).toHaveLength(1);
  expectStyles(b, required(b.marked()[0]), { top: "0px", height: "300px" });
});

test("label typography, accessible text and History paths match ChangedMarker", async () => {
  const b = bridge("<h2>Guide</h2>");
  const heading = b.query("h2");
  b.mark(1, 0);
  const host = required(b.labels()[0]);
  expect(heading.previousSibling).toBe(host);
  expect(heading.textContent).toBe("Guide");
  expect(heading.children).toHaveLength(0);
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

test.each([
  ["p", 20, -14],
  ["p", 2, 6],
  ["h1", 0, 6],
  ["h3", 0, 14],
  ["h5", 0, 6],
  ["h6", 0, 6],
  ["h4", 30, -16],
  ["h2", 4, 14],
])("the sibling label for %s preserves its %ipx top margin and collapses the gap", (tag, top, bottom) => {
  const b = bridge(
    `<style>${tag}:first-child {margin-top: 99px} div + ${tag} {margin-top:${top}px}</style><${tag}>Title</${tag}>`,
  );
  b.mark(1, 0);
  expectStyles(b, required(b.labels()[0]), { "margin-top": `${top}px`, "margin-bottom": `${bottom}px` });
});

test.each([2, 20])("applying %i runs batches label insertion, margin reads, margin writes and redraw", (count) => {
  const b = bridge(
    `<style>p:nth-child(odd) {margin-top: 3%}</style>${"<p>Marked</p><p>Stable</p>".repeat(count)}` +
      '<main style="display:grid"><aside style="display:flex"><p>Card</p></aside></main>',
    (window) => {
      vi.spyOn(window, "getComputedStyle");
    },
  );
  const insert = vi.spyOn(b.window.Node.prototype, "insertBefore");
  const property = vi.spyOn(b.window.CSSStyleDeclaration.prototype, "getPropertyValue");
  const computed = vi.mocked(b.window.getComputedStyle);
  const visibility = vi.mocked(b.window.Element.prototype.checkVisibility);
  for (const spy of [computed, visibility, b.measure, b.setStyle]) spy.mockClear();
  b.mark(count * 2 + 1, ...Array.from({ length: count + 1 }, (_, i) => i * 2));

  const labels = b.labels(),
    bars = b.marked();
  expect(labels).toHaveLength(count);
  expect(bars).toHaveLength(count + 1);
  expect(b.floatingLabels()).toHaveLength(1);
  const hosts = [...labels, required(b.query("aside").previousElementSibling)];
  const drawing = [...bars, ...b.floatingLabels()];
  const insertions = insert.mock.invocationCallOrder.filter((_, i) =>
    hosts.some((el) => el === insert.mock.calls[i]?.[0]),
  );
  const marginReads = property.mock.invocationCallOrder.filter((_, i) => property.mock.calls[i]?.[0] === "margin-top");
  const marginWrites = b.setStyle.mock.invocationCallOrder.filter(
    (_, i) =>
      labels.some((el) => el.style === b.setStyle.mock.contexts[i]) &&
      b.setStyle.mock.calls[i]?.[0].startsWith("margin-"),
  );
  const barWrites = b.setStyle.mock.invocationCallOrder.filter((_, i) =>
    drawing.some((el) => el.style === b.setStyle.mock.contexts[i]),
  );
  expect(insertions).toHaveLength(count + 1);
  expect(marginReads).toHaveLength(count);
  expect(marginWrites).toHaveLength(3 * count);
  expect(Math.max(...insertions)).toBeLessThan(Math.min(...marginReads));
  expect(Math.max(...marginReads)).toBeLessThan(Math.min(...marginWrites));
  expect(Math.max(...b.measure.mock.invocationCallOrder)).toBeLessThan(Math.min(...barWrites));

  const log = [
    ...[
      ...computed.mock.invocationCallOrder,
      ...visibility.mock.invocationCallOrder,
      ...b.measure.mock.invocationCallOrder,
      ...marginReads,
    ].map((order) => ({ order, phase: "read" })),
    ...[...insertions, ...marginWrites, ...barWrites].map((order) => ({ order, phase: "write" })),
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

test("a scroll pane clips its bar and sibling label vertically to the border box", () => {
  const b = scrollPaneBridge(
    `<section style="overflow:auto;overflow-y:auto;height:120px">${"<p>Paragraph</p>".repeat(20)}</section>`,
  );
  const pane = b.query("section"),
    paragraph = b.query("p:nth-child(15)");
  b.rect(pane, 40, 100, 124);
  const measure = required(b.measure.getMockImplementation());
  b.measure.mockImplementation(function (this: Element) {
    if (this === paragraph) return new b.window.DOMRect(48, 400 - pane.scrollTop, 80, 150);
    if (this.parentElement === pane && this.localName === "div")
      return new b.window.DOMRect(48, 374 - pane.scrollTop, 80, 20);
    return measure.call(this);
  });
  b.mark(20, 14);
  expect(b.labels()).toHaveLength(1);
  expect(b.marked()).toHaveLength(0);
  pane.scrollTop = 288;
  b.redrawAfterScroll(pane);
  expect(b.marked()).toHaveLength(1);
  expectStyles(b, required(b.marked()[0]), { left: "34px", top: "100px", height: "124px" });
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
  expect(watched).toHaveLength(count + depth + 3);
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
    const measure = required(b.measure.getMockImplementation());
    b.measure.mockImplementation(function (this: Element) {
      if (this.nextElementSibling === first) return new b.window.DOMRect(400, 124, 100, 20);
      if (this.localName === "div" && this.nextElementSibling === second) return new b.window.DOMRect(20, 274, 100, 20);
      return measure.call(this);
    });
    b.mark(2, 0, 1);
    const anchor = clipped ? second : first;
    expect(b.labels()).toEqual([anchor.previousElementSibling]);
    expectStyles(b, required(b.labels()[0]), { "margin-left": "0px" });
    expectStyles(b, required(b.marked()[0]), { left: "6px", top: clipped ? "274px" : "124px" });
  },
);

test("an indented paragraph moves its sibling label right to the paragraph's flow edge", () => {
  const b = bridge('<p style="margin-left:40px">Indented</p>');
  b.rect(b.query("p"), 40, 60, 20);
  b.mark(1, 0);
  expectStyles(b, required(b.labels()[0]), { "margin-left": "40px" });
});

test("scrolling clips a floating label with its anchor while a later target keeps the bar visible", () => {
  const b = scrollPaneBridge(
    '<main style="display:grid;overflow-x:clip;overflow-y:clip"><aside style="display:flex"><p>Card</p></aside><p>Later</p></main>',
  );
  const pane = b.query("main"),
    card = b.query("aside");
  b.rect(pane, 40, 100, 120);
  b.rect(card, 20, 90, 50);
  b.rect(b.query("main > p"), 55, 180, 25);
  b.mark(2, 0, 1);
  const overlay = required(b.overlay());
  b.rect(overlay, 8, 12, 0);
  b.redrawAfterScroll(pane);
  expectStyles(b, required(b.floatingLabels()[0]), { left: "32px", top: "62px" });
  expectStyles(b, required(b.marked()[0]), { left: "18px", top: "62px", height: "131px" });
  b.rect(card, 20, 30, 50);
  b.redrawAfterScroll(pane);
  expect(b.floatingLabels()).toHaveLength(0);
  expectStyles(b, required(b.marked()[0]), { left: "33px", top: "168px", height: "25px" });
  b.rect(card, 20, 105, 50);
  b.redrawAfterScroll(pane);
  expectStyles(b, required(b.floatingLabels()[0]), { left: "32px", top: "67px" });
});

test("a table keeps its bar outside the pane as its left edge scrolls out of view", () => {
  const b = scrollPaneBridge(
    '<p>Intro</p><div style="overflow-x:auto"><table><tr><td>Changed</td></tr></table><div style="width:800px"></div></div>',
  );
  const pane = b.query("div"),
    table = b.query("table"),
    intro = b.query("p");
  b.rect(pane, 40, 100, 120);
  b.rect(intro, 80, 40, 20);
  const measure = required(b.measure.getMockImplementation());
  b.measure.mockImplementation(function (this: Element) {
    if (this === table) return new b.window.DOMRect(80 - pane.scrollLeft, 130, 400, 60);
    if (this.nextElementSibling === table) return new b.window.DOMRect(80 - pane.scrollLeft, 104, 100, 20);
    if (this.nextElementSibling === intro) return new b.window.DOMRect(80, 14, 100, 20);
    return measure.call(this);
  });

  b.mark(2, 1);
  expect(b.labels()).toEqual([table.previousElementSibling]);
  const label = required(b.labels()[0]);
  expectStyles(b, label, { "margin-left": "0px" });
  expect(b.marked().map((bar) => bar.style.left)).toEqual(["66px"]);
  pane.scrollLeft = 100;
  b.redrawAfterScroll(pane);
  expect(b.marked().map((bar) => bar.style.left)).toEqual(["26px"]);

  expect(b.labels()).toEqual([label]);
  expectStyles(b, label, { "margin-left": "0px" });

  // The intro anchors its own label even when the table sets the left edge of the bar.
  b.mark(2, 0, 1);
  expect(b.labels()).toEqual([intro.previousElementSibling]);
  expectStyles(b, required(b.labels()[0]), { "margin-left": "0px" });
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
    label,
  ]);
  Object.defineProperty(b.window, "scrollX", { value: 15 });
  b.rect(overlay, 7, 12, 0);
  b.rect(first, 70, 90, 20);
  b.rect(label, 70, 64, 20);
  b.rect(last, 80, 150, 20);
  required(resize)();
  expectStyles(b, bar, { left: "49px", top: "52px", height: "106px" });
  b.rect(last, -8, 130, 20);
  for (const target of [b.window, b.window.document, b.window.document.documentElement])
    target.dispatchEvent(new b.window.Event("scroll"));
  expect(request).not.toHaveBeenCalled();
  pane.dispatchEvent(new b.window.Event("scroll"));
  pane.dispatchEvent(new b.window.Event("scroll"));
  expect(request).toHaveBeenCalledTimes(1);
  expect(bar.style.height).toBe("106px");
  required(frame)(0);
  expectStyles(b, bar, { left: "-22px", top: "52px", height: "86px" });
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

test.each(["ResizeObserver", "requestAnimationFrame"])("draws at apply time with no %s", (missing) => {
  const b = bridge("<main><p>Changed</p></main>", (window) =>
    Object.defineProperty(window, missing, { value: window.document.createElement("input") }),
  );
  b.rect(b.query("p"), 44, 80, 25);
  b.mark(1, 0);
  b.query("main").dispatchEvent(new b.window.Event("scroll"));
  expectStyles(b, required(b.marked()[0]), { left: "30px", height: "105px" });
});

function readingPosition(b: Bridge, shift: () => number) {
  const root = b.window.document.documentElement;
  const heading = b.query("h2"),
    next = b.query("h2:last-child");
  Object.defineProperty(b.window, "innerHeight", { value: 400 });
  const offset = (el: Element) => (el === heading ? 300 : 700) + shift();
  b.measure.mockImplementation(function (this: Element) {
    return new b.window.DOMRect(40, offset(this) - root.scrollTop, 100, 20);
  });
  vi.spyOn(b.window.Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) {
    root.scrollTop = offset(this);
  });
  vi.spyOn(b.window.Element.prototype, "scrollTo").mockImplementation(function (
    this: Element,
    options: number | ScrollToOptions | undefined,
  ) {
    if (typeof options === "object") this.scrollTop = options.top ?? 0;
  });
  root.scrollTop = 300;
  return () => {
    const top = heading.getBoundingClientRect().top;
    return { scroll: root.scrollTop, fraction: (100 - top) / (next.getBoundingClientRect().top - top) };
  };
}

test("arriving and changing marks hold the current heading and fraction as the label moves", () => {
  const b = bridge("<p>Before</p><h2>Reading</h2><p>After</p><h2>Next</h2>");
  const position = readingPosition(b, () =>
    b.labels().some((label) => label.nextElementSibling === b.query("p")) ? 26 : 0,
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

test("regrouping marks in a filled widget on theme change holds the reading heading and fraction", () => {
  const b = bridge(
    "<style>[data-theme=dark] aside {background-color:blue}</style><p>Start</p>" +
      "<aside><p>A</p><p>Stable</p><p>B</p></aside><h2>Reading</h2><h2>Next</h2>",
  );
  const position = readingPosition(b, () => b.labels().length * 26);
  b.mark(6, 1, 3);
  expect(b.labels()).toHaveLength(2);
  expect(position()).toEqual({ scroll: 352, fraction: 0.25 });
  b.message({ type: "recense:theme", mode: "dark", scales: {}, tokens: {} });
  expect(b.labels()).toEqual([b.query("aside").previousElementSibling]);
  expect(position()).toEqual({ scroll: 326, fraction: 0.25 });
});
