import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LIMITS } from "@recense/contract";
import { expect, test } from "vitest";
import type { GitRunner } from "../git.ts";
import { resolvePublish } from "./resolve.ts";

const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

test("hash-only git reads stop at the object and revision caps without using the upload budget", async () => {
  const size = LIMITS.diffSideBytes + 1;
  const large = Buffer.alloc(size, 120);
  const binary = Buffer.from([255, 0, 7]);
  const text = Buffer.from("after");
  const objects = [LIMITS.assetBytes + 1, large, large, binary, text];
  const oid = (index: number) => index.toString(16).padStart(40, "0");
  const changes = [
    [0, 1, "over-cap.dat"],
    [5, 2, "large.txt"],
    [0, 3, "over-budget.txt"],
    [4, 5, "mixed.dat"],
    [5, 4, "to-binary.dat"],
    [5, 4, "mixed.png"],
  ] as const;
  const raw = changes
    .map(
      ([old, next, path]) =>
        `:${old ? "100644" : "000000"} 100644 ${oid(old)} ${oid(next)} ${old ? "M" : "A"}\0${path}\0`,
    )
    .join("");
  const reads: number[] = [];
  const git: GitRunner = async (_root, call) => {
    if (call[0] === "diff-tree") return Buffer.from(raw);
    if (call[0] === "rev-parse") return Buffer.from("topic");
    if (call[0] === "config") return Buffer.from("");
    if (call[0] !== "cat-file") throw new Error("unexpected git call");
    const id = Number.parseInt(call[2], 16);
    const value = objects[id - 1];
    if (value === undefined) throw new Error("unexpected object");
    if (call[1] === "-s") return Buffer.from(String(typeof value === "number" ? value : value.length));
    if (typeof value === "number") throw new Error("read past the object cap");
    reads.push(id);
    return value;
  };
  const root = join(tmpdir(), "synthetic-side-hashes");
  const resolve = () =>
    resolvePublish(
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
  const full = await resolve();
  const file = (result: typeof full, path: string) => result.request.files.find((row) => row.path === path);
  expect(file(full, "over-cap.dat")).toMatchObject({ flag: "oversized", newHash: null });
  expect(file(full, "mixed.dat")).toMatchObject({ flag: "binary", oldHash: digest(binary), newHash: null });
  for (const path of ["to-binary.dat", "mixed.png"])
    expect(file(full, path)).toMatchObject({ flag: "binary", oldHash: digest(text), newHash: digest(binary) });
  expect(full.blobs.size).toBe(0);
  expect(reads).toEqual([5, 2, 3, 4, 5, 5, 4, 5, 4]);

  const original = LIMITS.revisionBytes;
  try {
    Object.assign(LIMITS, { revisionBytes: size });
    reads.length = 0;
    const limited = await resolve();
    expect(file(limited, "large.txt")).toMatchObject({
      flag: "oversized",
      oldHash: digest(text),
      newHash: digest(large),
    });
    expect(file(limited, "over-budget.txt")).toMatchObject({ flag: "oversized", newHash: null });
    expect(file(limited, "mixed.dat")).toMatchObject({ flag: "binary", oldHash: digest(binary), newHash: null });
    expect(reads).toEqual([5, 2, 4, 5, 4, 5, 4]);
    expect(limited.blobs.size).toBe(0);
  } finally {
    Object.assign(LIMITS, { revisionBytes: original });
  }
});
