import { z } from "zod";

/** The writeup's section keys in contract order. Every other list of section keys derives from this one. */
export const WRITEUP_SECTION_KEYS = [
  "overview",
  "tldr",
  "whyItMatters",
  "newInRevision",
  "needsYou",
  "review",
  "checked",
  "notChecked",
  "outOfScope",
  "whereToLook",
  "context",
  "deviations",
  "decisions",
  "glossary",
] as const;
export type WriteupSectionKey = (typeof WRITEUP_SECTION_KEYS)[number];
export const WriteupSectionKey = z.enum(WRITEUP_SECTION_KEYS);

const sectionKeys: ReadonlySet<string> = new Set(WRITEUP_SECTION_KEYS);

export function isWriteupSectionKey(key: string): key is WriteupSectionKey {
  return sectionKeys.has(key);
}
