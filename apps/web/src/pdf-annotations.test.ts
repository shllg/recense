import { getDocument } from "pdfjs-dist/build/pdf.mjs";
import { expect, test } from "vitest";
import { addPdfLinks } from "../pdf-frame.ts";
import { hostilePdf } from "./test/pdf.ts";

test("the real pdf.js annotation reader exposes only the web link from a PDF with active content", async () => {
  const task = getDocument({ data: hostilePdf().buffer, enableXfa: false, useWasm: false, useWorkerFetch: false });
  try {
    const doc = await task.promise;
    const page = await doc.getPage(1);
    const annotations = await page.getAnnotations({ intent: "display" });
    expect(annotations.map((item) => item.subtype).sort()).toEqual(["Link", "Link", "Widget"]);
    const overlay = document.createElement("div");
    addPdfLinks(overlay, page.getViewport({ scale: 1 }), annotations);
    expect(Array.from(overlay.children, (element) => element.getAttribute("title"))).toEqual(["https://example.com/"]);
  } finally {
    await task.destroy();
  }
});
