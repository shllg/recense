import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import type { PublishManifest } from "../packages/contract/src/manifest.ts";
import { publishedId } from "./perf/seed.ts";
import type { DemoRound } from "./screenshots/demo.ts";

function chunk(type: string, data: Buffer) {
  const bytes = Buffer.alloc(data.length + 12);
  bytes.writeUInt32BE(data.length);
  bytes.write(type, 4, "ascii");
  data.copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}

function layout(width: number) {
  const inset = width > 600 ? 200 : 32;
  return { inset, field: width - 2 * inset };
}

// RGB scanlines with filter byte zero. The bar moves from above the fields to below them.
function shot(width: number, height: number, phase: "before" | "after" | "diff", dark = false) {
  const stride = 1 + width * 3;
  const pixels = Buffer.alloc(stride * height);
  function rect(x: number, y: number, w: number, h: number, colour: string) {
    const rgb = Buffer.from(colour, "hex");
    for (let row = y; row < y + h; row++) {
      const start = row * stride + 1 + x * 3;
      pixels.fill(rgb, start, start + w * 3);
    }
  }
  const { inset, field } = layout(width);
  rect(0, 0, width, height, "f3f5fa");
  rect(inset - 20, 52, field + 40, height - 104, dark ? "202c42" : "ffffff");
  rect(inset, 100, Math.round(field * 0.6), 30, dark ? "eef0ff" : "243456");
  for (const y of [300, 444]) {
    rect(inset, y, 104, 16, dark ? "96acc8" : "8a9ab8");
    rect(inset, y + 32, field, 64, dark ? "43546b" : "dfe6f2");
  }
  if (phase !== "after") rect(inset, 182, field, 60, phase === "diff" ? "de5265" : "4361ba");
  if (phase !== "before") rect(inset, height - 200, field, 60, "008574");

  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header), chunk("IDAT", deflateSync(pixels)), chunk("IEND", Buffer.alloc(0)),
  ]);
}

export async function seedShots({ sealed, sealedRoot, env, server }: Parameters<DemoRound>[0]) {
  const folder = join(sealedRoot, "shots");
  mkdirSync(folder, { mode: 0o700 });
  sealed.git(folder, env, "init", "-q");
  mkdirSync(join(folder, "media"), { mode: 0o700 });
  const media: NonNullable<PublishManifest["media"]> = [];
  function save(name: string, png: Buffer, pins?: (typeof media)[number]["pins"]) {
    const path = `media/${name}.png`;
    writeFileSync(join(folder, path), png);
    media.push({ path, pins });
    return path;
  }

  function saveAfter(name: string, width: number, height: number) {
    const { inset, field } = layout(width);
    return save(name, shot(width, height, "after"), [
      { x: inset, y: height - 200, width: field, height: 60, note: "Save now follows the last field." },
      { x: inset + Math.round(field * 0.3), y: 115, note: "The title stays in place." },
    ]);
  }

  const before = save("before-desktop", shot(1280, 800, "before"));
  const after = saveAfter("after-desktop", 1280, 800);
  const tall = save("after-tall", shot(1280, 960, "after"));
  const phone = save("before-phone", shot(390, 844, "before"));
  const phoneAfter = saveAfter("after-phone", 390, 844);
  const diff = save("diff-phone", shot(390, 844, "diff"));
  const dark = save("before-dark", shot(390, 844, "before", true));
  const darkAfter = save("after-dark", shot(390, 844, "after", true));
  const views = [
    `![Before, desktop](${before}) ![After, desktop](${after})`,
    `![Before, phone](${phone}) ![After, phone](${phoneAfter}) ![Diff, phone](${diff})`,
    `![Before, phone dark](${dark}) ![After, phone dark](${darkAfter})`,
    "The Save bar now sits below the fields.",
  ].join("\n");
  writeFileSync(join(folder, "doc.md"), `# Save bar placement\n\n${views}\n`);
  const docReviewId = publishedId(await server.cli(["publish", folder, "--json"], folder));
  const manifest: PublishManifest = {
    version: 1, title: "Compare Save bar placement", topics: [],
    files: [{ path: "doc.md", role: "doc" }], media,
    writeup: {
      overview: [
        views,
        `![Before](${before}) ![After](${after})\nThe Save bar moved down on desktop.`,
        `![Before](${before}) ![After](${tall})\nThe taller page leaves more room below the fields.`,
        `![Save on a phone](${phoneAfter})`,
      ].join("\n\n"),
      tldr: "", decisions: null, topics: {},
    },
  };
  const file = join(sealedRoot, "shots.json");
  writeFileSync(file, JSON.stringify(manifest), { mode: 0o600 });
  const writeupReviewId = publishedId(await server.cli(["publish", "--manifest", file, "--key", "shots-demo"], folder));
  return { writeupReviewId, docReviewId };
}
