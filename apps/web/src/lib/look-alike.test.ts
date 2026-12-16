import { expect, test } from "vitest";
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
  "a0\u042f",
  "v1\u0660",
  "v\u0660",
  "\u06601",
  "\u0269nit",
  "a\u01c2",
  "a\u1d00",
  "a\ua730",
  "a\uab30",
  "\u0435\u0445\u0435",
  "\u0441\u043e\u0440",
  "\u0433\u2c9f\u0561\u0555\u054f\u0269",
  "\u03f2-\u03f9",
  "Plan \u0430",
  "main, key 0d6e407",
  "main key 0D6E407.",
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

test("a name marked on its own leaves its plain twin unkeyed", () => {
  const marked = "m\u0430in";
  expect(lookAlikeKeys(["main", marked])).toEqual(new Map([[marked, nameDigest(marked).slice(0, 7)]]));
});

test("plain names with different forms stay unkeyed", () => {
  expect(lookAlikeKeys([project, `${project} API`]).size).toBe(0);
});

test("only hashes sharing seven digits need longer keys", () => {
  const hashes = ["abcdef100", "123456789", "abcdef110"].map((prefix) => prefix.padEnd(64, "0"));
  expect([...shortestUniquePrefixes(hashes, 7).values()].sort()).toEqual(["1234567", "abcdef10", "abcdef11"]);
});
