import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { access, chmod, mkdir, mkdtemp, rename, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { FLAGGED_TEXT_SIDE_FEATURE, LIMITS, type PublishFile, type PublishManifest } from "@recense/contract";
import { expect, test, vi } from "vitest";
import { revisionDiff } from "../../db/repo/agent-reviews.ts";
import { publishCommand } from "../commands/publish.ts";
import { commandFixture } from "../test-support.ts";
import { collectChanges } from "./collect.ts";
import { type PublishOptions, publishContext, resolvePublish } from "./resolve.ts";
import { readSides } from "./sides.ts";

const exec = promisify(execFile);
test("a configured external worktree cannot grant access to a docs-only source", async () => {
  const f = await repo();
  const outside = await mkdtemp(join(tmpdir(), "recense-external-worktree-"));
  try {
    await mkdir(join(outside, "synthetic-private"));
    const source = join(outside, "synthetic-private/key.txt");
    await writeFile(source, "synthetic private content");
    await f.run("config", "core.worktree", outside);
    await expect(
      resolvePublish(
        {
          version: 1,
          title: "Synthetic",
          topics: [],
          files: [{ path: "plan.md", role: "doc", source }],
          writeup: { overview: "", tldr: "", decisions: null, topics: {} },
        },
        { manifest: "synthetic", key: "p" },
        f.state,
        f.configDir,
        "instance",
        f.root,
        () => {},
      ),
    ).rejects.toThrow("the repository's worktree is configured elsewhere");
  } finally {
    await f.cleanup();
    await rm(outside, { recursive: true, force: true });
  }
});
async function repo(format = "sha1") {
  const dir = await mkdtemp(join(tmpdir(), "recense-git-"));
  const root = join(dir, "repo");
  const run = (...args: string[]) =>
    exec("git", ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgSign=false", ...args], {
      cwd: root,
      env: {
        PATH: process.env.PATH,
        HOME: root,
        LC_ALL: "C",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
      },
    });
  try {
    await mkdir(root);
    await run("init", `--object-format=${format}`, "-b", "main");
    await run("config", "user.name", "Synthetic");
    await run("config", "user.email", "synthetic@example.test");
    return {
      root,
      state: join(dir, "state"),
      configDir: join(dir, "config", "recense"),
      run,
      cleanup: () => rm(dir, { recursive: true, force: true }),
    };
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}

const imageWriteup = { overview: "", tldr: "", decisions: null, topics: {} };

async function resolveImages(
  f: Awaited<ReturnType<typeof repo>>,
  base: string,
  {
    head = "worktree",
    context,
    docFolders,
    media,
    keepsFlaggedText,
  }: {
    head?: string;
    context?: Awaited<ReturnType<typeof publishContext>>;
    docFolders?: PublishOptions["docFolders"];
    media?: PublishManifest["media"];
    keepsFlaggedText?: PublishOptions["keepsFlaggedText"];
  } = {},
) {
  return resolvePublish(
    {
      version: 1,
      title: "Images",
      base,
      head,
      files: [],
      topics: [],
      writeup: imageWriteup,
      media,
    },
    { manifest: "synthetic", docFolders, keepsFlaggedText },
    f.state,
    f.configDir,
    "instance",
    f.root,
    () => {},
    context,
  );
}

const png = (value: number) => Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, value]);
const digest = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

function fileDiff(file: PublishFile) {
  const old = file.image?.old;
  const next = file.image?.new;
  return revisionDiff([
    {
      ...file,
      status: file.status ?? null,
      oldHash: file.oldHash ?? null,
      newHash: file.newHash ?? null,
      oldImageBlob: old && "blob" in old ? old.blob : null,
      newImageBlob: next && "blob" in next ? next.blob : null,
      oldImageFlag: old && "flag" in old ? old.flag : null,
      newImageFlag: next && "flag" in next ? next.flag : null,
    },
  ]);
}

