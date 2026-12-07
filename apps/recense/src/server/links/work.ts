import {
  HIDDEN_WRITEUP_SECTIONS,
  LINK_READ_MARKDOWN_BYTES,
  RenderedBlock,
  RenderedWriteup,
  type ReviewLink,
} from "@recense/contract";
import {
  type BlockSource,
  type LinkContent,
  linkedPassage,
  resolveLinkedBlock,
  resolveLinkedContent,
  topicMarkdown,
} from "@recense/core";

export type LinkSource = { bytes: ArrayBuffer; path?: string; topic?: { title: string; summary: string } };
export type LinkWork =
  | { kind: "link-read"; link: ReviewLink; latest: number; original: LinkSource; newest?: LinkSource }
  | { kind: "thread-section"; bytes: ArrayBuffer; blockId: string };
export type LinkResult = { kind: "link-read"; content?: LinkContent } | { kind: "thread-section"; label?: string };

const decode = (bytes: ArrayBuffer) => new TextDecoder().decode(bytes);

function shownWriteup(bytes: ArrayBuffer) {
  const writeup = RenderedWriteup.parse(JSON.parse(decode(bytes)));
  writeup.sections = writeup.sections.filter(({ key }) => !HIDDEN_WRITEUP_SECTIONS.has(key));
  return writeup;
}

function blocks(source: LinkSource): BlockSource[] {
  if (source.path !== undefined) {
    return [
      {
        where: { area: "doc", path: source.path },
        blocks: RenderedBlock.array().parse(JSON.parse(decode(source.bytes))),
      },
    ];
  }
  return shownWriteup(source.bytes).sections.map(({ blocks, label }) => ({
    blocks,
    where: { area: "writeup", section: label },
  }));
}

function resolveSpot({ link: { search, hash }, original, latest, newest }: Extract<LinkWork, { kind: "link-read" }>) {
  const from = search.from;
  const id = hash.slice(7);
  if (hash.startsWith("#block-")) {
    return resolveLinkedBlock(id, from, blocks(original), latest, newest ? blocks(newest) : []);
  }

  const content = (source: LinkSource, revision: number): LinkContent | undefined => {
    if ("span" in search && source.path !== undefined) {
      const markdown = linkedPassage(decode(source.bytes), search.span);
      if (markdown !== undefined)
        return { spot: "passage", where: { area: "doc", path: source.path }, revision, markdown };
    } else if (source.topic) {
      const markdown = topicMarkdown({ ...source.topic, slug: id }, shownWriteup(source.bytes));
      if (markdown !== undefined)
        return { spot: "topic", where: { area: "writeup", section: source.topic.title }, revision, markdown };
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
    const section = shownWriteup(work.bytes).sections.find(({ blocks }) =>
      blocks.some(({ id }) => id === work.blockId),
    );
    return { kind: work.kind, label: section?.label };
  }
  const content = resolveSpot(work);
  return { kind: work.kind, content: content && limitMarkdown(content) };
}
