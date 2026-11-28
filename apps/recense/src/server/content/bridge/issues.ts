import { isRepoUrl } from "@recense/contract/rules";
import { issueReference } from "../../../../../../packages/core/src/render/issue-reference.ts";
import { createElement, dom, elementCall, nodeValue, textData } from "./dom.ts";
import { collectTextNodes } from "./headings.ts";
import { highlight, lastAnchors } from "./selection.ts";

export const issueLinks = new WeakMap<EventTarget, number>();
let repoLinked = false;
export function linkIssues(data: { url?: unknown }) {
  if (repoLinked || Object.keys(data).length !== 2 || typeof data.url !== "string") return;
  if (!isRepoUrl(data.url, window.URL)) return;
  repoLinked = true;
  const textNodes = collectTextNodes();
  let links = 0;
  for (const node of textNodes) {
    if (links === 10000) break;
    const value = textData(node);
    let fragment: DocumentFragment | undefined,
      offset = 0;
    for (const match of value.matchAll(issueReference)) {
      if (!fragment) fragment = dom(window.Document.prototype, "createDocumentFragment", document);
      if (match.index > offset)
        dom(
          window.Node.prototype,
          "appendChild",
          fragment,
          dom(window.Document.prototype, "createTextNode", document, value.slice(offset, match.index)),
        );
      const link = createElement("a");
      elementCall("setAttribute", link, "href", new window.URL(`${data.url}/issues/${match[1]}`).href);
      elementCall("setAttribute", link, "rel", "noopener noreferrer nofollow");
      elementCall("setAttribute", link, "target", "_blank");
      dom(
        window.Node.prototype,
        "appendChild",
        link,
        dom(window.Document.prototype, "createTextNode", document, match[0]),
      );
      dom(window.Node.prototype, "appendChild", fragment, link);
      issueLinks.set(link, Number(match[1]));
      offset = match.index + match[0].length;
      if (++links === 10000) break;
    }
    if (!fragment) continue;
    if (offset < value.length)
      dom(
        window.Node.prototype,
        "appendChild",
        fragment,
        dom(window.Document.prototype, "createTextNode", document, value.slice(offset)),
      );
    dom(window.Node.prototype, "replaceChild", nodeValue("parentNode", node) as Node, fragment, node);
  }
  if (lastAnchors) highlight(lastAnchors);
}
