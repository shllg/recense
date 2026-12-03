import { WRITEUP_SECTION_KEYS, type WriteupSectionKey } from "./writeup-sections.ts";

/** Writeup sections hidden in the reader and downloads, including on stored revisions. */
export const HIDDEN_WRITEUP_SECTIONS: ReadonlySet<string> = new Set<WriteupSectionKey>(["review"]);
export const SHOWN_WRITEUP_SECTION_KEYS: readonly WriteupSectionKey[] = WRITEUP_SECTION_KEYS.filter(
  (key) => !HIDDEN_WRITEUP_SECTIONS.has(key),
);

export function hidesWriteupBlock(blockId: string): boolean {
  return HIDDEN_WRITEUP_SECTIONS.has(blockId.split("-", 1)[0] ?? "");
}
