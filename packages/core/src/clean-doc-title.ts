import { FRAME_LIMITS } from "@recense/contract/rules";

// Terminal and bidi controls, and characters that render as nothing or reorder text.
// It matches the CLI's terminal escape set (apps/recense/src/cli/escape.ts), except U+2028 and U+2029,
// which the whitespace step turns into spaces first.
const discardedRanges: readonly (readonly [number, number])[] = [
  [0, 0x1f],
  [0x7f, 0x9f],
  [0x34f, 0x34f],
  [0x61c, 0x61c],
  [0x115f, 0x1160],
  [0x200b, 0x200f],
  [0x202a, 0x202e],
  [0x2060, 0x206f],
  [0x3164, 0x3164],
  [0xfe00, 0xfe0f],
  [0xfeff, 0xfeff],
  [0xffa0, 0xffa0],
  [0xfff9, 0xfffb],
  [0xe0000, 0xe007f],
  [0xe0100, 0xe01ef],
];

export function cleanDocTitle(value: string, maximum: number = FRAME_LIMITS.titleChars): string {
  return Array.from(value.replace(/[\s\x85]/gu, " "))
    .filter((char) => {
      const code = char.codePointAt(0) ?? 0;
      return !discardedRanges.some(([from, to]) => code >= from && code <= to);
    })
    .join("")
    .replace(/ +/g, " ")
    .trim()
    .toWellFormed()
    .slice(0, maximum)
    .replace(/[\uD800-\uDBFF]$/, "")
    .trim();
}
