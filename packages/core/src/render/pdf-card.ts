import { plural } from "@recense/contract/rules";

// The Markdown card and the HTML bridge both display page one at up to 6rem (96 CSS pixels).
export const PDF_PICTURE_WIDTH = 96;

export function pdfCardText(path: string, title: string | null, pages: number | null) {
  const start = path.lastIndexOf("/") + 1;
  const file = path.slice(start);
  const heading = title || file;
  const count = pages ? `${pages} ${plural(pages, "page")}` : "";
  return {
    heading,
    name: heading === path ? "" : path,
    folder: path.slice(0, start),
    file,
    summary: count ? `PDF · ${count}` : "PDF",
    label: `Open PDF ${heading}${count ? `, ${count}` : ""}`,
  };
}
