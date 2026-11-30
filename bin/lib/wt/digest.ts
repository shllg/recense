import { createHash } from "node:crypto";
import { git, gitBytes, type Repo } from "./repo.ts";
import { WtError } from "./validate.ts";

/**
 * A hash of the change itself: the diff from the merge base to `head` with three lines of context, hunk
 * headers reduced to `@@` plus their function-context text (no line numbers) and blob ids removed. File paths and mode lines stay. A pure
 * line shift keeps it; a changed line, or the same change at another place or in another file, changes it.
 */
export function changeDigest(repo: Repo, base: string, head: string): string {
  const cwd = repo.callerTop ?? repo.mainRoot;
  const diff = git(
    repo,
    [
      "diff",
      "--unified=3",
      "--binary",
      "--no-renames",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      "--ignore-submodules=none",
      "--diff-algorithm=myers",
      "--src-prefix=a/",
      "--dst-prefix=b/",
      `${base}...${head}`,
      "--",
    ],
    { cwd },
  );
  const kept = diff
    .split("\n")
    .filter((line) => !line.startsWith("index "))
    .map((line) => (line.startsWith("@@ ") ? line.replace(/^@@ [^@]*@@/, "@@") : line));
  return createHash("sha256").update(kept.join("\n")).digest("hex");
}

// Mirrors FilePath in packages/contract/src/review.ts, including its UTF-16 length limits.
function reviewablePath(path: string): boolean {
  return (
    path.length > 0 &&
    path.length <= 4096 &&
    path.isWellFormed() &&
    !path.startsWith("/") &&
    !/^[a-z]:/i.test(path) &&
    !path.includes("\\") &&
    !Array.from(path).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) &&
    !/[\u0080-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u206f\ufeff]/u.test(path) &&
    path
      .split("/")
      .every(
        (part) =>
          part.length <= 255 &&
          part !== "" &&
          part !== "." &&
          part !== ".." &&
          ![".git", "git~1"].includes(part.toLowerCase().replace(/[. ]+$/, "")),
      )
  );
}

function sha256(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

// Allow the 256 MiB revision budget plus 2 MiB for up to 20,000 batch headers and terminators.
const REVIEW_BUFFER = (256 + 2) * 1024 * 1024;

// Copy LIMITS.diffSideBytes and LIMITS.assetBytes from packages/contract.
const DIFF_SIDE_BYTES = 1_048_576;
const ASSET_BYTES = 26_214_400;

// Raster entries from diffImageType. An SVG without a text hash uses the file's flag.
const PICTURE_TYPES = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
} as const;
type PictureType = (typeof PICTURE_TYPES)[keyof typeof PICTURE_TYPES];
const rasterTypes = [...new Set(Object.values(PICTURE_TYPES))];

function pictureType(path: string): PictureType | undefined {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  const ext = name.slice(dot + 1).toLowerCase();
  if (dot <= 0 || !Object.hasOwn(PICTURE_TYPES, ext)) return undefined;
  return PICTURE_TYPES[ext as keyof typeof PICTURE_TYPES];
}

// Raster signatures from publish/image.ts.
const png = Buffer.from("89504e470d0a1a0a", "hex");
const jpeg = Buffer.from("ffd8ff", "hex");

function isAvif(bytes: Buffer): boolean {
  if (bytes.length < 16 || bytes.toString("latin1", 4, 8) !== "ftyp") return false;
  let end = bytes.readUInt32BE(0);
  let payload = 8;
  if (end === 0) end = bytes.length;
  if (end === 1) {
    end = Number(bytes.readBigUInt64BE(8));
    payload = 16;
  }
  if (end > bytes.length || end < payload + 8 || (end - payload) % 4 !== 0) return false;
  for (let offset = payload; offset < end; offset += 4) {
    if (offset === payload + 4) continue; // Minor version, not a brand.
    const brand = bytes.toString("latin1", offset, offset + 4);
    if (brand === "avif" || brand === "avis") return true;
  }
  return false;
}

function recognizesImage(type: PictureType, bytes: Buffer): boolean {
  switch (type) {
    case "image/png":
      return bytes.subarray(0, png.length).equals(png);
    case "image/jpeg":
      return bytes.subarray(0, jpeg.length).equals(jpeg);
    case "image/gif":
      return ["GIF87a", "GIF89a"].includes(bytes.toString("latin1", 0, 6));
    case "image/webp":
      return bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP";
    case "image/avif":
      return isAvif(bytes);
  }
}

// A recursive diff of two commits without rename detection has one path per record.
const RAW_HEADER = /^:([0-7]{6}) ([0-7]{6}) ([0-9a-f]{40}(?:[0-9a-f]{24})?) ([0-9a-f]{40}(?:[0-9a-f]{24})?) ([ADMT])$/;

interface DiffSide {
  side: "old" | "new";
  mode: string;
  oid: string;
}

interface BlobInfo {
  size: number;
  hex: string;
  binaryOrLarge: boolean;
  types: PictureType[];
}

