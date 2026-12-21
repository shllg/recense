// @vitest-environment node

import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { ThemeColor } from "@recense/contract";
import { type Element, Window } from "happy-dom";
import { expect, onTestFinished, test, vi } from "vitest";
import { passageFingerprint } from "../../../packages/core/src/passage/passage.ts";
import { docText, placeHtmlSpan } from "../../../packages/core/src/place/html.ts";
import { highlightHtmlCode } from "../../../packages/core/src/render/html-code.ts";

const threadId = "00000000-0000-4000-8000-000000000001";

const corpus: { name: string; old: string; new: string }[] = JSON.parse(
  readFileSync(new URL("../../../packages/core/src/place/corpus/html.json", import.meta.url), "utf8"),
);
function bridge(html: string, customHighlights = true, prepare?: (window: Window) => void) {
  const window = new Window({
    url: `http://127.0.0.1:3636/content/${"k".repeat(43)}${"a".repeat(32)}/docs/seed.html`,
    settings: { enableJavaScriptEvaluation: false },
  });
  window.document.write(html);
  // Browser Node.textContent includes elements; happy-dom implements it on Element instead.
  const textContent = Object.getOwnPropertyDescriptor(window.Element.prototype, "textContent")?.get;
  if (!textContent) throw new Error("Missing textContent getter");
  vi.spyOn(window.Node.prototype, "textContent", "get").mockImplementation(function (this: Element) {
    return textContent.call(this);
  });
  // happy-dom omits the native assignedSlot getters on both Element and Text.
  const missingSlot = [window.Element.prototype, window.Text.prototype].filter(
    (prototype) => !("assignedSlot" in prototype),
  );
  for (const prototype of missingSlot)
    Object.defineProperty(prototype, "assignedSlot", { configurable: true, get: () => null });
  onTestFinished(() => {
    for (const prototype of missingSlot) Reflect.deleteProperty(prototype, "assignedSlot");
  });
  // Browsers expose client box metrics on Element. happy-dom implements them on HTMLElement.
  for (const name of ["clientWidth", "clientHeight", "clientLeft", "clientTop"] as const) {
    const metric = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, name);
    if (metric && !(name in window.Element.prototype)) {
      Object.defineProperty(window.Element.prototype, name, metric);
      onTestFinished(() => {
        Reflect.deleteProperty(window.Element.prototype, name);
      });
    }
  }
  // Unlike browsers, happy-dom's Node baseURI getter cannot run on a Document.
  const baseURI = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(window.Document.prototype), "baseURI")?.get;
  if (!baseURI) throw new Error("Missing document baseURI getter");
  vi.spyOn(window.Node.prototype, "baseURI", "get").mockImplementation(() => baseURI.call(window.document));
  const post = vi.fn();
  const parent = { postMessage: post };
  Object.defineProperty(window, "parent", { value: parent });
  const source = readFileSync(new URL("../../recense/src/server/content/bridge.gen.ts", import.meta.url), "utf8");
  const script = runInNewContext(`${source.replace("export const", "const")}; BRIDGE_SOURCE;`);
  const highlights = new Map();
  Object.defineProperty(window, "HighlightRegistry", { value: Map });
  class Highlight {
    ranges: Range[];
    constructor(...ranges: Range[]) {
      this.ranges = ranges;
    }
    get range() {
      return this.ranges[0];
    }
  }
  const replaceSync = vi.spyOn(window.CSSStyleSheet.prototype, "replaceSync");
  prepare?.(window);
  runInNewContext(script, {
    window,
    document: window.document,
    parent,
    CSS: customHighlights ? { highlights } : {},
    Highlight,
    CSSStyleSheet: window.CSSStyleSheet,
    Node: window.Node,
    NodeFilter: window.NodeFilter,
    Range: window.Range,
    // The browser delivers message objects in the bridge's realm.
    Object,
    Intl,
  });
  window.document.dispatchEvent(new window.Event("DOMContentLoaded"));
  const message = (data: unknown, source: unknown = parent) =>
    window.dispatchEvent(new window.MessageEvent("message", { data, source: source as Window }));
  const select = (range = window.document.createRange()) => {
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    window.document.dispatchEvent(new window.Event("mouseup"));
    return post.mock.calls.findLast(([data]) => data.type === "recense:anchor")?.[0];
  };
  message({
    type: "recense:docs",
    paths: ["docs/seed.html", "docs/other.html", "docs/a #é.html", "docs/plan.md", "docs/plan.markdown"],
  });
  return { window, post, highlights, message, select, replaceSync };
}
test.each(corpus)("bridge text equals server docText for corpus $name", async (entry) => {
  for (const html of [entry.old, entry.new]) {
    const b = bridge(html);
    try {
      const range = b.window.document.createRange();
      range.selectNodeContents(b.window.document.body);
      const anchor = b.select(range);
      const expected = docText(html);
      if (expected) {
        expect(anchor).toEqual({ type: "recense:anchor", quote: expected, prefix: "", suffix: "" });
        expect(placeHtmlSpan(expected, { kind: "html-span", path: "doc.html", ...anchor }).status).toBe("placed");
      } else expect(anchor).toBeUndefined();
      expect(b.post).toHaveBeenCalledWith({ type: "recense:ready" }, "*");
    } finally {
      await b.window.happyDOM.close();
    }
  }
});

test("theme messages replace one layered sheet, set only the root mode, and never scroll or post", async () => {
  const b = bridge('<html lang="en"><body><h2>Part</h2></body></html>');
  const root = b.window.document.documentElement;
  const set = vi.spyOn(b.window.Element.prototype, "setAttribute");
  const adopt = vi.spyOn(b.window.Document.prototype, "adoptedStyleSheets", "set");
  const scroll = vi.spyOn(b.window.Element.prototype, "scrollIntoView");
  const scrollTo = vi.spyOn(b.window.Element.prototype, "scrollTo");
  const windowScroll = vi.spyOn(b.window, "scrollTo");
  const clobbered = vi.fn();
  Object.defineProperty(root, "setAttribute", { value: clobbered });
  Object.defineProperty(b.window.document, "documentElement", {
    configurable: true,
    value: b.window.document.createElement("form"),
  });
  b.post.mockClear();
  try {
    b.message({
      type: "recense:theme",
      mode: "dark",
      scales: { "n-950": "#112233" },
      tokens: { "fg-1": "#eeeeee", "bg-app": "n-950" },
    });
    expect(root.getAttribute("data-theme")).toBe("dark");
    expect(b.replaceSync).toHaveBeenCalledExactlyOnceWith(
      "@layer recense{:root:root:root{--n-950:#112233;--fg-1:#eeeeee;--bg-app:var(--n-950);}}",
    );
    const sheets = b.window.document.adoptedStyleSheets;
    expect(sheets).toHaveLength(1);
    const sheet = sheets[0];
    if (!sheet) throw new Error("Missing theme sheet");
    Object.defineProperty(sheet, "replaceSync", { value: clobbered });
    Object.defineProperty(b.window.document, "adoptedStyleSheets", {
      configurable: true,
      get: clobbered,
      set: clobbered,
    });
    b.message({
      type: "recense:theme",
      mode: "light",
      scales: { "n-25": "oklch(0.98 0.01 260 / 0.5)" },
      tokens: { "fg-1": "#112233ff" },
    });
    expect(root.getAttribute("data-theme")).toBe("light");
    expect(b.replaceSync).toHaveBeenLastCalledWith(
      "@layer recense{:root:root:root{--n-25:oklch(0.98 0.01 260 / 0.5);--fg-1:#112233ff;}}",
    );
    b.message({ type: "recense:theme", mode: "dark", scales: {}, tokens: {} });
    expect(b.replaceSync).toHaveBeenLastCalledWith("");
    expect(b.replaceSync.mock.instances).toEqual([sheet, sheet, sheet]);
    expect(adopt).toHaveBeenCalledExactlyOnceWith([sheet]);
    expect(set.mock.calls).toEqual([
      ["data-theme", "dark"],
      ["data-theme", "light"],
      ["data-theme", "dark"],
    ]);
    expect(set.mock.instances).toEqual([root, root, root]);
    expect(root.getAttribute("lang")).toBe("en");
    for (const spy of [clobbered, scroll, scrollTo, windowScroll, b.post]) expect(spy).not.toHaveBeenCalled();
  } finally {
    Reflect.deleteProperty(b.window.document, "documentElement");
    Reflect.deleteProperty(b.window.document, "adoptedStyleSheets");
    vi.restoreAllMocks();
    await b.window.happyDOM.close();
  }
});

