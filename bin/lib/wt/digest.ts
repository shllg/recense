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

// A recursive diff of two commits without rename detection has one path per record.
const RAW_HEADER = /^:([0-7]{6}) ([0-7]{6}) ([0-9a-f]{40}(?:[0-9a-f]{24})?) ([0-9a-f]{40}(?:[0-9a-f]{24})?) ([ADMT])$/;

// Mirrors publish/sides.ts and publish/image.ts, with extensions from contract/src/diff-image.ts.
// Raster images can carry their bytes as pictures. An SVG also needs its text side.
const RASTER_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "avif"]);
function storedWithoutContent(path: string, size: number, textFlagged: boolean): boolean {
  if (size > 26_214_400) return true;
  if (!textFlagged) return false;
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot <= 0 || !RASTER_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

interface BlobSide {
  path: string;
  side: "old" | "new";
  recordOffset: number;
}

function hashBlobLines(
  repo: Repo,
  cwd: string,
  head: string,
  sidesByOid: Map<string, BlobSide[]>,
  lines: Buffer[],
): string | null {
  if (!sidesByOid.size) return null;
  const input = Buffer.from(`${[...sidesByOid.keys()].join("\n")}\n`);
  const { code, stdout } = gitBytes(repo, ["cat-file", "--batch"], { cwd, input, maxBuffer: REVIEW_BUFFER });
  const failure = () => new WtError(69, `Could not read the blobs for ${head}.`);
  if (code !== 0) throw failure();
  let pos = 0;
  let firstFlagged: BlobSide | undefined;
  for (const [oid, uses] of sidesByOid) {
    const newline = stdout.indexOf(10, pos);
    if (newline < 0) throw failure();
    const header = stdout.toString("latin1", pos, newline);
    const match = /^([0-9a-f]+) blob (0|[1-9][0-9]*)$/.exec(header);
    if (!match || match[1] !== oid) throw failure();
    const size = Number(match[2]);
    const end = newline + 1 + size;
    if (!Number.isSafeInteger(size) || end >= stdout.length || stdout[end] !== 10) throw failure();
    const bytes = stdout.subarray(newline + 1, end);
    const hex = sha256(bytes);
    const textFlagged = size > 1_048_576 || bytes.subarray(0, 8000).includes(0);
    for (const use of uses) {
      lines.push(Buffer.from(`${use.path}\t${use.side}\t${hex}\n`));
      // The batch groups paths by blob. Report the first flagged path in the original diff.
      if (
        (!firstFlagged || use.recordOffset < firstFlagged.recordOffset) &&
        storedWithoutContent(use.path, size, textFlagged)
      )
        firstFlagged = use;
    }
    pos = end + 1;
  }
  if (pos !== stdout.length) throw failure();
  return firstFlagged?.path ?? null;
}

/** The digest of the actual sides and the first path published without content, or null for an unshowable path. */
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
  const lines: Buffer[] = [];
  const sidesByOid = new Map<string, BlobSide[]>();
  let pos = 0;
  while (pos < stdout.length) {
    const headerEnd = stdout.indexOf(0, pos);
    const pathEnd = stdout.indexOf(0, headerEnd + 1);
    if (headerEnd < 0 || pathEnd < 0) throw failure();
    const record = RAW_HEADER.exec(stdout.toString("latin1", pos, headerEnd));
    if (!record) throw failure();
    const [, oldMode, newMode, oldOid = "", newOid = "", status] = record;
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
    for (const [side, mode, oid] of [
      ["old", oldMode, oldOid],
      ["new", newMode, newOid],
    ] as const) {
      if (mode === "000000") continue;
      if (mode === "160000") {
        const hex = sha256(`Subproject commit ${oid}\n`);
        lines.push(Buffer.from(`${path}\t${side}\t${hex}\n`));
      } else {
        const use: BlobSide = { path, side, recordOffset: pos };
        const uses = sidesByOid.get(oid);
        if (uses) uses.push(use);
        else sidesByOid.set(oid, [use]);
      }
    }
    pos = pathEnd + 1;
  }

  const withoutContent = hashBlobLines(repo, cwd, head, sidesByOid, lines);
  return { digest: sha256(Buffer.concat(lines.sort(Buffer.compare))), withoutContent };
}
