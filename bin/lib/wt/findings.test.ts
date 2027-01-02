import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs, {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { pathToFileURL } from "node:url";
import {
  addFinding,
  approveFindings,
  claimFindings,
  type FindingInput,
  findingsDir,
  listFindings,
  postponeFindings,
  readBundleFindings,
  releaseFindings,
  releaseOrphanedClaim,
  repeatFinding,
  resolveFindings,
  resolveMergedFindings,
  showFinding,
} from "./findings.ts";
import { stateDir, withRegistry, withStateLock } from "./registry.ts";
import { type Repo, resolveRepo } from "./repo.ts";
import { setup } from "./setup.ts";
import {
  commitFile,
  deadPid,
  type Fixture,
  gitIn,
  makeFixture,
  makeTestEnv,
  runWt,
  type TestEnv,
} from "./test-support.ts";
import { WtError } from "./validate.ts";
import { cleanup } from "./worktree.ts";

let env: TestEnv;
let fx: Fixture;
let repo: Repo;

beforeEach(() => {
  env = makeTestEnv({ ports: false });
  fx = makeFixture(env, { withBin: true });
  repo = resolveRepo(fx.main);
});
afterEach(() => env.cleanup());

function input(overrides: Partial<FindingInput> = {}): FindingInput {
  return {
    title: "Handle the empty selection",
    detail: "An empty selection must keep the current document.\n\tAdd a regression case.",
    path: "README.md",
    line: 1,
    kind: "bug",
    severity: "medium",
    size: "small",
    source: { kind: "review", branch: "recense-fixture", round: "1" },
    ...overrides,
  };
}

function cli(...args: string[]) {
  return runWt(join(fx.main, "bin", "findings"), args, { cwd: fx.main });
}

function inputFile(value: unknown = input()): string {
  const file = join(env.root, "finding.json");
  writeFileSync(file, JSON.stringify(value));
  return file;
}

function stored(id: string): string {
  return join(findingsDir(repo), `${id}.json`);
}

function storedRecords() {
  const dir = findingsDir(repo);
  return Object.fromEntries(readdirSync(dir).map((name) => [name, readFileSync(join(dir, name))]));
}

function fails(code: number) {
  return (error: unknown) => error instanceof WtError && error.code === code;
}

function target() {
  return { branch: "recense-fix-selection", worktree: fx.main };
}

test("add prints its id and stores a private, open version 1 record", async () => {
  const result = await cli("add", "--file", inputFile());
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /^f-[0-9a-f]{12}\n$/);
  const id = result.stdout.trim();
  assert.deepEqual(readdirSync(findingsDir(repo)), [`${id}.json`]);
  assert.equal(statSync(stateDir(repo)).mode & 0o777, 0o700);
  assert.equal(statSync(findingsDir(repo)).mode & 0o777, 0o700);
  assert.equal(statSync(stored(id)).mode & 0o777, 0o600);
  const record = JSON.parse(readFileSync(stored(id), "utf8"));
  const anchor = createHash("sha256").update("fixture").digest("hex");
  const fingerprint = createHash("sha256").update(["README.md", "bug", "", anchor].join("\n")).digest("hex");
  assert.equal(id, `f-${fingerprint.slice(0, 12)}`);
  assert.deepEqual(record, {
    ...input(),
    version: 1,
    id,
    fingerprint,
    anchor,
    commit: gitIn(fx.main, "rev-parse", "HEAD"),
    state: "open",
    createdAt: record.createdAt,
  });
  assert.equal(new Date(record.createdAt).toISOString(), record.createdAt);
  const shown = await cli("show", id);
  assert.equal(shown.code, 0, shown.stderr);
  assert.deepEqual(JSON.parse(shown.stdout), { ...record, orphaned: false, seen: 1 });
});