test("a changed NUL-free JPEG shows both pictures and matches the commit digest", async () => {
  const f = await repo();
  try {
    const path = "photo.jpg";
    // SOI, a comment with 8192 payload bytes, and EOI.
    const jpeg = (byte: number) =>
      Buffer.concat([Buffer.from("ffd8fffe2002", "hex"), Buffer.alloc(8192, byte), Buffer.from("ffd9", "hex")]);
    const before = jpeg(65);
    const after = jpeg(66);
    const commit = async (bytes: Buffer) => {
      await writeFile(join(f.root, path), bytes);
      await f.run("add", path);
      await f.run("commit", "-m", "synthetic photo");
      return (await f.run("rev-parse", "HEAD")).stdout.trim();
    };
    const base = await commit(before);
    const head = await commit(after);
    const keepsFlaggedText = vi.fn(async () => false);
    const { request, blobs } = await resolveImages(f, base, { head, keepsFlaggedText });
    expect(keepsFlaggedText).not.toHaveBeenCalled();
    const [file] = request.files;
    if (!file) throw new Error("Missing diff file");
    const oldHash = digest(before);
    const newHash = digest(after);
    expect(file.image).toEqual({ old: { blob: oldHash }, new: { blob: newHash } });
    expect(await blobs.get(oldHash)?.read()).toEqual(before);
    expect(await blobs.get(newHash)?.read()).toEqual(after);
    const expected = digest(`${path}\tnew\t${newHash}\n${path}\told\t${oldHash}\n`);
    expect(await fileDiff(file)).toEqual({ files: 1, digest: expected, hashDigest: expected, hashOnly: [] });
  } finally {
    await f.cleanup();
  }
});

test.each(["large.dat", "large.png"])(
  "publish streams both oversized sides of %s for the approval digest",
  async (path) => {
    const f = await repo();
    try {
      const bytes = Buffer.alloc(LIMITS.assetBytes + 1, 120);
      const commit = async () => {
        await writeFile(join(f.root, path), bytes);
        await f.run("add", path);
        await f.run("commit", "-m", "synthetic edit");
        return (await f.run("rev-parse", "HEAD")).stdout.trim();
      };
      const oldHash = digest(bytes);
      const base = await commit();
      bytes[bytes.length - 1] = 121;
      const newHash = digest(bytes);
      const head = await commit();
      const context = await publishContext(f.root, f.state);
      const git = Object.assign(vi.fn(context.git), { hashBlob: context.git.hashBlob });
      const { request, blobs } = await resolveImages(f, base, { head, context: { ...context, git } });
      expect(git.mock.calls.filter(([, call]) => call[0] === "cat-file" && call[1] === "blob")).toEqual([]);
      expect(blobs.size).toBe(0);
      expect(request.files).toHaveLength(1);
      const [file] = request.files;
      if (!file) throw new Error("missing diff file");
      expect(file).toMatchObject({ path, flag: "oversized", oldHash, newHash, oldBlob: null, newBlob: null });
      if (path.endsWith(".png")) expect(file.image).toEqual({ old: { flag: "oversized" }, new: { flag: "oversized" } });
      const diff = await fileDiff(file);
      const lines = [`${path}\told\t${oldHash}\n`, `${path}\tnew\t${newHash}\n`];
      expect(diff).toMatchObject({
        hashDigest: digest(lines.sort().join("")),
        hashOnly: [
          { path, side: "new" },
          { path, side: "old" },
        ],
      });
    } finally {
      await f.cleanup();
    }
  },
);

test.each([
  ["mixed.dat", "binary", "old"],
  ["mixed.dat", "binary", "new"],
  ["mixed.dat", "oversized", "old"],
  ["mixed.dat", "oversized", "new"],
  ["mixed.png", "binary", "old"],
  ["mixed.png", "binary", "new"],
  ["mixed.gif", "binary", "old"],
  ["mixed.svg", "oversized", "old"],
] as const)("%s shows text opposite a %s %s side and matches the commit digest", async (path, flag, hidden) => {
  const f = await repo();
  try {
    const svg = path === "mixed.svg";
    const text = Buffer.from(svg ? "<svg/>\n" : path === "mixed.gif" ? "GIF89a is a signature\n" : "alpha\nbeta\n");
    const binary = path === "mixed.gif" ? Buffer.from("GIF89a\0") : png(1);
    const hiddenBytes = svg
      ? Buffer.from(`<svg>${" ".repeat(LIMITS.diffSideBytes)}</svg>`)
      : flag === "binary"
        ? binary
        : Buffer.alloc(LIMITS.diffSideBytes + 1, 120);
    const commit = async (bytes: Buffer) => {
      await writeFile(join(f.root, path), bytes);
      await f.run("add", path);
      await f.run("commit", "-m", "synthetic edit");
      return (await f.run("rev-parse", "HEAD")).stdout.trim();
    };
    const shown = hidden === "old" ? "new" : "old";
    const base = await commit(hidden === "old" ? hiddenBytes : text);
    const head = await commit(hidden === "new" ? hiddenBytes : text);
    const { request, blobs } = await resolveImages(f, base, { head });
    const [file] = request.files;
    if (!file) throw new Error("Missing diff file");
    expect(file).toMatchObject({
      path,
      flag,
      [`${shown}Blob`]: digest(text),
      [`${shown}Hash`]: null,
      [`${hidden}Blob`]: null,
      [`${hidden}Hash`]: digest(hiddenBytes),
    });
    if (svg) expect(file.image).toEqual({ old: { blob: digest(hiddenBytes) }, new: { blob: digest(text) } });
    else expect(file.image).toBeUndefined();
    expect(new Set(blobs.keys())).toEqual(new Set(svg ? [digest(hiddenBytes), digest(text)] : [digest(text)]));
    expect(await blobs.get(digest(text))?.read()).toEqual(text);
    const diff = await fileDiff(file);
    const lines = [`${path}\t${shown}\t${digest(text)}\n`, `${path}\t${hidden}\t${digest(hiddenBytes)}\n`];
    expect(diff).toMatchObject({ hashDigest: digest(lines.sort().join("")), hashOnly: [{ path, side: hidden }] });
  } finally {
    await f.cleanup();
  }
});

