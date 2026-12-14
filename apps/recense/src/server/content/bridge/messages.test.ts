import { FrameToParent, LIMITS, LINKS, ParentToFrame } from "@recense/contract";
import {
  DIAGRAM_COUNT_MAX,
  DIAGRAM_DIMENSION_MAX,
  DIAGRAM_REQUEST_MAX,
  DIAGRAM_SOURCE_MAX,
  DIAGRAM_SVG_MAX,
  DIAGRAM_TOTAL_MAX,
  FRAME_FRAGMENT_CHARS,
  FRAME_GALLERY_CHARS,
  FRAME_MESSAGE_TYPES,
  FRAME_THEME_ENTRIES,
  FRAME_THEME_KEY_CHARS,
  ISSUE_REFS,
} from "@recense/contract/rules";
import { expect, test } from "vitest";
import { parentMessage } from "./messages.ts";

type Fields = Record<string, unknown>;
type Examples<T> = { message: T; optional?: string; valid?: Fields[]; invalid?: Fields[] };

const threadId = "00000000-0000-4000-8000-000000000001";
const span = { quote: "seed", prefix: "", suffix: "" };
const anchor = { threadId, ...span };
const mark = { index: 0, revision: 1 };
const key = { key: "c", mod: false, altKey: false, shiftKey: false };
const image = { path: "seed.png", caption: "Seed" };
const diagram = { source: "graph LR", mode: "light" as const, width: 1 };
const rect = { top: 0, left: 0, width: 1, height: 1 };
const long = (limit: number) => "x".repeat(limit + 1);
const badPath = Array.from({ length: LIMITS.pathChars / 2 + 1 }, () => "x").join("/");
const sprout = "🌱";
const unicodePath = Array(25).fill(sprout.repeat(100)).join("/");
const badSpan = [
  { quote: "" },
  { quote: long(LIMITS.quoteChars) },
  { prefix: long(LIMITS.prefixSuffixChars) },
  { suffix: long(LIMITS.prefixSuffixChars) },
];
const badMaps = [
  Array(1),
  new Date(),
  { "two--parts": "#abcdef" },
  { ["__proto__"]: "#abcdef" },
  { [long(FRAME_THEME_KEY_CHARS)]: "#abcdef" },
  { ink: long(64) },
  { ink: "oklch(1 0.6 0)" },
  Object.fromEntries(Array.from({ length: FRAME_THEME_ENTRIES + 1 }, (_, i) => [String(i), "#abcdef"])),
];
const toFrame: Examples<ParentToFrame>[] = [
  { message: { type: "recense:layout", wide: false } },
  {
    message: { type: "recense:layout", wide: true, width: "wide", prose: 16, code: 14 },
    invalid: [{ width: "small" }, { prose: 19 }, { code: 16 }, { prose: 14 }, { code: 11 }],
  },
  {
    message: { type: "recense:theme", mode: "dark", scales: { ink: "#abcdef" }, tokens: { text: "n-25" } },
    valid: [{ mode: "light", scales: {}, tokens: { text: "oklch(0 0 0)" } }],
    invalid: [
      { mode: "system" },
      ...badMaps.flatMap((map) => [{ scales: map }, { tokens: map }]),
      { scales: { ink: "n-25" } },
      { tokens: { text: "made-up" } },
    ],
  },
  {
    message: { type: "recense:repo", url: "https://example.org/o/r" },
    invalid: [{ url: "https://example.org/o/r/" }, { url: `https://example.org/o/${long(LINKS.urlChars)}` }],
  },
  {
    message: { type: "recense:docs", paths: ["docs/seed.md"] },
    valid: [{ paths: [] }, { paths: [unicodePath] }],
    invalid: [badPath, long(LIMITS.pathSegmentChars), "/absolute", "a/../b", "\ud800"].map((path) => ({
      paths: ["good", path],
    })),
  },
  {
    message: { type: "recense:highlight", anchors: [anchor] },
    valid: [{ anchors: [] }],
    invalid: [
      ...badSpan,
      { quote: sprout.repeat(LIMITS.quoteChars / 2 + 1) },
      { prefix: sprout.repeat(LIMITS.prefixSuffixChars / 2 + 1) },
      { suffix: sprout.repeat(LIMITS.prefixSuffixChars / 2 + 1) },
      { threadId: `${threadId}a` },
      { extra: true },
    ].map((patch) => ({ anchors: [anchor, { ...anchor, ...patch }] })),
  },
  { message: { type: "recense:scroll", threadId }, invalid: [{ threadId: `${threadId}a` }] },
  {
    message: {
      type: "recense:jump",
      prefixLength: 0,
      quoteLength: 1,
      suffixLength: 0,
      hash: "a".repeat(16),
      tag: "b".repeat(32),
    },
    invalid: [
      { prefixLength: LIMITS.prefixSuffixChars + 1 },
      { suffixLength: LIMITS.prefixSuffixChars + 1 },
      { quoteLength: LIMITS.quoteChars + 1 },
      { quoteLength: 0 },
      { hash: "0".repeat(17) },
      { tag: "0".repeat(33) },
      { hash: "G".repeat(16) },
    ],
  },
  { message: { type: "recense:jump-clear" } },
  {
    message: { type: "recense:goto", heading: 0, label: "Seed", fraction: 0.5 },
    optional: "fraction",
    valid: [{ fraction: undefined }, { label: sprout.repeat(LIMITS.headingTextChars) }],
    invalid: [
      { heading: LIMITS.headingsPerDoc },
      { label: long(LIMITS.headingTextChars) },
      { fraction: 1.01 },
      { fraction: NaN },
    ],
  },
  {
    message: { type: "recense:changed", parts: 1, marks: [mark], level: "quiet" },
    optional: "level",
    valid: [{ level: undefined }, { level: "off" }, { level: "full" }],
    invalid: [
      { parts: LIMITS.htmlPartsPerDoc + 1 },
      { level: "other" },
      { marks: [mark, mark] },
      { marks: [{ ...mark, index: 1 }] },
      { marks: [{ ...mark, revision: Number.MAX_SAFE_INTEGER + 1 }] },
      { marks: [{ ...mark, extra: true }] },
      { marks: Array(1) },
      { marks: [Object.assign(new Date(), mark)] },
      { marks: Array(LIMITS.htmlPartsPerDoc + 1).fill(mark) },
    ],
  },
  {
    message: { type: "recense:diagram", request: 1, index: 0, svg: "<svg/>", width: 1, height: 1 },
    invalid: [
      { request: DIAGRAM_REQUEST_MAX + 1 },
      { index: DIAGRAM_COUNT_MAX },
      { svg: `<svg${long(DIAGRAM_SVG_MAX)}` },
      { svg: `<svg${sprout.repeat(DIAGRAM_SVG_MAX / 2)}` },
      { svg: "<svg\ud800" },
      { svg: "text" },
      { width: DIAGRAM_DIMENSION_MAX + 1 },
      { height: DIAGRAM_DIMENSION_MAX + 1 },
      { svg: null },
    ],
  },
  { message: { type: "recense:diagram", request: 1, index: 0, svg: null }, invalid: [{ width: 1 }, { svg: "<svg/>" }] },
  {
    message: { type: "recense:commenting", enabled: true, key, hint: "Comment" },
    optional: "hint",
    valid: [{ hint: undefined }, { key: null }, { key: { ...key, key: "?", shiftKey: null } }],
    invalid: [
      { hint: long(LIMITS.commentHintChars) },
      { hint: sprout.repeat(LIMITS.commentHintChars / 2 + 1) },
      { hint: "" },
      { hint: "x\ny" },
      { key: { ...key, key: "cc" } },
      { key: { ...key, shiftKey: null } },
      { key: { ...key, key: "A" } },
      { key: { ...key, extra: true } },
    ],
  },
  { message: { type: "recense:clear-selection" } },
  {
    message: { type: "recense:show-thread", threadId, reveal: true },
    valid: [{ threadId: null }],
    invalid: [{ threadId: `${threadId}a` }],
  },
];

