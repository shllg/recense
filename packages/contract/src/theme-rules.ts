export const THEME_SCALE_STEPS = [
  "n-0",
  "n-25",
  "n-50",
  "n-100",
  "n-200",
  "n-300",
  "n-400",
  "n-500",
  "n-600",
  "n-700",
  "n-800",
  "n-850",
  "n-900",
  "n-950",
  "n-1000",
  "ochre-50",
  "ochre-100",
  "ochre-200",
  "ochre-300",
  "ochre-400",
  "ochre-500",
  "ochre-600",
  "ochre-700",
  "ochre-800",
  "ochre-900",
  "green-50",
  "green-100",
  "green-400",
  "green-500",
  "green-600",
  "green-700",
  "green-900",
  "blue-50",
  "blue-100",
  "blue-400",
  "blue-500",
  "blue-600",
  "blue-700",
  "blue-900",
  "violet-50",
  "violet-100",
  "violet-400",
  "violet-500",
  "violet-600",
  "violet-700",
  "violet-900",
  "teal-50",
  "teal-100",
  "teal-400",
  "teal-500",
  "teal-600",
  "teal-700",
  "red-50",
  "red-100",
  "red-400",
  "red-500",
  "red-600",
  "red-700",
  "red-900",
  "origin-1-bg",
  "origin-1-fg",
  "origin-2-bg",
  "origin-2-fg",
  "origin-3-bg",
  "origin-3-fg",
  "origin-4-bg",
  "origin-4-fg",
  "origin-5-bg",
  "origin-5-fg",
  "origin-6-bg",
  "origin-6-fg",
  "origin-7-bg",
  "origin-7-fg",
  "origin-8-bg",
  "origin-8-fg",
] as const;

// Canonical decimals only: no exponent, redundant zero, sign or trailing fractional zero.
const number = "(?:0|[1-9][0-9]*)(?:\\.[0-9]{0,5}[1-9])?";
const oklch = new RegExp(`^oklch\\((${number}) (${number}) (${number})(?: / (${number}))?\\)$(?![\\s\\S])`);
export const THEME_COLOR_CHARS = 64;
export function isThemeColor(value: unknown): value is string {
  if (typeof value !== "string" || value.length > THEME_COLOR_CHARS) return false;
  if (/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$(?![\s\S])/.test(value)) return true;
  const match = oklch.exec(value);
  if (!match) return false;
  return (
    Number(match[1]) <= 1 &&
    Number(match[2]) <= 0.5 &&
    Number(match[3]) < 360 &&
    (match[4] === undefined || Number(match[4]) < 1)
  );
}
