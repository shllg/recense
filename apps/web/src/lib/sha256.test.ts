import { createHash } from "node:crypto";
import { beforeEach, expect, test, vi } from "vitest";
import { sha256 } from "../../../../packages/core/src/passage/sha256.ts";

const storageKey = "recense.choice-key-salt.v1";

async function reloadDigest() {
  vi.resetModules();
  return (await import("./sha256.ts")).nameDigest;
}

beforeEach(() => vi.stubGlobal("localStorage", new Storage()));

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

test("the first digest creates and persists one salt and a reload reuses it", async () => {
  const draw = vi.fn((bytes: Uint8Array) => bytes.fill(0x0b));
  vi.stubGlobal("crypto", { getRandomValues: draw });
  const nameDigest = await reloadDigest();
  expect(draw).not.toHaveBeenCalled();
  expect(localStorage.getItem(storageKey)).toBeNull();
  const digest = nameDigest("main");
  nameDigest("release");
  expect(localStorage.getItem(storageKey)).toBe("0b".repeat(16));
  expect((await reloadDigest())("main")).toBe(digest);
  expect(draw).toHaveBeenCalledTimes(1);
});

test.each(["", "a".repeat(31), "a".repeat(33), "A".repeat(32), "z".repeat(32)])(
  "replaces the malformed stored salt %j",
  async (stored) => {
    localStorage.setItem(storageKey, stored);
    const nameDigest = await reloadDigest();
    nameDigest("main");
    expect(localStorage.getItem(storageKey)).toMatch(/^[a-f0-9]{32}$/);
  },
);

test.each(["read", "write"])("keeps a salt in memory when the storage %s throws", async (failure) => {
  const denied = () => {
    throw new Error("storage unavailable");
  };
  const getItem = vi.fn(failure === "read" ? denied : () => null);
  vi.stubGlobal("localStorage", { getItem, setItem: denied });
  const draw = vi.fn((bytes: Uint8Array) => bytes.fill(0x1a));
  vi.stubGlobal("crypto", { getRandomValues: draw });
  const nameDigest = await reloadDigest();
  const digest = nameDigest("release");
  expect(nameDigest("release")).toBe(digest);
  expect(getItem).toHaveBeenCalledTimes(1);
  expect(draw).toHaveBeenCalledTimes(1);
});

test("different browser salts give different digests for the same name", async () => {
  localStorage.setItem(storageKey, "ab".repeat(16));
  const first = (await reloadDigest())("release");
  localStorage.setItem(storageKey, "cd".repeat(16));
  expect((await reloadDigest())("release")).not.toBe(first);
});

test("the name digest preserves a lone surrogate and the replacement character as distinct UTF-16 code units", async () => {
  const salt = Uint8Array.from({ length: 16 }, (_, i) => i);
  localStorage.setItem(storageKey, "000102030405060708090a0b0c0d0e0f");
  const nameDigest = await reloadDigest();
  const surrogate = nameDigest("ab\ud800");
  const replacement = nameDigest("ab\ufffd");
  expect(surrogate).toBe(sha256(Uint8Array.of(...salt, 0x61, 0, 0x62, 0, 0, 0xd8)));
  expect(replacement).toBe(sha256(Uint8Array.of(...salt, 0x61, 0, 0x62, 0, 0xfd, 0xff)));
  expect(surrogate).not.toBe(replacement);
});