test("publish checks the JSON size of the flagged text sides its destination receives", async () => {
  const features: string[] = [];
  const server = await commandFixture(features);
  const f = await repo();
  const limit = LIMITS.publishJsonBytes;
  try {
    const path = "mixed.dat";
    await writeFile(join(f.root, path), Buffer.from([0, 1]));
    await f.run("add", path);
    await f.run("commit", "-m", "synthetic base");
    const base = (await f.run("rev-parse", "HEAD")).stdout.trim();
    await writeFile(join(f.root, path), "new text");
    const manifest = join(server.dir, "review.json");
    await writeFile(
      manifest,
      JSON.stringify({
        version: 1,
        title: "Images",
        base,
        head: "worktree",
        files: [],
        topics: [],
        writeup: imageWriteup,
      }),
    );
    await writeFile(join(server.dir, "instance.json"), JSON.stringify({ id: randomUUID(), name: "Synthetic" }));
    const { request } = await resolveImages(f, base);
    expect(request.files[0]?.newBlob).toBe(digest("new text"));
    Object.assign(LIMITS, { publishJsonBytes: Buffer.byteLength(JSON.stringify(request)) - 1 });
    const reviewId = randomUUID();
    const post = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      expect(init?.method).toBe("POST");
      const json = String(init?.body);
      expect(Buffer.byteLength(json)).toBeLessThanOrEqual(LIMITS.publishJsonBytes);
      expect(JSON.parse(json).files).toMatchObject([{ path, flag: "binary", newBlob: null }]);
      return Response.json({
        reviewId,
        revision: 1,
        placed: 0,
        unplaced: 0,
        unrendered: [],
        url: `http://127.0.0.1:3636/r/${reviewId}`,
      });
    });
    server.setResponse(post);
    const publish = () => publishCommand(server.dir, server.configDir, ["--manifest", manifest], server.io, f.root);
    await publish();
    features.push(FLAGGED_TEXT_SIDE_FEATURE);
    await expect(publish()).rejects.toThrow("publish request exceeds its size limit");
    expect(post).toHaveBeenCalledTimes(1);
    await rm(join(server.dir, "server.json"));
    await expect(publish()).rejects.toThrow("publish request exceeds its size limit");
  } finally {
    Object.assign(LIMITS, { publishJsonBytes: limit });
    await f.cleanup();
  }
});

