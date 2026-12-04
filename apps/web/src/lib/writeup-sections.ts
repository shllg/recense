import { isWriteupSectionKey, type WriteupSectionKey } from "@recense/contract";

export const WRITEUP_SECTION_NAMES: Readonly<Record<WriteupSectionKey, string>> = {
  overview: "Overview",
  tldr: "TL;DR",
  whyItMatters: "Why it matters",
  newInRevision: "New in this revision",
  needsYou: "Needs you",
  review: "Review",
  checked: "Checked",
  notChecked: "Not checked",
  outOfScope: "Out of scope",
  whereToLook: "Where to look",
  context: "Context",
  deviations: "Deviations",
  decisions: "Decisions",
  glossary: "Glossary",
};

export function writeupSectionName(key: string): string | undefined {
  return Object.hasOwn(WRITEUP_SECTION_NAMES, key) ? WRITEUP_SECTION_NAMES[key as WriteupSectionKey] : undefined;
}

export const depthLayers = ["decide", "frame", "topics", "trail"] as const;
export type DepthLayer = (typeof depthLayers)[number];
export const DEPTH_LAYER_NAMES: Readonly<Record<DepthLayer, string>> = {
  decide: "Decide",
  frame: "Frame",
  topics: "Topics",
  trail: "Trail",
};

const decideSections: readonly WriteupSectionKey[] = ["tldr", "newInRevision", "needsYou", "whereToLook"];
/** Like Goal, Change and Out of scope, Deviations frames what to review, so it closes Frame before the topic index. */
export const FRAME_CLOSING_SECTION: WriteupSectionKey = "deviations";
export const TRAIL_SECTIONS: readonly WriteupSectionKey[] = ["decisions", "context", "glossary"];

export function writeupSectionLayer(key: string, newLayout: boolean): DepthLayer {
  if (!isWriteupSectionKey(key)) return topicSlugFromSectionKey(key) === undefined ? "frame" : "topics";
  if (decideSections.includes(key) || (!newLayout && key === "overview")) return "decide";
  if (key === FRAME_CLOSING_SECTION) return "frame";
  return TRAIL_SECTIONS.includes(key) ? "trail" : "frame";
}

const topicSectionPattern = /^t-(.+)-(?:why|example|body)$/;
const topicBlockPattern = /^t-(.+)-(?:why|example|body)-[\da-f]{8}(?:-\d+)?$/;

export function topicSlugFromSectionKey(key: string): string | undefined {
  return topicSectionPattern.exec(key)?.[1];
}

export function topicSlugFromBlockId(blockId: string): string | undefined {
  return topicBlockPattern.exec(blockId)?.[1];
}
