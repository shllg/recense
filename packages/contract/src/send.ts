import { z } from "zod";
import { LIMITS } from "./limits.ts";

export const GoMode = z.enum(["fix-clear", "explain", "fix-all"]);
export type GoMode = z.infer<typeof GoMode>;

export const MODE_LABELS: Record<GoMode, string> = {
  "fix-clear": "Fix what's clear, ask about the rest",
  explain: "Explain only, change nothing",
  "fix-all": "Fix everything",
};
export const DEFAULT_MODE = "fix-clear" satisfies GoMode;

export const PickIds = z
  .array(z.uuid())
  .max(LIMITS.itemContributorComments)
  .refine((ids) => new Set(ids).size === ids.length, "duplicate pick");

export const SendRequest = z.discriminatedUnion("kind", [
  z.object({
    revision: z.int().positive(),
    kind: z.literal("go"),
    optionsShown: z.never().optional(),
    mode: GoMode.optional(),
    followPicks: PickIds.optional(),
    instruction: z
      .string()
      .max(LIMITS.instructionChars)
      .refine((instruction) => instruction.isWellFormed(), "instruction must be well-formed UTF-16")
      .optional(),
  }),
  z.object({
    revision: z.int().positive(),
    kind: z.literal("approve"),
    optionsShown: z.literal(true).optional(),
    mode: z.never().optional(),
    followPicks: z.never().optional(),
    instruction: z.never().optional(),
  }),
]);
export type SendRequest = z.infer<typeof SendRequest>;

export const SendCreated = z.object({ sendId: z.uuid() });
export type SendCreated = z.infer<typeof SendCreated>;