test("flagged text takes the remaining budget in file order after ordinary text and before pictures", async () => {
  const f = await repo();
  const limit = LIMITS.revisionBytes;
  try {
    const write = (path: string, value: string | Buffer) => writeFile(join(f.root, path), value);
    await write("a.png", "old text");
    await write("b.dat", png(2));
    await f.run("add", ".");
    await f.run("commit", "-m", "synthetic base");
    const base = (await f.run("rev-parse", "HEAD")).stdout.trim();
    await write("a.png", png(1));
    await write("b.dat", "new text");
    await write("y.png", png(3));
    await write("z.txt", "ordinary text");
    const required = Buffer.byteLength(JSON.stringify(imageWriteup)) + Buffer.byteLength("ordinary text");
    const first = Buffer.byteLength("old text");
    const both = first + Buffer.byteLength("new text");
    for (const [extra, supported] of [
      [0],
      [png(3).length],
      [png(3).length, false],
      [first + png(3).length, true],
      [both + png(3).length],
    ] as const) {
      Object.assign(LIMITS, { revisionBytes: required + extra });
      const keepsFlaggedText = supported === undefined ? undefined : vi.fn(async () => supported);
      const { request, blobs } = await resolveImages(f, base, { keepsFlaggedText });
      if (keepsFlaggedText) expect(keepsFlaggedText).toHaveBeenCalledOnce();
      const shownOld = supported !== false && extra >= first;
      const shownNew = supported !== false && extra >= both;
      const picture = extra >= (supported === false ? 0 : both) + png(3).length;
      expect(request.files).toMatchObject([
        {
          path: "a.png",
          flag: "binary",
          oldBlob: shownOld ? digest("old text") : null,
          oldHash: shownOld ? null : digest("old text"),
          newBlob: null,
          newHash: digest(png(1)),
        },
        {
          path: "b.dat",
          flag: "binary",
          oldBlob: null,
          oldHash: digest(png(2)),
          newBlob: shownNew ? digest("new text") : null,
          newHash: null,
        },
        { path: "y.png" },
        { path: "z.txt", flag: null, newBlob: digest("ordinary text") },
      ]);
      expect(request.files[2]?.image).toEqual(picture ? { old: null, new: { blob: digest(png(3)) } } : undefined);
      const expected = [digest("ordinary text")];
      if (shownOld) expected.push(digest("old text"));
      if (shownNew) expected.push(digest("new text"));
      if (picture) expected.push(digest(png(3)));
      expect(new Set(blobs.keys())).toEqual(new Set(expected));
    }
  } finally {
    Object.assign(LIMITS, { revisionBytes: limit });
    await f.cleanup();
  }
});

test("a committed image object is read once across paths, extensions and the SVG text view", async () => {
  const f = await repo();
  try {
    await f.run("commit", "--allow-empty", "-m", "synthetic base");
    const base = (await f.run("rev-parse", "HEAD")).stdout.trim();
    const svg = "<svg><title>shared</title></svg>";
    await writeFile(join(f.root, "a.jpg"), png(1));
    for (let i = 0; i < 12; i++) {
      await writeFile(join(f.root, `copy-${i}.png`), png(1));
      await writeFile(join(f.root, `copy-${i}.svg`), svg);
    }
    await f.run("add", ".");
    await f.run("commit", "-m", "synthetic images");
    const head = (await f.run("rev-parse", "HEAD")).stdout.trim();
    const context = await publishContext(f.root, f.state);
    const git = vi.fn(context.git);
    const { request, blobs } = await resolveImages(f, base, {
      head,
      context: { ...context, git },
      docFolders: new Map(),
    });
    const reads = () => git.mock.calls.filter(([, call]) => call[0] === "cat-file" && call[1] === "blob");
    expect(reads()).toHaveLength(2);
    expect(request.files).toHaveLength(25);
    for (const file of request.files) {
      if (file.path.endsWith(".jpg")) expect(file.image).toBeUndefined();
      else if (file.path.endsWith(".png")) expect(file.image?.new).toEqual({ blob: digest(png(1)) });
      else {
        expect(file.newBlob).toBe(digest(svg));
        expect(file.image?.new).toEqual({ blob: file.newBlob });
      }
    }
    for (const blob of blobs.values()) await blob.read();
    expect(reads()).toHaveLength(4);
  } finally {
    await f.cleanup();
  }
});

