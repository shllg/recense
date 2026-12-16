import { z } from "zod";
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
export const PdfFromFrame = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("recense:pdf-ready") }),
  z.strictObject({ type: z.literal("recense:pdf-loaded"), pages: z.int().min(1).max(100000) }),
  z.strictObject({ type: z.literal("recense:pdf-error"), reason: z.enum(["invalid", "render"]) }),
  z.strictObject({
    type: z.literal("recense:pdf-link"),
    url: z.string().refine((value) => pdfLinkUrl(value) !== null),
  }),
]);
export type PdfFromFrame = z.infer<typeof PdfFromFrame>;

export const PdfToFrame = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("recense:pdf-open"),
    data: z.instanceof(ArrayBuffer).refine((buffer) => buffer.byteLength <= LIMITS.assetBytes),
    theme,
  }),
  z.strictObject({ type: z.literal("recense:pdf-theme"), theme }),
]);
export type PdfToFrame = z.infer<typeof PdfToFrame>;
