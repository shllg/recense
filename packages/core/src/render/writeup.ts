import {
  type CheckedKind,
  filledPublishMeta,
  type GlossaryTerm,
  type MediaPin,
  type NeedsYouKind,
  type NewInRevisionItem,
  type NewInRevisionSection,
  type NewsJump,
  normalizeGlossaryForm,
  OTHER_TOPIC,
  type PublishMeta,
  type TopicMeta,
  type WriteupInput,
  type WriteupSectionKey,
} from "@recense/contract";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import type { DocLinks } from "../links.ts";
import type { Block } from "./blocks.ts";
import { TERM_MATCH_STEP_BUDGET, termMatcher } from "./doc-terms.ts";
import { limitDefinition } from "./glossary-definition.ts";
import { type RenderEffects, renderMarkdownWithBudget } from "./markdown.ts";
import type { PinOptions } from "./media-pins.ts";
import { normalizeText } from "./normalize.ts";
import type { MediaSize } from "./sanitize.ts";

/** Publish-level fields are kept beside the sections in the stored blob. */
export type RenderedWriteup = {
  sections: { key: string; label: string; topic: string | null; blocks: Block[] }[];
  terms?: GlossaryTerm[];
  area?: string;
  newInRevision?: {
    topic?: string;
    section?: NewInRevisionSection;
    thread?: string;
    blockId?: string;
    blockIds: string[];
  }[];
  needsYou?: { kind: NeedsYouKind; topic?: string; blockIds: string[] }[];
  checked?: { kind: CheckedKind; blockIds: string[] }[];
} & PublishMeta;

const unwrittenDecisions =
  "Decisions and drift: not written. Only the session where the change was asked for can tell what drifted from it.";

