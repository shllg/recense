import { FRAME_LIMITS, isPdfPath, PDF_EMBED_REQUEST_MAX } from "@recense/contract/rules";
import { pdfEmbedAttribute } from "../../../../../../packages/core/src/html-rules.ts";
import { resolveDocLink } from "../../../../../../packages/core/src/links.ts";
import { PDF_PICTURE_WIDTH, pdfCardText } from "../../../../../../packages/core/src/render/pdf-card.ts";
import {
  children,
  contentPath,
  createElement,
  dom,
  elementCall,
  elementValue,
  htmlElement,
  important,
  listen,
  localName,
  nodeType,
  nodeValue,
  post,
  styleCall,
  styleOf,
  write,
} from "./dom.ts";
import { TEXT_VISITS_MAX } from "./headings.ts";
import type { ParentMessage } from "./messages.ts";
import { holdPosition } from "./position.ts";

const PDF_CARD_MAX = 200;
type Reply = ParentMessage<"recense:pdf-embed">;
type Card = {
  source: Node;
  display: string;
  priority: string;
  host: HTMLElement;
  button: HTMLElement;
  picture: HTMLElement;
  title: HTMLElement;
  name: HTMLElement;
  summary: HTMLElement;
};
type Preview = { cards: Card[]; url?: string };
const previews = new Map<string, Preview>();
const hosts = new WeakSet<EventTarget>();
const hostBySource = new WeakMap<Node, HTMLElement>();
export const isPdfHost = (node: EventTarget) => hosts.has(node);
export const pdfScrollTarget = (target: Element) => hostBySource.get(target) ?? target;
let request = 0;
let sheet: CSSStyleSheet | undefined;

// Match the Markdown card at the app's root size, even if a custom doc changes its rem.
const css = `
button {
  box-sizing:border-box; display:grid; grid-template-columns:min(${PDF_PICTURE_WIDTH}px,36%) minmax(0,1fr);
  align-items:center; gap:16px; width:100%; height:100%; padding:12px; margin:0;
  overflow:hidden; border:1px solid var(--border-1,GrayText); border-radius:10px;
  background-color:var(--bg-reading-card,Canvas); color:var(--fg-reading-muted,CanvasText);
  box-shadow:var(--shadow-1,none); cursor:pointer; text-align:start; text-transform:none;
  letter-spacing:normal; text-indent:0; white-space:normal; direction:ltr;
  font:var(--type-meta,400 12px/1.35 system-ui,sans-serif);
}
button:hover { border-color:var(--border-strong,currentColor);
  box-shadow:0 0 0 3px var(--bg-hover,transparent),var(--shadow-2,0 0 transparent) }
button:focus-visible { outline:2px solid var(--focus-color,currentColor); outline-offset:2px }
.picture {
  display:grid; grid-template:minmax(0,1fr)/minmax(0,1fr); place-items:center;
  width:100%; aspect-ratio:3/4; overflow:hidden; border-radius:5px;
  background-color:var(--bg-sunken,color-mix(in srgb,currentColor 8%,transparent));
}
img { width:100%; height:100%; object-fit:contain }
.failed::before {
  content:"PDF"; display:grid; place-items:center; width:24px; height:30px;
  border:2px solid currentColor; border-radius:4px; font:600 11px/1 system-ui,sans-serif;
}
.details { display:grid; grid-template-columns:minmax(0,1fr); gap:6px; min-width:0 }
.title {
  display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden;
  overflow-wrap:anywhere; font:var(--type-h3,600 15px/1.35 system-ui,sans-serif);
  color:var(--fg-reading-strong,CanvasText); text-decoration:underline;
}
.name { display:flex; direction:ltr; white-space:nowrap; min-width:0;
  font:var(--type-path,13px/1.35 monospace); font-feature-settings:var(--mono-features,normal) }
.name:empty { display:none }
.folder { flex:0 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; direction:rtl; text-align:left }
.folder-text { direction:ltr; unicode-bidi:isolate }
.file { flex:0 0 auto; max-width:100%; overflow:hidden; text-overflow:ellipsis; unicode-bidi:isolate }
`;

