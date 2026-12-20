import { z } from "zod";
import { PDF_PAGE_LIMIT, PDF_THUMB_LIMITS } from "./frame-rules.ts";
import { LIMITS } from "./limits.ts";

export function pdfLinkUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 2048) return null;
  try {
    const url = new URL(raw);
    return ["http:", "https:", "mailto:"].includes(url.protocol) ? raw : null;
  } catch {
    return null;
  }
}

const theme = z.enum(["light", "dark"]);

export { PDF_PAGE_LIMIT, PDF_THUMB_LIMITS };
export const PDF_LIGHT_IMAGE_PIXELS = 16_777_216;
export const PDF_FULL_IMAGE_PIXELS = 134_217_728;

const page = z.int().min(1).max(PDF_PAGE_LIMIT);
const pdfData = z.instanceof(ArrayBuffer).refine((buffer) => buffer.byteLength <= LIMITS.assetBytes);
const request = z.int().nonnegative();
const side = z.int().positive().max(PDF_THUMB_LIMITS.maxSide);
export const PDF_MARK_LIMIT = 1000;
export const PdfFromFrame = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("recense:pdf-ready") }),
  z.strictObject({
    type: z.literal("recense:pdf-thumb-drawn"),
    request,
    png: z.instanceof(ArrayBuffer).refine((buffer) => buffer.byteLength <= PDF_THUMB_LIMITS.pngBytes),
    width: side,
    height: side,
    pages: page,
  }),
  z.strictObject({ type: z.literal("recense:pdf-thumb-failed"), request }),
  z.strictObject({ type: z.literal("recense:pdf-loaded"), pages: page }),
  z.strictObject({ type: z.literal("recense:pdf-error"), reason: z.enum(["invalid", "render"]) }),
  z.strictObject({
    type: z.literal("recense:pdf-link"),
    url: z.string().refine((value) => pdfLinkUrl(value) !== null),
  }),
  z.strictObject({ type: z.literal("recense:pdf-pick"), page, keyboard: z.boolean() }),
  z.strictObject({ type: z.literal("recense:pdf-mark"), page }),
]);
export type PdfFromFrame = z.infer<typeof PdfFromFrame>;

export const PdfToFrame = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("recense:pdf-open"),
    data: pdfData,
    theme,
  }),
  z.strictObject({
    type: z.literal("recense:pdf-thumb"),
    request,
    data: pdfData,
    width: z.int().min(PDF_THUMB_LIMITS.minWidth).max(PDF_THUMB_LIMITS.maxWidth),
    imagePixels: z.int().min(PDF_LIGHT_IMAGE_PIXELS).max(PDF_FULL_IMAGE_PIXELS),
  }),
  z.strictObject({ type: z.literal("recense:pdf-theme"), theme }),
  z.strictObject({
    type: z.literal("recense:pdf-comments"),
    commenting: z.boolean(),
    picked: page.nullable(),
    marks: z
      .array(z.strictObject({ page, count: z.int().min(1).max(LIMITS.commentsPerHandoff) }))
      .max(PDF_MARK_LIMIT)
      .refine((marks) => new Set(marks.map((mark) => mark.page)).size === marks.length),
  }),
  z.strictObject({ type: z.literal("recense:pdf-goto"), page }),
]);
export type PdfToFrame = z.infer<typeof PdfToFrame>;
