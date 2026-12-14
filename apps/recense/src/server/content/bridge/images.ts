import { FRAME_GALLERY_CHARS, FRAME_LIMITS } from "@recense/contract/rules";
import {
  body,
  children,
  contentPath,
  dom,
  elementCall,
  elementValue,
  linkHref,
  localName,
  matchMedia,
  namespace,
  nodeType,
  nodeValue,
  omitted,
  read,
  renderedParent,
  textData,
} from "./dom.ts";
import { cleanLabel } from "./headings.ts";

type Budget = { remaining: number };
// Images alone follow the rendered tree; heading and quote traversal stays unchanged.
function* imageNodes(root: Node) {
  const pending: Iterator<Node>[] = [[root][Symbol.iterator]()];
  while (pending.length) {
    const next = (pending[pending.length - 1] as Iterator<Node>).next();
    if (next.done) {
      pending.pop();
      continue;
    }
    const node = next.value;
    if (nodeType(node) !== 1 || omitted.has(localName(node))) continue;
    if (namespace(node) === "http://www.w3.org/1999/xhtml" && localName(node) === "img") yield node;
    let branch: Iterable<Node> = children(node);
    const shadow = elementValue("shadowRoot", node);
    if (shadow) branch = children(shadow);
    else if (namespace(node) === "http://www.w3.org/1999/xhtml" && localName(node) === "slot") {
      const assigned = dom(window.HTMLSlotElement.prototype, "assignedNodes", node as HTMLSlotElement, {
        flatten: false,
      });
      if (assigned.length) branch = assigned;
    }
    pending.push(branch[Symbol.iterator]());
  }
}
const imageVisible = (element: Node) =>
  typeof window.Element.prototype.checkVisibility === "function"
    ? elementCall("checkVisibility", element, {
        checkVisibilityCSS: true,
        visibilityProperty: true,
        opacityProperty: true,
      })
    : elementCall("getClientRects", element).length > 0;
