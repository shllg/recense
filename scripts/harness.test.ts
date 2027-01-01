import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { test, type TestContext } from "node:test";
import { changedPaths, harnessFiles, isProductPath, mergeBase, runScope, selectHarness, withCompileCache, workerCount } from "./harness.ts";

function cacheFixture(t: TestContext) {
  const outer = mkdtempSync(join(tmpdir(), "recense-harness-test-"));
  t.after(() => rmSync(outer, { recursive: true, force: true }));
  const root = join(outer, "root");
  mkdirSync(root, { mode: 0o700 });
  assert(process.getuid);
  const uid = process.getuid();
  return { root, uid, parent: join(root, `recense-harness-${uid}`) };
}

test("the harness replaces the parent compile cache for the run and removes it afterwards", (t) => {
  const { root } = cacheFixture(t);
  const parent = { PATH: "test-path", NODE_COMPILE_CACHE: "parent-cache" };
  const cache = withCompileCache((env) => {
    assert.equal(env.PATH, parent.PATH);
    const dir = env.NODE_COMPILE_CACHE;
    assert(dir);
    assert.notEqual(dir, parent.NODE_COMPILE_CACHE);
    assert(statSync(dir).isDirectory());
    writeFileSync(join(dir, "compiled"), "test");
    return dir;
  }, parent, { root });
  assert(!existsSync(cache));
});

test("the harness removes the compile cache and propagates the callback error", (t) => {
  const { root } = cacheFixture(t);
  const failure = new Error("spawn failed");
  let cache = "";
  assert.throws(() => withCompileCache((env) => {
    assert(env.NODE_COMPILE_CACHE);
    cache = env.NODE_COMPILE_CACHE;
    assert(statSync(cache).isDirectory());
    throw failure;
  }, undefined, { root }), (error) => error === failure);
  assert(!existsSync(cache));
});

test("the run's compile cache is inside a private per-user parent", (t) => {
  const { root, uid, parent } = cacheFixture(t);
  const cache = withCompileCache((env) => {
    const dir = env.NODE_COMPILE_CACHE;
    assert(dir);
    assert.equal(dirname(dir), parent);
    const stat = lstatSync(parent);
    assert(stat.isDirectory());
    assert.equal(stat.uid, uid);
    assert.equal(stat.mode & 0o777, 0o700);
    const scope = runScope() ?? "unknown";
    assert.match(basename(dir), new RegExp(`^${scope}-${process.pid}-[A-Za-z0-9]{6}$`));
    return dir;
  }, undefined, { root });
  assert(!existsSync(cache));
});

test("the harness warns and runs when it cannot list the compile cache parent", (t) => {
  const { root, uid, parent } = cacheFixture(t);
  if (uid === 0) return t.skip("root can list the parent regardless of its mode");
  mkdirSync(parent, { mode: 0o700 });
  const warning = t.mock.method(console, "error", () => {});
  chmodSync(parent, 0o300);
  try {
    const cache = withCompileCache((env) => {
      const dir = env.NODE_COMPILE_CACHE;
      assert(dir);
      assert(statSync(dir).isDirectory());
      return dir;
    }, undefined, { root, scope: "0123456789ab" });
    assert.equal(dirname(cache), parent);
    assert(!existsSync(cache));
    assert.deepEqual(warning.mock.calls.map((call) => call.arguments), [
      [`harness: could not list the compile cache folder ${parent} (EACCES)`],
    ]);
  } finally {
    chmodSync(parent, 0o700);
  }
});

function assertCacheFallback(t: TestContext, root: string, uid: number, reason: string) {
  const warning = t.mock.method(console, "error", () => {});
  const env = { PATH: "test-path", NODE_COMPILE_CACHE: "parent-cache" };
  const run = t.mock.fn((childEnv: NodeJS.ProcessEnv) => {
    assert.deepEqual(childEnv, { PATH: env.PATH });
    return 17;
  });
  assert.equal(withCompileCache(run, env, { root, uid }), 17);
  assert.equal(run.mock.callCount(), 1);
  assert.equal(env.NODE_COMPILE_CACHE, "parent-cache");
  assert.deepEqual(warning.mock.calls.map((call) => call.arguments), [
    [`harness: running without a compile cache: ${reason}`],
  ]);
}

test("the harness runs without a cache in a shared writable temp folder without the sticky bit", (t) => {
  const { root, uid, parent } = cacheFixture(t);
  chmodSync(root, 0o777);
  try {
    assertCacheFallback(t, root, uid, `${root} is writable by its group or by others without the sticky bit`);
    assert(!existsSync(parent));
  } finally {
    chmodSync(root, 0o700);
  }
});

