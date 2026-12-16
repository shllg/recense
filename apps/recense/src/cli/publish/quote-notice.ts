import type { MissedTarget, NewInRevisionItem, NewsJump, UnmatchedQuote } from "@recense/contract";
import { normalizeMarkdownQuote } from "@recense/core";
import { escapeReference } from "../escape.ts";

function excerpt(value: string): string {
  const plain = normalizeMarkdownQuote(value.trim());
  if (!plain) return "(no plain text)";
  const chars = Array.from(plain);
  const short = chars.length > 48 ? `${chars.slice(0, 47).join("")}…` : plain;
  return `"${escapeReference(short)}"`;
}

const jumpText: Record<NewsJump, string> = {
  topic: "the line jumps to the topic instead",
  files: "the line jumps to the topic's files in the diff instead",
  section: "the line jumps to the section instead",
  none: "the line has no jump",
};

/** Returns notice lines without trailing newlines. */
export function quoteNotices(
  items: NewInRevisionItem[] | undefined,
  misses: UnmatchedQuote[] | undefined,
  targets?: MissedTarget[],
): string[] {
  if (!items || (!misses?.length && !targets?.length)) return [];
  const lines: string[] = [];
  for (const [index, item] of items.entries()) {
    let jump: NewsJump | undefined;
    if (item.doc !== undefined) jump = targets?.find((m) => m.index === index && m.target === "doc")?.jump;
    else if (item.thread !== undefined) jump = targets?.find((m) => m.index === index && m.target === "thread")?.jump;
    else jump = misses?.find((m) => m.index === index)?.jump;
    if (jump === undefined) continue;
    if ((jump === "topic" || jump === "files") && item.topic === undefined) continue;
    if (jump === "section" && item.section === undefined) continue;
    let reason: string;
    if (item.thread !== undefined) {
      reason = `thread ${item.thread} names no thread of this review`;
    } else {
      if (item.quote === undefined) continue;
      let where = "in the writeup";
      if (item.doc !== undefined) where = `in doc ${escapeReference(item.doc)}`;
      else if (item.topic !== undefined) where = `in topic ${item.topic}`;
      else if (item.section !== undefined) where = `in section ${item.section}`;
      reason = `quote ${excerpt(item.quote)} matches no block ${where}`;
    }
    lines.push(`recense: writeup.newInRevision.${index} ${excerpt(item.text)}: ${reason}; ${jumpText[jump]}`);
  }
  return lines;
}
