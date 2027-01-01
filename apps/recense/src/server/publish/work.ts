import {
  type ContributionRefusal,
  type DocHeading,
  type DroppedPin,
  type GlossaryTerm,
  LIMITS,
  type MediaPin,
  MediaPinSizes,
  type MediaPinsEntry,
  type NewsJump,
  type Placement,
  type PlacementLocation,
  PublishMeta,
  PublishRequest,
  type Target,
  type TopicMeta,
  type UnmatchedQuote,
  WriteupInput,
} from "@recense/contract";
import {
  type Block,
  blockHash,
  composeRenames,
  contributionAnchor,
  DIFF_COUNT_TIMEOUT_MS,
  type DocLinks,
  type DownloadDiffHunk,
  type DownloadDiffReveal,
  decodeText,
  diffLineCounts,
  docText,
  downloadDiffHunks,
  type FileSides,
  type HtmlCodeColour,
  type HtmlLook,
  htmlCodeColours,
  htmlHeadingsFromTree,
  htmlLookFromTree,
  htmlPartHashes,
  inferDocTitle,
  markdownHeadings,
  markdownImageReferences,
  markdownTitle,
  matchQuoteBlock,
  normalizeText,
  type PlaceContext,
  parseDocHtml,
  placeSpan,
  placeThread,
  type RenderEffects,
  type RenderedWriteup,
  renderCommentHtml,
  renderDoc,
  renderMarkdown,
  renderMetadataBlocks,
  renderWriteup,
  resectionBlocks,
  stripHtmlLook,
} from "@recense/core";
import { executeLinkWork, type LinkResult, type LinkWork } from "../links/work.ts";
import { type ImageSize, imageSize } from "./image-size.ts";
import { matchNoteQuotes, type QuoteMatch } from "./note-quotes.ts";
import { pdfInfo } from "./pdf-info.ts";
import { docChangePrefix, storedSourceParts } from "./source-parts.ts";
import { renderSourceWork, type SourceResult, type SourceWork } from "./source-work.ts";

/** One comment's rendered HTML is at most this many characters; a larger one is null. */
export const COMMENT_HTML_CHARS = 262144;

export type SharedSides = { oldHash?: string; newHash?: string };
export type WorkLast = { location: PlacementLocation; sides?: SharedSides } | null;
export type PlacementDoc = PlaceContext["docs"] extends Map<string, infer T> ? T : never;
/** Import caches opaque worker output; parsed content never crosses by structured clone. */
export type EncodedPlacementDoc = { bytes: ArrayBuffer; textBytes: number; encodedBytes: number };
export type ChangeDoc = {
  path: string;
  previous: { newBlob: string | null; format: "doc" | "html" | "source"; bytes?: ArrayBuffer }[];
  nextIds?: ArrayBuffer;
  sourceHashes?: ArrayBuffer;
  divergentSource?: boolean;
};

