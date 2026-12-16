/** Build every offset from the synthetic bytes, including optional incremental updates. */
export function classicPdf(
  options: {
    title?: string;
    count?: number;
    update?: number;
    encrypted?: boolean;
    loop?: boolean;
    broken?: boolean;
  } = {},
) {
  let data = "%PDF-1.7\n";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 4 0 R >>",
    `<< /Title ${options.title ?? "(Synthetic spec)"} >>`,
    String(options.count ?? 3),
  ];
  const offsets = objects.map((body, i) => {
    const offset = data.length;
    data += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const row = (offset: number) => `${String(offset).padStart(10, "0")} 00000 n \n`;
  const start = data.length;
  data += `xref\n0 5\n0000000000 65535 f \n${offsets.map(row).join("")}`;
  data += "trailer\n<< /Size 5 /Root 1 0 R /Info 3 0 R";
  if (options.encrypted) data += " /Encrypt 9 0 R";
  if (options.loop) data += ` /Prev ${start}`;
  data += ` >>\nstartxref\n${options.broken ? 1 : start}\n%%EOF\n`;
  if (options.update !== undefined) {
    const offset = data.length;
    data += `4 0 obj\n${options.update}\nendobj\n`;
    const next = data.length;
    data += `xref\n4 1\n${row(offset)}trailer\n<< /Size 5 /Prev ${start} >>\nstartxref\n${next}\n%%EOF\n`;
  }
  return Buffer.from(data, "latin1");
}
