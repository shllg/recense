import { expect, test, vi } from "vitest";
import { findPassage, passageFingerprint } from "./passage.ts";

test("the two words encode UTF-16 context and the exact quote length", () => {
  expect(passageFingerprint("", "a", "")).toEqual({
    prefixLength: 0,
    quoteLength: 1,
    suffixLength: 0,
    hash: "0000006100000061",
    tag: "022a6979e6dab7aa5ae4c3e5e45f7e97",
  });
  expect(passageFingerprint("dry ", "seeds", " grow").hash).toBe("587d6ae6432797c6");
  const fingerprint = passageFingerprint("🌱".slice(1), "seed", "🌿".slice(0, 1));
  expect(fingerprint).toMatchObject({
    prefixLength: 1,
    quoteLength: 4,
    suffixLength: 1,
    tag: "bd389e21d2894e147fcdbd4af22b0a1a",
  });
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

test("checks candidate tags and caps the prefilter before accepting a match", () => {
  // Force prefilter collisions in this test: windows ending in the same unit reach the tag check.
  const multiply = vi.spyOn(Math, "imul").mockReturnValue(0);
  try {
    const span = passageFingerprint("", "ax", "");
    expect(findPassage("bxax", span)).toBe(2);
    expect(findPassage("axbx", span)).toBe(0);
    expect(findPassage("bx", span)).toBe(-1);
    expect(findPassage(`${"bx".repeat(31)}ax`, span)).toBe(62);
    expect(findPassage(`ax${"bx".repeat(32)}`, span)).toBe(-1);
  } finally {
    multiply.mockRestore();
  }
});
test("rejects 33 identical windows", () => {
  expect(findPassage("a".repeat(33), passageFingerprint("", "a", ""))).toBe(-1);
});
