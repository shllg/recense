import { expect, test, vi } from "vitest";
import { lookAlikeKeys, needsKey } from "./look-alike.ts";
import { nameDigest } from "./sha256.ts";
import { shortestUniquePrefixes } from "./shortest-unique-prefixes.ts";

test.each([
  "Cafe\u0301",
  "ab\ud800",
  "ab\ufffd",
  "ma\u200bin",
  "ma\u00adin",
  "ma\ufe0fin",
  "1\ufe0f",
  "a\ufe0f\u20e3",
  "1\ufe0e\u20e3",
  "ma\u200ein",
  "ma\u202ein",
  "ma\u0000in",
  "\u{1f468}\u200da",
  "a\u200d\u{1f469}",
  "two\twords",
  "two\u00a0words",
  "two\u3000words",
  "two\u2028words",
  "two\u2800words",
  "two  words",
  " main",
  "main ",
  "\ufb01x",
  "m\u0430in",
  "\u0406nbox",
  "\u039fpen",
  "d\u2c9fc",
  "\u0561eb",
  "don\u02bct",
  "9\u0661\u0416",
  "9\u06f5\u0416",
  "\u0269nit",
  "a\u0251",
  "a\u0261",
  "a\u01c0",
  "\u0435\u0445\u0435",
  "\u0441\u043e\u0440",
  "\u0433\u2c9f\u0561\u0555\u054f\u0269",
  "\u03f2-\u03f9",
  "Plan \u0430",
  "main, key 0d6e407",
  "main key 0D6E407.",
  "key-1234567",
  "main, key \uff10\uff24\uff16\uff25\uff14\uff10\uff17",
  "main, key \u{1d7e4}\u{1d7e4}\u{1d7e4}\u{1d7e4}\u{1d7e4}\u{1d7e4}\u{1d7e4}",
  "main, key 123\ufe0f4567",
])("marks the name %j on its own", (name) => {
  expect(needsKey(name)).toBe(true);
});

test.each([
  "main",
  "Main",
  "na\u00efve",
  "Caf\u00e9",
  "\u041f\u0440\u043e\u0435\u043a\u0442 \u043e \u043f\u043e\u0433\u043e\u0434\u0435",
  "\u65e5\u672c\u8a9e\u30d7\u30ed\u30b8\u30a7\u30af\u30c8",
  "API\u4ed5\u69d8",
  "K\u0131rm\u0131z\u0131",
  "\u0237",
  "\u0395\u03bb\u03bb\u03b7\u03bd\u03b9\u03ba\u03ac",
  "API-\u042f",
  "Launch \u{1f680}",
  "\u2764\ufe0f notes",
  "\u2764\ufe0e",
  "\u{1f468}\u200d\u{1f469}\u200d\u{1f467}",
  "\u{1f469}\u{1f3fd}\u200d\u{1f4bb}",
  "\u2764\ufe0f\u200d\u{1f525}",
  "\u{1f44d}\u{1f3fd}\ufe0f",
  "build\u2460",
  "v\u00b2",
  "\u7b2c\uff11\u56de",
  "v\uff12",
  "v10",
  "v1-\u0660",
  "a0\u042f",
  "v1\u0660",
  "v\u0660",
  "\u06601",
  "a\u01c2",
  "a\u1d00",
  "a\ua730",
  "a\uab30",
  "a\u10d0",
  "turkey-20261216",
  "1key-abcdef0",
  "\u0416key-abcdef0",
  "1\ufe0f\u20e3",
  "#\ufe0f\u20e3",
  "*\ufe0f\u20e3",
  "\uff4d\uff41\uff49\uff4e",
  "don\u2019t",
  "feature/foo_bar-2",
  "Inbox",
  "I",
  "l",
])("keeps the name %j plain", (name) => {
  expect(needsKey(name)).toBe(false);
});

test("marked names receive digest prefixes, including distinct keys for ill-formed text", () => {
  const marked = ["ma\u200bin", "ab\ud800", "ab\ufffd"];
  const expected = new Map(marked.map((name) => [name, nameDigest(name).slice(0, 7)]));
  expect(lookAlikeKeys(["main", ...marked, "release", ...marked])).toEqual(expected);
  expect(new Set(expected.values()).size).toBe(marked.length);
  for (const name of marked) expect(lookAlikeKeys([name]).get(name)).toBe(expected.get(name));
});

const project = "\u041f\u0440\u043e\u0435\u043a\u0442";

test("plain twins receive keys only when both distinct names are present", () => {
  const twins = [`e ${project}`, `\u0435 ${project}`];
  const expected = new Map(twins.map((name) => [name, nameDigest(name).slice(0, 7)]));
  expect(lookAlikeKeys(twins)).toEqual(expected);
  for (const name of twins) {
    expect(lookAlikeKeys([name]).size).toBe(0);
    expect(lookAlikeKeys([name, name]).size).toBe(0);
  }
});

