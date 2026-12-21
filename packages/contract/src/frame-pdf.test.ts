import { expect, test } from "vitest";
import { PDF_THUMB_LIMITS, PdfFromFrame, PdfToFrame, pdfLinkUrl } from "./frame-pdf.ts";
import { LIMITS } from "./limits.ts";

test("PDF messages are strict and directional", () => {
  const messages = [
    { type: "recense:pdf-ready" },
    { type: "recense:pdf-thumb-drawn", request: 0, png: new ArrayBuffer(8), width: 128, height: 192, pages: 1 },
    { type: "recense:pdf-thumb-failed", request: 1 },
    { type: "recense:pdf-loaded", pages: 1 },
    { type: "recense:pdf-loaded", pages: 100000 },
    { type: "recense:pdf-pick", page: 1, keyboard: true },
    { type: "recense:pdf-pick", page: 3, keyboard: false },
    { type: "recense:pdf-mark", page: 100000 },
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
    { type: "recense:pdf-goto", page: 3 },
    { type: "recense:pdf-comments", commenting: true, picked: 3, marks: [{ page: 3, count: 2 }] },
    { type: "recense:pdf-open", theme: "light", data: new ArrayBuffer(LIMITS.assetBytes) },
    { type: "recense:pdf-thumb", request: 0, width: 96, imagePixels: 134_217_728, data: new ArrayBuffer(8) },
  ]) {
    expect(PdfToFrame.safeParse(message).success).toBe(true);
    expect(PdfToFrame.safeParse({ ...message, extra: true }).success).toBe(false);
    expect(PdfFromFrame.safeParse(message).success).toBe(false);
  }
  for (const pages of [0, 100001, 1.5, "2"])
    expect(PdfFromFrame.safeParse({ type: "recense:pdf-loaded", pages }).success).toBe(false);
  expect(PdfFromFrame.safeParse({ type: "recense:pdf-pick", page: 1 }).success).toBe(false);
  expect(PdfFromFrame.safeParse({ type: "recense:pdf-pick", page: 1, keyboard: "true" }).success).toBe(false);
  expect(PdfFromFrame.safeParse({ type: "recense:pdf-error", reason: "anything" }).success).toBe(false);
  expect(PdfToFrame.safeParse({ type: "recense:pdf-theme", theme: "system" }).success).toBe(false);
});

test("thumbnail jobs bound the PDF, PNG, CSS width, pixel dimensions, page count and request", () => {
  const { minWidth, maxWidth, maxSide, pngBytes } = PDF_THUMB_LIMITS;
  const job = {
    type: "recense:pdf-thumb",
    request: 1,
    data: new ArrayBuffer(LIMITS.assetBytes),
    width: minWidth,
    imagePixels: 16_777_216,
  };
  const reply = {
    type: "recense:pdf-thumb-drawn",
    request: 1,
    png: new ArrayBuffer(pngBytes),
    width: maxSide,
    height: 1,
    pages: 100000,
  };
  expect(PdfToFrame.safeParse(job).success).toBe(true);
  expect(PdfToFrame.safeParse({ ...job, width: maxWidth }).success).toBe(true);
  for (const imagePixels of [32_000_000, 134_217_728])
    expect(PdfToFrame.safeParse({ ...job, imagePixels }).success).toBe(true);
  for (const imagePixels of [undefined, "16777216", 16_777_215, 16_777_216.5, 134_217_729])
    expect(PdfToFrame.safeParse({ ...job, imagePixels }).success).toBe(false);
  expect(PdfFromFrame.safeParse(reply).success).toBe(true);
  for (const request of [-1, 0.1, "1", Number.MAX_SAFE_INTEGER + 1]) {
    expect(PdfToFrame.safeParse({ ...job, request }).success).toBe(false);
    expect(PdfFromFrame.safeParse({ ...reply, request }).success).toBe(false);
    expect(PdfFromFrame.safeParse({ type: "recense:pdf-thumb-failed", request }).success).toBe(false);
  }
  for (const width of [minWidth - 1, minWidth + 0.1, maxWidth + 1])
    expect(PdfToFrame.safeParse({ ...job, width }).success).toBe(false);
  for (const data of [new Uint8Array(1), new ArrayBuffer(LIMITS.assetBytes + 1)])
    expect(PdfToFrame.safeParse({ ...job, data }).success).toBe(false);
  for (const png of [new Uint8Array(1), new ArrayBuffer(pngBytes + 1)])
    expect(PdfFromFrame.safeParse({ ...reply, png }).success).toBe(false);
  for (const side of [0, 1.5, maxSide + 1]) {
    expect(PdfFromFrame.safeParse({ ...reply, width: side }).success).toBe(false);
    expect(PdfFromFrame.safeParse({ ...reply, height: side }).success).toBe(false);
  }
  for (const pages of [0, 1.5, 100001]) expect(PdfFromFrame.safeParse({ ...reply, pages }).success).toBe(false);
});

test("PDF comment messages bound page numbers, counts and unique marks", () => {
  const state = { type: "recense:pdf-comments", commenting: false, picked: null };
  const marks = Array.from({ length: 1000 }, (_, i) => ({ page: i + 1, count: LIMITS.commentsPerHandoff }));
  expect(PdfToFrame.safeParse({ ...state, marks }).success).toBe(true);
  for (const page of [0, 100001, 1.5]) {
    expect(PdfFromFrame.safeParse({ type: "recense:pdf-mark", page }).success).toBe(false);
    expect(PdfFromFrame.safeParse({ type: "recense:pdf-pick", page, keyboard: true }).success).toBe(false);
    expect(PdfToFrame.safeParse({ type: "recense:pdf-goto", page }).success).toBe(false);
    expect(PdfToFrame.safeParse({ ...state, picked: page, marks: [] }).success).toBe(false);
    expect(PdfToFrame.safeParse({ ...state, marks: [{ page, count: 1 }] }).success).toBe(false);
  }
  for (const invalid of [
    [...marks, { page: 1001, count: 1 }],
    [marks[0], marks[0]],
    [{ page: 1, count: 1, body: "text" }],
    ...[0, 1.5, LIMITS.commentsPerHandoff + 1].map((count) => [{ page: 1, count }]),
  ])
    expect(PdfToFrame.safeParse({ ...state, marks: invalid }).success).toBe(false);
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
