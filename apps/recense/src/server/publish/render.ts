import {
  docViewOf,
  filledPublishMeta,
  type GlossaryTerm,
  IMAGE_EXTENSIONS,
  isPdfPath,
  isRenderedHtmlDoc,
  LIMITS,
  type MediaPinSizes,
  type MissedTarget,
  mediaExtension,
  OTHER_TOPIC,
  type PublishRequest,
  publishItemKind,
} from "@recense/contract";
import {
  cleanDocTitle,
  type DocLinks,
  decodeText,
  HIGHLIGHT_SOURCE_BYTES,
  HIGHLIGHT_SOURCE_REVISION_BYTES,
  headingLookups,
  shebangLanguage,
  sourceLanguage,
} from "@recense/core";
import { ApiError } from "../http/errors.ts";
import { yieldToLoop } from "../pacing.ts";
import { WorkTimeout } from "./executor.ts";
import { IMAGE_HEAD_BYTES, type ImageSize } from "./image-size.ts";
import { checkPublishSignal } from "./lifecycle.ts";
import { docChangePrefix } from "./source-parts.ts";
import {
  chargeHtmlParts as chargeHtmlPartCount,
  type HtmlPartBudget,
  sourceCacheKey,
  sourceRenderer,
} from "./source-render.ts";
import type { DocMetadata, Executor, WorkResult } from "./work.ts";

export type { HtmlPartBudget } from "./source-render.ts";

export function chargeHtmlParts(budgets: readonly HtmlPartBudget[], own: DocMetadata): string[] | undefined {
  if (own.parts && !chargeHtmlPartCount(budgets, own.parts.length)) delete own.parts;
  return own.parts;
}

function imageHashes(media: [string, string][]) {
  return media.filter(([path]) => IMAGE_EXTENSIONS.has(mediaExtension(path))).map(([, sha]) => sha);
}

/** Publish checks this source before reading images, then stores it with any measured pin sizes. */
export function writeupSourceJson(input: PublishRequest, mediaPinSizes?: MediaPinSizes) {
  const mediaPins = input.mediaPins?.length ? input.mediaPins : undefined;
  return JSON.stringify({ ...input.writeup, ...filledPublishMeta(input), mediaPins, mediaPinSizes });
}

