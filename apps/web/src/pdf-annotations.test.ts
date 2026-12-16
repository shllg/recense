import { getDocument } from "pdfjs-dist/build/pdf.mjs";
import { expect, test } from "vitest";
import { addPdfLinks } from "../pdf-frame.ts";

function annotatedPdf() {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R /OpenAction << /S /JavaScript /JS (void 0) >> /AcroForm << /Fields [4 0 R] >> /Names << /EmbeddedFiles << /Names [(note.txt) 7 0 R] >> >> >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Resources << >> /Annots [4 0 R 5 0 R 6 0 R] >>",
    "<< /Type /Annot /Subtype /Widget /FT /Tx /T (Field) /Rect [20 80 90 100] /A << /S /SubmitForm /F (https://example.com/) >> >>",
    "<< /Type /Annot /Subtype /Link /Rect [20 40 90 60] /A << /S /URI /URI (javascript:alert(1)) >> >>",
    "<< /Type /Annot /Subtype /Link /Rect [20 10 90 30] /A << /S /URI /URI (https://example.com/) >> >>",
    "<< /Type /Filespec /F (note.txt) /EF << /F 8 0 R >> >>",
    "<< /Type /EmbeddedFile /Length 4 >>\nstream\ntest\nendstream",
  ];
  let pdf = "%PDF-1.7\n";
  const offsets = objects.map((object, i) => {
    const start = pdf.length;
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return start;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf).buffer;
}

test("the real pdf.js annotation reader exposes only the web link from a PDF with active content", async () => {
  const task = getDocument({ data: annotatedPdf(), enableXfa: false, useWasm: false, useWorkerFetch: false });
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
