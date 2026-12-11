import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { constants } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  changedPaths, harnessFiles, isProductPath, mergeBase, selectHarness, spawnHarness, withCompileCache, workerCount,
} from "./harness.ts";

test("the harness replaces the parent compile cache for the run and removes it afterwards", async () => {
  const parent = { PATH: "test-path", NODE_COMPILE_CACHE: "parent-cache" };
  const cache = await withCompileCache((env) => {
    assert.equal(env.PATH, parent.PATH);
    const dir = env.NODE_COMPILE_CACHE;
    assert(dir);
    assert.notEqual(dir, parent.NODE_COMPILE_CACHE);
    assert(statSync(dir).isDirectory());
    writeFileSync(join(dir, "compiled"), "test");
    return dir;
  }, parent);
  assert(!existsSync(cache));
});

test("the harness removes the compile cache and propagates the callback error", async () => {
  const failure = new Error("spawn failed");
  let cache = "";
  await assert.rejects(withCompileCache((env) => {
    assert(env.NODE_COMPILE_CACHE);
    cache = env.NODE_COMPILE_CACHE;
    assert(statSync(cache).isDirectory());
    throw failure;
  }), (error) => error === failure);
  assert(!existsSync(cache));
});

test("the compile cache lasts until the callback resolves or rejects", async () => {
  const failure = new Error("child failed");
  for (const fails of [false, true]) {
    let cache = "";
    const result = withCompileCache(async (env) => {
      assert(env.NODE_COMPILE_CACHE);
      cache = env.NODE_COMPILE_CACHE;
      await Promise.resolve();
      assert(statSync(cache).isDirectory());
      if (fails) throw failure;
    });
    if (fails) await assert.rejects(result, (error) => error === failure);
    else await result;
    assert(!existsSync(cache));
  }
});

test("the harness forwards SIGTERM to its child and removes its signal listeners", async (t) => {
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  const listeners = () => signals.map((signal) => process.listeners(signal));
  const before = listeners();
  const { child, exited } = spawnHarness(["-e", "setTimeout(() => {}, 600000)"], {});
  try {
    await once(child, "spawn");
    const delivered = once(process, "SIGTERM", { signal: t.signal });
    process.kill(process.pid, "SIGTERM");
    await delivered;
    assert(child.killed, "the harness must forward SIGTERM");
    assert.equal(await exited, 128 + constants.signals.SIGTERM);
    assert.deepEqual(listeners(), before);
  } finally {
    child.kill("SIGKILL");
    await exited;
  }
});

test("the harness contains every test directly under scripts and bin/lib/wt exactly once", () => {
  const all = ["scripts", "bin/lib/wt"].flatMap((dir) =>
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
const base = "abcdef0123";
const select = (paths: string[]) => selectHarness({ RECENSE_HARNESS: "auto" }, { base, paths });

test("product changes run only checks that read those paths", () => {
  assert.deepEqual(select([]), { harness: always,
    line: `harness: 2 of ${harnessFiles.length} files (product changes only since abcdef0; RECENSE_HARNESS=all runs every file)` });
  assert.deepEqual(select(["docs/file.md", "README.md", "sync/new"]).harness, always);
  assert.deepEqual(select(["apps/recense/cli.ts"]).harness, [...always, demo]);
  assert.deepEqual(select(["packages/core/file.ts"]).harness, [...always, demo]);
  assert.deepEqual(select(["apps/recense/src/state/paths.ts"]).harness, [...always, demo, "scripts/screenshots.test.ts"]);
  assert.deepEqual(select(["apps/web/src/view.tsx"]).harness, [...always, ...web]);
  assert.deepEqual(select(["packages/core/file.ts", "apps/web/src/fonts/file"]).harness,
    [...always, demo, ...web, "scripts/check-public.test.ts"]);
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
