import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { resolvePublish } from "./resolve.ts";

vi.mock("@recense/contract", async (original) => {
  const contract = await original<typeof import("@recense/contract")>();
  return {
    ...contract,
    LIMITS: {
      ...contract.LIMITS,
      revisionBytes: Buffer.byteLength(JSON.stringify({ overview: "", tldr: "", decisions: null, topics: {} })) + 10,
    },
  };
});
vi.mock("../git.ts", async (original) => ({
  ...(await original<typeof import("../git.ts")>()),
  createGitSession: () => async (cwd: string, call: string[]) =>
    Buffer.from(
      call[0] === "config"
        ? "https://example.test/synthetic.git"
        : call[1] === "--abbrev-ref"
          ? "main"
          : call[1] === "--git-common-dir"
            ? join(cwd, ".git")
            : cwd,
    ),
}));
vi.mock("./collect.ts", () => ({
  collectChanges: async () =>
    ["low", "high", "other", "same", "mixed"].map((path) => ({
      path,
      oldPath: null,
      status: path === "low" || path === "mixed" ? "modified" : "added",
    })),
}));
vi.mock("./sides.ts", () => ({
  readSide: async (_root: string, _head: string, change: { path: string }, side: string) => {
    if (side === "new") return { bytes: Buffer.from(change.path === "same" ? "highhigh" : change.path.repeat(2)) };
    if (change.path === "mixed") return { flag: "binary", hash: "b".repeat(64) };
    return change.path === "low" ? { bytes: Buffer.from("lo") } : null;
  },
}));

test("topic importance allocates unique bytes before Other changes without retaining content", async () => {
  const dir = await mkdtemp(join(tmpdir(), "recense-budget-"));
  const root = join(dir, "repo");
  try {
    await mkdir(join(root, ".git"), { recursive: true });
    const result = await resolvePublish(
      {
        version: 1,
        title: "Synthetic",
        base: "a".repeat(40),
        head: "b".repeat(40),
        topics: [
          { slug: "low", title: "Low", importance: 90, summary: "" },
          { slug: "high", title: "High", importance: 1, summary: "" },
        ],
        files: [
          { path: "low", role: "diff", topic: "low" },
          { path: "high", role: "diff", topic: "high" },
          { path: "same", role: "diff", topic: "high" },
        ],
        writeup: { overview: "", tldr: "", decisions: null, topics: {} },
      },
      { manifest: "synthetic" },
      join(dir, "state"),
      join(dir, "config", "recense"),
      "instance",
      root,
      () => {},
    );
    expect(result.request.files.map((f) => [f.path, f.flag])).toEqual([
      ["high", null],
      ["same", null],
      ["low", "oversized"],
      ["other", "oversized"],
      ["mixed", "binary"],
    ]);
    const oldHashes = new Map([
      ["low", createHash("sha256").update("lo").digest("hex")],
      ["mixed", "b".repeat(64)],
    ]);
    for (const file of result.request.files) {
      if (file.flag) {
        expect(file.oldHash).toBe(oldHashes.get(file.path) ?? null);
        expect(file.oldBlob).toBeNull();
        expect(file.newHash).toBeNull();
        expect(file.newBlob).toBeNull();
      } else {
        expect(file).not.toHaveProperty("oldHash");
        expect(file).not.toHaveProperty("newHash");
      }
    }
    expect(result.blobs.size).toBe(1);
    const source = [...result.blobs.values()][0];
    expect(source).toMatchObject({ size: 8, read: expect.any(Function) });
    expect(Buffer.isBuffer(source)).toBe(false);
    expect((await source?.read())?.toString()).toBe("highhigh");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test("docs alone over the revision budget have the fixed error", async () => {
  const dir = await mkdtemp(join(tmpdir(), "recense-doc-budget-"));
  const root = join(dir, "repo");
  try {
    await mkdir(join(root, ".git"), { recursive: true });
    await writeFile(join(root, "plan.md"), "elevenbytes");
    await expect(
      resolvePublish(
        {
          version: 1,
          title: "Synthetic",
          topics: [],
          files: [{ path: "plan.md", role: "doc" }],
          writeup: { overview: "", tldr: "", decisions: null, topics: {} },
        },
        { manifest: "synthetic", key: "plan" },
        join(dir, "state"),
        join(dir, "config", "recense"),
        "instance",
        root,
        () => {},
      ),
    ).rejects.toThrow("the docs pass the revision size limit");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
