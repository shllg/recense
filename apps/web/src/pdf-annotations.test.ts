import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { expect, onTestFinished, test, vi } from "vitest";
import { addPdfLinks, BundledPdfData } from "../pdf-frame.ts";
import { FixturePdf, hostilePdf } from "./test/pdf.ts";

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

test("pdf.js reads a named Japanese CMap from the frame bundle", async () => {
  const fetchMap = vi.spyOn(BundledPdfData.prototype, "fetch");
  onTestFinished(() => fetchMap.mockRestore());
  const pdf = new FixturePdf();
  const descendant = pdf.object(
    "<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HeiseiMin-W3 /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 5 >> >>",
  );
  const font = pdf.object(
    `<< /Type /Font /Subtype /Type0 /BaseFont /HeiseiMin-W3 /Encoding /UniJIS-UCS2-H /DescendantFonts [${descendant}] >>`,
  );
  pdf.page("BT /F1 12 Tf <3042> Tj ET", "", "", font);
  const task = getDocument({
    data: pdf.finish().buffer,
    BinaryDataFactory: BundledPdfData,
    cMapPacked: true,
    useWorkerFetch: false,
    useWasm: false,
  });
  try {
    const doc = await task.promise;
    const page = await doc.getPage(1);
    expect((await page.getTextContent()).items).toContainEqual(expect.objectContaining({ str: "あ" }));
    expect(fetchMap).toHaveBeenCalledWith({ kind: "cMapUrl", filename: "UniJIS-UCS2-H.bcmap" });
  } finally {
    await task.destroy();
  }
  const factory = new BundledPdfData();
  for (const filename of ["missing.bcmap", "../UniJIS-UCS2-H.bcmap", "https://example.com/map.bcmap"])
    await expect(factory.fetch({ kind: "cMapUrl", filename })).rejects.toThrow("Missing bundled");
  await expect(factory.fetch({ kind: "wasmUrl", filename: "UniJIS-UCS2-H.bcmap" })).rejects.toThrow("Missing bundled");
});
