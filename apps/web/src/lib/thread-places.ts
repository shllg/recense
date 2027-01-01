import {
  NEEDS_YOU_PATH,
  OTHER_TOPIC,
  type PlacementLocation,
  type RevisionView,
  type ThreadView,
} from "@recense/contract";
import type { ReviewSearch } from "../router.tsx";
import { diffGroups } from "./diff-groups.ts";
import type { ReadingDoc } from "./doc-view.ts";
import { resolveFile } from "./resolve-file.ts";
import { rankedTopics, topicLabel } from "./topics.ts";
import { topicSlugFromBlockId, writeupSectionName } from "./writeup-sections.ts";

type Input = Pick<RevisionView, "threads" | "topics" | "writeup" | "files"> & { docs: ReadingDoc[] };
export interface ThreadPlace {
  key: string;
  label: string;
  threads: ThreadView[];
}

export function writtenTopicSlugs({
  topics,
  writeup,
  writeupEmpty,
  main,
}: Pick<RevisionView, "topics" | "writeup" | "writeupEmpty" | "main">) {
  if (writeupEmpty && main !== "writeup") return new Set<string>();
  return new Set(
    rankedTopics(topics)
      .filter(({ topic }) => writeup.sections.some((section) => section.topic === topic.slug))
      .map(({ topic }) => topic.slug),
  );
}

export interface ThreadPlaceOptions {
  phone: boolean;
  hasDiff: boolean;
  writtenTopics?: ReadonlySet<string>;
}

export function threadPlaceDestination(
  thread: ThreadView,
  search: ReviewSearch,
  { phone, hasDiff, writtenTopics }: ThreadPlaceOptions,
) {
  if (thread.placement.status !== "placed") return;
  const location = thread.placement.location;
  if (location.kind === "review" || (location.kind === "question" && !thread.needsYou)) return;
  const next: ReviewSearch = { rev: search.rev };
  let hash = `thread-${thread.id}`;
  if (
    location.kind === "writeup-span" ||
    location.kind === "question" ||
    (location.kind === "topic" && writtenTopics?.has(location.slug))
  )
    next.tab = "writeup";
  else if (
    location.kind === "doc-span" ||
    location.kind === "html-span" ||
    location.kind === "source-lines" ||
    location.kind === "pdf-page"
  ) {
    next.tab = "docs";
    next.doc = location.path;
    if (location.kind === "html-span" || location.kind === "pdf-page") next.thread = thread.id;
    if (location.kind === "source-lines") next.view = "source";
  } else {
    if (!hasDiff) return;
    next.tab = phone ? "diff" : (search.tab ?? "comments");
    next.doc = search.doc;
    next.view = search.view;
    hash = `diff-thread-${thread.id}`;
  }
  return { search: next, hash };
}

/** Places and passages follow the readers, using the current placement rather than the saved target. */
export function threadPlaces({ threads, topics, writeup, docs, files }: Input): ThreadPlace[] {
  const sectionKey = (section: Input["writeup"]["sections"][number]) =>
    section.topic !== null ? `topic:${section.topic}` : `writeup:${section.key}`;
  const blocks = new Map<string, { key: string; index: number }>();
  for (const section of writeup.sections) {
    for (const block of section.blocks) blocks.set(block.id, { key: sectionKey(section), index: blocks.size });
  }
  const docBlocks = new Map(
    docs
      .filter((doc) => doc.kind === "markdown")
      .map((doc) => [doc.path, new Map(doc.blocks.map((block, i) => [block.id, i]))]),
  );
  const rowBlocks = new Map(writeup.needsYou?.map((row) => [row.question?.id, row.blockIds[0]]));
  const placeKey = (location: PlacementLocation): string => {
    switch (location.kind) {
      case "question":
        return location.path === NEEDS_YOU_PATH ? "writeup:needsYou" : "questions";
      case "review":
        return "review";
      case "topic":
        return `topic:${location.slug}`;
      case "writeup-span": {
        const block = blocks.get(location.blockId);
        if (block) return block.key;
        const topic = topicSlugFromBlockId(location.blockId);
        return topic ? `topic:${topic}` : `writeup:${location.blockId.split("-")[0]}`;
      }
      case "doc-span":
      case "html-span":
      case "pdf-page":
      case "source-lines":
        return `doc:${location.path}`;
      case "file":
      case "lines":
        return `file:${resolveFile(files, location)?.path ?? location.path}`;
    }
  };
  const position = (location: PlacementLocation): number[] => {
    switch (location.kind) {
      case "topic":
        return [location.part === undefined ? 0 : location.part === "title" ? 1 : 2, location.start ?? 0];
      case "writeup-span":
        return [3, blocks.get(location.blockId)?.index ?? Number.MAX_SAFE_INTEGER, location.start];
      case "doc-span":
        return [0, docBlocks.get(location.path)?.get(location.blockId) ?? Number.MAX_SAFE_INTEGER, location.start];
      case "html-span":
        return [0, 0, location.start];
      case "pdf-page":
        return [0, 0, location.page];
      case "source-lines":
        return [1, location.start];
      case "file":
        return [0];
      case "lines":
        return [1, location.start, location.end];
      case "question":
        if (location.path === NEEDS_YOU_PATH) {
          const block = rowBlocks.get(location.questionId);
          return [3, blocks.get(block ?? "")?.index ?? Number.MAX_SAFE_INTEGER, -1];
        }
        return [];
      case "review":
        return [];
    }
  };
  const groups = new Map<string, { thread: ThreadView; position: number[] }[]>();
  for (const thread of threads) {
    const location = thread.placement.status === "placed" ? thread.placement.location : null;
    const key = location ? placeKey(location) : thread.addressedIn ? "addressed" : "unplaced";
    const group = groups.get(key) ?? [];
    group.push({ thread, position: location ? position(location) : [] });
    groups.set(key, group);
  }
  const order = new Set(["review", "questions"]);
  for (const section of writeup.sections) order.add(sectionKey(section));
  for (const topic of topics) if (topic.slug !== OTHER_TOPIC.slug) order.add(`topic:${topic.slug}`);
  order.add(`topic:${OTHER_TOPIC.slug}`);
  for (const key of groups.keys()) if (key.startsWith("writeup:") || key.startsWith("topic:")) order.add(key);
  for (const doc of docs) order.add(`doc:${doc.path}`);
  for (const key of groups.keys()) if (key.startsWith("doc:")) order.add(key);
  for (const group of diffGroups({ topics, files }).values()) {
    for (const file of group.files) order.add(`file:${file.path}`);
  }
  for (const key of groups.keys()) if (key.startsWith("file:")) order.add(key);
  order.add("addressed");
  order.add("unplaced");

  const label = (key: string) => {
    if (key === "questions") return "Questions";
    if (key === "review") return "Whole review";
    if (key === "addressed") return "Addressed";
    if (key === "unplaced") return "Unplaced";
    if (key.startsWith("topic:")) return topicLabel(key.slice(6), topics);
    if (key.startsWith("writeup:")) {
      const section = key.slice(8);
      return `Writeup · ${writeupSectionName(section) ?? section}`;
    }
    return key.slice(key.indexOf(":") + 1);
  };
  return [...order].flatMap((key) => {
    const group = groups.get(key);
    if (!group) return [];
    return [
      {
        key,
        label: label(key),
        threads: group
          .toSorted((a, b) => {
            for (let i = 0; i < Math.max(a.position.length, b.position.length); i++) {
              const difference = (a.position[i] ?? 0) - (b.position[i] ?? 0);
              if (difference) return difference;
            }
            return 0;
          })
          .map(({ thread }) => thread),
      },
    ];
  });
}
