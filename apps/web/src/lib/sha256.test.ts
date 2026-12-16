import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import { sha256 } from "../../../../packages/core/src/passage/sha256.ts";
import { nameDigest } from "./sha256.ts";

test.each([
  ["empty input", ""],
  ["abc", "abc"],
  ["448-bit FIPS vector", "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"],
  ["1,000 characters", "a".repeat(1_000)],
  ["non-ASCII and astral characters", "caf\u00e9 \u{1f4e6}"],
  ["lone surrogate", "a\ud800b"],
  ...[55, 56, 63, 64, 65].map((length) => [String(length), "a".repeat(length)]),
])("hashes the UTF-8 bytes of %s", (_, input) => {
  expect(sha256(new TextEncoder().encode(input))).toBe(createHash("sha256").update(input).digest("hex"));
});

test("the name digest preserves a lone surrogate and the replacement character as distinct UTF-16 code units", () => {
  const surrogate = nameDigest("ab\ud800");
  const replacement = nameDigest("ab\ufffd");
  expect(surrogate).toBe(sha256(Uint8Array.of(0x61, 0, 0x62, 0, 0, 0xd8)));
  expect(replacement).toBe(sha256(Uint8Array.of(0x61, 0, 0x62, 0, 0xfd, 0xff)));
  expect(surrogate).not.toBe(replacement);
});
