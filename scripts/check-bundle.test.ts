import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { type Budgets, checkBundles, mainBudgets, measureBundles, suggestedCeiling } from "./check-bundle.ts";

test("static closure deduplicates shared chunks and excludes dynamic imports and CSS", (t) => {
  const dist = mkdtempSync(join(tmpdir(), "recense-bundle-test-"));
  t.after(() => rmSync(dist, { recursive: true, force: true }));
  const files = {
    "entry.js": "export const entry = 1;",
    "app.js": "export const app = 2;",
    "shared.js": "export const shared = 3;",
  };
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dist, name), content);
  const expected = Object.values(files).reduce((sum, file) => sum + gzipSync(file, { level: 9 }).length, 0);
  const manifest = {
    entry: { file: "entry.js", imports: ["shared", "css"], dynamicImports: ["absent"] },
    app: { file: "app.js", imports: ["shared"] },
    shared: { file: "shared.js", imports: ["entry"] },
    css: { file: "style.css" },
  };
  const sizes = measureBundles(dist, manifest, { inbox: { roots: ["entry", "app"], gzipBytes: expected } });
  assert.ok(sizes[0]);
  assert.equal(sizes[0].gzipBytes, expected);
  assert.match(checkBundles(sizes, { inbox: expected }), new RegExp(`inbox ${expected}/${expected}`));
  const over = measureBundles(dist, manifest, { inbox: { roots: ["entry", "app"], gzipBytes: expected - 1 } });
  assert.throws(
    () => checkBundles(over, { inbox: expected - 1 }),
    new RegExp(`inbox: ${expected} gzip bytes exceeds budget ${expected - 1}`),
  );
  assert.throws(
    () => measureBundles(dist, manifest, { review: { roots: ["missing"], gzipBytes: 1000 } }),
    /review: missing manifest root or import missing/,
  );
});

test("worker assets of imported chunks count once and their growth fails the route budget", (t) => {
  const dist = mkdtempSync(join(tmpdir(), "recense-worker-budget-test-"));
  t.after(() => rmSync(dist, { recursive: true, force: true }));
  const files = { "entry.js": "export {};", "diff.js": "export const diff = 1;", "worker.js": "postMessage(1);", "parse.worker.js": "postMessage(2);" };
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dist, name), content);
  const manifest = {
    entry: { file: "entry.js", imports: ["diff"] },
    diff: { file: "diff.js", assets: ["worker.js", "parse.worker.js", "worker.js", "unused.png"] },
  };
  const expected = Object.values(files).reduce((sum, content) => sum + gzipSync(content, { level: 9 }).length, 0);
  const budgets = { review: { roots: ["entry"], gzipBytes: expected } };
  const sizes = measureBundles(dist, manifest, budgets);
  assert.ok(sizes[0]);
  assert.deepEqual(sizes[0].files, Object.keys(files).sort());
  assert.equal(sizes[0].gzipBytes, expected);
  assert.doesNotThrow(() => checkBundles(sizes, { review: expected }));
  writeFileSync(join(dist, "worker.js"), Array.from({ length: 1000 }, (_, i) => `postMessage("synthetic-${i}");`).join("\n"));
  const grown = measureBundles(dist, manifest, budgets);
  assert.ok(grown[0]);
  assert(grown[0].gzipBytes > expected);
  assert.throws(
    () => checkBundles(grown, { review: expected }),
    new RegExp(`review: ${grown[0].gzipBytes} gzip bytes exceeds budget ${expected}`),
  );
});

test("index roots count classic scripts, deduplicate files and exclude module and non-script types", (t) => {
  const dist = mkdtempSync(join(tmpdir(), "recense-classic-budget-test-"));
  t.after(() => rmSync(dist, { recursive: true, force: true }));
  const entry = "export const entry = 1;", boot = "window.syntheticTheme = 1;";
  writeFileSync(join(dist, "entry.js"), entry);
  writeFileSync(join(dist, "theme-boot.js"), boot);
  writeFileSync(join(dist, "index.html"), `<!doctype html>
    <script src="/theme-boot.js"></script>
    <script defer src='/theme-boot.js?version=1'></script>
    <SCRIPT SRC=/theme-boot.js TYPE="text/javascript"></SCRIPT>
    <script src="/entry.js"></script>
    <script type="module" src="/module-only.js"></script>
    <script type="application/json" src="/data.json"></script>`);
  const manifest = { "index.html": { file: "entry.js" }, entry: { file: "entry.js" } };
  const sizes = measureBundles(dist, manifest, {
    inbox: { roots: ["index.html"], gzipBytes: 1000 },
    entry: { roots: ["entry"], gzipBytes: 1000 },
  });
  assert.ok(sizes[0] && sizes[1]);
  assert.deepEqual(sizes[0].files, ["entry.js", "theme-boot.js"]);
  assert.equal(sizes[0].gzipBytes, gzipSync(entry, { level: 9 }).length + gzipSync(boot, { level: 9 }).length);
  assert.deepEqual(sizes[1].files, ["entry.js"]);
});

