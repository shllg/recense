import { dom, elementCall, read } from "./dom.ts";

type Description = {
  original: string | null;
  describedBy: string | null;
  author: string | null;
  changes: Map<object, string>;
  hint?: string;
};
const descriptions = new WeakMap<Element, Description>();

function referencedDescription(ids: string | null) {
  if (!ids) return null;
  const texts: string[] = [];
  for (const id of ids.match(/[^\t\n\f\r ]+/g) ?? []) {
    const element = dom(window.Document.prototype, "getElementById", document, id);
    if (element) {
      const text = read(window.Node.prototype, "textContent", element) ?? "";
      texts.push(text.replace(/[\p{White_Space}\uFEFF]+/gu, " ").trim());
    }
  }
  return texts.length ? texts.filter(Boolean).join(" ") : null;
}

function restoreAttribute(site: Element, name: string, value: string | null) {
  if (value === null) elementCall("removeAttribute", site, name);
  else elementCall("setAttribute", site, name, value);
}

// Each quiet run owns one part, even when two runs share a summary. The pick hint always comes last.
export function setDescription(site: Element, source: object | "pick", text?: string) {
  let description = descriptions.get(site);
  if (!description) {
    if (text === undefined) return;
    const original = elementCall("getAttribute", site, "aria-description");
    const describedBy = elementCall("getAttribute", site, "aria-describedby");
    description = { original, describedBy, author: referencedDescription(describedBy) ?? original, changes: new Map() };
    descriptions.set(site, description);
    if (describedBy !== null) elementCall("removeAttribute", site, "aria-describedby");
  }
  if (source === "pick") {
    if (description.hint === text) return;
    description.hint = text;
  } else if (text === undefined) description.changes.delete(source);
  else description.changes.set(source, text);

  const { original, describedBy, author, changes, hint } = description;
  if (changes.size || hint) {
    const value = [author, ...changes.values(), hint].filter(Boolean).join(". ");
    elementCall("setAttribute", site, "aria-description", value);
  } else {
    restoreAttribute(site, "aria-description", original);
    restoreAttribute(site, "aria-describedby", describedBy);
    descriptions.delete(site);
  }
}