test("resolves image sides independently of the text flags and rechecks worktree images at upload", async () => {
  const f = await repo();
  try {
    const write = (path: string, bytes: Buffer | string) => writeFile(join(f.root, path), bytes);
    const oldSvg = "<svg><title>before</title></svg>",
      newSvg = "<svg><title>after</title></svg>";
    const removed = Buffer.alloc(9 * 1024 * 1024);
    png(3).copy(removed);
    await write("modified.png", png(1));
    await write("deleted.png", removed);
    await write("icon.svg", oldSvg);
    await f.run("add", ".");
    await f.run("commit", "-m", "synthetic images");
    const base = (await f.run("rev-parse", "HEAD")).stdout.trim();
    await rm(join(f.root, "deleted.png"));
    await write("modified.png", png(2));
    await write("added.png", png(4));
    await write("icon.svg", newSvg);
    const large = Buffer.alloc(5 * 1024 * 1024);
    png(5).copy(large);
    await write("large.png", large);
    await write("huge.png", png(6));
    await truncate(join(f.root, "huge.png"), LIMITS.assetBytes + 1);
    await write("font.woff2", png(7));
    await write("invalid.png", Buffer.from([1, 0, 2]));
    await symlink("added.png", join(f.root, "link.png"));
    const { request, blobs } = await resolveImages(f, base);
    const file = (path: string) => request.files.find((row) => row.path === path);
    expect(file("modified.png")).toMatchObject({
      flag: "binary",
      oldBlob: null,
      newBlob: null,
      oldHash: digest(png(1)),
      newHash: digest(png(2)),
      image: { old: { blob: digest(png(1)) }, new: { blob: digest(png(2)) } },
    });
    expect(file("added.png")?.image).toEqual({ old: null, new: { blob: digest(png(4)) } });
    expect(file("deleted.png")?.image).toEqual({ old: { blob: digest(removed) }, new: null });
    expect(file("icon.svg")).toMatchObject({
      flag: null,
      oldBlob: digest(oldSvg),
      newBlob: digest(newSvg),
      image: { old: { blob: digest(oldSvg) }, new: { blob: digest(newSvg) } },
    });
    expect(file("huge.png")).toMatchObject({ flag: "oversized", image: { old: null, new: { flag: "oversized" } } });
    expect(file("large.png")).toMatchObject({
      flag: "oversized",
      newHash: null,
      image: { old: null, new: { blob: digest(large) } },
    });
    expect(digest((await blobs.get(digest(large))?.read()) ?? "")).toBe(digest(large));
    for (const path of ["invalid.png", "link.png", "font.woff2"]) {
      expect(file(path)).toBeDefined();
      expect(file(path)).not.toHaveProperty("image");
    }
    await write("added.png", Buffer.from("not an image"));
    await expect(blobs.get(digest(png(4)))?.read()).rejects.toThrow("image changed before upload");
  } finally {
    await f.cleanup();
  }
});

test("a second image side over the revision budget rolls back just that file's image bytes", async () => {
  const f = await repo();
  const limit = LIMITS.revisionBytes;
  try {
    await writeFile(join(f.root, "b.png"), png(1));
    await writeFile(join(f.root, "z.png"), png(1));
    await f.run("add", ".");
    await f.run("commit", "-m", "synthetic base");
    const base = (await f.run("rev-parse", "HEAD")).stdout.trim();
    await writeFile(join(f.root, "b.png"), png(2));
    await writeFile(join(f.root, "note.txt"), "text");
    const writeupSize = Buffer.byteLength(JSON.stringify(imageWriteup));
    Object.assign(LIMITS, { revisionBytes: writeupSize + png(1).length + 4 });
    const { request, blobs } = await resolveImages(f, base);
    expect(request.files.find((file) => file.path === "b.png")).toMatchObject({
      flag: "binary",
      oldBlob: null,
      newBlob: null,
    });
    expect(request.files.find((file) => file.path === "b.png")).not.toHaveProperty("image");
    expect([...blobs.keys()]).toEqual([digest("text")]);
    // The later deletion needs the same old object that did not fit as part of the pair.
    await rm(join(f.root, "z.png"));
    const retry = await resolveImages(f, base);
    expect(retry.request.files.find((file) => file.path === "b.png")).not.toHaveProperty("image");
    expect(retry.request.files.find((file) => file.path === "z.png")?.image).toEqual({
      old: { blob: digest(png(1)) },
      new: null,
    });
    expect(new Set(retry.blobs.keys())).toEqual(new Set([digest("text"), digest(png(1))]));
  } finally {
    Object.assign(LIMITS, { revisionBytes: limit });
    await f.cleanup();
  }
});

test("later text and required writeup media get the revision budget before diff pictures", async () => {
  const f = await repo();
  const limit = LIMITS.revisionBytes;
  try {
    const medium = png(3);
    const note = "later text";
    await writeFile(join(f.root, "cover.png"), medium);
    await f.run("add", ".");
    await f.run("commit", "-m", "synthetic cover");
    const base = (await f.run("rev-parse", "HEAD")).stdout.trim();
    await writeFile(join(f.root, "a.png"), png(1));
    await writeFile(join(f.root, "b.png"), png(2));
    await writeFile(join(f.root, "copy.png"), medium);
    await writeFile(join(f.root, "z.txt"), note);
    Object.assign(LIMITS, {
      revisionBytes: Buffer.byteLength(JSON.stringify(imageWriteup)) + medium.length + Buffer.byteLength(note),
    });
    const { request, blobs } = await resolveImages(f, base, { media: [{ path: "cover.png" }], docFolders: new Map() });
    for (const path of ["a.png", "b.png"]) {
      const file = request.files.find((entry) => entry.path === path);
      expect(file).toMatchObject({ flag: "binary", oldBlob: null, newBlob: null });
      expect(file).not.toHaveProperty("image");
    }
    expect(request.files).toContainEqual(expect.objectContaining({ path: "z.txt", flag: null, newBlob: digest(note) }));
    expect(request.files).toContainEqual(
      expect.objectContaining({ path: "cover.png", role: "asset", newBlob: digest(medium) }),
    );
    expect(request.files.find((entry) => entry.path === "copy.png")?.image).toEqual({
      old: null,
      new: { blob: digest(medium) },
    });
    expect(new Set(blobs.keys())).toEqual(new Set([digest(note), digest(medium)]));
    await writeFile(join(f.root, "copy.png"), "changed");
    await expect(blobs.get(digest(medium))?.read()).rejects.toThrow("image changed before upload");
  } finally {
    Object.assign(LIMITS, { revisionBytes: limit });
    await f.cleanup();
  }
});