function srcsetChoice(value: string) {
  if (value.length > 16384) return "";
  const candidates = [];
  let cursor = 0;
  while (cursor < value.length) {
    while (cursor < value.length && /[\t\n\f\r ,]/.test(value.charAt(cursor))) cursor++;
    const start = cursor;
    while (cursor < value.length && !/[\t\n\f\r ]/.test(value.charAt(cursor))) cursor++;
    let url = value.slice(start, cursor),
      descriptor = "";
    if (url.endsWith(",")) {
      let end = url.length;
      while (end > 0 && url[end - 1] === ",") end--;
      url = url.slice(0, end);
    } else {
      const start = cursor;
      while (cursor < value.length && value[cursor] !== ",") cursor++;
      descriptor = value.slice(start, cursor).trim();
    }
    if (url) candidates.push({ url, descriptor });
  }
  const first = candidates[0]?.url || "";
  let best = first,
    largest = 0,
    kind: string | undefined;
  for (const candidate of candidates) {
    const descriptor = candidate.descriptor || "1x";
    if (descriptor.length > 32) return first;
    const unit = descriptor.at(-1);
    if (unit === "w") {
      if (!/^\d+w$/.test(descriptor)) return first;
    } else if (unit === "x") {
      // The alternatives require or exclude a decimal point, so digit runs cannot be repartitioned.
      if (!/^(?:\d+|\d*\.\d+|\d+\.)(?:[eE][+-]?\d+)?x$/.test(descriptor)) return first;
    } else return first;
    const size = Number(descriptor.slice(0, -1));
    if (!Number.isFinite(size) || size <= 0 || (kind && kind !== unit)) return first;
    kind = unit;
    if (size > largest) {
      best = candidate.url;
      largest = size;
    }
  }
  return best;
}
function galleryStep(budget: Budget) {
  if (!budget.remaining) return false;
  budget.remaining--;
  return true;
}
function pendingImageSource(element: Node, sources: Map<Node, string>, steps: Budget) {
  const parent = nodeValue("parentNode", element);
  if (
    parent &&
    nodeType(parent) === 1 &&
    namespace(parent) === "http://www.w3.org/1999/xhtml" &&
    localName(parent) === "picture"
  ) {
    const siblings = children(parent)[Symbol.iterator]();
    for (let scanned = 0; scanned < 64; scanned++) {
      if (!steps.remaining) return "";
      const next = siblings.next();
      if (next.done) break;
      galleryStep(steps);
      const child = next.value;
      if (child === element) break;
      if (nodeType(child) !== 1 || namespace(child) !== "http://www.w3.org/1999/xhtml" || localName(child) !== "source")
        continue;
      let choice = sources.get(child);
      if (choice === undefined) {
        // Cache misses too, so rejected sources cannot repeat parsing work for every image.
        sources.set(child, "");
        const media = elementCall("getAttribute", child, "media");
        const type = elementCall("getAttribute", child, "type");
        if (
          media !== null &&
          (media.length > 1024 || !read(window.MediaQueryList.prototype, "matches", matchMedia.call(window, media)))
        )
          continue;
        if (
          type !== null &&
          !["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"].includes(
            (type.split(";", 1)[0] as string).trim().toLowerCase(),
          )
        )
          continue;
        choice = srcsetChoice(elementCall("getAttribute", child, "srcset") || "");
        sources.set(child, choice);
      }
      if (choice) return choice;
    }
  }
  if (!steps.remaining) return "";
  const srcset = elementCall("getAttribute", element, "srcset");
  return (srcset !== null ? srcsetChoice(srcset) : "") || elementCall("getAttribute", element, "src") || "";
}
function imagePath(element: Node | undefined, urls: { base?: string }, sources: Map<Node, string>, steps: Budget) {
  if (
    !element ||
    nodeType(element) !== 1 ||
    namespace(element) !== "http://www.w3.org/1999/xhtml" ||
    localName(element) !== "img"
  )
    return null;
  if (!galleryStep(steps) || !imageVisible(element)) return null;
  for (let parent: Node | null = element; parent && parent !== body(); ) {
    if (!galleryStep(steps)) return null;
    parent = renderedParent(parent);
    if (!parent || parent === body()) break;
    if (
      nodeType(parent) === 1 &&
      (linkHref(parent) !== null ||
        (namespace(parent) === "http://www.w3.org/1999/xhtml" &&
          ["summary", "label", "button"].includes(localName(parent))))
    )
      return null;
  }
  try {
    const prototype = window.HTMLImageElement.prototype;
    const source =
      read(prototype, "currentSrc", element as HTMLImageElement) || pendingImageSource(element, sources, steps);
    if (!source) return null;
    urls.base ??= nodeValue("baseURI", document);
    const url = new window.URL(source, urls.base);
    const entry = contentPath(window.location.pathname);
    if (!entry || url.origin !== window.location.origin || !url.pathname.startsWith(entry[1])) return null;
    const parts = url.pathname
      .slice(entry[1].length)
      .split("/")
      .map((part) => decodeURIComponent(part));
    if (parts.some((part) => !part || part === "." || part === ".." || /[/\\\p{Cc}]/u.test(part))) return null;
    const path = parts.join("/");
    if (path.length > FRAME_LIMITS.pathChars) return null;
    if (
      read(prototype, "complete", element as HTMLImageElement) &&
      read(prototype, "naturalWidth", element as HTMLImageElement) < 48 &&
      read(prototype, "naturalHeight", element as HTMLImageElement) < 48
    )
      return null;
    return path;
  } catch {
    return null;
  }
}
function captionLabel(root: Node, budget: Budget) {
  const pending: Iterator<Node>[] = [[root][Symbol.iterator]()];
  const parts = [];
  let left = 4 * FRAME_LIMITS.quoteChars,
    visits = 64000;
  while (pending.length && left && visits && budget.remaining) {
    const next = (pending[pending.length - 1] as Iterator<Node>).next();
    if (next.done) {
      pending.pop();
      continue;
    }
    visits--;
    budget.remaining--;
    const node = next.value;
    if (nodeType(node) === 3) {
      const part = textData(node).slice(0, left);
      parts.push(part);
      left -= part.length;
    } else if (nodeType(node) === 1 && !omitted.has(localName(node))) {
      pending.push(children(node)[Symbol.iterator]());
    }
  }
  return budget.remaining ? cleanLabel(parts.join(""), FRAME_LIMITS.quoteChars) : "";
}
function imageCaption(element: Node, captions: Map<Node, string>, budget: Budget, steps: Budget) {
  for (let parent: Node | null = element; budget.remaining && parent && parent !== body(); ) {
    if (!galleryStep(steps)) return null;
    parent = renderedParent(parent);
    if (!parent || parent === body()) break;
    if (
      nodeType(parent) !== 1 ||
      namespace(parent) !== "http://www.w3.org/1999/xhtml" ||
      localName(parent) !== "figure"
    )
      continue;
    let caption = captions.get(parent);
    if (caption === undefined) {
      caption = "";
      for (const child of children(parent)) {
        if (
          nodeType(child) === 1 &&
          namespace(child) === "http://www.w3.org/1999/xhtml" &&
          localName(child) === "figcaption"
        ) {
          caption = captionLabel(child, budget);
          break;
        }
      }
      captions.set(parent, caption);
    }
    if (caption) return caption;
    break;
  }
  return cleanLabel(elementCall("getAttribute", element, "alt") || "", FRAME_LIMITS.quoteChars);
}
export function imageGallery(clicked: Node | undefined) {
  // Resolve the document base once per build; repeated DOM lookups can scan the whole pub.
  const urls = {};
  const sources = new Map<Node, string>();
  const stepBudget = { remaining: 1000000 };
  if (!body() || imagePath(clicked, urls, sources, stepBudget) === null || !stepBudget.remaining) return null;
  const collected = [];
  let index = -1,
    size = 0;
  for (const node of imageNodes(body())) {
    const path = imagePath(node, urls, sources, stepBudget);
    if (!stepBudget.remaining) break;
    if (path === null) continue;
    if (size + path.length > FRAME_GALLERY_CHARS) break;
    size += path.length;
    if (node === clicked) index = collected.length;
    collected.push({ node, path });
    if (collected.length === FRAME_LIMITS.filesPerRevision) break;
  }
  if (index < 0) return null;
  // Reserve every collected path before captions can spend the remaining message budget.
  const images = collected.map(({ path }) => ({ path, caption: "" }));
  const captions = new Map<Node, string>();
  const captionBudget = { remaining: 1000000 };
  for (const [i, item] of collected.entries()) {
    if (!stepBudget.remaining || !captionBudget.remaining) break;
    const caption = imageCaption(item.node, captions, captionBudget, stepBudget);
    if (caption === null || !captionBudget.remaining) break;
    if (size + caption.length > FRAME_GALLERY_CHARS) continue;
    (images[i] as (typeof images)[number]).caption = caption;
    size += caption.length;
  }
  return { type: "recense:image" as const, images, index };
}
