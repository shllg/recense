import { type ChildProcess, type ExecFileOptionsWithBufferEncoding, execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { LIMITS } from "@recense/contract";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { createGitSession, type GitCall, GitFailed, GitNotAllowed, git } from "./git.ts";

vi.mock("node:child_process", () => ({ execFile: vi.fn(), spawn: vi.fn() }));
beforeEach(() => vi.clearAllMocks());
test("git refuses non-allowlisted forms before spawning", async () => {
  for (const call of [
    ["config", "--global", "x"],
    ["merge-base", "a".repeat(40), "b".repeat(40)],
    ["show", "--textconv", "HEAD:x"],
    ["cat-file", "--filters", "HEAD:x"],
    ["diff", "--name-status", "--ext-diff"],
    ["rev-parse", "--git-path", "config"],
    ["rev-parse", "--verify", "HEAD~1"],
    ["rev-parse", "--verify", "HEAD^{commit}"],
    ["rev-parse", "--verify", "@"],
    ["rev-parse", "--verify", "main"],
    ["rev-parse", "--verify", "--quiet", "HEAD"],
    ["rev-parse", "HEAD"],
    ["rev-parse", "--verify", "HEAD", "--git-path"],
    ["show", `${"a".repeat(40)}~`],
    ["cat-file", "blob", `${"a".repeat(40)}:x`],
    ["diff-index", "-z", "--raw", "--ignore-submodules=dirty", "a".repeat(40)],
    ["diff-index", "-z", "--raw", "--cached", "--no-renames", "a".repeat(40)],
    ["ls-tree", "-r", "-l", "-z", "--full-tree", "HEAD"],
    ["ls-files", "-z", "-t", "--stage", "--recurse-submodules"],
    ["config", "--bool", "--get", "filter.evil.required"],
  ]) {
    await expect(git("/tmp/synthetic", call as GitCall)).rejects.toBeInstanceOf(GitNotAllowed);
  }
  const { hashBlob } = createGitSession();
  if (!hashBlob) throw new Error("missing stream reader");
  await expect(hashBlob("/tmp/synthetic", "HEAD:file", 0)).rejects.toBeInstanceOf(GitNotAllowed);
  expect(spawn).not.toHaveBeenCalled();
  expect(execFile).not.toHaveBeenCalled();
});
test("git fences every call and rejects old versions", async () => {
  const calls: { args: string[]; options: Record<string, unknown> }[] = [];
  const mocked = vi.mocked(execFile);
  mocked.mockImplementation(((
    _exe: string,
    args: string[],
    options: Record<string, unknown>,
    callback: (err: Error | null, stdout: Buffer) => void,
  ) => {
    calls.push({ args, options });
    callback(
      null,
      Buffer.from(
        args.includes("--version")
          ? "git version 2.49.0\n"
          : args.includes("--show-object-format")
            ? "sha1\n"
            : args.includes("--show-toplevel")
              ? "/tmp/synthetic\n"
              : "",
      ),
    );
  }) as typeof execFile);
  const hash = "a".repeat(40);
  const run = createGitSession();
  await run("/tmp/synthetic/nested", ["rev-parse", "--show-toplevel"]);
  await run("/tmp/synthetic", ["diff-tree", "-r", "-z", "--raw", "-M", hash, hash]);
  await run("/tmp/synthetic", ["cat-file", "blob", hash]);
  const buffered = calls.at(-1);
  if (!buffered || !run.hashBlob) throw new Error("missing blob reader");
  vi.mocked(spawn).mockImplementationOnce(() => {
    throw Object.assign(new Error("synthetic spawn error"), { code: "ENOENT" });
  });
  await expect(run.hashBlob("/tmp/synthetic", hash, 0)).rejects.toMatchObject({ exitCode: "ENOENT" });
  expect(spawn).toHaveBeenCalledWith(
    expect.any(String),
    buffered.args,
    expect.objectContaining({ cwd: buffered.options.cwd, env: buffered.options.env }),
  );
  await run("/tmp/synthetic", ["cat-file", "-s", hash]);
  await run("/tmp/synthetic", ["ls-tree", "-r", "-l", "-z", "--full-tree", hash]);
  await run("/tmp/synthetic", ["ls-files", "-z", "-t", "--stage"]);
  await run("/tmp/synthetic", ["ls-files", "--others", "--exclude-standard", "-z"]);
  await run("/tmp/synthetic", ["config", "--bool", "--get", "core.filemode"]);
  await run("/tmp/synthetic", ["config", "--get", "remote.origin.url"]);
  await run("/tmp/synthetic", ["rev-parse", "--git-common-dir"]);
  await run("/tmp/synthetic", ["rev-parse", "--abbrev-ref", "HEAD"]);
  await run("/tmp/synthetic", ["rev-parse", "--verify", "HEAD"]);
  expect(calls.at(-1)?.args.slice(-3)).toEqual(["rev-parse", "--verify", "HEAD"]);
  expect(calls.filter((c) => c.args.includes("--version"))).toHaveLength(1);
  expect(calls.filter((c) => c.args.includes("--show-object-format"))).toHaveLength(1);
  for (const { args, options } of calls) {
    expect(args).toContain("core.fsmonitor=false");
    expect(args).toContain("core.attributesFile=/dev/null");
    for (const fence of ["core.hooksPath=/dev/null", "protocol.allow=never", "core.untrackedCache=false"])
      expect(args).toContain(fence);
    expect(options).toMatchObject({
      timeout: 10000,
      maxBuffer:
        args.includes("ls-tree") || args.includes("ls-files")
          ? 67108864
          : args.includes("cat-file") && args.includes("blob")
            ? LIMITS.assetBytes
            : LIMITS.publishJsonBytes,
    });
    expect(["/tmp/synthetic", "/tmp/synthetic/nested"]).toContain(options.cwd);
    expect(Object.keys(options.env as object).sort()).toEqual(
      ["PATH", "HOME", "GIT_OPTIONAL_LOCKS", "GIT_TERMINAL_PROMPT", "GIT_PAGER", "GIT_NO_LAZY_FETCH", "LC_ALL"].sort(),
    );
    if (args.includes("diff-tree")) {
      expect(args).toContain("--no-ext-diff");
      expect(args).toContain("--no-textconv");
    }
    if (!args.includes("--version") && !args.includes("--show-object-format"))
      expect(args[0]).toMatch(/^--attr-source=/);
  }
  mocked.mockImplementation(((
    _exe: string,
    _args: string[],
    _options: object,
    callback: (err: Error | null, stdout: Buffer) => void,
  ) => callback(null, Buffer.from("git version 2.43.9"))) as typeof execFile);
  await expect(git("/tmp/old", ["--version"])).rejects.toThrow("git 2.44 or newer is required");
});

test.each<GitCall>([
  ["ls-tree", "-r", "-l", "-z", "--full-tree", "a".repeat(40)],
  ["ls-files", "-z", "-t", "--stage"],
  ["ls-files", "--others", "--exclude-standard", "-z"],
  ["cat-file", "blob", "a".repeat(40)],
])("%s rejects output overflow without returning a partial listing", async (...call) => {
  vi.mocked(execFile).mockImplementation(((
    _exe: string,
    args: string[],
    _options: object,
    callback: (err: Error | null, stdout: Buffer) => void,
  ) => {
    if (args.includes("--version")) callback(null, Buffer.from("git version 2.55.0\n"));
    else if (args.includes("--show-object-format")) callback(null, Buffer.from("sha1\n"));
    else
      callback(
        Object.assign(new Error("stdout maxBuffer length exceeded"), { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" }),
        Buffer.from("partial\0"),
      );
  }) as typeof execFile);
  const result = git("/tmp/synthetic", call);
  if (call[0] === "cat-file") await expect(result).rejects.toBeInstanceOf(GitFailed);
  else await expect(result).rejects.toThrow("the repository lists too many files");
});

test("the git session streams a large blob, checks its size and reaps an aborted reader", async () => {
  const actual = await vi.importActual<typeof import("node:child_process")>("node:child_process");
  vi.mocked(execFile).mockImplementation(actual.execFile);
  vi.mocked(spawn).mockImplementation(actual.spawn);
  const repo = await mkdtemp(join(tmpdir(), "recense-git-hash-"));
  onTestFinished(() => rm(repo, { recursive: true, force: true }));
  const setup = (...args: string[]) =>
    promisify(actual.execFile)("git", args, {
      cwd: repo,
      env: { PATH: process.env.PATH, HOME: repo, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
    });
  await setup("init", "-b", "main");
  const bytes = Buffer.alloc(LIMITS.assetBytes + 1, 42);
  await writeFile(join(repo, "data"), bytes);
  const oid = (await setup("hash-object", "-w", "--no-filters", "data")).stdout.trim();
  const controller = new AbortController();
  const run = createGitSession({ signal: controller.signal });
  const { hashBlob } = run;
  if (!hashBlob) throw new Error("missing stream reader");
  expect(await hashBlob(repo, oid, bytes.length)).toBe(createHash("sha256").update(bytes).digest("hex"));
  for (const delta of [-1, 1])
    await expect(hashBlob(repo, oid, bytes.length + delta)).rejects.toThrow("git object size changed");
  await expect(hashBlob(repo, "0".repeat(oid.length), 0)).rejects.toBeInstanceOf(GitFailed);
  expect(execFile).toHaveBeenCalledTimes(2); // Version and object format, once per session.
  expect(spawn).toHaveBeenCalledWith(
    expect.any(String),
    expect.arrayContaining(["cat-file", "blob", oid]),
    expect.objectContaining({
      timeout: 14_000,
      stdio: ["ignore", "pipe", "ignore"],
      signal: controller.signal,
    }),
  );
  let closed = false;
  vi.mocked(spawn).mockImplementationOnce((...args: Parameters<typeof spawn>) => {
    const child = actual.spawn(...args);
    child.once("spawn", () => controller.abort());
    child.once("close", () => {
      closed = true;
    });
    return child;
  });
  await expect(hashBlob(repo, oid, bytes.length)).rejects.toMatchObject({ exitCode: "ABORT_ERR" });
  expect(closed).toBe(true);
});

test.each(["already aborted", "bootstrap", "format", "listing"])(
  "a git session cancels real children with an %s signal",
  async (phase) => {
    const actual = await vi.importActual<typeof import("node:child_process")>("node:child_process");
    const repo = await mkdtemp(join(tmpdir(), "recense-git-abort-"));
    const children: ChildProcess[] = [];
    const closed: Promise<void>[] = [];
    onTestFinished(async () => {
      for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await Promise.all(closed);
      await rm(repo, { recursive: true, force: true });
    });
    await promisify(actual.execFile)("git", ["-c", "core.hooksPath=/dev/null", "init", "-b", "main"], {
      cwd: repo,
      env: { PATH: process.env.PATH, HOME: repo, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
    });
    const controller = new AbortController();
    if (phase === "already aborted") controller.abort();
    vi.mocked(execFile).mockImplementation(((
      file: string,
      args: string[],
      options: ExecFileOptionsWithBufferEncoding,
      callback: (error: Error | null, stdout: Buffer) => void,
    ) => {
      const child = actual.execFile(file, args, options, callback);
      children.push(child);
      closed.push(new Promise<void>((resolve) => child.once("close", () => resolve())));
      if (
        (phase === "bootstrap" && args.includes("--version")) ||
        (phase === "format" && args.includes("--show-object-format")) ||
        (phase === "listing" && args.includes("ls-files"))
      )
        child.once("spawn", () => controller.abort());
      return child;
    }) as typeof execFile);
    const pending = createGitSession({ signal: controller.signal })(repo, [
      "ls-files",
      "--others",
      "--exclude-standard",
      "-z",
    ]);
    await expect(pending).rejects.toMatchObject({ exitCode: "ABORT_ERR" });
    await Promise.all(closed);
    expect(children.length).toBeGreaterThan(0);
    expect(children.every((child) => child.exitCode !== null || child.signalCode !== null)).toBe(true);
    expect(controller.signal.aborted).toBe(true);
  },
);
