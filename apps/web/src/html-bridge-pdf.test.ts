// @vitest-environment node
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { FrameToParent, LIMITS, PDF_THUMB_LIMITS } from "@recense/contract";
import { type Element, type HTMLElement, type ShadowRoot, Window } from "happy-dom";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";

const generated = readFileSync(new URL("../../recense/src/server/content/bridge.gen.ts", import.meta.url), "utf8");
const script = runInNewContext(`${generated.replace("export const", "const")}; BRIDGE_SOURCE;`);
const page = `http://127.0.0.1:3636/content/${"k".repeat(43)}${"a".repeat(32)}/my%20docs/plan.html`;
const path = "my docs/Garden guide.PDF";
const docs = { type: "recense:docs", paths: ["other.pdf", path, "my docs/plan.html", "my docs/photo.png"] };
const reply = {
  type: "recense:pdf-embed",
  request: 1,
  path,
  title: '<img src=x onerror="bad()">',
  pages: 8,
  state: "drawing",
};
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]).buffer;
const drawn = { ...reply, state: "drawn", png };
const marker = "[data-recense-pdf-embed]";

afterEach(() => vi.restoreAllMocks());

function bridge(html: string, prepare?: (window: Window) => void) {
  const window = new Window({
    url: page,
    settings: { enableJavaScriptEvaluation: false, disableIframePageLoading: true, disableJavaScriptFileLoading: true },
  });
  onTestFinished(() => window.happyDOM.close());
  const { document } = window;
  document.write(html);
  prepare?.(window);
  const post = vi.fn();
  const parent = { postMessage: post };
  Object.defineProperty(window, "parent", { value: parent });
  const errors: unknown[] = [];
  window.addEventListener("error", (event) => {
    if ("error" in event) errors.push(event.error);
  });
  const shadows = new Map<Element, ShadowRoot>();
  const attach = window.Element.prototype.attachShadow;
  vi.spyOn(window.Element.prototype, "attachShadow").mockImplementation(function (this: Element, options) {
    const shadow = attach.call(this, options);
    shadows.set(this, shadow);
    return shadow;
  });
  const create = vi.spyOn(window.URL, "createObjectURL").mockReturnValueOnce("blob:first").mockReturnValue("blob:next");
  const revoke = vi.spyOn(window.URL, "revokeObjectURL").mockImplementation(() => {});
  // The browser delivers cloned buffers in the receiving window's realm.
  runInNewContext(script, { window, document, ArrayBuffer, Intl, CSSStyleSheet: window.CSSStyleSheet });
  document.dispatchEvent(new window.Event("DOMContentLoaded"));
  const message = (data: unknown, source: unknown = parent) => {
    window.dispatchEvent(new window.MessageEvent("message", { data, source: source as Window }));
    if (errors.length) throw errors[0];
  };
  const hostFor = (source: Element) => {
    const host = source.previousElementSibling;
    const root = host && shadows.get(host);
    const button = root?.querySelector("button");
    if (!host || !root || !button) throw new Error("Missing card");
    expect(host.matches(`div${marker}`)).toBe(true);
    expect(host.shadowRoot).toBeNull();
    expect(root.querySelectorAll("button")).toHaveLength(1);
    return { host, root, button };
  };
  return { window, document, message, post, hostFor, create, revoke };
}

