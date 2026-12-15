import { expect, test } from "vitest";
import { lookAlikeForm, lookAlikeKeys } from "./look-alike.ts";
import { sha256Hex } from "./sha256.ts";
import { shortestUniquePrefixes } from "./shortest-unique-prefixes.ts";

test.each([
  ["main", "ma\u200bin"],
  ["main", "ma\u00adin"],
  ["main", "ma\ufe0fin"],
  ["main", "ma\u200ein"],
  ["main", "ma\u0000in"],
  ["main", "m\u0430in"],
  ["Open", "\u039fpen"],
  ["cat", "\u03f2at"],
  ["Cat", "\u03f9at"],
  ["main", "\uff4d\uff41\uff49\uff4e"],
  ["Cafe\u0301", "Caf\u00e9"],
  ["two words", "two\u00a0words"],
  ["two words", "two  words"],
  ["two words", "two\u2800words"],
  ["main", "  main  "],
  ["load", "Ioad"],
])("uses one form and distinct keys for %j and %j", (plain, variant) => {
  expect(lookAlikeForm(plain)).toBe(plain);
  expect(lookAlikeForm(variant)).toBe(plain);
  const expected = new Map([plain, variant].map((name) => [name, sha256Hex(name).slice(0, 7)]));
  expect(new Set(expected.values()).size).toBe(2);
  expect(lookAlikeKeys([plain, variant, plain, "release"])).toEqual(expected);
  expect(lookAlikeKeys([variant, plain])).toEqual(expected);
});

test.each([
  ["main", "Main"],
  ["naive", "na\u00efve"],
  ["main", "mainline"],
  ["\u6625", "\u79cb"],
])("keeps %j and %j distinct without keys", (first, second) => {
  expect(lookAlikeForm(first)).not.toBe(lookAlikeForm(second));
  expect(lookAlikeKeys([first, second]).size).toBe(0);
});

test.each(["\u043c\u0438\u0440", "ma\u200bin"])("a single distinct name %j needs no key", (name) => {
  expect(lookAlikeKeys([name, name]).size).toBe(0);
});

test("a lone bidi override gets a key", () => {
  const name = "ma\u202ein";
  expect(lookAlikeKeys([name])).toEqual(new Map([[name, sha256Hex(name).slice(0, 7)]]));
});

test("only hashes sharing seven digits need longer keys", () => {
  const hashes = ["abcdef100", "123456789", "abcdef110"].map((prefix) => prefix.padEnd(64, "0"));
  expect([...shortestUniquePrefixes(hashes, 7).values()].sort()).toEqual(["1234567", "abcdef10", "abcdef11"]);
});
