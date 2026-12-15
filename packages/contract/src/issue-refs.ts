export const ISSUE_REFS = { perRevision: 64, titleChars: 256, maxNumber: 9_999_999 } as const;
export const ISSUE_STATES = ["open", "closed", "merged"] as const;

/**
 * Issue titles also refuse what renders as nothing: control and format characters, default-ignorable
 * code points (fillers, variation selectors, tag characters) and the braille blank U+2800.
 */
const invisibleTitleChar = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/u;
const invisibleTitleChars = new RegExp(invisibleTitleChar.source, "gu");

export const isPlainIssueTitle = (value: string): boolean => value.trim() !== "" && !invisibleTitleChar.test(value);

/**
 * Control and whitespace runs become one space, format characters and characters that render as nothing go,
 * then spaces collapse, and the result is trimmed and cut to the limit.
 */
export function plainIssueTitle(value: string): string {
  const flat = value
    .replace(/[\s\p{Cc}]+/gu, " ")
    .replace(invisibleTitleChars, "")
    .replace(/ +/g, " ")
    .trim();
  if (flat.length <= ISSUE_REFS.titleChars) return flat;
  let end = ISSUE_REFS.titleChars;
  const last = flat.charCodeAt(end - 1);
  // Do not end on the high half of a surrogate pair.
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return flat.slice(0, end).trim();
}