test("add refuses unknown keys and overlong fields with exit 2", async () => {
  for (const value of [
    { ...input(), extra: true },
    input({ title: "a".repeat(121) }),
    input({ detail: "a".repeat(4001) }),
  ]) {
    const result = await cli("add", "--file", inputFile(value));
    assert.equal(result.code, 2, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(existsSync(stateDir(repo)), false);
  }
});

test("input validation rejects missing, malformed and wrongly typed fields without writing", () => {
  const missing = { ...input() } as Record<string, unknown>;
  delete missing.detail;
  for (const value of [
    null,
    [],
    missing,
    { ...input(), title: 1 },
    { ...input(), line: "1" },
    input({ title: "two\nlines" }),
    input({ title: "hidden\u200btext" }),
    input({ detail: "control\u0007" }),
    input({ detail: "hidden\u200btext" }),
    input({ path: "../file" }),
    input({ path: "/file" }),
    input({ path: "a//b" }),
    input({ path: "a/./b" }),
    input({ path: "a\\b" }),
    input({ path: "a\nb" }),
    input({ path: "a".repeat(301) }),
    input({ line: 0 }),
    input({ line: 1.5 }),
    input({ line: Number.MAX_SAFE_INTEGER + 1 }),
    input({ rule: "Bad rule" }),
    { ...input(), kind: "unknown" },
    { ...input(), severity: "urgent" },
    { ...input(), size: "tiny" },
    { ...input(), source: { kind: "review", branch: "main", round: "1" } },
    { ...input(), source: { kind: "review", branch: "recense-fixture", round: "1", pass: "1" } },
    { ...input(), source: { kind: "review", branch: "recense-fixture", round: "Invalid" } },
    { ...input(), source: { kind: "unknown", branch: "recense-fixture", round: "1" } },
  ])
    assert.throws(() => addFinding(repo, value), fails(2));
  assert.equal(existsSync(stateDir(repo)), false);
  const accepted = addFinding(repo, input({ title: "😀".repeat(120) }));
  assert.equal(showFinding(repo, accepted.id).title, "😀".repeat(120));
});

test("add requires regular bounded UTF-8 JSON input and safe flags", async () => {
  const file = inputFile();
  const link = join(env.root, "input-link");
  symlinkSync(file, link);
  assert.equal((await cli("add", "--file", link)).code, 2);
  assert.equal((await cli("add", "--file", env.root)).code, 2);
  for (const content of ["{", "[]", Buffer.from([0xff]), "a".repeat(1024 * 1024 + 1)]) {
    writeFileSync(file, content);
    assert.equal((await cli("add", "--file", file)).code, 2);
  }
  for (const args of [
    ["add"],
    ["add", "--file"],
    ["list", "--json=true"],
    ["list", "--approved=true"],
    ["show"],
    ["repeat"],
    ["repeat", "f-000000000000", "f-000000000001"],
    ["repeat", "../bad"],
    ["release"],
    ["postpone"],
    ["resolve", "--stale"],
    ["show", "../bad"],
    ["list", "--path", "../bad"],
  ]) {
    assert.equal((await cli(...args)).code, 2);
  }
  const refused = ["gh", "p_", "Ab01".repeat(9)].join("");
  const result = await cli("list", `--${refused}`);
  assert.equal(result.code, 2);
  assert.equal(result.stderr.includes(refused), false);
  assert.equal(existsSync(stateDir(repo)), false);
});

test("add refuses untracked paths and lines beyond the committed blob", async () => {
  writeFileSync(join(fx.main, "untracked.md"), "untracked\n");
  const result = await cli("add", "--file", inputFile(input({ path: "untracked.md" })));
  assert.equal(result.code, 2, result.stderr);
  writeFileSync(join(fx.main, "README.md"), "worktree\nextra\nlines\n");
  assert.throws(() => addFinding(repo, input({ line: 3 })), fails(2));
  assert.equal(existsSync(findingsDir(repo)), false);
  assert.equal(addFinding(repo, input()).created, true);
});

test("a final newline ends a line and an empty blob has no lines", async () => {
  commitFile(fx.main, "empty.md", "");
  for (const value of [input({ line: 2 }), input({ path: "empty.md" })]) {
    const result = await cli("add", "--file", inputFile(value));
    assert.equal(result.code, 2, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(existsSync(findingsDir(repo)), false);
  }
  commitFile(fx.main, "two-lines.md", "a\nb");
  const result = await cli("add", "--file", inputFile(input({ path: "two-lines.md", line: 2 })));
  assert.equal(result.code, 0, result.stderr);
  assert.equal(showFinding(repo, result.stdout.trim()).anchor, createHash("sha256").update("b").digest("hex"));
});

test("add and list path filters refuse invisible and line-separator characters", async () => {
  for (const character of ["\u202e", "\u200b", "\u2028", "\u2029"]) {
    const path = `docs/${character}note.md`;
    const added = await cli("add", "--file", inputFile(input({ path })));
    const listed = await cli("list", "--path", path);
    for (const result of [added, listed]) {
      assert.equal(result.code, 2, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr.includes(path), false);
    }
    assert.equal(existsSync(stateDir(repo)), false);
  }
});

test("add anchors the captured commit even when HEAD moves after rev-parse", () => {
  const original = gitIn(fx.main, "rev-parse", "HEAD");
  const later = commitFile(fx.main, "README.md", "replacement\n");
  gitIn(fx.main, "update-ref", "HEAD", original);
  const git = join(env.fakeBin, "git");
  const realGit = realpathSync(git);
  rmSync(git);
  writeFileSync(
    git,
    `#!${process.execPath}
const { spawnSync } = require("node:child_process");
const args = process.argv.slice(2);
const capturing = args.at(-2) === "rev-parse" && args.at(-1) === "HEAD";
const result = spawnSync(${JSON.stringify(realGit)}, args, {
  stdio: capturing ? ["inherit", "pipe", "inherit"] : "inherit",
});
if (capturing && result.status === 0) {
  const moved = spawnSync(${JSON.stringify(realGit)}, ["update-ref", "HEAD", ${JSON.stringify(later)}], {
    stdio: "inherit",
  });
  if (moved.status !== 0) process.exit(1);
  process.stdout.write(result.stdout);
}
process.exitCode = result.status ?? 1;
`,
    { mode: 0o755 },
  );
  const result = addFinding(repo, input());
  const finding = showFinding(repo, result.id);
  assert.equal(finding.commit, original);
  assert.equal(finding.anchor, createHash("sha256").update("fixture").digest("hex"));
  assert.equal(gitIn(fx.main, "rev-parse", "HEAD"), later);
});

test("only regular tracked UTF-8 blobs are accepted, with literal paths", () => {
  commitFile(fx.main, "docs/note[1].md", "first\nsecond");
  assert.equal(addFinding(repo, input({ path: "docs/note[1].md", line: 2 })).created, true);
  assert.throws(() => addFinding(repo, input({ path: "docs" })), fails(2));
  assert.throws(() => addFinding(repo, input({ path: ":(glob)*" })), fails(2));
  symlinkSync("README.md", join(fx.main, "link.md"));
  writeFileSync(join(fx.main, "binary.bin"), Buffer.from([0xff, 0xfe]));
  gitIn(fx.main, "add", "--", "link.md", "binary.bin");
  gitIn(fx.main, "update-index", "--add", "--cacheinfo", `160000,${gitIn(fx.main, "rev-parse", "HEAD")},module`);
  gitIn(fx.main, "commit", "--quiet", "-m", "add synthetic non-regular entries");
  for (const path of ["link.md", "binary.bin", "module"])
    assert.throws(() => addFinding(repo, input({ path })), fails(2));
});

test("secret-shaped detail exits 2 with a field and rule label, never the text", async () => {
  const secret = ["gh", "p_", "Ab01".repeat(9)].join("");
  const result = await cli("add", "--file", inputFile(input({ detail: secret })));
  assert.equal(result.code, 2);
  assert.match(result.stderr, /^detail: .*secret.*\n$/);
  assert.equal(result.stderr.includes(secret), false);
  assert.equal(result.stdout, "");
  assert.equal(existsSync(stateDir(repo)), false);
  for (const field of ["title", "path", "rule"] as const) {
    assert.throws(
      () => addFinding(repo, input({ [field]: secret })),
      (error) =>
        error instanceof WtError &&
        error.code === 2 &&
        error.message.startsWith(`${field}:`) &&
        !error.message.includes(secret),
    );
  }
});

test("moving a line three lines down dedupes and leaves the original record unchanged", async () => {
  const file = inputFile();
  const first = await cli("add", "--file", file);
  assert.equal(first.code, 0, first.stderr);
  const id = first.stdout.trim();
  const before = readFileSync(stored(id));
  commitFile(fx.main, "README.md", "one\ntwo\nthree\n  fixture  \n");
  inputFile(input({ line: 4, title: "A later title" }));
  const second = await cli("add", "--file", file);
  assert.equal(second.code, 3, second.stderr);
  assert.equal(second.stdout, first.stdout);
  assert.deepEqual(readFileSync(stored(id)), before);
});

test("a different bug on a fixed bug's line needs a rule to get a new open item", async () => {
  const { id } = addFinding(repo, input());
  resolveFindings(repo, [id], { fixed: gitIn(fx.main, "rev-parse", "HEAD") });
  assert.equal(showFinding(repo, id).state, "fixed");
  const before = readFileSync(stored(id));
  const other = input({ title: "Keep keyboard focus", detail: "Switching documents loses focus." });
  const duplicate = await cli("add", "--file", inputFile(other));
  assert.deepEqual(duplicate, { code: 3, stdout: `${id}\n`, stderr: "" });
  assert.deepEqual(readFileSync(stored(id)), before);
  assert.deepEqual(readdirSync(findingsDir(repo)), [`${id}.json`]);

  const added = await cli("add", "--file", inputFile({ ...other, rule: "keyboard-focus" }));
  assert.equal(added.code, 0, added.stderr);
  const next = added.stdout.trim();
  assert.notEqual(next, id);
  assert.equal(showFinding(repo, next).state, "open");
});

test("simultaneous child-process adds leave one record and return 0 and 3", async () => {
  const file = inputFile();
  const results = await Promise.all([cli("add", "--file", file), cli("add", "--file", file)]);
  assert.deepEqual(results.map((result) => result.code).sort(), [0, 3]);
  assert.equal(results[0]?.stdout, results[1]?.stdout);
  assert.deepEqual(readdirSync(findingsDir(repo)), [`${results[0]?.stdout.trim()}.json`]);
});

test("a linked worktree uses its own HEAD and the shared finding store", () => {
  const worktree = join(env.root, "linked");
  gitIn(fx.main, "worktree", "add", "--quiet", "-b", "recense-linked", worktree);
  const commit = commitFile(worktree, "linked.md", "linked content\n");
  const linkedRepo = resolveRepo(worktree);
  const result = addFinding(linkedRepo, input({ path: "linked.md" }));
  assert.equal(showFinding(repo, result.id).commit, commit);
  assert.equal(findingsDir(linkedRepo), findingsDir(repo));
  assert.throws(() => addFinding(repo, input({ path: "linked.md" })), fails(2));
});

test("show and list still read an original version 1 record without rewriting it", async () => {
  const original = `{
    "title": "Keep the first row visible",
    "detail": "The top row moves when a second row arrives.",
    "path": "README.md",
    "line": 1,
    "kind": "bug",
    "severity": "medium",
    "size": "small",
    "source": { "kind": "review", "branch": "row-order", "round": "1" },
    "version": 1,
    "id": "f-8f4634859494",
    "fingerprint": "8f4634859494c9217dcb7c58761fb495325f72f490dedd1bac26c5e604fa09e4",
    "commit": "0123456789012345678901234567890123456789",
    "anchor": "f16d05ec6b29248d2c61adb1e9263f78e4f7bace1b955014a2d17872cfe4064d",
    "state": "open",
    "createdAt": "2026-03-04T05:06:07.000Z"
  }`;
  const record = JSON.parse(original);
  mkdirSync(findingsDir(repo), { recursive: true });
  writeFileSync(stored(record.id), original);
  const expected = { ...record, orphaned: false, seen: 1 };
  assert.deepEqual(JSON.parse((await cli("show", record.id)).stdout), expected);
  assert.deepEqual(JSON.parse((await cli("list", "--json")).stdout), [expected]);
  assert.deepEqual(addFinding(repo, input()), { id: record.id, created: false });
  assert.equal(readFileSync(stored(record.id), "utf8"), original);
});

function note(kind: "follow-up" | "retro"): FindingInput {
  return {
    title: "Check the empty view on a narrow screen",
    detail: "Try a longer label with the sidebar expanded.",
    kind,
    severity: "low",
    size: "small",
    source: { kind: "review", branch: "layout-check", round: "2" },
  };
}

test("notes with no place omit path, line and anchor and never match a path filter", async () => {
  for (const kind of ["follow-up", "retro"] as const) {
    const value = note(kind);
    const result = await cli("add", "--file", inputFile(value));
    assert.equal(result.code, 0, result.stderr);
    const id = result.stdout.trim();
    const record = JSON.parse(readFileSync(stored(id), "utf8"));
    assert.equal(record.version, 1);
    assert.equal(record.commit, gitIn(fx.main, "rev-parse", "HEAD"));
    for (const key of ["path", "line", "anchor", "seen", "sightings"]) assert.ok(!Object.hasOwn(record, key));
    const hash = createHash("sha256").update(["", kind, "", "", value.title].join("\n")).digest("hex");
    assert.equal(record.fingerprint, hash);
    assert.deepEqual(showFinding(repo, id), { ...record, orphaned: false, seen: 1 });
    const text = await cli("list", "--kind", kind);
    assert.equal(text.stdout, `${id}\topen\t-\t${kind}\tlow\t1\t-\t${value.title}\n`);
    assert.deepEqual(addFinding(repo, value), { id, created: false });
    assert.equal(addFinding(repo, { ...value, title: "Check a wide screen too" }).created, true);
  }
  assert.equal((await cli("list", "--path", "README.md")).stdout, "");
  const placed = addFinding(repo, input({ kind: "retro" }));
  assert.deepEqual(JSON.parse((await cli("list", "--path", "README.md", "--json")).stdout), [
    showFinding(repo, placed.id),
  ]);
});

test("notes check their place at HEAD and distinguish different titles on the same line", async () => {
  writeFileSync(join(fx.main, "README.md"), "edited\nnew line\n");
  for (const kind of ["follow-up", "retro"] as const) {
    const value = input({ kind });
    assert.throws(() => addFinding(repo, { ...value, path: "missing.md" }), fails(2));
    assert.throws(() => addFinding(repo, { ...value, line: 2 }), fails(2));
    const first = await cli("add", "--file", inputFile(value));
    assert.equal(first.code, 0, first.stderr);
    const record = showFinding(repo, first.stdout.trim());
    assert.equal(record.path, "README.md");
    assert.equal(record.line, 1);
    assert.equal(record.anchor, createHash("sha256").update("fixture").digest("hex"));
    const second = await cli("add", "--file", inputFile({ ...value, title: "Keep the search field visible" }));
    assert.equal(second.code, 0, second.stderr);
    assert.notEqual(first.stdout, second.stdout);
    const duplicate = await cli("add", "--file", inputFile({ ...value, detail: "Another example" }));
    assert.equal(duplicate.code, 3, duplicate.stderr);
    assert.equal(duplicate.stdout, first.stdout);
    assert.equal(listFindings(repo, { kind }).length, 2);
  }
});

test("code findings need a place and notes must give both path and line or neither", async () => {
  for (const kind of ["bug", "security", "follow-up", "retro"] as const) {
    const value = { ...note("retro"), kind };
    for (const partial of [{ path: "README.md" }, { line: 1 }]) {
      const result = await cli("add", "--file", inputFile({ ...value, ...partial }));
      assert.equal(result.code, 2, result.stderr);
    }
    if (kind === "bug" || kind === "security") assert.throws(() => addFinding(repo, value), fails(2));
  }
  assert.equal(existsSync(stateDir(repo)), false);
});

test("stored code findings need a place and stored notes reject partial places", () => {
  const path = "README.md";
  const line = 1;
  const anchor = createHash("sha256").update("fixture").digest("hex");
  for (const value of [input(), input({ kind: "retro" }), note("follow-up")]) {
    const { id } = addFinding(repo, value);
    const record = JSON.parse(readFileSync(stored(id), "utf8"));
    delete record.path;
    delete record.line;
    delete record.anchor;
    const partial = [{ path }, { line }, { anchor }, { path, line }, { path, anchor }, { line, anchor }];
    for (const place of value.kind === "bug" ? [...partial, {}] : partial) {
      writeFileSync(stored(id), JSON.stringify({ ...record, ...place }));
      assert.throws(() => showFinding(repo, id), fails(1));
    }
  }
});

test("repeat counts each linked branch once, including the original review branch", async () => {
  const { id } = addFinding(repo, input());
  approveFindings(repo, [id], "P1");
  claimFindings(repo, [id], target());
  const before = JSON.parse(readFileSync(stored(id), "utf8"));
  for (const [branch, count] of [
    ["recense-fixture", 1],
    ["row-height", 2],
    ["selection/label", 3],
  ] as const) {
    const cwd = join(env.root, `linked-${count}`);
    gitIn(fx.main, "worktree", "add", "--quiet", "-b", branch, cwd);
    const repeat = () => runWt(join(fx.main, "bin/findings"), ["repeat", id], { cwd });
    const original = readFileSync(stored(id));
    const result = await repeat();
    assert.deepEqual(result, { code: count === 1 ? 3 : 0, stdout: `${id}\t${count}\n`, stderr: "" });
    const once = readFileSync(stored(id));
    if (count === 1) assert.deepEqual(once, original);
    assert.deepEqual(await repeat(), { code: 3, stdout: `${id}\t${count}\n`, stderr: "" });
    assert.deepEqual(readFileSync(stored(id)), once);
  }
  const { sightings, ...after } = JSON.parse(readFileSync(stored(id), "utf8"));
  assert.deepEqual(after, before);
  assert.deepEqual(sightings, [
    { at: new Date(sightings[0].at).toISOString(), branch: "row-height" },
    { at: new Date(sightings[1].at).toISOString(), branch: "selection/label" },
  ]);
  assert.deepEqual(readdirSync(findingsDir(repo)), [`${id}.json`]);
  const shown = JSON.parse((await cli("show", id)).stdout);
  assert.deepEqual(shown, { ...before, sightings, seen: 3, orphaned: false });
  assert.deepEqual(JSON.parse((await cli("list", "--json")).stdout), [shown]);
  assert.match((await cli("list")).stdout, /\tmedium\t3\tREADME\.md:1\t/);
});

for (const match of ["source", "sighting"]) {
  test(`repeat counts a reused branch once when its ${match} predates the worktree`, async () => {
    const branch = match === "source" ? "recense-fixture" : "row-height";
    const cwd = join(env.root, "linked");
    gitIn(fx.main, "worktree", "add", "--quiet", "-b", branch, cwd);
    const { id } = addFinding(repo, input());
    const at = "2000-01-02T00:00:00.000Z";
    const record = JSON.parse(readFileSync(stored(id), "utf8"));
    record.createdAt = match === "source" ? at : "2000-01-01T00:00:00.000Z";
    if (match === "sighting") record.sightings = [{ at, branch }];
    writeFileSync(stored(id), JSON.stringify(record));

    const repeat = () => runWt(join(fx.main, "bin/findings"), ["repeat", id], { cwd });
    const register = (createdAt: string, newBranch?: true) =>
      withRegistry(repo, (registry) => {
        registry.worktrees[branch] = { path: cwd, port: 3637, mode: "local", createdAt, newBranch };
      });
    const seen = match === "source" ? 1 : 2;
    for (const start of [undefined, "unreadable", "2000-01-01T12:00:00.000Z", at]) {
      if (start !== undefined) register(start, true);
      assert.deepEqual(await repeat(), { code: 3, stdout: `${id}\t${seen}\n`, stderr: "" }, start ?? "unregistered");
    }

    const later = "2000-01-02T00:00:00.001Z";
    register(later);
    const before = readFileSync(stored(id));
    assert.deepEqual(await repeat(), { code: 3, stdout: `${id}\t${seen}\n`, stderr: "" });
    assert.deepEqual(readFileSync(stored(id)), before);

    register(later, true);
    assert.deepEqual(await repeat(), { code: 0, stdout: `${id}\t${seen + 1}\n`, stderr: "" });
    const once = readFileSync(stored(id));
    assert.deepEqual(await repeat(), { code: 3, stdout: `${id}\t${seen + 1}\n`, stderr: "" });
    assert.deepEqual(readFileSync(stored(id)), once);
  });
}

for (const [branch, name] of [
  ["local-only", "repeat keeps the count when setup reopens a local branch after cleanup"],
  ["origin-only", "repeat keeps the count when setup restores a branch from origin after cleanup"],
  ["reused", "repeat counts once more when setup reuses a name deleted locally and on origin"],
] as const) {
  test(name, async () => {
    const { id } = addFinding(repo, input());
    const repeat = (cwd: string) => runWt(join(fx.main, "bin/findings"), ["repeat", id], { cwd });
    const first = setup(repo, { branch });
    assert.deepEqual(await repeat(first.path), { code: 0, stdout: `${id}\t2\n`, stderr: "" });
    const record = JSON.parse(readFileSync(stored(id), "utf8"));
    record.createdAt = "2000-01-01T00:00:00.000Z";
    record.sightings[0].at = "2000-01-02T00:00:00.000Z";
    writeFileSync(stored(id), JSON.stringify(record));

    if (branch !== "local-only") gitIn(fx.main, "push", "--quiet", "origin", branch);
    rmSync(first.path, { recursive: true });
    cleanup(repo, { target: branch, closeWorkspace: false, discard: false });
    if (branch !== "local-only") gitIn(fx.main, "branch", "-D", branch);
    if (branch === "reused") gitIn(fx.main, "push", "--quiet", "origin", "--delete", branch);

    const second = setup(repo, { branch });
    if (branch === "reused") assert.deepEqual(await repeat(second.path), { code: 0, stdout: `${id}\t3\n`, stderr: "" });
    const once = readFileSync(stored(id));
    const seen = branch === "reused" ? 3 : 2;
    assert.deepEqual(await repeat(second.path), { code: 3, stdout: `${id}\t${seen}\n`, stderr: "" });
    assert.deepEqual(readFileSync(stored(id)), once);
  });
}

test("repeat from main counts every call under the lock and preserves a dismissed note", async () => {
  const { id } = addFinding(repo, note("follow-up"));
  resolveFindings(repo, [id], { dismissed: "Already covered" });
  const before = JSON.parse(readFileSync(stored(id), "utf8"));
  const calls = await Promise.all([cli("repeat", id), cli("repeat", id)]);
  assert.deepEqual(
    calls.map((result) => result.code),
    [0, 0],
  );
  assert.deepEqual(calls.map((result) => result.stdout).sort(), [`${id}\t2\n`, `${id}\t3\n`]);
  const { sightings, ...after } = JSON.parse(readFileSync(stored(id), "utf8"));
  assert.deepEqual(after, before);
  assert.equal(sightings.length, 2);
  for (const sighting of sightings) assert.deepEqual(sighting, { at: new Date(sighting.at).toISOString() });
  assert.equal(showFinding(repo, id).seen, 3);
  assert.deepEqual(readdirSync(findingsDir(repo)), [`${id}.json`]);
});

test("repeat accepts open, stale, filed and fixed records and leaves their resolution alone", () => {
  const { id } = addFinding(repo, input());
  assert.deepEqual(repeatFinding(repo, id), { added: true, seen: 2 });
  resolveFindings(repo, [id], { stale: true });
  const fixed = addFinding(repo, input({ rule: "fixed" })).id;
  resolveFindings(repo, [fixed], { fixed: gitIn(fx.main, "rev-parse", "HEAD") });
  const filed = addFinding(repo, note("retro")).id;
  resolveFindings(repo, [filed], { filed: "1" });
  for (const key of [id, fixed, filed]) {
    const previous = showFinding(repo, key);
    assert.deepEqual(repeatFinding(repo, key), { added: true, seen: previous.seen + 1 });
    const current = showFinding(repo, key);
    assert.equal(current.state, previous.state);
    assert.deepEqual(current.resolution, previous.resolution);
  }
});

test("repeat refuses unknown ids like show and refuses a detached linked worktree", async () => {
  const unknown = "f-000000000000";
  assert.deepEqual(await cli("repeat", unknown), await cli("show", unknown));
  const { id } = addFinding(repo, note("retro"));
  const before = readFileSync(stored(id));
  const cwd = join(env.root, "detached");
  gitIn(fx.main, "worktree", "add", "--quiet", "--detach", cwd, "HEAD");
  const result = await runWt(join(fx.main, "bin/findings"), ["repeat", id], { cwd });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /detached HEAD/);
  assert.equal(result.stdout, "");
  assert.deepEqual(readFileSync(stored(id)), before);
});

test("stored sightings require a nonempty array of timestamps and optional valid branches", () => {
  const { id } = addFinding(repo, input());
  const original = JSON.parse(readFileSync(stored(id), "utf8"));
  const at = original.createdAt;
  for (const sightings of [
    null,
    {},
    [],
    [null],
    [{}],
    [{ branch: "row-height" }],
    [{ at: "later" }],
    [{ at, count: 2 }],
    [{ at }, { at, branch: "main" }],
    [{ at, branch: null }],
    [{ at, branch: "../bad" }],
  ]) {
    writeFileSync(stored(id), JSON.stringify({ ...original, sightings }));
    const before = readFileSync(stored(id));
    assert.throws(() => showFinding(repo, id), fails(1));
    assert.throws(() => repeatFinding(repo, id), fails(1));
    assert.deepEqual(readFileSync(stored(id)), before);
    assert.deepEqual(listFindings(repo), []);
  }
});

test("notes stay out of fixer bundles with or without a place", async () => {
  const notes = [
    addFinding(repo, note("follow-up")).id,
    addFinding(repo, input({ kind: "retro", title: "Check wider screens" })).id,
  ];
  const code = addFinding(repo, input()).id;
  const before = listFindings(repo);
  for (const id of notes) {
    const approval = await cli("approve", code, id, "--priority", "P1");
    assert.equal(approval.code, 2);
    assert.match(approval.stderr, /follow-ups or retro notes/);
    assert.throws(() => claimFindings(repo, [id], target()), { code: 1, message: /follow-ups or retro notes/ });
    assert.throws(() => readBundleFindings(repo, [id]), { code: 2, message: /follow-ups or retro notes/ });
    assert.deepEqual(listFindings(repo), before);
  }
});

test("postpone timestamps open findings and notes together and replaces an earlier time", async () => {
  const approved = addFinding(repo, input()).id;
  approveFindings(repo, [approved], "P1");
  const ids = [
    approved,
    addFinding(repo, input({ rule: "large", size: "large" })).id,
    addFinding(repo, note("follow-up")).id,
    addFinding(repo, note("retro")).id,
  ];
  const before = listFindings(repo);
  const result = await cli("postpone", ...ids);
  assert.equal(result.code, 0, result.stderr);
  const postponedAt = showFinding(repo, approved).postponedAt;
  assert.ok(postponedAt);
  assert.equal(new Date(postponedAt).toISOString(), postponedAt);
  const open = await cli("list", "--state", "open", "--json");
  assert.deepEqual(
    JSON.parse(open.stdout),
    before.map((finding) => ({ ...finding, postponedAt })),
  );
  assert.equal((await cli("postpone", approved)).code, 0);
  const shown = JSON.parse((await cli("show", approved)).stdout);
  assert.ok(shown.postponedAt > postponedAt);
  assert.equal(shown.state, "open");
  assert.deepEqual(shown, showFinding(repo, approved));
});

test("repeat clears a postponement only when it adds a sighting", async () => {
  const { id } = addFinding(repo, input());
  const cwd = join(env.root, "linked");
  gitIn(fx.main, "worktree", "add", "--quiet", "-b", "row-height", cwd);
  const repeat = () => runWt(join(fx.main, "bin/findings"), ["repeat", id], { cwd });
  postponeFindings(repo, [id]);
  assert.ok(showFinding(repo, id).postponedAt);
  assert.equal((await repeat()).code, 0);
  assert.ok(!Object.hasOwn(showFinding(repo, id), "postponedAt"));
  postponeFindings(repo, [id]);
  const before = readFileSync(stored(id));
  assert.equal((await repeat()).code, 3);
  assert.deepEqual(readFileSync(stored(id)), before);
  assert.equal((await cli("repeat", id)).code, 0);
  assert.ok(!Object.hasOwn(showFinding(repo, id), "postponedAt"));
});

test("postpone refuses a batch containing a claimed, resolved, security, unknown or invalid finding", async () => {
  const open = addFinding(repo, note("retro")).id;
  const claimed = addFinding(repo, input()).id;
  const resolved = addFinding(repo, note("follow-up")).id;
  const security = addFinding(repo, input({ kind: "security" })).id;
  approveFindings(repo, [claimed], "P2");
  claimFindings(repo, [claimed], target());
  resolveFindings(repo, [resolved], { stale: true });
  const before = storedRecords();
  for (const id of [claimed, resolved, security, "f-000000000000", "bad"]) {
    const result = await cli("postpone", open, id);
    assert.equal(result.code, id === security || id === "bad" ? 2 : 1, result.stderr);
    assert.deepEqual(storedRecords(), before);
  }
});

test("approve records a priority for every id from main and replaces the priority and time", async () => {
  const first = addFinding(repo, input()).id;
  const second = addFinding(repo, input({ rule: "second" })).id;
  const result = await cli("approve", first, second, "--priority", "P2");
  assert.equal(result.code, 0, result.stderr);
  const approval = showFinding(repo, first).approval;
  assert.ok(approval);
  assert.equal(approval.priority, "P2");
  assert.equal(new Date(approval.at).toISOString(), approval.at);
  assert.deepEqual(showFinding(repo, second).approval, approval);
  const updated = await cli("approve", first, "--priority", "P0");
  assert.equal(updated.code, 0, updated.stderr);
  const replacement = showFinding(repo, first).approval;
  assert.ok(replacement && replacement.at > approval.at);
  assert.equal(replacement.priority, "P0");
  assert.deepEqual(showFinding(repo, second).approval, approval);
});

test("approve refuses a linked worktree and leaves the finding unapproved", async () => {
  const id = addFinding(repo, input()).id;
  const worktree = join(env.root, "linked");
  gitIn(fx.main, "worktree", "add", "--quiet", "-b", "recense-linked", worktree);
  const result = await runWt(join(fx.main, "bin/findings"), ["approve", id, "--priority", "P1"], { cwd: worktree });
  assert.equal(result.code, 2);
  assert.equal(result.stderr.trim(), "Only the main checkout approves findings. Nothing was changed.");
  assert.equal(showFinding(repo, id).approval, undefined);
});

test("approve rejects an invalid priority or id and refuses a mixed batch atomically", async () => {
  const open = addFinding(repo, input()).id;
  const claimed = addFinding(repo, input({ rule: "claimed" })).id;
  const resolved = addFinding(repo, input({ rule: "stale" })).id;
  const security = addFinding(repo, input({ kind: "security" })).id;
  const large = addFinding(repo, input({ rule: "large", size: "large" })).id;
  approveFindings(repo, [claimed], "P2");
  claimFindings(repo, [claimed], target());
  resolveFindings(repo, [resolved], { stale: true });
  const before = listFindings(repo);
  for (const id of [claimed, resolved, security, large, "f-000000000000"]) {
    const result = await cli("approve", open, id, "--priority", "P0");
    if (id === security || id === large) {
      assert.equal(result.code, 2);
      assert.equal(
        result.stderr.trim(),
        "/e-fix does not take security or large findings, follow-ups or retro notes. Nothing was changed.",
      );
    } else {
      assert.equal(result.code, 1);
      assert.equal(
        result.stderr.trim(),
        id === "f-000000000000" ? "Unknown finding." : `Finding ${id} is claimed or resolved. Nothing was changed.`,
      );
    }
    assert.deepEqual(listFindings(repo), before);
  }
  for (const args of [
    [open, "--priority", "P3"],
    [open],
    ["--priority", "P1"],
    [open, open, "--priority", "P1"],
    [open, "bad", "--priority", "P1"],
  ]) {
    assert.equal((await cli("approve", ...args)).code, 2);
    assert.deepEqual(listFindings(repo), before);
  }
});

test("claim rejects unapproved, security, large, non-open, unknown and invalid ids as one batch", () => {
  const open = addFinding(repo, input()).id;
  const security = addFinding(repo, input({ kind: "security" })).id;
  const large = addFinding(repo, input({ rule: "large", size: "large" })).id;
  const claimed = addFinding(repo, input({ rule: "claimed" })).id;
  const unapproved = addFinding(repo, input({ rule: "unapproved" })).id;
  approveFindings(repo, [open, claimed], "P2");
  claimFindings(repo, [claimed], target());
  const before = listFindings(repo);
  assert.throws(() => claimFindings(repo, [open, unapproved], target()), {
    code: 2,
    message: `Finding ${unapproved} is not approved for fixing. The owner approves it with bin/findings approve. Nothing was changed.`,
  });
  for (const id of [security, large, claimed, "f-000000000000"]) {
    assert.throws(() => claimFindings(repo, [open, id], target()), fails(1));
    assert.deepEqual(listFindings(repo), before);
  }
  assert.throws(() => claimFindings(repo, [open, "../bad"], target()), fails(2));
  assert.throws(() => claimFindings(repo, [open], { ...target(), worktree: "relative" }), fails(2));
  assert.throws(() => claimFindings(repo, [open], { ...target(), branch: "main" }), fails(2));
  assert.deepEqual(listFindings(repo), before);
});

test("claim accepts and stores a worktree under a home folder", () => {
  const id = addFinding(repo, input()).id;
  approveFindings(repo, [id], "P1");
  const worktree = ["", "ho" + "me", "worker" + "-name", "src", "repo"].join("/");
  claimFindings(repo, [id], { ...target(), worktree });
  const record = JSON.parse(readFileSync(stored(id), "utf8"));
  assert.equal(record.state, "claimed");
  assert.equal(record.claim.worktree, worktree);
  assert.deepEqual(listFindings(repo), [{ ...record, orphaned: true, seen: 1 }]);
});

test("orphan release rechecks every claim field and the worktree directory", () => {
  const { id } = addFinding(repo, input());
  approveFindings(repo, [id], "P1");
  const worktree = join(env.root, "returning-worker");
  claimFindings(repo, [id], { ...target(), worktree });
  const seen = showFinding(repo, id).claim;
  assert.ok(seen);
  const unexpectedLockCheck = () => assert.fail("only a matching orphaned claim needs a lock check");
  for (const changed of [{ branch: "other" }, { worktree: fx.main }, { at: "2000-01-01T00:00:00.000Z" }]) {
    assert.equal(releaseOrphanedClaim(repo, id, { ...seen, ...changed }, unexpectedLockCheck), false);
    assert.deepEqual(showFinding(repo, id).claim, seen);
  }
  mkdirSync(worktree);
  assert.equal(releaseOrphanedClaim(repo, id, seen, unexpectedLockCheck), false);
  assert.deepEqual(showFinding(repo, id).claim, seen);
  rmSync(worktree, { recursive: true });
  const released = releaseOrphanedClaim(repo, id, seen, (path) => {
    assert.equal(path, worktree);
    assert.ok(existsSync(join(stateDir(repo), "findings.lock")));
    return false;
  });
  assert.equal(released, true);
  assert.equal(releaseOrphanedClaim(repo, id, seen, unexpectedLockCheck), false);
});

test("claim worktree paths reject combining-mark runs and URL passwords without changing storage", () => {
  const id = addFinding(repo, input()).id;
  const before = readFileSync(stored(id));
  const secret = ["gh", "p_", "Ab01".repeat(9)].join("");
  const url = ["https://", "user", ":", "synthetic", "-password", "@", "host", "/x"].join("");
  for (const [suffix, label] of [
    [`${"\u0301".repeat(40)}${secret}`, "combining-mark run"],
    [url, "URL password"],
  ]) {
    const worktree = `${env.root}/${suffix}`;
    assert.throws(
      () => claimFindings(repo, [id], { ...target(), worktree }),
      (error) => error instanceof WtError && error.code === 2 && error.message === `claim worktree: ${label}`,
    );
    assert.deepEqual(readFileSync(stored(id)), before);
    assert.deepEqual(readdirSync(findingsDir(repo)), [`${id}.json`]);
    assert.deepEqual(readdirSync(stateDir(repo)), ["findings"]);
  }
});

test("claim worktree paths reject secrets in inline SVG images without changing storage", () => {
  const id = addFinding(repo, input()).id;
  const before = readFileSync(stored(id));
  const secret = ["gh", "p_", "Ab01".repeat(9)].join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg"><text>${secret}</text></svg>`;
  const worktree = `${env.root}/data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
  assert.throws(
    () => claimFindings(repo, [id], { ...target(), worktree }),
    (error) =>
      error instanceof WtError && error.code === 2 && error.message === "claim worktree (inline image): secret shape",
  );
  assert.deepEqual(readFileSync(stored(id)), before);
  assert.deepEqual(readdirSync(findingsDir(repo)), [`${id}.json`]);
  assert.equal(existsSync(join(stateDir(repo), "findings.lock")), false);
});

test("claim worktree paths reject secrets, invisible text, separators and overlong input", () => {
  const id = addFinding(repo, input()).id;
  const before = readFileSync(stored(id));
  const secret = ["gh", "p_", "Ab01".repeat(9)].join("");
  for (const suffix of [secret, "\u202e", "\u200b", "\u2028", "\u2029", "\n", "a".repeat(4096)]) {
    const worktree = join(env.root, suffix);
    assert.throws(
      () => claimFindings(repo, [id], { ...target(), worktree }),
      (error) =>
        error instanceof WtError &&
        error.code === 2 &&
        !error.message.includes(worktree) &&
        (suffix !== secret || (error.message.startsWith("claim worktree:") && !error.message.includes(secret))),
    );
    assert.deepEqual(readFileSync(stored(id)), before);
    assert.deepEqual(readdirSync(findingsDir(repo)), [`${id}.json`]);
    assert.equal(existsSync(join(stateDir(repo), "findings.lock")), false);
  }
});

for (const action of ["claim", "release", "resolve", "postpone"] as const) {
  for (const failure of ["staging", "rename"] as const) {
    test(`${action} restores both records after a second-record ${failure} failure`, (t) => {
      const ids = [addFinding(repo, input()).id, addFinding(repo, input({ rule: "second" })).id];
      approveFindings(repo, ids, "P1");
      if (action === "release") claimFindings(repo, ids, target());
      // Noncanonical whitespace must also survive rollback byte for byte.
      for (const id of ids) {
        const record = JSON.parse(readFileSync(stored(id), "utf8"));
        writeFileSync(stored(id), ` ${JSON.stringify(record)}\n\n`);
      }
      const before = ids.map((id) => readFileSync(stored(id)));
      const originalFsync = fs.fsyncSync;
      const originalRename = fs.renameSync;
      let staged = 0;
      let renamed = 0;
      const fsync = t.mock.method(fs, "fsyncSync", (fd: number) => {
        if (++staged === 2 && failure === "staging") throw new Error("synthetic staging failure");
        originalFsync(fd);
      });
      const rename = t.mock.method(fs, "renameSync", (...args: Parameters<typeof fs.renameSync>) => {
        assert.ok(staged >= 2, "all records must be staged before the first rename");
        if (++renamed === 2 && failure === "rename") throw new Error("synthetic rename failure");
        originalRename(...args);
      });
      syncBuiltinESMExports();
      try {
        assert.throws(
          () => {
            if (action === "claim") claimFindings(repo, ids, target());
            if (action === "release") releaseFindings(repo, ids);
            if (action === "resolve") resolveFindings(repo, [...ids, ...ids], { filed: "42" });
            if (action === "postpone") postponeFindings(repo, ids);
          },
          (error) => error instanceof WtError && error.code === 1 && error.message.includes("Nothing was changed"),
        );
      } finally {
        fsync.mock.restore();
        rename.mock.restore();
        syncBuiltinESMExports();
      }
      assert.equal(staged, failure === "staging" ? 2 : 3);
      assert.equal(renamed, failure === "staging" ? 0 : 3);
      assert.deepEqual(
        ids.map((id) => readFileSync(stored(id))),
        before,
      );
      assert.deepEqual(readdirSync(findingsDir(repo)).sort(), ids.map((id) => `${id}.json`).sort());
      for (const id of ids) assert.equal(statSync(stored(id)).mode & 0o777, 0o600);
      assert.equal(existsSync(join(stateDir(repo), "findings.lock")), false);
    });
  }
}

test("a failed rollback reports possible changes and cleans up remaining temp files", (t) => {
  const first = addFinding(repo, input()).id;
  const second = addFinding(repo, input({ rule: "second" })).id;
  approveFindings(repo, [first, second], "P1");
  const originalRename = fs.renameSync;
  let renamed = 0;
  const mocked = t.mock.method(fs, "renameSync", (...args: Parameters<typeof fs.renameSync>) => {
    if (++renamed >= 2) throw new Error("synthetic rename and rollback failure");
    originalRename(...args);
  });
  syncBuiltinESMExports();
  try {
    assert.throws(
      () => claimFindings(repo, [first, second], target()),
      (error) =>
        error instanceof WtError &&
        error.code === 1 &&
        error.message.includes("Some findings may have changed") &&
        error.message.includes("bin/findings list") &&
        !error.message.includes("Nothing was changed"),
    );
  } finally {
    mocked.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(renamed, 3);
  assert.equal(showFinding(repo, first).state, "claimed");
  assert.equal(showFinding(repo, second).state, "open");
  assert.deepEqual(readdirSync(findingsDir(repo)).sort(), [`${first}.json`, `${second}.json`].sort());
  assert.equal(existsSync(join(stateDir(repo), "findings.lock")), false);
});

test("resolve and release implement state transitions and clear claims", async () => {
  const fixed = addFinding(repo, input()).id;
  const second = addFinding(repo, input({ rule: "second" })).id;
  const released = addFinding(repo, input({ rule: "released" })).id;
  const stale = addFinding(repo, input({ rule: "stale" })).id;
  const dismissed = addFinding(repo, input({ rule: "dismissed" })).id;
  approveFindings(repo, [fixed, second, released, stale, dismissed], "P0");
  const approval = showFinding(repo, fixed).approval;
  claimFindings(repo, [fixed, released], target());
  const commit = commitFile(fx.main, "fix.md", "local fix\n");
  assert.equal((await cli("resolve", fixed, second, "--fixed", commit)).code, 0);
  assert.equal((await cli("release", released)).code, 0);
  assert.equal((await cli("resolve", stale, "--stale")).code, 0);
  assert.equal((await cli("resolve", dismissed, "--dismissed", "Covered by the existing test")).code, 0);
  for (const [id, state] of [
    [fixed, "fixed"],
    [second, "fixed"],
    [released, "open"],
    [stale, "stale"],
    [dismissed, "dismissed"],
  ]) {
    const finding = showFinding(repo, id as string);
    assert.equal(finding.state, state);
    assert.deepEqual(finding.approval, approval);
    assert.equal(Object.hasOwn(finding, "claim"), false);
  }
  assert.equal(showFinding(repo, fixed).resolution?.commit, commit);
  assert.deepEqual(showFinding(repo, second).resolution, showFinding(repo, fixed).resolution);
  assert.equal(showFinding(repo, dismissed).resolution?.reason, "Covered by the existing test");
  assert.deepEqual(Object.keys(showFinding(repo, stale).resolution ?? {}), ["at"]);
  for (const id of [fixed, stale, dismissed]) {
    const before = readFileSync(stored(id));
    assert.equal((await cli("resolve", id, "--stale")).code, 1);
    assert.deepEqual(readFileSync(stored(id)), before);
  }
});

test("resolve --if-open refuses the whole batch at the first approved, claimed or resolved finding", async () => {
  const open = addFinding(repo, note("follow-up")).id;
  const approved = addFinding(repo, input()).id;
  const claimed = addFinding(repo, input({ rule: "claimed" })).id;
  const resolved = addFinding(repo, note("retro")).id;
  approveFindings(repo, [approved, claimed], "P1");
  claimFindings(repo, [claimed], target());
  resolveFindings(repo, [resolved], { stale: true });
  const before = storedRecords();
  for (const [id, ...rest] of [[approved], [claimed], [resolved], [approved, claimed]] as const) {
    const result = await cli("resolve", open, id, ...rest, "--stale", "--if-open");
    assert.equal(result.code, 1, result.stderr);
    const reason = id === approved ? "approved" : "claimed or resolved";
    assert.equal(result.stderr.trim(), `Finding ${id} is ${reason}. Nothing was changed.`);
    assert.deepEqual(storedRecords(), before);
  }
});

for (const [state, ...args] of [["stale"], ["dismissed", "Already covered"], ["filed", "42"]] as const) {
  test(`resolve --${state} --if-open settles a batch of open findings`, async () => {
    const ids = [addFinding(repo, input()).id, addFinding(repo, note("follow-up")).id];
    const result = await cli("resolve", ...ids, `--${state}`, ...args, "--if-open");
    assert.equal(result.code, 0, result.stderr);
    for (const id of ids) assert.equal(showFinding(repo, id).state, state);
  });
}

test("resolve --filed moves a batch from open and claimed to filed with one issue number", async () => {
  const open = addFinding(repo, input({ size: "large" })).id;
  const followUp = addFinding(repo, note("follow-up")).id;
  const claimed = addFinding(repo, input({ rule: "claimed" })).id;
  approveFindings(repo, [claimed], "P1");
  claimFindings(repo, [claimed], target());
  const ids = [open, followUp, claimed];
  const result = await cli("resolve", ...ids, open, "--filed", "42");
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse((await cli("list", "--state", "open", "--json")).stdout), []);
  const filed = JSON.parse((await cli("list", "--state", "filed", "--json")).stdout);
  assert.deepEqual(filed.map(({ id }: { id: string }) => id).sort(), ids.sort());
  const resolution = { at: new Date(filed[0].resolution.at).toISOString(), issue: 42 };
  for (const finding of filed) {
    assert.equal(finding.state, "filed");
    assert.equal(Object.hasOwn(finding, "claim"), false);
    assert.deepEqual(finding.resolution, resolution);
    assert.deepEqual(finding, showFinding(repo, finding.id));
  }
  assert.deepEqual(JSON.parse((await cli("show", open)).stdout).resolution, resolution);
});

test("resolve --filed accepts only plain positive decimal safe integers", async () => {
  const ids = [addFinding(repo, input()).id, addFinding(repo, note("retro")).id];
  const before = storedRecords();
  for (const issue of ["", "0", "01", "-1", "+1", "#1", " 1", "1 ", "1\n", "1.5", "1e2", "0x10", "9007199254740992"]) {
    const result = await cli("resolve", ...ids, "--filed", issue);
    assert.equal(result.code, 2, JSON.stringify(issue));
    assert.deepEqual(storedRecords(), before);
  }
  const result = await cli("resolve", ...ids, "--filed", String(Number.MAX_SAFE_INTEGER));
  assert.equal(result.code, 0, result.stderr);
  for (const id of ids) assert.equal(showFinding(repo, id).resolution?.issue, Number.MAX_SAFE_INTEGER);
});

test("resolve refuses a whole batch for an invalid, missing or resolved id or a security issue", async () => {
  const open = addFinding(repo, input()).id;
  const filed = addFinding(repo, note("follow-up")).id;
  const security = addFinding(repo, input({ kind: "security" })).id;
  resolveFindings(repo, [filed], { filed: "1" });
  const before = storedRecords();
  for (const id of [filed, "f-000000000000", "bad", security]) {
    const result = await cli("resolve", open, id, "--filed", "42");
    assert.equal(result.code, id === security || id === "bad" ? 2 : 1, result.stderr);
    if (id === security) assert.match(result.stderr, /Security findings never go into an issue/);
    assert.deepEqual(storedRecords(), before);
  }
  const refused = await cli("resolve", filed, security, "--filed", "42", "--if-open");
  assert.equal(refused.code, 2, refused.stderr);
  assert.match(refused.stderr, /Security findings never go into an issue/);
  assert.deepEqual(storedRecords(), before);
  const result = await cli("resolve", open, security, "--dismissed", "Already covered");
  assert.equal(result.code, 0, result.stderr);
  for (const id of [open, security]) assert.equal(showFinding(repo, id).resolution?.reason, "Already covered");
});

test("a linked worktree can release and resolve only its own claims", async () => {
  const branch = "recense-linked";
  const worktree = join(env.root, "linked");
  gitIn(fx.main, "worktree", "add", "--quiet", "-b", branch, worktree);
  const alias = join(env.root, "alias");
  symlinkSync(worktree, alias);
  const own = addFinding(repo, input()).id;
  const otherBranch = addFinding(repo, input({ rule: "other-branch" })).id;
  const otherPath = addFinding(repo, input({ rule: "other-path" })).id;
  const open = addFinding(repo, input({ rule: "open" })).id;
  approveFindings(repo, [own, otherBranch, otherPath], "P1");
  claimFindings(repo, [own], { branch, worktree: alias });
  claimFindings(repo, [otherBranch], { branch: "other-worker", worktree });
  claimFindings(repo, [otherPath], { branch, worktree: fx.main });
  const linked = (...args: string[]) => runWt(join(fx.main, "bin/findings"), args, { cwd: worktree });
  const before = storedRecords();
  const refused = async (...args: string[]) => {
    const result = await linked(...args);
    assert.equal(result.code, 1, result.stderr);
    assert.match(result.stderr, /A worktree may only resolve or release findings it claimed\. Nothing was changed\./);
    assert.deepEqual(storedRecords(), before);
  };
  for (const id of [open, otherBranch, otherPath]) {
    await refused("release", own, id);
    await refused("resolve", own, id, "--stale");
  }
  gitIn(worktree, "switch", "--detach");
  await refused("release", own);
  await refused("resolve", own, "--stale");
  gitIn(worktree, "switch", branch);
  assert.equal((await linked("release", own)).code, 0);
  assert.equal(showFinding(repo, own).state, "open");
  claimFindings(repo, [own], { branch, worktree: alias });
  assert.equal((await linked("resolve", own, "--stale")).code, 0);
  assert.equal(showFinding(repo, own).state, "stale");

  assert.equal((await cli("release", otherBranch)).code, 0);
  assert.equal((await cli("resolve", otherPath, "--stale")).code, 0);
  assert.equal((await cli("resolve", open, "--stale")).code, 0);
});

test("a linked worktree cannot fix, file or postpone a batch", async () => {
  const branch = "recense-linked";
  const worktree = join(env.root, "linked");
  gitIn(fx.main, "worktree", "add", "--quiet", "-b", branch, worktree);
  const ids = [addFinding(repo, input()).id, addFinding(repo, input({ rule: "second" })).id];
  approveFindings(repo, ids, "P1");
  claimFindings(repo, ids, { branch, worktree });
  const before = storedRecords();
  const commit = gitIn(fx.main, "rev-parse", "origin/main");
  for (const [args, message] of [
    [
      ["resolve", ...ids, "--fixed", commit],
      "A fixer's merge records its findings as fixed. A worktree cannot resolve a finding as fixed. Nothing was changed.",
    ],
    [["resolve", ...ids, "--filed", "42"], "Only the main checkout files findings as issues. Nothing was changed."],
    [
      ["resolve", ...ids, "--filed", "42", "--if-open"],
      "Only the main checkout files findings as issues. Nothing was changed.",
    ],
    [["postpone", ...ids], "Only the main checkout postpones findings. Nothing was changed."],
  ] as const) {
    const result = await runWt(join(fx.main, "bin/findings"), [...args], { cwd: worktree });
    assert.equal(result.code, 2);
    assert.equal(result.stderr.trim(), message);
    assert.deepEqual(storedRecords(), before);
  }
});

test("resolveMergedFindings matches listed claims by branch and path, including legacy claims", () => {
  const first = addFinding(repo, input()).id;
  const legacy = addFinding(repo, input({ rule: "legacy" })).id;
  const other = addFinding(repo, input({ rule: "other" })).id;
  const wrongPath = addFinding(repo, input({ rule: "wrong-path" })).id;
  const unlisted = addFinding(repo, input({ rule: "unlisted" })).id;
  const released = addFinding(repo, input({ rule: "released" })).id;
  const ids = [first, legacy, other, wrongPath, released];
  approveFindings(repo, [...ids, unlisted], "P2");
  claimFindings(repo, [first, legacy, released, unlisted], target());
  claimFindings(repo, [other], { ...target(), branch: "other-worker" });
  claimFindings(repo, [wrongPath], { ...target(), worktree: join(env.root, "old-worker") });
  releaseFindings(repo, [released]);
  const record = JSON.parse(readFileSync(stored(legacy), "utf8"));
  delete record.approval;
  writeFileSync(stored(legacy), JSON.stringify(record));
  const before = listFindings(repo);
  const commit = "c".repeat(40);
  assert.throws(() => resolveMergedFindings(repo, ids, target(), "bad"), fails(2));
  assert.deepEqual(listFindings(repo), before);
  assert.deepEqual(resolveMergedFindings(repo, ids, target(), commit), [first, legacy].sort());
  for (const id of [first, legacy]) {
    const finding = showFinding(repo, id);
    assert.equal(finding.state, "fixed");
    assert.equal(finding.claim, undefined);
    assert.ok(finding.resolution);
    assert.deepEqual(finding.resolution, { at: new Date(finding.resolution.at).toISOString(), commit });
    assert.deepEqual(finding.approval, before.find((record) => record.id === id)?.approval);
  }
  for (const id of [other, released, wrongPath, unlisted])
    assert.deepEqual(
      showFinding(repo, id),
      before.find((record) => record.id === id),
    );
  assert.deepEqual(resolveMergedFindings(repo, ids, target(), commit), []);
});

test("release validates the whole batch before writing", () => {
  const claimed = addFinding(repo, input()).id;
  const open = addFinding(repo, input({ rule: "open" })).id;
  approveFindings(repo, [claimed], "P1");
  claimFindings(repo, [claimed], target());
  const before = readFileSync(stored(claimed));
  for (const id of [open, "f-000000000000"]) {
    assert.throws(() => releaseFindings(repo, [claimed, id]), fails(1));
    assert.deepEqual(readFileSync(stored(claimed)), before);
  }
  assert.throws(() => releaseFindings(repo, [claimed, "../bad"]), fails(2));
  assert.deepEqual(readFileSync(stored(claimed)), before);
  releaseFindings(repo, [claimed, claimed]);
  assert.equal(showFinding(repo, claimed).state, "open");
});

test("resolution rejects missing or competing choices, noncommits, and unsafe reasons", async () => {
  const ids = [addFinding(repo, input()).id, addFinding(repo, note("retro")).id];
  const before = storedRecords();
  const blob = gitIn(fx.main, "rev-parse", "HEAD:README.md");
  const secret = ["gh", "p_", "Ab01".repeat(9)].join("");
  for (const flags of [
    [],
    ["--if-open"],
    ["--stale", "--dismissed", "reason"],
    ["--filed"],
    ["--filed", "42", "--stale"],
    ["--filed", "42", "--dismissed", "reason"],
    ["--filed", "42", "--fixed", gitIn(fx.main, "rev-parse", "HEAD")],
    ["--fixed", "bad"],
    ["--fixed", "0".repeat(40)],
    ["--fixed", blob],
    ["--dismissed", ""],
    ["--dismissed", "a".repeat(201)],
    ["--dismissed", "two\nlines"],
    ["--dismissed", secret],
  ]) {
    const result = await cli("resolve", ...ids, ...flags);
    assert.equal(result.code, 2, result.stderr);
    assert.equal(result.stderr.includes(secret), false);
    assert.deepEqual(storedRecords(), before);
  }
  assert.equal((await cli("show", "f-000000000000")).code, 1);
  assert.throws(() => resolveFindings(repo, ["../bad"], { stale: true }), fails(2));
});

test("performance is a kind to add and to list", async () => {
  const added = await cli("add", "--file", inputFile(input({ kind: "performance" })));
  assert.equal(added.code, 0, added.stderr);
  const finding = showFinding(repo, added.stdout.trim());
  assert.equal(finding.kind, "performance");
  assert.equal(addFinding(repo, input({ kind: "bug" })).created, true);

  const listed = await cli("list", "--kind", "performance", "--json");
  assert.equal(listed.code, 0, listed.stderr);
  assert.deepEqual(JSON.parse(listed.stdout), [finding]);
});

test("list is read-only when absent and filters and sorts records with orphan status", async () => {
  assert.deepEqual(listFindings(repo), []);
  assert.equal((await cli("list")).stdout, "");
  assert.equal((await cli("list", "--json")).stdout, "[]\n");
  assert.equal(existsSync(stateDir(repo)), false);
  commitFile(fx.main, "docs/guide.md", "guide\n");
  commitFile(fx.main, "docs-extra.md", "other\n");
  const first = addFinding(repo, input({ path: "docs/guide.md" })).id;
  const second = addFinding(repo, input({ path: "docs-extra.md", kind: "docs" })).id;
  const worktree = join(env.root, "claim-folder");
  mkdirSync(worktree);
  approveFindings(repo, [first], "P1");
  claimFindings(repo, [first], { ...target(), worktree });
  assert.equal(showFinding(repo, first).orphaned, false);
  rmSync(worktree, { recursive: true });
  const recordBefore = readFileSync(stored(first));
  assert.equal(showFinding(repo, first).orphaned, true);
  assert.deepEqual(
    listFindings(repo, { path: "docs" }).map((finding) => finding.id),
    [first],
  );
  assert.deepEqual(
    listFindings(repo, { path: "docs/guide.md", state: "claimed", kind: "bug" }).map((finding) => finding.id),
    [first],
  );
  assert.deepEqual(
    listFindings(repo, { kind: "docs", state: "open" }).map((finding) => finding.id),
    [second],
  );
  assert.deepEqual(listFindings(repo, { path: "not-tracked" }), []);
  assert.deepEqual(readFileSync(stored(first)), recordBefore);
  const text = await cli("list", "--state", "claimed");
  assert.equal(text.stdout, `${first}\tclaimed orphaned\tP1\tbug\tmedium\t1\tdocs/guide.md:1\t${input().title}\n`);
  const json = await cli("list", "--json", "--path", "docs");
  assert.equal(JSON.parse(json.stdout)[0].orphaned, true);
  // Timestamp ordering comes first; ids break ties independent of directory order.
  for (const [id, at] of [
    [first, "2026-01-02T00:00:00.000Z"],
    [second, "2026-01-01T00:00:00.000Z"],
  ]) {
    const record = JSON.parse(readFileSync(stored(id as string), "utf8"));
    writeFileSync(stored(id as string), JSON.stringify({ ...record, createdAt: at }));
  }
  assert.deepEqual(
    listFindings(repo).map((finding) => finding.id),
    [second, first],
  );
  const record = JSON.parse(readFileSync(stored(first), "utf8"));
  writeFileSync(stored(first), JSON.stringify({ ...record, createdAt: "2026-01-01T00:00:00.000Z" }));
  assert.deepEqual(
    listFindings(repo).map((finding) => finding.id),
    [first, second].sort(),
  );
  assert.throws(() => listFindings(repo, { state: "unknown" }), fails(2));
  assert.throws(() => listFindings(repo, { kind: "unknown" }), fails(2));
});

test("list --approved selects only approved code findings in any state and keeps the text columns", async () => {
  const open = addFinding(repo, input()).id;
  const claimed = addFinding(repo, input({ rule: "claimed" })).id;
  const fixed = addFinding(repo, input({ rule: "fixed" })).id;
  const filed = addFinding(repo, input({ rule: "filed" })).id;
  const dismissed = addFinding(repo, input({ rule: "dismissed" })).id;
  const stale = addFinding(repo, input({ rule: "stale" })).id;
  const approved = [open, claimed, fixed, filed, dismissed, stale];
  approveFindings(repo, approved, "P1");
  claimFindings(repo, [claimed], target());
  resolveFindings(repo, [fixed], { fixed: gitIn(fx.main, "rev-parse", "HEAD") });
  resolveFindings(repo, [filed], { filed: "42" });
  resolveFindings(repo, [dismissed], { dismissed: "reviewed" });
  resolveFindings(repo, [stale], { stale: true });
  addFinding(repo, input({ rule: "unapproved" }));
  for (const kind of ["follow-up", "retro"] as const) {
    const { id } = addFinding(repo, note(kind));
    const record = JSON.parse(readFileSync(stored(id), "utf8"));
    writeFileSync(stored(id), JSON.stringify({ ...record, approval: showFinding(repo, open).approval }));
  }
  const result = await cli("list", "--approved", "--json");
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(
    JSON.parse(result.stdout)
      .map(({ id }: { id: string }) => id)
      .sort(),
    approved.sort(),
  );
  const row = await cli("list", "--state", "open", "--approved");
  assert.equal(row.code, 0, row.stderr);
  assert.equal(row.stdout, `${open}\topen\tP1\tbug\tmedium\t1\tREADME.md:1\t${input().title}\n`);
});

test("symlinked state and findings folders are refused on reads and writes without touching targets", () => {
  const outside = join(env.root, "outside");
  mkdirSync(outside);
  for (const path of [stateDir(repo), findingsDir(repo)]) {
    if (path === findingsDir(repo)) mkdirSync(stateDir(repo));
    symlinkSync(outside, path);
    assert.throws(() => addFinding(repo, input()), fails(1));
    assert.throws(() => listFindings(repo), fails(1));
    assert.throws(() => showFinding(repo, "f-000000000000"), fails(1));
    assert.deepEqual(readdirSync(outside), []);
    rmSync(stateDir(repo), { recursive: true });
  }
  writeFileSync(stateDir(repo), "not a directory");
  assert.throws(() => addFinding(repo, input()), fails(1));
  assert.throws(() => listFindings(repo), fails(1));
  assert.equal(readFileSync(stateDir(repo), "utf8"), "not a directory");
  rmSync(stateDir(repo));
  mkdirSync(stateDir(repo));
  writeFileSync(findingsDir(repo), "not a directory");
  assert.throws(() => listFindings(repo), fails(1));
});

test("stored filed resolutions require exactly a timestamp and a positive safe integer issue", () => {
  const { id } = addFinding(repo, input());
  const original = JSON.parse(readFileSync(stored(id), "utf8"));
  const at = original.createdAt;
  const resolution = { at, issue: 42 };
  for (const patch of [
    { state: "filed" },
    { state: "filed", resolution: { at } },
    { state: "filed", resolution: { issue: 42 } },
    { state: "filed", resolution: { ...resolution, at: "later" } },
    { state: "filed", resolution: { ...resolution, reason: "extra" } },
    { state: "filed", resolution: { ...resolution, commit: original.commit } },
    ...[null, "42", 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1].map((issue) => ({
      state: "filed",
      resolution: { at, issue },
    })),
    { state: "open", resolution },
    { state: "claimed", claim: { ...target(), at }, resolution },
    { state: "fixed", resolution: { ...resolution, commit: original.commit } },
    { state: "dismissed", resolution: { ...resolution, reason: "reviewed" } },
    { state: "stale", resolution },
  ]) {
    writeFileSync(stored(id), JSON.stringify({ ...original, ...patch }));
    assert.throws(() => showFinding(repo, id), fails(1), JSON.stringify(patch));
    assert.deepEqual(listFindings(repo), []);
  }
});

test("strict stored validation rejects corruption, extra fields and invalid state metadata", () => {
  const id = addFinding(repo, input()).id;
  const original = JSON.parse(readFileSync(stored(id), "utf8"));
  const secret = ["gh", "p_", "Ab01".repeat(9)].join("");
  for (const patch of [
    { version: 2 },
    { id: "f-000000000000" },
    { fingerprint: "0".repeat(64) },
    { anchor: "0".repeat(64) },
    { extra: true },
    { path: "elsewhere.md" },
    { commit: "bad" },
    { createdAt: "yesterday" },
    { postponedAt: null },
    { postponedAt: 123 },
    { postponedAt: "later" },
    { postponedAt: "2026-03-04T05:06:07Z" },
    { state: "unknown" },
    { approval: null },
    { approval: { priority: "P2" } },
    { approval: { at: original.createdAt } },
    { approval: { priority: "P3", at: original.createdAt } },
    { approval: { priority: "P1", at: "yesterday" } },
    { approval: { priority: "P0", at: original.createdAt, extra: true } },
    { line: 0 },
    { title: "" },
    { source: { ...original.source, extra: 1 } },
    { source: { kind: "groom", pass: "1" } },
    { claim: { ...target(), at: original.createdAt } },
    { state: "claimed" },
    { state: "claimed", claim: { ...target(), at: original.createdAt, extra: true } },
    ...[secret, "\u202e", "\u200b", "\u2028", "\u2029", "\n", "a".repeat(4096)].map((suffix) => ({
      state: "claimed",
      claim: { ...target(), worktree: join(env.root, suffix), at: original.createdAt },
    })),
    { state: "fixed" },
    { state: "fixed", resolution: { at: original.createdAt, commit: "bad" } },
    { state: "stale", resolution: { at: original.createdAt, reason: "extra" } },
    { resolution: { at: original.createdAt } },
    { state: "dismissed", resolution: { at: original.createdAt, reason: "" } },
    { orphaned: false },
    { seen: 1 },
  ]) {
    writeFileSync(stored(id), JSON.stringify({ ...original, ...patch }));
    const before = readFileSync(stored(id));
    assert.throws(() => showFinding(repo, id), fails(1));
    const skipped: string[] = [];
    assert.deepEqual(
      listFindings(repo, {}, (message) => skipped.push(message)),
      [],
    );
    assert.deepEqual(skipped, [`Skipped unreadable finding ${id}.`]);
    assert.throws(() => addFinding(repo, input()), fails(1));
    assert.throws(() => claimFindings(repo, [id], target()), fails(1));
    assert.throws(() => releaseFindings(repo, [id]), fails(1));
    assert.throws(() => resolveFindings(repo, [id], { stale: true }), fails(1));
    assert.deepEqual(readFileSync(stored(id)), before);
  }
  for (const bytes of [Buffer.from("{"), Buffer.from([0xff]), Buffer.alloc(1024 * 1024 + 1)]) {
    writeFileSync(stored(id), bytes);
    assert.throws(() => showFinding(repo, id), fails(1));
    const skipped: string[] = [];
    assert.deepEqual(
      listFindings(repo, {}, (message) => skipped.push(message)),
      [],
    );
    assert.deepEqual(skipped, [`Skipped unreadable finding ${id}.`]);
  }
  rmSync(stored(id));
  const outside = join(env.root, "record.json");
  writeFileSync(outside, JSON.stringify(original));
  symlinkSync(outside, stored(id));
  assert.throws(() => addFinding(repo, input()), fails(1));
  assert.throws(() => showFinding(repo, id), fails(1));
  assert.deepEqual(JSON.parse(readFileSync(outside, "utf8")), original);
});

test("list skips corrupt, symlinked and invalidly named records with diagnostics only on stderr", async () => {
  const valid = addFinding(repo, input()).id;
  const corrupt = addFinding(repo, input({ rule: "corrupt" })).id;
  const linked = addFinding(repo, input({ rule: "linked" })).id;
  const outside = join(env.root, "outside.json");
  const linkedBytes = readFileSync(stored(linked));
  writeFileSync(outside, linkedBytes);
  rmSync(stored(linked));
  symlinkSync(outside, stored(linked));
  writeFileSync(stored(corrupt), "{not json");
  const invalidName = `${["gh", "p_", "Ab01".repeat(9)].join("")}\n\u202e.json`;
  writeFileSync(join(findingsDir(repo), invalidName), "{}");
  const expected = [
    `Skipped unreadable finding ${corrupt}.`,
    `Skipped unreadable finding ${linked}.`,
    "Skipped a finding file with an invalid name.",
  ].sort();
  const skipped: string[] = [];
  const findings = listFindings(repo, {}, (message) => skipped.push(message));
  assert.deepEqual(findings, [showFinding(repo, valid)]);
  assert.deepEqual(skipped.sort(), expected);
  for (const flags of [[], ["--json"]]) {
    const result = await cli("list", ...flags);
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(result.stderr.trimEnd().split("\n").sort(), expected);
    if (flags.length) assert.deepEqual(JSON.parse(result.stdout), findings);
    else assert.equal(result.stdout, `${valid}\topen\t-\tbug\tmedium\t1\tREADME.md:1\t${input().title}\n`);
  }
  assert.equal(readFileSync(stored(corrupt), "utf8"), "{not json");
  assert.equal(lstatSync(stored(linked)).isSymbolicLink(), true);
  assert.deepEqual(readFileSync(outside), linkedBytes);
  assert.equal(existsSync(join(findingsDir(repo), invalidName)), true);
});

test("failed atomic rename removes its temp file and releases the lock", (t) => {
  const mocked = t.mock.method(fs, "renameSync", () => {
    throw new Error("synthetic write failure");
  });
  syncBuiltinESMExports();
  try {
    assert.throws(() => addFinding(repo, input()), fails(1));
  } finally {
    mocked.mock.restore();
    syncBuiltinESMExports();
  }
  assert.deepEqual(readdirSync(findingsDir(repo)), []);
  assert.equal(existsSync(join(stateDir(repo), "findings.lock")), false);
  assert.equal(addFinding(repo, input()).created, true);
});

test("the findings lock is non-reentrant and releases on error", () => {
  assert.throws(() => withStateLock(repo, () => withStateLock(repo, () => 1)), /re-entrant/);
  assert.throws(
    () =>
      withStateLock(repo, () => {
        throw new Error("failure");
      }),
    /failure/,
  );
  assert.deepEqual(readdirSync(stateDir(repo)), []);
  writeFileSync(join(stateDir(repo), "findings.lock"), `${deadPid()}\n`);
  assert.equal(
    withStateLock(repo, () => 3),
    3,
  );
  assert.deepEqual(readdirSync(stateDir(repo)), []);
});

test("a busy findings lock reports its name and exits 69", (t) => {
  mkdirSync(stateDir(repo));
  writeFileSync(join(stateDir(repo), "findings.lock"), `${process.pid}\n`);
  let now = 0;
  const mocked = t.mock.method(Date, "now", () => (now += 31_000));
  try {
    assert.throws(() => withStateLock(repo, () => 1), {
      code: 69,
      message: "Another bin/wt or bin/findings call holds the findings lock. Try again in a moment.",
    });
  } finally {
    mocked.mock.restore();
  }
  assert.deepEqual(readdirSync(stateDir(repo)), ["findings.lock"]);
});

test("list waits for the findings lock when the findings folder exists", (t) => {
  const id = addFinding(repo, input()).id;
  const before = readFileSync(stored(id));
  const lock = join(stateDir(repo), "findings.lock");
  const content = `${process.pid}\n`;
  writeFileSync(lock, content);
  let now = 0;
  const mocked = t.mock.method(Date, "now", () => (now += 31_000));
  try {
    assert.throws(
      () => listFindings(repo),
      (error) =>
        error instanceof WtError &&
        error.code === 69 &&
        error.message === "Another bin/wt or bin/findings call holds the findings lock. Try again in a moment.",
    );
  } finally {
    mocked.mock.restore();
  }
  assert.equal(showFinding(repo, id).state, "open");
  assert.deepEqual(readFileSync(stored(id)), before);
  assert.equal(readFileSync(lock, "utf8"), content);
  assert.deepEqual(readdirSync(stateDir(repo)).sort(), ["findings", "findings.lock"]);
});

test("a symlinked findings lock is never read through or reaped", (t) => {
  mkdirSync(stateDir(repo));
  const lock = join(stateDir(repo), "findings.lock");
  const outside = join(env.root, "outside-lock");
  const content = `${deadPid()}\n`;
  writeFileSync(outside, content);
  symlinkSync(outside, lock);
  let now = 0;
  const clock = t.mock.method(Date, "now", () => (now += 31_000));
  const read = t.mock.method(fs, "readSync");
  syncBuiltinESMExports();
  try {
    assert.throws(() => withStateLock(repo, () => assert.fail("must not run")), fails(69));
    assert.equal(read.mock.callCount(), 0);
  } finally {
    clock.mock.restore();
    read.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(lstatSync(lock).isSymbolicLink(), true);
  assert.equal(readFileSync(outside, "utf8"), content);
  assert.deepEqual(readdirSync(stateDir(repo)), ["findings.lock"]);
});

test("a FIFO findings lock times out without blocking", async (t) => {
  const mkfifo = env.realPath
    .split(delimiter)
    .filter(Boolean)
    .map((dir) => join(dir, "mkfifo"))
    .find(existsSync);
  if (!mkfifo) return t.skip("mkfifo is unavailable");
  mkdirSync(stateDir(repo));
  const lock = join(stateDir(repo), "findings.lock");
  const made = spawnSync(mkfifo, [lock], { encoding: "utf8", timeout: 5000 });
  assert.equal(made.status, 0, made.stderr);
  const script = `
    import { withStateLock } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, "registry.ts")).href)};
    let now = 0;
    Date.now = () => (now += 31_000);
    try {
      withStateLock(${JSON.stringify(repo)}, () => { throw new Error("must not run"); });
    } catch (error) {
      process.stderr.write(error.message + "\\n");
      process.exitCode = error.code ?? 1;
    }
  `;
  const result = await runWt(process.execPath, ["--input-type=module", "-e", script], {
    cwd: fx.main,
    timeoutMs: 5000,
  });
  assert.equal(result.code, 69, result.stderr);
  assert.equal(result.stderr, "Another bin/wt or bin/findings call holds the findings lock. Try again in a moment.\n");
  assert.equal(lstatSync(lock).isFIFO(), true);
  assert.deepEqual(readdirSync(stateDir(repo)), ["findings.lock"]);
});

test("nonregular, oversized and malformed findings locks are left alone", (t) => {
  mkdirSync(stateDir(repo));
  const lock = join(stateDir(repo), "findings.lock");
  const pid = deadPid();
  for (const content of [null, `${pid}${" ".repeat(64)}`, `${pid}garbage`, "0", "9007199254740992", ""]) {
    if (content === null) mkdirSync(lock);
    else writeFileSync(lock, content);
    let now = 0;
    const mocked = t.mock.method(Date, "now", () => (now += 31_000));
    try {
      assert.throws(() => withStateLock(repo, () => assert.fail("must not run")), fails(69));
    } finally {
      mocked.mock.restore();
    }
    if (content === null) assert.equal(lstatSync(lock).isDirectory(), true);
    else assert.equal(readFileSync(lock, "utf8"), content);
    assert.deepEqual(readdirSync(stateDir(repo)), ["findings.lock"]);
    rmSync(lock, { recursive: true });
  }
});

test("withStateLock rejects symlinked and non-directory state before calling back", () => {
  const outside = join(env.root, "outside");
  mkdirSync(outside);
  symlinkSync(outside, stateDir(repo));
  assert.throws(() => withStateLock(repo, () => assert.fail("must not run")), fails(1));
  assert.deepEqual(readdirSync(outside), []);
  rmSync(stateDir(repo));
  writeFileSync(stateDir(repo), "file");
  assert.throws(() => withStateLock(repo, () => assert.fail("must not run")), fails(1));
});

test("missing git is unavailable and does not create a finding", async () => {
  rmSync(join(env.fakeBin, "git"));
  assert.throws(() => addFinding(repo, input()), fails(69));
  assert.equal(existsSync(findingsDir(repo)), false);
  assert.equal((await cli("list")).code, 69);
});

test("bin/findings help lists every registry and fixer command", async () => {
  const result = await cli("help");
  assert.equal(result.code, 0, result.stderr);
  const lines = result.stdout.split("\n").map((line) => line.trim());
  for (const usage of [
    "add --file <file>",
    "list [--state <s>] [--kind <k>] [--path <p>] [--approved] [--json]",
    "show <id>",
    "repeat <id>",
    "approve <id>... --priority P0|P1|P2",
    "postpone <id>...",
    "release <id>...",
    "resolve <id>... (--fixed <sha> | --filed <issue> | --dismissed <reason> | --stale) [--if-open]",
    "spawn <id,id> --slug <slug> [--model <m>] [--effort <e>]",
    "Exit codes:",
  ]) {
    assert.ok(
      lines.some((line) => line.startsWith(usage)),
      usage,
    );
  }
  assert.equal(lines.filter((line) => line.includes("--slug")).length, 1);
  assert.match(result.stdout, /add .*\s+Follow-ups and retro notes may omit path and line/);
  assert.match(result.stdout, /repeat <id>.*3 if this branch already counted/);
  assert.match(result.stdout, /list .*\s+--approved selects approved code findings in any state/);
  assert.match(result.stdout, /postpone <id>.*record when the owner put open findings aside for later/);
  assert.match(result.stdout, /resolve .*\s+--filed records the GitHub issue number/);
  assert.match(result.stdout, /--if-open .*claimed, resolved or approved/);
  assert.ok(result.stdout.split("\n").every((line) => line.length <= 120));
  assert.doesNotMatch(result.stdout, /\b(?:groom|page|skip)\b/);
  for (const args of [[], ["--help"], ["-h"]]) assert.deepEqual(await cli(...args), result);
});

test("bin/findings rejects unknown subcommands with exit 2", async () => {
  for (const sub of ["unknown", "toString", "groom", "page", "skip"]) {
    assert.deepEqual(await cli(sub), { code: 2, stdout: "", stderr: "Unknown subcommand. Run bin/findings help.\n" });
  }
  assert.equal(existsSync(stateDir(repo)), false);
});

test("bin/findings lists through a symlink chain", async () => {
  const id = addFinding(repo, input()).id;
  const direct = await cli("list", "--json");
  assert.equal(direct.code, 0, direct.stderr);
  assert.deepEqual(JSON.parse(direct.stdout), [showFinding(repo, id)]);
  const link = join(env.root, "findings-link");
  const second = join(env.root, "second-link");
  symlinkSync(join(fx.main, "bin/findings"), link);
  symlinkSync("findings-link", second);
  for (const path of [link, second]) {
    const result = await runWt(path, ["list", "--json"], {
      cwd: fx.main,
      env: { PATH: `${env.fakeBin}${delimiter}${env.realPath}` },
    });
    assert.deepEqual(result, direct);
  }
});

test("bin/wt rejects the former findings commands without claiming or creating a worktree", async () => {
  const id = addFinding(repo, input()).id;
  const before = readFileSync(stored(id));
  const wt = join(fx.main, "bin/wt");
  for (const args of [
    ["findings", "list"],
    ["groom", "next"],
    ["spawn", "--findings", id, "--slug", "x"],
  ]) {
    const result = await runWt(wt, args, { cwd: fx.main });
    assert.equal(result.code, 2, result.stderr);
    assert.match(result.stderr, args[0] === "spawn" ? /Unknown option --findings/ : /Unknown subcommand/);
    assert.deepEqual(readFileSync(stored(id)), before);
    assert.deepEqual(readdirSync(stateDir(repo)), ["findings"]);
    assert.equal(existsSync(repo.worktreesDir), false);
    assert.equal(gitIn(fx.main, "branch", "--list", "recense-*"), "");
  }
});