function readBlobs(repo: Repo, cwd: string, head: string, oids: Set<string>): Map<string, BlobInfo> {
  const blobs = new Map<string, BlobInfo>();
  if (!oids.size) return blobs;
  const input = Buffer.from(`${[...oids].join("\n")}\n`);
  const { code, stdout } = gitBytes(repo, ["cat-file", "--batch"], { cwd, input, maxBuffer: REVIEW_BUFFER });
  const failure = () => new WtError(69, `Could not read the blobs for ${head}.`);
  if (code !== 0) throw failure();
  let pos = 0;
  for (const oid of oids) {
    const newline = stdout.indexOf(10, pos);
    if (newline < 0) throw failure();
    const header = stdout.toString("latin1", pos, newline);
    const match = /^([0-9a-f]+) blob (0|[1-9][0-9]*)$/.exec(header);
    if (!match || match[1] !== oid) throw failure();
    const size = Number(match[2]);
    const end = newline + 1 + size;
    if (!Number.isSafeInteger(size) || end >= stdout.length || stdout[end] !== 10) throw failure();
    const bytes = stdout.subarray(newline + 1, end);
    // publish/sides.ts flags binary or large sides unless publish/image.ts keeps their raster bytes.
    blobs.set(oid, {
      size,
      hex: sha256(bytes),
      binaryOrLarge: size > DIFF_SIDE_BYTES || bytes.subarray(0, 8000).includes(0),
      types: size > ASSET_BYTES ? [] : rasterTypes.filter((type) => recognizesImage(type, bytes)),
    });
    pos = end + 1;
  }
  if (pos !== stdout.length) throw failure();
  return blobs;
}

/**
 * Hash the actual sides and report the first binary or large side from publish/sides.ts
 * whose bytes publish/image.ts would not keep as a raster picture. Return null for an unshowable path.
 */
export function reviewDiffDigest(
  repo: Repo,
  base: string,
  head: string,
): { digest: string; withoutContent: string | null } | null {
  const cwd = repo.callerTop ?? repo.mainRoot;
  const { code, stdout } = gitBytes(
    repo,
    ["diff-tree", "-r", "-z", "--raw", "--no-renames", "--no-abbrev", "--ignore-submodules=none", base, head],
    { cwd, maxBuffer: REVIEW_BUFFER },
  );
  const failure = () => new WtError(69, `Could not read the diff for ${head}.`);
  if (code !== 0) throw failure();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const records: { path: string; sides: DiffSide[] }[] = [];
  const oids = new Set<string>();
  let pos = 0;
  while (pos < stdout.length) {
    const headerEnd = stdout.indexOf(0, pos);
    const pathEnd = stdout.indexOf(0, headerEnd + 1);
    if (headerEnd < 0 || pathEnd < 0) throw failure();
    const record = RAW_HEADER.exec(stdout.toString("latin1", pos, headerEnd));
    if (!record) throw failure();
    const [, oldMode = "", newMode = "", oldOid = "", newOid = "", status] = record;
    if (
      oldOid.length !== newOid.length ||
      (oldMode === "000000") !== (status === "A") ||
      (newMode === "000000") !== (status === "D") ||
      (oldMode === "000000") !== /^0+$/.test(oldOid) ||
      (newMode === "000000") !== /^0+$/.test(newOid)
    )
      throw failure();
    let path: string;
    try {
      path = decoder.decode(stdout.subarray(headerEnd + 1, pathEnd));
    } catch {
      return null;
    }
    if (!reviewablePath(path)) return null;
    const sides: DiffSide[] = [];
    for (const [side, mode, oid] of [
      ["old", oldMode, oldOid],
      ["new", newMode, newOid],
    ] as const) {
      if (mode === "000000") continue;
      sides.push({ side, mode, oid });
      if (mode !== "160000") oids.add(oid);
    }
    records.push({ path, sides });
    pos = pathEnd + 1;
  }

  const blobs = readBlobs(repo, cwd, head, oids);
  const lines: Buffer[] = [];
  let withoutContent: string | null = null;
  for (const { path, sides } of records) {
    const type = pictureType(path);
    const keptAsPicture =
      type !== undefined &&
      sides.every(({ mode, oid }) => {
        const blob = blobs.get(oid);
        return mode.startsWith("100") && blob && (blob.size > ASSET_BYTES || blob.types.includes(type));
      });
    for (const { side, mode, oid } of sides) {
      let hex: string;
      if (mode === "160000") hex = sha256(`Subproject commit ${oid}\n`);
      else {
        const blob = blobs.get(oid);
        if (!blob) throw new WtError(69, `Could not read the blobs for ${head}.`);
        hex = blob.hex;
        if (blob.binaryOrLarge && !(keptAsPicture && blob.size <= ASSET_BYTES)) withoutContent ??= path;
      }
      lines.push(Buffer.from(`${path}\t${side}\t${hex}\n`));
    }
  }
  return { digest: sha256(Buffer.concat(lines.sort(Buffer.compare))), withoutContent };
}
