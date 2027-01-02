import { z } from "zod";
import { LIMITS } from "./limits.ts";
import { QuestionSlug } from "./review.ts";

export function plainLine(max: number) {
  return z
    .string()
    .min(1)
    .max(max)
    .refine((text) => /\S/.test(text), "must not be blank")
    .refine((text) => text.isWellFormed(), "must be well-formed UTF-16")
    .refine((text) => !/[\r\n\u2028\u2029]/u.test(text), "must be one line");
}

export const AnswerChoice = z.object({ id: QuestionSlug, label: plainLine(LIMITS.questionOptionLabelChars) });
const optionView = AnswerChoice.extend({ recommended: z.literal(true).optional() });
export const QuestionOption = optionView.strict();
export type QuestionOption = z.infer<typeof QuestionOption>;

export function uniqueIds(entries: { id: string }[], ctx: z.RefinementCtx) {
  const seen = new Set<string>();
  for (const [index, { id }] of entries.entries()) {
    if (seen.has(id)) ctx.addIssue({ code: "custom", path: [index, "id"], message: "duplicate id" });
    seen.add(id);
  }
}

function questionOptions<T extends z.ZodType<QuestionOption>>(option: T) {
  return z
    .array(option)
    .min(2)
    .max(LIMITS.questionOptions)
    .superRefine(uniqueIds)
    .refine((options) => options.filter((option) => option.recommended).length <= 1, "at most one recommended option")
    .optional();
}

export const QuestionOptions = questionOptions(QuestionOption);
export const QuestionOptionsView = questionOptions(optionView);
