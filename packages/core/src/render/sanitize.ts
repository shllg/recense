import { isPdfPath, mediaExtension, VIDEO_EXTENSIONS } from "@recense/contract";
import { toString as hastText } from "hast-util-to-string";
import { defaultSchema } from "rehype-sanitize";
import { type DocLinks, resolveDocLink, withoutDocQuery } from "../links.ts";
import {
  fenceCode,
  type HtmlElement,
  type HtmlNode,
  type HtmlRoot,
  hasBlockChildren,
  renderData,
  visitElements,
} from "./blocks.ts";
import { type PinOptions, pinMediaRow } from "./media-pins.ts";
import { MEDIA_URL_PREFIX, mediaLabel } from "./media-view.ts";

export { MEDIA_URL_PREFIX } from "./media-view.ts";

const prefix = "user-content-";
const forbiddenTags = [
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "video",
  "form",
  "button",
  "svg",
  "math",
  "noscript",
  "template",
  "textarea",
  "title",
  "xmp",
  "plaintext",
  "noembed",
  "select",
  "base",
  "meta",
  "link",
];
const droppedAttributes = new Set([
  "style",
  "htmlFor",
  "list",
  "headers",
  "useMap",
  "ariaLabelledBy",
  "ariaDescribedBy",
  "ariaControls",
  "ariaOwns",
  "cite",
  "longDesc",
  "srcSet",
  "action",
  "itemType",
  "itemProp",
  "itemScope",
  "accessKey",
  "tabIndex",
]);

// Narrow the default allowlist. In particular, do not enable arbitrary author classes.
export const sanitizeSchema: typeof defaultSchema = {
  ...defaultSchema,
  tagNames: defaultSchema.tagNames?.filter((tag) => !forbiddenTags.includes(tag)),
  clobberPrefix: prefix,
  attributes: Object.fromEntries(
    Object.entries(defaultSchema.attributes ?? {}).map(([tag, attributes]) => [
      tag,
      attributes.filter((attribute) => {
        const name = typeof attribute === "string" ? attribute : attribute[0];
        return !name.toLowerCase().startsWith("data") && !droppedAttributes.has(name);
      }),
    ]),
  ),
  protocols: { ...defaultSchema.protocols, href: ["http", "https", "mailto"], src: ["http", "https"] },
  strip: [...new Set([...(defaultSchema.strip ?? []), ...forbiddenTags])],
};

export const FOOTNOTE_NODE = "recenseFootnoteMarker";
type FootnoteNode = { type: typeof FOOTNOTE_NODE; data: { element: HtmlElement } };

function isGfmMarker(element: HtmlElement): boolean {
  if (element.tagName === "a" && Object.hasOwn(element.properties, "dataFootnoteBackref")) {
    return /^↩(\d+)?$/.test(hastText(element));
  }
  const link = element.children[0];
  return (
    element.tagName === "sup" &&
    element.children.length === 1 &&
    link?.type === "element" &&
    link.tagName === "a" &&
    Object.hasOwn(link.properties, "dataFootnoteRef") &&
    /^\d+$/.test(hastText(element))
  );
}

/** Run before rehype-raw: author HTML is still raw text, so only generated GFM nodes can match. */
export function markFootnotes() {
  return (tree: HtmlRoot) => {
    const pending: HtmlNode[] = [tree];
    for (let parent = pending.pop(); parent; parent = pending.pop()) {
      if (!("children" in parent)) continue;
      // The generated Footnotes heading belongs to the first definition in the rendered footer.
      if (parent.type === "element" && parent.properties.dataFootnotes) {
        const heading = parent.children[0];
        const list = parent.children.find((child) => child.type === "element" && child.tagName === "ol");
        if (heading?.type === "element" && list?.type === "element")
          heading.position = list.children.find((child) => child.type === "element")?.position;
      }
      for (const [index, child] of parent.children.entries()) {
        if (child.type === "element" && isGfmMarker(child)) {
          // GFM appends a standalone back-reference to the definition's list item when it ends
          // in a fence. Anchor that generated link to the last character of the definition.
          const end = parent.position?.end;
          if (
            child.tagName === "a" &&
            parent.type === "element" &&
            parent.tagName === "li" &&
            end?.offset &&
            end.column > 1
          )
            child.position = { start: { line: end.line, column: end.column - 1, offset: end.offset - 1 }, end };
          renderData(child).recenseFootnoteMarker = true;
          const carrier: FootnoteNode = { type: FOOTNOTE_NODE, data: { element: child } };
          // rehype-raw's documented passThrough supports custom nodes, outside HAST's standard union.
          parent.children[index] = carrier as unknown as HtmlElement;
        } else pending.push(child);
      }
    }
  };
}