test("commented-out scripts neither count nor require their files to exist", (t) => {
  const dist = mkdtempSync(join(tmpdir(), "recense-comment-budget-test-"));
  t.after(() => rmSync(dist, { recursive: true, force: true }));
  const entry = "export {};", boot = "window.syntheticTheme = 1;";
  writeFileSync(join(dist, "entry.js"), entry);
  writeFileSync(join(dist, "theme-boot.js"), boot);
  writeFileSync(join(dist, "index.html"), `<!doctype html>
    <!-- <script src="/missing.js"></script> -->
    <script src="/theme-boot.js"></script>
    <!--
      <script src="/also-missing.js"></script>
      <script src="/theme-boot.js"></script>
    -->`);
  const [size] = measureBundles(dist, { "index.html": { file: "entry.js" } }, {
    inbox: { roots: ["index.html"], gzipBytes: 1000 },
  });
  assert.ok(size);
  assert.deepEqual(size.files, ["entry.js", "theme-boot.js"]);
  assert.equal(size.gzipBytes, gzipSync(entry, { level: 9 }).length + gzipSync(boot, { level: 9 }).length);
});

test("all classic JavaScript MIME types count, ignoring case and parameters", (t) => {
  const dist = mkdtempSync(join(tmpdir(), "recense-script-types-test-"));
  t.after(() => rmSync(dist, { recursive: true, force: true }));
  const types = [
    "", "  ", "application/ecmascript", "application/javascript", "application/x-ecmascript",
    "application/x-javascript", "text/ecmascript", "text/javascript", "text/javascript1.0",
    "text/javascript1.1", "text/javascript1.2", "text/javascript1.3", "text/javascript1.4",
    "text/javascript1.5", "text/jscript", "text/livescript", "text/x-ecmascript", "text/x-javascript",
    "TEXT/JavaScript; charset=utf-8", " Application/X-JavaScript ; charset=utf-8 ",
  ];
  const excluded = ["module", "application/json", "importmap", "unknown", "text/javascript1.6"];
  const files = { "entry.js": "export {};", ...Object.fromEntries(types.map((_, index) =>
    [`classic-${index}.js`, `window.syntheticType = ${index};`])) };
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dist, name), content);
  writeFileSync(join(dist, "index.html"), [
    ...types.map((type, index) => `<script type="${type}" src="/classic-${index}.js"></script>`),
    ...excluded.map((type, index) => `<script type="${type}" src="/missing-${index}.js"></script>`),
  ].join("\n"));
  const [size] = measureBundles(dist, { "index.html": { file: "entry.js" } }, {
    inbox: { roots: ["index.html"], gzipBytes: 10000 },
  });
  assert.ok(size);
  assert.deepEqual(size.files, Object.keys(files).sort());
  assert.equal(size.gzipBytes, Object.values(files).reduce((sum, file) => sum + gzipSync(file, { level: 9 }).length, 0));
});