export async function renderRevision(
  input: PublishRequest,
  execute: Executor,
  read: (hash: string) => Promise<ArrayBuffer>,
  readHead: (hash: string) => Promise<ArrayBuffer>,
  put: (bytes: Buffer) => Promise<string>,
  signal?: AbortSignal,
  onRendered?: (bytes: number) => void,
  options: {
    needsYouQuestions?: boolean;
    refuseUnlistedMedia?: boolean;
    writeupSourceLimit?: number;
    htmlParts?: HtmlPartBudget;
    removedMedia?: ReadonlyMap<string, string>;
    mediaPinSizes?: MediaPinSizes;
  } = {},
) {
  const assets = new Map(input.files.filter((file) => file.role === "asset").map((file) => [file.path, file.newBlob]));
  const mediaByDoc = new Map<string, [string, string][]>();
  for (const file of input.files) {
    if (file.role !== "doc" || docViewOf(file) === "source" || isRenderedHtmlDoc(file)) continue;
    const folder = file.path.slice(0, file.path.lastIndexOf("/") + 1);
    const media: [string, string][] = [];
    for (const path of file.assets ?? []) {
      const sha = assets.get(path);
      if (sha) media.push([path.slice(folder.length), sha]);
    }
    mediaByDoc.set(file.path, media);
  }
  // Two passes let forward links resolve headings before any writeup/doc is rendered.
  // The worker parses hostile sources; only bounded metadata crosses back to the server.
  const sourceMetadata = new Map<string, DocMetadata>();
  const sourceBlobs = new Map<string, string>();
  const metadata = new Map<string, DocMetadata>();
  const htmlParts = new Map<string, string[]>();
  const renderedDocs = new Map<string, PublishRequest["files"][number]>();
  const metadataCache = new Map<string, DocMetadata>();
  const failedMetadata = new Set<string>();
  const unrendered: string[] = [];
  let metadataBytes = 0;
  const revisionBudget = { count: 0, exhausted: false, limit: LIMITS.htmlPartsPerRevision };
  const htmlPartBudgets = [revisionBudget, ...(options.htmlParts ? [options.htmlParts] : [])];
  for (const file of input.files) {
    checkPublishSignal(signal);
    if (file.role !== "doc") continue;
    const source = docViewOf(file) === "source";
    const format = isRenderedHtmlDoc(file) ? "html" : "markdown";
    if (!source) renderedDocs.set(file.path, file);
    const media = mediaByDoc.get(file.path);
    // Exhaustion never resets within this call, so the cache key need not include the parts request.
    const key = JSON.stringify([format, file.newBlob, media]);
    let own = source ? { headings: [] } : metadataCache.get(key);
    if (!own) {
      own = { headings: [] };
      if (file.newBlob && !source)
        try {
          const result = await execute({
            kind: "doc-metadata",
            format,
            bytes: await read(file.newBlob),
            media,
            parts: format === "html" && !htmlPartBudgets.some((budget) => budget.exhausted),
          });
          if (result.kind !== "doc-metadata") throw new Error("wrong result");
          own = {
            title: result.title,
            headings: result.headings,
            parts: result.parts,
            look: result.look,
            legacyLook: result.legacyLook,
            colorScheme: result.colorScheme,
          };
        } catch {
          checkPublishSignal(signal);
          failedMetadata.add(key);
        }
      metadataCache.set(key, own);
    }
    if (format === "html" && failedMetadata.has(key)) unrendered.push(file.path);
    const parts = format === "html" ? chargeHtmlParts(htmlPartBudgets, own) : undefined;
    const doc = {
      title:
        cleanDocTitle(file.title ?? "") || own.title || cleanDocTitle(file.path.split("/").at(-1) ?? "") || "Document",
      headings: own.headings,
      ...(parts !== undefined ? { parts } : {}),
      ...(format === "html" && own.look ? { look: own.look } : {}),
      ...(format === "html" && own.legacyLook ? { legacyLook: own.legacyLook } : {}),
      ...(format === "html" && own.colorScheme ? { colorScheme: own.colorScheme } : {}),
    };
    const size = Buffer.byteLength(JSON.stringify(doc));
    metadataBytes += size;
    onRendered?.(size);
    if (metadataBytes > LIMITS.renderedBytesPerRevision) throw new ApiError("too_large");
    (source ? sourceMetadata : metadata).set(file.path, doc);
    if (format === "html" && doc.parts !== undefined) {
      const prefix = await docChangePrefix(file.path);
      htmlParts.set(
        file.path,
        doc.parts.map((hash) => `${prefix}${hash}`),
      );
    }
    await yieldToLoop("publish-render");
  }
  const lookupCache = new Map<DocMetadata["headings"], ReadonlyMap<string, string>>();
  const docs = new Map<string, ReadonlyMap<string, string>>() satisfies DocLinks;
  const pdfMetadata = new Map<string, { title: string | null; pages: number | null }>();
  let lookupBytes = 0;
  for (const [path, doc] of metadata) {
    checkPublishSignal(signal);
    let names = lookupCache.get(doc.headings);
    if (!names) {
      names = headingLookups(doc.headings);
      for (const [name, id] of names) {
        lookupBytes += Buffer.byteLength(name) + Buffer.byteLength(id) + 32;
        if (lookupBytes > LIMITS.headingLookupBytesPerRevision) throw new ApiError("too_large");
      }
      lookupCache.set(doc.headings, names);
    }
    docs.set(path, names);
    await yieldToLoop("publish-render");
  }
  const media: [string, string][] = [];
  const declaredTopics = new Set(input.topics.map((topic) => topic.slug));
  const diffTopics = new Set<string>();
  for (const file of input.files) {
    if (file.role === "diff" && file.topic && file.topic !== OTHER_TOPIC.slug && declaredTopics.has(file.topic))
      diffTopics.add(file.topic);
    if (file.role !== "asset" || file.parent !== undefined) continue;
    if (!file.newBlob) {
      const removed = options.removedMedia?.get(file.path);
      if (removed) media.push([file.path, removed]);
      continue;
    }
    if (!isPdfPath(file.path)) {
      media.push([file.path, file.newBlob]);
      continue;
    }
    docs.set(file.path, new Map());
    if (pdfMetadata.has(file.newBlob)) continue;
    const bytes = await read(file.newBlob);
    try {
      const result = await execute({ kind: "pdf-info", bytes });
      if (result.kind === "pdf-info") pdfMetadata.set(file.newBlob, { title: result.title, pages: result.pages });
    } catch {
      checkPublishSignal(signal);
      // A timeout leaves the resource available without metadata.
      pdfMetadata.set(file.newBlob, { title: null, pages: null });
    }
  }
  // Writeup media stays on its bounded head path (at most 50 images).
  const writeupHeads = new Map<string, ArrayBuffer>();
  for (const sha of new Set(imageHashes(media.filter(([path]) => !options.removedMedia?.has(path))))) {
    checkPublishSignal(signal);
    const head = await readHead(sha);
    writeupHeads.set(sha, head.byteLength > IMAGE_HEAD_BYTES ? head.slice(0, IMAGE_HEAD_BYTES) : head);
    await yieldToLoop("publish-render");
  }
  // Docs retain sizes only. Transfer and release each bounded batch before reading the next.
  const imageSizes = new Map<string, ImageSize>();
  const batchLimit = 16 * 1024 * 1024;
  let batch: [string, ArrayBuffer][] = [];
  let batchBytes = 0;
  const flushSizes = async () => {
    if (!batch.length) return;
    try {
      const result = await execute({ kind: "image-sizes", heads: batch });
      if (result.kind !== "image-sizes") throw new Error("wrong result");
      for (const [sha, size] of result.sizes) imageSizes.set(sha, size);
    } catch {
      checkPublishSignal(signal);
      // Images still render without dimensions when the size worker fails.
    } finally {
      batch = [];
      batchBytes = 0;
    }
  };
  const docImages = new Set([...mediaByDoc.values()].flatMap(imageHashes));
  for (const sha of docImages) {
    checkPublishSignal(signal);
    if (batchBytes + IMAGE_HEAD_BYTES > batchLimit) await flushSizes();
    try {
      const head = writeupHeads.get(sha)?.slice(0) ?? (await readHead(sha));
      const bounded = head.byteLength > IMAGE_HEAD_BYTES ? head.slice(0, IMAGE_HEAD_BYTES) : head;
      batch.push([sha, bounded]);
      batchBytes += bounded.byteLength;
    } catch {
      checkPublishSignal(signal);
      // A failed head read leaves this image renderable without dimensions.
    }
    await yieldToLoop("publish-render");
  }
  await flushSizes();
  const mediaHeads = [...writeupHeads];
  writeupHeads.clear();
  const pinsByPath = input.mediaPins?.length
    ? new Map(input.mediaPins.map(({ path, pins }) => [path, pins]))
    : undefined;
  // Keep the fallback path-specific. Even the same hash can occur on a live asset.
  const removedPinSizes = new Map<string, ImageSize>();
  for (const { path, width, height } of options.mediaPinSizes ?? []) {
    if (options.removedMedia?.has(path) && pinsByPath?.has(path)) removedPinSizes.set(path, { width, height });
  }
  let rendered: Extract<WorkResult, { kind: "writeup" }>;
  try {
    const result = await execute({
      kind: "writeup",
      ask: publishItemKind(input) === "ask",
      source: input.writeup,
      topics: input.topics,
      diffTopics: [...diffTopics],
      meta: filledPublishMeta(input),
      media,
      mediaHeads,
      mediaPins: pinsByPath,
      removedPinSizes: removedPinSizes.size ? removedPinSizes : undefined,
      docs,
    });
    if (result.kind !== "writeup") throw new Error("wrong result");
    rendered = result;
  } catch (error) {
    checkPublishSignal(signal);
    if (error instanceof WorkTimeout) throw new ApiError("too_large", "writeup_timeout");
    throw new ApiError("invalid_request", "writeup_failed");
  }
  if (options.needsYouQuestions && rendered.invalidNeedsYou)
    throw new ApiError("invalid_request", { kind: "needs_you_text", ...rendered.invalidNeedsYou });
  const unlistedMedia = rendered.unlistedMedia ?? [];
  const { newsIndexes = [], newsJumps = [] } = rendered;
  const docQuotes = newsIndexes.flatMap((index, entryIndex) => {
    const item = input.writeup.newInRevision?.[index];
    return item?.doc && item.quote ? [{ path: item.doc, quote: item.quote, entryIndex, index }] : [];
  });
  const quotesByPath = Map.groupBy(docQuotes, (line) => line.path);
  const matches: { entryIndex: number; blockId: string }[] = [];
  if (options.refuseUnlistedMedia && unlistedMedia.length) throw new ApiError("invalid_request", "media_unlisted");
  const markdownBlocks = new Map<string, { ids: ArrayBuffer; count: number }>();
  const renderedBytes = Buffer.from(rendered.bytes);
  onRendered?.(renderedBytes.length);
  let count = rendered.count;
  let bytes = renderedBytes.length + metadataBytes;
  if (count > LIMITS.blocksPerRevision || bytes > LIMITS.renderedBytesPerRevision)
    throw new ApiError("too_large", "writeup_blocks");
  // Yield after charging the writeup and before serializing its source blob.
  await yieldToLoop("publish-render");
  checkPublishSignal(signal);
  const writeupSource = Buffer.from(writeupSourceJson(input, rendered.mediaPinSizes));
  if (options.writeupSourceLimit !== undefined && writeupSource.length > options.writeupSourceLimit)
    throw new ApiError("too_large");
  const sourceBlob = await put(writeupSource);
  const cache = new Map<string, string | null>();
  const folderCache = new Map<string, string>();
  const docBlobs = new Map<string, string>();
  // Terms belong to a stored blob: same blocks, same terms. A resection rewrites both together.
  const termsByBlob = new Map<string, GlossaryTerm[]>();
  const skipped = new Set<PublishRequest["files"][number]>();
  const markUnrendered = (file: PublishRequest["files"][number]) => {
    skipped.add(file);
    const doc = metadata.get(file.path);
    if (doc) {
      doc.headings = [];
      delete doc.terms;
    }
  };
  const sourceCounts = new Map<string, { lines: number; bytes: number; shebang: ReturnType<typeof shebangLanguage> }>();
  const sourceHashes = new Map<string, { hashes: ArrayBuffer; view: "joined" | "divergent" | "alone" }>();
  const sourceCache = new Map<string, { blob: string; linesBytes: number; count: number; ids: ArrayBuffer } | null>();
  const renderSource = sourceRenderer(execute, read, { docs, repoUrl: input.repoUrl, mediaByDoc, imageSizes, signal });
  let sourceLines = 0;
  let sourceBytes = 0;
  let highlightBytes = 0;
  let exhausted = false;
  const renderedTwin = (source: PublishRequest["files"][number]) => {
    const rendered = renderedDocs.get(source.path);
    return rendered?.newBlob && rendered.newBlob === source.newBlob ? rendered : undefined;
  };
  const renderOrder = new Set<PublishRequest["files"][number]>();
  for (const file of input.files) {
    if (file.role !== "doc" || !file.newBlob || isRenderedHtmlDoc(file)) continue;
    const twin = docViewOf(file) === "source" ? renderedTwin(file) : undefined;
    if (twin && !isRenderedHtmlDoc(twin)) renderOrder.add(twin);
    renderOrder.add(file);
  }
  for (const file of renderOrder) {
    checkPublishSignal(signal);
    if (!file.newBlob) continue;
    if (docViewOf(file) === "source") {
      const twin = renderedTwin(file);
      const markdownTwin = twin && !isRenderedHtmlDoc(twin);
      const linesOnlyTwin = markdownTwin && !markdownBlocks.has(file.path);
      if (exhausted && !linesOnlyTwin) {
        skipped.add(file);
        continue;
      }
      let key: string | undefined;
      let chargedParts = 0;
      try {
        let content: ArrayBuffer | undefined;
        let size = sourceCounts.get(file.newBlob);
        if (!size) {
          content = await read(file.newBlob);
          const text = decodeText(new Uint8Array(content));
          let lines = text.length && !text.endsWith("\n") ? 1 : 0;
          for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) lines++;
          size = { lines, bytes: Buffer.byteLength(text), shebang: shebangLanguage(text) };
          sourceCounts.set(file.newBlob, size);
        }
        if (
          sourceLines + size.lines > LIMITS.sourceLinesPerRevision ||
          sourceBytes + size.bytes > LIMITS.sourceBytesPerRevision
        ) {
          skipped.add(file);
          continue;
        }
        const pathLanguage = sourceLanguage(file.path);
        const language = pathLanguage === "text" ? (size.shebang ?? "text") : pathLanguage;
        const highlight =
          language !== "text" &&
          size.bytes <= HIGHLIGHT_SOURCE_BYTES &&
          highlightBytes + size.bytes <= HIGHLIGHT_SOURCE_REVISION_BYTES;
        let maxCount: number | undefined;
        if (twin) maxCount = markdownTwin ? markdownBlocks.get(file.path)?.count : htmlParts.get(file.path)?.length;
        else if ((language === "md" || language === "html") && !htmlPartBudgets.some((budget) => budget.exhausted))
          maxCount = Math.min(...htmlPartBudgets.map((budget) => budget.limit - budget.count));
        key = sourceCacheKey(file.path, language, file.newBlob, highlight, maxCount !== undefined);
        const shared = sourceCache.get(key);
        if (shared === null) {
          skipped.add(file);
          continue;
        }
        // Charge before dispatch: failed/timed-out work consumes the budget too.
        // Successful aliases still count per row, even when reusing cached tokens.
        if (highlight) highlightBytes += size.bytes;
        const output = shared ?? (await renderSource(file.path, file.newBlob, highlight, maxCount, content));
        onRendered?.(output.linesBytes);
        if (bytes + output.linesBytes > LIMITS.renderedBytesPerRevision) {
          exhausted = true;
          skipped.add(file);
          continue;
        }
        bytes += output.linesBytes;
        sourceLines += size.lines;
        sourceBytes += size.bytes;
        await yieldToLoop("publish-render");
        checkPublishSignal(signal);
        // HTML twins were charged in metadata. Each Markdown twin part matches a rendered block
        // already charged to blocksPerRevision and the import limits. Other source parts charge here.
        const fits =
          maxCount !== undefined && (twin !== undefined || chargeHtmlPartCount(htmlPartBudgets, output.count));
        if (fits && !twin) chargedParts = output.count;
        // Even an empty parts array adds bytes to the lines-only JSON. Cached entries use separate keys.
        const hasParts = "blob" in output ? maxCount !== undefined : output.bytes.byteLength > output.linesBytes;
        const keep = fits && hasParts;
        let blob: string;
        if ("blob" in output && (keep || !hasParts)) blob = output.blob;
        else {
          const json = Buffer.from("blob" in output ? await read(output.blob) : output.bytes);
          // On overflow the worker returns lines alone. A cached alias may still include parts.
          const stored = keep ? json : json.subarray(0, output.linesBytes);
          if (stored.length < json.length) stored[stored.length - 1] = 0x7d;
          blob = await put(stored);
        }
        sourceBlobs.set(file.path, blob);
        if (keep) {
          const view = twin ? "joined" : renderedDocs.has(file.path) ? "divergent" : "alone";
          sourceHashes.set(file.path, { hashes: output.ids, view });
        }
        if (!keep) key = sourceCacheKey(file.path, language, file.newBlob, highlight, false);
        sourceCache.set(key, {
          blob,
          linesBytes: output.linesBytes,
          count: keep ? output.count : 0,
          ids: keep ? output.ids : new ArrayBuffer(0),
        });
      } catch (error) {
        for (const budget of htmlPartBudgets) budget.count -= chargedParts;
        checkPublishSignal(signal);
        if (error instanceof ApiError) throw error;
        if (key) sourceCache.set(key, null);
        skipped.add(file);
      }
      continue;
    }
    if (exhausted) {
      markUnrendered(file);
      continue;
    }
    let result: Extract<WorkResult, { kind: "doc" }>;
    const folder = file.path.slice(0, file.path.lastIndexOf("/") + 1);
    const docMedia = mediaByDoc.get(file.path) ?? [];
    const cacheKey = JSON.stringify([file.newBlob, docMedia]);
    const folderKey = JSON.stringify([cacheKey, folder]);
    const source = cache.get(cacheKey);
    const shared = source === undefined ? folderCache.get(folderKey) : source;
    if (shared === null) {
      markUnrendered(file);
      continue;
    }
    const lines = quotesByPath.get(file.path);
    const quotes = lines && [...new Set(lines.map((line) => line.quote))];
    try {
      const rendered = await execute(
        shared === undefined
          ? {
              kind: "doc",
              path: file.path,
              ...(quotes && { quotes }),
              source: await read(file.newBlob),
              repoUrl: input.repoUrl,
              docs,
              media: docMedia,
              mediaSizes: [...new Set(docMedia.map(([, sha]) => sha))].flatMap((sha): [string, ImageSize][] => {
                const size = imageSizes.get(sha);
                return size ? [[sha, size]] : [];
              }),
            }
          : {
              kind: "resection",
              path: file.path,
              bytes: await read(shared),
              terms: termsByBlob.get(shared),
              ...(quotes && { quotes }),
            },
      );
      if (rendered.kind !== "doc") throw new Error("wrong result");
      result = rendered;
    } catch {
      checkPublishSignal(signal);
      // A source with this image map that fails once stays unrendered in every folder.
      cache.set(cacheKey, null);
      markUnrendered(file);
      continue;
    }
    const json = Buffer.from(result.bytes);
    const termsBytes = result.terms ? Buffer.byteLength(JSON.stringify(result.terms)) : 0;
    onRendered?.(json.length + termsBytes);
    if (
      count + result.count > LIMITS.blocksPerRevision ||
      bytes + json.length + termsBytes > LIMITS.renderedBytesPerRevision
    ) {
      exhausted = true;
      markUnrendered(file);
      continue;
    }
    count += result.count;
    bytes += json.length + termsBytes;
    await yieldToLoop("publish-render");
    checkPublishSignal(signal);
    const blob = await put(json);
    docBlobs.set(file.path, blob);
    if (lines && quotes && result.quoteMatches) {
      for (const { entryIndex, quote } of lines) {
        const blockId = result.quoteMatches[quotes.indexOf(quote)];
        if (blockId) matches.push({ entryIndex, blockId });
      }
    }
    if (result.terms?.length) {
      termsByBlob.set(blob, result.terms);
      const own = metadata.get(file.path);
      if (own) own.terms = result.terms;
    }
    if (shared === undefined) {
      if (!result.pathDependent) cache.set(cacheKey, blob);
      else if (!result.selfDependent) folderCache.set(folderKey, blob);
    }
    markdownBlocks.set(file.path, { ids: result.ids, count: result.count });
  }
  let writeupBytes = renderedBytes;
  if (matches.length) {
    await yieldToLoop("publish-render");
    checkPublishSignal(signal);
    let patched: ArrayBuffer | undefined;
    try {
      // Transfer a copy so a worker timeout can still fall back to the original writeup.
      const result = await execute({ kind: "news-patch", bytes: rendered.bytes.slice(0), matches });
      if (result.kind === "news-patch") patched = result.bytes;
    } catch {
      checkPublishSignal(signal);
    }
    if (patched) {
      const extra = patched.byteLength - renderedBytes.length;
      if (bytes + extra <= LIMITS.renderedBytesPerRevision) {
        writeupBytes = Buffer.from(patched);
        onRendered?.(extra);
      }
    }
  }
  await yieldToLoop("publish-render");
  checkPublishSignal(signal);
  const renderedBlob = await put(writeupBytes);
  // Report render failures in manifest order, after the HTML metadata failures.
  for (const file of input.files) if (skipped.has(file)) unrendered.push(file.path);
  const matchedEntries = new Set(matches.map(({ entryIndex }) => entryIndex));
  const missedDocs = docQuotes
    .filter(({ entryIndex }) => !matchedEntries.has(entryIndex))
    .map(({ index, entryIndex }): MissedTarget => ({ index, target: "doc", jump: newsJumps[entryIndex] ?? "none" }));
  const threadLines = newsIndexes.flatMap((index, entryIndex) => {
    const thread = input.writeup.newInRevision?.[index]?.thread;
    return thread === undefined ? [] : [{ index, thread, jump: newsJumps[entryIndex] ?? "none" }];
  });
  return {
    bytes: bytes + writeupBytes.length - renderedBytes.length,
    pdfMetadata,
    writeupIds: rendered.ids,
    markdownBlocks,
    sourceHashes,
    htmlParts,
    renderedBlob,
    sourceBlob,
    docBlobs,
    count,
    unrendered,
    unlistedMedia,
    unmatchedQuotes: rendered.unmatchedQuotes ?? [],
    droppedPins: rendered.droppedPins ?? [],
    missedDocs,
    threadLines,
    metadata,
    sourceMetadata,
    sourceBlobs,
  };
}