test.each([
  ["m\u0430in", "main"],
  ["fi\u2179-login", "fix-login"],
  ["\u217fain", "main"],
  ["e\u01ccoy-app", "enjoy-app"],
  ["\u{1d5c6}\u{1d5ba}\u{1d5c2}\u{1d5c7}", "main"],
  ["\u{1d696}\u{1d68a}\u{1d692}\u{1d697}", "main"],
  ["v1.\u{1d7e4}", "v1.2"],
  ["don\u02bct", "don\u2019t"],
  ["release \u02bc26", "release \u201926"],
])("marks %j on its own and leaves %j plain on the same list", (marked, plain) => {
  expect(needsKey(marked)).toBe(true);
  expect(lookAlikeKeys([plain, marked])).toEqual(new Map([[marked, nameDigest(marked).slice(0, 7)]]));
});

test.each([
  ["proj\u2026", "proj..."],
  ["x\u{1f44d}\ufe0f", "x\u{1f44d}"],
  ["\u2764\ufe0e notes", "\u2764\ufe0f notes"],
  ["\u{1f525}\u200d\u{1f525}", "\u{1f525}\u{1f525}"],
  ["1\ufe0f\u20e3", "1\u20e3"],
  ["Fix-Ilya", "Fix-llya"],
  ["f\u00edx", "f\u0131\u0301x"],
  ["\u0135", "\u0237\u0302"],
  ["\u02bc", "\u2019"],
  ["release \u02bc-26", "release \u2019-26"],
  ["\u0430\u0440\u0440/\u0436", "app/\u0436"],
  ["e-\u0416", "\u0435-\u0416"],
])("marks both %j and %j only when listed together", (left, right) => {
  expect(needsKey(left)).toBe(false);
  expect(needsKey(right)).toBe(false);
  const keys = lookAlikeKeys([left, right]);
  expect(keys.size).toBe(2);
  expect(keys.get(left)).not.toBe(keys.get(right));
});

test.each([
  ["\u0661\u06f1", "l"],
  ["\u0665\u06f5\u0966\u09e6\u0a66\u0ae6\u0b66\u0be6\u0c66\u0ce6\u0d66\u0e50\u0ed0\u1040", "o"],
])("folds the verified digits %j to %j", (digits, target) => {
  for (const digit of digits) {
    expect(needsKey(digit)).toBe(true);
    const twins = [`${digit}-\u0416`, `${target}-\u0416`];
    expect(lookAlikeKeys(twins).size).toBe(2);
  }
});

test.each([
  ["K\u0131rm\u0131z\u0131", "Kirmizi"],
  ["build\u2460", "build1"],
  ["v\u00b2", "v2"],
  ["\uff4d\uff41\uff49\uff4e", "main"],
  ["v2\u0416", "v2X"],
  ["build\u0662", "build2"],
  ["1\ufe0f\u20e3", "1"],
  ["\u{1f131}", "B"],
  ["\u1d2c", "A"],
  ["\u00bc", "1\u20444"],
  ["\ufe50", ","],
  ["\ufe19", "..."],
  ["\u3300", "\u30a2\u30d1\u30fc\u30c8"],
])("preserves the visible difference between %j and %j", (left, right) => {
  expect(needsKey(left)).toBe(false);
  expect(needsKey(right)).toBe(false);
  expect(lookAlikeKeys([left, right]).size).toBe(0);
});

test("plain names with different forms stay unkeyed", () => {
  expect(lookAlikeKeys([project, `${project} API`]).size).toBe(0);
});

test("reuses every form and digest for 12,000 names after a call with three of them", async () => {
  vi.resetModules();
  const { lookAlikeKeys } = await import("./look-alike.ts");
  using digest = vi.spyOn(await import("./sha256.ts"), "nameDigest");
  const names = Array.from({ length: 6_000 }, (_, i) => [`I${i}`, `l${i}`]).flat();
  expect(lookAlikeKeys(names).size).toBe(12_000);
  expect(digest).toHaveBeenCalledTimes(12_000);
  lookAlikeKeys(names.slice(0, 3));
  digest.mockClear();
  using normalize = vi.spyOn(String.prototype, "normalize");
  expect(lookAlikeKeys(names).size).toBe(12_000);
  expect(normalize).not.toHaveBeenCalled();
  expect(digest).not.toHaveBeenCalled();
});

test("only hashes sharing seven digits need longer keys", () => {
  const hashes = ["abcdef100", "123456789", "abcdef110"].map((prefix) => prefix.padEnd(64, "0"));
  expect([...shortestUniquePrefixes(hashes, 7).values()].sort()).toEqual(["1234567", "abcdef10", "abcdef11"]);
});