/** Restore the original generated nodes before sanitize; raw HTML cannot create a custom AST type. */
export function restoreFootnotes() {
  return (tree: HtmlRoot) => {
    const pending: HtmlNode[] = [tree];
    for (let parent = pending.pop(); parent; parent = pending.pop()) {
      if (!("children" in parent)) continue;
      for (const [index, child] of parent.children.entries()) {
        if ((child as { type: string }).type === FOOTNOTE_NODE) {
          const element = (child as unknown as FootnoteNode).data.element;
          parent.children[index] = element;
          const link = element.children[0];
          if (element.tagName === "sup" && link?.type === "element") renderData(link).recenseFootnoteMarker = true;
        } else pending.push(child);
      }
    }
  };
}

/** Store only generated, namespaced class tokens in AST metadata, never HTML attributes. */
export function namespaceClasses() {
  return (tree: HtmlRoot) => {
    visitElements(tree, (element) => {
      // Sanitization may remove a sibling (such as a comment) that made this pre ineligible.
      if (element.tagName === "pre" && !fenceCode(element)) renderData(element).recenseMixedPre = true;
      const classes = element.properties.className;
      if (!Array.isArray(classes)) return;
      renderData(element).recenseClasses = classes.flatMap((value) =>
        String(value)
          .split(/\s+/)
          .filter(Boolean)
          .map((value) => (element.tagName === "code" && /^language-./.test(value) ? value : `${prefix}${value}`)),
      );
    });
  };
}

function isAbsoluteUrl(value: unknown, allowMail: boolean): value is string {
  if (typeof value !== "string") return false;
  // `http:other.md` and `http:/path` can resolve against the app's own origin.
  if (!/^https?:\/\//i.test(value) && !(allowMail && /^mailto:/i.test(value))) return false;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" || (allowMail && url.protocol === "mailto:");
  } catch {
    return false;
  }
}

/** A writeup image's displayed pixel size. */
export type MediaSize = { width: number; height: number };

const validSide = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 65535;

