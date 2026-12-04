import type { WriteupSectionKey } from "@recense/contract";
import type { DepthLayer } from "../../../../packages/core/src/writeup-order.ts";

export {
  type DepthLayer,
  depthLayers,
  FRAME_CLOSING_SECTION,
  TRAIL_SECTIONS,
  topicSlugFromSectionKey,
  writeupSectionLayer,
} from "../../../../packages/core/src/writeup-order.ts";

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

export const DEPTH_LAYER_NAMES: Readonly<Record<DepthLayer, string>> = {
  decide: "Decide",
  frame: "Frame",
  topics: "Topics",
  trail: "Trail",
};

const topicBlockPattern = /^t-(.+)-(?:why|example|body)-[\da-f]{8}(?:-\d+)?$/;

export function topicSlugFromBlockId(blockId: string): string | undefined {
  return topicBlockPattern.exec(blockId)?.[1];
}
