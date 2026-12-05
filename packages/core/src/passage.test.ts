import { expect, test } from "vitest";
import { findPassage, passageFingerprint } from "./passage.ts";

test("the two words encode UTF-16 context and the exact quote length", () => {
  expect(passageFingerprint("", "a", "")).toEqual({
    prefixLength: 0,
    quoteLength: 1,
    suffixLength: 0,
    hash: "0000006100000061",
  });
  expect(passageFingerprint("dry ", "seeds", " grow").hash).toBe("587d6ae6432797c6");
  const fingerprint = passageFingerprint("🌱".slice(1), "seed", "🌿".slice(0, 1));
  expect(fingerprint).toMatchObject({ prefixLength: 1, quoteLength: 4, suffixLength: 1 });
  expect(findPassage("soil 🌱seed🌿", fingerprint)).toBe(7);
});
test.each([
  ["[seed] bed", 1],
  ["bed [seed]", 5],
  ["[seed]", 1],
  ["seed", -1],
  ["[seed][seed]", -1],
] as const)("resolves a unique context window in %j", (text, offset) => {
  expect(findPassage(text, passageFingerprint("[", "seed", "]"))).toBe(offset);
});
test("empty context accepts a unique quote and rejects overlapping hits", () => {
  const span = passageFingerprint("", "aa", "");
  expect(findPassage("baa", span)).toBe(1);
  expect(findPassage("aaa", span)).toBe(-1);
});
