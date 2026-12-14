import { expect, test } from "vitest";
import { z } from "zod";
import { LIMITS } from "./limits.ts";
import { FilePath } from "./review.ts";
import { FRAME_THEME_MODES, FRAME_UUID, isFilePath, isThemeColor } from "./rules.ts";
import { ThemeBase, ThemeColor } from "./themes.ts";

test("the frame UUID check matches zod's default UUID format", () => {
  expect(FRAME_UUID.source).toBe(z.regexes.uuid().source);
  expect(FRAME_UUID.flags).toBe(z.regexes.uuid().flags);
});

test.each([
  ["\ud800", "path must be well-formed UTF-16"],
  ["a".repeat(LIMITS.pathSegmentChars + 1), "path segment exceeds the character limit"],
  ["../doc", "expected a relative path without traversal or control characters"],
])("FilePath preserves the error for %s", (path, message) => {
  expect(FilePath.safeParse(path).error?.issues.map((issue) => issue.message)).toEqual([message]);
  expect(isFilePath(path)).toBe(false);
});

test("ThemeColor preserves its format and length errors", () => {
  const format = "Expected a normalized theme colour";
  expect(ThemeColor.safeParse("red").error?.issues.map((issue) => issue.message)).toEqual([format]);
  const long = "f".repeat(65);
  expect(ThemeColor.safeParse(long).error?.issues.map((issue) => issue.message)).toEqual([
    z.string().max(64).safeParse(long).error?.issues[0]?.message,
    format,
  ]);
  expect(isThemeColor(long)).toBe(false);
});

test("the frame accepts every theme base", () => {
  expect(FRAME_THEME_MODES).toEqual(ThemeBase.options);
});