function span(parent: Node, name: string) {
  const element = createElement("span");
  elementCall("setAttribute", element, "class", name);
  dom(window.Node.prototype, "appendChild", parent, element);
  return element;
}

function label(card: Card, text: ReturnType<typeof pdfCardText>) {
  write(window.Element.prototype, "textContent", card.title, text.heading);
  // The path is fixed for this card. A new title can reveal or hide it.
  if (!text.name) elementCall("replaceChildren", card.name);
  else if (!elementValue("firstElementChild", card.name)) {
    if (text.folder) {
      const inner = span(span(card.name, "folder"), "folder-text");
      write(window.Element.prototype, "textContent", inner, text.folder);
    }
    write(window.Element.prototype, "textContent", span(card.name, "file"), text.file);
  }
  write(window.Element.prototype, "textContent", card.summary, text.summary);
  elementCall("setAttribute", card.button, "aria-label", text.label);
}

function place(source: Node, path: string, text: ReturnType<typeof pdfCardText>) {
  const host = createElement("div");
  hosts.add(host);
  hostBySource.set(source, host);
  const slot = elementCall("getAttribute", source, "slot");
  if (slot !== null) elementCall("setAttribute", host, "slot", slot);
  elementCall("setAttribute", host, "data-recense-pdf-embed", "");
  important(host, {
    display: "block",
    "box-sizing": "border-box",
    width: "100%",
    "min-width": "0",
    "max-width": "448px",
    height: "164px",
    margin: "8px 0",
    padding: "0",
    border: "0",
  });
  const shadow = elementCall("attachShadow", host, { mode: "closed" });
  try {
    if (!sheet) {
      sheet = new window.CSSStyleSheet();
      dom(window.CSSStyleSheet.prototype, "replaceSync", sheet, css);
    }
    write(window.ShadowRoot.prototype, "adoptedStyleSheets", shadow, [sheet]);
  } catch {
    // Keep the button usable even without constructed stylesheets.
  }
  const button = createElement("button");
  elementCall("setAttribute", button, "type", "button");
  dom(window.Node.prototype, "appendChild", shadow, button);
  const picture = span(button, "picture");
  elementCall("setAttribute", picture, "aria-hidden", "true");
  const details = span(button, "details");
  const title = span(details, "title");
  const name = span(details, "name");
  const summary = span(details, "summary");
  elementCall("setAttribute", title, "dir", "auto");
  const open = (event: Event) => {
    dom(window.Event.prototype, "preventDefault", event);
    dom(window.Event.prototype, "stopPropagation", event);
    if (hosts.has(host)) post({ type: "recense:navigate", path, fragment: "" });
  };
  listen(button, "click", open);
  listen(button, "pointerup", (event) => dom(window.Event.prototype, "stopPropagation", event));
  listen(button, "keydown", (event) => {
    if (!event.isComposing && (event.key === "Enter" || event.key === " ")) open(event);
  });
  const style = styleOf(source);
  const display = styleCall("getPropertyValue", style, "display");
  const priority = styleCall("getPropertyPriority", style, "display");
  const card = { source, display, priority, host, button, picture, title, name, summary };
  label(card, text);
  dom(window.Node.prototype, "insertBefore", nodeValue("parentNode", source) as Node, host, source);
  styleCall("setProperty", style, "display", "none", "important");
  return card;
}

function revoke(preview: Preview) {
  if (preview.url) window.URL.revokeObjectURL(preview.url);
  preview.url = undefined;
}

function removeCards() {
  for (const preview of previews.values()) {
    revoke(preview);
    for (const { host, source, display, priority } of preview.cards) {
      hosts.delete(host);
      hostBySource.delete(source);
      elementCall("remove", host);
      if (display) styleCall("setProperty", styleOf(source), "display", display, priority);
      else styleCall("removeProperty", styleOf(source), "display");
    }
  }
  previews.clear();
}

