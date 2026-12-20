import { cleanDocTitle } from "../clean-doc-title.ts";

export const MEDIA_URL_PREFIX = "/api/v1/media/";

/** The renderer and the reader compare viewport names the same way, keeping the spelling for display. */
export function viewportKey(name: string) {
  return name.toLowerCase().replace(/\s+/g, " ");
}

export function mediaLabel(alt: string) {
  const text = alt.trim();
  const word = /^(before|after|diff)\b/i.exec(text)?.[0];
  if (!word) return;
  const rest = text.slice(word.length);
  const leading = /^[\s,:;–—(-]+/.exec(rest)?.[0] ?? "";
  const end = leading.includes("(") && rest.endsWith(")") ? -1 : undefined;
  const name = cleanDocTitle(rest.slice(leading.length, end), 40);
  return { kind: word.toLowerCase(), name, key: viewportKey(name) };
}
