import { fromHtml } from "hast-util-from-html";
import { html, parse } from "parse5";

const tags = new Set(["script", "link", "img", "source", "video", "audio"]);

function frameLinks(source: string) {
  const anchors: string[] = [];
  let hasBase = false;
  const tree = parse(source, { scriptingEnabled: true });
  const pending = tree.childNodes.toReversed().map((node) => ({ node, inShadow: false }));
  while (pending.length) {
    const entry = pending.pop();
    if (!entry || !("tagName" in entry.node)) continue;
    const { node, inShadow } = entry;
    const attr = (name: string, namespace?: string) =>
      node.attrs.find((a) => a.name === name && a.namespace === namespace)?.value;
    const isHtml = node.namespaceURI === html.NS.HTML;
    const svgAnchor = node.namespaceURI === html.NS.SVG && node.tagName === "a";
    if (isHtml && node.tagName === "base" && !inShadow && attr("href") !== undefined) hasBase = true;
    if ((isHtml && (node.tagName === "a" || node.tagName === "area")) || svgAnchor) {
      const href = attr("href") ?? (svgAnchor ? attr("href", html.NS.XLINK) : undefined);
      if (href !== undefined) anchors.push(href);
    }
    const template = "content" in node;
    if (template && attr("shadowrootmode")?.toLowerCase() !== "open") continue;
    const children = template ? node.content.childNodes : node.childNodes;
    for (const child of children.toReversed()) pending.push({ node: child, inShadow: inShadow || template });
  }
  return { anchors, hasBase };
}

/** Parse attributes as HTML so comments and raw-text elements cannot authorize file reads. */
export function htmlAssetReferences(
  html: string,
  takeResource?: (href: string) => boolean,
  skipBaseLink?: (href: string) => boolean,
): string[] {
  const refs: string[] = [];
  const tree = fromHtml(html);
  const { anchors, hasBase } = frameLinks(html);
  const visit = hasBase ? skipBaseLink : takeResource;
  for (const href of anchors) visit?.(href);
  const pending = [...tree.children];
  while (pending.length) {
    const node = pending.pop();
    if (node?.type !== "element") continue;
    if (tags.has(node.tagName))
      for (const key of ["src", "href"]) {
        const value = node.properties[key];
        if (typeof value === "string" && !visit?.(value)) refs.push(value);
      }
    for (const child of node.children.toReversed()) pending.push(child);
  }
  return refs;
}
