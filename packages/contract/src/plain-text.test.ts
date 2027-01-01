import { expect, test } from "vitest";
import { hasHiddenCharacters } from "./plain-text.ts";

test.each([
  "\u{1f3f4}\u{e0061}\u{e007f}",
  "A\u{e0100}",
  "\u2764\ufe0f\ufe0f",
  "\u{1f469}\u200d\u200d\u{1f467}",
  "a\u200db",
  "1\ufe0f",
  "\u200b",
  "\u202e",
  "\u2066",
  "\u00ad",
  "\u034f",
  "\u3164",
  "\u2800",
  "\u2028",
  "\u2029",
  "\u{13441}",
  "\u{13442}",
  "\u{16fe4}",
  "\u{1d159}",
  "\ufffc",
  "\n",
])("hasHiddenCharacters detects hidden characters in %j", (text) => {
  expect(hasHiddenCharacters(text)).toBe(true);
});

test.each([
  "\u2764\ufe0f",
  "\u2764\ufe0e",
  "\u{1f469}\u200d\u{1f469}\u200d\u{1f467}",
  "\u{1f469}\u{1f3fd}\u200d\u{1f4bb}",
  "\u{1f3f3}\ufe0f\u200d\u{1f308}",
  "1\ufe0f\u20e3",
  "\u{1f1e8}\u{1f1e6}",
  "\u{1f44d}\u{1f3fd}",
  "café\técole",
  "مرحبا",
  "שלום",
  "中文",
])("hasHiddenCharacters permits visible text and emoji in %j", (text) => {
  expect(hasHiddenCharacters(text)).toBe(false);
});