const fromFrame: Examples<FrameToParent>[] = [
  { message: { type: "recense:ready" } },
  { message: { type: "recense:anchor", ...span }, invalid: badSpan },
  { message: { type: "recense:ambiguous" } },
  { message: { type: "recense:pick", ...span }, invalid: badSpan },
  { message: { type: "recense:unpick" } },
  { message: { type: "recense:comment" } },
  { message: { type: "recense:deselect" } },
  {
    message: { type: "recense:navigate", path: "seed.html", fragment: "part" },
    invalid: [
      { fragment: long(FRAME_FRAGMENT_CHARS) },
      { fragment: "\ud800" },
      { path: badPath },
      { path: long(LIMITS.pathSegmentChars) },
    ],
  },
  { message: { type: "recense:issue", number: 1 }, invalid: [{ number: ISSUE_REFS.maxNumber + 1 }] },
  {
    message: { type: "recense:position", heading: 0, fraction: 0.5 },
    valid: [{ heading: null, fraction: 0 }],
    invalid: [{ heading: LIMITS.headingsPerDoc }, { fraction: 1.01 }, { heading: null }],
  },
  { message: { type: "recense:jumped", found: false } },
  {
    message: { type: "recense:image", images: [image], index: 0 },
    invalid: [
      { images: [{ ...image, path: long(LIMITS.pathChars) }] },
      { images: [{ ...image, caption: long(LIMITS.quoteChars) }] },
      { images: Array(LIMITS.filesPerRevision + 1).fill(image) },
      { index: 1 },
      { images: [] },
      {
        images: Array(Math.floor(FRAME_GALLERY_CHARS / LIMITS.quoteChars) + 1).fill({
          ...image,
          caption: "x".repeat(LIMITS.quoteChars),
        }),
      },
    ],
  },
  {
    message: { type: "recense:diagrams", request: 1, diagrams: [diagram] },
    invalid: [
      { request: DIAGRAM_REQUEST_MAX + 1 },
      { diagrams: Array(DIAGRAM_COUNT_MAX + 1).fill(diagram) },
      { diagrams: [{ ...diagram, mode: "custom" }] },
      { diagrams: [{ ...diagram, width: DIAGRAM_DIMENSION_MAX + 1 }] },
      { diagrams: [{ ...diagram, source: long(DIAGRAM_SOURCE_MAX) }] },
      {
        diagrams: Array(Math.floor(DIAGRAM_TOTAL_MAX / DIAGRAM_SOURCE_MAX) + 1).fill({
          ...diagram,
          source: "x".repeat(DIAGRAM_SOURCE_MAX),
        }),
      },
    ],
  },
  {
    message: { type: "recense:thread-click", threadId },
    valid: [{ threadId: null }],
    invalid: [{ threadId: `${threadId}a` }],
  },
  {
    message: { type: "recense:thread-rect", threadId, rect },
    valid: [{ rect: null }],
    invalid: [
      { threadId: `${threadId}a` },
      ...Object.keys(rect).map((key) => ({ rect: { ...rect, [key]: LIMITS.rectPx + 1 } })),
    ],
  },
];

