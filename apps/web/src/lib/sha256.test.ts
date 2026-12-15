import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import { sha256Hex } from "./sha256.ts";

test.each([
  ["empty input", ""],
  ["abc", "abc"],
  ["448-bit FIPS vector", "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"],
  ["1,000 characters", "a".repeat(1_000)],
  ["non-ASCII and astral characters", "caf\u00e9 \u{1f4e6}"],
  ["lone surrogate", "a\ud800b"],
  ...[55, 56, 63, 64, 65].map((length) => [String(length), "a".repeat(length)]),
])("hashes the UTF-8 bytes of %s", (_, input) => {
  expect(sha256Hex(input)).toBe(createHash("sha256").update(input).digest("hex"));
});
