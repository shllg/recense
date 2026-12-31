import {
  BlockId,
  type DroppedPin,
  type GlossaryTerm,
  LIMITS,
  type NewsJump,
  normalizeGlossaryForm,
  parseChartSource,
  type UnmatchedQuote,
} from "@recense/contract";
import rehypeShiki from "@shikijs/rehype/core";
import { toString as hastText } from "hast-util-to-string";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import rehypeStringify from "rehype-stringify";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { type Processor, type Transformer, unified } from "unified";
import type { DocLinks } from "../links.ts";
import { type Block, blocksFromTree, fenceCode, type HtmlRoot, renderData, visitElements } from "./blocks.ts";
import { markCallouts } from "./callouts.ts";
import { type DocGlossaryEntry, docGlossary } from "./doc-glossary.ts";
import type { TermMatcher } from "./doc-terms.ts";
import { exampleRows } from "./example-rows.ts";
import { blockHash } from "./hash.ts";
import { HIGHLIGHT_LINE_CHARS, type HighlightBudget, limitHighlighting } from "./highlight.ts";
import { sharedHighlighter } from "./highlighter.ts";
import { linkIssueRefs } from "./issue-refs.ts";
import { commentLineBreaks, hasHtml } from "./line-breaks.ts";
import type { PinOptions } from "./media-pins.ts";
import { limitReferences } from "./reference-limit.ts";
import {
  FOOTNOTE_NODE,
  hardenLinks,
  type MediaSize,
  markFootnotes,
  namespaceClasses,
  restoreFootnotes,
  sanitizeSchema,
} from "./sanitize.ts";
import { rememberFencePositions } from "./source-positions.ts";
import { limitTables, prepareTables } from "./tables.ts";
import { markTerms } from "./terms.ts";

export type RenderEffects = {
  docBaseUsed?: boolean;
  docPathUsed?: boolean;
  /** The first row whose source or rendering cannot serve as a question. */
  invalidNeedsYou?: { index: number; reason: "contains raw HTML" | "has no visible text" };
  /** Normalized local image paths without declared media, in first-seen order. */
  unlistedMedia?: Set<string>;
  droppedPins?: DroppedPin[];
  /** Request index of each rendered newInRevision entry. */
  newsIndexes?: number[];
  /** Fallback jump for each rendered entry, in the same order as newsIndexes. */
  newsJumps?: NewsJump[];
  /** Missed writeup quotes and their fallback jumps, in writeup.newInRevision order. */
  unmatchedQuotes?: UnmatchedQuote[];
  /** The terms of a doc's own glossary, in marking order; set only when the doc declares one. */
  terms?: GlossaryTerm[];
};

function isolateDiagrams() {
  return (tree: HtmlRoot) => {
    visitElements(tree, (element) => {
      const code = fenceCode(element);
      if (!code || !Array.isArray(code.properties.className)) return;
      const mermaid = code.properties.className.includes("language-mermaid");
      if (!mermaid && !code.properties.className.includes("language-chart")) return;
      // remark-rehype adds one terminal newline to nonempty fences.
      const text = hastText(code);
      const source = text.endsWith("\n") ? text.slice(0, -1) : text;
      if (!mermaid) {
        if (!parseChartSource(source)) return;
        renderData(element).recenseChart = true;
      }
      renderData(element).recenseDiagram = source;
      element.children = [];
    });
  };
}

/** rehypeRaw coalesces a tight item's synthetic newlines with its paragraph text.
 * Give those separators a zero-width position at the text they join. */
function positionListSeparators(): Transformer<HtmlRoot> {
  return (tree, file) => {
    if (!file.data.trackSource) return;
    visitElements(tree, (item) => {
      if (item.tagName !== "li") return;
      for (const [i, child] of item.children.entries()) {
        if (child.type !== "text" || child.position || child.value !== "\n") continue;
        const before = item.children[i - 1];
        const after = item.children[i + 1];
        const point =
          after?.type === "text" ? after.position?.start : before?.type === "text" ? before.position?.end : undefined;
        if (point) child.position = { start: point, end: point };
      }
    });
  };
}

const keepLines = () => undefined;

/** The shared parsing and sanitizing steps, before image sources and links are hardened. */
function sanitizedTreePipeline(lineBreaks = false) {
  return unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(lineBreaks ? commentLineBreaks : keepLines)
    .use(lineBreaks ? limitReferences : keepLines)
    .use(limitTables)
    .use(remarkRehype, { allowDangerousHtml: true, clobberPrefix: "" })
    .use(positionListSeparators)
    .use(markFootnotes)
    .use(rehypeRaw, { passThrough: [FOOTNOTE_NODE] })
    .use(restoreFootnotes)
    .use(namespaceClasses)
    .use(rehypeSanitize, sanitizeSchema);
}