export type Work =
  | { kind: "question-markdown"; source: string; section: string; repoUrl?: string }
  | LinkWork
  | { kind: "diff-counts"; old: ArrayBuffer | null; next: ArrayBuffer | null }
  | {
      kind: "diff-hunks";
      old: ArrayBuffer | null;
      next: ArrayBuffer | null;
      maxLines: number;
      reveal: DownloadDiffReveal[];
    }
  | SourceWork
  | { kind: "pdf-info"; bytes: ArrayBuffer }
  | { kind: "doc-images"; bytes: ArrayBuffer }
  | { kind: "image-sizes"; heads: [string, ArrayBuffer][] }
  | {
      kind: "doc-metadata";
      format: "html" | "markdown";
      bytes: ArrayBuffer;
      media?: [string, string][];
      parts?: boolean;
    }
  | { kind: "note-quotes"; bytes: ArrayBuffer; quotes: string[] }
  | { kind: "line-count"; bytes: ArrayBuffer }
  | { kind: "writeup-source"; bytes: ArrayBuffer }
  | { kind: "news-patch"; bytes: ArrayBuffer; matches: { entryIndex: number; blockId: string }[] }
  | { kind: "placement-doc"; format: "html" | "markdown" | "writeup"; bytes: ArrayBuffer }
  | {
      kind: "writeup";
      ask?: boolean;
      source: WriteupInput;
      topics: TopicMeta[];
      diffTopics?: string[];
      meta?: PublishMeta;
      media: [string, string][];
      mediaPins?: ReadonlyMap<string, readonly MediaPin[]>;
      removedPinSizes?: ReadonlyMap<string, ImageSize>;
      /** Each distinct media blob's SHA-256 and its first bytes, for reading image sizes in the worker. */
      mediaHeads?: [string, ArrayBuffer][];
      docs?: DocLinks;
    }
  | {
      kind: "doc";
      path: string;
      source: ArrayBuffer;
      repoUrl?: string;
      docs?: DocLinks;
      media?: [string, string][];
      mediaSizes?: [string, ImageSize][];
      quotes?: string[];
    }
  | { kind: "resection"; path: string; bytes: ArrayBuffer; terms?: GlossaryTerm[]; quotes?: string[] }
  | { kind: "comment-md"; bodies: string[]; repoUrl?: string }
  | { kind: "code-colours"; page: string }
  | {
      kind: "changed";
      previousWriteup?: ArrayBuffer;
      nextWriteup: ArrayBuffer;
      docs: ChangeDoc[];
    }
  | {
      kind: "place";
      writeup: string | null;
      docs: Map<string, { kind: "markdown"; hash: string | null } | { kind: "html"; hash: string }>;
      sources?: Map<string, string>;
      parsedDocs?: Map<string, EncodedPlacementDoc>;
      parsedWriteup?: EncodedPlacementDoc;
      /** Importing a hidden target against the origin's stored rendering. */
      originalVerdict?: true;
      /** Complete and verify one contributor target on its creation revision. */
      contribution?: true;
      texts: Map<string, ArrayBuffer>;
      files: Map<string, SharedSides>;
      questions?: PlaceContext["questions"];
      pdfs?: PlaceContext["pdfs"];
      topics: Set<string>;
      topicText?: ReadonlyMap<string, { title: string; summary: string }>;
      threads: {
        id: string;
        target: Target;
        last: WorkLast;
        topicAnchor?: PlaceContext["topicAnchor"];
        renames: Map<string, string | null>[];
        carried?: { path: string | null; side?: "old" | "new" };
      }[];
    };
export type DocMetadata = {
  title?: string;
  headings: DocHeading[];
  /** A Markdown doc's own glossary, set once the doc is rendered. */
  terms?: GlossaryTerm[];
  parts?: string[];
  look?: HtmlLook;
  // Look before recense became the default; only for import rows from exporters that send no look.
  legacyLook?: HtmlLook;
  colorScheme?: "light";
};
export type WorkResult =
  | ({ kind: "question-markdown" } & RenderedBytes)
  | LinkResult
  | { kind: "diff-counts"; counts: { additions: number; deletions: number } | null }
  | { kind: "diff-hunks"; hunks: DownloadDiffHunk[] | null | "too-long" }
  | ({ kind: "pdf-info" } & ReturnType<typeof pdfInfo>)
  | { kind: "doc-images"; references: string[]; pdfLinks?: string[]; capped: boolean }
  | { kind: "image-sizes"; sizes: [string, ImageSize][] }
  | ({ kind: "doc-metadata" } & DocMetadata)
  | { kind: "note-quotes"; count: number; matches: Map<string, QuoteMatch> }
  | { kind: "line-count"; count: number }
  | {
      kind: "writeup-source";
      source: WriteupInput;
      meta?: PublishMeta;
      mediaPins?: MediaPinsEntry[];
      mediaPinSizes?: MediaPinSizes;
    }
  | ({ kind: "placement-doc" } & EncodedPlacementDoc)
  | ({
      kind: "writeup";
      invalidNeedsYou?: RenderEffects["invalidNeedsYou"];
      unlistedMedia?: string[];
      unlistedMediaCount?: number;
      newsIndexes?: number[];
      newsJumps?: NewsJump[];
      unmatchedQuotes?: UnmatchedQuote[];
      droppedPins?: DroppedPin[];
      mediaPinSizes?: MediaPinSizes;
    } & RenderedBytes)
  | ({ kind: "doc"; quoteMatches?: (string | null)[] } & RenderedBytes)
  | { kind: "news-patch"; bytes: ArrayBuffer }
  | SourceResult
  | { kind: "changed"; bytes: ArrayBuffer }
  | { kind: "comment-md"; html: (string | null)[] }
  | { kind: "code-colours"; colours: HtmlCodeColour[] }
  | { kind: "place"; anchor?: Target | ContributionRefusal; placements: { id: string; placement: Placement }[] };
