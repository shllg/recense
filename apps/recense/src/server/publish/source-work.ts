import { LIMITS } from "@recense/contract";
import {
  blockHash,
  type DocLinks,
  decodeText,
  htmlSourceParts,
  markdownSourceParts,
  renderSource,
  SourcePartOverflow,
} from "@recense/core";
import type { ImageSize } from "./image-size.ts";
import { sourceIdPrefix, storedSourceParts } from "./source-parts.ts";
import type { RenderedBytes } from "./work.ts";

export type SourceWork = {
  kind: "source";
  path: string;
  source: ArrayBuffer;
  highlight?: boolean;
  docs?: DocLinks;
  parts?: {
    language: "md" | "html";
    maxBytes?: number;
    maxCount: number;
    repoUrl?: string;
    media?: [string, string][];
    mediaSizes?: [string, ImageSize][];
  };
};

type PackIds = (ids: string[]) => ArrayBuffer;

/** ids packs path-independent part hashes so cached aliases can use their own change IDs. */
export type SourceResult = RenderedBytes & { kind: "source"; linesBytes: number };

async function sourcePartsForWork(work: SourceWork, text: string) {
  const options = work.parts;
  if (!options || work.source.byteLength > LIMITS.markdownDocBytes) return;
  if (options.language === "html") return htmlSourceParts(text, options.maxCount);
  return markdownSourceParts(text, work.path, {
    repoUrl: options.repoUrl,
    maxBytes: options.maxBytes,
    maxCount: options.maxCount,
    docs: work.docs,
    media: new Map(options.media),
    mediaSizes: new Map(options.mediaSizes),
  });
}

/** Source tokens stay available when an optional parts pass fails or exceeds its per-doc budget. */
export async function renderSourceWork(work: SourceWork, packIds: PackIds): Promise<SourceResult> {
  const text = decodeText(new Uint8Array(work.source));
  let count = 0;
  const parts = await sourcePartsForWork(work, text).catch((error: unknown) => {
    if (error instanceof SourcePartOverflow) count = error.count;
    return undefined;
  });
  const content = await renderSource(text, work.path, work.highlight);
  const json = JSON.stringify(content);
  const encoder = new TextEncoder();
  if (parts?.every(({ end }) => end <= content.lines.length)) {
    // Append parts just before the closing brace of the lines-only JSON.
    const bytes = encoder.encode(`${json.slice(0, -1)},"parts":${JSON.stringify(parts)}}`).buffer;
    return {
      kind: "source",
      bytes,
      linesBytes: Buffer.byteLength(json),
      ids: packIds(parts.map(({ hash }) => hash)),
      count: parts.length,
    };
  }
  const bytes = encoder.encode(json).buffer;
  return { kind: "source", bytes, linesBytes: bytes.byteLength, ids: new ArrayBuffer(0), count };
}

export type SourceHistory = {
  previous: Map<string, ArrayBuffer | undefined>;
  next: Map<string, ArrayBuffer>;
};

export async function changedSourceIds(history: SourceHistory, renderedBaseline: ReadonlySet<string>) {
  const decoder = new TextDecoder();
  const changed: string[] = [];
  for (const [path, packed] of history.next) {
    let baseline: ReadonlySet<string> = renderedBaseline;
    let baselinePrefix = "";
    if (history.previous.has(path)) {
      const bytes = history.previous.get(path);
      if (!bytes) continue;
      try {
        const parts = storedSourceParts(JSON.parse(decoder.decode(bytes)));
        if (!parts) continue;
        baseline = new Set(parts.map(({ hash }) => hash));
      } catch {
        continue; // An unreadable source has no marks on the next publish.
      }
    } else baselinePrefix = `doc-${await blockHash(path)}-`;
    const prefix = await sourceIdPrefix(path);
    for (const hash of decoder.decode(packed).split("\n"))
      if (hash && !baseline.has(baselinePrefix + hash)) changed.push(prefix + hash);
  }
  return changed;
}
