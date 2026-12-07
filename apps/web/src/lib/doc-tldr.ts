import type { RenderedBlock } from "@recense/contract";

import { headingLevel, sectionEnd } from "./block-section.ts";

/** Find the first h2 TL;DR section when it has content, ending before the next h1 or h2. */
export function docTldrRange(blocks: readonly RenderedBlock[]): { start: number; end: number } | undefined {
  const start = blocks.findIndex(
    (block) => headingLevel(block) === 2 && block.text.trim().replace(/:$/, "").toLowerCase() === "tl;dr",
  );
  if (start < 0) return;
  const end = sectionEnd(blocks, start);
  return end > start + 1 ? { start, end } : undefined;
}
