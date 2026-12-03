import { createElement, documentElement, dom, elementCall, important, localName, write } from "./dom.ts";

type Description = {
  original: string | null;
  title?: string;
  span?: HTMLElement;
  changes: Map<object, string>;
  hint?: string;
};
export type DescriptionPart = { site: Element; source: object | "pick"; text?: string };
const descriptions = new WeakMap<Element, Description>();
export const descriptionSpans = new WeakSet<Node>();

// Beyond this many tokens, assume a reference resolves to bound the work per ID list.
const REFERENCE_IDS_MAX = 32;
const firstToken = /[^\t\n\f\r ]+/;
const tagRoles = new Map([
  ["td", "cell"],
  ["th", "columnheader"],
  ["dt", "term"],
  ["h1", "heading"],
  ["h2", "heading"],
  ["h3", "heading"],
  ["h4", "heading"],
  ["h5", "heading"],
  ["h6", "heading"],
  ["summary", "button"],
  ["button", "button"],
]);
const contentNamedRoles = new Set([
  "button",
  "cell",
  "checkbox",
  "columnheader",
  "gridcell",
  "heading",
  "link",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "radio",
  "row",
  "rowheader",
  "switch",
  "tab",
  "term",
  "tooltip",
  "treeitem",
]);

function hasReference(ids: string | null) {
  if (!ids) return false;
  const tokens = /[^\t\n\f\r ]+/g;
  const seen = new Set<string>();
  let count = 0;
  for (let match = tokens.exec(ids); match; match = tokens.exec(ids)) {
    if (count === REFERENCE_IDS_MAX) return true;
    count++;
    const token = match[0];
    if (seen.has(token)) continue;
    seen.add(token);
    if (dom(window.Document.prototype, "getElementById", document, token)) return true;
  }
  return false;
}

function descriptionTitle(site: Element) {
  const title = elementCall("getAttribute", site, "title");
  if (!title || !firstToken.test(title)) return;
  if (firstToken.test(elementCall("getAttribute", site, "aria-label") ?? "")) return title;
  if (hasReference(elementCall("getAttribute", site, "aria-labelledby"))) return title;
  const explicitRole = firstToken.exec(elementCall("getAttribute", site, "role") ?? "");
  const role = explicitRole ? explicitRole[0].toLowerCase() : tagRoles.get(localName(site));
  if (role && contentNamedRoles.has(role)) return title;
}

function startDescription(site: Element): Description {
  const describedBy = elementCall("getAttribute", site, "aria-describedby");
  if (!hasReference(describedBy)) {
    const original = elementCall("getAttribute", site, "aria-description");
    return { original, title: original ? undefined : descriptionTitle(site), changes: new Map() };
  }

  const bytes = new Uint8Array(8);
  let id: string;
  do {
    window.crypto.getRandomValues(bytes);
    id = `recense-description-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
  } while (dom(window.Document.prototype, "getElementById", document, id));

  const span = createElement("span");
  elementCall("setAttribute", span, "id", id);
  elementCall("setAttribute", span, "hidden", "");
  important(span, { display: "none" });
  descriptionSpans.add(span);
  dom(window.Node.prototype, "appendChild", documentElement(), span);
  elementCall("setAttribute", site, "aria-describedby", `${describedBy} ${id}`);
  return { original: describedBy, span, changes: new Map() };
}

function writeDescription(site: Element, { original, title, span, changes, hint }: Description) {
  if (changes.size || hint) {
    const text = [span ? null : original || title, ...changes.values(), hint].filter(Boolean).join(". ");
    if (span) write(window.Element.prototype, "textContent", span, text);
    else elementCall("setAttribute", site, "aria-description", text);
    return;
  }
  const attribute = span ? "aria-describedby" : "aria-description";
  if (original === null) elementCall("removeAttribute", site, attribute);
  else elementCall("setAttribute", site, attribute, original);
  if (span) elementCall("remove", span);
  descriptions.delete(site);
}

// Replacing quiet runs can remove and add parts at the same site. Keep its span through the whole update.
export function setDescriptions(parts: DescriptionPart[]) {
  const changed = new Map<Element, Description>();
  for (const { site, source, text } of parts) {
    let description = descriptions.get(site);
    if (!description) {
      if (text === undefined) continue;
      description = startDescription(site);
      descriptions.set(site, description);
    }
    if (source === "pick") {
      if (description.hint === text) continue;
      description.hint = text;
    } else if (text === undefined) description.changes.delete(source);
    else description.changes.set(source, text);
    changed.set(site, description);
  }
  for (const [site, description] of changed) writeDescription(site, description);
}

export function setPickHint(site: Element, text?: string) {
  setDescriptions([{ site, source: "pick", text }]);
}
