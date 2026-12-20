import { fromHtml } from "hast-util-from-html";
import { visitElements } from "./blocks.ts";
import { MEDIA_URL_PREFIX } from "./media-view.ts";

const sourcePrefix = `src="${MEDIA_URL_PREFIX}`;

function hasRemovedSource(html: string, removed: ReadonlySet<string>) {
  for (let i = html.indexOf(sourcePrefix); i !== -1; i = html.indexOf(sourcePrefix, i + 1)) {
    const start = i + sourcePrefix.length;
    if (html[start + 64] === '"' && removed.has(html.slice(start, start + 64))) return true;
  }
  return false;
}

/** Only splice the source prefix. Serializing parsed HTML again can change quoted text, e.g. after <pre>. */
export function markRemovedMediaSources(html: string, removed: ReadonlySet<string>): string {
  if (!removed.size || !hasRemovedSource(html, removed)) return html;
  const offsets: number[] = [];
  visitElements(fromHtml(html, { fragment: true }), (span) => {
    const classes = span.properties.className;
    if (span.tagName !== "span" || !Array.isArray(classes)) return;
    if (!classes.includes("recense-media") && !classes.includes("emend-media")) return;
    for (const child of span.children) {
      if (child.type !== "element" || (child.tagName !== "img" && child.tagName !== "video")) continue;
      const { src } = child.properties;
      if (
        typeof src !== "string" ||
        !src.startsWith(MEDIA_URL_PREFIX) ||
        !removed.has(src.slice(MEDIA_URL_PREFIX.length))
      )
        continue;
      const start = child.position?.start.offset;
      const end = child.position?.end.offset;
      if (start === undefined || end === undefined) continue;
      // Generated media have no text children, and the renderer escapes quotes inside values.
      const element = html.slice(start, end);
      const offset = element.indexOf(`src="${src}"`);
      if (offset > 0 && /\s/.test(element.charAt(offset - 1))) offsets.push(start + offset);
    }
  });

  const parts: string[] = [];
  let cursor = 0;
  for (const offset of offsets.sort((a, b) => a - b)) {
    parts.push(html.slice(cursor, offset), 'data-removed="');
    cursor = offset + sourcePrefix.length;
  }
  parts.push(html.slice(cursor));
  return parts.join("");
}