test("SHA-256 repositories collect a committed range using the matching empty tree", async () => {
  const f = await repo("sha256");
  try {
    await writeFile(join(f.root, "file.txt"), "before\n");
    await f.run("add", ".");
    await f.run("commit", "-m", "synthetic base");
    const base = (await f.run("rev-parse", "HEAD")).stdout.trim();
    await writeFile(join(f.root, "file.txt"), "after\n");
    await f.run("add", ".");
    await f.run("commit", "-m", "synthetic head");
    const head = (await f.run("rev-parse", "HEAD")).stdout.trim();
    expect(base).toHaveLength(64);
    const changes = await collectChanges(f.root, base, head);
    const change = changes[0];
    if (!change) throw new Error("missing change");
    expect(await readSides(f.root, base, head, change)).toEqual({
      old: { bytes: Buffer.from("before\n") },
      new: { bytes: Buffer.from("after\n") },
    });
  } finally {
    await f.cleanup();
  }
});
test("records renames, added, deleted and mode-changed files, unstaged and untracked but not ignored", async () => {
  const f = await repo();
  try {
    for (const name of ["old.txt", "delete.txt", "mode.txt", "edit.txt"])
      await writeFile(join(f.root, name), `${name}\n`);
    await writeFile(join(f.root, ".gitignore"), "ignored.txt\n");
    await f.run("add", ".");
    await f.run("commit", "-m", "synthetic base");
    const base = (await f.run("rev-parse", "HEAD")).stdout.trim();
    await rename(join(f.root, "old.txt"), join(f.root, "renamed.txt"));
    await f.run("add", "old.txt", "renamed.txt");
    await rm(join(f.root, "delete.txt"));
    await chmod(join(f.root, "mode.txt"), 0o755);
    await writeFile(join(f.root, "edit.txt"), "unstaged\n");
    await writeFile(join(f.root, "untracked.txt"), "new\n");
    await writeFile(join(f.root, "ignored.txt"), "ignored\n");
    const changes = await collectChanges(f.root, base, "worktree");
    expect(changes.map(({ path, oldPath, status }) => ({ path, oldPath, status }))).toEqual(
      expect.arrayContaining([
        { path: "renamed.txt", oldPath: "old.txt", status: "renamed" },
        { path: "delete.txt", oldPath: null, status: "deleted" },
        { path: "mode.txt", oldPath: null, status: "mode-changed" },
        { path: "edit.txt", oldPath: null, status: "modified" },
        { path: "untracked.txt", oldPath: null, status: "added" },
      ]),
    );
    expect(changes).toHaveLength(5);
    const renamed = changes.find((c) => c.status === "renamed");
    if (!renamed) throw new Error("missing rename");
    expect(await readSides(f.root, base, "worktree", renamed)).toEqual({
      old: { bytes: Buffer.from("old.txt\n") },
      new: { bytes: Buffer.from("old.txt\n") },
    });
  } finally {
    await f.cleanup();
  }
});
test("runs no fsmonitor, textconv or clean filter program and collects raw bytes", async () => {
  const f = await repo();
  try {
    await writeFile(join(f.root, "raw.txt"), "before\n");
    await writeFile(join(f.root, ".gitattributes"), "*.txt diff=hostile filter=hostile\n");
    await writeFile(join(f.root, ".gitignore"), "*.sh\n*-marker\n");
    await f.run("add", ".");
    await f.run("commit", "-m", "synthetic drivers");
    const base = (await f.run("rev-parse", "HEAD")).stdout.trim();
    await writeFile(join(f.root, "driver.sh"), '#!/bin/sh\nprintf executed > "$1"\ncat\n');
    await chmod(join(f.root, "driver.sh"), 0o755);
    await f.run("config", "core.fsmonitor", "./driver.sh fsmonitor-marker");
    await f.run("config", "diff.hostile.textconv", "./driver.sh textconv-marker");
    await f.run("config", "filter.hostile.clean", "./driver.sh clean-marker");
    await writeFile(join(f.root, "raw.txt"), "raw after\n");
    const manifest: PublishManifest = {
      version: 1,
      title: "Synthetic",
      base,
      head: "worktree",
      topics: [],
      files: [],
      writeup: { overview: "", tldr: "", decisions: null, topics: {} },
    };
    const result = await resolvePublish(
      manifest,
      { manifest: "synthetic.json" },
      f.state,
      f.configDir,
      "synthetic-instance",
      f.root,
      () => {},
    );
    const file = result.request.files.find((f) => f.path === "raw.txt");
    expect((await result.blobs.get(file?.newBlob ?? "")?.read())?.toString()).toBe("raw after\n");
    expect(file?.topic).toBe("other");
    for (const name of ["fsmonitor-marker", "textconv-marker", "clean-marker"])
      await expect(access(join(f.root, name))).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await f.cleanup();
  }
});
test.each(["newline", "invalid UTF-8"])("refuses a %s git path with an escaped one-line name", async (kind) => {
  const f = await repo();
  try {
    await writeFile(join(f.root, "base.txt"), "base");
    await f.run("add", ".");
    await f.run("commit", "-m", "synthetic base");
    const base = (await f.run("rev-parse", "HEAD")).stdout.trim();
    const path =
      kind === "newline"
        ? Buffer.from(`${f.root}/line\nbreak.txt`)
        : Buffer.concat([Buffer.from(`${f.root}/bad-`), Buffer.from([255])]);
    await writeFile(path, "invalid path");
    try {
      await collectChanges(f.root, base, "worktree");
      throw new Error("accepted invalid path");
    } catch (error) {
      expect((error as Error).message).toContain("invalid path:");
      expect((error as Error).message).not.toContain("\n");
      expect((error as Error).message).toContain(kind === "newline" ? "\\u{a}" : "\\xff");
    }
  } finally {
    await f.cleanup();
  }
});
test("committed flagged files hash their binary and oversized sides across status changes", async () => {
  const f = await repo();
  try {
    const before = Buffer.from([0, 254, 1]);
    const after = Buffer.from([255, 0, 2]);
    const removed = Buffer.from([0, 3]);
    const moved = Buffer.from([0, 4]);
    for (const [path, bytes] of [
      ["edit.dat", before],
      ["remove.dat", removed],
      ["move.dat", moved],
      ["to-text.dat", before],
      ["to-binary.dat", "before"],
    ] as const)
      await writeFile(join(f.root, path), bytes);
    await f.run("add", ".");
    await f.run("commit", "-m", "synthetic base");
    const base = (await f.run("rev-parse", "HEAD")).stdout.trim();
    await rm(join(f.root, "remove.dat"));
    await rename(join(f.root, "move.dat"), join(f.root, "moved.dat"));
    const large = Buffer.alloc(LIMITS.diffSideBytes + 1, 120);
    for (const [path, bytes] of [
      ["edit.dat", after],
      ["add.dat", after],
      ["large.txt", large],
      ["to-text.dat", "after"],
      ["to-binary.dat", after],
    ] as const)
      await writeFile(join(f.root, path), bytes);
    await f.run("add", ".");
    await f.run("commit", "-m", "synthetic changes");
    const head = (await f.run("rev-parse", "HEAD")).stdout.trim();
    const { request, blobs } = await resolveImages(f, base, { head });
    const file = (path: string) => request.files.find((entry) => entry.path === path);
    expect(file("edit.dat")).toMatchObject({ flag: "binary", oldHash: digest(before), newHash: digest(after) });
    expect(file("add.dat")).toMatchObject({ flag: "binary", oldHash: null, newHash: digest(after) });
    expect(file("large.txt")).toMatchObject({ flag: "oversized", oldHash: null, newHash: digest(large) });
    expect(file("remove.dat")).toMatchObject({
      status: "deleted",
      flag: "binary",
      oldHash: digest(removed),
      newHash: null,
    });
    expect(file("moved.dat")).toMatchObject({
      status: "renamed",
      oldPath: "move.dat",
      flag: "binary",
      oldHash: digest(moved),
      newHash: digest(moved),
    });
    expect(file("to-text.dat")).toMatchObject({ flag: "binary", oldHash: digest(before), newBlob: digest("after") });
    expect(file("to-binary.dat")).toMatchObject({ flag: "binary", oldBlob: digest("before"), newHash: digest(after) });
    expect(blobs.size).toBe(2);
  } finally {
    await f.cleanup();
  }
});

