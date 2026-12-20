import { expect, test } from "vitest";
import { pdfCardText } from "./pdf-card.ts";

test.each([
  ["docs/report.pdf", "Annual report", "Annual report", "docs/report.pdf"],
  ["docs/report.pdf", null, "report.pdf", "docs/report.pdf"],
  ["report.pdf", null, "report.pdf", ""],
])("PDF card for %s with title %s shows the path once", (path, title, heading, name) => {
  expect(pdfCardText(path, title, 2)).toMatchObject({ heading, name });
});
