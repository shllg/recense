import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FixturePdf, hostilePdf, pdfText } from "../../apps/web/src/test/pdf.ts";
import type { DemoRound } from "./demo.ts";

function fieldGuidePdf() {
  const pdf = new FixturePdf();
  const pages = 20;
  const colors = ["23645e", "b45b35", "496b97", "735879"];
  for (let page = 1; page <= pages; page++) {
    // Each transect moves the summit east. One byte per pixel keeps the 20 illustrations near 10 MB.
    const summit = 100 + 40 * (page - 1);
    const rows: string[] = [];
    for (let y = 0; y < 500; y++) {
      const width = 2 * y + 1;
      const left = Math.round(summit * (1000 - width) / 1000);
      rows.push("\x00".repeat(left) + "\x01".repeat(width) + "\x00".repeat(1000 - left - width));
    }
    const color = colors[(page - 1) % colors.length];
    const image = pdf.stream(
      rows.join(""),
      `/Type /XObject /Subtype /Image /Width 1000 /Height 500 /BitsPerComponent 8 /ColorSpace [/Indexed /DeviceRGB 1 <eef2ee${color}>]`,
    );
    pdf.page(
      [
        pdfText("Synthetic field guide", 735, 22),
        pdfText(`Page ${page} of ${pages}`, 665, 48),
        pdfText(`Ridge transect ${page}`, 596, 30),
        "q 504 0 0 252 48 300 cm /Ridge Do Q",
        pdfText("The profile runs west to east across one kilometre.", 248, 19),
        pdfText(`The summit lies ${summit} metres from the western edge.`, 217, 19),
        pdfText("Both slopes meet the valley floor at the baseline.", 186, 19),
      ].join("\n"),
      `/XObject << /Ridge ${image} >>`,
    );
  }
  return pdf.finish("Synthetic field guide");
}

export function writePdfReview(folder: string) {
  const specs = join(folder, "specs");
  mkdirSync(specs, { mode: 0o700 });
  writeFileSync(join(specs, "field-guide.pdf"), fieldGuidePdf());
  writeFileSync(join(specs, "hostile.pdf"), hostilePdf());
  writeFileSync(join(specs, "damaged-scan.pdf"), "%PDF-1.7\nField notes\nRidge transect 4\nScan interrupted.\n");
  const card = new FixturePdf();
  card.page([
    pdfText("Survey card", 724, 36),
    pdfText("Record the summit position for each transect.", 664, 22),
  ].join("\n"));
  writeFileSync(join(specs, "survey-card.pdf"), card.finish());
  const archive = "specs/archive/2026/field-surveys/eastern-ridge";
  mkdirSync(join(folder, archive), { recursive: true, mode: 0o700 });
  const notes = new FixturePdf();
  notes.page(pdfText("Eastern ridge transect notes", 724, 36));
  writeFileSync(join(folder, archive, "transect-notes.pdf"), notes.finish("Transect notes"));
  const surveys = "specs/ארכיון/סקרים/2026";
  mkdirSync(join(folder, surveys), { recursive: true, mode: 0o700 });
  const ridge = new FixturePdf();
  ridge.page(pdfText("Ridge survey notes", 724, 36));
  writeFileSync(join(folder, surveys, "ridge-notes.pdf"), ridge.finish("Ridge notes"));
  writeFileSync(join(folder, "viewer-notes.md"), [
    "# Viewer checks",
    "The [hostile sample](specs/hostile.pdf) contains two labelled links.",
    "The field guide shows the ridge along twenty transects.",
    "![Synthetic field guide](specs/field-guide.pdf)",
    "The first summit lies 100 metres from the western edge. Each new transect places it 40 metres farther east.",
    "The scan of the fourth transect was interrupted.",
    "![Damaged scan](specs/damaged-scan.pdf)",
    `![Transect notes](${archive}/transect-notes.pdf)`,
    `![Ridge notes](${surveys}/ridge-notes.pdf)\n`,
  ].join("\n\n"));
  writeFileSync(join(folder, "survey.html"), [
    "<!doctype html><title>Survey notes</title><h1>Survey notes</h1>",
    '<p>Use the <a href="specs/survey-card.pdf">survey card</a> to record a transect.</p>',
    '<embed src="specs/survey-card.pdf" type="application/pdf" width="600" height="400">',
    `<embed src="${archive}/transect-notes.pdf" type="application/pdf" width="600" height="400">`,
    "<p>Measure from the western edge to the summit. Write the distance in metres beside the transect number.</p>",
  ].join("\n"));
  const manifest = {
    version: 1, title: "PDF resources", topics: [],
    files: [{ path: "viewer-notes.md", role: "doc" }, { path: "survey.html", role: "doc" }],
    resources: [{ path: "specs/field-guide.pdf" }],
    writeup: {
      overview: "The [synthetic field guide](specs/field-guide.pdf) follows twenty ridge transects.",
      tldr: "", decisions: null, topics: {},
    },
  };
  const file = join(folder, "review.json");
  writeFileSync(file, JSON.stringify(manifest), { mode: 0o600 });
  return file;
}

export async function seedPdfReview({ sealed, sealedRoot, env, server }: Parameters<DemoRound>[0]): Promise<string> {
  const folder = join(sealedRoot, "pdf-resources");
  mkdirSync(folder, { mode: 0o700 });
  sealed.git(folder, env, "init", "-q");
  const file = writePdfReview(folder);
  const out = await server.cli(["publish", "--manifest", file, "--key", "pdf-resources"], folder);
  const published = JSON.parse(out.trim().split("\n").at(-1) ?? "null");
  if (typeof published?.reviewId !== "string" || !published.reviewId)
    throw new Error("Publishing PDF resources did not return a review ID");
  // This pub shows a PDF published alone.
  const pubOut = await server.cli(["publish", "specs/field-guide.pdf", "--key", "pdf-pub", "--json"], folder);
  const pub = JSON.parse(pubOut.trim().split("\n").at(-1) ?? "null");
  if (typeof pub?.reviewId !== "string" || !pub.reviewId)
    throw new Error("Publishing the PDF pub did not return a review ID");
  return published.reviewId;
}
