import type { RenderedBlock, SourceContent } from "@recense/contract";
import {
  blocksContent,
  type ElementContent,
  element,
  frame,
  type PageInput,
  resolverState,
  text,
  threadCards,
  withThreads,
} from "./download-page.ts";
import type { FileThreads } from "./download-threads.ts";
import { syntaxColors } from "./syntax-theme.ts";

export { buildHtmlDocDownload } from "./download-html.ts";
export type {
  DownloadAsset,
  DownloadDetails,
  DownloadRenderTheme,
  DownloadResolver,
  DownloadWork,
  ResolveResult,
} from "./download-page.ts";
export { buildOmittedDownload, createDownloadWork, DOWNLOAD_FILE_CSP } from "./download-page.ts";
export { buildWriteupDownload } from "./download-writeup.ts";

export async function buildCommentsDownload(
  input: PageInput & { threads: FileThreads; elsewhere?: boolean },
): Promise<string> {
  const state = resolverState(input.resolveMedia, input.inlineBudget, input.pause, input.work);
  const content = await withThreads(input.threads, state, async () => []);
  if (!content.length)
    content.push(
      element("p", [
        text(input.elsewhere ? "The comments are in the doc files of this download." : "No sent comments."),
      ]),
    );
  return frame(
    { ...input, title: `${input.title} — comments`, details: { ...input.details, links: undefined } },
    content,
    state.tooLarge,
    true,
  );
}
export async function buildDocDownload(
  input: PageInput & {
    content:
      | { kind: "markdown"; blocks: RenderedBlock[] }
      | { kind: "source"; lines: SourceContent["lines"]; unrendered?: true };
  },
): Promise<string> {
  const state = resolverState(input.resolveMedia, input.inlineBudget, input.pause, input.work);
  const source = input.content;
  const content = await withThreads(input.threads, state, async (ctx) => {
    if (source.kind === "markdown") return blocksContent(source.blocks, state, ctx);
    if (source.unrendered) return [element("p", [text("This file could not be shown.")])];
    const pre = (lines: ElementContent[]) =>
      element("pre", [element("code", lines)], { className: ["shiki", "em-source"] });
    const result: ElementContent[] = [];
    let lines: ElementContent[] = [];
    let count = 0;
    for (const [index, line] of source.lines.entries()) {
      if (count) lines.push(text("\n"));
      count++;
      lines.push(
        element(
          "span",
          line.map((token) => {
            if (token.syntax && Object.hasOwn(syntaxColors, token.syntax))
              return element("span", [text(token.text)], { style: `color:${syntaxColors[token.syntax]}` });
            const colors = (["light", "dark"] as const).flatMap((mode) => {
              const color = token[mode];
              return color && /^#[0-9a-fA-F]{3,8}$/.test(color) ? [`--shiki-${mode}:${color}`] : [];
            });
            return element("span", [text(token.text)], colors.length ? { style: colors.join(";") } : {});
          }),
          { className: ["line"] },
        ),
      );
      const cards = ctx ? await threadCards(ctx.threads.lines.get(index + 1), ctx) : [];
      if (cards.length) {
        result.push(pre(lines), ...cards);
        lines = [];
        count = 0;
      }
    }
    // Without threads this is the one pre of before, also for a file with no lines.
    if (lines.length || !result.length) result.push(pre(lines));
    return result;
  });
  return frame(input, content, state.tooLarge, input.threads !== undefined);
}
