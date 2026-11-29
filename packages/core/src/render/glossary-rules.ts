import { FRAME_LIMITS, normalizeGlossaryForm, validGlossaryForm } from "@recense/contract/rules";
import { longMarkRun } from "./doc-terms.ts";

export const isGlossaryHeading = (label: string) => label.toLowerCase() === "glossary";

// Check before normalization: reordering a long run of combining marks can take quadratic time.
export const docGlossaryForm = (raw: string) => (longMarkRun(raw) ? "" : normalizeGlossaryForm(raw));

export function glossaryEntry(rawTerm: string, definition: string, rawAliases: Iterable<string>, seen: Set<string>) {
  function accept(raw: string) {
    const form = docGlossaryForm(raw);
    const key = form.toLowerCase();
    if (!validGlossaryForm(form) || seen.has(key)) return;
    seen.add(key);
    return form;
  }
  if (!definition) return;
  const term = accept(rawTerm);
  if (!term) return;
  const aliases: string[] = [];
  for (const raw of rawAliases) {
    const alias = accept(raw);
    if (alias) aliases.push(alias);
    if (aliases.length === FRAME_LIMITS.glossaryAliases) break;
  }
  return { term, aliases, definition };
}
