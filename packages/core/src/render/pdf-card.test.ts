import { expect, test } from "vitest";
import { pdfCardText } from "./pdf-card.ts";

test.each([
  ["docs/report.pdf", "Annual report", "Annual report", "docs/report.pdf"],
  ["docs/report.pdf", null, "report.pdf", "docs/report.pdf"],
  ["report.pdf", null, "report.pdf", ""],
])("PDF card for %s with title %s shows the path once", (path, title, heading, name) => {
  expect(pdfCardText(path, title, 2)).toMatchObject({ heading, name });
});

test.each([
  ["report.pdf", "", "report.pdf"],
  ["docs/archive/report.pdf", "docs/archive/", "report.pdf"],
  ["ארכיון/סקרים/2026/ridge-notes.pdf", "ארכיון/סקרים/2026/", "ridge-notes.pdf"],
])("splits %s at the last slash, keeping the slash with the folder", (path, folder, file) => {
  expect(pdfCardText(path, null, null)).toMatchObject({ folder, file });
});
