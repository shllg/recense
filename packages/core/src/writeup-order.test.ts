import { OTHER_TOPIC, type RenderedWriteup, WRITEUP_SECTION_KEYS, type WriteupSectionKey } from "@recense/contract";
import { describe, expect, test } from "vitest";
import {
  type DepthLayer,
  FRAME_CARD,
  HIDDEN_COMMENTS_GROUP,
  RISK_CARD,
  rankedTopics,
  TOPIC_INDEX,
  writeupOrder,
  writeupPart,
  writeupSectionLayer,
} from "./writeup-order.ts";

test("ranks topics by their 1-based position in review order, skipping Other", () => {
  const first = { slug: "water", importance: 20 };
  const second = { slug: "seed", importance: 10 };
  expect(rankedTopics([first, { slug: OTHER_TOPIC.slug, importance: 0 }, second])).toEqual([
    { topic: first, rank: 1 },
    { topic: second, rank: 2 },
  ]);
});

const layers: Record<WriteupSectionKey, [legacy: DepthLayer, openingCard: DepthLayer]> = {
  overview: ["decide", "frame"],
  tldr: ["decide", "decide"],
  // With the opening card, Why it matters belongs to TL;DR and Checked and Not checked belong to Risk.
  whyItMatters: ["frame", "decide"],
  checked: ["frame", "decide"],
  notChecked: ["frame", "decide"],
  newInRevision: ["decide", "decide"],
  needsYou: ["decide", "decide"],
  review: ["frame", "frame"],
  outOfScope: ["frame", "frame"],
  whereToLook: ["decide", "decide"],
  context: ["trail", "trail"],
  deviations: ["frame", "frame"],
  decisions: ["trail", "trail"],
  glossary: ["trail", "trail"],
};

test.each(WRITEUP_SECTION_KEYS)("places %s in the expected layer in both layouts", (key) => {
  expect(writeupSectionLayer(key, false)).toBe(layers[key][0]);
  expect(writeupSectionLayer(key, true)).toBe(layers[key][1]);
});

test.each([
  [RISK_CARD, "decide"],
  [FRAME_CARD, "frame"],
  [TOPIC_INDEX, "frame"],
  [HIDDEN_COMMENTS_GROUP, "trail"],
  ["t-shelf-search-body", "topics"],
  ["t-shelf-search-missing", "frame"],
])("places reader part %s in %s in both layouts", (key, layer) => {
  expect(writeupSectionLayer(key, false)).toBe(layer);
  expect(writeupSectionLayer(key, true)).toBe(layer);
});

test("only stored sections shown in the opening cards take their card's place", () => {
  const cards = new Map([
    ["whyItMatters", "tldr"],
    ["checked", RISK_CARD],
    ["notChecked", RISK_CARD],
    ["whereToLook", RISK_CARD],
    ["overview", FRAME_CARD],
    ["outOfScope", FRAME_CARD],
  ]);
  for (const key of [...WRITEUP_SECTION_KEYS, TOPIC_INDEX, RISK_CARD, FRAME_CARD, HIDDEN_COMMENTS_GROUP, "t-map-why"]) {
    expect(writeupPart(key, false)).toBe(key);
    expect(writeupPart(key, true)).toBe(cards.get(key) ?? key);
  }
});

const topicKeys = ["t-other-why", "t-other-body", "t-water-why", "t-seed-why"] as const;
const ranks = new Map([
  ["t-seed-why", 1],
  ["t-water-why", 2],
]);

type SectionKey = RenderedWriteup["sections"][number]["key"];
type CardMetadata = Pick<RenderedWriteup, "newInRevision" | "needsYou">;
const cards = {
  newInRevision: [{ blockIds: ["newInRevision-12345678"] }],
  needsYou: [{ kind: "answer", blockIds: ["needsYou-12345678"] }],
} satisfies CardMetadata;

function storedSections(keys: readonly SectionKey[]): RenderedWriteup["sections"] {
  return keys.map((key) => ({ key, label: key, topic: null, blocks: [] }));
}

function order(
  stored: readonly SectionKey[],
  readerParts: string[],
  openingCard: boolean,
  metadata: CardMetadata = {},
) {
  // Start in reverse so a passing order cannot rely on the sequence in which groups were pushed.
  return [...stored, ...readerParts]
    .reverse()
    .map((key) => ({ key, rank: ranks.get(key) }))
    .sort(writeupOrder({ sections: storedSections(stored), ...metadata }, openingCard))
    .map(({ key }) => key);
}

test("an older TL;DR after Overview anchors revision news and Needs you there", () => {
  expect(order(["needsYou", "overview", "tldr", "newInRevision"], [], false, cards)).toEqual([
    "overview",
    "tldr",
    "newInRevision",
    "needsYou",
  ]);
});

