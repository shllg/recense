import { z } from "zod";
import { SourceContent } from "./doc.ts";
import { LIMITS } from "./limits.ts";

export const SourceDocChanges = z
  .array(z.object({ start: z.int().positive(), end: z.int().positive(), revision: z.int().positive() }))
  .max(LIMITS.sourceLinesPerRevision)
  .refine(
    (marks) => marks.every(({ start, end }, i) => start <= end && start > (marks[i - 1]?.end ?? 0)),
    "source marks must be ordered, inclusive, nonoverlapping ranges",
  );
export type SourceDocChanges = z.infer<typeof SourceDocChanges>;

export const RevisionSourceContent = SourceContent.extend({ changes: SourceDocChanges.optional() }).refine(
  ({ changes, lines }) => (changes?.at(-1)?.end ?? 0) <= lines.length,
  "source marks must be within the doc's lines",
);
