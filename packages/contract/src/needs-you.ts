import type { NeedsYouKind } from "./manifest.ts";
import type { AnswerView } from "./questions.ts";

export const NEEDS_YOU_FEATURE = "needs-you-answers";
export const NEEDS_YOU_PATH = "recense:needs-you";
export const NEEDS_YOU_ID_PATTERN = /^needs-you-[0-9a-f]{16}$/;
export const NEEDS_YOU_OPTIONS = [
  { id: "yes", label: "Accept" },
  { id: "no", label: "Decline" },
] as const;

export function needsYouQuestionType(kind: NeedsYouKind) {
  return kind === "answer" ? "text" : "yes-no";
}

export function isPlainAccept({ body, answer }: { body: string; answer?: AnswerView | null }): boolean {
  return body === "" && answer?.choices.length === 1 && answer.choices[0]?.id === "yes" && !answer.dropped?.length;
}
