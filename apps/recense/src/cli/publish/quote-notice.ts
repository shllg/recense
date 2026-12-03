import type { NewInRevisionItem, UnmatchedQuote } from "@recense/contract";
import { normalizeMarkdownQuote } from "@recense/core";
import { escapeReference } from "../escape.ts";

function excerpt(value: string): string {
  const plain = normalizeMarkdownQuote(value.trim());
  if (!plain) return "(no plain text)";
  const chars = Array.from(plain);
  const short = chars.length > 48 ? `${chars.slice(0, 47).join("")}…` : plain;
  return `"${escapeReference(short)}"`;
}

const jumpText: Record<UnmatchedQuote["jump"], string> = {
  topic: "the line jumps to the topic instead",
  files: "the line jumps to the topic's files in the diff instead",
  section: "the line jumps to the section instead",
  none: "the line has no jump",
};

/** Returns notice lines without trailing newlines. */
export function quoteNotices(items: NewInRevisionItem[] | undefined, misses: UnmatchedQuote[] | undefined): string[] {
  if (!items || !misses?.length) return [];
  const jumps = new Map(misses.map(({ index, jump }) => [index, jump]));
  const lines: string[] = [];
  for (const [index, item] of items.entries()) {
    const jump = jumps.get(index);
    if (jump === undefined || item.quote === undefined) continue;
    if ((jump === "topic" || jump === "files") && item.topic === undefined) continue;
    if (jump === "section" && item.section === undefined) continue;
    let where = "in the writeup";
    if (item.topic !== undefined) where = `in topic ${item.topic}`;
    else if (item.section !== undefined) where = `in section ${item.section}`;
    const path = `writeup.newInRevision.${index}`;
    lines.push(
      `recense: ${path} ${excerpt(item.text)}: quote ${excerpt(item.quote)} matches no block ${where}; ${jumpText[jump]}`,
    );
  }
  return lines;
}
