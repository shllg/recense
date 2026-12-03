import { createElement, documentElement, dom, elementCall, important, write } from "./dom.ts";

type Description = { original: string | null; span?: HTMLElement; changes: Map<object, string>; hint?: string };
export type DescriptionPart = { site: Element; source: object | "pick"; text?: string };
const descriptions = new WeakMap<Element, Description>();
export const descriptionSpans = new WeakSet<Node>();

function hasDescriptionReference(ids: string) {
  for (const token of new Set(ids.split(/[\t\n\f\r ]+/))) {
    if (token && dom(window.Document.prototype, "getElementById", document, token)) return true;
  }
  return false;
}

function startDescription(site: Element): Description {
  const describedBy = elementCall("getAttribute", site, "aria-describedby");
  if (!describedBy || !hasDescriptionReference(describedBy))
    return { original: elementCall("getAttribute", site, "aria-description"), changes: new Map() };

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

function writeDescription(site: Element, { original, span, changes, hint }: Description) {
  if (changes.size || hint) {
    const text = [span ? null : original, ...changes.values(), hint].filter(Boolean).join(". ");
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
