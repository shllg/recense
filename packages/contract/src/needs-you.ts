import type { NeedsYouKind } from "./manifest.ts";
import type { AnswerView, QuestionOption } from "./questions.ts";

export const NEEDS_YOU_FEATURE = "needs-you-answers";
export const NEEDS_YOU_OPTIONS_FEATURE = "needs-you-options";
export const NEEDS_YOU_PATH = "recense:needs-you";
export const NEEDS_YOU_ID_PATTERN = /^needs-you-[0-9a-f]{16}$/;
export const NEEDS_YOU_OPTIONS = [
  { id: "yes", label: "Accept" },
  { id: "no", label: "Decline" },
] as const;

type Row = { kind: NeedsYouKind; options?: readonly QuestionOption[] };

export function needsYouQuestionType({ kind, options }: Row) {
  return kind === "answer" ? "text" : options ? "one" : "yes-no";
}

export function needsYouOptions({ kind, options }: Row): readonly QuestionOption[] {
  return kind === "answer" ? [] : (options ?? NEEDS_YOU_OPTIONS);
}

type RowComment = { body: string; answer?: AnswerView | null };

export function bareChoiceId({ body, answer }: RowComment) {
  if (body === "" && answer?.choices.length === 1 && !answer.dropped?.length) return answer.choices[0]?.id;
}

export function isPlainAccept(comment: RowComment, options: readonly QuestionOption[] | undefined): boolean {
  const id = bareChoiceId(comment);
  return options ? options.some((option) => option.id === id && option.recommended) : id === "yes";
}
