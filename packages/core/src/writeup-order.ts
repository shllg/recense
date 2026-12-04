import { OTHER_TOPIC, type RenderedWriteup, type WriteupSectionKey } from "@recense/contract";

export const depthLayers = ["decide", "frame", "topics", "trail"] as const;
export type DepthLayer = (typeof depthLayers)[number];

export const TOPIC_INDEX = "topics-map";
export const RISK_CARD = "risk";
export const FRAME_CARD = "frame";
export const HIDDEN_COMMENTS_GROUP = "hidden-comments";

// The revision is already in review order; Other never consumes a rank.
export function rankedTopics<T extends { slug: string }>(topics: readonly T[]) {
  return topics.filter((topic) => topic.slug !== OTHER_TOPIC.slug).map((topic, index) => ({ topic, rank: index + 1 }));
}

/** Like Goal, Change and Out of scope, Deviations frames what to review, so it closes Frame before the topic index. */
export const FRAME_CLOSING_SECTION: WriteupSectionKey = "deviations";
export const TRAIL_SECTIONS: readonly WriteupSectionKey[] = ["decisions", "context", "glossary"];
const trailParts: readonly string[] = [...TRAIL_SECTIONS, HIDDEN_COMMENTS_GROUP];
const decideParts: readonly string[] = ["tldr", "newInRevision", "needsYou", "whereToLook", RISK_CARD];

const topicSectionPattern = /^t-(.+)-(?:why|example|body)$/;

export function topicSlugFromSectionKey(key: string): string | undefined {
  return topicSectionPattern.exec(key)?.[1];
}

export function usesOpeningCard(writeup: Pick<RenderedWriteup, "sections" | "area">): boolean {
  return writeup.area !== undefined || writeup.sections.some((section) => section.key === "whyItMatters");
}

/** A stored section shown in an opening card takes that card's place. */
export function writeupPart(key: string, openingCard: boolean): string {
  if (!openingCard) return key;
  switch (key) {
    case "whyItMatters":
      return "tldr";
    case "checked":
    case "notChecked":
    case "whereToLook":
      return RISK_CARD;
    case "overview":
    case "outOfScope":
      return FRAME_CARD;
    default:
      return key;
  }
}

function partLayer(part: string, openingCard: boolean): DepthLayer {
  if (decideParts.includes(part) || (!openingCard && part === "overview")) return "decide";
  if (trailParts.includes(part)) return "trail";
  return topicSlugFromSectionKey(part) === undefined ? "frame" : "topics";
}

export function writeupSectionLayer(key: string, openingCard: boolean): DepthLayer {
  return partLayer(writeupPart(key, openingCard), openingCard);
}

function placeInLayer(layer: DepthLayer, part: string, rank?: number): number {
  switch (layer) {
    case "decide":
      if (part === RISK_CARD) return 1;
      return part === "whereToLook" ? 2 : 0;
    case "frame":
      if (part === FRAME_CARD) return -1;
      if (part === FRAME_CLOSING_SECTION) return 1;
      return part === TOPIC_INDEX ? 2 : 0;
    case "topics":
      return rank ?? Infinity;
    case "trail":
      return trailParts.indexOf(part);
  }
}

/** Cards built from revision news and Needs you metadata follow TL;DR, or open Decide when it is absent.
 * Plain news and Needs you sections keep their stored places. */
export function writeupOrder(
  writeup: Pick<RenderedWriteup, "sections" | "newInRevision" | "needsYou">,
  openingCard: boolean,
) {
  const positions = new Map<string, number>();
  for (const [index, { key }] of writeup.sections.entries()) {
    if (!positions.has(key)) positions.set(key, index);
  }
  const tldr = positions.get("tldr") ?? -1;
  if (openingCard) positions.set("whyItMatters", tldr + 0.25);
  if (writeup.newInRevision !== undefined) positions.set("newInRevision", tldr + 0.5);
  if (writeup.needsYou !== undefined) positions.set("needsYou", tldr + 0.75);
  type Group = { key: string; rank?: number };
  return (a: Group, b: Group): number => {
    const partA = writeupPart(a.key, openingCard);
    const partB = writeupPart(b.key, openingCard);
    const layerA = partLayer(partA, openingCard);
    const layerB = partLayer(partB, openingCard);
    if (layerA !== layerB) return depthLayers.indexOf(layerA) - depthLayers.indexOf(layerB);
    const placeA = placeInLayer(layerA, partA, a.rank);
    const placeB = placeInLayer(layerB, partB, b.rank);
    if (placeA !== placeB) return placeA < placeB ? -1 : 1;
    return (positions.get(a.key) ?? -1) - (positions.get(b.key) ?? -1);
  };
}
