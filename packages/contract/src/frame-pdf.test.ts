import { expect, test } from "vitest";
import { PdfFromFrame, PdfToFrame, pdfLinkUrl } from "./frame-pdf.ts";
import { LIMITS } from "./limits.ts";

test("PDF messages are strict and directional", () => {
  const messages = [
    { type: "recense:pdf-ready" },
    { type: "recense:pdf-loaded", pages: 1 },
    { type: "recense:pdf-loaded", pages: 100000 },
    { type: "recense:pdf-error", reason: "invalid" },
    { type: "recense:pdf-error", reason: "render" },
    { type: "recense:pdf-link", url: "https://example.com/" },
  ];
  for (const message of messages) {
    expect(PdfFromFrame.parse(message)).toEqual(message);
    expect(PdfFromFrame.safeParse({ ...message, extra: true }).success).toBe(false);
    expect(PdfToFrame.safeParse(message).success).toBe(false);
  }
  for (const message of [
    { type: "recense:pdf-theme", theme: "dark" },
    { type: "recense:pdf-open", theme: "light", data: new ArrayBuffer(LIMITS.assetBytes) },
  ]) {
    expect(PdfToFrame.safeParse(message).success).toBe(true);
    expect(PdfToFrame.safeParse({ ...message, extra: true }).success).toBe(false);
    expect(PdfFromFrame.safeParse(message).success).toBe(false);
  }
  for (const pages of [0, 100001, 1.5, "2"])
    expect(PdfFromFrame.safeParse({ type: "recense:pdf-loaded", pages }).success).toBe(false);
  expect(PdfFromFrame.safeParse({ type: "recense:pdf-error", reason: "anything" }).success).toBe(false);
  expect(PdfToFrame.safeParse({ type: "recense:pdf-theme", theme: "system" }).success).toBe(false);
});

test("only bounded absolute web and mail links cross the PDF bridge", () => {
  for (const url of [
    "https://example.com/",
    "http://example.com/",
    "mailto:review@example.com",
    "https://example.com/".padEnd(2048, "é"),
  ]) {
    expect(pdfLinkUrl(url)).toBe(url);
    expect(PdfFromFrame.safeParse({ type: "recense:pdf-link", url }).success).toBe(true);
  }
  for (const url of [
    "javascript:alert(1)",
    "data:text/plain,x",
    "file:///x",
    "x.pdf",
    "//example.com",
    `https://example.com/${"x".repeat(2048)}`,
    42,
    null,
    {},
    [],
  ]) {
    expect(pdfLinkUrl(url)).toBeNull();
    expect(PdfFromFrame.safeParse({ type: "recense:pdf-link", url }).success).toBe(false);
  }
});