test("all three embeds reserve the Markdown box, preserve fallback text and share one PNG per path", () => {
  const b = bridge(`<embed src="Garden%20guide.PDF#page=5" width="600">
    <object data="../other.pdf" style="display:inline-grid!important;color:red">Keep me</object>
    <iframe src="./Garden%20guide.PDF" style="display:inline"></iframe>`);
  const sources = [...b.document.querySelectorAll<HTMLElement>("embed,object,iframe")];
  const displays = sources.map((node) => [node.style.display, node.style.getPropertyPriority("display")]);
  const text = b.document.body.textContent;
  expect(b.document.querySelector(marker)).toBeNull();
  b.message(docs);
  const job = { type: "recense:pdf-embeds", request: 1, paths: [path, "other.pdf"] };
  expect(FrameToParent.safeParse(job).success).toBe(true);
  expect(b.post).toHaveBeenLastCalledWith(job, "*");
  expect(sources).toHaveLength(3);
  const cards = sources.map(b.hostFor);
  expect(cards[0]?.button.querySelector(".title")?.textContent).toBe("Garden guide.PDF");
  expect(cards[0]?.button.querySelector(".name")?.textContent).toBe(path);
  expect(cards[1]?.button.querySelector(".name")?.textContent).toBe("");
  for (const source of sources) {
    expect(source.style.display).toBe("none");
    expect(source.style.getPropertyPriority("display")).toBe("important");
  }
  const styles = cards.map(({ host, root }) => {
    expect(host.getAttribute("style")).toMatch(/height: 164px/);
    expect(host.getAttribute("style")).toMatch(/width: 100%/);
    expect(host.getAttribute("style")).toMatch(/max-width: 448px/);
    expect(root.adoptedStyleSheets).toHaveLength(1);
    expect(root.adoptedStyleSheets[0]).toBe(cards[0]?.root.adoptedStyleSheets[0]);
    return host.getAttribute("style");
  });
  b.message(reply);
  for (const { button } of cards.filter((_, i) => i !== 1)) {
    expect(button.querySelector(".title")?.textContent).toBe(reply.title);
    expect(button.querySelector(".title")?.getAttribute("dir")).toBe("auto");
    expect(button.querySelector(".name .folder > .folder-text")?.textContent).toBe("my docs/");
    expect(button.querySelector(".name .file")?.textContent).toBe("Garden guide.PDF");
    expect(button.querySelector(".name")?.textContent).toBe(path);
    expect(button.textContent).toContain("PDF · 8 pages");
    expect(button.getAttribute("aria-label")).toBe(`Open PDF ${reply.title}, 8 pages`);
    expect(button.querySelector("img,svg")).toBeNull();
  }
  b.message(drawn);
  expect(b.create).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ type: "image/png", size: png.byteLength }),
  );
  expect(cards.map(({ button }) => button.querySelector("img")?.getAttribute("src"))).toEqual([
    "blob:first",
    undefined,
    "blob:first",
  ]);
  expect(cards.map(({ host }) => host.getAttribute("style"))).toEqual(styles);
  expect(b.document.body.textContent).toBe(text);
  expect(b.document.querySelector("img")).toBeNull();
  b.message({ ...reply, path: "other.pdf", title: null, pages: 1, state: "failed" });
  expect(cards[1]?.button.getAttribute("aria-label")).toBe("Open PDF other.pdf, 1 page");
  expect(cards[1]?.button.querySelector(".picture.failed")).toBeTruthy();
  b.message({ type: "recense:docs", paths: [] });
  expect(b.revoke).toHaveBeenCalledExactlyOnceWith("blob:first");
  expect(b.document.querySelector(marker)).toBeNull();
  expect(sources.map((node) => [node.style.display, node.style.getPropertyPriority("display")])).toEqual(displays);
  expect(sources[0]?.getAttribute("width")).toBe("600");
  expect(sources[1]?.style.color).toBe("red");
  expect(sources[1]?.textContent).toBe("Keep me");
});

test("a root PDF shows just the file part while its title differs from its path", () => {
  const b = bridge('<embed src="../other.pdf">');
  b.message(docs);
  const source = b.document.querySelector("embed");
  if (!source) throw new Error("Missing embed");
  const name = b.hostFor(source).button.querySelector(".name");
  expect(name?.matches(":empty")).toBe(true);
  b.message({ ...reply, path: "other.pdf", title: "Other" });
  expect(name?.querySelector(".folder")).toBeNull();
  expect(name?.querySelector(".file")?.textContent).toBe("other.pdf");
  b.message({ ...reply, path: "other.pdf", title: null });
  expect(name?.matches(":empty")).toBe(true);
});

