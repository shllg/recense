import { z } from "zod";
import type { ItemKindKey } from "./items.ts";
import { LIMITS } from "./limits.ts";
import { WriteupInput } from "./manifest.ts";
import { NEEDS_YOU_ID_PATTERN } from "./needs-you.ts";
import { QuestionSlug, TopicSlug } from "./review.ts";
import type { HandoffAnswer } from "./wait.ts";

export const QUESTIONS_FEATURE = "questions";
export const HISTORICAL_ANSWER_CHOICES_FEATURE = "historical-answer-choices";
export { QuestionSlug } from "./review.ts";
export const QuestionType = z.enum(["yes-no", "one", "many", "text"]);
export type QuestionType = z.infer<typeof QuestionType>;

function plainLine(max: number) {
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

function uniqueIds(entries: { id: string }[], ctx: z.RefinementCtx) {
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

export const QuestionFields = z
  .object({
    id: QuestionSlug,
    prompt: plainLine(LIMITS.questionPromptChars),
    type: QuestionType,
    options: questionOptions(optionView),
    topic: TopicSlug.optional(),
  })
  .refine((q) => (q.type === "one" || q.type === "many") === (q.options !== undefined), {
    path: ["options"],
    message: "one and many require options; yes-no and text take none",
  });

export const Question = QuestionFields.safeExtend({
  id: QuestionSlug.refine((id) => !NEEDS_YOU_ID_PATTERN.test(id), "id is reserved for Needs you rows"),
  options: questionOptions(QuestionOption),
  context: WriteupInput.shape.overview.optional(),
}).strict();
export type Question = z.infer<typeof Question>;

export function questionList<T extends z.ZodType<{ id: string }>>(question: T) {
  return z.array(question).min(1).max(LIMITS.questionsPerSet).superRefine(uniqueIds);
}

export const QuestionSet = z.strictObject({
  version: z.literal(1),
  intro: WriteupInput.shape.overview.optional(),
  questions: questionList(Question),
});
export type QuestionSet = z.infer<typeof QuestionSet>;

/** The manifest references a separate JSON file. Validate its topics once that file is read. */
export function parseQuestionSet(
  bytes: Uint8Array,
  topics: ReadonlySet<string>,
  kind: ItemKindKey = "review",
): QuestionSet {
  if (bytes.byteLength > LIMITS.questionSetBytes) throw new RangeError("questions file exceeds the UTF-8 byte limit");
  const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  return QuestionSet.superRefine(({ questions }, ctx) => {
    for (const [index, question] of questions.entries()) {
      if (question.topic !== undefined && (kind !== "review" || !topics.has(question.topic)))
        ctx.addIssue({
          code: "custom",
          path: ["questions", index, "topic"],
          message:
            kind === "review"
              ? `question ${question.id} topic is not declared`
              : "only reviews accept a question topic",
        });
    }
  }).parse(JSON.parse(source));
}

export const YES_NO_OPTIONS = [
  { id: "yes", label: "Yes" },
  { id: "no", label: "No" },
] as const;

export function effectiveQuestionOptions(question: Pick<Question, "type" | "options">): readonly QuestionOption[] {
  if (question.type === "yes-no") return YES_NO_OPTIONS;
  if (question.type === "text") return [];
  return question.options ?? [];
}

export async function questionFingerprint(
  question: Question,
  effectiveOptions: readonly QuestionOption[] = effectiveQuestionOptions(question),
): Promise<string> {
  const options = effectiveOptions.map(({ id, label }) => [id, label]);
  const bytes = new TextEncoder().encode(JSON.stringify([question.prompt, question.type, options]));
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export const AnswerInput = z.strictObject({
  choices: z
    .array(QuestionSlug)
    .max(LIMITS.questionOptions)
    .refine((choices) => new Set(choices).size === choices.length, "duplicate choice"),
});
export type AnswerInput = z.infer<typeof AnswerInput>;

function answerFields<T extends z.ZodType<z.infer<typeof AnswerChoice>>>(choice: T) {
  const choices = z.array(choice).max(LIMITS.questionOptions).superRefine(uniqueIds);
  return { choices, dropped: choices.optional() };
}
export const PickChoices = z.array(AnswerChoice).min(1).max(LIMITS.questionOptions).superRefine(uniqueIds);
export const AnswerView = z.object(answerFields(AnswerChoice));
export type AnswerView = z.infer<typeof AnswerView>;
export const StoredAnswer = z.strictObject({
  ...answerFields(AnswerChoice.strict()),
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
});
export type StoredAnswer = z.infer<typeof StoredAnswer>;

/** When the question fingerprint matches, only its own choices can return as picks. */
export function restoreAnswerChoices(answer: AnswerView, options: readonly QuestionOption[]): AnswerView {
  if (!answer.dropped?.length) return answer;
  const restored = answer.dropped.filter((choice) => options.some((option) => option.id === choice.id));
  if (!restored.length) return answer;
  const dropped = answer.dropped.filter((choice) => !restored.includes(choice));
  return { choices: [...answer.choices, ...restored], ...(dropped.length && { dropped }) };
}

export const ANSWER_LINE_CHARS = 2000;
export function answerLine(answer: HandoffAnswer): string {
  const parts: string[] = [];
  if (answer.choices.length) parts.push(`${answer.choices.map(({ label }) => label).join(", ")}.`);
  else if (!answer.needsYou && answer.type !== "text" && !answer.dropped?.length) parts.push("None of the options.");
  if (answer.dropped?.length)
    parts.push(`Set aside after the question changed: ${answer.dropped.map(({ label }) => label).join(", ")}.`);
  if (answer.note) parts.push(parts.length ? `Note: ${answer.note}` : answer.note);
  const line = parts.join(" ").replace(/\s+/gu, " ").trim();
  if (line.length <= ANSWER_LINE_CHARS) return line;
  return `${line.slice(0, ANSWER_LINE_CHARS - 1).replace(/[\uD800-\uDBFF]$/u, "")}…`;
}