/** Normalize a local image reference, rejecting ambiguous or unsafe paths. */
export function localMediaPath(src: unknown): string | null {
  if (typeof src !== "string" || /^https?:\/\//i.test(src)) return null;
  let path = src.split(/[?#]/)[0] ?? "";
  while (path.startsWith("./")) path = path.slice(2);
  // An encoded slash would let one segment hide a path separator.
  if (/%2f/i.test(path)) return null;
  try {
    path = decodeURIComponent(path);
  } catch {
    return null;
  }
  if (
    path === "" ||
    path.startsWith("/") ||
    path.includes(":") ||
    path.includes("\\") ||
    Array.from(path).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) ||
    path.split("/").includes("..")
  )
    return null;
  return path;
}

/** Resolve an image reference to a declared media path, or null. */
export function mediaKey(src: unknown, media: ReadonlyMap<string, string>): string | null {
  const path = localMediaPath(src);
  return path !== null && media.has(path) ? path : null;
}

function mediaSpan(image: HtmlElement, path: string, sha: string, size?: MediaSize): HtmlElement {
  const alt = typeof image.properties.alt === "string" ? image.properties.alt : "";
  const caption = alt === "" ? (path.split("/").at(-1) ?? path) : alt;
  const src = MEDIA_URL_PREFIX + sha;
  const className = ["recense-media"];
  let content = image;
  if (VIDEO_EXTENSIONS.has(mediaExtension(path))) {
    className.push("recense-media-recording");
    content = {
      type: "element",
      tagName: "video",
      properties: { src, controls: true, preload: "metadata", playsInline: true, ariaLabel: caption },
      children: [],
    };
  } else {
    image.properties.src = src;
    image.properties.loading = "lazy";
    image.properties.decoding = "async";
    // Only the server's reading of the stored bytes may set the displayed size.
    delete image.properties.width;
    delete image.properties.height;
    if (size && validSide(size.width) && validSide(size.height)) {
      image.properties.width = size.width;
      image.properties.height = size.height;
      className.push("recense-media-sized");
    }
  }
  const span: HtmlElement = {
    type: "element",
    tagName: "span",
    properties: { className },
    children: [
      content,
      {
        type: "element",
        tagName: "span",
        properties: { className: ["recense-media-caption"] },
        children: [{ type: "text", value: caption }],
      },
    ],
  };
  renderData(span).recenseMedia = JSON.stringify([alt, path, sha]);
  return span;
}

export const isMediaSpan = (node: HtmlNode) => node.type === "element" && renderData(node).recenseMedia !== undefined;

const isWhitespace = (node: HtmlNode) => node.type === "text" && node.value.trim() === "";

function containsVideo(node: HtmlNode): boolean {
  return node.type === "element" && (node.tagName === "video" || node.children.some(containsVideo));
}

function wrapEffect(paragraph: HtmlElement, last: number): boolean {
  const tail = paragraph.children.slice(last + 1);
  if (tail.every(isWhitespace)) return true;
  if (tail.some(containsVideo)) return false;
  let lineBreak = false;
  for (const [index, child] of tail.entries()) {
    if (child.type === "element" && child.tagName === "br") {
      lineBreak = true;
      continue;
    }
    const leading = child.type === "text" ? (/^\s*/.exec(child.value)?.[0] ?? "") : "";
    if (leading.includes("\n")) lineBreak = true;
    if (isWhitespace(child)) continue;
    if (!lineBreak) return false;
    const effect = tail.slice(index);
    const prefix = paragraph.children.slice(0, last + 1 + index);
    if (child.type === "text" && leading) {
      prefix.push({ type: "text", value: leading });
      effect[0] = { type: "text", value: child.value.slice(leading.length) };
    }
    paragraph.children = [
      ...prefix,
      { type: "element", tagName: "span", properties: { className: ["recense-media-effect"] }, children: effect },
    ];
    return true;
  }
  return false;
}

const MAX_VIEWS = 6;
type Shot = NonNullable<ReturnType<typeof mediaLabel>> & { index: number; span: HtmlElement; image: HtmlElement };

function shotAt(paragraph: HtmlElement, index: number): Shot | undefined {
  const span = paragraph.children[index];
  if (span?.type !== "element") return;
  const image = span.children[0];
  if (image?.type !== "element" || image.tagName !== "img") return;
  const label = mediaLabel(String(image.properties.alt ?? ""));
  if (label) return { ...label, index, span, image };
}

function canWipe(before: Shot, after: Shot) {
  const a = before.image.properties;
  const b = after.image.properties;
  return (
    before.span.properties.className?.includes("recense-media-sized") &&
    after.span.properties.className?.includes("recense-media-sized") &&
    a.width === b.width &&
    a.height === b.height
  );
}

/** Validate the whole paragraph before marking any Diff or moving any children. */
function wrapMediaPair(paragraph: HtmlElement, indices: number[]): string[] | undefined {
  const last = indices.at(-1);
  if (last === undefined || indices.length < 2 || indices.length > MAX_VIEWS * 3) return;
  const shots: Shot[] = [];
  let start = 0;
  for (const index of indices) {
    const shot = shotAt(paragraph, index);
    if (!shot || !paragraph.children.slice(start, index).every(isWhitespace)) return;
    shots.push(shot);
    start = index + 1;
  }

  const multiple = shots.length > 3;
  const views = [];
  const keys = new Set<string>();
  for (let i = 0; i < shots.length; ) {
    const before = shots[i++];
    const after = shots[i++];
    if (before?.kind !== "before" || after?.kind !== "after") return;
    const diff = shots[i]?.kind === "diff" ? shots[i++] : undefined;
    if (multiple) {
      const key = before.key;
      if (!key || keys.has(key) || key !== after.key || (diff && key !== diff.key) || keys.size === MAX_VIEWS) return;
      keys.add(key);
    }
    views.push({ before, after, diff });
  }
  if (!wrapEffect(paragraph, last)) return;

  // Work backwards so the indices of earlier spans and the whitespace between views stay intact.
  for (const { before, after, diff } of views.reverse()) {
    const classes = [];
    if (diff) {
      const existing = diff.span.properties.className;
      diff.span.properties.className = [...(Array.isArray(existing) ? existing : []), "recense-media-diff"];
      classes.push(multiple ? "recense-media-view-diff" : "recense-media-pair-diff");
    }
    if (canWipe(before, after)) classes.push("recense-media-wipe");
    if (!multiple) return ["recense-media-pair", ...classes];
    const count = (diff ?? after).index - before.index + 1;
    const children = paragraph.children.slice(before.index, before.index + count);
    paragraph.children.splice(before.index, count, {
      type: "element",
      tagName: "span",
      properties: { className: ["recense-media-view", ...classes], dataRecenseView: before.name },
      children,
    });
  }
  return ["recense-media-pair", "recense-media-views"];
}

/** Wrap the images marked by the resolver and flag paragraphs that hold nothing else. */
function wrapMedia(
  node: HtmlNode,
  media: ReadonlyMap<string, string>,
  sizes: ReadonlyMap<string, MediaSize> | undefined,
  pins: PinOptions,
) {
  if (!("children" in node)) return;
  for (const [index, child] of node.children.entries()) {
    if (child.type !== "element") continue;
    const marked = renderData(child).recenseMediaPath;
    if (child.tagName === "img" && typeof marked === "string") {
      const sha = media.get(marked) ?? "";
      node.children[index] = mediaSpan(child, marked, sha, sizes?.get(sha) ?? pins.removedPinSizes?.get(marked));
    } else wrapMedia(child, media, sizes, pins);
  }
  node.children = node.children.flatMap((child) =>
    child.type === "element" && child.tagName === "a" && containsVideo(child) ? child.children : [child],
  );
  if (node.type === "element" && node.tagName === "p") {
    const indices = node.children.flatMap((child, index) => (isMediaSpan(child) ? [index] : []));
    if (!indices.length) return;
    const pair = wrapMediaPair(node, indices);
    if (pair || node.children.every((child) => isMediaSpan(child) || isWhitespace(child))) {
      const classes = Array.isArray(node.properties.className) ? node.properties.className : [];
      node.properties.className = [...classes, "recense-media-row", ...(pair ?? [])];
      if (pins.mediaPins?.size) pinMediaRow(node, !!pair, media, pins);
    }
  }
}

/** Runs only after sanitize. AST metadata cannot be supplied through raw HTML attributes. */
export function hardenLinks() {
  return (tree: HtmlRoot, file: { data: Record<string, unknown> & PinOptions }) => {
    const media = file.data.media as ReadonlyMap<string, string> | undefined;
    const sizes = file.data.mediaSizes as ReadonlyMap<string, MediaSize> | undefined;
    const docs = file.data.docs as DocLinks | undefined;
    const base = typeof file.data.docBase === "string" ? file.data.docBase : "";
    function harden(element: HtmlElement, insideLinkOrHeading: boolean) {
      const classes = renderData(element).recenseClasses;
      if (
        Array.isArray(classes) &&
        classes.every(
          (value) =>
            typeof value === "string" &&
            (value.startsWith(prefix) || (element.tagName === "code" && /^language-./.test(value))),
        )
      ) {
        element.properties.className = classes;
      }
      const { href, src } = element.properties;
      if (isAbsoluteUrl(href, true) && !(element.tagName === "a" && hasBlockChildren(element))) {
        element.properties.rel = ["noopener", "noreferrer", "nofollow"];
        // Only the server decides: an absolute web link opens in a new tab and never replaces the app.
        if (element.tagName === "a" && /^https?:/i.test(href)) element.properties.target = "_blank";
        else delete element.properties.target;
      } else {
        delete element.properties.href;
        delete element.properties.rel;
        delete element.properties.target;
        if (
          docs &&
          element.tagName === "a" &&
          !renderData(element).recenseFootnoteMarker &&
          !hasBlockChildren(element) &&
          typeof href === "string"
        ) {
          // Queries are discarded here; the shared resolver itself refuses them.
          const lookup = withoutDocQuery(href);
          // Even a missing target can resolve in another folder. Fragment-only links
          // additionally depend on the filename, so those cannot share a folder render.
          file.data.docBaseUsed = true;
          if (lookup.startsWith("#")) file.data.docPathUsed = true;
          const link = resolveDocLink(base, lookup, docs);
          if (link) {
            const params = new URLSearchParams({ tab: "docs", doc: link.path });
            const id = link.fragment ? docs.get(link.path)?.get(link.fragment) : undefined;
            const heading = id ? `#h-${encodeURIComponent(id)}` : "";
            element.properties.href = `?${params}${heading}`;
          }
        }
      }
      if (element.tagName === "img") {
        // Only a doc has a nonempty base. Keep headings identical to the metadata pass.
        if (base && docs && !insideLinkOrHeading && typeof src === "string") {
          file.data.docBaseUsed = true;
          const link = resolveDocLink(base, withoutDocQuery(src), docs);
          if (link && isPdfPath(link.path)) {
            // Heading ids depend on the same author id counts as the metadata pass.
            const { id } = element.properties;
            element.tagName = "a";
            element.properties = {
              id,
              className: ["recense-pdf-card"],
              href: `?${new URLSearchParams({ tab: "docs", doc: link.path })}`,
            };
            renderData(element).recensePdfPath = link.path;
            return;
          }
        }
        // The app CSP allows only same-origin images, and an absolute same-origin URL could show
        // another review's media. An image keeps a source only when it names a declared media path.
        const path = media ? mediaKey(src, media) : null;
        if (path !== null) renderData(element).recenseMediaPath = path;
        else {
          const local = localMediaPath(src);
          if (local !== null) renderData(element).recenseUnlistedMediaPath = local;
          delete element.properties.src;
        }
      } else if (!isAbsoluteUrl(src, false)) delete element.properties.src;
      const skipCards = insideLinkOrHeading || element.tagName === "a" || /^h[1-6]$/.test(element.tagName);
      for (const child of element.children) if (child.type === "element") harden(child, skipCards);
    }
    for (const child of tree.children) if (child.type === "element") harden(child, false);
    // Generated classes are set after the namespaced author classes, on nodes made here.
    if (media && media.size > 0) wrapMedia(tree, media, sizes, file.data);
  };
}
