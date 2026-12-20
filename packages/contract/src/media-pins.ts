import { z } from "zod";
import { LIMITS } from "./limits.ts";
import { FilePath } from "./review.ts";

const size = z.int().min(1).max(65535).optional();
export const MediaPin = z
  .strictObject({
    x: z.int().min(0).max(65535),
    y: z.int().min(0).max(65535),
    width: size,
    height: size,
    note: z
      .string()
      .refine((text) => !/[\p{Cc}\u2028\u2029]/u.test(text), "pin note must be one line without controls")
      .trim()
      .min(1)
      .max(LIMITS.pinNoteChars),
  })
  .refine(({ width, height }) => (width === undefined) === (height === undefined), "supply both width and height");
export type MediaPin = z.infer<typeof MediaPin>;

export const MediaPins = z.array(MediaPin).min(1).max(LIMITS.pinsPerImage);
export type MediaPins = z.infer<typeof MediaPins>;

export const MediaPinsEntry = z.strictObject({ path: FilePath, pins: MediaPins });
export type MediaPinsEntry = z.infer<typeof MediaPinsEntry>;

/** Only these four percentages from stored block HTML may become CSS values. */
export function parsePinPercentages(value: string | null | undefined) {
  const parts = value?.split(" ");
  if (parts?.length !== 4 || !parts.every((part) => /^\d{1,3}(\.\d{1,3})?$/.test(part) && Number(part) <= 100)) return;
  return parts.map(Number);
}
