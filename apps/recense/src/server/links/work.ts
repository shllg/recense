import {
  LINK_READ_MARKDOWN_BYTES,
  QuestionSetView,
  RenderedBlock,
  RenderedWriteup,
  type ReviewLink,
  SourceContent,
  shownWriteupSection,
} from "@recense/contract";
import {
  type BlockSource,
  type ItemDiffFile,
  itemDiff,
  itemHtmlDoc,
  itemMarkdownDoc,
  itemQuestions,
  itemSourceDoc,
  itemWriteup,
  type LinkContent,
  linkedPassage,
  type RevisionContent,
  resolveLinkedBlock,
  resolveLinkedContent,
  topicMarkdown,
} from "@recense/core";

export type LinkSource = { bytes: ArrayBuffer; path?: string; topic?: { title: string; summary: string } };
export type ItemWork =
  | { kind: "item-writeup"; bytes: ArrayBuffer; seq: number }
  | { kind: "item-doc"; path: string; format: "markdown" | "html" | "source"; bytes: ArrayBuffer | null }
  | { kind: "item-diff"; file: ItemDiffFile; old: ArrayBuffer | null; next: ArrayBuffer | null }
  | { kind: "item-questions"; bytes: ArrayBuffer; states: { id: string; open: number }[] };
export type LinkWork =
  | ItemWork
  | { kind: "link-read"; link: ReviewLink; latest: number; original: LinkSource; newest?: LinkSource }
  | { kind: "thread-section"; bytes: ArrayBuffer; blockId: string; seq: number };
export type LinkResult =
  | { kind: "item-markdown"; markdown: string }
  | { kind: "link-read"; content?: LinkContent }
  | { kind: "thread-section"; label?: string };

const decode = (bytes: ArrayBuffer) => new TextDecoder().decode(bytes);

function itemMarkdown(work: ItemWork): string {
  switch (work.kind) {
    case "item-writeup":
      return itemWriteup(RenderedWriteup.parse(JSON.parse(decode(work.bytes))), work.seq);
    case "item-doc": {
      const { format, path, bytes } = work;
      if (format === "html" && bytes) return itemHtmlDoc(path, decode(bytes));
      const stored = bytes && JSON.parse(decode(bytes));
      return format === "source"
        ? itemSourceDoc(path, bytes && SourceContent.parse(stored))
        : itemMarkdownDoc(path, bytes && RenderedBlock.array().parse(stored));
    }
    case "item-diff":
      return itemDiff(work.file, work.old && decode(work.old), work.next && decode(work.next));
    case "item-questions": {
      const set = QuestionSetView.parse(JSON.parse(decode(work.bytes)));
      const questions = new Map(set.questions.map((question) => [question.id, question]));
      set.questions = work.states.map(({ id, open }) => {
        const question = questions.get(id);
        if (!question) throw new Error("Missing rendered question");
        return { ...question, open: Boolean(open) };
      });
      return itemQuestions(set);
    }
  }
}

function shownWriteup(bytes: ArrayBuffer, seq: number) {
  const writeup = RenderedWriteup.parse(JSON.parse(decode(bytes)));
  writeup.sections = writeup.sections.filter(({ key }) => shownWriteupSection(key, seq));
  return writeup;
}

function blocks(source: LinkSource, seq: number): BlockSource[] {
  if (source.path !== undefined) {
    return [
      {
        where: { area: "doc", path: source.path },
        blocks: RenderedBlock.array().parse(JSON.parse(decode(source.bytes))),
      },
    ];
  }
  return shownWriteup(source.bytes, seq).sections.map(({ blocks, label }) => ({
    blocks,
    where: { area: "writeup", section: label },
  }));
}

function resolveSpot({ link: { search, hash }, original, latest, newest }: Extract<LinkWork, { kind: "link-read" }>) {
  const from = search.from;
  const id = hash.slice(7);
  if (hash.startsWith("#block-")) {
    return resolveLinkedBlock(id, from, blocks(original, from), latest, newest ? blocks(newest, latest) : []);
  }

  const content = (source: LinkSource, revision: number): RevisionContent | undefined => {
    if ("span" in search && source.path !== undefined) {
      const markdown = linkedPassage(decode(source.bytes), search.span);
      if (markdown !== undefined)
        return { spot: "passage", where: { area: "doc", path: source.path }, revision, markdown };
    } else if (source.topic) {
      const writeup = shownWriteup(source.bytes, revision);
      const markdown = topicMarkdown({ ...source.topic, slug: id }, writeup);
      if (markdown !== undefined) {
        const blockIds = writeup.sections
          .filter((section) => section.topic === id)
          .flatMap((section) => section.blocks.map((block) => block.id));
        return { spot: "topic", where: { area: "writeup", section: source.topic.title }, revision, markdown, blockIds };
      }
    }
  };
  const linked = content(original, from);
  if (!linked) return;
  const shown = resolveLinkedContent(from, linked, latest, newest && content(newest, latest));
  if (shown?.spot === "passage") {
    const warning = "Text from an HTML page can include parts the page hides.";
    return { ...shown, note: shown.note ? `${shown.note} ${warning}` : warning };
  }
  return shown;
}

export function limitMarkdown(content: LinkContent): LinkContent {
  if (Buffer.byteLength(content.markdown) <= LINK_READ_MARKDOWN_BYTES) return content;
  const bytes = new Uint8Array(LINK_READ_MARKDOWN_BYTES);
  const { written } = new TextEncoder().encodeInto(content.markdown, bytes);
  return {
    ...content,
    markdown: new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes.subarray(0, written)),
    truncated: true,
  };
}

export function executeLinkWork(work: LinkWork): LinkResult {
  if (work.kind === "thread-section") {
    const section = shownWriteup(work.bytes, work.seq).sections.find(({ blocks }) =>
      blocks.some(({ id }) => id === work.blockId),
    );
    return { kind: work.kind, label: section?.label };
  }
  if (work.kind !== "link-read") return { kind: "item-markdown", markdown: itemMarkdown(work) };
  const content = resolveSpot(work);
  return { kind: work.kind, content: content && limitMarkdown(content) };
}
