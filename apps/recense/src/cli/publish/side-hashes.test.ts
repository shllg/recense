import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LIMITS } from "@recense/contract";
import { expect, test, vi } from "vitest";
import { GitFailed, type GitRunner } from "../git.ts";
import { CliError } from "../http.ts";
import { resolvePublish } from "./resolve.ts";
import { readSide } from "./sides.ts";

const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const root = join(tmpdir(), "synthetic-side-hashes");

function resolve(git: GitRunner) {
  return resolvePublish(
    {
      version: 1,
      title: "Synthetic",
      topics: [],
      files: [],
      base: "a".repeat(40),
      head: "b".repeat(40),
      writeup: { overview: "", tldr: "", decisions: null, topics: {} },
    },
    {},
    join(root, "state"),
    join(root, "config"),
    "instance",
    root,
    () => {},
    { root, worktree: root, gitDirs: [join(root, ".git")], git },
    [],
  );
}

function oversizedSides(path: string): GitRunner {
  return async (_root, call) => {
    if (call[0] === "diff-tree") return Buffer.from(`:100644 100644 ${"1".repeat(40)} ${"2".repeat(40)} M\0${path}\0`);
    if (call[0] === "rev-parse") return Buffer.from("topic");
    if (call[0] === "config") return Buffer.from("");
    if (call[0] === "cat-file" && call[1] === "-s") return Buffer.from(String(LIMITS.revisionBytes));
    throw new Error("unexpected git call");
  };
}

test.each([
  { exitCode: "SIGKILL", path: "large.dat" },
  { exitCode: 128, path: "large.png" },
])("a failed hash ($exitCode) leaves $path oversized and charges the read", async ({ exitCode, path }) => {
  const git = oversizedSides(path);
  git.hashBlob = vi.fn().mockRejectedValue(new GitFailed(exitCode));
  const { request } = await resolve(git);
  expect(request.files).toMatchObject([{ path, flag: "oversized", oldHash: null, newHash: null }]);
  // The old side used the whole budget, so the new side never starts a stream.
  expect(git.hashBlob).toHaveBeenCalledExactlyOnceWith(root, "1".repeat(40), LIMITS.revisionBytes);
});

test.each([new GitFailed("ABORT_ERR"), new CliError("git object size changed")])(
  "publish propagates a hash stream error: %s",
  async (error) => {
    const git = oversizedSides("large.dat");
    git.hashBlob = vi.fn().mockRejectedValue(error);
    await expect(resolve(git)).rejects.toBe(error);
  },
);

test("an oversized side needs both a hash budget and a streaming reader", async () => {
  const size = LIMITS.diffSideBytes + 1;
  const change = { path: "large.txt", oldPath: null, status: "added" as const, newOid: "a".repeat(40) };
  const git: GitRunner = async (_root, call) => {
    expect(call).toEqual(["cat-file", "-s", change.newOid]);
    return Buffer.from(String(size));
  };
  const budget = { remaining: size };
  expect(await readSide(root, "b".repeat(40), change, "new", git, [], budget)).toEqual({ flag: "oversized" });
  expect(budget.remaining).toBe(size);
  git.hashBlob = async () => {
    throw new Error("streamed without a budget");
  };
  expect(await readSide(root, "b".repeat(40), change, "new", git)).toEqual({ flag: "oversized" });
});

test("oversized git sides stream within the hash budget without using the upload budget", async () => {
  const size = LIMITS.diffSideBytes + 1;
  const large = Buffer.alloc(size, 120);
  const overCap = Buffer.alloc(LIMITS.assetBytes + 1, 42);
  const binary = Buffer.from([255, 0, 7]);
  const text = Buffer.from("after");
  const objects = [overCap, large, large, binary, text];
  const oid = (index: number) => index.toString(16).padStart(40, "0");
  const changes = [
    [0, 1, "over-cap.dat"],
    [5, 2, "large.txt"],
    [0, 3, "over-budget.txt"],
    [4, 5, "mixed.dat"],
    [5, 4, "to-binary.dat"],
    [5, 4, "mixed.png"],
    [0, 1, "large.png"],
    [0, 1, "copy.png"],
  ] as const;
  const raw = changes
    .map(
      ([old, next, path]) =>
        `:${old ? "100644" : "000000"} 100644 ${oid(old)} ${oid(next)} ${old ? "M" : "A"}\0${path}\0`,
    )
    .join("");
  const reads: number[] = [];
  const streams: number[] = [];
  const git: GitRunner = async (_root, call) => {
    if (call[0] === "diff-tree") return Buffer.from(raw);
    if (call[0] === "rev-parse") return Buffer.from("topic");
    if (call[0] === "config") return Buffer.from("");
    if (call[0] !== "cat-file") throw new Error("unexpected git call");
    const id = Number.parseInt(call[2], 16);
    const value = objects[id - 1];
    if (value === undefined) throw new Error("unexpected object");
    if (call[1] === "-s") return Buffer.from(String(value.length));
    if (value.length > LIMITS.diffSideBytes) throw new Error("buffered an oversized side");
    reads.push(id);
    return value;
  };
  git.hashBlob = async (_root, oid, size) => {
    const id = Number.parseInt(oid, 16);
    const value = objects[id - 1];
    if (value?.length !== size) throw new Error("wrong stream size");
    streams.push(id);
    return digest(value);
  };
  const full = await resolve(git);
  const file = (result: typeof full, path: string) => result.request.files.find((row) => row.path === path);
  const overCapHash = digest(overCap);
  for (const path of ["over-cap.dat", "large.png", "copy.png"])
    expect(file(full, path)).toMatchObject({ flag: "oversized", newHash: overCapHash });
  expect(file(full, "large.txt")).toMatchObject({ flag: "oversized", newHash: digest(large) });
  expect(file(full, "mixed.dat")).toMatchObject({ flag: "binary", oldHash: digest(binary), newBlob: digest(text) });
  expect(file(full, "to-binary.dat")).toMatchObject({ flag: "binary", oldBlob: digest(text), newHash: digest(binary) });
  expect(file(full, "mixed.png")).toMatchObject({
    flag: "binary",
    oldBlob: digest(text),
    oldHash: null,
    newHash: digest(binary),
  });
  expect([...full.blobs.keys()]).toEqual([digest(text)]);
  expect(reads).toEqual([5, 4, 5, 5, 4, 5, 4]);
  expect(streams).toEqual([1, 2, 3, 1]);

  const original = LIMITS.revisionBytes;
  try {
    Object.assign(LIMITS, { revisionBytes: size });
    reads.length = 0;
    streams.length = 0;
    const limited = await resolve(git);
    expect(file(limited, "large.txt")).toMatchObject({
      flag: "oversized",
      oldBlob: digest(text),
      oldHash: null,
      newHash: digest(large),
    });
    for (const path of ["over-cap.dat", "over-budget.txt", "large.png", "copy.png"])
      expect(file(limited, path)).toMatchObject({ flag: "oversized", newHash: null });
    expect(file(limited, "mixed.dat")).toMatchObject({
      flag: "binary",
      oldHash: digest(binary),
      newBlob: digest(text),
    });
    // The exhausted hash budget still permits the text read for mixed.dat.
    expect(reads).toEqual([5, 4, 5, 5, 4, 5, 4]);
    expect(streams).toEqual([2]);
    expect([...limited.blobs.keys()]).toEqual([digest(text)]);
  } finally {
    Object.assign(LIMITS, { revisionBytes: original });
  }
});