function* embedSources() {
  const pending: Iterator<Node>[] = [children(document)[Symbol.iterator]()];
  let visits = TEXT_VISITS_MAX;
  while (pending.length && visits) {
    const next = (pending[pending.length - 1] as Iterator<Node>).next();
    if (next.done) {
      pending.pop();
      continue;
    }
    visits--;
    const node = next.value;
    if (nodeType(node) !== 1) continue;
    if (htmlElement(node)) {
      const name = localName(node);
      if (name === "template" || name === "noscript") continue;
      const key = pdfEmbedAttribute(name, name === "iframe" && elementCall("hasAttribute", node, "srcdoc"));
      const raw = key && elementCall("getAttribute", node, key);
      if (raw) yield { node, raw };
    }
    pending.push(children(node)[Symbol.iterator]());
    // Visit an open shadow tree before the host's light children. Never follow slots twice.
    const shadow = elementValue("shadowRoot", node);
    if (shadow) pending.push(children(shadow)[Symbol.iterator]());
  }
}

function findEmbeds(docs: ReadonlySet<string>) {
  const found = new Map<string, Node[]>();
  const entry = contentPath(window.location.pathname);
  if (!entry || !Array.from(docs).some(isPdfPath) || request === PDF_EMBED_REQUEST_MAX) return found;
  // A shadow base cannot change the document base.
  for (const base of dom(window.Document.prototype, "querySelectorAll", document, "base[href]"))
    if (htmlElement(base)) return found;
  let path: string;
  try {
    path = entry[2].split("/").map(decodeURIComponent).join("/");
  } catch {
    return found;
  }
  let count = 0;
  for (const { node, raw } of embedSources()) {
    const link = resolveDocLink(path, raw, docs);
    if (!link || !isPdfPath(link.path)) continue;
    const sources = found.get(link.path);
    if (sources) sources.push(node);
    else if (found.size < FRAME_LIMITS.resourcesPerRevision) found.set(link.path, [node]);
    else continue;
    if (++count === PDF_CARD_MAX) break;
  }
  return found;
}

export function scanPdfEmbeds(docs: ReadonlySet<string>) {
  const found = findEmbeds(docs);
  if (!found.size && !previews.size) return false;
  holdPosition(() => {
    removeCards();
    for (const [path, sources] of found) {
      const text = pdfCardText(path, null, null);
      previews.set(path, { cards: sources.map((source) => place(source, path, text)) });
    }
  }, "layout");
  if (previews.size) post({ type: "recense:pdf-embeds", request: ++request, paths: [...previews.keys()] });
  return true;
}

function clearPicture(preview: Preview, state: Reply["state"]) {
  revoke(preview);
  for (const { picture } of preview.cards) {
    elementCall("replaceChildren", picture);
    elementCall("setAttribute", picture, "class", state === "failed" ? "picture failed" : "picture");
  }
}

export function updatePdfEmbeds(data: Reply) {
  const preview = previews.get(data.path);
  if (!preview || data.request !== request) return;
  holdPosition(() => {
    const text = pdfCardText(data.path, data.title, data.pages);
    for (const card of preview.cards) label(card, text);
    clearPicture(preview, data.state);
    if (data.state !== "drawn") return;
    try {
      const url = window.URL.createObjectURL(new window.Blob([data.png], { type: "image/png" }));
      preview.url = url;
      for (const { picture } of preview.cards) {
        const image = createElement("img");
        elementCall("setAttribute", image, "alt", "");
        listen(
          image,
          "error",
          () => {
            if (preview.url === url) holdPosition(() => clearPicture(preview, "failed"), "fixed");
          },
          { once: true },
        );
        elementCall("setAttribute", image, "src", url);
        dom(window.Node.prototype, "appendChild", picture, image);
      }
    } catch {
      clearPicture(preview, "failed");
    }
  }, "fixed");
}
