import type { RenderedBlock } from "@recense/contract";

export function headingLevel(block: RenderedBlock) {
  return block.kind === "heading" ? Number(/^<h([1-6])[\s>]/.exec(block.html)?.[1]) || 0 : 0;
}

/** Exclusive end of a block or heading section in one rendered list. */
export function sectionEnd(blocks: readonly RenderedBlock[], start: number) {
  const block = blocks[start];
  const level = block && headingLevel(block);
  let end = start + 1;
  if (level) {
    while (end < blocks.length) {
      const next = blocks[end];
      const nextLevel = next && headingLevel(next);
      if (nextLevel && nextLevel <= level) break;
      end++;
    }
  }
  return end;
}