test("flags binary and oversized sides, reading symlinks as link text", async () => {
  const f = await repo();
  try {
    await writeFile(join(f.root, "base.txt"), "base");
    await f.run("add", ".");
    await f.run("commit", "-m", "synthetic base");
    const base = (await f.run("rev-parse", "HEAD")).stdout.trim();
    await writeFile(join(f.root, "binary.bin"), Buffer.from([1, 0, 2]));
    await writeFile(join(f.root, "big.txt"), Buffer.alloc(LIMITS.diffSideBytes + 1));
    await symlink("missing.txt", join(f.root, "link.txt"));
    const read = (path: string) => readSides(f.root, base, "worktree", { path, oldPath: null, status: "added" });
    expect(await read("binary.bin")).toEqual({ old: null, new: { flag: "binary" } });
    expect(await read("big.txt")).toEqual({ old: null, new: { flag: "oversized" } });
    expect(await read("link.txt")).toEqual({ old: null, new: { bytes: Buffer.from("missing.txt") } });
    const manifest: PublishManifest = {
      version: 1,
      title: "Synthetic",
      base,
      head: "worktree",
      files: [],
      topics: [],
      writeup: { overview: "", tldr: "", decisions: null, topics: {} },
    };
    const result = await resolvePublish(
      manifest,
      { manifest: "synthetic" },
      f.state,
      f.configDir,
      "instance",
      f.root,
      () => {},
    );
    expect(result.request.files.find((file) => file.path === "big.txt")).toMatchObject({
      flag: "oversized",
      newHash: null,
    });
    expect(result.request.files.find((file) => file.path === "binary.bin")).toMatchObject({
      flag: "binary",
      newHash: digest(Buffer.from([1, 0, 2])),
    });
    expect(
      result.request.files.filter((file) => file.flag).every((file) => file.oldBlob === null && file.newBlob === null),
    ).toBe(true);
  } finally {
    await f.cleanup();
  }
});

