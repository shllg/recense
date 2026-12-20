import { z } from "zod";
import { LIMITS } from "./limits.ts";
import { isPlainWriteupLine } from "./plain-text.ts";
import { FilePath } from "./review.ts";

export const MEDIA_PINS_FEATURE = "media-pins";

const size = z.int().min(1).max(65535);
export const MediaPin = z
  .strictObject({
    x: z.int().min(0).max(65535),
    y: z.int().min(0).max(65535),
    width: size.optional(),
    height: size.optional(),
    note: z
      .string()
      .refine(isPlainWriteupLine, "pin note must be one line of plain visible text")
      .trim()
      .regex(/[^\p{White_Space}\p{Default_Ignorable_Code_Point}]/u, "pin note must contain visible text")
      .max(LIMITS.pinNoteChars),
  })
  .refine(({ width, height }) => (width === undefined) === (height === undefined), "supply both width and height");
export type MediaPin = z.infer<typeof MediaPin>;

export const MediaPins = z.array(MediaPin).min(1).max(LIMITS.pinsPerImage);
export type MediaPins = z.infer<typeof MediaPins>;

export const MediaPinsEntry = z.strictObject({ path: FilePath, pins: MediaPins });
export type MediaPinsEntry = z.infer<typeof MediaPinsEntry>;

/** Stored in the writeup source only, for importing removed images. */
export const MediaPinSizes = z
  .array(z.strictObject({ path: FilePath, width: size, height: size }))
  .max(LIMITS.mediaPerRevision)
  .refine((sizes) => new Set(sizes.map(({ path }) => path)).size === sizes.length);
export type MediaPinSizes = z.infer<typeof MediaPinSizes>;

/** Only these four percentages from stored block HTML may become CSS values. */
export function parsePinPercentages(value: string | null | undefined) {
  const parts = value?.split(" ");
  if (parts?.length !== 4 || !parts.every((part) => /^\d{1,3}(\.\d{1,3})?$/.test(part) && Number(part) <= 100)) return;
  return parts.map(Number);
}
