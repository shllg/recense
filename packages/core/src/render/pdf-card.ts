import { plural } from "@recense/contract/rules";

// The Markdown card and the HTML bridge both display page one at up to 6rem (96 CSS pixels).
export const PDF_PICTURE_WIDTH = 96;

export function pdfCardText(path: string, title: string | null, pages: number | null) {
  const filename = path.slice(path.lastIndexOf("/") + 1);
  const heading = title || filename;
  const count = pages ? `${pages} ${plural(pages, "page")}` : "";
  return {
    heading,
    name: heading === filename ? "" : filename,
    summary: count ? `PDF · ${count}` : "PDF",
    label: `Open PDF ${heading}${count ? `, ${count}` : ""}`,
  };
}