test("same-branch worktrees share repo identity but have distinct review keys; detached HEAD requires a key", async () => {
  const f = await repo();
  const sibling = await mkdtemp(join(tmpdir(), "recense-worktree-"));
  try {
    await writeFile(join(f.root, "file.txt"), "base");
    await f.run("add", ".");
    await f.run("commit", "-m", "synthetic base");
    const base = (await f.run("rev-parse", "HEAD")).stdout.trim();
    await f.run("worktree", "add", "--force", sibling, "main");
    const manifest: PublishManifest = {
      version: 1,
      title: "Synthetic",
      base,
      head: "worktree",
      files: [],
      topics: [],
      writeup: { overview: "", tldr: "", decisions: null, topics: {} },
    };
    const collect = (cwd: string) =>
      resolvePublish(manifest, { manifest: "synthetic" }, f.state, f.configDir, "instance", cwd, () => {});
    const first = await collect(f.root);
    const second = await collect(sibling);
    expect(first.request.repo?.key).toBe(second.request.repo?.key);
    expect(first.request.reviewKey).not.toBe(second.request.reviewKey);
    expect((await collect(f.root)).request.reviewKey).toBe(first.request.reviewKey);
    await expect(
      resolvePublish(
        { ...manifest, files: [{ path: "file.txt", role: "diff" }] },
        { manifest: "synthetic" },
        f.state,
        f.configDir,
        "instance",
        f.root,
        () => {},
      ),
    ).rejects.toThrow(`not changed in ${base}..worktree: file.txt`);
    await f.run("checkout", "--detach");
    await expect(collect(f.root)).rejects.toThrow("pass --review or --key");
  } finally {
    await f.cleanup();
    await rm(sibling, { recursive: true, force: true });
  }
});

test("a BOM-prefixed untracked path cannot alias an ignored plain path", async () => {
  const f = await repo();
  try {
    await writeFile(join(f.root, ".gitignore"), "private.txt\n");
    await f.run("add", ".");
    await f.run("commit", "-m", "synthetic base");
    const base = (await f.run("rev-parse", "HEAD")).stdout.trim();
    await writeFile(join(f.root, "private.txt"), "ignored");
    await writeFile(join(f.root, "\ufeffprivate.txt"), "visible");
    await expect(collectChanges(f.root, base, "worktree")).rejects.toThrow("invalid path: \\u{feff}private.txt");
  } finally {
    await f.cleanup();
  }
});
