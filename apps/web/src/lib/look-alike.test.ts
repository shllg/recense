import { expect, test, vi } from "vitest";
import { DIGEST_GENERATION_SIZE, lookAlikeKeys, needsKey } from "./look-alike.ts";
import { nameDigest } from "./sha256.ts";
import { shortestUniquePrefixes } from "./shortest-unique-prefixes.ts";

test("plain ASCII names stay unkeyed together", () => {
  const names = [
    "main",
    "Main",
    "feature/foo_bar-2",
    "Fix-Ilya",
    "Fix-llya",
    "v1.2",
    "a b",
    "release",
    "turkey-20261216",
    "x",
  ];
  for (const name of names) expect(needsKey(name)).toBe(false);
  expect(lookAlikeKeys(names).size).toBe(0);
});

test.each([
  "",
  "two\twords",
  "main\n",
  "ma\u200bin",
  "ma\u202ein",
  "ma\u0000in",
  "two  words",
  " main",
  "main ",
  "Cafe\u0301",
  "Caf\u00e9",
  "m\u0430in",
  "\uff4d\uff41\uff49\uff4e",
  "Launch \u{1f680}",
  "\u65e5\u672c",
  "ab\ud800",
  "ab\ufffd",
  "main, key 0d6e407",
  "main key 0D6E407.",
])("keys the name %j even when it appears alone", (name) => {
  expect(needsKey(name)).toBe(true);
  expect(lookAlikeKeys([name])).toEqual(new Map([[name, nameDigest(name).slice(0, 7)]]));
});

test("deduplicates keyed names and keeps lone surrogates distinct from replacement characters", () => {
  const surrogate = "ab\ud800";
  const replacement = "ab\ufffd";
  const keys = lookAlikeKeys(["main", surrogate, replacement, surrogate, "release"]);
  expect([...keys.keys()]).toEqual([surrogate, replacement]);
  expect(keys.get(surrogate)).not.toBe(keys.get(replacement));
  expect(lookAlikeKeys([surrogate, surrogate])).toEqual(new Map([[surrogate, nameDigest(surrogate).slice(0, 7)]]));
});

test("reuses all 12,000 digests after a call with three names", async () => {
  vi.resetModules();
  const { lookAlikeKeys } = await import("./look-alike.ts");
  using digest = vi.spyOn(await import("./sha256.ts"), "nameDigest");
  const names = Array.from({ length: 12_000 }, (_, i) => `\u00e9-${i}`);
  expect(lookAlikeKeys(names).size).toBe(names.length);
  expect(digest).toHaveBeenCalledTimes(names.length);
  digest.mockClear();
  lookAlikeKeys(names.slice(0, 3));
  lookAlikeKeys(names);
  expect(digest).not.toHaveBeenCalled();
});

test("50,000 names evict digests older than two generations and hits survive rotation", async () => {
  vi.resetModules();
  const { lookAlikeKeys } = await import("./look-alike.ts");
  using digest = vi.spyOn(await import("./sha256.ts"), "nameDigest");
  const names = Array.from({ length: 50_000 }, (_, i) => `\u00e9-${i}`);
  lookAlikeKeys(names);
  digest.mockClear();

  const promoted = names.slice(DIGEST_GENERATION_SIZE, DIGEST_GENERATION_SIZE + 1);
  lookAlikeKeys(promoted);
  expect(digest).not.toHaveBeenCalled();

  const oldest = names.slice(0, 10_000);
  lookAlikeKeys(oldest);
  expect(digest).toHaveBeenCalledTimes(oldest.length);
  digest.mockClear();
  lookAlikeKeys(promoted);
  expect(digest).not.toHaveBeenCalled();
});

test("only hashes sharing seven digits need longer keys", () => {
  const hashes = ["abcdef100", "123456789", "abcdef110"].map((prefix) => prefix.padEnd(64, "0"));
  expect([...shortestUniquePrefixes(hashes, 7).values()].sort()).toEqual(["1234567", "abcdef10", "abcdef11"]);
});