test.each([
  "#ffffff",
  "#aabbcc00",
  "oklch(0.995 0.001 260)",
  "oklch(0 0 0)",
  "oklch(1 0.5 359.999999 / 0.5)",
  "oklch(0.000001 0.1 0 / 0)",
  "oklch(0.2 0.01 260.123456)",
  "oklch(0.123456 0.123456 123.123456 / 0.123456)",
  "oklch(1 0.5 359.999999 / 0.999999)",
])("theme bridge accepts the contract colour %s in both maps", async (color) => {
  expect(ThemeColor.parse(color)).toBe(color);
  const b = bridge("<p>Seed</p>");
  try {
    b.message({ type: "recense:theme", mode: "dark", scales: { "n-950": color }, tokens: { "bg-app": color } });
    expect(b.window.document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(b.replaceSync).toHaveBeenCalledExactlyOnceWith(
      `@layer recense{:root:root:root{--n-950:${color};--bg-app:${color};}}`,
    );
  } finally {
    vi.restoreAllMocks();
    await b.window.happyDOM.close();
  }
});

test.each(
  ["0e0", "+0", "-0", ".1", "0.1234567", "00", "0.10", "1000"].flatMap((number) =>
    Array.from({ length: 4 }, (_, index) => {
      const numbers = ["0", "0", "0", "0"];
      numbers[index] = number;
      return `oklch(${numbers[0]} ${numbers[1]} ${numbers[2]} / ${numbers[3]})`;
    }),
  ),
)("theme bridge refuses noncanonical colour %s in both maps", async (color) => {
  expect(ThemeColor.safeParse(color).success).toBe(false);
  const b = bridge("<p>Seed</p>");
  try {
    const valid = {
      type: "recense:theme",
      mode: "light",
      scales: { "n-950": "#112233" },
      tokens: { "bg-app": "n-950" },
    };
    b.message(valid);
    b.replaceSync.mockClear();
    for (const field of ["scales", "tokens"]) {
      b.message({ ...valid, mode: "dark", [field]: { "n-950": color } });
      expect(b.window.document.documentElement.getAttribute("data-theme")).toBe("light");
      expect(b.replaceSync).not.toHaveBeenCalled();
    }
  } finally {
    vi.restoreAllMocks();
    await b.window.happyDOM.close();
  }
});

test("theme messages reject invalid entries and foreign sources without changing any state", async () => {
  const b = bridge("<h2>Part</h2>");
  const valid = { type: "recense:theme", mode: "dark", scales: { "n-950": "#112233" }, tokens: { "bg-app": "n-950" } };
  b.message({ ...valid, mode: "light" });
  const root = b.window.document.documentElement;
  const sheets = [...b.window.document.adoptedStyleSheets];
  const set = vi.spyOn(b.window.Element.prototype, "setAttribute");
  const adopt = vi.spyOn(b.window.Document.prototype, "adoptedStyleSheets", "set");
  const scroll = vi.spyOn(b.window.Element.prototype, "scrollIntoView");
  const scrollTo = vi.spyOn(b.window.Element.prototype, "scrollTo");
  b.replaceSync.mockClear();
  b.post.mockClear();
  try {
    const invalid = [
      ...[undefined, null, "DARK", "dark\n", "system", {}, [], 1].map((mode) => ({ ...valid, mode })),
      ...["scales", "tokens"].flatMap((field) => [
        ...[
          undefined,
          null,
          [],
          "colors",
          1,
          Object.fromEntries(Array.from({ length: 257 }, (_, i) => [`n-${i}`, "#112233"])),
        ].map((value) => ({ ...valid, [field]: value })),
        ...["N-950", "n--950", "--", "-n", "n-", "a".repeat(41), "n\n", ""].map((name) => ({
          ...valid,
          [field]: { [name]: "#112233" },
        })),
        ...["#fff;}", "url(x)", "var(--a)", "oklch(1 0 0);x", "expression(1)", "#abcdef\n", "#ABCDEF", null, 1].map(
          (value) => ({ ...valid, [field]: { "n-950": value } }),
        ),
      ]),
      { ...valid, scales: { "n-950": "red" } },
      { ...valid, scales: { "n-950": "n-25" } },
      ...["N-950", "n--950", "-n", "n-", "a".repeat(41)].map((value) => ({ ...valid, tokens: { "bg-app": value } })),
    ];
    for (const data of invalid) b.message(data);
    for (const source of [null, b.window, {}]) b.message(valid, source);
    expect(root.getAttribute("data-theme")).toBe("light");
    expect(b.window.document.adoptedStyleSheets).toEqual(sheets);
    for (const spy of [set, adopt, b.replaceSync, scroll, scrollTo, b.post]) expect(spy).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
    await b.window.happyDOM.close();
  }
});

test("theme maps accept the entry and key length boundaries", async () => {
  const b = bridge("<p>Seed</p>");
  try {
    const scales = Object.fromEntries(Array.from({ length: 256 }, (_, i) => [`n-${i}`, "#112233"]));
    b.message({ type: "recense:theme", mode: "dark", scales, tokens: { ["a".repeat(40)]: "oklch(1 0 0)" } });
    expect(b.window.document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(b.replaceSync).toHaveBeenCalledExactlyOnceWith(
      `@layer recense{:root:root:root{${Object.keys(scales)
        .map((name) => `--${name}:#112233;`)
        .join("")}--${"a".repeat(40)}:oklch(1 0 0);}}`,
    );
  } finally {
    vi.restoreAllMocks();
    await b.window.happyDOM.close();
  }
});

test("theme mode applies without constructed stylesheets", async () => {
  const b = bridge("<p>Seed</p>", true, (window) => {
    Object.defineProperty(window, "CSSStyleSheet", { value: undefined });
  });
  try {
    b.message({ type: "recense:theme", mode: "dark", scales: { "n-950": "#112233" }, tokens: {} });
    expect(b.window.document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(b.window.document.adoptedStyleSheets).toEqual([]);
    expect(b.replaceSync).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
    await b.window.happyDOM.close();
  }
});

test("bridge applies parent layout preferences through prototype DOM calls", async () => {
  const b = bridge("<body><h2>Part</h2></body>");
  // Attribute checks need no layout; the reflow harness supplies it explicitly.
  const visible = vi.spyOn(b.window.Element.prototype, "checkVisibility").mockReturnValue(false);
  try {
    const root = b.window.document.documentElement;
    const clobbered = vi.fn();
    Object.defineProperty(root, "setAttribute", { value: clobbered });
    Object.defineProperty(root, "getAttribute", { value: clobbered });
    const attribute = (name: string) => b.window.Element.prototype.getAttribute.call(root, name);
    Object.defineProperty(b.window.document, "documentElement", {
      configurable: true,
      value: b.window.document.createElement("form"),
    });
    expect(root.hasAttribute("data-recense-layout")).toBe(false);
    b.message({ type: "recense:layout", wide: true });
    expect(attribute("data-recense-layout")).toBe("wide");
    b.message({ type: "recense:layout", wide: false, width: "narrow", prose: 18, code: 15 });
    expect(attribute("data-recense-layout")).toBe("narrow");
    expect(attribute("data-recense-width")).toBe("narrow");
    expect(attribute("data-recense-prose")).toBe("18");
    expect(attribute("data-recense-code")).toBe("15");
    expect(clobbered).not.toHaveBeenCalled();
  } finally {
    visible.mockRestore();
    Reflect.deleteProperty(b.window.document, "documentElement");
    await b.window.happyDOM.close();
  }
});

test("bridge sets each allowed preference and legacy layout leaves preferences alone", async () => {
  const b = bridge("<h2>Part</h2>");
  const visible = vi.spyOn(b.window.Element.prototype, "checkVisibility").mockReturnValue(false);
  const set = vi.spyOn(b.window.Element.prototype, "setAttribute");
  try {
    const root = b.window.document.documentElement;
    for (const wide of [true, false])
      for (const width of ["comfortable", "wide", "narrow"])
        for (const prose of [15, 16, 17, 18])
          for (const code of [12, 13, 14, 15]) {
            set.mockClear();
            b.message({ type: "recense:layout", wide, width, prose, code });
            expect(set.mock.calls).toEqual([
              ["data-recense-layout", wide ? "wide" : "narrow"],
              ["data-recense-width", width],
              ["data-recense-prose", String(prose)],
              ["data-recense-code", String(code)],
              ["data-emend-layout", wide ? "wide" : "narrow"],
              ["data-emend-width", width],
              ["data-emend-prose", String(prose)],
              ["data-emend-code", String(code)],
            ]);
            expect(set.mock.instances.every((element) => element === root)).toBe(true);
            expect(root.getAttribute("data-recense-width")).toBe(width);
            expect(root.getAttribute("data-recense-prose")).toBe(String(prose));
            expect(root.getAttribute("data-recense-code")).toBe(String(code));
            // Pages that the emend command styled key their layout rules to the old names.
            expect(root.getAttribute("data-emend-width")).toBe(width);
            expect(root.getAttribute("data-emend-prose")).toBe(String(prose));
            expect(root.getAttribute("data-emend-code")).toBe(String(code));
            expect(root.getAttribute("data-emend-layout")).toBe(wide ? "wide" : "narrow");
          }
    set.mockClear();
    b.message({ type: "recense:layout", wide: true });
    expect(set.mock.calls).toEqual([
      ["data-recense-layout", "wide"],
      ["data-emend-layout", "wide"],
    ]);
    expect(root.getAttribute("data-recense-width")).toBe("narrow");
    expect(root.getAttribute("data-recense-prose")).toBe("18");
    expect(root.getAttribute("data-recense-code")).toBe("15");
  } finally {
    set.mockRestore();
    visible.mockRestore();
    await b.window.happyDOM.close();
  }
});

test("bridge ignores invalid or partial preferences and messages from anyone but its parent", async () => {
  const b = bridge("<h2>Part</h2>");
  const visible = vi.spyOn(b.window.Element.prototype, "checkVisibility").mockReturnValue(false);
  const root = b.window.document.documentElement;
  b.message({ type: "recense:layout", wide: false, width: "narrow", prose: 15, code: 12 });
  const before = [...root.attributes].map(({ name, value }) => [name, value]);
  const set = vi.spyOn(b.window.Element.prototype, "setAttribute");
  try {
    const full = { type: "recense:layout", wide: true, width: "wide", prose: 17, code: 14 };
    const invalid = [
      ...[undefined, null, "true", 1, {}, []].map((wide) => ({ ...full, wide })),
      ...[undefined, null, "unknown", "68ch", 0, {}, []].map((width) => ({ ...full, width })),
      ...[undefined, null, 14, 19, 16.5, "17", {}, [], true, NaN, Infinity].map((prose) => ({ ...full, prose })),
      ...[undefined, null, 11, 16, 13.5, 16.5, "13", {}, [], true, NaN, Infinity].map((code) => ({ ...full, code })),
      ...[
        { width: "wide" },
        { prose: 17 },
        { code: 14 },
        { width: "wide", prose: 17 },
        { width: "wide", code: 14 },
        { prose: 17, code: 14 },
      ].map((partial) => ({ type: "recense:layout", wide: true, ...partial })),
    ];
    for (const data of invalid) b.message(data);
    for (const source of [null, b.window, {}]) b.message(full, source);
    expect(set).not.toHaveBeenCalled();
    expect([...root.attributes].map(({ name, value }) => [name, value])).toEqual(before);
  } finally {
    set.mockRestore();
    visible.mockRestore();
    await b.window.happyDOM.close();
  }
});

const initialLayout = { type: "recense:layout", wide: true, width: "comfortable", prose: 16, code: 13 };

function layoutBridge(
  html = "<h2>First</h2><h3>Second</h3><pre>Fixed height</pre><p>Reading line</p><h2>Last</h2>",
  {
    offsets = [300, 350, 900],
    wideScale = 2,
    nested = false,
    reverse = false,
  }: {
    offsets?: number[];
    wideScale?: number;
    nested?: boolean;
    reverse?: boolean;
  } = {},
) {
  const b = bridge(html, true, (window) => {
    if (vi.isFakeTimers())
      Object.assign(window, { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout });
  });
  const root = b.window.document.scrollingElement;
  const container = nested ? b.window.document.querySelector("main") : root;
  if (!container) throw new Error("Missing scroll container");
  const { get: getTop, set: setTop } = Object.getOwnPropertyDescriptor(b.window.Element.prototype, "scrollTop") ?? {};
  if (!getTop || !setTop) throw new Error("Missing scrollTop accessors");
  const readTop = (element: Element): number => getTop.call(element);
  const writeTop = (element: Element, top: number) => setTop.call(element, top);
  const attribute = (name: string) => b.window.Element.prototype.getAttribute.call(root, name);
  const headings = [...b.window.document.querySelectorAll("h2,h3")];
  Object.defineProperty(b.window, "innerHeight", { configurable: true, value: 400 });
  const scale = () => {
    if (attribute("data-recense-width") === "wide") return wideScale;
    return attribute("data-recense-prose") === "18" ||
      attribute("data-recense-code") === "15" ||
      attribute("data-recense-layout") === "narrow"
      ? 2
      : 1;
  };
  const diagramHeight = () => (b.window.document.querySelector("[data-recense-diagram]") ? 200 : 0);
  const limit = () => Math.max(0, 1100 * scale() + diagramHeight() - 400);
  const offset = (element: Element) =>
    (offsets[headings.indexOf(element)] ?? 0) * scale() + diagramHeight() - (reverse ? limit() : 0);
  const clamp = (top: number) => (reverse ? Math.min(0, Math.max(-limit(), top)) : Math.max(0, Math.min(limit(), top)));
  const visible = vi.spyOn(b.window.Element.prototype, "checkVisibility").mockReturnValue(true);
  const scrollHeight = vi.spyOn(b.window.Element.prototype, "scrollHeight", "get").mockImplementation(function (
    this: Element,
  ) {
    return nested && this !== container ? 400 : 1100 * scale() + diagramHeight();
  });
  const bounds = vi.spyOn(b.window.Element.prototype, "getBoundingClientRect").mockImplementation(function (
    this: Element,
  ) {
    if (this === container) return new b.window.DOMRect(0, 0, 400, 400);
    return new b.window.DOMRect(0, offset(this) - readTop(container) - (nested ? readTop(root) : 0), 400, 20);
  });
  const scroll = vi.spyOn(b.window.Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) {
    writeTop(container, clamp(offset(this)));
  });
  const scrollTo = vi.spyOn(b.window.Element.prototype, "scrollTo").mockImplementation(function (
    this: Element,
    options: number | ScrollToOptions | undefined,
  ) {
    if (this === container && typeof options === "object" && options.behavior === "instant")
      writeTop(this, clamp(Math.round(options.top ?? 0)));
  });
  b.message(initialLayout);
  let restoreCaret: (() => void) | undefined;
  const trackReadingLine = (text = container.querySelector("p")?.firstChild) => {
    if (!text) throw new Error("Missing reading text");
    // Of the content above this character, 80px stays fixed while the rest reflows.
    const reflowing = readTop(container) + 100 + (reverse ? limit() : 0) - 80;
    const previewHeight = () => (container.querySelector("[data-recense-pdf-embed]") ? 164 : 0);
    const top = () => reflowing * scale() + 80 + previewHeight() - (reverse ? limit() : 0) - readTop(container);
    const rect = vi.spyOn(b.window.Range.prototype, "getBoundingClientRect").mockImplementation(function (this: Range) {
      expect(this.startContainer).toBe(text);
      expect(this.startOffset).toBe(4);
      return new b.window.DOMRect(40, top(), 0, 16);
    });
    Object.defineProperty(b.window.Document.prototype, "caretRangeFromPoint", {
      configurable: true,
      value: (_x: number, y: number) => {
        if (y < top() || y >= top() + 16) return null;
        const range = b.window.document.createRange();
        range.setStart(text, 4);
        range.collapse(true);
        return range;
      },
    });
    restoreCaret = () => {
      Reflect.deleteProperty(b.window.Document.prototype, "caretRangeFromPoint");
      rect.mockRestore();
    };
    return top;
  };
  const restore = () => {
    restoreCaret?.();
    for (const spy of [visible, scrollHeight, bounds, scroll, scrollTo]) spy.mockRestore();
  };
  return { ...b, root, container, headings, visible, scroll, scrollTo, readTop, writeTop, trackReadingLine, restore };
}

test.each([{ prose: 18 }, { code: 15 }, { width: "wide" }, { wide: false }])(
  "layout change %j keeps the same text at the reading line through reflow",
  async (change) => {
    const b = layoutBridge();
    try {
      b.root.scrollTop = 500;
      const top = b.trackReadingLine();
      b.message({ ...initialLayout, ...change });
      expect(top()).toBe(100);
      expect(b.scroll).not.toHaveBeenCalled();
      expect(b.window.document.body.scrollTop).toBe(0);
    } finally {
      b.restore();
      await b.window.happyDOM.close();
    }
  },
);

test.each([false, true])("layout change preserves only a pin that still holds (moved=%s)", async (moved) => {
  const b = layoutBridge();
  try {
    b.message({ type: "recense:goto", heading: 0, label: "First", fraction: 0.25 });
    expect(b.root.scrollTop).toBe(213); // Rounded landing is 0.26; the pin holds 0.25.
    if (moved) b.root.scrollTop = 225; // The reader moved to fraction 0.5 before the next sample.
    const top = b.trackReadingLine();
    b.scroll.mockClear();
    b.message({ ...initialLayout, prose: 18 });
    if (moved) {
      expect(b.scroll).not.toHaveBeenCalled();
      expect(top()).toBe(100);
    } else {
      expect(b.scroll.mock.instances).toEqual([b.headings[0]]);
      expect(b.root.scrollTop).toBe(525);
    }
  } finally {
    b.restore();
    await b.window.happyDOM.close();
  }
});

test("layout keeps a pin clamped to zero when Wide fits and restores it on returning to Narrow", async () => {
  vi.useFakeTimers();
  const b = layoutBridge(undefined, { wideScale: 0.25 });
  try {
    const narrow = { ...initialLayout, width: "narrow" };
    b.message(narrow);
    const held = { type: "recense:position", heading: 1, fraction: 5 / 11 };
    b.message({ type: "recense:goto", heading: held.heading, label: "Second", fraction: held.fraction });
    expect(b.root.scrollTop).toBe(500);
    b.scroll.mockClear();
    b.message({ ...initialLayout, width: "wide" });
    expect(b.scroll.mock.instances).toEqual([b.headings[1]]);
    expect(b.root.scrollTop).toBe(0);
    vi.runAllTimers();
    expect(b.post).toHaveBeenLastCalledWith(held, "*");
    b.scroll.mockClear();
    b.message(narrow);
    expect(b.scroll.mock.instances).toEqual([b.headings[1]]);
    expect(b.root.scrollTop).toBe(500);
    vi.runAllTimers();
    expect(b.post).toHaveBeenLastCalledWith(held, "*");
  } finally {
    b.restore();
    vi.clearAllTimers();
    vi.useRealTimers();
    await b.window.happyDOM.close();
  }
});

test.each([
  { name: "the doc fits", start: 500, wideScale: 0.25, limit: 0, fraction: 5 / 11 },
  { name: "the doc ends", start: 650, wideScale: 0.5, limit: 150, fraction: 8 / 11 },
])(
  "layout restores a scrolled reader after Wide clamps because $name",
  async ({ start, wideScale, limit, fraction }) => {
    vi.useFakeTimers();
    const b = layoutBridge(undefined, { wideScale });
    try {
      const narrow = { ...initialLayout, width: "narrow" };
      b.message(narrow);
      b.root.scrollTop = start;
      const top = b.trackReadingLine();
      b.message({ ...initialLayout, width: "wide" });
      expect(b.scroll.mock.instances).toEqual([b.headings[1]]);
      expect(b.root.scrollTop).toBe(limit);
      expect(top()).toBeGreaterThan(100);
      vi.runAllTimers();
      expect(b.post).toHaveBeenLastCalledWith({ type: "recense:position", heading: 1, fraction }, "*");

      b.scroll.mockClear();
      b.message(narrow);
      expect(b.scroll.mock.instances).toEqual([b.headings[1]]);
      expect(b.root.scrollTop).toBe(start);
      expect(top()).toBe(100);
    } finally {
      b.restore();
      vi.clearAllTimers();
      vi.useRealTimers();
      await b.window.happyDOM.close();
    }
  },
);

test("a successful layout hold leaves the next layout free to hold the reader's text again", async () => {
  const b = layoutBridge();
  try {
    b.root.scrollTop = 500;
    const top = b.trackReadingLine();
    b.message({ ...initialLayout, prose: 18 });
    expect(top()).toBe(100);

    // One scroll pixel still counts as the same landing for a pin in this 1100px section.
    b.root.scrollTop += 1;
    b.root.dispatchEvent(new b.window.Event("scroll"));
    expect(top()).toBe(99);
    b.message(initialLayout);
    expect(top()).toBe(99);
    expect(b.scroll).not.toHaveBeenCalled();
  } finally {
    b.restore();
    await b.window.happyDOM.close();
  }
});

const nestedLayoutHtml =
  '<main style="height:400px;overflow-y:auto"><h2>First</h2><h3>Second</h3><p>Reading line</p><h2>Last</h2></main>';

test.each(["container", "open shadow host"])("hits on a %s restore the scrolled heading and fraction", async (kind) => {
  const b = layoutBridge(nestedLayoutHtml, { nested: true });
  const host = b.window.document.createElement("div");
  host.attachShadow({ mode: "open" }).append(b.window.document.createElement("p"));
  b.container.append(host);
  const hit = vi
    .spyOn(b.window.Document.prototype, "elementFromPoint")
    .mockReturnValue(kind === "container" ? b.container : host);
  try {
    b.container.scrollTop = 500;
    b.message({ ...initialLayout, prose: 18 });
    expect(hit.mock.calls).toEqual([0.5, 0.25, 0.75].map((x) => [b.window.innerWidth * x, 100]));
    expect(b.scroll.mock.instances).toEqual([b.headings[1]]);
    // The reading line stays 5/11 of the way from Second to Last as the section doubles in height.
    expect(b.container.scrollTop).toBe(1100);
    expect(b.root.scrollTop).toBe(0);
  } finally {
    hit.mockRestore();
    b.restore();
    await b.window.happyDOM.close();
  }
});

test.each([
  ["video", '<video id="media"><source><source></video>'],
  ["rect", '<svg><svg id="media"><g><rect /></g></svg></svg>'],
])("a layout hit on %s holds the media element's top", async (selector, html) => {
  const b = layoutBridge(html);
  const media = b.window.document.querySelector("#media");
  const hit = b.window.document.querySelector(selector);
  if (!media || !hit) throw new Error("Missing media fixture");
  const probe = vi.spyOn(b.window.Document.prototype, "elementFromPoint").mockReturnValue(hit);
  const large = () => b.root.getAttribute("data-recense-prose") === "18";
  const top = () => (large() ? 840 : 580) - b.root.scrollTop;
  vi.mocked(b.window.Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
    if (this === media) return new b.window.DOMRect(0, top(), 400, 200);
    // The shape moves within the SVG as it resizes. Holding the shape would move the SVG's top.
    if (this === hit) return new b.window.DOMRect(0, top() + (large() ? 30 : 10), 400, 40);
    return new b.window.DOMRect(0, 0, 400, 400);
  });
  try {
    b.root.scrollTop = 500;
    expect(top()).toBe(80);
    b.message({ ...initialLayout, prose: 18 });
    expect(probe.mock.calls).toEqual([[b.window.innerWidth / 2, 100]]);
    expect(top()).toBe(80);
  } finally {
    probe.mockRestore();
    b.restore();
    await b.window.happyDOM.close();
  }
});

test("a later probe on a leaf element holds its top through layout", async () => {
  const b = layoutBridge(nestedLayoutHtml, { offsets: [300, 600, 900], nested: true });
  const leaf = b.headings[1];
  if (!leaf) throw new Error("Missing heading");
  const hit = vi
    .spyOn(b.window.Document.prototype, "elementFromPoint")
    .mockReturnValueOnce(b.container)
    .mockReturnValue(leaf);
  try {
    b.container.scrollTop = 505;
    expect(leaf.getBoundingClientRect().top).toBe(95);
    b.message({ ...initialLayout, prose: 18 });
    expect(hit).toHaveBeenCalledTimes(2);
    expect(leaf.getBoundingClientRect().top).toBe(95);
    expect(b.container.scrollTop).toBe(1105);
    expect(b.scroll).not.toHaveBeenCalled();
  } finally {
    hit.mockRestore();
    b.restore();
    await b.window.happyDOM.close();
  }
});

test.each(["bare margin", "hidden overflow"])("layout returns to the scrolled heading in a %s", async (surface) => {
  const html =
    surface === "bare margin" ? nestedLayoutHtml : nestedLayoutHtml.replace("overflow-y:auto", "overflow-y:hidden");
  const b = layoutBridge(html, { nested: true });
  try {
    b.container.scrollTop = 500;
    // At a bare margin neither caret nor element hit testing finds a reading anchor.
    if (surface === "hidden overflow") b.trackReadingLine();
    b.message({ ...initialLayout, prose: 18 });
    expect(b.scroll.mock.instances).toEqual([b.headings[1]]);
    expect(b.container.scrollTop).toBe(1100);
    expect(b.root.scrollTop).toBe(0);
  } finally {
    b.restore();
    await b.window.happyDOM.close();
  }
});

test("a prose size change holds the text after Narrow hides the reading heading", async () => {
  const b = layoutBridge();
  b.visible.mockImplementation(function (this: Element) {
    return this !== b.headings[1] || b.root.getAttribute("data-recense-width") !== "narrow";
  });
  try {
    const narrow = { ...initialLayout, width: "narrow" };
    b.root.scrollTop = 500;
    b.message(narrow);
    const top = b.trackReadingLine();
    b.message({ ...narrow, prose: 18 });
    expect(top()).toBe(100);
    expect(b.scroll).not.toHaveBeenCalled();
  } finally {
    b.restore();
    await b.window.happyDOM.close();
  }
});

test("layout keeps the reading text inside a scrolled container while the root stays at zero", async () => {
  const b = layoutBridge(nestedLayoutHtml, { nested: true });
  try {
    b.container.scrollTop = 500;
    const top = b.trackReadingLine();
    b.message({ ...initialLayout, prose: 18 });
    expect(b.scroll).not.toHaveBeenCalled();
    expect(b.scrollTo.mock.instances).toContain(b.container);
    expect(top()).toBe(100);
    expect(b.root.scrollTop).toBe(0);
    expect(b.window.document.body.scrollTop).toBe(0);
  } finally {
    b.restore();
    await b.window.happyDOM.close();
  }
});

test("layout holds slotted light text by scrolling the container around its slot", async () => {
  const b = layoutBridge('<div>Reading line</div><main style="height:400px;overflow-y:auto"><slot></slot></main>', {
    nested: true,
  });
  const host = b.window.document.querySelector("div");
  const text = host?.firstChild;
  const slot = b.container.querySelector("slot");
  if (!host || !text || !slot) throw new Error("Missing slotted text fixture");
  host.attachShadow({ mode: "open" }).append(b.container);
  // happy-dom does not expose Text.assignedSlot. Model this text's default slot on the prototype.
  const prototype = b.window.Text.prototype as typeof b.window.Text.prototype & { assignedSlot: typeof slot | null };
  const assigned = vi.spyOn(prototype, "assignedSlot", "get").mockImplementation(function (this: typeof text) {
    return this === text ? slot : null;
  });
  try {
    b.container.scrollTop = 500;
    const top = b.trackReadingLine(text);
    b.message({ ...initialLayout, prose: 18 });
    expect(top()).toBe(100);
    expect(b.container.scrollTop).toBe(1020);
    expect(b.root.scrollTop).toBe(0);
    expect(b.scroll).not.toHaveBeenCalled();
  } finally {
    assigned.mockRestore();
    b.restore();
    await b.window.happyDOM.close();
  }
});

test("layout holds a negative scrollTop in a column-reverse container through a size change", async () => {
  const b = layoutBridge(
    '<main style="height:400px;overflow-y:auto;display:flex;flex-direction:column-reverse">' +
      '<article style="flex-shrink:0"><h2>First</h2><h3>Second</h3><p>Reading line</p><h2>Last</h2></article></main>',
    { nested: true, reverse: true },
  );
  try {
    b.container.scrollTop = -200;
    const top = b.trackReadingLine();
    b.message({ ...initialLayout, prose: 18 });
    expect(b.scroll).not.toHaveBeenCalled();
    expect(b.scrollTo.mock.instances).toContain(b.container);
    expect(top()).toBe(100);
    expect(b.root.scrollTop).toBe(0);
  } finally {
    b.restore();
    await b.window.happyDOM.close();
  }
});

test("layout holds through prototype calls despite clobbered root and container members", async () => {
  const b = layoutBridge(nestedLayoutHtml, { nested: true });
  // happy-dom's scrollY getter reads root.scrollTop; a browser's native getter does not.
  const scrollY = vi.spyOn(b.window, "scrollY", "get").mockImplementation(() => b.readTop(b.root));
  // happy-dom also reads getAttribute("style") on each ancestor to resolve overflow.
  const containerStyle = b.window.getComputedStyle(b.container);
  const overflow = vi.spyOn(b.window.CSSStyleDeclaration.prototype, "getPropertyValue").mockImplementation(function (
    this: typeof containerStyle,
    property,
  ) {
    expect(property).toBe("overflow-y");
    return this === containerStyle ? "auto" : "visible";
  });
  const clobbered = vi.fn();
  const members = [b.root, b.container].flatMap((element) =>
    ["setAttribute", "getAttribute", "scrollTop"].map((name) => ({
      element,
      name,
      descriptor: Object.getOwnPropertyDescriptor(element, name),
    })),
  );
  try {
    b.writeTop(b.container, 500);
    const top = b.trackReadingLine();
    for (const { element, name } of members)
      Object.defineProperty(element, name, {
        configurable: true,
        ...(name === "scrollTop" ? { get: clobbered, set: clobbered } : { value: clobbered }),
      });
    b.message({ ...initialLayout, prose: 18 });
    expect(b.scroll).not.toHaveBeenCalled();
    expect(top()).toBe(100);
    expect(b.readTop(b.root)).toBe(0);
    expect(b.window.Element.prototype.getAttribute.call(b.root, "data-recense-prose")).toBe("18");
    expect(clobbered).not.toHaveBeenCalled();
  } finally {
    for (const { element, name, descriptor } of members) {
      if (descriptor) Object.defineProperty(element, name, descriptor);
      else Reflect.deleteProperty(element, name);
    }
    scrollY.mockRestore();
    overflow.mockRestore();
    b.restore();
    await b.window.happyDOM.close();
  }
});

test("layout leaves an unscrolled doc at the top even when the first heading is above the reading line", async () => {
  const b = layoutBridge(undefined, { offsets: [0, 350, 900] });
  try {
    const top = b.trackReadingLine();
    b.message({ ...initialLayout, prose: 18 });
    expect(b.scroll).not.toHaveBeenCalled();
    expect(b.scrollTo).not.toHaveBeenCalled();
    expect(b.root.scrollTop).toBe(0);
    expect(top()).toBeGreaterThan(100);
  } finally {
    b.restore();
    await b.window.happyDOM.close();
  }
});

test.each([false, true])(
  "position samples keep restored and reflowed pins until the reader scrolls (nested=%s)",
  async (nested) => {
    vi.useFakeTimers();
    const b = layoutBridge(nested ? nestedLayoutHtml : undefined, { nested });
    try {
      expect(b.post).toHaveBeenCalledWith({ type: "recense:ready" }, "*");
      const held = { type: "recense:position", heading: 0, fraction: 0.25 };
      b.message({ type: "recense:goto", heading: 0, label: "First", fraction: 0.25 });
      expect(b.container.scrollTop).toBe(213);
      expect(vi.getTimerCount()).toBeGreaterThan(0);
      vi.runAllTimers();
      expect(b.post).toHaveBeenLastCalledWith(held, "*");

      b.message({ ...initialLayout, prose: 18 });
      expect(b.container.scrollTop).toBe(525);
      expect(vi.getTimerCount()).toBeGreaterThan(0);
      vi.runAllTimers();
      expect(b.post).toHaveBeenLastCalledWith(held, "*");

      b.post.mockClear();
      b.container.scrollTop = 900;
      b.container.dispatchEvent(new b.window.Event("scroll"));
      expect(vi.getTimerCount()).toBeGreaterThan(0);
      vi.runAllTimers();
      expect(b.post).toHaveBeenCalledExactlyOnceWith({ type: "recense:position", heading: 1, fraction: 3 / 11 }, "*");
      if (nested) expect(b.root.scrollTop).toBe(0);
    } finally {
      b.restore();
      vi.clearAllTimers();
      vi.useRealTimers();
      await b.window.happyDOM.close();
    }
  },
);

test("inserting and removing a PDF card keeps scrolled text at the reading line without a heading", async () => {
  const b = layoutBridge('<embed src="guide.pdf"><p>Reading line</p>');
  try {
    b.root.scrollTop = 300;
    const top = b.trackReadingLine();
    b.message({ type: "recense:docs", paths: ["docs/guide.pdf"] });
    expect(b.root.scrollTop).toBe(464);
    expect(top()).toBe(100);
    b.message({ type: "recense:docs", paths: [] });
    expect(b.root.scrollTop).toBe(300);
    expect(top()).toBe(100);
  } finally {
    b.restore();
    await b.window.happyDOM.close();
  }
});

test.each(["no headings", "before headings"])("layout holds scrolled text with %s", async (kind) => {
  const b = layoutBridge(kind === "no headings" ? "<p>Introduction</p>" : "<p>Introduction</p><h2>First</h2>", {
    wideScale: 3,
  });
  try {
    b.root.scrollTop = 10;
    const top = b.trackReadingLine();
    b.message({ ...initialLayout, prose: 18 });
    expect(top()).toBe(100);
    b.message({ ...initialLayout, width: "wide" });
    expect(top()).toBe(100);
    expect(b.scroll).not.toHaveBeenCalled();
  } finally {
    b.restore();
    await b.window.happyDOM.close();
  }
});

test.each(["top", "unchanged", "hidden"])("layout does not scroll at %s", async (kind) => {
  const b = layoutBridge();
  try {
    b.root.scrollTop = kind === "top" ? 0 : 500;
    b.trackReadingLine();
    if (kind === "hidden") b.visible.mockReturnValue(false);
    b.message(kind === "unchanged" ? initialLayout : { ...initialLayout, prose: 18 });
    expect(b.scroll).not.toHaveBeenCalled();
    expect(b.scrollTo).not.toHaveBeenCalled();
    expect(b.root.getAttribute("data-recense-prose")).toBe(kind === "unchanged" ? "16" : "18");
  } finally {
    b.restore();
    await b.window.happyDOM.close();
  }
});

test("bridge ignores non-boolean layouts and layouts from anyone but the parent", async () => {
  const b = bridge("<body><h2>Part</h2></body>");
  const visible = vi.spyOn(b.window.Element.prototype, "checkVisibility").mockReturnValue(false);
  try {
    const root = b.window.document.documentElement;
    b.message({ type: "recense:layout", wide: false });
    for (const wide of [undefined, null, "wide", "true", 0, 1, {}, []]) b.message({ type: "recense:layout", wide });
    for (const source of [null, b.window, {}]) b.message({ type: "recense:layout", wide: true }, source);
    expect(root.getAttribute("data-recense-layout")).toBe("narrow");
  } finally {
    visible.mockRestore();
    await b.window.happyDOM.close();
  }
});

test("bridge ignores layout when the document has no root", async () => {
  const b = bridge("<body><h2>Part</h2></body>");
  try {
    const root = b.window.document.documentElement;
    b.window.document.removeChild(root);
    expect(() => b.message({ type: "recense:layout", wide: true })).not.toThrow();
    expect(root.hasAttribute("data-recense-layout")).toBe(false);
  } finally {
    await b.window.happyDOM.close();
  }
});

test("bridge posts a touch selection from a debounced selectionchange and keeps the 2000 character limit", async () => {
  vi.useFakeTimers();
  const b = bridge(`<body><p>Alpha beta gamma</p><p>${"x".repeat(2001)}</p></body>`);
  // The happy-dom window keeps its own timers; give the bridge the faked ones.
  Object.assign(b.window, { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout });
  try {
    const [first, second] = [...b.window.document.querySelectorAll("p")];
    const text = first?.firstChild;
    if (!text || !second) throw new Error("Missing text");
    const range = b.window.document.createRange();
    range.setStart(text, 6);
    range.setEnd(text, 10);
    const selection = b.window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    b.window.document.dispatchEvent(new b.window.Event("selectionchange"));
    b.window.document.dispatchEvent(new b.window.Event("selectionchange"));
    expect(b.post.mock.calls.some(([data]) => data.type === "recense:anchor")).toBe(false);
    vi.advanceTimersByTime(199);
    expect(b.post.mock.calls.some(([data]) => data.type === "recense:anchor")).toBe(false);
    vi.advanceTimersByTime(1);
    const anchors = b.post.mock.calls.filter(([data]) => data.type === "recense:anchor");
    expect(anchors).toHaveLength(1);
    expect(anchors[0]?.[0]).toMatchObject({ quote: "beta", prefix: "Alpha ", suffix: ` gamma${"x".repeat(26)}` });
    const tooLong = b.window.document.createRange();
    tooLong.selectNodeContents(second);
    selection?.removeAllRanges();
    selection?.addRange(tooLong);
    b.window.document.dispatchEvent(new b.window.Event("selectionchange"));
    vi.advanceTimersByTime(300);
    expect(b.post.mock.calls.filter(([data]) => data.type === "recense:anchor")).toHaveLength(1);
  } finally {
    vi.useRealTimers();
    await b.window.happyDOM.close();
  }
});

test.each(["mouse", "touch"])("bridge reports a collapsed %s selection once capture runs", async (pointerType) => {
  vi.useFakeTimers();
  const b = bridge("<p>Seeds grow</p>");
  Object.assign(b.window, { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout });
  try {
    const doc = b.window.document;
    const paragraph = doc.querySelector("p");
    if (!paragraph?.firstChild) throw new Error("Missing paragraph text");
    const selectionMessages = () =>
      b.post.mock.calls.filter(([data]) => data.type === "recense:anchor" || data.type === "recense:deselect");
    const range = doc.createRange();
    range.selectNodeContents(paragraph);
    expect(b.select(range)).toMatchObject({ type: "recense:anchor", quote: "Seeds grow" });
    b.post.mockClear();
    if (pointerType === "mouse") {
      paragraph.dispatchEvent(new b.window.PointerEvent("pointerdown", { bubbles: true, pointerType }));
      paragraph.dispatchEvent(new b.window.MouseEvent("mousedown", { bubbles: true }));
    }
    b.window.getSelection()?.collapse(paragraph.firstChild, 0);
    doc.dispatchEvent(new b.window.Event("selectionchange"));
    vi.advanceTimersByTime(pointerType === "mouse" ? 120 : 199);
    expect(selectionMessages()).toEqual([]);
    if (pointerType === "mouse") {
      paragraph.dispatchEvent(new b.window.PointerEvent("pointerup", { bubbles: true, pointerType }));
      paragraph.dispatchEvent(new b.window.MouseEvent("mouseup", { bubbles: true }));
    } else vi.advanceTimersByTime(1);
    expect(selectionMessages()).toEqual([[{ type: "recense:deselect" }, "*"]]);
    b.post.mockClear();
    doc.dispatchEvent(new b.window.Event("keyup"));
    expect(b.post).toHaveBeenCalledExactlyOnceWith({ type: "recense:deselect" }, "*");
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
    await b.window.happyDOM.close();
  }
});

test("only the parent can clear the selection and the bridge reports deselect after it settles", async () => {
  vi.useFakeTimers();
  const b = bridge("<p>Seeds grow</p>");
  Object.assign(b.window, { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout });
  try {
    const doc = b.window.document;
    const range = doc.createRange();
    range.selectNodeContents(doc.body);
    expect(b.select(range)).toMatchObject({ type: "recense:anchor", quote: "Seeds grow" });
    vi.advanceTimersByTime(200);
    b.post.mockClear();
    const selection = doc.getSelection();
    Object.defineProperty(doc, "getSelection", { value: null });
    Object.defineProperty(selection, "removeAllRanges", { value: null });
    const clear = { type: "recense:clear-selection" };
    b.message(clear, b.window);
    vi.advanceTimersByTime(200);
    expect(selection.getRangeAt(0)).toBe(range);
    expect(b.post).not.toHaveBeenCalled();

    b.message(clear);
    expect(selection.rangeCount).toBe(0);
    vi.advanceTimersByTime(199);
    expect(b.post).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(b.post).toHaveBeenCalledExactlyOnceWith({ type: "recense:deselect" }, "*");
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
    await b.window.happyDOM.close();
  }
});

test("glossary card events are ignored and a selection in the card retires the document quote", async () => {
  const b = bridge("<p>Seeds grow.</p><h2>Glossary</h2><dl><dt>Seeds</dt><dd>Grains.</dd></dl>");
  try {
    const doc = b.window.document;
    const attach = vi.spyOn(b.window.Element.prototype, "attachShadow");
    const mark = doc.querySelector("span[aria-haspopup]");
    if (!mark?.firstChild) throw new Error("Missing glossary mark");
    b.message(enablePicks);
    const range = doc.createRange();
    range.selectNodeContents(mark.firstChild);
    expect(b.select(range)).toMatchObject({ type: "recense:anchor", quote: "Seeds" });
    mark.dispatchEvent(new b.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    const result = attach.mock.results[0];
    const definition = result?.type === "return" ? result.value.querySelector("p") : null;
    if (!definition?.firstChild) throw new Error("Missing glossary definition");
    range.selectNodeContents(definition.firstChild);
    const selection = b.window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    expect(selection?.toString()).toBe("Grains.");
    b.post.mockClear();
    definition.dispatchEvent(new b.window.MouseEvent("mouseup", { bubbles: true, composed: true }));
    expect(b.post).not.toHaveBeenCalled();
    doc.dispatchEvent(new b.window.Event("mouseup"));
    expect(b.post).toHaveBeenCalledExactlyOnceWith({ type: "recense:deselect" }, "*");
    b.post.mockClear();
    expect(doc.activeElement).toBe(result?.value.host);
    expect(frameKey(b.window, "c")).toBe(false);
    expect(selection?.toString()).toBe("Grains.");
    expect(frameKey(b.window, "Escape")).toBe(true);
    expect(mark.getAttribute("aria-expanded")).toBe("false");
    expect(b.post).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
    await b.window.happyDOM.close();
  }
});

test.each([
  ["other.html#heading", "docs/other.html", "heading"],
  ["a%20%23%C3%A9.html#part%20%C3%A9%25%23", "docs/a #é.html", "part é%#"],
  ["plan.md", "docs/plan.md", ""],
  ["plan.markdown#detail", "docs/plan.markdown", "detail"],
])(
  "doc link %s posts navigation in capture phase and prevents its own frame navigation",
  async (href, path, fragment) => {
    const b = bridge(`<body><a href="${href}"><span>Other doc</span></a></body>`);
    try {
      const link = b.window.document.querySelector("a");
      const span = b.window.document.querySelector("span");
      if (!link || !span) throw new Error("Missing link");
      const captured: boolean[] = [];
      link.addEventListener("click", (event) => {
        captured.push(event.defaultPrevented);
        event.stopPropagation();
      });
      const click = new b.window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
      span.dispatchEvent(click);
      expect(captured).toEqual([true]);
      expect(click.defaultPrevented).toBe(true);
      expect(b.post).toHaveBeenCalledWith({ type: "recense:navigate", path, fragment }, "*");
    } finally {
      await b.window.happyDOM.close();
    }
  },
);

test.each([
  ["seed.svg", {}],
  ["shared.css", {}],
  ["module.mjs", {}],
  ["font.woff2", {}],
  ["https://example.com/other.html", {}],
  ["/other.html", {}],
  [`/content/${"x".repeat(75)}/docs/other.html`, {}],
  ["broken%.html", {}],
  ["other.html", { button: 1 }],
  ["other.html", { ctrlKey: true }],
  ["other.html", { metaKey: true }],
  ["other.html", { altKey: true }],
  ["other.html", { shiftKey: true }],
])("bridge leaves other link behavior intact: %s %j", async (href, options) => {
  const b = bridge(`<body><a href="${href}">Link</a></body>`);
  try {
    const link = b.window.document.querySelector("a");
    if (!link) throw new Error("Missing link");
    const captured: boolean[] = [];
    // Stop the test DOM's default navigation only after observing the bridge's capture handler.
    link.addEventListener("click", (event) => {
      captured.push(event.defaultPrevented);
      event.preventDefault();
    });
    link.dispatchEvent(new b.window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...options }));
    expect(captured).toEqual([false]);
    expect(b.post.mock.calls.filter(([message]) => message.type === "recense:navigate")).toEqual([]);
  } finally {
    await b.window.happyDOM.close();
  }
});
test("selection normalizes across nodes, skips omitted subtrees, and supplies 32-character context", async () => {
  const html = `<body>${"a".repeat(40)} <b>Cafe</b>\u0301\u2003<script>hidden</script><i>seeds</i> ${"z".repeat(40)}</body>`;
  const b = bridge(html);
  try {
    const range = b.window.document.createRange();
    const start = b.window.document.querySelector("b")?.firstChild;
    const end = b.window.document.querySelector("i")?.firstChild;
    if (!start || !end) throw new Error("Missing fixture text");
    range.setStart(start, 0);
    range.setEnd(end, 5);
    const anchor = b.select(range);
    expect(anchor).toEqual({
      type: "recense:anchor",
      quote: "Café seeds",
      prefix: `${"a".repeat(31)} `,
      suffix: ` ${"z".repeat(31)}`,
    });
    expect(placeHtmlSpan(docText(html), { kind: "html-span", path: "doc.html", ...anchor })).toMatchObject({
      status: "placed",
      location: { start: 41, end: 51 },
    });
  } finally {
    await b.window.happyDOM.close();
  }
});
test("selection and highlights span coloured tokens without changing the anchor text", async () => {
  const text = 'const seed: string = "fern"; const count: number = 42;';
  const originalHtml = `<body><p>Before</p><pre><code class="language-ts">${text}</code></pre><p>After</p></body>`;
  const colouredHtml = await highlightHtmlCode(originalHtml);
  expect(colouredHtml).toContain("<span style=");
  const b = bridge(colouredHtml);
  try {
    const tokens = [...b.window.document.querySelectorAll("code > span")];
    const start = tokens.find((token) => token.textContent === "const")?.firstChild;
    const end = tokens.find((token) => token.textContent.trim() === "42")?.firstChild;
    if (!start || !end) throw new Error("Missing token text");
    const range = b.window.document.createRange();
    range.setStart(start, 1);
    range.setEnd(end, (end.textContent ?? "").indexOf("42") + 1);
    const quote = text.slice(1, text.indexOf("42") + 1);
    const anchor = b.select(range);
    expect(anchor).toMatchObject({ type: "recense:anchor", quote });
    expect(placeHtmlSpan(docText(originalHtml), { kind: "html-span", path: "doc.html", ...anchor })).toMatchObject({
      status: "placed",
    });
    b.message({
      type: "recense:highlight",
      anchors: [{ threadId, quote: anchor.quote, prefix: anchor.prefix, suffix: anchor.suffix }],
    });
    expect(b.highlights.size).toBe(1);
    expect([...b.highlights.values()][0].range.toString()).toBe(quote);
  } finally {
    vi.restoreAllMocks();
    await b.window.happyDOM.close();
  }
});

test("a highlight with a 17-emoji prefix paints both matching passages", async () => {
  const prefix = "🌱".repeat(17);
  const b = bridge(`<p>${prefix}seed and soil</p>`);
  try {
    b.message({
      type: "recense:highlight",
      anchors: [
        { threadId, quote: "seed", prefix, suffix: "" },
        { threadId: "00000000-0000-4000-8000-000000000002", quote: "soil", prefix: "", suffix: "" },
      ],
    });
    expect(b.highlights.get("recense-quotes")?.ranges.map(String)).toEqual(["seed", "soil"]);
  } finally {
    await b.window.happyDOM.close();
  }
});

test("highlight registry methods are called through their prototype", async () => {
  const b = bridge("<body><p>seed</p></body>");
  const shadow = vi.fn(() => {
    throw new Error("shadowed method");
  });
  b.highlights.set = shadow;
  b.highlights.delete = shadow;
  try {
    b.message({ type: "recense:highlight", anchors: [{ threadId, quote: "seed", prefix: "", suffix: "" }] });
    expect(shadow).not.toHaveBeenCalled();
    expect(b.highlights.size).toBe(1);
  } finally {
    await b.window.happyDOM.close();
  }
});

test("overlong selections post deselect and highlights require unique exact context, including overlaps", async () => {
  const b = bridge(`<body><p>${"x".repeat(2001)}</p><div>aaa red seed blue</div></body>`);
  try {
    const range = b.window.document.createRange();
    const paragraph = b.window.document.querySelector("p");
    if (!paragraph) throw new Error("Missing paragraph");
    range.selectNodeContents(paragraph);
    expect(b.select(range)).toBeUndefined();
    expect(b.post).toHaveBeenLastCalledWith({ type: "recense:deselect" }, "*");
    const before = b.window.document.body.textContent;
    const anchors = [{ threadId, quote: "seed", prefix: "red ", suffix: " blue" }];
    b.message({ type: "recense:highlight", anchors }, null);
    expect(b.highlights.size).toBe(0);
    b.message({ type: "recense:highlight", anchors });
    expect(b.highlights.size).toBe(1);
    expect(b.replaceSync).toHaveBeenCalledWith(expect.stringContaining("::highlight(recense-quotes)"));
    expect(b.window.document.adoptedStyleSheets).toHaveLength(1);
    expect([...b.highlights.values()][0].range.toString()).toBe("seed");
    b.message({ type: "recense:highlight", anchors: [{ threadId, quote: "aa", prefix: "", suffix: "" }] });
    expect(b.highlights.size).toBe(0);
    b.message({
      type: "recense:highlight",
      anchors: [{ threadId, quote: "seed", prefix: "wrong", suffix: "" }],
    });
    expect(b.highlights.size).toBe(0);
    expect(b.window.document.body.textContent).toBe(before);
  } finally {
    await b.window.happyDOM.close();
  }
});

test("without Custom Highlights, no DOM fallback is used and matching quotes still scroll", async () => {
  const b = bridge("<body><p>seed</p></body>", false);
  try {
    const paragraph = b.window.document.querySelector("p");
    if (!paragraph) throw new Error("Missing paragraph");
    const scroll = vi.spyOn(b.window.Element.prototype, "scrollIntoView").mockImplementation(() => {});
    const children = [...b.window.document.body.childNodes];
    b.message({ type: "recense:highlight", anchors: [{ threadId, quote: "seed", prefix: "", suffix: "" }] });
    expect(b.highlights.size).toBe(0);
    b.message({ type: "recense:scroll", threadId }, null);
    expect(scroll).not.toHaveBeenCalled();
    b.message({ type: "recense:scroll", threadId });
    expect(scroll).toHaveBeenCalledWith({ block: "center" });
    expect([...b.window.document.body.childNodes]).toEqual(children);
  } finally {
    await b.window.happyDOM.close();
  }
});

test.each([
  "<body><p>  Café &amp; <b>seeds</b></p>\n<p>grow.</p></body>",
  "<body><p>one</p><p>two<br>three</p></body>",
  "<body>\ufeff <b>Cafe</b>\u0301\t\u0085 \u2003seeds\ufeff </body>",
  "<body>한글 <b>\u1100</b>\u1161 🪴 <i>seeds</i></body>",
])("body text and whole-document anchors normalize exactly: %s", async (html) => {
  const b = bridge(html);
  try {
    const range = b.window.document.createRange();
    range.selectNodeContents(b.window.document.body);
    expect(b.select(range)?.quote).toBe(docText(html));
  } finally {
    await b.window.happyDOM.close();
  }
});

const FALLBACK_CSS = "@layer recense-fallback { pre { overflow-x: auto; } }";

test("the bridge inserts a layered layout fallback first in the head", async () => {
  const b = bridge(
    '<!doctype html><html><head><link rel="stylesheet" href="probe.css"><style>pre { color: red; }</style></head><body><p>Seed</p><pre>long line</pre></body></html>',
  );
  try {
    const doc = b.window.document;
    const first = doc.head.firstElementChild;
    expect(first?.localName).toBe("style");
    expect(first?.textContent).toBe(FALLBACK_CSS);
    expect(doc.head.querySelectorAll("style")).toHaveLength(2);
    expect(first?.nextElementSibling?.localName).toBe("link");
    expect([...doc.querySelectorAll("*")].filter((el) => el.textContent === FALLBACK_CSS)).toHaveLength(1);
    expect(doc.body.textContent).toBe("Seedlong line");
    expect(doc.adoptedStyleSheets).toHaveLength(0);
  } finally {
    await b.window.happyDOM.close();
  }
});

test("the layout fallback lands in the parser-created head of a bare fragment", async () => {
  const b = bridge("<p>Seed</p><pre>x</pre>");
  try {
    const head = b.window.document.head;
    expect(head.firstChild?.textContent).toBe(FALLBACK_CSS);
    expect((head.firstChild as unknown as Element).localName).toBe("style");
  } finally {
    await b.window.happyDOM.close();
  }
});

test.each(["pin", "root", "nested", "top"])(
  "diagram placement and removal preserve the %s reading position",
  async (kind) => {
    const html = '<main><pre class="mermaid">graph LR</pre><h2>First</h2><h3>Second</h3><h2>Last</h2></main>';
    const b = layoutBridge(html, { nested: kind === "nested" });
    try {
      if (kind === "pin") b.message({ type: "recense:goto", heading: 0, label: "First", fraction: 0.25 });
      else if (kind !== "top") b.container.scrollTop = 500;
      const before = b.container.scrollTop;
      b.message({ type: "recense:diagram", request: 1, index: 0, svg: "<svg/>", width: 300, height: 200 });
      expect(b.window.document.querySelector("[data-recense-diagram]")).not.toBeNull();
      expect(b.container.scrollTop).toBe(kind === "top" ? 0 : before + 200);
      b.message({ type: "recense:diagram", request: 1, index: 0, svg: null });
      expect(b.container.scrollTop).toBe(before);
    } finally {
      b.restore();
      await b.window.happyDOM.close();
      vi.restoreAllMocks();
    }
  },
);

const commentKey = { key: "c", shiftKey: false, altKey: false, mod: false };
const enablePicks = { type: "recense:commenting", enabled: true, key: commentKey };

test("the paragraph hint moves with the stop and follows binding changes", async () => {
  const b = bridge('<p>Seeds</p><p aria-description="Author">Roots</p>');
  const doc = b.window.document;
  const [first, next] = doc.querySelectorAll("p");
  if (!first || !next) throw new Error("Missing paragraphs");
  const hint = "Press C to comment. Up and Down move between paragraphs.";
  try {
    b.message({ ...enablePicks, hint });
    expect(doc.querySelector('[tabindex="0"]')).toBe(first);
    expect(first.getAttribute("aria-description")).toBe(hint);
    first.focus();
    first.dispatchEvent(new b.window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    expect(doc.querySelector('[tabindex="0"]')).toBe(next);
    expect(first.hasAttribute("aria-description")).toBe(false);
    expect(next.getAttribute("aria-description")).toBe(`Author. ${hint}`);

    const rebound = "Press R to comment. Up and Down move between paragraphs.";
    b.message({ ...enablePicks, key: { ...commentKey, key: "r" }, hint: rebound });
    for (const invalid of [undefined, 42, "", "x".repeat(201), "Press\u0085R"]) {
      b.message({ ...enablePicks, enabled: false, key: null, hint: invalid });
      expect(doc.querySelector('[tabindex="0"]')).toBe(next);
      expect(next.getAttribute("aria-description")).toBe(`Author. ${rebound}`);
      b.post.mockClear();
      next.dispatchEvent(new b.window.KeyboardEvent("keydown", { key: "r", bubbles: true }));
      expect(b.post).toHaveBeenCalledWith({ type: "recense:comment" }, "*");
    }

    b.message({ ...enablePicks, enabled: false, hint: rebound });
    expect(doc.querySelector('[tabindex="0"]')).toBeNull();
    expect(next.getAttribute("aria-description")).toBe("Author");
    b.message(enablePicks);
    expect(doc.querySelector('[tabindex="0"]')).toBe(next);
    expect(next.getAttribute("aria-description")).toBe("Author");
  } finally {
    await b.window.happyDOM.close();
  }
});

function descriptionSpan(window: Window, site: Element, ids: string) {
  const describedBy = site.getAttribute("aria-describedby");
  const id = describedBy?.split(" ").at(-1) ?? "";
  expect(id).toMatch(/^recense-description-[0-9a-f]{16}$/);
  expect(describedBy).toBe(`${ids} ${id}`);
  const span = window.document.getElementById(id);
  if (!(span instanceof window.HTMLSpanElement)) throw new Error("Missing description span");
  expect(span.parentNode).toBe(window.document.documentElement);
  return span;
}

test("the paragraph stop appends its hidden hint to the doc's references until the stop moves", async () => {
  const ids = "a b";
  const b = bridge(
    `<p aria-description="  Author  " aria-describedby="${ids}">Seeds</p><p>Roots</p>` +
      '<img id="a" alt="Planting depth"><span id="b" aria-label="Garden bed"></span>',
  );
  const doc = b.window.document;
  const [first, next] = doc.querySelectorAll("p");
  if (!first || !next) throw new Error("Missing paragraphs");
  const hint = "Press C to comment.";
  try {
    b.message({ ...enablePicks, hint });
    const span = descriptionSpan(b.window, first, ids);
    expect(span.hasAttribute("hidden")).toBe(true);
    expect(span.style.getPropertyValue("display")).toBe("none");
    expect(span.style.getPropertyPriority("display")).toBe("important");
    expect(span.textContent).toBe(hint);
    expect(first.getAttribute("aria-description")).toBe("  Author  ");
    b.message({ type: "recense:highlight", anchors: [{ threadId, quote: hint, prefix: "", suffix: "" }] });
    expect(b.highlights.size).toBe(0);
    first.focus();
    first.dispatchEvent(new b.window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    expect(next.getAttribute("aria-description")).toBe(hint);
    expect(first.getAttribute("aria-describedby")).toBe(ids);
    expect(first.getAttribute("aria-description")).toBe("  Author  ");
    expect(doc.getElementById(span.id)).toBeNull();
  } finally {
    await b.window.happyDOM.close();
  }
});

test("enabling the hint reads no referenced text and stops at the first id that resolves", async () => {
  const ids = ` b\t${"a ".repeat(100)} `;
  const b = bridge(
    `<p aria-describedby="${ids}">Seeds</p><span id="a">${"garden ".repeat(4096)}</span><span id="b">Soil</span>`,
  );
  const doc = b.window.document;
  const paragraph = doc.querySelector("p");
  if (!paragraph) throw new Error("Missing paragraph");
  const references = [doc.getElementById("a"), doc.getElementById("b")];
  const lookup = vi.spyOn(b.window.Document.prototype, "getElementById");
  const nodeText = vi.spyOn(b.window.Node.prototype, "textContent", "get").mockClear();
  const elementText = vi.spyOn(b.window.Element.prototype, "textContent", "get");
  const hint = "Press C to comment.";
  try {
    b.message({ ...enablePicks, hint });
    expect(lookup.mock.calls.filter(([id]) => id === "b")).toHaveLength(1);
    expect(lookup).not.toHaveBeenCalledWith("a");
    for (const reference of references) {
      expect(nodeText.mock.contexts).not.toContain(reference);
      expect(elementText.mock.contexts).not.toContain(reference);
    }
    const span = descriptionSpan(b.window, paragraph, ids);
    expect(span.textContent).toBe(hint);
    b.message({ ...enablePicks, enabled: false });
    expect(paragraph.getAttribute("aria-describedby")).toBe(ids);
    expect(doc.getElementById(span.id)).toBeNull();
  } finally {
    await b.window.happyDOM.close();
  }
});

test("a quiet change and hint share one span until the last mark clears", async () => {
  const b = bridge('<p aria-describedby="note">Seeds</p><span id="note">Planting depth</span>');
  const paragraph = b.window.document.querySelector("p");
  if (!paragraph) throw new Error("Missing paragraph");
  const quiet = { type: "recense:changed", parts: 1, marks: [{ index: 0, revision: 2 }], level: "quiet" };
  const hint = "Press C to comment.";
  try {
    b.message(quiet);
    const span = descriptionSpan(b.window, paragraph, "note");
    expect(span.textContent).toBe("Changed in revision 2");
    b.message({ ...quiet, marks: [{ index: 0, revision: 3 }] });
    expect(descriptionSpan(b.window, paragraph, "note")).toBe(span);
    expect(span.textContent).toBe("Changed in revision 3");
    b.message({ ...enablePicks, hint });
    expect(span.textContent).toBe(`Changed in revision 3. ${hint}`);
    b.message({ ...quiet, marks: [] });
    expect(span.textContent).toBe(hint);
    b.message(quiet);
    b.message({ ...enablePicks, enabled: false });
    expect(descriptionSpan(b.window, paragraph, "note")).toBe(span);
    expect(span.textContent).toBe("Changed in revision 2");
    expect(paragraph.hasAttribute("aria-description")).toBe(false);
    b.message({ ...quiet, marks: [] });
    expect(paragraph.getAttribute("aria-describedby")).toBe("note");
    expect(b.window.document.getElementById(span.id)).toBeNull();
  } finally {
    await b.window.happyDOM.close();
  }
});

test("the bridge retries a description id already used by the doc", async () => {
  const taken = `recense-description-${"00".repeat(8)}`;
  const html = `<p aria-describedby="${taken}">Seeds</p><span id="${taken}">Soil</span>`;
  let draw = 0;
  const getRandomValues = (bytes: Uint8Array) => bytes.fill(draw++);
  const b = bridge(html, true, (window) => {
    Object.defineProperty(window, "crypto", { value: { getRandomValues } });
  });
  try {
    const paragraph = b.window.document.querySelector("p");
    if (!paragraph) throw new Error("Missing paragraph");
    b.message({ ...enablePicks, hint: "Press C to comment." });
    const span = descriptionSpan(b.window, paragraph, taken);
    expect(draw).toBe(2);
    expect(span.id).toBe(`recense-description-${"01".repeat(8)}`);
  } finally {
    await b.window.happyDOM.close();
  }
});

const noBreakSpace = String.fromCharCode(0xa0);

test.each([
  { reference: "a blank aria-describedby", ids: "   " },
  { reference: "a dangling aria-describedby", ids: "missing other" },
  { reference: "a dangling no-break space id", ids: noBreakSpace },
])("$reference keeps the hint in aria-description", async ({ ids }) => {
  const b = bridge(`<p aria-describedby="${ids}" aria-description=" Author ">Seeds</p>`);
  const paragraph = b.window.document.querySelector("p");
  if (!paragraph) throw new Error("Missing paragraph");
  try {
    b.message({ ...enablePicks, hint: "Press C to comment." });
    expect(paragraph.getAttribute("aria-description")).toBe(" Author . Press C to comment.");
    expect(paragraph.getAttribute("aria-describedby")).toBe(ids);
    expect(b.window.document.querySelector("html > span")).toBeNull();
    b.message({ ...enablePicks, enabled: false });
    expect(paragraph.getAttribute("aria-description")).toBe(" Author ");
    expect(paragraph.getAttribute("aria-describedby")).toBe(ids);
  } finally {
    await b.window.happyDOM.close();
  }
});

const longDanglingIds = Array(40).fill("missing").join(" ");

test("a long dangling aria-describedby keeps the doc's description before the hint", async () => {
  const b = bridge(`<p aria-describedby="${longDanglingIds}" aria-description="Units">Seeds</p>`);
  const doc = b.window.document;
  try {
    const paragraph = doc.querySelector("p");
    if (!paragraph) throw new Error("Missing paragraph");
    b.message({ ...enablePicks, hint: "Press C to comment." });
    expect(paragraph.getAttribute("aria-description")).toBe("Units. Press C to comment.");
    expect(paragraph.getAttribute("aria-describedby")).toBe(longDanglingIds);
    expect(doc.querySelector("html > span")).toBeNull();
    b.message({ ...enablePicks, enabled: false });
    expect(paragraph.getAttribute("aria-description")).toBe("Units");
    expect(paragraph.getAttribute("aria-describedby")).toBe(longDanglingIds);
  } finally {
    await b.window.happyDOM.close();
  }
});

test.each([
  {
    html: `<p title="Planting depth" aria-labelledby="${longDanglingIds}">Seeds</p>`,
    title: "Planting depth",
    description: null,
  },
  {
    html: '<table><tr><td title="in kilograms" aria-description="">Seeds</td></tr></table>',
    title: "in kilograms",
    description: "",
  },
])("the bridge never copies a title into the description", async ({ html, title, description }) => {
  const b = bridge(html);
  const hint = "Press C to comment.";
  try {
    const site = b.window.document.querySelector("[title]");
    if (!site) throw new Error("Missing titled site");
    b.message({ ...enablePicks, hint });
    expect(site.getAttribute("aria-description")).toBe(hint);
    expect(site.getAttribute("title")).toBe(title);
    b.message({ ...enablePicks, enabled: false });
    expect(site.getAttribute("aria-description")).toBe(description);
    expect(site.getAttribute("title")).toBe(title);
  } finally {
    await b.window.happyDOM.close();
  }
});

test.each([
  { reference: "a resolving id after a dangling id", ids: "missing note", id: "note" },
  { reference: "a resolving no-break space id", ids: noBreakSpace, id: noBreakSpace },
  { reference: "a resolving id after a form feed", ids: `missing${String.fromCharCode(12)}note`, id: "note" },
])("$reference puts the hint in a span", async ({ ids, id }) => {
  const b = bridge(`<p aria-describedby="${ids}">Seeds</p><span id="${id}">Soil</span>`);
  const hint = "Press C to comment.";
  try {
    const paragraph = b.window.document.querySelector("p");
    if (!paragraph) throw new Error("Missing paragraph");
    b.message({ ...enablePicks, hint });
    expect(descriptionSpan(b.window, paragraph, ids).textContent).toBe(hint);
  } finally {
    await b.window.happyDOM.close();
  }
});

test("a quiet change with dangling references appends to and restores the author's aria-description", async () => {
  const b = bridge('<p aria-describedby="missing missing" aria-description=" Author ">Seeds</p>');
  const doc = b.window.document;
  const quiet = { type: "recense:changed", parts: 1, marks: [{ index: 0, revision: 2 }], level: "quiet" };
  try {
    const paragraph = doc.querySelector("p");
    if (!paragraph) throw new Error("Missing paragraph");
    const lookup = vi.spyOn(b.window.Document.prototype, "getElementById");
    b.message(quiet);
    expect(lookup.mock.calls.filter(([id]) => id === "missing")).toHaveLength(1);
    expect(paragraph.getAttribute("aria-description")).toBe(" Author . Changed in revision 2");
    expect(paragraph.getAttribute("aria-describedby")).toBe("missing missing");
    expect(doc.querySelector("html > span")).toBeNull();
    b.message({ ...quiet, marks: [] });
    expect(paragraph.getAttribute("aria-description")).toBe(" Author ");
  } finally {
    await b.window.happyDOM.close();
  }
});

test("the bridge counts paragraph hints in UTF-16 code units", async () => {
  const b = bridge("<p>Seeds</p>");
  const paragraph = b.window.document.querySelector("p");
  const hint = String.fromCodePoint(0x1f33f).repeat(100);
  try {
    b.message({ ...enablePicks, hint: `${hint}a` });
    expect(paragraph?.hasAttribute("tabindex")).toBe(false);
    b.message({ ...enablePicks, hint });
    expect(paragraph?.getAttribute("aria-description")).toBe(hint);
  } finally {
    await b.window.happyDOM.close();
  }
});

test("a quiet change and a paragraph hint share and restore the author's description", async () => {
  const b = bridge('<p aria-description="  Author  ">Seeds</p>');
  const paragraph = b.window.document.querySelector("p");
  const description = () => paragraph?.getAttribute("aria-description");
  const quiet = { type: "recense:changed", parts: 1, marks: [{ index: 0, revision: 2 }], level: "quiet" };
  const hint = "Up and Down move between paragraphs.";
  try {
    b.message(quiet);
    b.message({ ...enablePicks, key: null, hint });
    expect(description()).toBe(`  Author  . Changed in revision 2. ${hint}`);
    b.message({ ...quiet, marks: [] });
    expect(description()).toBe(`  Author  . ${hint}`);
    b.message(quiet);
    expect(description()).toBe(`  Author  . Changed in revision 2. ${hint}`);
    b.message({ ...enablePicks, enabled: false });
    expect(description()).toBe("  Author  . Changed in revision 2");
    b.message({ ...quiet, marks: [] });
    expect(description()).toBe("  Author  ");
  } finally {
    await b.window.happyDOM.close();
  }
});

test("only an enabled pen or touch picks the innermost paragraph, using selection offsets", async () => {
  const b = bridge(
    '<body>Before <blockquote> Outer <p> Cafe\u0301  <b>seeds</b> <a href="#end">link</a> </p></blockquote> After <h2 id="end">Heading</h2>',
  );
  const doc = b.window.document;
  const tap = (name: string, pointerType = "touch") => {
    const event = new b.window.PointerEvent("pointerup", { bubbles: true, cancelable: true, pointerType });
    doc.querySelector(name)?.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  };
  const pick = { type: "recense:pick", quote: "Café seeds link", prefix: "Before Outer ", suffix: " After Heading" };
  try {
    b.post.mockClear();
    tap("b");
    b.message(enablePicks, {});
    for (const data of [
      { ...enablePicks, extra: true },
      { ...enablePicks, key: { ...commentKey, key: "C" } },
      { ...enablePicks, key: { ...commentKey, extra: true } },
      { ...enablePicks, key: { ...commentKey, mod: 0 } },
      { ...enablePicks, key: { key: "c", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false } },
    ])
      b.message(data);
    tap("b");
    expect(doc.querySelector("[tabindex]")).toBeNull();
    expect(b.post).not.toHaveBeenCalled();
    b.message(enablePicks);
    expect(doc.querySelector("[tabindex]")).toBe(doc.querySelector("p"));
    tap("b", "mouse");
    tap("a");
    tap("blockquote");
    tap("h2");
    expect(b.post).not.toHaveBeenCalled();
    tap("b", "pen");
    expect(b.post).toHaveBeenLastCalledWith(pick, "*");
    expect(doc.querySelector("[data-recense-picked]")).toBe(doc.querySelector("p"));
    tap("h2");
    expect(b.post).toHaveBeenLastCalledWith({ type: "recense:unpick" }, "*");
    expect(doc.querySelector("[data-recense-picked]")).toBeNull();
    b.message({ ...enablePicks, enabled: false, key: { ...commentKey, key: "xy" } });
    tap("b");
    expect(b.post).toHaveBeenLastCalledWith(pick, "*");
    b.post.mockClear();
    b.message({ type: "recense:clear-selection" });
    expect(doc.querySelector("[data-recense-picked]")).toBeNull();
    expect(b.post.mock.calls.filter(([data]) => data.type === "recense:unpick")).toEqual([]);
    b.message({ ...enablePicks, enabled: false });
    expect(doc.querySelector("[tabindex]")).toBeNull();
    tap("b");
    expect(b.post.mock.calls.filter(([data]) => data.type === "recense:pick")).toEqual([]);
  } finally {
    await b.window.happyDOM.close();
  }
});

test("only uniquely placeable picks and selections leave a repeated table", async () => {
  const html = `<main tabindex="0"><table><tbody><tr>${"<td>seed</td>".repeat(40)}<td>pear</td></tr></tbody></table></main>`;
  const b = bridge(html);
  try {
    const doc = b.window.document;
    const cells = doc.querySelectorAll("td");
    const repeated = cells[18];
    // Both cells say "seed". Only the final one's suffix begins with "pear".
    const unique = cells[39];
    if (!repeated || !unique) throw new Error("Missing table cells");
    const tap = (cell: Element) =>
      cell.dispatchEvent(new b.window.PointerEvent("pointerup", { bubbles: true, pointerType: "touch" }));
    const range = doc.createRange();
    b.message(enablePicks);
    for (const type of ["recense:pick", "recense:anchor"]) {
      b.post.mockClear();
      if (type === "recense:pick") tap(unique);
      else {
        range.selectNodeContents(unique);
        b.select(range);
      }
      const proposal = b.post.mock.calls.find(([message]) => message.type === type)?.[0];
      expect(proposal?.quote).toBe("seed");
      expect(placeHtmlSpan(docText(html), { ...proposal, kind: "html-span", path: "seeds.html" })).toEqual({
        status: "placed",
        location: { kind: "html-span", path: "seeds.html", start: 156, end: 160 },
      });
      b.post.mockClear();
      if (type === "recense:pick") {
        tap(repeated);
        repeated.dispatchEvent(new b.window.MouseEvent("mouseup", { bubbles: true }));
      } else {
        range.selectNodeContents(repeated);
        b.select(range);
        expect(b.window.getSelection()?.toString()).toBe("seed");
      }
      expect(b.post).toHaveBeenCalledExactlyOnceWith({ type: "recense:ambiguous" }, "*");
      expect(doc.querySelector("[data-recense-picked]")).toBeNull();
    }
  } finally {
    await b.window.happyDOM.close();
  }
});

test("a paragraph under a focusable main picks except on a focusable descendant", async () => {
  const b = bridge(
    '<main tabindex="0"><p><b tabindex="0"><i tabindex="-2">control</i></b><span tabindex="-2">text</span></p></main>',
  );
  try {
    const doc = b.window.document;
    b.message(enablePicks);
    const tap = (selector: string) =>
      doc
        .querySelector(selector)
        ?.dispatchEvent(new b.window.PointerEvent("pointerup", { bubbles: true, pointerType: "touch" }));
    b.post.mockClear();
    tap("i");
    expect(b.post).not.toHaveBeenCalled();
    tap("span");
    expect(doc.querySelector("[data-recense-picked]")).toBe(doc.querySelector("p"));
  } finally {
    await b.window.happyDOM.close();
  }
});

function frameKey(
  window: Window,
  key: string,
  modifiers: Pick<KeyboardEventInit, "shiftKey" | "ctrlKey" | "altKey" | "metaKey"> = {},
) {
  const event = new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...modifiers });
  window.document.activeElement?.dispatchEvent(event);
  return event.defaultPrevented;
}

test.each([
  { focusOn: "body", ownsSelection: true },
  { focusOn: "p", ownsSelection: true },
  { focusOn: "div", ownsSelection: true },
  { focusOn: "button", ownsSelection: false },
  { focusOn: "a", ownsSelection: false },
] as const)("C and Escape on a mouse selection with focus on $focusOn", async ({ focusOn, ownsSelection }) => {
  const b = bridge('<div tabindex="-1"><p><a href="#next">Seeds</a> grow</p></div><button>Next</button>');
  try {
    const doc = b.window.document;
    const focus = doc.querySelector(focusOn);
    const paragraph = doc.querySelector("p");
    if (!focus || !paragraph) throw new Error("Missing focus target or passage");
    b.message(enablePicks);
    if (focus !== doc.body) focus.focus();
    const range = doc.createRange();
    range.selectNodeContents(paragraph);
    expect(b.select(range)).toMatchObject({ type: "recense:anchor", quote: "Seeds grow" });
    expect(doc.activeElement).toBe(focus);
    expect(paragraph.hasAttribute("data-recense-picked")).toBe(false);
    b.post.mockClear();
    expect(frameKey(b.window, "c")).toBe(ownsSelection);
    if (ownsSelection) expect(b.post).toHaveBeenLastCalledWith({ type: "recense:comment" }, "*");
    else expect(b.post).not.toHaveBeenCalled();
    b.post.mockClear();
    expect(frameKey(b.window, "Escape")).toBe(false);
    expect(b.window.getSelection()?.isCollapsed).toBe(ownsSelection);
    if (ownsSelection) expect(b.post).toHaveBeenCalledExactlyOnceWith({ type: "recense:deselect" }, "*");
    else expect(b.post).not.toHaveBeenCalled();
  } finally {
    await b.window.happyDOM.close();
  }
});

test.each([
  { widget: "closed shadow textarea", markup: '<div tabindex="0"></div>' },
  {
    widget: "scroll container",
    markup: '<div style="overflow:auto;height:20px"><div style="height:100px">More</div></div>',
  },
  { widget: "popover button", markup: "<div popover><button>Close</button></div>" },
])("a $widget keeps its keys and leaves the paragraph picked", async ({ widget, markup }) => {
  const b = bridge(`<p>Seeds</p><p>Roots</p>${markup}`);
  try {
    const doc = b.window.document;
    const paragraph = doc.querySelector("p");
    const host = doc.querySelector("div");
    if (!paragraph || !host) throw new Error("Missing paragraph or widget");
    b.message(enablePicks);
    paragraph.focus();
    expect(paragraph.hasAttribute("data-recense-picked")).toBe(true);
    b.post.mockClear();
    if (widget === "closed shadow textarea") {
      const root = host.attachShadow({ mode: "closed" });
      const field = doc.createElement("textarea");
      root.append(field);
      field.focus();
      expect(root.activeElement).toBe(field);
      expect(doc.activeElement).toBe(host);
    } else if (widget === "scroll container") {
      expect(host.hasAttribute("tabindex")).toBe(false);
      host.focus();
      expect(doc.activeElement).toBe(host);
    } else {
      const button = doc.querySelector("button");
      if (!button) throw new Error("Missing popover button");
      button.focus();
      expect(doc.activeElement).toBe(button);
    }
    const focus = doc.activeElement;
    // In a closed root, the host is what the document sees for a key event.
    for (const key of ["c", "Escape", "ArrowUp", "ArrowDown"]) expect(frameKey(b.window, key)).toBe(false);
    expect(doc.activeElement).toBe(focus);
    expect(paragraph.hasAttribute("data-recense-picked")).toBe(true);
    expect(b.post).not.toHaveBeenCalled();
    // A pending selection elsewhere in the doc does not give the widget's keys to the bridge.
    b.window.getSelection()?.selectAllChildren(paragraph);
    expect(frameKey(b.window, "c")).toBe(false);
    focus?.dispatchEvent(new b.window.KeyboardEvent("keyup", { key: "c", bubbles: true }));
    expect(frameKey(b.window, "Escape")).toBe(false);
    expect(b.window.getSelection()?.isCollapsed).toBe(false);
    expect(paragraph.hasAttribute("data-recense-picked")).toBe(true);
    expect(b.post).not.toHaveBeenCalled();
  } finally {
    await b.window.happyDOM.close();
  }
});

test.each(["p", "div"] as const)("keys inside an open shadow widget on a %s stay with the control", async (tag) => {
  const b = bridge('<div tabindex="-1"><p>Seeds</p></div><p>Roots</p>');
  try {
    const doc = b.window.document;
    const host = doc.querySelector(tag);
    const paragraph = doc.querySelector("p");
    if (!host || !paragraph) throw new Error("Missing host or passage");
    const root = host.attachShadow({ mode: "open" });
    const button = doc.createElement("button");
    const field = doc.createElement("textarea");
    root.append(doc.createElement("slot"), button, field);
    b.message(enablePicks);
    host.focus();
    if (tag === "p") expect(paragraph.hasAttribute("data-recense-picked")).toBe(true);
    else {
      const range = doc.createRange();
      range.selectNodeContents(paragraph);
      expect(b.select(range)).toMatchObject({ type: "recense:anchor", quote: "Seeds" });
    }
    b.post.mockClear();
    for (const control of [button, field]) {
      control.focus();
      expect(doc.activeElement).toBe(host);
      for (const key of ["c", "Escape", "ArrowDown", "ArrowUp"]) {
        for (const type of ["keydown", "keyup"]) {
          const event = new b.window.KeyboardEvent(type, { key, bubbles: true, composed: true, cancelable: true });
          expect(control.dispatchEvent(event)).toBe(true);
        }
      }
      expect(root.activeElement).toBe(control);
      expect(b.post).not.toHaveBeenCalled();
      if (tag === "p") expect(paragraph.hasAttribute("data-recense-picked")).toBe(true);
      else expect(b.window.getSelection()?.toString()).toBe("Seeds");
    }
  } finally {
    await b.window.happyDOM.close();
  }
});

test("a focused contenteditable keeps C and Escape when it contains the selection", async () => {
  const b = bridge('<div contenteditable="true">Seeds</div>');
  try {
    const field = b.window.document.querySelector("div");
    if (!field) throw new Error("Missing field");
    b.message(enablePicks);
    field.focus();
    expect(b.window.document.activeElement).toBe(field);
    const selection = b.window.getSelection();
    selection?.selectAllChildren(field);
    b.post.mockClear();
    expect(frameKey(b.window, "c")).toBe(false);
    expect(frameKey(b.window, "Escape")).toBe(false);
    expect(selection?.toString()).toBe("Seeds");
    expect(b.post).not.toHaveBeenCalled();
  } finally {
    await b.window.happyDOM.close();
  }
});

test("a scrolling pre keeps its arrows while another paragraph is the Tab stop", async () => {
  const b = bridge('<p>Seeds</p><pre style="height:16px;overflow:auto">Roots\nLeaves\nStems</pre><p>Flowers</p>');
  try {
    const doc = b.window.document;
    const stop = doc.querySelector("p");
    const pre = doc.querySelector("pre");
    if (!stop || !pre) throw new Error("Missing stop or scrolling pre");
    b.message(enablePicks);
    stop.focus();
    expect(frameKey(b.window, "ArrowDown")).toBe(true);
    expect(doc.activeElement).toBe(pre);
    expect(frameKey(b.window, "ArrowUp")).toBe(true);
    expect(pre.hasAttribute("tabindex")).toBe(false);
    b.post.mockClear();
    pre.focus();
    expect(doc.activeElement).toBe(pre);
    for (const key of ["ArrowDown", "ArrowUp"]) expect(frameKey(b.window, key)).toBe(false);
    expect(doc.activeElement).toBe(pre);
    expect(doc.querySelector('[tabindex="0"]')).toBe(stop);
    expect(b.post).not.toHaveBeenCalled();
  } finally {
    await b.window.happyDOM.close();
  }
});

test("Tab and ArrowDown pick paragraphs inside a form and a dialog", async () => {
  const b = bridge('<form><p>Seeds</p></form><section role="dialog"><p>Roots</p><button>Close</button></section>');
  try {
    const doc = b.window.document;
    const [seeds, roots] = doc.querySelectorAll("p");
    if (!seeds || !roots) throw new Error("Missing paragraphs");
    b.message(enablePicks);
    expect(seeds.tabIndex).toBe(0);
    seeds.focus();
    expect(b.post.mock.lastCall?.[0]).toMatchObject({ type: "recense:pick", quote: "Seeds" });
    seeds.dispatchEvent(new b.window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    expect(doc.activeElement).toBe(roots);
    expect(b.post.mock.lastCall?.[0]).toMatchObject({ type: "recense:pick", quote: "Roots" });
    b.post.mockClear();
    doc.querySelector("button")?.focus();
    expect(roots.hasAttribute("data-recense-picked")).toBe(true);
    expect(b.post).not.toHaveBeenCalled();
  } finally {
    await b.window.happyDOM.close();
  }
});

test.each(['section role="dialog"', "dialog open", 'dialog open closedby="any"'])(
  "Escape clears the focused pick inside <%s> and preserves browser dismissal",
  async (layer) => {
    const b = bridge(`<${layer}><p>Seeds</p></${layer.split(" ")[0]}>`);
    try {
      const paragraph = b.window.document.querySelector("p");
      if (!paragraph) throw new Error("Missing paragraph");
      b.message(enablePicks);
      paragraph.focus();
      expect(paragraph.hasAttribute("data-recense-picked")).toBe(true);
      b.post.mockClear();
      expect(frameKey(b.window, "Escape")).toBe(false);
      expect(paragraph.hasAttribute("data-recense-picked")).toBe(false);
      expect(b.post).toHaveBeenCalledExactlyOnceWith({ type: "recense:unpick" }, "*");
    } finally {
      await b.window.happyDOM.close();
    }
  },
);

test("enabling paragraph picks sets a Tab stop without observing candidate sizes", async () => {
  const b = bridge("<p>Seeds</p><p>Roots</p>");
  try {
    const observe = vi.spyOn(b.window.ResizeObserver.prototype, "observe");
    b.message(enablePicks);
    const [seeds, roots] = b.window.document.querySelectorAll("p");
    if (!seeds || !roots) throw new Error("Missing paragraphs");
    expect(seeds.tabIndex).toBe(0);
    seeds.hidden = true;
    b.window.dispatchEvent(new b.window.Event("resize"));
    expect(roots.tabIndex).toBe(0);
    expect(observe).not.toHaveBeenCalled();
  } finally {
    await b.window.happyDOM.close();
  }
});

test.each([false, true])("Tab (shift=%s) moves the stop after a checkbox visibility transition", async (shiftKey) => {
  const b = bridge(
    '<style>input:checked + p { visibility:hidden; transition:visibility .4s }</style><input type="checkbox"><p>Seeds</p><p>Roots</p>',
  );
  try {
    const doc = b.window.document;
    const checkbox = doc.querySelector("input");
    const [seeds, roots] = doc.querySelectorAll("p");
    if (!checkbox || !seeds || !roots) throw new Error("Missing checkbox or paragraphs");
    b.message(enablePicks);
    checkbox.focus();
    checkbox.checked = true;
    checkbox.dispatchEvent(new b.window.Event("change", { bubbles: true }));
    seeds.dispatchEvent(new b.window.Event("transitionend", { bubbles: true }));
    await new Promise((resolve) => b.window.requestAnimationFrame(resolve));
    expect(b.window.getComputedStyle(seeds).visibility).toBe("hidden");
    for (const modifier of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }])
      expect(frameKey(b.window, "Tab", modifier)).toBe(false);
    expect(seeds.tabIndex).toBe(0);
    expect(frameKey(b.window, "Tab", { shiftKey })).toBe(false);
    expect([...doc.querySelectorAll('[tabindex="0"]')]).toEqual([roots]);
    expect(doc.activeElement).toBe(checkbox);
  } finally {
    await b.window.happyDOM.close();
  }
});

test("CSS animating the Tab stop only resyncs on Tab, window focus, toggle or resize", async () => {
  const frame = vi.fn();
  const observer = vi.fn();
  const b = bridge(
    '<style>@keyframes hide {to {visibility:hidden}} [tabindex="0"] {visibility:hidden;animation:hide 1ms forwards}</style><p>Seeds</p><p>Roots</p>',
    true,
    (window) => {
      Object.defineProperty(window, "requestAnimationFrame", { value: frame });
      Object.defineProperty(window, "ResizeObserver", { value: observer });
    },
  );
  try {
    const doc = b.window.document;
    const [seeds, roots] = doc.querySelectorAll("p");
    if (!seeds || !roots) throw new Error("Missing paragraphs");
    b.message(enablePicks);
    expect(seeds.tabIndex).toBe(0);
    for (const type of [
      "click",
      "input",
      "change",
      "transitionend",
      "transitioncancel",
      "animationend",
      "animationcancel",
    ])
      seeds.dispatchEvent(new b.window.Event(type, { bubbles: true }));
    b.window.dispatchEvent(new b.window.Event("hashchange"));
    expect(seeds.tabIndex).toBe(0);
    expect(frameKey(b.window, "Tab")).toBe(false);
    expect(roots.tabIndex).toBe(0);
    b.window.dispatchEvent(new b.window.Event("focus"));
    expect(seeds.tabIndex).toBe(0);
    seeds.dispatchEvent(new b.window.Event("toggle"));
    expect(roots.tabIndex).toBe(0);
    b.window.dispatchEvent(new b.window.Event("resize"));
    expect(seeds.tabIndex).toBe(0);
    expect(frame).not.toHaveBeenCalled();
    expect(observer).not.toHaveBeenCalled();
  } finally {
    await b.window.happyDOM.close();
  }
});

test("mouse release in the frame clears a keyboard pick and lets a mouse selection replace it", async () => {
  const b = bridge("<p>Seeds</p><h2>Next</h2>");
  try {
    const doc = b.window.document;
    const paragraph = doc.querySelector("p");
    const heading = doc.querySelector("h2");
    if (!paragraph || !heading) throw new Error("Missing paragraph or heading");
    b.message(enablePicks);
    for (const select of [false, true]) {
      paragraph.focus();
      expect(paragraph.hasAttribute("data-recense-picked")).toBe(true);
      if (select) b.window.getSelection()?.selectAllChildren(heading);
      b.post.mockClear();
      heading.dispatchEvent(new b.window.PointerEvent("pointerup", { bubbles: true, pointerType: "mouse" }));
      expect(paragraph.hasAttribute("data-recense-picked")).toBe(false);
      expect(b.post).toHaveBeenCalledExactlyOnceWith({ type: "recense:unpick" }, "*");
      heading.dispatchEvent(new b.window.MouseEvent("mouseup", { bubbles: true }));
      expect(b.post.mock.lastCall?.[0].type).toBe(select ? "recense:anchor" : "recense:deselect");
      paragraph.blur();
    }
  } finally {
    await b.window.happyDOM.close();
  }
});

test("paragraph focus roves, and only the configured key comments on a real pick or selection", async () => {
  const b = bridge(
    '<body><h2 data-recense-picked tabindex="0">Title</h2><p>First</p><p tabindex="3">Next <input></p><p> </p>',
  );
  const doc = b.window.document;
  const [first, next] = doc.querySelectorAll("p");
  if (!first || !next) throw new Error("Missing paragraphs");
  const press = (
    key: string,
    options: Pick<KeyboardEventInit, "ctrlKey" | "shiftKey" | "metaKey" | "isComposing" | "altKey" | "code"> = {},
    target = doc.activeElement ?? doc.body,
  ) => {
    const event = new b.window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const scroll = vi.spyOn(b.window.Element.prototype, "scrollIntoView");
  const checked = (picked: typeof first) => {
    expect(doc.querySelector("[data-recense-picked]")).toBe(picked);
    expect([...doc.querySelectorAll("p[tabindex]")]).toEqual([picked]);
    expect(picked.tabIndex).toBe(0);
    expect(doc.activeElement).toBe(picked);
  };
  try {
    b.message(enablePicks);
    expect(doc.querySelector("[data-recense-picked]")).toBeNull();
    expect(press("c")).toBe(false);
    expect(next.hasAttribute("tabindex")).toBe(false);
    first.dispatchEvent(new b.window.PointerEvent("pointerdown", { pointerType: "mouse", bubbles: true }));
    first.focus();
    first.dispatchEvent(new b.window.PointerEvent("pointerup", { pointerType: "mouse", bubbles: true }));
    expect(doc.querySelector("[data-recense-picked]")).toBeNull();
    first.blur();
    first.focus();
    checked(first);
    expect(press("ArrowDown")).toBe(true);
    checked(next);
    expect(scroll).toHaveBeenCalledWith({ block: "nearest", behavior: "instant" });
    expect(press("ArrowUp")).toBe(true);
    checked(first);
    for (const options of [{ ctrlKey: true }, { metaKey: true }, { metaKey: true, ctrlKey: true }])
      expect(press("c", options)).toBe(false);
    b.message({ ...enablePicks, key: { ...commentKey, key: "r", mod: true } });
    b.post.mockClear();
    for (const options of [
      {},
      { metaKey: true, ctrlKey: true },
      { ctrlKey: true, shiftKey: true },
      { ctrlKey: true, isComposing: true },
    ])
      expect(press("r", options)).toBe(false);
    expect(press("r", { ctrlKey: true }, doc.querySelector("input") ?? doc.body)).toBe(false);
    expect(press("c")).toBe(false);
    expect(b.post).not.toHaveBeenCalled();
    expect(press("r", { ctrlKey: true })).toBe(true);
    expect(b.post).toHaveBeenCalledExactlyOnceWith({ type: "recense:comment" }, "*");
    b.post.mockClear();
    expect(press("r", { metaKey: true })).toBe(true);
    expect(b.post).toHaveBeenCalledExactlyOnceWith({ type: "recense:comment" }, "*");
    b.message({ ...enablePicks, key: null });
    expect(press("r", { ctrlKey: true })).toBe(false);
    b.message({ ...enablePicks, key: { ...commentKey, key: "2", mod: true } });
    expect(press("é", { metaKey: true, code: "Digit2" })).toBe(true);
    expect(press("2", { ctrlKey: true, code: "Numpad2" })).toBe(false);
    const altGraph = vi.spyOn(b.window.KeyboardEvent.prototype, "getModifierState").mockReturnValue(true);
    expect(press("é", { ctrlKey: true, code: "Digit2" })).toBe(false);
    altGraph.mockRestore();
    b.message({ ...enablePicks, key: { ...commentKey, key: "2", altKey: true } });
    expect(press("™", { altKey: true, code: "Digit2" })).toBe(true);
    expect(press("2", { altKey: true, code: "Numpad2" })).toBe(false);
    b.message({ ...enablePicks, key: { ...commentKey, key: "?", shiftKey: null } });
    expect(press("?", { shiftKey: true })).toBe(true);
    expect(press("?", { metaKey: true })).toBe(false);
    b.message({ ...enablePicks, key: { ...commentKey, key: "r", mod: true } });
    expect(press("Escape")).toBe(false);
    expect(doc.activeElement).toBe(first);
    expect(doc.querySelector("[data-recense-picked]")).toBeNull();
    expect(press("r", { ctrlKey: true })).toBe(false);
    expect(press("ArrowDown")).toBe(true);
    const range = doc.createRange();
    range.selectNodeContents(first);
    const selection = b.window.getSelection();
    selection?.addRange(range);
    b.post.mockClear();
    expect(press("r", { ctrlKey: true })).toBe(true);
    expect(b.post.mock.calls.map(([message]) => message.type)).toEqual([
      "recense:unpick",
      "recense:anchor",
      "recense:comment",
    ]);
    expect(doc.querySelector("[data-recense-picked]")).toBeNull();
    expect(press("Escape")).toBe(false);
    expect(selection?.isCollapsed).toBe(true);
    b.message({ ...enablePicks, enabled: false });
    expect(first.hasAttribute("tabindex")).toBe(false);
    expect(next.tabIndex).toBe(3);
    b.message(enablePicks);
    expect(next.tabIndex).toBe(0);
    expect(doc.adoptedStyleSheets).toHaveLength(1);
    expect(b.replaceSync).toHaveBeenCalledWith(expect.stringContaining("currentColor 5%, transparent)!important"));
    expect(b.replaceSync).toHaveBeenCalledWith(expect.stringContaining("outline:2px solid currentColor!important"));
  } finally {
    await b.window.happyDOM.close();
  }
});

test("taps on controls, glossary terms, issue links and shadow content keep their own actions", async () => {
  const b = bridge(
    '<body><p>Seed #12 <button>press</button><input><i role="link">link</i><span id="host"></span></p>' +
      "<details open><summary>Open</summary></details><h2>Glossary</h2><dl><dt>Seed</dt><dd>A plant embryo</dd></dl>",
  );
  const doc = b.window.document;
  try {
    b.message(enablePicks);
    b.message({ type: "recense:repo", url: "https://github.com/o/r" });
    const shadow = doc.querySelector("#host")?.attachShadow({ mode: "open" });
    const inside = doc.createElement("p");
    inside.textContent = "Inside";
    shadow?.append(inside);
    b.post.mockClear();
    for (const target of [
      doc.querySelector("button"),
      doc.querySelector("input"),
      doc.querySelector("i"),
      doc.querySelector("summary"),
      doc.querySelector("p a"),
      doc.querySelector("p [aria-expanded]"),
      inside,
    ]) {
      if (!target) throw new Error("Missing interactive target");
      const event = new b.window.PointerEvent("pointerup", {
        bubbles: true,
        composed: true,
        cancelable: true,
        pointerType: "touch",
      });
      target.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    }
    expect(b.post).not.toHaveBeenCalled();
    expect(doc.querySelector("[data-recense-picked]")).toBeNull();
  } finally {
    await b.window.happyDOM.close();
  }
});

test("a clipped paragraph keeps surrogate pairs with the suffix and ignores shadowed DOM methods", async () => {
  const lead = "x".repeat(1999);
  const b = bridge(`<body><form id="querySelectorAll" name="getSelection"></form>Before <p>${lead}🍐tail</p> After`);
  const doc = b.window.document;
  const p = doc.querySelector("p");
  if (!p) throw new Error("Missing paragraph");
  const clobbered = vi.fn();
  try {
    // happy-dom implements native visibility checks by calling the instance getAttribute.
    vi.spyOn(b.window.Element.prototype, "checkVisibility").mockReturnValue(true);
    for (const method of ["closest", "setAttribute", "matches", "getAttribute"])
      Object.defineProperty(p, method, { configurable: true, value: clobbered });
    Object.defineProperty(doc, "getSelection", { configurable: true, value: clobbered });
    b.message(enablePicks);
    p.dispatchEvent(new b.window.PointerEvent("pointerup", { pointerType: "touch", bubbles: true }));
    expect(b.post).toHaveBeenCalledWith(
      { type: "recense:pick", quote: lead, prefix: "Before ", suffix: "🍐tail After" },
      "*",
    );
    expect(clobbered).not.toHaveBeenCalled();
  } finally {
    await b.window.happyDOM.close();
  }
});

test("a passage jump centres the quote deep inside a tall pre and clears its own highlight", async () => {
  const scroll = vi.fn();
  const b = bridge("<body><pre>dry seeds grow</pre><p>seeds</p></body>", true, (window) => {
    vi.spyOn(window.Element.prototype, "scrollTo").mockImplementation(scroll);
    const metrics = window.Element.prototype as typeof window.HTMLElement.prototype;
    vi.spyOn(metrics, "clientWidth", "get").mockReturnValue(400);
    vi.spyOn(metrics, "clientHeight", "get").mockReturnValue(600);
    vi.spyOn(window.Element.prototype, "scrollHeight", "get").mockReturnValue(10000);
    vi.spyOn(window.Element.prototype, "scrollTop", "get").mockReturnValue(250);
    vi.spyOn(window.Element.prototype, "getBoundingClientRect").mockReturnValue(new window.DOMRect(0, -250, 400, 9000));
    vi.spyOn(window.Range.prototype, "getClientRects").mockImplementation(function (this: Range) {
      expect(this.toString()).toBe("seeds");
      return [new window.DOMRect(180, 3300, 40, 20)] as unknown as ReturnType<
        typeof window.Range.prototype.getClientRects
      >;
    });
  });
  const clobbered = vi.fn();
  Object.defineProperty(b.window.document.documentElement, "scrollTo", { value: clobbered });
  Object.defineProperties(b.highlights, { set: { value: clobbered }, delete: { value: clobbered } });
  const anchor = { quote: "seeds", prefix: "dry ", suffix: " grow" };
  const jump = { type: "recense:jump", ...passageFingerprint(anchor.prefix, anchor.quote, anchor.suffix) };
  try {
    b.message({ type: "recense:highlight", anchors: [{ ...anchor, threadId }] });
    b.message(jump);
    expect(b.highlights.get("recense-jump").range.toString()).toBe("seeds");
    expect(scroll).toHaveBeenCalledWith({ left: 0, top: 3260, behavior: "instant" });
    expect(scroll.mock.instances[0]).toBe(b.window.document.scrollingElement ?? b.window.document.documentElement);
    expect(b.post).toHaveBeenCalledWith({ type: "recense:jumped", found: true }, "*");
    b.message({ type: "recense:jump-clear" });
    expect(b.highlights.has("recense-jump")).toBe(false);
    expect(b.highlights.has("recense-quotes")).toBe(true);
    for (const quote of ["seeds", "absent"]) {
      b.message(jump);
      b.post.mockClear();
      b.message({ type: "recense:jump", ...passageFingerprint("", quote, "") });
      expect(b.post).toHaveBeenCalledWith({ type: "recense:jumped", found: false }, "*");
      expect(b.highlights.has("recense-jump")).toBe(false);
    }
    expect(clobbered).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
    await b.window.happyDOM.close();
  }
});

test("a passage jump opens enclosing details before measuring the range and answering", async () => {
  const b = bridge("<details><details><p>seeds</p></details></details>", true, (window) => {
    vi.spyOn(window.Range.prototype, "getClientRects").mockImplementation(() => {
      expect(window.document.querySelectorAll("details[open]")).toHaveLength(2);
      return [new window.DOMRect(0, 60, 40, 20)] as unknown as ReturnType<typeof window.Range.prototype.getClientRects>;
    });
  });
  try {
    expect(b.window.document.querySelector("details[open]")).toBeNull();
    b.message({ type: "recense:jump", ...passageFingerprint("", "seeds", "") });
    expect(b.window.document.querySelectorAll("details[open]")).toHaveLength(2);
    expect(b.post).toHaveBeenCalledWith({ type: "recense:jumped", found: true }, "*");
  } finally {
    vi.restoreAllMocks();
    await b.window.happyDOM.close();
  }
});

test.each([
  {
    name: "a passage across exclusive accordion items opens the start's details last",
    html: '<details id="a" name="garden">Plant </details><details id="b" name="garden">seeds</details>',
    opens: ["b", "a"],
    visibleBodies: ["a"],
  },
  {
    name: "a passage starting in a closed summary leaves its accordion item open",
    html:
      '<details id="a" name="garden"><i></i><summary><span>Plant </span></summary></details>' +
      '<details id="b" name="garden" open>seeds</details>',
    opens: ["b", "a"],
    visibleBodies: ["a"],
  },
  {
    name: "a passage from a second summary to another item's summary opens the starting item last",
    html:
      '<details id="a" name="garden"><summary></summary><summary>Plant </summary></details>' +
      '<details id="b" name="garden"><summary>seeds</summary></details>',
    opens: ["b", "a"],
    visibleBodies: ["a"],
  },
  {
    name: "a passage starting in a nested summary opens its accordion item and the enclosing details",
    html:
      '<details id="outer"><details id="a" name="garden"><summary>Plant </summary></details></details>' +
      '<details id="b" name="garden" open>seeds</details>',
    opens: ["b", "a", "outer"],
    visibleBodies: ["outer", "a"],
  },
  {
    name: "a passage from a summary into its closed body opens the details",
    html: '<details id="a"><summary>Plant </summary>seeds</details>',
    opens: ["a", "a"],
    visibleBodies: ["a"],
  },
  {
    name: "a passage from a summary through its closed body to a later paragraph opens the details",
    html: '<details id="a"><summary>Plant </summary>seeds </details><p>outside</p>',
    quote: "Plant seeds outside",
    opens: ["a"],
    visibleBodies: ["a"],
  },
])("$name", async ({ html, quote = "Plant seeds", opens, visibleBodies }) => {
  const b = bridge(html);
  try {
    const doc = b.window.document;
    const items = doc.querySelectorAll("details[name=garden]");
    // happy-dom toggles each item independently. A browser closes the other named items.
    for (const item of items) {
      item.addEventListener("toggle", () => {
        if (item.hasAttribute("open")) {
          for (const peer of items) if (peer !== item) peer.removeAttribute("open");
        }
      });
    }
    const set = vi.spyOn(b.window.Element.prototype, "setAttribute");
    b.message({ type: "recense:jump", ...passageFingerprint("", quote, "") });
    const opened = set.mock.instances.filter((_, i) => set.mock.calls[i]?.[0] === "open");
    expect(opened).toEqual(opens.map((id) => doc.getElementById(id)));
    expect(Array.from(doc.querySelectorAll("details[open]"), (item) => item.id)).toEqual(visibleBodies);
    expect(b.post).toHaveBeenCalledWith({ type: "recense:jumped", found: true }, "*");
  } finally {
    vi.restoreAllMocks();
    await b.window.happyDOM.close();
  }
});

test("a heading goto opens the closed details containing its summary", async () => {
  const b = bridge("<details><summary><h2>Plant seeds</h2></summary></details>");
  try {
    b.message({ type: "recense:goto", heading: 0, label: "Plant seeds" });
    expect(b.window.document.querySelector("details[open]")).toBeTruthy();
  } finally {
    await b.window.happyDOM.close();
  }
});

test("an RTL passage jump scrolls left within the viewport excluding classic scrollbars", async () => {
  const scroll = vi.fn();
  const b = bridge('<html dir="rtl"><body><p>seeds</p></body></html>', true, (window) => {
    const proto = window.Element.prototype;
    const metrics = proto as typeof window.HTMLElement.prototype;
    vi.spyOn(proto, "scrollTo").mockImplementation(scroll);
    vi.spyOn(proto, "scrollLeft", "get").mockReturnValue(-120);
    vi.spyOn(proto, "scrollWidth", "get").mockReturnValue(4000);
    vi.spyOn(metrics, "clientWidth", "get").mockReturnValue(window.innerWidth - 16);
    vi.spyOn(metrics, "clientHeight", "get").mockReturnValue(window.innerHeight - 16);
    vi.spyOn(window.Range.prototype, "getClientRects").mockImplementation(
      () =>
        [new window.DOMRect(-100, 800, 40, 20)] as unknown as ReturnType<typeof window.Range.prototype.getClientRects>,
    );
  });
  try {
    b.message({ type: "recense:jump", ...passageFingerprint("", "seeds", "") });
    expect(scroll.mock.instances).toEqual([b.window.document.scrollingElement ?? b.window.document.documentElement]);
    expect(scroll).toHaveBeenCalledWith({
      left: -200 - (b.window.innerWidth - 16) / 2,
      top: 810 - (b.window.innerHeight - 16) / 2,
      behavior: "instant",
    });
  } finally {
    vi.restoreAllMocks();
    await b.window.happyDOM.close();
  }
});

test("a passage jump centres both axes in an inner scroller and then in the document", async () => {
  const scroll = vi.fn();
  const b = bridge('<div style="overflow-x:auto;overflow-y:scroll"><pre>seeds</pre></div>', true, (window) => {
    const inner = window.document.querySelector("div");
    const proto = window.Element.prototype;
    vi.spyOn(proto, "scrollTo").mockImplementation(scroll);
    vi.spyOn(proto, "scrollTop", "get").mockReturnValue(0);
    vi.spyOn(proto, "scrollHeight", "get").mockImplementation(function (this: Element) {
      return this === inner ? 1000 : 5000;
    });
    vi.spyOn(proto, "scrollWidth", "get").mockImplementation(function (this: Element) {
      return this === inner ? 800 : 5000;
    });
    vi.spyOn(proto as typeof window.HTMLElement.prototype, "clientWidth", "get").mockReturnValue(200);
    vi.spyOn(proto as typeof window.HTMLElement.prototype, "clientHeight", "get").mockReturnValue(100);
    vi.spyOn(proto, "getBoundingClientRect").mockReturnValue(new window.DOMRect(2030, 1200, 200, 100));
    vi.spyOn(window.Range.prototype, "getClientRects").mockImplementation(() => {
      const rect = scroll.mock.calls.length
        ? new window.DOMRect(2120, 1240, 20, 20)
        : new window.DOMRect(2420, 1600, 20, 20);
      return [rect] as unknown as ReturnType<typeof window.Range.prototype.getClientRects>;
    });
  });
  try {
    b.message({ type: "recense:jump", ...passageFingerprint("", "seeds", "") });
    expect(scroll.mock.instances).toEqual([
      b.window.document.querySelector("div"),
      b.window.document.scrollingElement ?? b.window.document.documentElement,
    ]);
    expect(scroll.mock.calls).toEqual([
      [{ behavior: "instant", left: 300, top: 360 }],
      [{ behavior: "instant", left: 2030, top: 1200 }],
    ]);
    expect(b.post).toHaveBeenCalledWith({ type: "recense:jumped", found: true }, "*");
  } finally {
    vi.restoreAllMocks();
    await b.window.happyDOM.close();
  }
});

test("the passage jump sheet uses the dark pair only under a dark root", async () => {
  const b = bridge("<p>seeds</p>");
  try {
    b.message({ type: "recense:jump", ...passageFingerprint("", "seeds", "") });
    expect(b.replaceSync.mock.calls.map(([css]) => css.replace(/\s+/g, " ").trim())).toEqual([
      "@layer recense { ::highlight(recense-jump) { background-color: #cbd5e1; color: #17212d; } " +
        ':root[data-theme="dark"] ::highlight(recense-jump) { background-color: #475569; color: #f8fafc; } }',
    ]);
  } finally {
    await b.window.happyDOM.close();
  }
});

test("invalid passage anchors and foreign jump requests receive no answer", async () => {
  const b = bridge("<body><p>seeds</p></body>");
  const jump = { type: "recense:jump", ...passageFingerprint("", "seeds", "") };
  try {
    b.post.mockClear();
    for (const change of [
      { quoteLength: 0 },
      { quoteLength: 2001 },
      { quoteLength: "2" },
      { prefixLength: -1 },
      { prefixLength: 0.1 },
      { suffixLength: 33 },
      { hash: "ABCDEF0123456789" },
      { hash: "a".repeat(17) },
      { tag: "A".repeat(32) },
      { tag: "a".repeat(31) },
      { tag: 42 },
      { quote: "seeds" },
    ])
      b.message({ ...jump, ...change });
    b.message({ type: "recense:jump", quote: "seeds", prefix: "" });
    b.message(jump, null);
    expect(b.post.mock.calls.filter(([data]) => data.type === "recense:jumped")).toHaveLength(0);
    expect(b.highlights.size).toBe(0);
  } finally {
    await b.window.happyDOM.close();
  }
});

test("plain clicks open the shortest highlighted passage, including in a read-only frame", async () => {
  const b = bridge("<p>dry seeds grow</p>", true, (window) => {
    vi.spyOn(window.Range.prototype, "getClientRects").mockImplementation(
      () => [new window.DOMRect(10, 20, 50, 20)] as unknown as ReturnType<typeof window.Range.prototype.getClientRects>,
    );
  });
  const doc = b.window.document;
  const paragraph = doc.querySelector("p");
  if (!paragraph) throw new Error("Missing paragraph");
  const point = { bubbles: true, cancelable: true, clientX: 30, clientY: 23 };
  const click = (change = {}) => paragraph.dispatchEvent(new b.window.MouseEvent("click", { ...point, ...change }));
  const clicks = () =>
    b.post.mock.calls.filter(([data]) => data.type === "recense:thread-click").map(([data]) => data.threadId);
  const shortId = "00000000-0000-4000-8000-000000000002";
  const longId = "00000000-0000-4000-8000-000000000003";
  const show = { type: "recense:show-thread", threadId: shortId, reveal: false };
  try {
    b.message({
      type: "recense:highlight",
      anchors: [
        { threadId: longId, quote: "dry seeds grow", prefix: "", suffix: "" },
        { threadId: shortId, quote: "seeds", prefix: "", suffix: "" },
      ],
    });
    click({ clientX: 2 });
    click({ ctrlKey: true });
    click({ button: 1 });
    expect(clicks()).toEqual([]);
    click();
    expect(clicks()).toEqual([shortId]);
    b.message(show);
    const selection = doc.createRange();
    selection.selectNodeContents(paragraph);
    doc.getSelection()?.addRange(selection);
    click();
    expect(clicks()).toEqual([shortId]);
    doc.getSelection()?.removeAllRanges();
    click({ clientY: 70 });
    expect(clicks()).toEqual([shortId, null]);
    b.message({ ...show, threadId: null });
    click({ clientY: 70 });
    expect(clicks()).toEqual([shortId, null]);
    b.message(enablePicks);
    paragraph.dispatchEvent(new b.window.PointerEvent("pointerup", { ...point, pointerType: "touch" }));
    expect(b.post.mock.calls.some(([data]) => data.type === "recense:pick")).toBe(false);
    click();
    expect(clicks().at(-1)).toBe(shortId);
  } finally {
    vi.restoreAllMocks();
    await b.window.happyDOM.close();
  }
});

test("a click on a contenteditable=false quote opens its thread only outside an editing host", async () => {
  const b = bridge('<p contenteditable><span contenteditable="false">seeds</span></p>');
  try {
    const span = b.window.document.querySelector("span");
    const host = span?.parentElement;
    if (!span || !host) throw new Error("Missing quoted span");
    vi.spyOn(b.window.Range.prototype, "getClientRects").mockReturnValue([
      new b.window.DOMRect(0, 0, 50, 20),
    ] as unknown as ReturnType<typeof b.window.Range.prototype.getClientRects>);
    b.message({ type: "recense:highlight", anchors: [{ threadId, quote: "seeds", prefix: "", suffix: "" }] });
    const click = () => span.dispatchEvent(new b.window.MouseEvent("click", { bubbles: true, clientX: 5, clientY: 5 }));
    const threadClick = { type: "recense:thread-click", threadId };
    click();
    expect(b.post).not.toHaveBeenCalledWith(threadClick, "*");
    host.removeAttribute("contenteditable");
    click();
    expect(b.post).toHaveBeenCalledWith(threadClick, "*");
  } finally {
    vi.restoreAllMocks();
    await b.window.happyDOM.close();
  }
});

test("an unpainted quote leaves plain clicks and paragraph taps available", async () => {
  const b = bridge("<p>dry seeds grow</p>", false);
  try {
    const paragraph = b.window.document.querySelector("p");
    if (!paragraph) throw new Error("Missing paragraph");
    vi.spyOn(b.window.Range.prototype, "getClientRects").mockReturnValue([
      new b.window.DOMRect(0, 0, 50, 20),
    ] as unknown as ReturnType<typeof b.window.Range.prototype.getClientRects>);
    b.message(enablePicks);
    b.message({ type: "recense:highlight", anchors: [{ threadId, quote: "seeds", prefix: "", suffix: "" }] });
    b.post.mockClear();
    const point = { bubbles: true, clientX: 5, clientY: 5 };
    paragraph.dispatchEvent(new b.window.MouseEvent("click", point));
    expect.soft(b.post).not.toHaveBeenCalledWith({ type: "recense:thread-click", threadId }, "*");
    paragraph.dispatchEvent(new b.window.PointerEvent("pointerup", { ...point, pointerType: "touch" }));
    expect(b.post).toHaveBeenCalledWith({ type: "recense:pick", quote: "dry seeds grow", prefix: "", suffix: "" }, "*");
  } finally {
    vi.restoreAllMocks();
    await b.window.happyDOM.close();
  }
});

test("a named anchor opens its highlight while an overlapping element and a link keep the click", async () => {
  const b = bridge('<p><a name="x">seeds</a> <a href="https://example.com">roots</a></p><aside>overlay</aside>');
  const doc = b.window.document;
  vi.spyOn(b.window.Range.prototype, "getClientRects").mockReturnValue([
    new b.window.DOMRect(0, 0, 100, 30),
  ] as unknown as ReturnType<typeof b.window.Range.prototype.getClientRects>);
  // Suppress external navigation after the bridge's document listeners have seen the click.
  b.window.addEventListener("click", (event) => event.preventDefault());
  try {
    b.message({
      type: "recense:highlight",
      anchors: [{ threadId, quote: "seeds roots", prefix: "", suffix: "" }],
    });
    const click = (selector: string) => {
      const target = doc.querySelector(selector);
      if (!target) throw new Error(`Missing ${selector}`);
      target.dispatchEvent(
        new b.window.MouseEvent("click", { bubbles: true, cancelable: true, clientX: 5, clientY: 10 }),
      );
    };
    click("aside");
    click("a[href]");
    expect(b.post.mock.calls.filter(([data]) => data.type === "recense:thread-click")).toEqual([]);
    click("a[name]");
    expect(b.post).toHaveBeenLastCalledWith({ type: "recense:thread-click", threadId }, "*");
  } finally {
    vi.restoreAllMocks();
    await b.window.happyDOM.close();
  }
});

test.each([
  { method: "caretPositionFromPoint", html: "<pre><code>dry seeds grow</code></pre>" },
  { method: "caretRangeFromPoint", html: "<p>Plant <em><code>dry seeds grow</code></em> here.</p>" },
])("$method must put the click inside the quote in the clicked element's own text", async ({ method, html }) => {
  const b = bridge(html);
  const doc = b.window.document;
  const code = doc.querySelector("code");
  const text = code?.firstChild;
  if (!code || !text) throw new Error("Missing passage");
  let offset = 2;
  class Caret {
    get offsetNode() {
      return text;
    }
    get offset() {
      return offset;
    }
  }
  Object.defineProperty(b.window, "CaretPosition", { value: Caret, configurable: true });
  Object.defineProperty(b.window.Document.prototype, method, {
    configurable: true,
    value: () => {
      if (method === "caretPositionFromPoint") return new Caret();
      const range = doc.createRange();
      range.setStart(text, offset);
      range.collapse(true);
      return range;
    },
  });
  vi.spyOn(b.window.Range.prototype, "getClientRects").mockReturnValue([
    new b.window.DOMRect(0, 0, 100, 30),
  ] as unknown as ReturnType<typeof b.window.Range.prototype.getClientRects>);
  const click = (target: Element) =>
    target.dispatchEvent(new b.window.MouseEvent("click", { bubbles: true, clientX: 5, clientY: 10 }));
  try {
    b.message({ type: "recense:highlight", anchors: [{ threadId, quote: "seeds", prefix: "", suffix: "" }] });
    click(code);
    expect(b.post.mock.calls.some(([data]) => data.type === "recense:thread-click")).toBe(false);
    offset = 6;
    // An unclipped range box can extend into empty space where the body receives the click.
    click(doc.body);
    expect(b.post.mock.calls.some(([data]) => data.type === "recense:thread-click")).toBe(false);
    click(code);
    expect(b.post).toHaveBeenLastCalledWith({ type: "recense:thread-click", threadId }, "*");
  } finally {
    Reflect.deleteProperty(b.window.Document.prototype, method);
    vi.restoreAllMocks();
    await b.window.happyDOM.close();
  }
});

test("links, images and glossary terms within a highlighted passage keep their click actions", async () => {
  const b = bridge(
    '<body><p>dry <a href="other.html">seeds</a> <img src="plot.png"> grow.</p>' +
      "<h2>Glossary</h2><dl><dt>dry</dt><dd>Without water.</dd></dl></body>",
    true,
    (window) => {
      vi.spyOn(window.Element.prototype, "checkVisibility").mockReturnValue(true);
      vi.spyOn(window.HTMLImageElement.prototype, "currentSrc", "get").mockReturnValue("plot.png");
      vi.spyOn(window.HTMLImageElement.prototype, "complete", "get").mockReturnValue(false);
      vi.spyOn(window.Range.prototype, "getClientRects").mockImplementation(
        () =>
          [new window.DOMRect(0, 0, 100, 30)] as unknown as ReturnType<typeof window.Range.prototype.getClientRects>,
      );
    },
  );
  try {
    b.message({
      type: "recense:highlight",
      anchors: [{ threadId, quote: "dry seeds grow.", prefix: "", suffix: "" }],
    });
    expect(b.highlights.get("recense-quotes").range.toString()).toContain("seeds");
    for (const selector of ["p a", "p img", "p [aria-expanded]"]) {
      const target = b.window.document.querySelector(selector);
      if (!target) throw new Error(`Missing ${selector}`);
      target.dispatchEvent(
        new b.window.MouseEvent("click", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }),
      );
    }
    expect(b.post).toHaveBeenCalledWith(
      expect.objectContaining({ type: "recense:navigate", path: "docs/other.html" }),
      "*",
    );
    expect(b.post).toHaveBeenCalledWith(expect.objectContaining({ type: "recense:image" }), "*");
    expect(b.window.document.querySelector("p [aria-expanded]")?.getAttribute("aria-expanded")).toBe("true");
    expect(b.post.mock.calls.some(([data]) => data.type === "recense:thread-click")).toBe(false);
  } finally {
    vi.restoreAllMocks();
    await b.window.happyDOM.close();
  }
});

test("show-thread reveals with nearest scrolling and reports the visible line boxes once per scroll frame", async () => {
  let top = 1200;
  const scroll = vi.fn((options: number | ScrollToOptions) => {
    if (typeof options !== "number") top -= options.top ?? 0;
  });
  const b = bridge("<details><summary>More</summary><p>seeds</p></details>", true, (window) => {
    vi.spyOn(window.Element.prototype, "scrollTo").mockImplementation(scroll);
    const metrics = window.Element.prototype as typeof window.HTMLElement.prototype;
    vi.spyOn(metrics, "clientWidth", "get").mockReturnValue(320);
    vi.spyOn(metrics, "clientHeight", "get").mockReturnValue(400);
    vi.spyOn(window.Range.prototype, "getBoundingClientRect").mockImplementation(
      () => new window.DOMRect(10, top, 40, 20),
    );
    vi.spyOn(window.Range.prototype, "getClientRects").mockImplementation(
      () =>
        [
          new window.DOMRect(10.2, top, 40.3, 10),
          new window.DOMRect(12, top + 10, 10, 10),
          new window.DOMRect(0, -100, 20, 10),
          new window.DOMRect(0, 0, 10, 0),
        ] as unknown as ReturnType<typeof window.Range.prototype.getClientRects>,
    );
  });
  const missingId = "00000000-0000-4000-8000-000000000004";
  const show = { type: "recense:show-thread", threadId, reveal: true };
  const boxes = () =>
    b.post.mock.calls.filter(([data]) => data.type === "recense:thread-rect").map(([data]) => data.rect);
  try {
    b.message({ type: "recense:highlight", anchors: [{ threadId, quote: "seeds", prefix: "", suffix: "" }] });
    for (const patch of [
      { extra: true },
      { reveal: 1 },
      { threadId: 1 },
      { threadId: "00000000-0000-4000-8000-000000000005" },
    ])
      b.message({ ...show, ...patch });
    expect(boxes()).toEqual([]);
    expect(scroll).not.toHaveBeenCalled();
    b.message(show);
    expect(b.window.document.querySelector("details")?.open).toBe(true);
    expect(scroll).toHaveBeenCalledExactlyOnceWith({ left: 0, top: 820, behavior: "instant" });
    expect(boxes()).toEqual([{ top: 380, left: 10, width: 40, height: 20 }]);
    b.message(show);
    expect(scroll).toHaveBeenCalledTimes(1);
    top = 123;
    b.window.dispatchEvent(new b.window.Event("scroll"));
    b.window.document.dispatchEvent(new b.window.Event("scroll"));
    expect(boxes()).toHaveLength(2);
    await new Promise((resolve) => b.window.requestAnimationFrame(resolve));
    expect(boxes()).toHaveLength(3);
    expect(boxes().at(-1)).toEqual({ top: 123, left: 10, width: 40, height: 20 });
    b.message({
      type: "recense:highlight",
      anchors: [{ threadId: missingId, quote: "roots", prefix: "", suffix: "" }],
    });
    expect(boxes().at(-1)).toBeNull();
    b.post.mockClear();
    b.message({ ...show, threadId: missingId });
    expect(b.post).toHaveBeenCalledExactlyOnceWith(
      { type: "recense:thread-rect", threadId: missingId, rect: null },
      "*",
    );
    const plainClick = () => b.window.document.body.dispatchEvent(new b.window.MouseEvent("click", { bubbles: true }));
    plainClick();
    expect(b.post).toHaveBeenLastCalledWith({ type: "recense:thread-click", threadId: null }, "*");
    b.post.mockClear();
    b.message(show);
    plainClick();
    expect(b.post).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
    await b.window.happyDOM.close();
  }
});

test.each([
  { type: "recense:diagram", request: 1, index: 0, svg: "<svg/>", width: 300, height: 200 },
  { type: "recense:changed", parts: 2, marks: [{ index: 1, revision: 2 }] },
  { type: "recense:theme", mode: "dark", scales: {}, tokens: {} },
])("$type reports the shown passage's new position", async (message) => {
  const b = bridge('<pre class="mermaid">graph LR</pre><p>seeds</p>');
  let top = 10;
  vi.spyOn(b.window.Range.prototype, "getClientRects").mockImplementation(
    () =>
      [new b.window.DOMRect(0, top, 40, 20)] as unknown as ReturnType<typeof b.window.Range.prototype.getClientRects>,
  );
  try {
    b.message({ type: "recense:highlight", anchors: [{ threadId, quote: "seeds", prefix: "", suffix: "" }] });
    b.message({ type: "recense:show-thread", threadId, reveal: false });
    b.post.mockClear();
    top = 60;
    b.message(message);
    if (message.type === "recense:diagram")
      expect(b.window.document.querySelector("[data-recense-diagram]")).toBeTruthy();
    await new Promise((resolve) => b.window.requestAnimationFrame(resolve));
    expect(b.post).toHaveBeenCalledWith(
      { type: "recense:thread-rect", threadId, rect: { top, left: 0, width: 40, height: 20 } },
      "*",
    );
  } finally {
    vi.restoreAllMocks();
    await b.window.happyDOM.close();
  }
});

test("layout messages and root resizes report the shown passage's new position", async () => {
  let resize: (() => void) | undefined;
  const observe = vi.fn();
  const b = bridge("<p>seeds</p>", true, (window) => {
    Object.defineProperty(window, "ResizeObserver", {
      value: class {
        constructor(callback: () => void) {
          resize = callback;
        }
        observe(element: Element) {
          observe(element);
        }
      },
    });
  });
  let top = 10;
  vi.spyOn(b.window.Range.prototype, "getClientRects").mockImplementation(
    () =>
      [new b.window.DOMRect(0, top, 40, 20)] as unknown as ReturnType<typeof b.window.Range.prototype.getClientRects>,
  );
  try {
    b.message({ type: "recense:highlight", anchors: [{ threadId, quote: "seeds", prefix: "", suffix: "" }] });
    b.message({ type: "recense:show-thread", threadId, reveal: false });
    expect(observe).toHaveBeenCalledWith(b.window.document.documentElement);
    for (const change of [() => b.message({ type: "recense:layout", wide: false }), () => resize?.()]) {
      top += 20;
      b.post.mockClear();
      change();
      await new Promise((resolve) => b.window.requestAnimationFrame(resolve));
      expect(b.post).toHaveBeenCalledWith(
        { type: "recense:thread-rect", threadId, rect: { top, left: 0, width: 40, height: 20 } },
        "*",
      );
    }
  } finally {
    vi.restoreAllMocks();
    await b.window.happyDOM.close();
  }
});

test("layout with an extra field leaves the root attributes alone", async () => {
  const b = bridge("<p>Seeds</p>");
  try {
    b.message({ type: "recense:layout", wide: true, extra: true });
    expect(b.window.document.documentElement.hasAttribute("data-recense-layout")).toBe(false);
  } finally {
    await b.window.happyDOM.close();
  }
});

test("one invalid thread id refuses the whole highlight update", async () => {
  const b = bridge("<p>Seeds</p>");
  try {
    const anchor = { threadId, quote: "Seeds", prefix: "", suffix: "" };
    b.message({ type: "recense:highlight", anchors: [anchor, { ...anchor, threadId: "invalid" }] });
    expect(b.highlights.size).toBe(0);
    b.message({ type: "recense:highlight", anchors: [anchor] });
    expect(b.highlights.has("recense-quotes")).toBe(true);
  } finally {
    await b.window.happyDOM.close();
  }
});

test("commenting without a hint enables paragraph picking and clears a previous hint", async () => {
  const b = bridge("<p>Seeds</p>");
  try {
    const paragraph = b.window.document.querySelector("p");
    if (!paragraph) throw new Error("Missing paragraph");
    b.message({ type: "recense:commenting", enabled: true, key: null });
    expect(paragraph.getAttribute("tabindex")).toBe("0");
    expect(paragraph.getAttribute("aria-description")).toBeNull();
    b.message({ ...enablePicks, hint: "Press C to comment." });
    expect(paragraph.getAttribute("aria-description")).toBe("Press C to comment.");
    b.message(enablePicks);
    expect(paragraph.getAttribute("tabindex")).toBe("0");
    expect(paragraph.getAttribute("aria-description")).toBeNull();
  } finally {
    await b.window.happyDOM.close();
  }
});
