import { deflateSync } from "node:zlib";
import { expect, test } from "vitest";
import { classicPdf } from "../../test/pdf.ts";
import { pdfInfo } from "./pdf-info.ts";

test.each([
  ["(Synthetic\\040\\(spec\\)\\\r\n draft)", "Synthetic (spec) draft"],
  ["<feff004100df>", "Aß"],
  ["<EFBBBF E29883>", "☃"],
  ["(\\200\\240)", "•€"],
])("decodes the information dictionary title %s", (title, expected) => {
  expect(pdfInfo(classicPdf({ title }))).toEqual({ title: expected, pages: 3 });
});
test("newer objects override the previous xref and inherit its trailer keys", () => {
  expect(pdfInfo(classicPdf({ update: 7 }))).toEqual({ title: "Synthetic spec", pages: 7 });
});
test("rebuilds broken offsets and stops at a repeated xref", () => {
  for (const options of [{ broken: true }, { loop: true }])
    expect(pdfInfo(classicPdf(options))).toEqual({ title: "Synthetic spec", pages: 3 });
});
test("keeps the plain count in encrypted documents and drops invalid counts", () => {
  expect(pdfInfo(classicPdf({ encrypted: true }))).toEqual({ title: null, pages: 3 });
  for (const count of [0, 10 ** 9])
    expect(pdfInfo(classicPdf({ count }))).toEqual({ title: "Synthetic spec", pages: null });
  expect(pdfInfo(Buffer.from("garbage"))).toEqual({ title: null, pages: null });
});

function streamPdf(oversize = false) {
  const header = Buffer.from("%PDF-1.7\n");
  const bodies = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Count 24 >>", "<< /Title (Packed) >>"];
  let offset = 0;
  const index = bodies
    .map((body, i) => {
      const entry = `${i + 1} ${offset} `;
      offset += body.length + 1;
      return entry;
    })
    .join("");
  const packed = deflateSync(oversize ? Buffer.alloc(32 * 1024 * 1024 + 1) : Buffer.from(index + bodies.join(" ")));
  const object = Buffer.concat([
    Buffer.from(
      "4 0 obj\n<< /Type /ObjStm /N 3 /First " +
        index.length +
        " /Filter /FlateDecode /Length " +
        packed.length +
        " >>\nstream\n",
    ),
    packed,
    Buffer.from("\nendstream\nendobj\n"),
  ]);
  const start = header.length + object.length;
  const rows = [
    [0, 0, 255],
    [2, 4, 0],
    [2, 4, 1],
    [2, 4, 2],
    [1, header.length, 0],
    [1, start, 0],
  ];
  const encoded = [];
  let previous = Buffer.alloc(6);
  for (const [type, address, idx] of rows) {
    const row = Buffer.alloc(6);
    row[0] = type ?? 0;
    row.writeUInt32BE(address ?? 0, 1);
    row[5] = idx ?? 0;
    encoded.push(
      Buffer.from([2]),
      row.map((b, i) => b - (previous[i] ?? 0)),
    );
    previous = row;
  }
  const xref = deflateSync(Buffer.concat(encoded));
  return Buffer.concat([
    header,
    object,
    Buffer.from(
      "5 0 obj\n<< /Type /XRef /Size 6 /Root 1 0 R /Info 3 0 R /W [1 4 1] /Index [0 6] /Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 6 >> /Length " +
        xref.length +
        " >>\nstream\n",
    ),
    xref,
    Buffer.from(`\nendstream\nendobj\nstartxref\n${start}\n%%EOF`),
  ]);
}

test("reads compressed objects through a Flate xref with PNG Up prediction", () => {
  expect(pdfInfo(streamPdf())).toEqual({ title: "Packed", pages: 24 });
});
test("caps inflated metadata streams", () => {
  expect(pdfInfo(streamPdf(true))).toEqual({ title: null, pages: null });
});

test.each([
  ["literal", () => `(${"a".repeat(65537)})`],
  ["escaped line breaks", () => `(${"\\\r\n".repeat(22000)})`],
  ["hex with whitespace", () => `<${"00 ".repeat(44000)}>`],
  ["whitespace", () => `${" ".repeat(2_000_001)}(Title)`],
  ["many short strings", () => `(Title) /Notes [${"(Sample) ".repeat(250_000)}]`],
  ["large literal", () => `(${"x".repeat(24_000_000)})`],
] as const)("returns empty metadata promptly when %s exceeds its read budget", (_, makeTitle) => {
  const pdf = classicPdf({ title: makeTitle() });
  const start = performance.now();
  expect(pdfInfo(pdf)).toEqual({ title: null, pages: null });
  expect(performance.now() - start).toBeLessThan(1500);
});
