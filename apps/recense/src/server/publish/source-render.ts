import { type DocLinks, sourceLanguage } from "@recense/core";
import type { ImageSize } from "./image-size.ts";
import { checkPublishSignal } from "./lifecycle.ts";
import type { SourceWork } from "./source-work.ts";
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

export function sourceCacheKey(path: string, language: string, hash: string, highlight: boolean, parts: boolean) {
  // Markdown identities depend on the path's doc links and media. HTML hashes only its own text.
  return JSON.stringify([language, hash, highlight, parts, parts && language === "md" ? path : undefined]);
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
  return async (path: string, hash: string, highlight: boolean, maxCount?: number, content?: ArrayBuffer) => {
    const job: SourceWork = {
      kind: "source",
      path,
      source: content ?? (await read(hash)),
      highlight,
    };
    const language = sourceLanguage(path);
    if (maxCount === undefined || (language !== "md" && language !== "html")) return run(job);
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
          maxCount,
        },
      });
    } catch {
      checkPublishSignal(context.signal);
      // A killed worker owns the transferred buffer. Retry just the source tokens with fresh bytes.
      return run({ ...job, source: await read(hash) });
    }
  };
}
