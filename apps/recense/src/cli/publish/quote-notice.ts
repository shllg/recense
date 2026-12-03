import type { NewInRevisionItem } from "@recense/contract";
import { normalizeMarkdownQuote } from "@recense/core";
import { escapeReference } from "../escape.ts";

function excerpt(value: string): string {
  const plain = normalizeMarkdownQuote(value);
  if (!plain) return "(no plain text)";
  const chars = Array.from(plain);
  const short = chars.length > 48 ? `${chars.slice(0, 47).join("")}…` : plain;
  return `"${escapeReference(short)}"`;
}

/** Returns notice lines without trailing newlines. */
export function quoteNotices(items: NewInRevisionItem[] | undefined, indexes: number[] | undefined): string[] {
  if (!items || !indexes?.length) return [];
  const missed = new Set(indexes);
  const lines: string[] = [];
  for (const [index, item] of items.entries()) {
    if (!missed.has(index) || item.quote === undefined) continue;
    let fallback = "in the writeup; the line has no jump";
    if (item.topic !== undefined) fallback = `in topic ${item.topic}; the line jumps to the topic instead`;
    else if (item.section !== undefined) fallback = `in section ${item.section}; the line jumps to the section instead`;
    const path = `writeup.newInRevision.${index}`;
    lines.push(`recense: ${path} ${excerpt(item.text)}: quote ${excerpt(item.quote)} matches no block ${fallback}`);
  }
  return lines;
}