test("the harness accepts a shared writable temp folder with the sticky bit", (t) => {
  const { root, parent } = cacheFixture(t);
  chmodSync(root, 0o1777);
  try {
    const cache = withCompileCache((env) => {
      const dir = env.NODE_COMPILE_CACHE;
      assert(dir);
      assert(statSync(dir).isDirectory());
      return dir;
    }, undefined, { root });
    assert.equal(dirname(cache), parent);
  } finally {
    chmodSync(root, 0o700);
  }
});

test("the harness runs without a cache when the parent is a symbolic link", (t) => {
  const { root, uid, parent } = cacheFixture(t);
  const target = join(root, "target");
  mkdirSync(target, { mode: 0o700 });
  symlinkSync(target, parent);
  assertCacheFallback(t, root, uid, `${parent} is a symbolic link`);
  assert(lstatSync(parent).isSymbolicLink());
  assert.deepEqual(readdirSync(target), []);
});

test("the harness runs without a cache when the parent is a regular file", (t) => {
  const { root, uid, parent } = cacheFixture(t);
  writeFileSync(parent, "contents");
  assertCacheFallback(t, root, uid, `${parent} is not a directory`);
  assert.equal(readFileSync(parent, "utf8"), "contents");
});

test("the harness runs without a cache when the parent is writable and preserves its mode", (t) => {
  const { root, uid, parent } = cacheFixture(t);
  mkdirSync(parent);
  chmodSync(parent, 0o777);
  assertCacheFallback(t, root, uid, `${parent} is writable by its group or by others`);
  assert.deepEqual(readdirSync(parent), []);
  assert.equal(lstatSync(parent).mode & 0o777, 0o777);
});

test("the harness runs without a cache when the parent belongs to a different uid", (t) => {
  const { root, uid } = cacheFixture(t);
  const parent = join(root, `recense-harness-${uid + 1}`);
  mkdirSync(parent, { mode: 0o700 });
  assertCacheFallback(t, root, uid + 1, `${parent} is owned by uid ${uid}, expected uid ${uid + 1}`);
  assert.deepEqual(readdirSync(parent), []);
});

test("the harness propagates a callback error once when running without a cache", (t) => {
  const { root, parent } = cacheFixture(t);
  writeFileSync(parent, "contents");
  t.mock.method(console, "error", () => {});
  const failure = new Error("spawn failed");
  const run = t.mock.fn(() => { throw failure; });
  assert.throws(() => withCompileCache(run, {}, { root }), (error) => error === failure);
  assert.equal(run.mock.callCount(), 1);
});

test("a later run removes killed and interrupted caches while preserving a running cache", { timeout: 60_000 }, async (t) => {
  if (runScope() === undefined) return t.skip("sweeping requires a known PID namespace");
  const { root } = cacheFixture(t);
  const script = `
    import { readFileSync, writeSync } from "node:fs";
    import { withCompileCache } from ${JSON.stringify(new URL("./harness.ts", import.meta.url).href)};
    withCompileCache((env) => {
      writeSync(1, env.NODE_COMPILE_CACHE + "\\n");
      readFileSync(0);
    }, undefined, { root: process.argv[1] });
  `;
  const runs = Array.from({ length: 3 }, () => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", script, root], {
      stdio: ["pipe", "pipe", "inherit"], timeout: 45_000, killSignal: "SIGKILL",
    });
    return { child, exited: once(child, "exit") };
  });
  const [killed, interrupted, running] = runs;
  try {
    const paths = await Promise.all(runs.map(async ({ child }) => {
      for await (const path of createInterface({ input: child.stdout })) return path;
      throw new Error("child exited before reporting its compile cache");
    }));
    assert.ok(killed && interrupted && running);
    assert(killed.child.kill("SIGKILL"));
    assert(interrupted.child.kill("SIGINT"));
    assert.deepEqual(await killed.exited, [null, "SIGKILL"]);
    assert.deepEqual(await interrupted.exited, [null, "SIGINT"]);
    const [killedCache, interruptedCache, runningCache] = paths;
    assert.ok(killedCache && interruptedCache && runningCache);
    assert(existsSync(killedCache));
    assert(existsSync(interruptedCache));
    withCompileCache(() => {
      assert(!existsSync(killedCache));
      assert(!existsSync(interruptedCache));
      assert(existsSync(runningCache));
    }, undefined, { root });
    running.child.stdin.end();
    assert.deepEqual(await running.exited, [0, null]);
    assert(!existsSync(runningCache));
  } finally {
    for (const { child } of runs) {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }
    await Promise.all(runs.map(({ exited }) => exited));
  }
});

