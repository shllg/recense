/** Writeup sections hidden in the reader and downloads, including on stored revisions. */
export const HIDDEN_WRITEUP_SECTIONS: ReadonlySet<string> = new Set(["review"]);

export function hidesWriteupBlock(blockId: string): boolean {
  return HIDDEN_WRITEUP_SECTIONS.has(blockId.split("-", 1)[0] ?? "");
}
