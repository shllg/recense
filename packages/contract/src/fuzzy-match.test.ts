import { expect, test } from "vitest";
import { createItemFilter, fuzzyMatch, fuzzyMatchFields, matchItemFields } from "./fuzzy-match.ts";
import { LIMITS } from "./limits.ts";

test("matches ordered letters with gaps and refuses missing or reversed letters", () => {
  expect(fuzzyMatch("nxtfl", "Next file")).not.toBeNull();
  expect(fuzzyMatch("xyz", "Next file")).toBeNull();
  expect(fuzzyMatch("tx", "Next file")).toBeNull();
  expect(fuzzyMatch("nn", "Next file")).toBeNull();
});

test("favors word starts and consecutive letters", () => {
  expect(fuzzyMatch("nf", "Next file")).toBeGreaterThan(fuzzyMatch("nf", "Switch the inbox filter") as number);
  expect(fuzzyMatch("snoo", "Snooze")).toBeGreaterThan(fuzzyMatch("snoo", "See new options only") as number);
  expect(fuzzyMatch("nf", "Next-file")).toBe(fuzzyMatch("nf", "Next file"));
});

test("favors complete issue numbers over longer numbers with the same prefix", () => {
  expect(fuzzyMatch("175", "recense-175-a")).toBeGreaterThan(fuzzyMatch("175", "recense-1750-other") as number);
  expect(fuzzyMatch("18", "recense-18-x")).toBeGreaterThan(fuzzyMatch("18", "recense-184-y") as number);
  expect(fuzzyMatch("175", "recense-175")).toBeGreaterThan(fuzzyMatch("175", "recense-1750") as number);
});

test("rejects missing first or middle letters without affecting repeated calls", () => {
  const score = fuzzyMatch("nxtfl", "Next file");
  expect(score).not.toBeNull();
  expect(fuzzyMatch("zxtfl", "Next file")).toBeNull();
  expect(fuzzyMatch("nxzfl", "Next file")).toBeNull();
  expect(fuzzyMatch("nxtfl", "Next file")).toBe(score);
});

test("matches every query word independently of word order", () => {
  expect(fuzzyMatch("tab files", "Files tab")).not.toBeNull();
  expect(fuzzyMatch("files tab", "Files tab")).toBe(fuzzyMatch("tab files", "Files tab"));
  expect(fuzzyMatch("files missing", "Files tab")).toBeNull();
  expect(fuzzyMatch("  files\t tab\n", "Files tab")).toBe(fuzzyMatch("files tab", "Files tab"));
});

test("ignores case and matches an empty query with zero", () => {
  expect(fuzzyMatch("NXTfl", "NEXT File")).toBe(fuzzyMatch("nxtfl", "Next file"));
  expect(fuzzyMatch("", "Next file")).toBe(0);
  expect(fuzzyMatch(" \t\n", "")).toBe(0);
  expect(fuzzyMatch("n", "")).toBeNull();
});

test("chooses the best alignment even after an earlier matching start or letter", () => {
  expect(fuzzyMatch("snoo", "s nothing Snooze")).toBeGreaterThan(fuzzyMatch("snoo", "s nothing only once") as number);
  expect(fuzzyMatch("abc", "a bxybc")).toBeGreaterThan(fuzzyMatch("abc", "a bxyxc") as number);
  expect(fuzzyMatch("files", "Files")).toBeGreaterThan(fuzzyMatch("files", "Open Files") as number);
});

test("matches words across fields independently of case and word order", () => {
  const texts = ["Performance harness", "recense-175-harness", "Workshop"] as const;
  const score = (fuzzyMatch("175", texts[1]) as number) + (fuzzyMatch("perf", texts[0]) as number);
  expect(fuzzyMatchFields("175 PERF", texts)).toBe(score);
  expect(fuzzyMatchFields("perf\t175", texts)).toBe(score);
});

test("never joins letters from different fields for one word", () => {
  expect(fuzzyMatchFields("abc", ["ab", "c"])).toBeNull();
  expect(fuzzyMatchFields("alpha missing", ["Alpha", "Beta"])).toBeNull();
  expect(fuzzyMatchFields("alpha", [])).toBeNull();
});

test("blank field queries score zero, including without fields", () => {
  expect(fuzzyMatchFields("", ["Alpha"])).toBe(0);
  expect(fuzzyMatchFields(" \t\n", [])).toBe(0);
});

test("uses only the best matching field for each word", () => {
  const texts = ["Open Files", "Files", "files"];
  expect(fuzzyMatchFields("files", texts)).toBe(fuzzyMatch("files", "Files"));
  expect(fuzzyMatchFields("files", texts.toReversed())).toBe(fuzzyMatch("files", "Files"));
});

test("item fields share the palette scores and each stops at the title limit", () => {
  const item = { title: "Changes", origin: { name: "Workshop" }, branch: "issue-17", project: "Atlas" };
  expect(matchItemFields("chg wrk 17 atls", item)).toBe(
    fuzzyMatchFields("chg wrk 17 atls", ["Changes", "Workshop", "issue-17", "Atlas"]),
  );
  expect(matchItemFields("17", { ...item, branch: null, project: null })).toBeNull();
  const long = `${"x".repeat(LIMITS.titleChars)}needle`;
  expect(matchItemFields("needle", { title: long, origin: { name: long }, project: long, branch: long })).toBeNull();
});

test("the Done filter accepts exactly the palette's matches on bounded item fields", () => {
  const item = { title: "İstanbul café", origin: { name: "Mill" }, branch: "issue-17", project: "Atlas" };
  for (const [query, expected] of [
    ["", true],
    [" \t\n", true],
    ["atls\t17 mill CÉ", true],
    ["CÉ mill 17 atls", true],
    ["17mill", false],
    ["71", false],
    ["lll", false],
    ["ll ll", true],
    ["i\u0307s", true],
    ["İST", true],
  ] as const) {
    expect(matchItemFields(query, item) !== null).toBe(expected);
    expect(createItemFilter(query)(item)).toBe(expected);
  }
  // The final İ fits before lowercasing expands it into two code units. The following z is cut.
  const title = `${"x".repeat(LIMITS.titleChars - 1)}İz`;
  const cut = { title, origin: { name: title }, branch: title, project: title };
  for (const [query, expected] of [
    ["i\u0307", true],
    ["z", false],
  ] as const) {
    expect(matchItemFields(query, cut) !== null).toBe(expected);
    expect(createItemFilter(query)(cut)).toBe(expected);
  }
});
