import {
  scanDocTerms,
  TERM_MATCH_STEP_BUDGET,
  type TermMatcher,
  termMatcher,
} from "../../../../../../packages/core/src/render/doc-terms.ts";
import { docGlossaryForm } from "../../../../../../packages/core/src/render/glossary-rules.ts";

// A raw form can pass the mark-run limit and expand past it in NFC. The frame checks again
// when building the trie, dropping that form while keeping the entry and its other aliases.
export function frameTermMatcher(entries: { term: string; aliases: string[] }[], budget = TERM_MATCH_STEP_BUDGET) {
  return termMatcher(entries, budget, docGlossaryForm);
}

export function scanTerms(
  matcher: TermMatcher,
  value: string,
  accept: (start: number, length: number) => boolean,
  seen: Set<number>,
  mark: (entry: number, start: number, length: number) => boolean,
  segment: () => void,
) {
  return scanDocTerms(
    matcher,
    value,
    (start, length) => (accept(start, length) ? { start, finish: start + length } : undefined),
    seen,
    (entry, { start, finish }) => mark(entry, start, finish - start),
    segment,
    false,
  );
}
