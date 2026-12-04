// @vitest-environment node
import { readFile } from "node:fs/promises";
import { WRITEUP_SECTION_KEYS, type WriteupSectionKey } from "@recense/contract";
import { expect, test } from "vitest";
import {
  type DepthLayer,
  FRAME_CLOSING_SECTION,
  topicSlugFromBlockId,
  topicSlugFromSectionKey,
  WRITEUP_SECTION_NAMES,
  writeupSectionLayer,
  writeupSectionName,
} from "./writeup-sections.ts";

test("names the fixed sections in contract order", () => {
  expect(Object.keys(WRITEUP_SECTION_NAMES)).toEqual(WRITEUP_SECTION_KEYS);
  expect(writeupSectionName("needsYou")).toBe("Needs you");
  expect(writeupSectionName("t-search-why")).toBeUndefined();
  expect(writeupSectionName("constructor")).toBeUndefined();
  expect(writeupSectionName("__proto__")).toBeUndefined();
});

const layers: Record<WriteupSectionKey, [legacy: DepthLayer, newLayout: DepthLayer]> = {
  overview: ["decide", "frame"],
  tldr: ["decide", "decide"],
  whyItMatters: ["frame", "frame"],
  newInRevision: ["decide", "decide"],
  needsYou: ["decide", "decide"],
  review: ["frame", "frame"],
  checked: ["frame", "frame"],
  notChecked: ["frame", "frame"],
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

test("Deviations closes Frame in both layouts", () => {
  expect(FRAME_CLOSING_SECTION).toBe("deviations");
  expect(writeupSectionLayer(FRAME_CLOSING_SECTION, false)).toBe("frame");
  expect(writeupSectionLayer(FRAME_CLOSING_SECTION, true)).toBe("frame");
});

test.each([false, true])("places topic sections in the topics layer (new layout %s)", (newLayout) => {
  expect(writeupSectionLayer("t-shelf-search-body", newLayout)).toBe("topics");
  expect(writeupSectionLayer("t-shelf-search-missing", newLayout)).toBe("frame");
});

test.each(["why", "example", "body"])("reads a hyphenated topic slug from %s sections and blocks", (part) => {
  const section = `t-shelf-body-${part}`;
  const block = `${section}-abcdef12`;
  expect(topicSlugFromSectionKey(section)).toBe("shelf-body");
  expect(topicSlugFromSectionKey(`${section}-2`)).toBeUndefined();
  expect(topicSlugFromSectionKey(block)).toBeUndefined();
  expect(topicSlugFromBlockId(block)).toBe("shelf-body");
  expect(topicSlugFromBlockId(`${block}-2`)).toBe("shelf-body");
  expect(topicSlugFromBlockId(section)).toBeUndefined();
});

test.each(["overview", "t--why", "t-shelf-missing"])("rejects malformed topic section %s and its blocks", (key) => {
  expect(topicSlugFromSectionKey(key)).toBeUndefined();
  expect(topicSlugFromBlockId(`${key}-12345678`)).toBeUndefined();
});

test.each(["t-shelf-why-nohash", "t-shelf-why-12345678-extra"])("rejects malformed topic block ID %s", (id) => {
  expect(topicSlugFromBlockId(id)).toBeUndefined();
});

test.each(["writeup-facts.ts", "thread-places.ts", "writeup-sections.ts", "resolve-file.ts", "topics.ts"])(
  "%s keeps its imports outside components",
  async (file) => {
    const source = await readFile(new URL(file, import.meta.url), "utf8");
    expect(source).not.toMatch(/["'`]\.\.\/components\//);
  },
);
