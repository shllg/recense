import type { IssueRef } from "@recense/contract";
import { issueReference } from "../../../../../../packages/core/src/render/issue-reference.ts";
import { createElement, dom, elementCall, nodeValue, textData } from "./dom.ts";
import { collectTextNodes } from "./headings.ts";
import type { ParentMessage } from "./messages.ts";
import { highlight, lastAnchors } from "./selection.ts";

export const issueLinks = new WeakMap<EventTarget, number>();
const entries = new Map<number, IssueRef>();
export let repoHost: string | undefined;
export function issueFor(link: Node) {
  const number = issueLinks.get(link);
  return number === undefined ? undefined : entries.get(number);
}
export function linkIssues(data: ParentMessage<"recense:repo">) {
  repoHost = new window.URL(data.url).host;
  for (const entry of data.issues ?? []) entries.set(entry.number, entry);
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
      const number = Number(match[1]);
      issueLinks.set(link, number);
      if (entries.has(number)) {
        elementCall("setAttribute", link, "aria-haspopup", "dialog");
        elementCall("setAttribute", link, "aria-expanded", "false");
      }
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