export type RenderedBytes = {
  bytes: ArrayBuffer;
  ids: ArrayBuffer;
  count: number;
  pathDependent?: boolean;
  selfDependent?: boolean;
  /** A Markdown doc's own glossary terms, with block ids that belong to `bytes`. */
  terms?: GlossaryTerm[];
};
const decode = (bytes: ArrayBuffer) => new TextDecoder().decode(bytes);
const parse = (bytes: ArrayBuffer, format: "writeup" | "doc"): Block[] => {
  const value = JSON.parse(decode(bytes));
  return format === "writeup" ? (value as RenderedWriteup).sections.flatMap((s) => s.blocks) : (value as Block[]);
};
export function packIds(ids: string[]): ArrayBuffer {
  return new TextEncoder().encode(ids.join("\n")).buffer;
}
function previousHashes(row: ChangeDoc["previous"][number], prefix: string): Set<string> | undefined {
  if (row.format === "doc")
    return new Set(row.bytes && parse(row.bytes, "doc").map((block) => block.id.slice(prefix.length)));
  if (!row.bytes) return;
  if (row.format === "html") return new Set(decode(row.bytes).split("\n").filter(Boolean));
  try {
    const parts = storedSourceParts(JSON.parse(decode(row.bytes)));
    if (parts) return new Set(parts.map(({ hash }) => hash));
  } catch {
    return undefined;
  }
}

type PreviousView = { blob: string | null; hashes?: Set<string> };
const emptyBaseline: ReadonlySet<string> = new Set();

function baseline(own?: PreviousView, other?: PreviousView): ReadonlySet<string> | undefined {
  if (!own) return other ? other.hashes : emptyBaseline;
  if (own.hashes) return own.hashes;
  if (own.blob && own.blob === other?.blob) return other.hashes;
}

