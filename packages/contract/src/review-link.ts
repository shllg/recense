import { z } from "zod";
import { FilePath } from "./review.ts";
import { HtmlSpanTarget } from "./target.ts";

export const ReviewLinkFrom = z.int().positive();
const wellFormed = (text: string) => text.isWellFormed();
export const ReviewLinkPassage = z.object({
  quote: HtmlSpanTarget.shape.quote.refine(wellFormed),
  prefix: HtmlSpanTarget.shape.prefix.refine(wellFormed),
  suffix: HtmlSpanTarget.shape.suffix.refine(wellFormed),
});

const doc = z.strictObject({ tab: z.literal("docs"), doc: FilePath, from: ReviewLinkFrom });
export const ReviewLinkSearch = z.union([
  z.strictObject({ tab: z.literal("writeup"), from: ReviewLinkFrom }),
  doc,
  doc.extend(ReviewLinkPassage.shape),
]);
export type ReviewLinkSearch = z.infer<typeof ReviewLinkSearch>;
