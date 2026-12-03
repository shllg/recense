import { elementCall } from "./dom.ts";

type Description = { original: string | null; changes: Map<object, string>; hint?: string };
const descriptions = new WeakMap<Element, Description>();

// Each quiet run owns one part, even when two runs share a summary. The pick hint always comes last.
export function setDescription(site: Element, source: object | "pick", text?: string) {
  let description = descriptions.get(site);
  if (!description) {
    if (text === undefined) return;
    description = { original: elementCall("getAttribute", site, "aria-description"), changes: new Map() };
    descriptions.set(site, description);
  }
  if (source === "pick") {
    if (description.hint === text) return;
    description.hint = text;
  } else if (text === undefined) description.changes.delete(source);
  else description.changes.set(source, text);

  const { original, changes, hint } = description;
  let value = original;
  if (changes.size || hint) value = [original, ...changes.values(), hint].filter(Boolean).join(". ");
  else descriptions.delete(site);
  if (value === null) elementCall("removeAttribute", site, "aria-description");
  else elementCall("setAttribute", site, "aria-description", value);
}