test("the harness leaves unrelated entries and folders for its own pid alone", (t) => {
  const { root, parent } = cacheFixture(t);
  mkdirSync(parent, { mode: 0o700 });
  const scope = runScope("test-host", null);
  assert(scope);
  const otherScope = scope === "000000000000" ? "111111111111" : "000000000000";
  const names = [`${otherScope}-2147483646-abcdef`, `${scope}-2147483646-abcdefg`, "notes", `${scope}-${process.pid}-abcdef`];
  for (const name of names) mkdirSync(join(parent, name));
  withCompileCache(() => {
    for (const name of names) assert(existsSync(join(parent, name)), name);
  }, undefined, { root, scope, alive: () => assert.fail("probed an unrelated entry or the current process") });
});

test("an unknown namespace leaves earlier runs alone", (t) => {
  const { root, parent } = cacheFixture(t);
  mkdirSync(parent, { mode: 0o700 });
  const scope = runScope() ?? runScope("test-host", null);
  const earlier = join(parent, `${scope}-2147483646-abcdef`);
  mkdirSync(earlier);
  withCompileCache((env) => {
    assert(env.NODE_COMPILE_CACHE);
    assert(basename(env.NODE_COMPILE_CACHE).startsWith(`unknown-${process.pid}-`));
    assert(existsSync(earlier));
  }, undefined, { root, scope: undefined });
});

test("the run scope identifies a host and known pid namespace", () => {
  const scope = runScope("test-host", "pid:[101]");
  assert(scope);
  assert.match(scope, /^[0-9a-f]{12}$/);
  assert.equal(runScope("test-host", "pid:[101]"), scope);
  assert.notEqual(runScope("other-host", "pid:[101]"), scope);
  assert.notEqual(runScope("test-host", "pid:[102]"), scope);
  assert.equal(runScope("test-host", undefined), undefined);
  assert.match(runScope("test-host", null) ?? "", /^[0-9a-f]{12}$/);
});

test("the harness contains every test directly under scripts, bin/lib/wt and bin/lib/gemini exactly once", () => {
  const all = ["scripts", "bin/lib/wt", "bin/lib/gemini"].flatMap((dir) =>
    readdirSync(new URL(`../${dir}/`, import.meta.url), { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".test.ts")).map(({ name }) => `${dir}/${name}`));
  assert.deepEqual([...harnessFiles].sort(), all.sort());
});

test("product paths and their tooling exceptions are relative to the root", () => {
  for (const path of ["apps/web/index.html", "apps/recense/bin/app", "packages/core/src/test.ts", "docs/guide.md",
    "plugin/skills/review/SKILL.md", "test/setup.ts", "sync/manifest.json", "README.md", "CONTRIBUTING.md", "VISION.md",
    "SECURITY.md", "LICENSE", "CHANGELOG.md", "packages/core/vite.config.ts", "apps/web/src/package.json"])
    assert(isProductPath(path), path);
  for (const path of ["apps/web/package.json", "packages/core/package.json", "apps/web/tsconfig.build.json",
    "packages/core/tsconfig.json", "apps/web/vite.config.mts", "apps/web/vitest.config.ts", "package.json", "bin/box",
    "scripts/run.ts", ".claude/a.md", ".codex/a", ".github/ci.yaml", "AGENTS.md", "CLAUDE.md", "plugin/.claude-plugin/plugin.json",
    ".claude-plugin/plugin.json", ".box.conf", "unknown", "readme.md", "test-helper/config.json", "plugin/skills.md"])
    assert(!isProductPath(path), path);
});

const always = ["bin/lib/wt/hygiene.test.ts", "scripts/polling-waits.test.ts"];
const web = ["scripts/screenshots.test.ts", "scripts/check-bundle.test.ts"];
const demo = "scripts/ui-demo.test.ts";
const agentFiles = "scripts/agent-files.test.ts";
const base = "abcdef0123";
const select = (paths: string[]) => selectHarness({ RECENSE_HARNESS: "auto" }, { base, paths });

test("product changes run only checks that read those paths", () => {
  assert.deepEqual(select([]), { harness: always,
    line: `harness: 2 of ${harnessFiles.length} files (product changes only since abcdef0; RECENSE_HARNESS=all runs every file)` });
  assert.deepEqual(select(["docs/file.md", "README.md", "sync/new"]).harness, always);
  assert.deepEqual(select(["apps/recense/cli.ts"]).harness, [...always, demo, agentFiles]);
  assert.deepEqual(select(["packages/core/file.ts"]).harness, [...always, demo, "scripts/screenshots.test.ts", agentFiles]);
  assert.deepEqual(select(["packages/contract/src/file.ts"]).harness, [...always, demo, "scripts/screenshots.test.ts", agentFiles]);
  assert.deepEqual(select(["apps/recense/src/state/paths.ts"]).harness, [...always, demo, "scripts/screenshots.test.ts", agentFiles]);
  assert.deepEqual(select(["apps/web/src/view.tsx"]).harness, [...always, ...web, agentFiles]);
  assert.deepEqual(select(["packages/core/file.ts", "apps/web/src/fonts/file"]).harness,
    [...always, demo, ...web, "scripts/check-public.test.ts", agentFiles]);
});

