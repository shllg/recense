import { LIMITS } from "@recense/contract";
import type { DocLinks } from "./links.ts";
import { blocksFromTree } from "./render/blocks.ts";
import { blockHash } from "./render/hash.ts";
import { markdownProcessor } from "./render/markdown.ts";
import type { MediaSize } from "./render/sanitize.ts";
import { sourcePartCollector } from "./render/source-positions.ts";
import { prepareTables } from "./render/tables.ts";
import { type SourcePart, SourcePartOverflow } from "./source-lines.ts";

export { htmlSourceParts } from "./html-parts.ts";
export { type SourcePart, SourcePartOverflow } from "./source-lines.ts";

export async function markdownSourceParts(
  markdown: string,
  path: string,
  options: {
    repoUrl?: string;
    docs?: DocLinks;
    media?: ReadonlyMap<string, string>;
    mediaSizes?: ReadonlyMap<string, MediaSize>;
    maxCount?: number;
    maxBytes?: number;
  } = {},
): Promise<SourcePart[]> {
  const { source, tables, replaced } = prepareTables(markdown);
  const data = {
    trackSource: true,
    restoreFences: undefined as (() => void) | undefined,
    largeTables: tables,
    docBase: path,
    docGlossary: true,
    highlightBudget: { highlightedBytes: 0 },
    repoUrl: options.repoUrl,
    docs: options.docs,
    media: options.media,
    mediaSizes: options.mediaSizes,
  };
  const processor = await markdownProcessor();
  const tree = await processor.run(processor.parse(source), { value: source, data });
  data.restoreFences?.();
  const parts: SourcePart[] = [];
  const maxCount = options.maxCount ?? LIMITS.htmlPartsPerRevision;
  let count = 0;
  const collect = sourcePartCollector(
    {
      parts,
      maxBytes: options.maxBytes,
    },
    source,
    replaced,
  );
  await blocksFromTree(
    tree,
    `doc-${await blockHash(path)}`,
    (node) => processor.stringify(node.type === "root" ? node : { type: "root", children: [node] }),
    undefined,
    (hash, node, block) => {
      if (++count <= maxCount) collect(hash, node, block);
    },
  );
  if (count > maxCount) throw new SourcePartOverflow(count);
  return parts;
}
