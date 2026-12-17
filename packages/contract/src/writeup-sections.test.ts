import { expect, test } from "vitest";
import { NewInRevisionSection, WriteupInput, writeupIsEmpty } from "./manifest.ts";
import { BlockId } from "./target.ts";
import { isWriteupSectionKey, WRITEUP_SECTION_KEYS, type WriteupSectionKey } from "./writeup-sections.ts";

test("the ordered section keys are unique and match the writeup input fields", () => {
  expect(new Set(WRITEUP_SECTION_KEYS).size).toBe(WRITEUP_SECTION_KEYS.length);
  expect(Object.keys(WriteupInput.shape).filter((key) => key !== "area" && key !== "topics")).toEqual(
    WRITEUP_SECTION_KEYS,
  );
});

test.each(WRITEUP_SECTION_KEYS)("recognizes %s as a fixed section and block ID prefix", (key) => {
  expect(isWriteupSectionKey(key)).toBe(true);
  expect(BlockId.safeParse(`${key}-12345678`).success).toBe(true);
});

test.each(["t-x-why", "doc-12345678", "qs", "q-export", "constructor", "__proto__", ""])(
  "rejects %j as a fixed section",
  (key) => {
    expect(isWriteupSectionKey(key)).toBe(false);
  },
);

test("preserves the block ID pattern", () => {
  expect(BlockId.toJSONSchema().pattern).toBe(
    /^(?:overview|tldr|whyItMatters|newInRevision|needsYou|review|checked|notChecked|outOfScope|whereToLook|context|deviations|decisions|glossary|t-[a-z0-9][a-z0-9-]{0,63}-(?:why|example|body)|qs|q-[a-z0-9][a-z0-9-]{0,63}|doc-[0-9a-f]{8})-[0-9a-f]{8}(?:-(?:[2-9]|[1-9][0-9]+))?$/
      .source,
  );
  expect(BlockId.safeParse("nope-12345678").success).toBe(false);
});

test("keeps revision section choices in their published order", () => {
  expect(NewInRevisionSection.options).toEqual([
    "overview",
    "tldr",
    "whyItMatters",
    "checked",
    "notChecked",
    "outOfScope",
    "whereToLook",
    "context",
    "deviations",
    "decisions",
    "glossary",
  ]);
});

const sectionText = {
  overview: "A library.",
  tldr: "Search the shelves.",
  whyItMatters: "Find a book.",
  newInRevision: [{ text: "Added a shelf." }],
  needsYou: [{ kind: "decide", text: "Choose a label." }],
  review: { level: "skim", reason: "Small change." },
  checked: [{ kind: "read", text: "Shelf names." }],
  notChecked: "Book titles.",
  outOfScope: "Loans.",
  whereToLook: "The catalog.",
  context: "Shelves have names.",
  deviations: "Kept the original names.",
  decisions: "Group by title.",
  glossary: [{ term: "Shelf", definition: "A group of books." }],
} satisfies Required<Pick<WriteupInput, WriteupSectionKey>>;

test.each(WRITEUP_SECTION_KEYS)("checks emptiness when %s holds the only writeup text", (key) => {
  const writeup = { overview: "", tldr: "", decisions: null, topics: {}, [key]: sectionText[key] };
  expect(writeupIsEmpty(writeup)).toBe(key === "review");
});
