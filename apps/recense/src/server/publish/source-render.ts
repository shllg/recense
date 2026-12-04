import { LIMITS } from "@recense/contract";
import { type DocLinks, sourceLanguage } from "@recense/core";
import { ApiError } from "../http/errors.ts";
import { yieldToLoop } from "../pacing.ts";
import type { ImageSize } from "./image-size.ts";
import { checkPublishSignal } from "./lifecycle.ts";
import type { SourceResult, SourceWork } from "./source-work.ts";
import type { Executor } from "./work.ts";

export type HtmlPartBudget = { count: number; exhausted: boolean; limit: number };

export function chargeHtmlParts(budgets: readonly HtmlPartBudget[], count: number): boolean {
  for (const budget of budgets) {
    if (budget.count + count > budget.limit) budget.exhausted = true;
  }
  if (budgets.some((budget) => budget.exhausted)) return false;
  for (const budget of budgets) budget.count += count;
  return true;
}

/** Source lines have already been charged. Only the optional parts compete for what remains. */
export async function storeSourceParts(
  pending: ReadonlyMap<string, SourceResult>,
  budget: { count: number; bytes: number },
  htmlBudgets: readonly HtmlPartBudget[],
  storage: {
    put: (bytes: Buffer) => Promise<string>;
    sourceBlobs: Map<string, string>;
    unrendered: string[];
    onRendered?: (bytes: number) => void;
    signal?: AbortSignal;
  },
) {
  const sourceIds = new Map<string, ArrayBuffer>();
  for (const [path, result] of pending) {
    await yieldToLoop("publish-render");
    checkPublishSignal(storage.signal);
    const extraBytes = result.bytes.byteLength - result.linesBytes;
    const html = sourceLanguage(path) === "html";
    let keep =
      budget.count + result.count <= LIMITS.blocksPerRevision &&
      budget.bytes + extraBytes <= LIMITS.renderedBytesPerRevision &&
      (!html || chargeHtmlParts(htmlBudgets, result.count));
    if (keep && storage.onRendered) {
      try {
        storage.onRendered(extraBytes);
      } catch (error) {
        if (!(error instanceof ApiError) || error.code !== "too_large") throw error;
        if (html) for (const budget of htmlBudgets) budget.count -= result.count;
        keep = false;
      }
    }
    let json = Buffer.from(result.bytes);
    if (!keep) {
      // The worker appended the parts member just before the closing brace of the lines-only JSON.
      json = Buffer.from(json.subarray(0, result.linesBytes));
      json[json.length - 1] = 0x7d;
    }
    try {
      storage.sourceBlobs.set(path, await storage.put(json));
    } catch (error) {
      checkPublishSignal(storage.signal);
      if (error instanceof ApiError) throw error;
      if (keep) {
        storage.onRendered?.(-extraBytes);
        if (html) for (const budget of htmlBudgets) budget.count -= result.count;
      }
      storage.unrendered.push(path);
      continue;
    }
    if (keep) {
      budget.bytes += extraBytes;
      budget.count += result.count;
      if (result.count) sourceIds.set(path, result.ids);
    }
  }
  return sourceIds;
}

export function sourceCacheKey(path: string, language: string, hash: string, highlight: boolean) {
  const key = `${language}:${hash}:${highlight}`;
  return language === "md" || language === "html" ? `${key}:${path}` : key;
}

export function sourceRenderer(
  execute: Executor,
  read: (hash: string) => Promise<ArrayBuffer>,
  context: {
    docs: DocLinks;
    repoUrl?: string;
    mediaByDoc: ReadonlyMap<string, [string, string][]>;
    imageSizes: ReadonlyMap<string, ImageSize>;
    signal?: AbortSignal;
  },
) {
  const run = async (job: SourceWork) => {
    const result = await execute(job);
    if (result.kind !== "source") throw new Error("wrong result");
    return result;
  };
  return async (path: string, hash: string, highlight: boolean, content?: ArrayBuffer) => {
    const job: SourceWork = {
      kind: "source",
      path,
      source: content ?? (await read(hash)),
      highlight,
    };
    const language = sourceLanguage(path);
    if (language !== "md" && language !== "html") return run(job);
    const media = context.mediaByDoc.get(path) ?? [];
    const mediaSizes: [string, ImageSize][] = [];
    for (const sha of new Set(media.map(([, sha]) => sha))) {
      const size = context.imageSizes.get(sha);
      if (size) mediaSizes.push([sha, size]);
    }
    try {
      return await run({
        ...job,
        docs: context.docs,
        parts: {
          language,
          media,
          mediaSizes,
          repoUrl: context.repoUrl,
          maxCount: LIMITS.blocksPerRevision,
          maxBytes: LIMITS.renderedBytesPerRevision,
        },
      });
    } catch {
      checkPublishSignal(context.signal);
      // A killed worker owns the transferred buffer. Retry just the source tokens with fresh bytes.
      return run({ ...job, source: await read(hash) });
    }
  };
}