test("classic script paths cannot leave the build through traversal or symlinks", (t) => {
  const root = mkdtempSync(join(tmpdir(), "recense-classic-path-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dist = join(root, "dist");
  mkdirSync(dist);
  writeFileSync(join(dist, "entry.js"), "export {};");
  writeFileSync(join(root, "outside.js"), "window.synthetic = 1;");
  symlinkSync(join(root, "outside.js"), join(dist, "escape.js"));
  for (const src of ["/../outside.js", "/%2e%2e%2foutside.js", "/escape.js"]) {
    writeFileSync(join(dist, "index.html"), `<script src="${src}"></script>`);
    assert.throws(() => measureBundles(dist, { "index.html": { file: "entry.js" } }, {
      entry: { roots: ["index.html"], gzipBytes: 1000 },
    }), /entry: script path outside build folder/);
  }
});

test("empty roots and negative or fractional budgets are invalid", (t) => {
  const dist = mkdtempSync(join(tmpdir(), "recense-invalid-budget-test-"));
  t.after(() => rmSync(dist, { recursive: true, force: true }));
  for (const budget of [
    { roots: [], gzipBytes: 100 }, { roots: ["entry"], gzipBytes: -1 },
    { roots: ["entry"], gzipBytes: 1.5 },
  ]) assert.throws(() => measureBundles(dist, {}, { entry: budget }), /entry: invalid bundle budget/);
});

test("committed budget roots name existing web source files", () => {
  const web = fileURLToPath(new URL("../apps/web", import.meta.url));
  const budgets: Budgets = JSON.parse(readFileSync(join(web, "bundle-budget.json"), "utf8"));
  for (const { roots } of Object.values(budgets)) {
    assert(roots.length > 0);
    for (const root of roots) {
      assert(root === "index.html" || root.startsWith("src/"), root);
      assert(!root.split("/").includes(".."), root);
      assert(statSync(join(web, root)).isFile(), root);
    }
  }
});

test("suggested ceiling adds ten percent and rounds up to a multiple of 1,000 bytes", () => {
  assert.equal(suggestedCeiling(341172), 376000);
  assert.equal(suggestedCeiling(10000), 11000);
  assert.equal(suggestedCeiling(10001), 12000);
  assert.equal(suggestedCeiling(0), 0);
});

test("a raised ceiling must reach the suggestion and may exceed it", () => {
  const size = { route: "review", gzipBytes: 10001, budget: 11999, files: [] };
  const main = { review: 10000 };
  assert.throws(() => checkBundles([size], main), {
    message: "review: ceiling 11999 is raised from 10000 but must be at least 12000 (10001 gzip bytes plus ten percent, rounded up to a multiple of 1,000)",
  });
  for (const budget of [12000, 12001])
    assert.doesNotThrow(() => checkBundles([{ ...size, budget }], main));
});

test("unchanged and lowered ceilings can have little headroom", () => {
  const sizes = [
    { route: "entry", gzipBytes: 10000, budget: 10001, files: [] },
    { route: "inbox", gzipBytes: 10000, budget: 10001, files: [] },
  ];
  assert.doesNotThrow(() => checkBundles(sizes, { entry: 10001, inbox: 11000 }));
});

test("a new route must reach the suggested ceiling", () => {
  const size = { route: "inbox", gzipBytes: 10000, budget: 10999, files: [] };
  assert.throws(() => checkBundles([size], {}), {
    message: "inbox: new ceiling 10999 must be at least 11000 (10000 gzip bytes plus ten percent, rounded up to a multiple of 1,000)",
  });
  assert.doesNotThrow(() => checkBundles([{ ...size, budget: 11000 }], {}));
});

test("errors have one line per failing route and exceeding a raised ceiling takes precedence", () => {
  const sizes = [
    { route: "review", gzipBytes: 10001, budget: 10000, files: [] },
    { route: "entry", gzipBytes: 2000, budget: 2000, files: [] },
  ];
  assert.throws(() => checkBundles(sizes, { review: 9000 }), {
    message: [
      "review: 10001 gzip bytes exceeds budget 10000; set it to at least 12000",
      "entry: new ceiling 2000 must be at least 3000 (2000 gzip bytes plus ten percent, rounded up to a multiple of 1,000)",
    ].join("\n"),
  });
});

function gitRepo(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "recense-bundle-repo-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = {
    PATH: process.env.PATH,
    HOME: root,
    LC_ALL: "C",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  // Isolate git configuration for mainBudgets and the fixture commands.
  t.mock.property(process, "env", { ...env, NODE_TEST_CONTEXT: process.env.NODE_TEST_CONTEXT });
  function git(...args: string[]) {
    return execFileSync("git", [
      "-C", root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args,
    ], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  }
  function commitBudget(json: string) {
    mkdirSync(join(root, "apps/web"), { recursive: true });
    writeFileSync(join(root, "apps/web/bundle-budget.json"), json);
    git("add", "apps/web/bundle-budget.json");
    git("commit", "-m", "set ceilings");
  }
  git("init", "-b", "main");
  return { root, git, commitBudget };
}

test("mainBudgets reads ceilings at the branch point when main and the branch both advance", (t) => {
  const { root, git, commitBudget } = gitRepo(t);
  commitBudget('{"entry":{"gzipBytes":1000}}');
  git("branch", "feature");
  commitBudget('{"entry":{"gzipBytes":2000}}');
  git("switch", "feature");
  commitBudget('{"entry":{"gzipBytes":3000}}');
  assert.deepEqual(mainBudgets(root), { entry: 1000 });
});

test("mainBudgets prefers origin/main over local main", (t) => {
  const { root, git, commitBudget } = gitRepo(t);
  commitBudget('{"entry":{"gzipBytes":1000}}');
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  commitBudget('{"entry":{"gzipBytes":2000}}');
  git("switch", "-c", "feature");
  commitBudget('{"entry":{"gzipBytes":3000}}');
  assert.deepEqual(mainBudgets(root), { entry: 1000 });
});

test("mainBudgets reads the raised ceiling committed at the tip of main", (t) => {
  const { root, git, commitBudget } = gitRepo(t);
  commitBudget('{"entry":{"gzipBytes":1000}}');
  commitBudget('{"entry":{"gzipBytes":2000}}');
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  writeFileSync(join(root, "apps/web/bundle-budget.json"), '{"entry":{"gzipBytes":3000}}');
  assert.deepEqual(mainBudgets(root), { entry: 2000 });
});

test("mainBudgets reads main's ceilings when its tip is the root commit", (t) => {
  const { root, commitBudget } = gitRepo(t);
  commitBudget('{"entry":{"gzipBytes":1000}}');
  assert.deepEqual(mainBudgets(root), { entry: 1000 });
});

test("mainBudgets uses the local main branch when a tag is also named main", (t) => {
  const { root, git, commitBudget } = gitRepo(t);
  commitBudget('{"entry":{"gzipBytes":1000}}');
  git("switch", "-c", "feature");
  commitBudget('{"entry":{"gzipBytes":2000}}');
  git("tag", "main");
  commitBudget('{"entry":{"gzipBytes":3000}}');
  assert.deepEqual(mainBudgets(root), { entry: 1000 });
});

test("mainBudgets falls back to local main when only a tag matches the full origin/main ref", (t) => {
  const { root, git, commitBudget } = gitRepo(t);
  commitBudget('{"entry":{"gzipBytes":1000}}');
  git("tag", "refs/remotes/origin/main");
  commitBudget('{"entry":{"gzipBytes":2000}}');
  git("switch", "-c", "feature");
  commitBudget('{"entry":{"gzipBytes":3000}}');
  assert.deepEqual(mainBudgets(root), { entry: 2000 });
});

for (const [description, contents] of [
  ["is empty", ""],
  ["contains garbage", "garbage\n"],
  ["contains a short hex string", "abcd\n"],
  ["is a dangling symref", "ref: refs/remotes/origin/missing\n"],
  ["points to a missing object", `${"1".repeat(40)}\n`],
] as const) {
  test(`mainBudgets reports an origin/main ref that ${description}`, (t) => {
    const { root, commitBudget } = gitRepo(t);
    commitBudget('{"entry":{"gzipBytes":1000}}');
    const origin = join(root, ".git/refs/remotes/origin");
    mkdirSync(origin, { recursive: true });
    writeFileSync(join(origin, "main"), contents);
    assert.throws(() => mainBudgets(root), { message: /^cannot resolve origin\/main: git .+/ });
  });
}

test("mainBudgets reads the supplied repository despite an inherited GIT_DIR", (t) => {
  const { root, git, commitBudget } = gitRepo(t);
  commitBudget('{"entry":{"gzipBytes":1000}}');
  const other = join(root, "other.git");
  git("clone", "--bare", ".", other);
  commitBudget('{"entry":{"gzipBytes":2000}}');
  process.env.GIT_DIR = other;
  assert.deepEqual(mainBudgets(root), { entry: 2000 });
});

test("mainBudgets reads the merge base's ceilings with inherited pathspec settings", (t) => {
  const { root, git, commitBudget } = gitRepo(t);
  commitBudget('{"entry":{"gzipBytes":1000}}');
  git("switch", "-c", "feature");
  commitBudget('{"entry":{"gzipBytes":2000}}');
  process.env.GIT_GLOB_PATHSPECS = "1";
  process.env.GIT_ICASE_PATHSPECS = "1";
  assert.deepEqual(mainBudgets(root), { entry: 1000 });
});

for (const source of [".git/info/grafts", "GIT_GRAFT_FILE"]) {
  test(`mainBudgets ignores a parent graft from ${source}`, (t) => {
    const { root, git, commitBudget } = gitRepo(t);
    commitBudget('{"entry":{"gzipBytes":1000}}');
    const older = git("rev-parse", "HEAD");
    commitBudget('{"entry":{"gzipBytes":2000}}');
    git("switch", "-c", "feature");
    commitBudget('{"entry":{"gzipBytes":3000}}');
    const grafts = join(root, source === "GIT_GRAFT_FILE" ? "grafts" : source);
    mkdirSync(join(root, ".git/info"), { recursive: true });
    writeFileSync(grafts, `${git("rev-parse", "HEAD")} ${older}\n`);
    if (source === "GIT_GRAFT_FILE") process.env.GIT_GRAFT_FILE = grafts;
    assert.deepEqual(mainBudgets(root), { entry: 2000 });
  });
}

test("mainBudgets ignores an inherited GIT_SHALLOW_FILE when finding the merge base", (t) => {
  const { root, git, commitBudget } = gitRepo(t);
  commitBudget('{"entry":{"gzipBytes":1000}}');
  const base = git("rev-parse", "HEAD");
  git("switch", "-c", "feature");
  commitBudget('{"entry":{"gzipBytes":2000}}');
  const shallow = join(root, "shallow");
  // Listing HEAD too would sever the branch's link to its merge base.
  writeFileSync(shallow, `${base}\n${git("rev-parse", "HEAD")}\n`);
  process.env.GIT_SHALLOW_FILE = shallow;
  assert.deepEqual(mainBudgets(root), { entry: 1000 });
});

test("mainBudgets returns no ceilings when the merge base predates the budget file", (t) => {
  const { root, git, commitBudget } = gitRepo(t);
  git("commit", "--allow-empty", "-m", "start");
  git("switch", "-c", "feature");
  commitBudget('{"entry":{"gzipBytes":1000}}');
  assert.deepEqual(mainBudgets(root), {});
});

test("mainBudgets names the merge base when its budget blob is unreadable", (t) => {
  const { root, git, commitBudget } = gitRepo(t);
  commitBudget('{"entry":{"gzipBytes":1000}}');
  const base = git("rev-parse", "HEAD");
  git("switch", "-c", "feature");
  commitBudget('{"entry":{"gzipBytes":2000}}');
  const blob = git("rev-parse", `${base}:apps/web/bundle-budget.json`);
  rmSync(join(root, ".git/objects", blob.slice(0, 2), blob.slice(2)));
  assert.throws(() => mainBudgets(root), {
    message: new RegExp(`^cannot read main's bundle-budget\\.json at ${base.slice(0, 7)}: git cat-file failed: .+`),
  });
});

test("mainBudgets reports a missing main ref", (t) => {
  const { root, git } = gitRepo(t);
  git("switch", "-c", "feature");
  git("commit", "--allow-empty", "-m", "start");
  assert.throws(() => mainBudgets(root), { message: "cannot find origin/main or main to compare ceilings with" });
});

test("mainBudgets reports unrelated histories", (t) => {
  const { root, git } = gitRepo(t);
  git("commit", "--allow-empty", "-m", "main root");
  git("switch", "--orphan", "feature");
  git("commit", "--allow-empty", "-m", "feature root");
  assert.throws(() => mainBudgets(root), { message: "cannot find the merge base of HEAD and main" });
});

test("mainBudgets names the merge base for malformed JSON or a non-object root", (t) => {
  const { root, git, commitBudget } = gitRepo(t);
  for (const json of ["{", "[]", "null", "42"]) {
    commitBudget(json);
    const base = git("rev-parse", "HEAD").slice(0, 7);
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    commitBudget("{}");
    assert.throws(() => mainBudgets(root), { message: `main's bundle-budget.json at ${base} is not valid JSON` });
  }
});

test("mainBudgets keeps only safe non-negative integer ceilings", (t) => {
  const { root, commitBudget } = gitRepo(t);
  commitBudget(JSON.stringify({
    entry: { gzipBytes: 0 }, review: { gzipBytes: 2000 }, missing: {}, empty: null,
    negative: { gzipBytes: -1 }, fractional: { gzipBytes: 1.5 }, string: { gzipBytes: "2" },
    unsafe: { gzipBytes: Number.MAX_SAFE_INTEGER + 1 },
  }));
  assert.deepEqual(mainBudgets(root), { entry: 0, review: 2000 });
});