async function changedIds(work: Extract<Work, { kind: "changed" }>) {
  const changed = new Set<string>();
  const writeup = new Set(work.previousWriteup ? parse(work.previousWriteup, "writeup").map((block) => block.id) : []);
  for (const id of decode(work.nextWriteup).split("\n")) if (id && !writeup.has(id)) changed.add(id);
  for (const doc of work.docs) {
    const prefix = await docChangePrefix(doc.path);
    let rendered: PreviousView | undefined;
    let source: PreviousView | undefined;
    for (const row of doc.previous) {
      const view = { blob: row.newBlob, hashes: previousHashes(row, prefix) };
      if (row.format === "source") source = view;
      else rendered = view;
    }
    if (doc.nextIds) {
      const before = baseline(rendered, source);
      if (before)
        for (const id of decode(doc.nextIds).split("\n"))
          if (id && !before.has(id.slice(prefix.length))) changed.add(id);
    }
    if (doc.sourceHashes) {
      const before = baseline(source, rendered);
      if (!before) continue;
      const sourcePrefix = doc.divergentSource ? await docChangePrefix(doc.path, true) : prefix;
      for (const hash of decode(doc.sourceHashes).split("\n"))
        if (hash && !before.has(hash)) changed.add(sourcePrefix + hash);
    }
  }
  // JSON strings separated by newlines let the server insert bounded batches without escaping per ID.
  return new TextEncoder().encode(Array.from(changed, (id) => JSON.stringify(id)).join("\n")).buffer;
}
export function serializeRendered(value: RenderedWriteup | Block[], pathDependent = false): RenderedBytes {
  const blocks = Array.isArray(value) ? value : value.sections.flatMap((s) => s.blocks);
  return {
    bytes: new TextEncoder().encode(JSON.stringify(value)).buffer,
    ids: packIds(blocks.map(({ id }) => id)),
    count: blocks.length,
    pathDependent,
  };
}
export type Executor = (work: Work) => Promise<WorkResult>;
function serializeDoc(blocks: Block[], quotes?: string[], pathDependent?: boolean) {
  return {
    ...serializeRendered(blocks, pathDependent),
    ...(quotes ? { quoteMatches: quotes.map((quote) => matchQuoteBlock(quote, blocks) ?? null) } : {}),
  };
}
function readImageSizes(heads: [string, ArrayBuffer][] = []) {
  const sizes = new Map<string, ImageSize>();
  for (const [sha, head] of heads) {
    const size = imageSize(new Uint8Array(head));
    if (size) sizes.set(sha, size);
  }
  return sizes;
}
export const executeWork: Executor = async (work) => {
  if (
    work.kind === "link-read" ||
    work.kind === "thread-section" ||
    work.kind === "item-writeup" ||
    work.kind === "item-doc" ||
    work.kind === "item-diff" ||
    work.kind === "item-questions"
  )
    return executeLinkWork(work);
  if (work.kind === "diff-hunks")
    return {
      kind: "diff-hunks",
      hunks: downloadDiffHunks(
        work.old === null ? "" : decode(work.old),
        work.next === null ? "" : decode(work.next),
        DIFF_COUNT_TIMEOUT_MS,
        work.maxLines,
        work.reveal,
      ),
    };
  if (work.kind === "question-markdown")
    return { kind: work.kind, ...serializeRendered(await renderMarkdown(work.source, work.section, work.repoUrl)) };
  if (work.kind === "diff-counts")
    return {
      kind: "diff-counts",
      counts: diffLineCounts(work.old === null ? "" : decode(work.old), work.next === null ? "" : decode(work.next), {
        timeout: DIFF_COUNT_TIMEOUT_MS,
      }),
    };
  if (work.kind === "source") return renderSourceWork(work, packIds);
  if (work.kind === "pdf-info") return { kind: "pdf-info", ...pdfInfo(new Uint8Array(work.bytes)) };
  if (work.kind === "doc-images") return { kind: "doc-images", ...markdownImageReferences(decode(work.bytes)) };
  if (work.kind === "image-sizes") return { kind: "image-sizes", sizes: [...readImageSizes(work.heads)] };
  if (work.kind === "doc-metadata") {
    if (work.format === "html") {
      const source = stripHtmlLook(decode(work.bytes));
      const tree = parseDocHtml(source);
      const appearance = htmlLookFromTree(tree);
      return {
        kind: "doc-metadata",
        title: await inferDocTitle("html", new TextEncoder().encode(source)),
        headings: htmlHeadingsFromTree(tree),
        ...(work.parts === true ? { parts: await htmlPartHashes(tree) } : {}),
        ...(tree
          ? {
              look: appearance.look,
              legacyLook: appearance.reason === "default" && appearance.ownStyles ? "custom" : appearance.look,
            }
          : {}),
        ...(appearance.colorScheme === "light" ? { colorScheme: "light" as const } : {}),
      };
    }
    const blocks = await renderMetadataBlocks(decode(work.bytes), new Map(work.media));
    return { kind: "doc-metadata", title: markdownTitle(blocks), headings: markdownHeadings(blocks) };
  }
  if (work.kind === "note-quotes") return { kind: "note-quotes", ...matchNoteQuotes(work.bytes, work.quotes) };
  if (work.kind === "line-count") {
    // Count LF only (including CRLF): lone CR must not invent selectable lines beyond the diff's LF-based lines.
    const bytes = new Uint8Array(work.bytes);
    let count = bytes.length && bytes.at(-1) !== 10 ? 1 : 0;
    for (const byte of bytes) if (byte === 10) count++;
    return { kind: "line-count", count };
  }
  if (work.kind === "writeup-source") {
    // The source blob holds the writeup and its publish-level fields. Each schema reads its own keys.
    const json: unknown = JSON.parse(decode(work.bytes));
    const meta = PublishMeta.parse(json);
    const mediaPins = PublishRequest.shape.mediaPins.safeParse(
      json && typeof json === "object" && "mediaPins" in json ? json.mediaPins : undefined,
    );
    const mediaPinSizes =
      json && typeof json === "object" && "mediaPinSizes" in json
        ? MediaPinSizes.safeParse(json.mediaPinSizes).data
        : undefined;
    return {
      kind: "writeup-source",
      source: WriteupInput.parse(json),
      ...(Object.keys(meta).length ? { meta } : {}),
      ...(mediaPins.data?.length ? { mediaPins: mediaPins.data } : {}),
      ...(mediaPinSizes?.length ? { mediaPinSizes } : {}),
    };
  }
  if (work.kind === "news-patch") {
    const writeup = JSON.parse(decode(work.bytes)) as RenderedWriteup;
    for (const { entryIndex, blockId } of work.matches) {
      const entry = writeup.newInRevision?.[entryIndex];
      if (entry) entry.blockId = blockId;
    }
    return { kind: "news-patch", bytes: new TextEncoder().encode(JSON.stringify(writeup)).buffer };
  }
  if (work.kind === "placement-doc") {
    const doc: PlacementDoc =
      work.format === "html"
        ? { kind: "html", text: docText(decode(work.bytes)) }
        : { kind: "markdown", blocks: parse(work.bytes, work.format === "writeup" ? "writeup" : "doc") };
    const encoder = new TextEncoder();
    const textBytes =
      doc.kind === "html"
        ? encoder.encode(doc.text ?? "").byteLength
        : doc.blocks.reduce((total, block) => total + encoder.encode(block.text).byteLength, 0);
    const bytes = encoder.encode(JSON.stringify(doc)).buffer;
    return { kind: "placement-doc", bytes, textBytes, encodedBytes: bytes.byteLength };
  }
  if (work.kind === "writeup") {
    const effects: RenderEffects = {};
    const mediaSizes = readImageSizes(work.mediaHeads);
    const mediaPinSizes: MediaPinSizes = [];
    for (const [path, sha] of work.media) {
      if (!work.mediaPins?.has(path)) continue;
      const size = mediaSizes.get(sha) ?? work.removedPinSizes?.get(path);
      if (size) mediaPinSizes.push({ path, ...size });
    }
    const rendered = work.ask
      ? { ...work.meta, sections: [] }
      : await renderWriteup(work.source, work.topics, {
          ...work.meta,
          diffTopics: new Set(work.diffTopics ?? []),
          media: new Map(work.media),
          mediaSizes,
          mediaPins: work.mediaPins,
          removedPinSizes: work.removedPinSizes,
          docs: work.docs,
          effects,
        });
    const unlistedMedia = [...(effects.unlistedMedia ?? [])];
    return {
      kind: "writeup",
      ...serializeRendered(rendered, effects.docBaseUsed),
      ...(effects.invalidNeedsYou && { invalidNeedsYou: effects.invalidNeedsYou }),
      // Bound cloned paths while retaining the exact count for the CLI diagnostic.
      unlistedMedia: unlistedMedia.slice(0, 20),
      unlistedMediaCount: unlistedMedia.length,
      newsIndexes: (effects.newsIndexes ?? []).slice(0, LIMITS.newInRevisionItems),
      newsJumps: (effects.newsJumps ?? []).slice(0, LIMITS.newInRevisionItems),
      droppedPins: (effects.droppedPins ?? []).slice(0, LIMITS.mediaPerRevision * LIMITS.pinsPerImage),
      ...(mediaPinSizes.length ? { mediaPinSizes } : {}),
      unmatchedQuotes: (effects.unmatchedQuotes ?? []).slice(0, LIMITS.newInRevisionItems),
    };
  }
  if (work.kind === "doc") {
    const effects: RenderEffects = {};
    const blocks = await renderDoc(
      decode(work.source),
      work.path,
      work.repoUrl,
      work.docs,
      effects,
      new Map(work.media),
      new Map(work.mediaSizes),
    );
    return {
      kind: "doc",
      ...serializeDoc(blocks, work.quotes, effects.docBaseUsed),
      selfDependent: effects.docPathUsed,
      ...(effects.terms?.length ? { terms: effects.terms } : {}),
    };
  }
  if (work.kind === "code-colours") return { kind: "code-colours", colours: await htmlCodeColours(work.page) };
  if (work.kind === "comment-md") {
    // One failing comment gives null for that comment alone.
    const html: (string | null)[] = [];
    for (const body of work.bodies) {
      const rendered = await renderCommentHtml(body, work.repoUrl).catch(() => null);
      // Reference links can multiply a short body; a result this large is not sent to the main thread.
      html.push(rendered !== null && rendered.length > COMMENT_HTML_CHARS ? null : rendered);
    }
    return { kind: "comment-md", html };
  }
  if (work.kind === "resection") {
    const before = parse(work.bytes, "doc");
    const after = resectionBlocks(before, `doc-${await blockHash(work.path)}`);
    // Block ids change with the section, so the terms follow their blocks by position.
    const moved = new Map(before.map((block, index) => [block.id as string, after[index]?.id as string]));
    const terms = (work.terms ?? []).flatMap((term) => {
      const blockId = moved.get(term.blockId);
      return blockId === undefined ? [] : [{ ...term, blockId }];
    });
    return {
      kind: "doc",
      ...serializeDoc(after, work.quotes),
      ...(terms.length ? { terms } : {}),
    };
  }
  if (work.kind === "changed") return { kind: "changed", bytes: await changedIds(work) };
  const parsed = new Map<ArrayBuffer, PlacementDoc>();
  const placementDoc = ({ bytes }: EncodedPlacementDoc): PlacementDoc => {
    let doc = parsed.get(bytes);
    if (!doc) {
      doc = JSON.parse(decode(bytes)) as PlacementDoc;
      parsed.set(bytes, doc);
    }
    return doc;
  };
  const docs: PlaceContext["docs"] = new Map();
  for (const [path, encoded] of work.parsedDocs ?? []) docs.set(path, placementDoc(encoded));
  const decoded = new Map<string, string>();
  const text = (hash: string) => {
    const cached = decoded.get(hash);
    if (cached !== undefined) return cached;
    const source = work.texts.get(hash);
    if (source === undefined) throw new Error("Missing placement text");
    const value = decode(source);
    decoded.set(hash, value);
    return value;
  };
  const sourceText = (hash: string) => {
    const bytes = work.texts.get(hash);
    if (!bytes) throw new Error("Missing source text");
    return decodeText(new Uint8Array(bytes));
  };
  const sources = new Map([...(work.sources ?? [])].map(([path, hash]) => [path, { text: sourceText(hash), hash }]));
  const sides = (value: SharedSides, source = false): FileSides =>
    ({
      ...(value.oldHash ? { oldHash: value.oldHash, oldText: text(value.oldHash) } : {}),
      ...(value.newHash
        ? { newHash: value.newHash, newText: source ? sourceText(value.newHash) : text(value.newHash) }
        : {}),
    }) as FileSides;
  const htmlTexts = new Map<string, string | null>();
  for (const [path, doc] of work.docs) {
    if (doc.kind === "html") {
      if (!htmlTexts.has(doc.hash)) htmlTexts.set(doc.hash, docText(text(doc.hash)));
      docs.set(path, { kind: "html", text: htmlTexts.get(doc.hash) ?? null });
    } else
      docs.set(path, {
        kind: "markdown",
        blocks: doc.hash ? parse(work.texts.get(doc.hash) ?? new ArrayBuffer(0), "doc") : [],
      });
  }
  const parsedWriteup = work.parsedWriteup ? placementDoc(work.parsedWriteup) : undefined;
  const writeup =
    parsedWriteup?.kind === "markdown"
      ? parsedWriteup.blocks
      : work.writeup
        ? parse(work.texts.get(work.writeup) ?? new ArrayBuffer(0), "writeup")
        : [];
  const files = new Map([...work.files].map(([path, value]) => [path, sides(value)]));
  const context = { writeup, docs, sources, files, topics: work.topics, topicText: work.topicText };
  if (work.contribution && work.threads.length !== 1) throw new Error("Expected one contribution target");
  const first = work.threads[0];
  const anchor = work.contribution && first ? contributionAnchor(first.target, context) : undefined;
  if (typeof anchor === "string") return { kind: "place", anchor, placements: [] };
  return {
    kind: "place",
    ...(anchor && { anchor }),
    placements: work.threads.map((thread) => {
      if (work.originalVerdict && thread.target.kind === "writeup-span") {
        const { target } = thread;
        const block = writeup.find((block) => block.id === target.blockId);
        // Same-id diagrams and charts normally place the whole block without checking the quote.
        const placement: Placement =
          block && normalizeText(block.text).includes(target.quote)
            ? placeSpan([block], target)
            : { status: "unplaced", reason: "block-gone" };
        return { id: thread.id, placement };
      }
      if (thread.target.kind !== "question" && "path" in thread.target && thread.carried?.path === null)
        return { id: thread.id, placement: { status: "unplaced" as const, reason: "file-gone" as const } };
      const target =
        anchor ??
        ("path" in thread.target && thread.carried?.path
          ? { ...thread.target, path: thread.carried.path }
          : thread.target);
      const location = thread.last?.location;
      const carriedLocation =
        location && "path" in location && thread.carried?.path ? { ...location, path: thread.carried.path } : location;
      return {
        id: thread.id,
        placement: placeThread(target, {
          ...context,
          questions: work.questions,
          pdfs: work.pdfs,
          topicAnchor: thread.topicAnchor,
          last:
            thread.last && carriedLocation
              ? {
                  location: carriedLocation,
                  sides: thread.last.sides
                    ? sides(thread.last.sides, thread.target.kind === "source-lines")
                    : undefined,
                }
              : null,
          renamedFrom: thread.renames.length === 1 ? (thread.renames[0] ?? new Map()) : composeRenames(thread.renames),
        }),
      };
    }),
  };
};
