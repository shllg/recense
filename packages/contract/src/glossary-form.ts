import { FRAME_LIMITS } from "./frame-limits.ts";
export const normalizeGlossaryForm = (text: string) => text.normalize("NFC").replace(/\s+/gu, " ").trim();
const glossaryFormChecks = [
  [
    (text: string) => normalizeGlossaryForm(text).length <= FRAME_LIMITS.glossaryTermChars,
    "glossary term exceeds the character limit after normalization",
  ],
  [(text: string) => /\S/.test(text), "glossary term must not be blank"],
  [(text: string) => text.isWellFormed(), "glossary term must be well-formed UTF-16"],
  [
    (text: string) =>
      !Array.from(text).some((char) => {
        const code = char.charCodeAt(0);
        return code < 32 || (code >= 127 && code <= 159) || code === 0x2028 || code === 0x2029;
      }),
    "glossary term must not contain control or line-break characters",
  ],
] as const;
export function validGlossaryForm(text: string, report?: (message: string) => void) {
  let valid = text.length > 0 && text.length <= FRAME_LIMITS.glossaryTermChars;
  if (!valid && !report) return false;
  for (const [check, message] of glossaryFormChecks) {
    if (!check(text)) {
      if (!report) return false;
      report(message);
      valid = false;
    }
  }
  return valid;
}
