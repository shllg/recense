/** Small PDFs with a real page tree and xref table. All fixture strings and image samples are ASCII bytes. */
export class FixturePdf {
  private objects = ["", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  private pages: string[] = [];

  object(body: string) {
    return `${this.objects.push(body)} 0 R`;
  }

  stream(data: string, entries = "") {
    return this.object(`<< /Length ${data.length} ${entries} >>\nstream\n${data}\nendstream`);
  }

  page(content: string, resources = "", entries = "", font = "2 0 R") {
    const contents = this.stream(content);
    this.pages.push(
      this.object(
        `<< /Type /Page /Parent 1 0 R /Resources << /Font << /F1 ${font} >> ${resources} >> /Contents ${contents} ${entries} >>`,
      ),
    );
  }

  finish(title?: string, catalogEntries = "") {
    this.objects[0] = `<< /Type /Pages /MediaBox [0 0 600 800] /Kids [${this.pages.join(" ")}] /Count ${this.pages.length} >>`;
    const root = this.object(`<< /Type /Catalog /Pages 1 0 R ${catalogEntries} >>`);
    const info = title ? ` /Info ${this.object(`<< /Title (${title}) >>`)}` : "";
    let pdf = "%PDF-1.7\n";
    const rows = ["0000000000 65535 f \n"];
    for (const [i, body] of this.objects.entries()) {
      rows.push(`${String(pdf.length).padStart(10, "0")} 00000 n \n`);
      pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    }
    const start = pdf.length;
    pdf += `xref\n0 ${rows.length}\n${rows.join("")}trailer\n<< /Size ${rows.length} /Root ${root}${info} >>\n`;
    return new TextEncoder().encode(`${pdf}startxref\n${start}\n%%EOF\n`);
  }
}

export function pdfText(text: string, y: number, size: number) {
  const literal = text.replace(/[()\\]/g, "\\$&");
  return `BT /F1 ${size} Tf 48 ${y} Td (${literal}) Tj ET`;
}

export function hostilePdf() {
  const pdf = new FixturePdf();
  const note = pdf.stream("test", "/Type /EmbeddedFile");
  const file = pdf.object(`<< /Type /Filespec /F (note.txt) /EF << /F ${note} >> >>`);
  const field = pdf.object(
    "<< /Type /Annot /Subtype /Widget /FT /Tx /T (Field) /Rect [48 430 280 460] /A << /S /SubmitForm /F (https://example.com/) >> >>",
  );
  const scriptLink = pdf.object(
    "<< /Type /Annot /Subtype /Link /Rect [48 583 360 609] /A << /S /URI /URI (javascript:alert(1)) >> >>",
  );
  const webLink = pdf.object(
    "<< /Type /Annot /Subtype /Link /Rect [48 527 360 553] /A << /S /URI /URI (https://example.com/) >> >>",
  );
  pdf.page(
    [
      pdfText("Hostile sample", 724, 36),
      pdfText("JavaScript link - javascript:alert(1)", 590, 18),
      pdfText("Web link - https://example.com/", 534, 18),
    ].join("\n"),
    "",
    `/Annots [${field} ${scriptLink} ${webLink}]`,
  );
  return pdf.finish(
    "Hostile sample",
    [
      "/OpenAction << /S /JavaScript /JS (void 0) >>",
      `/AcroForm << /Fields [${field}] /DR << /Font << /F1 2 0 R >> >> /DA (/F1 12 Tf 0 g) >>`,
      `/Names << /EmbeddedFiles << /Names [(note.txt) ${file}] >> >>`,
    ].join(" "),
  );
}
