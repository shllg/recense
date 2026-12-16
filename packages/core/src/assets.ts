import { fromHtml } from "hast-util-from-html";

const tags = new Set(["script", "link", "img", "source", "video", "audio"]);

type Tree = ReturnType<typeof fromHtml>;
type Entry = { node: Tree["children"][number]; namespace: "html" | "svg" | "math" };

function* elements(tree: Tree) {
  const pending: Entry[] = tree.children.map((node) => ({ node, namespace: "html" }));
  while (pending.length) {
    const entry = pending.pop();
    if (entry?.node.type !== "element") continue;
    const { node } = entry;
    let namespace = entry.namespace;
    if (namespace === "html" && (node.tagName === "svg" || node.tagName === "math")) namespace = node.tagName;
    yield { node, namespace };
    if (namespace === "svg" && node.tagName === "foreignObject") namespace = "html";
    for (const child of node.children.toReversed()) pending.push({ node: child, namespace });
  }
}

/** Parse attributes as HTML so comments and raw-text elements cannot authorize file reads. */
export function htmlAssetReferences(
  html: string,
  takeResource?: (href: string) => boolean,
  skipBaseLink?: (href: string) => void,
): string[] {
  const refs: string[] = [];
  const tree = fromHtml(html);
  let visitAnchor: ((href: string) => void) | undefined = takeResource;
  for (const { node, namespace } of elements(tree)) {
    if (namespace === "html" && node.tagName === "base" && typeof node.properties.href === "string") {
      visitAnchor = skipBaseLink;
      break;
    }
  }
  for (const { node, namespace } of elements(tree)) {
    if (
      (namespace === "html" && (node.tagName === "a" || node.tagName === "area")) ||
      (namespace === "svg" && node.tagName === "a")
    ) {
      const { href, xLinkHref } = node.properties;
      if (typeof href === "string") visitAnchor?.(href);
      else if (namespace === "svg" && typeof xLinkHref === "string") visitAnchor?.(xLinkHref);
    }
    if (tags.has(node.tagName))
      for (const key of ["src", "href"]) {
        const value = node.properties[key];
        if (typeof value === "string" && !takeResource?.(value)) refs.push(value);
      }
  }
  return refs;
}