function sanitizedPipeline(comment = false) {
  const processor = sanitizedTreePipeline(comment).use(linkIssueRefs).use(hardenLinks);
  return (comment ? processor : processor.use(isolateDiagrams)).use(markCallouts);
}

function isPdfHref(href: string) {
  try {
    return decodeURIComponent(href.split(/[?#]/, 1)[0] ?? "")
      .toLowerCase()
      .endsWith(".pdf");
  } catch {
    return false;
  }
}

const imageReferenceProcessor = sanitizedTreePipeline();
/** Image sources the renderer sees after sanitize, before resolving declared local media. */
export function markdownImageReferences(markdown: string): {
  references: string[];
  pdfLinks?: string[];
  capped: boolean;
} {
  const { source, tables } = prepareTables(markdown);
  const tree = imageReferenceProcessor.runSync(imageReferenceProcessor.parse(source), {
    value: source,
    data: { largeTables: tables },
  });
  const refs: string[] = [];
  const pdfLinks = new Set<string>();
  const result = (capped: boolean) => ({
    references: refs,
    capped,
    ...(pdfLinks.size ? { pdfLinks: [...pdfLinks] } : {}),
  });
  const seen = new Set<string>();
  const encoder = new TextEncoder();
  let bytes = 0;
  // Iterative traversal preserves source order and stops once the result budget is spent.
  const pending: (typeof tree | (typeof tree.children)[number])[] = [tree];
  while (pending.length) {
    const node = pending.pop();
    if (!node) break;
    if (node.type === "element" && node.tagName === "a" && typeof node.properties.href === "string") {
      const href = node.properties.href;
      if (isPdfHref(href) && !pdfLinks.has(href)) {
        bytes += encoder.encode(href).byteLength;
        if (bytes > LIMITS.markdownDocBytes) return result(true);
        pdfLinks.add(href);
      }
    }
    if (node.type === "element" && node.tagName === "img" && typeof node.properties.src === "string") {
      const ref = node.properties.src;
      if (!seen.has(ref)) {
        const size = encoder.encode(ref).byteLength;
        if (bytes + size > LIMITS.markdownDocBytes) return result(true);
        bytes += size;
        seen.add(ref);
        refs.push(ref);
      }
    }
    if ("children" in node)
      for (let i = node.children.length - 1; i >= 0; i--) {
        const child = node.children[i];
        if (child) pending.push(child);
      }
  }
  return result(false);
}

async function createProcessor() {
  const highlighter = await sharedHighlighter();
  return sanitizedPipeline()
    .use(exampleRows)
    .use(docGlossary)
    .use(markTerms)
    .use(limitHighlighting, highlighter.getLoadedLanguages())
    .use(rememberFencePositions)
    .use(rehypeShiki, highlighter, {
      theme: "recense",
      transformers: [
        {
          pre(node) {
            delete node.properties.style;
          },
        },
      ],
      stripEndNewline: false,
      tokenizeMaxLineLength: HIGHLIGHT_LINE_CHARS,
      // Unknown languages stay plain; lazy loading and metadata transformers are disabled.
      lazy: false,
    })
    .use(rehypeStringify);
}

let processorPromise: ReturnType<typeof createProcessor> | undefined;

type MarkdownRoot = Parameters<ReturnType<typeof remarkRehype>>[0];
type MarkdownProcessor = Pick<
  Processor<MarkdownRoot, MarkdownRoot, HtmlRoot, HtmlRoot, string>,
  "parse" | "run" | "stringify"
>;

/** Source ranges and rendered blocks share the same configured processor. */
export function markdownProcessor(): Promise<MarkdownProcessor> {
  processorPromise ??= createProcessor().catch((error: unknown) => {
    processorPromise = undefined;
    throw error;
  });
  return processorPromise;
}

/** Internal entry point for composing sections under one highlighting budget. */
export async function renderMarkdownWithBudget(
  markdown: string,
  section: string,
  highlightBudget: HighlightBudget,
  repoUrl?: string,
  media?: ReadonlyMap<string, string>,
  docs?: DocLinks,
  docBase = "",
  effects?: RenderEffects,
  mediaSizes?: ReadonlyMap<string, MediaSize>,
  terms?: TermMatcher,
  options?: PinOptions & { exampleRows?: boolean; docGlossary?: boolean; needsYouIndex?: number },
): Promise<Block[]> {
  // Check even an empty document: every emitted id must satisfy the contract.
  BlockId.parse(`${section}-00000000`);
  const processor = await markdownProcessor();
  const { source, tables } = prepareTables(markdown);
  const data = {
    highlightBudget,
    largeTables: tables,
    repoUrl,
    media,
    mediaSizes,
    mediaPins: options?.mediaPins,
    removedPinSizes: options?.removedPinSizes,
    onDropPin: options?.onDropPin,
    terms,
    exampleRows: options?.exampleRows,
    docGlossary: options?.docGlossary,
    docGlossaryEntries: undefined as DocGlossaryEntry[] | undefined,
    docs,
    docBase,
    docBaseUsed: false,
    docPathUsed: false,
  };
  const parsed = processor.parse(source);
  const index = options?.needsYouIndex;
  if (effects && index !== undefined && hasHtml(parsed))
    effects.invalidNeedsYou ??= { index, reason: "contains raw HTML" };
  const tree = await processor.run(parsed, {
    value: source,
    data,
  });
  if (effects && data.docBaseUsed) effects.docBaseUsed = true;
  if (effects && data.docPathUsed) effects.docPathUsed = true;
  if (effects)
    visitElements(tree, (element) => {
      if (element.tagName !== "img") return;
      const path = renderData(element).recenseUnlistedMediaPath;
      // Shiki and diagram isolation can remove images marked by the link hardener.
      if (path !== undefined) {
        effects.unlistedMedia ??= new Set();
        effects.unlistedMedia.add(path);
      }
    });
  const itemIds = data.docGlossaryEntries ? new Map<number, BlockId>() : undefined;
  const blocks = await blocksFromTree(
    tree,
    section,
    (node) => processor.stringify(node.type === "root" ? node : { type: "root", children: [node] }),
    itemIds,
  );
  if (
    effects &&
    index !== undefined &&
    !blocks.some(({ text }) => /[^\s\p{Cc}\p{Default_Ignorable_Code_Point}]/u.test(text))
  )
    effects.invalidNeedsYou ??= { index, reason: "has no visible text" };
  if (effects && data.docGlossaryEntries) {
    // The marks carry the entry's number, so the list keeps every entry. An item always yields a block
    // (its text is nonblank); the first block is only a guard for that invariant.
    const fallback = blocks[0]?.id;
    effects.terms = data.docGlossaryEntries.flatMap((entry, index) => {
      const blockId = itemIds?.get(index) ?? fallback;
      return blockId === undefined
        ? []
        : [{ term: normalizeGlossaryForm(entry.term), definition: entry.definition, blockId }];
    });
  }
  return blocks;
}

// Comments need no highlighter or diagram frames: fences stay plain code, and loading Shiki is skipped.
const commentProcessor = sanitizedPipeline(true).use(rehypeStringify);

/** One comment's Markdown as sanitized HTML, through the same pipeline as docs, without Shiki or Mermaid. */
export async function renderCommentHtml(markdown: string, repoUrl?: string): Promise<string> {
  const { source, tables } = prepareTables(markdown);
  const tree = await commentProcessor.run(commentProcessor.parse(source), {
    value: source,
    data: { largeTables: tables, repoUrl },
  });
  return commentProcessor.stringify(tree);
}

export function renderMarkdown(markdown: string, section: string, repoUrl?: string): Promise<Block[]> {
  return renderMarkdownWithBudget(markdown, section, { highlightedBytes: 0 }, repoUrl);
}

export async function renderDoc(
  markdown: string,
  path: string,
  repoUrl?: string,
  docs?: DocLinks,
  effects?: RenderEffects,
  media?: ReadonlyMap<string, string>,
  mediaSizes?: ReadonlyMap<string, MediaSize>,
): Promise<Block[]> {
  return renderMarkdownWithBudget(
    markdown,
    `doc-${await blockHash(path)}`,
    { highlightedBytes: 0 },
    repoUrl,
    media,
    docs,
    path,
    effects,
    mediaSizes,
    undefined,
    { docGlossary: true },
  );
}

const metadataProcessor = sanitizedPipeline().use(rehypeStringify);
/** The same sanitized blocks, without syntax highlighting, for publish metadata and CLI titles. */
export async function renderMetadataBlocks(markdown: string, media?: ReadonlyMap<string, string>): Promise<Block[]> {
  const { source, tables } = prepareTables(markdown);
  const tree = await metadataProcessor.run(metadataProcessor.parse(source), {
    value: source,
    data: { largeTables: tables, media },
  });
  return blocksFromTree(tree, "metadata", (node) =>
    metadataProcessor.stringify(node.type === "root" ? node : { type: "root", children: [node] }),
  );
}