test("tooling and failed git lookups select every file with a reason", () => {
  assert.deepEqual(select(["README.md", "apps/web/tsconfig.json"]),
    { harness: "all", line: "harness: all files (tooling changes)" });
  const failed = changedPaths(undefined, () => { throw new Error("no work tree"); });
  assert.deepEqual(selectHarness({ RECENSE_HARNESS: "auto" }, failed), { harness: "all", line: "harness: all files (no work tree)" });
  const noRefs = changedPaths(undefined, () => "");
  assert.match(selectHarness({ RECENSE_HARNESS: "auto" }, noRefs).line, /all files \(no origin\/main or main ref\)/);
});

test("CI takes precedence over selection, all is explicit, and lists accept only harness paths", () => {
  for (const setting of ["absent.ts", "auto", "all", always.join(",")])
    assert.deepEqual(selectHarness({ CI: "1", RECENSE_HARNESS: setting }), { harness: "all", line: "harness: all files (CI)" });
  assert.equal(selectHarness({}).harness, "all");
  assert.equal(selectHarness({ RECENSE_HARNESS: "all" }).harness, "all");
  assert.deepEqual(selectHarness({ RECENSE_HARNESS: "auto" }, { base, paths: [] }), select([]));
  const files = ["scripts/box.test.ts", demo];
  assert.deepEqual(selectHarness({ RECENSE_HARNESS: files.join(",") }).harness, files);
  assert.throws(() => selectHarness({ RECENSE_HARNESS: files.concat("nope").join(",") }), /unknown harness test path: "nope"/);
  assert.throws(() => selectHarness({ RECENSE_HARNESS: "" }), /unknown harness test path: ""/);
});

test("worker sizing floors local percentages with a minimum of one, and leaves CI alone", () => {
  assert.equal(workerCount({}, 12), 3);
  assert.equal(workerCount({}, 7), 1);
  assert.equal(workerCount({}, 1), 1);
  for (const [value, expected] of [["3", 3], ["1%", 1], ["40%", 4], ["100%", 12], ["16", 16]] as const)
    assert.equal(workerCount({ RECENSE_TEST_WORKERS: value }, 12), expected);
  for (const value of ["", "0", "0%", "101%", "-1", "1.5", " 3", "3x", "1e2", "Infinity"])
    assert.throws(() => workerCount({ RECENSE_TEST_WORKERS: value }), /RECENSE_TEST_WORKERS.*positive integer.*1% to 100%/);
  assert.equal(workerCount({ CI: "", RECENSE_TEST_WORKERS: "invalid" }), undefined);
});

test("selects the newer merge base in either direction, or the sole available ref", () => {
  const origin = "refs/remotes/origin/main", local = "refs/heads/main";
  for (const present of [[origin], [local], [origin, local]]) {
    for (const ancestor of ["origin-base", "local-base"]) {
      const run = (...args: string[]) => {
        if (args[0] === "for-each-ref") return present.join("\n");
        if (args.join(" ") === `merge-base HEAD ${origin}`) return "origin-base";
        if (args.join(" ") === `merge-base HEAD ${local}`) return "local-base";
        assert.deepEqual(args, ["merge-base", "origin-base", "local-base"]);
        return ancestor;
      };
      const expected = present.length === 1 ? (present[0] === origin ? "origin-base" : "local-base")
        : ancestor === "origin-base" ? "local-base" : "origin-base";
      assert.equal(mergeBase(undefined, run), expected);
    }
  }
});

test("an explicit base bypasses main refs and includes staged, unstaged and untracked paths verbatim", () => {
  const responses = [
    { args: ["rev-parse", "--verify", "--end-of-options", "topic~1^{commit}"], output: "commit\n" },
    { args: ["merge-base", "HEAD", "commit"], output: base + "\n" },
    { args: ["diff", "--name-only", "--no-renames", "-z", base, "--"], output: "docs/old path\0apps/web/new\0" },
    { args: ["ls-files", "--others", "--exclude-standard", "-z"], output: "docs/line\nbreak\0" },
  ];
  const change = changedPaths("topic~1", (...args) => {
    const response = responses.shift();
    assert(response);
    assert.deepEqual(args, response.args);
    return response.output;
  });
  assert.deepEqual(change, { base, paths: ["docs/old path", "apps/web/new", "docs/line\nbreak"] });
  assert.equal(responses.length, 0);
});