test("a stored opening TL;DR keeps Why it matters ahead of revision news and Needs you", () => {
  expect(order(["tldr", "needsYou", "newInRevision", "whyItMatters"], [], true, cards)).toEqual([
    "tldr",
    "whyItMatters",
    "newInRevision",
    "needsYou",
  ]);
});

test("without TL;DR revision news and Needs you open Decide before a stored Overview", () => {
  expect(order(["overview", "needsYou", "newInRevision"], [], false, cards)).toEqual([
    "newInRevision",
    "needsYou",
    "overview",
  ]);
});

test("a TL;DR card without a stored TL;DR still leads Why it matters, revision news and Needs you", () => {
  expect(order(["needsYou", "newInRevision", "whyItMatters"], ["tldr"], true, cards)).toEqual([
    "tldr",
    "whyItMatters",
    "newInRevision",
    "needsYou",
  ]);
});

describe.each([
  {
    name: "two plain sections",
    metadata: {},
    afterTldr: ["newInRevision", "needsYou"],
    olderWithoutTldr: ["overview", "newInRevision", "needsYou"],
  },
  {
    name: "only a news card",
    metadata: { newInRevision: cards.newInRevision },
    afterTldr: ["newInRevision", "needsYou"],
    olderWithoutTldr: ["newInRevision", "overview", "needsYou"],
  },
  {
    name: "only a Needs you card",
    metadata: { needsYou: cards.needsYou },
    afterTldr: ["needsYou", "newInRevision"],
    olderWithoutTldr: ["needsYou", "overview", "newInRevision"],
  },
  {
    name: "both cards",
    metadata: cards,
    afterTldr: ["newInRevision", "needsYou"],
    olderWithoutTldr: ["newInRevision", "needsYou", "overview"],
  },
])("Decide with $name", ({ metadata, afterTldr, olderWithoutTldr }) => {
  test("older layout with a stored TL;DR", () => {
    expect(order(["overview", "tldr", "newInRevision", "needsYou"], [], false, metadata)).toEqual([
      "overview",
      "tldr",
      ...afterTldr,
    ]);
  });

  test("older layout without a stored TL;DR", () => {
    expect(order(["overview", "newInRevision", "needsYou"], [], false, metadata)).toEqual(olderWithoutTldr);
  });

  test.each([true, false])("opening card with stored TL;DR=%s", (hasTldr) => {
    const stored: SectionKey[] = ["whyItMatters", "newInRevision", "needsYou", "overview"];
    if (hasTldr) stored.unshift("tldr");
    expect(order(stored, hasTldr ? [] : ["tldr"], true, metadata)).toEqual([
      "tldr",
      "whyItMatters",
      ...afterTldr,
      "overview",
    ]);
  });
});

test("opening cards lead their sections, Deviations closes Frame before Topics, and Trail follows ranked and unranked topics", () => {
  const stored: SectionKey[] = [
    "tldr",
    "whyItMatters",
    "newInRevision",
    "needsYou",
    "checked",
    "notChecked",
    "overview",
    "outOfScope",
    "whereToLook",
    "context",
    "deviations",
    "decisions",
    "glossary",
    ...topicKeys,
  ];
  expect(order(stored, [RISK_CARD, FRAME_CARD, TOPIC_INDEX, HIDDEN_COMMENTS_GROUP], true)).toEqual([
    "tldr",
    "whyItMatters",
    "newInRevision",
    "needsYou",
    RISK_CARD,
    "checked",
    "notChecked",
    "whereToLook",
    FRAME_CARD,
    "overview",
    "outOfScope",
    "deviations",
    TOPIC_INDEX,
    "t-seed-why",
    "t-water-why",
    "t-other-why",
    "t-other-body",
    "decisions",
    "context",
    "glossary",
    HIDDEN_COMMENTS_GROUP,
  ]);
});

test("older writeups keep their stored introduction and put ranked topics between Frame and Trail", () => {
  const stored: SectionKey[] = [
    "overview",
    "tldr",
    "newInRevision",
    "needsYou",
    "deviations",
    "decisions",
    "glossary",
    ...topicKeys,
  ];
  expect(order(stored, [TOPIC_INDEX, HIDDEN_COMMENTS_GROUP], false)).toEqual([
    "overview",
    "tldr",
    "newInRevision",
    "needsYou",
    "deviations",
    TOPIC_INDEX,
    "t-seed-why",
    "t-water-why",
    "t-other-why",
    "t-other-body",
    "decisions",
    "glossary",
    HIDDEN_COMMENTS_GROUP,
  ]);
});

test("ranked and unranked topics compare antisymmetrically, including to themselves", () => {
  const compare = writeupOrder({ sections: storedSections(topicKeys) }, true);
  const groups = topicKeys.map((key) => ({ key, rank: ranks.get(key) }));
  for (const a of groups) {
    for (const b of groups) {
      expect(Math.sign(compare(a, b)) + Math.sign(compare(b, a))).toBe(0);
    }
  }
});