test("a slotted PDF card keeps the source's named slot", () => {
  const b = bridge('<div><embed slot="report" src="../other.pdf"></div>', ({ document }) => {
    const slot = document.createElement("slot");
    slot.name = "report";
    document.querySelector("div")?.attachShadow({ mode: "open" }).append(slot);
  });
  b.message(docs);
  const source = b.document.querySelector("embed");
  if (!source) throw new Error("Missing embed");
  const { host } = b.hostFor(source);
  expect(source.getAttribute("slot")).toBe("report");
  expect(host.getAttribute("slot")).toBe("report");
  const slot = source.parentElement?.shadowRoot?.querySelector("slot");
  expect(slot?.assignedElements()).toEqual([host, source]);
});

test("click, touch, Enter and Space open page one even when an author link surrounds the embed", () => {
  const b = bridge('<a href="../other.pdf"><embed src="Garden%20guide.PDF#page=4"></a>');
  b.message(docs);
  const source = b.document.querySelector("embed");
  if (!source) throw new Error("Missing embed");
  const { button } = b.hostFor(source);
  const options = { bubbles: true, cancelable: true, composed: true };
  for (const event of [
    new b.window.MouseEvent("click", options),
    new b.window.PointerEvent("click", { ...options, pointerType: "touch" }),
    new b.window.KeyboardEvent("keydown", { ...options, key: "Enter" }),
    new b.window.KeyboardEvent("keydown", { ...options, key: " " }),
  ]) {
    b.post.mockClear();
    button.dispatchEvent(event);
    expect(b.post).toHaveBeenCalledExactlyOnceWith({ type: "recense:navigate", path, fragment: "" }, "*");
    expect(b.window.location.href).toBe(page);
  }
});

test("a new list retires old cards and replies, and only valid PNGs from the parent replace the picture", () => {
  const b = bridge('<embed src="Garden%20guide.PDF">');
  b.message(docs);
  b.message(docs);
  const source = b.document.querySelector("embed");
  if (!source) throw new Error("Missing embed");
  const { button } = b.hostFor(source);
  const current = { ...drawn, request: 2 };
  b.message(drawn);
  b.message(current, b.window);
  for (const patch of [
    { path: "other.pdf" },
    { png: new Uint8Array(png) },
    { png: new ArrayBuffer(8) },
    { png: new ArrayBuffer(PDF_THUMB_LIMITS.pngBytes + 1) },
    { png: "data:image/svg+xml,<svg/>" },
    { state: "failed" },
    { extra: "x" },
  ])
    b.message({ ...current, ...patch });
  expect(b.create).not.toHaveBeenCalled();
  expect(button.getAttribute("aria-label")).toBe("Open PDF Garden guide.PDF");
  b.message(current);
  const first = button.querySelector("img");
  b.message(current);
  expect(b.revoke).toHaveBeenCalledExactlyOnceWith("blob:first");
  first?.dispatchEvent(new b.window.Event("error"));
  const second = button.querySelector("img");
  expect(second?.getAttribute("src")).toBe("blob:next");
  second?.dispatchEvent(new b.window.Event("error"));
  expect(b.revoke).toHaveBeenLastCalledWith("blob:next");
  expect(button.querySelector("img")).toBeNull();
  expect(button.querySelector(".picture.failed")).toBeTruthy();
});

test("only known HTML PDF embeds in the document and open shadow roots count", () => {
  const b = bridge(
    `<a href="../other.pdf">plain link</a><object data="photo.png"></object>
    <embed src="missing.pdf"><embed src="data:application/pdf;base64,QQ==">
    <object data="javascript:bad()"></object><iframe src="../other.pdf" srcdoc=""></iframe>
    <iframe src="../other.pdf?draft"></iframe><svg><object data="../other.pdf"/></svg>
    <template><embed src="../other.pdf"></template><div id="open"></div><div id="closed"></div>`,
    (window) => {
      for (const mode of ["open", "closed"] as const) {
        const root = window.document.getElementById(mode)?.attachShadow({ mode });
        const base = window.document.createElement("base");
        base.setAttribute("href", "/shadow/");
        const source = window.document.createElement("embed");
        source.setAttribute("src", mode === "open" ? "Garden%20guide.PDF" : "../other.pdf");
        root?.append(base, source);
      }
    },
  );
  b.message(docs);
  expect(b.post).toHaveBeenLastCalledWith({ type: "recense:pdf-embeds", request: 1, paths: [path] }, "*");
  expect(b.document.querySelector(marker)).toBeNull();
  expect(b.document.getElementById("open")?.shadowRoot?.querySelector(marker)).toBeTruthy();
});