// Mutate one field at a time, including array entries and the fields of nested objects.
function* wrongTypes(value: unknown): Generator<[string, unknown]> {
  yield ["", typeof value === "number" ? "number" : 42];
  if (Array.isArray(value)) {
    for (const [index, entry] of value.entries()) {
      for (const [path, wrong] of wrongTypes(entry)) yield [`[${index}]${path}`, value.with(index, wrong)];
    }
  } else if (value !== null && typeof value === "object") {
    for (const [field, entry] of Object.entries(value)) {
      for (const [path, wrong] of wrongTypes(entry)) yield [`.${field}${path}`, { ...value, [field]: wrong }];
    }
  }
}

function checkExamples<T extends { type: string }>(
  example: Examples<T>,
  check: (data: unknown, expected: boolean, label: string) => void,
) {
  const { message, valid, invalid } = example;
  check(message, true, "valid");
  for (const patch of valid ?? []) check({ ...message, ...patch }, true, `valid ${Object.keys(patch)}`);
  for (const [index, patch] of (invalid ?? []).entries())
    check({ ...message, ...patch }, false, `invalid ${Object.keys(patch)} (${index})`);
  // For a message with only a type, one extra field exceeds its entire payload.
  check({ ...message, extra: true }, false, "extra field");
  for (const field of Object.keys(message)) {
    const missing: Fields = { ...message };
    delete missing[field];
    check(missing, field === example.optional, `missing ${field}`);
  }
  for (const [path, wrong] of wrongTypes(message)) check(wrong, false, `wrong type at ${path}`);
}

test.each(toFrame)("bridge and schema agree for $message.type", (example) => {
  checkExamples(example, (data, expected, label) => {
    const parsed = ParentToFrame.safeParse(data).success;
    expect(parsed, label).toBe(expected);
    expect(parentMessage(data) !== null, label).toBe(parsed);
  });
});

test.each(fromFrame)("the parent parses $message.type", (example) => {
  checkExamples(example, (data, expected, label) =>
    expect(FrameToParent.safeParse(data).success, label).toBe(expected),
  );
});

test("both message lists cover exactly their union and examples", () => {
  expect(new Set(FRAME_MESSAGE_TYPES.toFrame)).toEqual(
    new Set(ParentToFrame.options.map((option) => option.shape.type.value)),
  );
  expect(new Set(FRAME_MESSAGE_TYPES.toParent)).toEqual(
    new Set(FrameToParent.options.map((option) => option.shape.type.value)),
  );
  expect(new Set(toFrame.map(({ message }) => message.type))).toEqual(new Set(FRAME_MESSAGE_TYPES.toFrame));
  expect(new Set(fromFrame.map(({ message }) => message.type))).toEqual(new Set(FRAME_MESSAGE_TYPES.toParent));
});

test("each parent example exercises every field of its union variant", () => {
  const shape = (type: string, fields: string[]) => [type, ...fields.sort()].join(" ");
  expect(toFrame.map(({ message }) => shape(message.type, Object.keys(message))).sort()).toEqual(
    ParentToFrame.options.map((option) => shape(option.shape.type.value, Object.keys(option.shape))).sort(),
  );
});