const escapeMarkdown = (text: string) => text.replace(/[!-/:-@[-`{-~]/g, "\\$&");

const quoteParser = unified().use(remarkParse).use(remarkGfm);
const excludedQuoteSections: ReadonlySet<string> = new Set<WriteupSectionKey>(["newInRevision", "needsYou"]);

export function normalizeMarkdownQuote(quote: string): string {
  const tree = quoteParser.parse(quote);
  const parts: string[] = [];
  const pending: (typeof tree | (typeof tree.children)[number])[] = [tree];
  while (pending.length) {
    const node = pending.pop();
    if (!node) break;
    if (node.type === "text" || node.type === "inlineCode") parts.push(node.value);
    else if (node.type === "break") parts.push(" ");
    else if ("children" in node) pending.push(...node.children.toReversed());
  }
  return normalizeText(parts.join(""));
}

/** A contribution must never match by silently discarding part of the quoted passage. */
export function normalizeContributionQuote(quote: string, table: boolean): string | undefined {
  // Keep the single-line quote inside a paragraph so leading list and heading markers stay literal.
  const lead = "Quote ";
  const tree = quoteParser.parse(lead + quote);
  const parts: string[] = [];
  const pending: (typeof tree | (typeof tree.children)[number])[] = [tree];
  while (pending.length) {
    const node = pending.pop();
    if (!node) break;
    switch (node.type) {
      case "root":
      case "paragraph":
      case "emphasis":
      case "strong":
      case "delete":
      case "link":
        pending.push(...node.children.toReversed());
        break;
      case "text":
        parts.push(node.value);
        break;
      case "inlineCode":
        // GFM unescapes pipes in table code spans, even though we parse this fragment as a paragraph.
        parts.push(table ? node.value.replaceAll("\\|", "|") : node.value);
        break;
      case "break":
        parts.push(" ");
        break;
      default:
        return undefined;
    }
  }
  return normalizeText(parts.join("").slice(lead.length));
}

export function matchQuoteBlock(quote: string, blocks: readonly Block[]): string | undefined {
  for (const normalize of [normalizeText, normalizeMarkdownQuote]) {
    const needle = normalize(quote);
    if (!needle) continue;
    const match = blocks.find((block) => normalizeText(block.text).includes(needle));
    if (match) return match.id;
  }
}

/** `meta.media` maps declared media paths to their SHA-256; only those paths resolve as images. */
export async function renderWriteup(
  writeup: WriteupInput,
  topics: TopicMeta[],
  meta: PublishMeta & {
    diffTopics?: ReadonlySet<string>;
    media?: ReadonlyMap<string, string>;
    docs?: DocLinks;
    effects?: RenderEffects;
    /** Displayed pixel size per media SHA-256, read by the server from the stored bytes. */
    mediaSizes?: ReadonlyMap<string, MediaSize>;
    mediaPins?: ReadonlyMap<string, readonly MediaPin[]>;
    /** Sizes saved at publish for removed pinned images, keyed by path. */
    removedPinSizes?: ReadonlyMap<string, MediaSize>;
  } = {},
): Promise<RenderedWriteup> {
  const sections: RenderedWriteup["sections"] = [];
  const dropped = new Set(meta.effects?.droppedPins?.map(({ path, pin }) => `${path}:${pin}`));
  const pins: PinOptions = {
    mediaPins: meta.mediaPins,
    removedPinSizes: meta.removedPinSizes,
    onDropPin(notice) {
      if (!meta.effects) return;
      const key = `${notice.path}:${notice.pin}`;
      if (dropped.has(key)) return;
      dropped.add(key);
      meta.effects.droppedPins ??= [];
      meta.effects.droppedPins.push(notice);
    },
  };
  const highlightBudget = { highlightedBytes: 0 };
  const entries = Array.isArray(writeup.glossary) ? writeup.glossary : undefined;
  const terms: GlossaryTerm[] = [];
  const matcher = entries ? termMatcher(entries, TERM_MATCH_STEP_BUDGET) : undefined;
  let newsItems: { item: NewInRevisionItem; blockIds: string[]; index: number }[] = [];
  let needsYou: NonNullable<RenderedWriteup["needsYou"]> = [];
  let checkedItems: NonNullable<RenderedWriteup["checked"]> = [];
  const appendItems = async <T extends { text: string }, M>(
    key: string,
    label: string,
    items: T[] | undefined,
    metadata: (item: T, blockIds: string[], index: number) => M,
  ): Promise<M[]> => {
    if (!items?.length) return [];
    const blocks: Block[] = [];
    const result: M[] = [];
    const occurrences = new Map<string, number>();
    for (const [index, item] of items.entries()) {
      const rendered = await renderMarkdownWithBudget(
        item.text,
        key,
        highlightBudget,
        meta.repoUrl,
        meta.media,
        meta.docs,
        "",
        meta.effects,
        meta.mediaSizes,
        matcher,
        pins,
      );
      if ((key === "newInRevision" || key === "checked") && !rendered.length) continue;
      for (const block of rendered) {
        const base = block.id.slice(0, key.length + 1 + 8);
        const count = (occurrences.get(base) ?? 0) + 1;
        occurrences.set(base, count);
        block.id = count === 1 ? base : `${base}-${count}`;
        blocks.push(block);
      }
      result.push(
        metadata(
          item,
          rendered.map((block) => block.id),
          index,
        ),
      );
    }
    if (result.length) sections.push({ key, label, topic: null, blocks });
    return result;
  };
  const appendOpeningItems = async () => {
    newsItems = await appendItems(
      "newInRevision",
      "New in this revision",
      writeup.newInRevision,
      (item, blockIds, index) => ({ item, blockIds, index }),
    );
    needsYou = await appendItems("needsYou", "Needs you", writeup.needsYou, (item, blockIds) => ({
      kind: item.kind,
      ...(item.topic !== undefined ? { topic: item.topic } : {}),
      blockIds,
    }));
  };
  const append = async (key: string, label: string, markdown: string | undefined, topic: string | null = null) => {
    if (markdown === undefined) return;
    sections.push({
      key,
      label,
      topic,
      blocks: await renderMarkdownWithBudget(
        markdown,
        key,
        highlightBudget,
        meta.repoUrl,
        meta.media,
        meta.docs,
        "",
        meta.effects,
        meta.mediaSizes,
        key === "glossary" ? undefined : matcher,
        { ...pins, exampleRows: topic !== null && key === `t-${topic}-example` },
      ),
    });
  };
  if (
    writeup.whyItMatters !== undefined ||
    writeup.area !== undefined ||
    // review is accepted from older agents and still picks this order, but never renders.
    writeup.review !== undefined ||
    writeup.checked !== undefined ||
    writeup.notChecked !== undefined ||
    writeup.outOfScope !== undefined ||
    writeup.whereToLook !== undefined ||
    writeup.context !== undefined
  ) {
    await append("tldr", "TL;DR", writeup.tldr);
    await append("whyItMatters", "Why it matters", writeup.whyItMatters);
    await appendOpeningItems();
    if (Array.isArray(writeup.checked)) {
      checkedItems = await appendItems("checked", "Checked", writeup.checked, (item, blockIds) => ({
        kind: item.kind,
        blockIds,
      }));
    } else {
      await append("checked", "Checked", writeup.checked);
    }
    await append("notChecked", "Not checked", writeup.notChecked);
    await append("overview", "Overview", writeup.overview);
    await append("outOfScope", "Out of scope", writeup.outOfScope);
    await append("whereToLook", "Where to look", writeup.whereToLook);
    await append("context", "Context", writeup.context);
  } else {
    // Keep old manifests unchanged, including imports that re-render their source.
    await append("overview", "Overview", writeup.overview);
    await append("tldr", "TL;DR", writeup.tldr);
    await appendOpeningItems();
  }
  await append("deviations", "Deviations from the approved intent", writeup.deviations);
  await append("decisions", "Decisions and drift", writeup.decisions ?? unwrittenDecisions);
  if (entries) {
    const glossaryBlocks: Block[] = [];
    const occurrences = new Map<string, number>();
    for (const entry of entries) {
      const escaped = escapeMarkdown(normalizeGlossaryForm(entry.term));
      const definition = entry.definition.replace(/\r\n?/g, "\n").replace(/\n/g, "\n  ");
      const rendered = await renderMarkdownWithBudget(
        `- **${escaped}:** ${definition}`,
        "glossary",
        highlightBudget,
        meta.repoUrl,
        meta.media,
        meta.docs,
        "",
        meta.effects,
        meta.mediaSizes,
        undefined,
        pins,
      );
      for (const block of rendered) {
        const base = block.id.slice(0, "glossary-".length + 8);
        const count = (occurrences.get(base) ?? 0) + 1;
        occurrences.set(base, count);
        block.id = count === 1 ? base : `${base}-${count}`;
        glossaryBlocks.push(block);
      }
      const first = rendered[0];
      if (!first) throw new Error("glossary entry rendered no block");
      const term = normalizeGlossaryForm(entry.term);
      let text = normalizeText(
        rendered
          .filter((block) => block.kind !== "diagram" && block.kind !== "chart")
          .map((block) => block.text)
          .join(" "),
      );
      const prefix = normalizeText(`${term}:`);
      if (text.startsWith(prefix)) text = text.slice(prefix.length).trim();
      terms.push({ term, definition: limitDefinition(text), blockId: first.id });
    }
    sections.push({ key: "glossary", label: "Glossary", topic: null, blocks: glossaryBlocks });
  } else {
    await append("glossary", "Glossary", typeof writeup.glossary === "string" ? writeup.glossary : undefined);
  }
  // ECMAScript's stable sort preserves manifest order for equal importance.
  for (const topic of topics.toSorted((a, b) => a.importance - b.importance)) {
    if (!Object.hasOwn(writeup.topics, topic.slug)) continue;
    const content = writeup.topics[topic.slug];
    if (!content) continue;
    await append(`t-${topic.slug}-why`, `${topic.title} — Why`, content.why, topic.slug);
    await append(`t-${topic.slug}-example`, `${topic.title} — Example`, content.example, topic.slug);
    await append(`t-${topic.slug}-body`, `${topic.title} — Details`, content.body, topic.slug);
  }
  const fallbackJump = (item: NewInRevisionItem, scope: RenderedWriteup["sections"]): NewsJump => {
    if (item.topic === undefined) {
      return item.section !== undefined && scope.some((section) => section.blocks.length) ? "section" : "none";
    }
    if (item.topic === OTHER_TOPIC.slug || !topics.some((topic) => topic.slug === item.topic)) return "none";
    if (scope.length) return "topic";
    return meta.diffTopics?.has(item.topic) ? "files" : "none";
  };
  const newsJumps: NewsJump[] = [];
  const newInRevision = newsItems.map(({ item, blockIds, index }) => {
    const scopedSections = sections.filter((section) => {
      if (excludedQuoteSections.has(section.key)) return false;
      if (item.topic !== undefined)
        return [`t-${item.topic}-why`, `t-${item.topic}-example`, `t-${item.topic}-body`].includes(section.key);
      return item.section === undefined || section.key === item.section;
    });
    const writeupQuote = item.doc === undefined ? item.quote : undefined;
    let blockId: string | undefined;
    if (writeupQuote !== undefined) {
      const candidates = scopedSections.flatMap((section) => section.blocks);
      blockId = matchQuoteBlock(writeupQuote, candidates);
    }
    if (meta.effects) {
      const jump = fallbackJump(item, scopedSections);
      newsJumps.push(jump);
      if (writeupQuote !== undefined && blockId === undefined) {
        meta.effects.unmatchedQuotes ??= [];
        meta.effects.unmatchedQuotes.push({ index, jump });
      }
    }
    return {
      ...(item.topic !== undefined ? { topic: item.topic } : {}),
      ...(item.section !== undefined ? { section: item.section } : {}),
      ...(item.thread !== undefined ? { thread: item.thread } : {}),
      ...(blockId !== undefined ? { blockId } : {}),
      blockIds,
    };
  });
  if (meta.effects) {
    meta.effects.newsIndexes = newsItems.map(({ index }) => index);
    meta.effects.newsJumps = newsJumps;
  }
  return {
    sections,
    ...(newInRevision.length ? { newInRevision } : {}),
    ...(writeup.needsYou !== undefined ? { needsYou } : {}),
    ...(checkedItems.length ? { checked: checkedItems } : {}),
    ...(writeup.area !== undefined ? { area: writeup.area.replace(/\s+/gu, " ").trim() } : {}),
    ...(terms.length ? { terms } : {}),
    ...filledPublishMeta(meta),
  };
}