test("a document base disables PDF cards", () => {
  const b = bridge('<embed src="../other.pdf"><base href="">');
  b.message(docs);
  expect(b.document.querySelector(marker)).toBeNull();
  expect(b.post.mock.calls.some(([msg]) => msg.type === "recense:pdf-embeds")).toBe(false);
});

test("clobbered document, parent and source methods cannot redirect a PDF preview", () => {
  const b = bridge('<section><embed src="Garden%20guide.PDF"></section>');
  const source = b.document.querySelector("embed");
  if (!source?.parentElement) throw new Error("Missing embed");
  const replaced = vi.fn(() => {
    throw new Error("Called a shadowed method");
  });
  // happy-dom's layout and teardown use instance methods internally.
  vi.spyOn(b.window.Element.prototype, "checkVisibility").mockReturnValue(false);
  const methods = [
    [b.document, "createElement"],
    [b.document, "querySelectorAll"],
    [source.parentElement, "insertBefore"],
    [source, "style"],
  ] as const;
  for (const [node, method] of methods) Object.defineProperty(node, method, { configurable: true, value: replaced });
  try {
    b.message(docs);
    b.message(drawn);
  } finally {
    for (const [node, method] of methods) Reflect.deleteProperty(node, method);
  }
  expect(b.hostFor(source).button.querySelector("img")?.getAttribute("src")).toBe("blob:first");
  expect(replaced).not.toHaveBeenCalled();
});

test("only the first 200 copies of a PDF get cards and the bridge requests the path once", () => {
  const b = bridge('<embed src="Garden%20guide.PDF" style="display:inline-block">'.repeat(250));
  b.message(docs);
  expect(b.post).toHaveBeenLastCalledWith({ type: "recense:pdf-embeds", request: 1, paths: [path] }, "*");
  expect(b.document.querySelectorAll(marker)).toHaveLength(200);
  const sources = b.document.querySelectorAll<HTMLElement>("embed");
  expect(sources[199]?.style.display).toBe("none");
  expect(sources[200]?.style.display).toBe("inline-block");
  expect(sources[200]?.previousElementSibling).toBe(sources[199]);
});

test("the PDF scan stops after the node visit limit even when skipped nodes fill the tree", () => {
  const filler = "<!-- skipped -->".repeat(100000);
  const b = bridge(`<body><embed src="../other.pdf">${filler}<embed src="Garden%20guide.PDF"></body>`);
  expect(b.document.body.childNodes.length).toBeGreaterThan(100000);
  b.message(docs);
  expect(b.post).toHaveBeenLastCalledWith({ type: "recense:pdf-embeds", request: 1, paths: ["other.pdf"] }, "*");
  expect(b.document.querySelectorAll(marker)).toHaveLength(1);
});

test("the path limit still permits later copies of a listed PDF", () => {
  const paths = Array.from({ length: LIMITS.resourcesPerRevision + 1 }, (_, i) => `${i}.pdf`);
  const b = bridge([...paths, paths[0]].map((path) => `<embed src="../${path}">`).join(""));
  b.message({ type: "recense:docs", paths });
  expect(b.post).toHaveBeenLastCalledWith({ type: "recense:pdf-embeds", request: 1, paths: paths.slice(0, -1) }, "*");
  expect(b.document.querySelectorAll(marker)).toHaveLength(LIMITS.resourcesPerRevision + 1);
});
