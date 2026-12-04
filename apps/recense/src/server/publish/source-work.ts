import { LIMITS } from "@recense/contract";
import {
  blockHash,
  type DocLinks,
  decodeText,
  htmlSourceParts,
  markdownSourceParts,
  renderSource,
} from "@recense/core";
import type { ImageSize } from "./image-size.ts";
import { storedSourceParts } from "./source-parts.ts";
import type { RenderedBytes, Work } from "./work.ts";

export type SourceWork = {
  kind: "source";
  path: string;
  source: ArrayBuffer;
  highlight?: boolean;
  docs?: DocLinks;
  parts?: {
    language: "md" | "html";
    maxBytes: number;
    maxCount: number;
    repoUrl?: string;
    media?: [string, string][];
    mediaSizes?: [string, ImageSize][];
  };
};

type PackIds = (ids: string[]) => ArrayBuffer;

export type SourceResult = RenderedBytes & { kind: "source"; linesBytes: number };

async function sourcePartsForWork(work: SourceWork, text: string) {
  const options = work.parts;
  if (!options || work.source.byteLength > LIMITS.markdownDocBytes) return;
  if (options.language === "html") return htmlSourceParts(text);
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
  const parts = await sourcePartsForWork(work, text).catch(() => undefined);
  const content = await renderSource(text, work.path, work.highlight);
  const json = JSON.stringify(content);
  const encoder = new TextEncoder();
  const options = work.parts;
  if (options && parts && parts.length <= options.maxCount && parts.every(({ end }) => end <= content.lines.length)) {
    // Append parts to the stored object without serializing the token lines a second time.
    const bytes = encoder.encode(`${json.slice(0, -1)},"parts":${JSON.stringify(parts)}}`).buffer;
    if (bytes.byteLength <= options.maxBytes) {
      const prefix = `doc-${await blockHash(work.path)}-`;
      return {
        kind: "source",
        bytes,
        linesBytes: Buffer.byteLength(json),
        ids: packIds(parts.map(({ hash }) => prefix + hash)),
        count: parts.length,
      };
    }
  }
  const bytes = encoder.encode(json).buffer;
  return { kind: "source", bytes, linesBytes: bytes.byteLength, ids: new ArrayBuffer(0), count: 0 };
}

export type PreviousSource = { path: string; bytes: ArrayBuffer };
type ChangedWork = Extract<Work, { kind: "changed" }>;
export type SourceHistoryWork = {
  kind: "source-history";
  sources: PreviousSource[];
  nextSource: Map<string, ArrayBuffer>;
  comparison: ChangedWork;
};

export function withSourceHistory(
  comparison: ChangedWork,
  sources: PreviousSource[],
  nextSource: Map<string, ArrayBuffer>,
): ChangedWork | SourceHistoryWork {
  return sources.length
    ? { kind: "source-history", sources, nextSource, comparison }
    : { ...comparison, next: [...comparison.next, ...nextSource.values()] };
}

/** Only source candidates consult source history. The rendered baseline then applies to both views. */
export async function sourceComparison(
  { sources, nextSource, comparison }: SourceHistoryWork,
  packIds: PackIds,
): Promise<ChangedWork> {
  const decoder = new TextDecoder();
  const seen = new Set<string>();
  for (const { path, bytes } of sources) {
    let parts: ReturnType<typeof storedSourceParts>;
    try {
      parts = storedSourceParts(JSON.parse(decoder.decode(bytes)));
    } catch {
      // An unreadable older blob also has no baseline.
    }
    if (parts) {
      const prefix = `doc-${await blockHash(path)}-`;
      for (const { hash } of parts) seen.add(prefix + hash);
    } else {
      const current = nextSource.get(path);
      if (current) for (const id of decoder.decode(current).split("\n")) seen.add(id);
    }
  }
  const added: string[] = [];
  for (const packed of nextSource.values())
    for (const id of decoder.decode(packed).split("\n")) if (!seen.has(id)) added.push(id);
  return { ...comparison, next: [...comparison.next, packIds(added)] };
}
