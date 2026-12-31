import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, join, relative } from "node:path";
import { test } from "node:test";
import { assertRecenseEnv, readApproval, recenseProgram, recheckApproval, reportHashOnlySides } from "./approval.ts";
import { reviewDiffDigest } from "./digest.ts";
import { runBytes } from "./proc.ts";
import { type Repo, resolveRepo } from "./repo.ts";
import {
  approvedReview,
  commitFile,
  fakeCalls,
  fixtureReviewDiff,
  gitIn,
  installFake,
  installFakeRecense,
  makeFixture,
  makeTestEnv,
  runWt,
  scriptedAddition,
  type TestEnv,
} from "./test-support.ts";

const sha = "a".repeat(40);
const branch = "feat-a";
const anotherId = "face0000-0000-4000-8000-000000000002";
const approved = approvedReview(branch, sha);
const stale = { ...approved, newest: { revision: 2, head: "b".repeat(40) } };
const published = { ...approved, state: "open", approved: null };
const otherBranch = { ...approved, branch: "feat-b" };
// A synthetic 1x1 PNG.
const png = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c63f8cfc0000003010100c9fe92ef0000000049454e44ae426082",
  "hex",
);

function scenario(fn: (env: TestEnv, repo: Repo) => void): void {
  const env = makeTestEnv({ ports: false });
  try {
    gitIn(env.root, "init", "--quiet", "repo");
    fn(env, resolveRepo(join(env.root, "repo")));
  } finally {
    env.cleanup();
  }
}

test("approval matches added, deleted, edited and renamed paths, symlink, PNG and gitlink sides", () =>
  scenario((env, repo) => {
    const cwd = repo.mainRoot;
    for (const name of ["remove", "modify", "before"]) writeFileSync(join(cwd, name), name);
    gitIn(cwd, "add", ".");
    gitIn(cwd, "commit", "-qm", "base");
    const base = gitIn(cwd, "rev-parse", "HEAD");
    gitIn(cwd, "update-ref", "refs/remotes/origin/main", base);
    rmSync(join(cwd, "remove"));
    renameSync(join(cwd, "before"), join(cwd, "after"));
    writeFileSync(join(cwd, "modify"), "modified");
    writeFileSync(join(cwd, "added"), "added");
    writeFileSync(join(cwd, "picture.png"), png);
    symlinkSync("added", join(cwd, "link"));
    gitIn(cwd, "add", "-A");
    gitIn(cwd, "update-index", "--add", "--cacheinfo", `160000,${base},submodule`);
    gitIn(cwd, "commit", "-qm", "change");
    const head = gitIn(cwd, "rev-parse", "HEAD");
    const diff = fixtureReviewDiff(cwd, base, head);
    assert.equal(diff.files, 8);
    const item = approvedReview(branch, head, diff);
    const mismatch = {
      ...approvedReview(branch, head, { ...diff, digest: "0".repeat(64), hashDigest: "0".repeat(64) }),
      id: anotherId,
    };
    installFakeRecense(env, head, [
      published,
      stale,
      { ...item, branch: "feat-b", answerWaiting: true },
      mismatch,
      item,
    ]);
    assert.deepEqual(readApproval(repo, branch, head, "origin/main"), {
      ok: true,
      reviewId: item.id,
      revision: 1,
      hashOnlyNewPaths: [],
    });
    assert.deepEqual(fakeCalls(env, "recense"), [["ls", "--json", "--head", head]]);
  }));

test("approval hashes the literal line for a single added file", () =>
  scenario((env, repo) => {
    const cwd = repo.mainRoot;
    gitIn(cwd, "commit", "--allow-empty", "-qm", "base");
    const base = gitIn(cwd, "rev-parse", "HEAD");
    gitIn(cwd, "update-ref", "refs/remotes/origin/main", base);
    const head = commitFile(cwd, "one", "abc");
    // SHA-256("abc"), as lowercase hex in the literal UTF-8 line.
    const line = Buffer.from("one\tnew\tba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad\n");
    const digest = createHash("sha256").update(line).digest("hex");
    const item = approvedReview(branch, head, { files: 1, digest, hashOnly: [] });
    const lookup = () => readApproval(repo, branch, head, "origin/main");
    installFakeRecense(env, head, [item]);
    assert.deepEqual(lookup(), { ok: true, reviewId: item.id, revision: 1, hashOnlyNewPaths: [] });
    assert.deepEqual(reviewDiffDigest(repo, base, base), {
      digest: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      withoutContent: null,
      binaryOrLargeSides: new Set(),
    });

    const older = { ...approvedReview(branch, head, { files: 1, digest }), id: anotherId };
    installFakeRecense(env, head, [older]);
    assert.deepEqual(lookup(), { ok: true, reviewId: older.id, revision: 1, hashOnlyNewPaths: [] });
    for (const [diff, reason] of [
      [{ files: 0, digest }, "the approved revision shows no diff"],
      [
        { files: 1, digest: "0".repeat(64) },
        "the approved revision shows a different diff than this commit has against origin/main",
      ],
    ] as const) {
      installFakeRecense(env, head, [approvedReview(branch, head, diff)]);
      assert.deepEqual(lookup(), { ok: false, reason });
    }
  }));

test("the review digest rejects failed Git reads and malformed raw or batch output", () =>
  scenario((env, repo) => {
    rmSync(join(env.fakeBin, "git"));
    const { raw, batch } = scriptedAddition;
    const base = "b".repeat(40);
    const digest = () => reviewDiffDigest(repo, base, sha);
    const failDiff = { code: 69, message: `Could not read the diff for ${sha}.` };
    for (const reply of [
      { code: 1 },
      { stdout: raw.slice(0, -1) },
      { stdout: raw.slice(0, raw.indexOf("\0") + 1) },
      { stdout: raw.replace(" A\0", " R100\0") },
      { stdout: raw.replace("100644", "invalid") },
      { stdout: `${raw}trailing` },
    ]) {
      installFake(env, "git", [{ match: ["diff-tree"], ...reply }]);
      assert.throws(digest, failDiff);
    }
    for (const reply of [
      { code: 1 },
      { stdout: batch.replace("blob 0", "missing") },
      { stdout: batch.replace("blob", "tree") },
      { stdout: batch.replace(/^[0-9a-f]+/, base) },
      { stdout: batch.replace("blob 0", "blob 2") },
      { stdout: batch.slice(0, -1) },
      { stdout: `${batch}\n` },
    ]) {
      installFake(env, "git", [
        { match: ["diff-tree"], stdout: raw },
        { match: ["cat-file", "--batch"], ...reply },
      ]);
      assert.throws(digest, { code: 69, message: `Could not read the blobs for ${sha}.` });
    }
  }));

test("approval refuses a waiting answer on the branch, preferring the candidate's id and kind", () =>
  scenario((env, repo) => {
    const other = { ...published, id: anotherId, answerWaiting: true, answerKind: "go" };
    installFakeRecense(env, sha, [other]);
    assert.deepEqual(readApproval(repo, branch, sha, "origin/main"), {
      ok: false,
      reason: `an owner answer is waiting in review ${other.id}`,
      waitingAnswer: "go",
    });
    for (const answerWaiting of [false, true]) {
      installFakeRecense(env, sha, [
        other,
        { ...approved, answerWaiting, answerKind: answerWaiting ? "approve" : null },
      ]);
      assert.deepEqual(readApproval(repo, branch, sha, "origin/main"), {
        ok: false,
        reason: `an owner answer is waiting in review ${answerWaiting ? approved.id : other.id}`,
        waitingAnswer: answerWaiting ? "approve" : "go",
      });
    }
  }));

test("approval requires the waiting state on every matching branch review and the diff on every candidate", () =>
  scenario((env, repo) => {
    const lookup = () => readApproval(repo, branch, sha, "origin/main");
    const waiting = { ...approved, answerWaiting: true };
    for (const source of ["on PATH", "in RECENSE_BIN"]) {
      if (source === "in RECENSE_BIN") process.env.RECENSE_BIN = join(env.fakeBin, "recense");
      for (const item of [
        { ...approved, answerWaiting: undefined },
        { ...published, answerWaiting: undefined },
        { ...approved, approved: { revision: 1, head: sha } },
      ]) {
        installFakeRecense(env, sha, [waiting, item]);
        assert.throws(lookup, {
          code: 69,
          message: `The recense ${source} is too old to report approved diffs and waiting answers; it needs 0.20.0 or later. Update it.`,
        });
      }
    }
    for (const item of [
      { ...approved, answerWaiting: null },
      { ...published, answerWaiting: null },
      { ...approved, approved: { ...approved.approved, diff: null } },
    ]) {
      installFakeRecense(env, sha, [approved, { ...item, id: anotherId }]);
      assert.throws(lookup, {
        code: 69,
        message: `recense did not report the approved diff or a waiting answer for review ${anotherId}: its server or hub predates 0.20.0, or this is a local copy of a review that moved to a hub. Update recense, or check the review on its hub.`,
      });
      installFakeRecense(env, sha, [item, waiting]);
      assert.deepEqual(lookup(), {
        ok: false,
        reason: `an owner answer is waiting in review ${waiting.id}`,
        waitingAnswer: "unknown",
      });
    }
  }));

test("the approval recheck needs the waiting state on the matching branch and head but skips the diff", () =>
  scenario((env, repo) => {
    const item = { ...approved, approved: { revision: 1, head: sha } };
    const recheck = () => recheckApproval(repo, branch, sha, { reviewId: item.id, revision: 1 });
    installFakeRecense(env, sha, [
      item,
      { ...otherBranch, answerWaiting: true },
      { ...approvedReview(branch, "b".repeat(40)), answerWaiting: true },
    ]);
    assert.deepEqual(recheck(), { ok: true });
    const other = { ...published, id: anotherId };
    installFakeRecense(env, sha, [{ ...other, answerWaiting: true }]);
    assert.deepEqual(recheck(), {
      ok: false,
      reason: `an owner answer is waiting in review ${anotherId}`,
      waitingAnswer: "unknown",
    });
    installFakeRecense(env, sha, [{ ...other, answerWaiting: null }]);
    assert.throws(recheck, {
      code: 69,
      message: `recense did not report the approved diff or a waiting answer for review ${anotherId}: its server or hub predates 0.20.0, or this is a local copy of a review that moved to a hub. Update recense, or check the review on its hub.`,
    });
    installFakeRecense(env, sha, [{ ...other, answerWaiting: undefined }]);
    assert.throws(recheck, {
      code: 69,
      message:
        "The recense on PATH is too old to report approved diffs and waiting answers; it needs 0.20.0 or later. Update it.",
    });
  }));

test("the approval recheck requires the gate's review and revision", () =>
  scenario((env, repo) => {
    const revision = { ...approved.approved, revision: 2 };
    const other = { ...approved, id: anotherId };
    for (const [items, reason] of [
      [[], "no review of this commit"],
      [[published], "published, not approved"],
      [[stale], "a newer revision was published after the approval"],
      [
        [{ ...approved, approved: revision, newest: revision }],
        "the approved revision changed after the approval check",
      ],
      [[other], "no review of this commit"],
      [[otherBranch, other], "the review of this commit names another branch"],
      [[{ ...other, branch: "feat-b" }], "no review of this commit"],
    ] as const) {
      installFakeRecense(env, sha, [...items]);
      assert.deepEqual(recheckApproval(repo, branch, sha, { reviewId: approved.id, revision: 1 }), {
        ok: false,
        reason,
      });
    }
  }));

test("approval refuses all-zero-file candidates before looking up the unavailable commit", () =>
  scenario((env, repo) => {
    installFakeRecense(env, sha, [approved, { ...approved, id: anotherId }]);
    assert.deepEqual(readApproval(repo, branch, sha, "main"), {
      ok: false,
      reason: "the approved revision shows no diff",
    });
  }));

test("an unknown waiting state takes precedence over an absent approval or unknown approved diff", () =>
  scenario((env, repo) => {
    const unknownWaiting = { ...published, id: anotherId, answerWaiting: null };
    const unknownDiff = { ...approved, approved: { ...approved.approved, diff: null } };
    for (const items of [[unknownWaiting], [unknownDiff, unknownWaiting]]) {
      installFakeRecense(env, sha, items);
      assert.throws(() => readApproval(repo, branch, sha, "main"), {
        code: 69,
        message: `recense did not report the approved diff or a waiting answer for review ${anotherId}: its server or hub predates 0.20.0, or this is a local copy of a review that moved to a hub. Update recense, or check the review on its hub.`,
      });
    }
  }));

test("approval requires the local commit and its merge base for a candidate with a diff", () =>
  scenario((env, repo) => {
    installFakeRecense(env, sha, [approvedReview(branch, sha, scriptedAddition.diff)]);
    assert.throws(() => readApproval(repo, branch, sha, "main"), {
      code: 69,
      message: `The commit ${sha} is not available locally. Run bin/wt fetch.`,
    });
    const head = commitFile(repo.mainRoot, "one", "one");
    installFakeRecense(env, head, [approvedReview(branch, head, scriptedAddition.diff)]);
    assert.throws(() => readApproval(repo, branch, head, "origin/main"), {
      code: 69,
      message: `bin/wt found no merge base of ${head} with origin/main.`,
    });
  }));

test("approval refuses paths rejected by FilePath or strict UTF-8 decoding", () =>
  scenario((env, repo) => {
    const cwd = repo.mainRoot;
    const base = commitFile(cwd, "file", "blob");
    gitIn(cwd, "update-ref", "refs/remotes/origin/main", base);
    const oid = gitIn(cwd, "rev-parse", "HEAD:file");
    for (const name of [Buffer.from("bad\\name"), Buffer.from([0xff]), Buffer.from("\ufeffname")]) {
      const input = Buffer.concat([Buffer.from(`100644 blob ${oid}\t`), name, Buffer.from([0])]);
      const tree = runBytes("git", ["mktree", "-z"], { cwd, input });
      assert.equal(tree.code, 0, tree.stderr);
      const head = gitIn(cwd, "commit-tree", tree.stdout.toString().trim(), "-p", base, "-m", "path");
      installFakeRecense(env, head, [approvedReview(branch, head, scriptedAddition.diff)]);
      assert.deepEqual(readApproval(repo, branch, head, "origin/main"), {
        ok: false,
        reason: "this commit's diff cannot match a recense revision: it has a path recense cannot show",
      });
    }
  }));

for (const [kind, bytes] of [
  ["text", "deleted text\n"],
  ["binary", "deleted\0bytes"],
] as const) {
  test(`approval checks a deleted ${kind} file listed by its old hash`, () =>
    scenario((env, repo) => {
      const cwd = repo.mainRoot;
      const path = "deleted.dat";
      const base = commitFile(cwd, path, bytes);
      gitIn(cwd, "update-ref", "refs/remotes/origin/main", base);
      gitIn(cwd, "rm", "--", path);
      gitIn(cwd, "commit", "-qm", "delete file");
      const head = gitIn(cwd, "rev-parse", "HEAD");
      const diff = fixtureReviewDiff(cwd, base, head);
      const item = approvedReview(branch, head, {
        ...diff,
        digest: createHash("sha256").update(`${path}\told\tbinary\n`).digest("hex"),
        hashOnly: [{ path, side: "old" }],
      });
      installFakeRecense(env, head, [item]);
      const result = readApproval(repo, branch, head, "origin/main");
      if (kind === "binary") {
        assert.deepEqual(result, { ok: true, reviewId: item.id, revision: 1, hashOnlyNewPaths: [] });
      } else {
        assert.deepEqual(result, {
          ok: false,
          reason:
            'the approved revision shows "deleted.dat" without its bytes, but its old side in this commit is text of at most 1 MiB',
        });
      }
    }));
}

test("a matching hashDigest requires the list of sides approved by hash", () =>
  scenario((env, repo) => {
    const cwd = repo.mainRoot;
    const base = commitFile(cwd, "base", "base");
    gitIn(cwd, "update-ref", "refs/remotes/origin/main", base);
    const head = commitFile(cwd, "file.dat", "bytes\0");
    const reported = fixtureReviewDiff(cwd, base, head);
    const { files, digest, hashDigest } = reported;
    const lookup = () => readApproval(repo, branch, head, "origin/main");
    const incomplete = { ...approvedReview(branch, head, { files, digest, hashDigest }), id: anotherId };
    installFakeRecense(env, head, [approvedReview(branch, head, reported), incomplete]);
    assert.throws(lookup, { code: 69, message: "recense returned a review list bin/wt cannot read." });
    installFakeRecense(env, head, [approvedReview(branch, head, { files, digest })]);
    assert.deepEqual(lookup(), {
      ok: false,
      reason:
        'the approved revision shows a different diff than this commit has against origin/main; a binary or large file such as "file.dat" matches only when recense recorded a hash for each of its unshown sides; update recense to one that reports hashDigest',
    });
  }));

for (const [path, content] of [
  ["scripts/x.dat", "script\0bytes"],
  [".github/big.yml", "x".repeat(1_048_577)],
  [".Claude/hooks/x.dat", "hook\0bytes"],
  ["apps/x/.github/big.yml", "x".repeat(1_048_577)],
  ["BIN/tool.dat", "tool\0bytes"],
] as const) {
  test(`approval refuses a hash-only new side at ${path}`, () =>
    scenario((env, repo) => {
      const cwd = repo.mainRoot;
      const base = commitFile(cwd, "base", "base");
      gitIn(cwd, "update-ref", "refs/remotes/origin/main", base);
      const head = commitFile(cwd, path, content);
      installFakeRecense(env, head, [approvedReview(branch, head, fixtureReviewDiff(cwd, base, head))]);
      assert.deepEqual(readApproval(repo, branch, head, "origin/main"), {
        ok: false,
        reason: `the approved revision shows "${path}" without its bytes, and bin/wt never merges an unshown file under the harness paths`,
      });
    }));
}

test("a rename to a binary file cannot justify hiding the text at the old path", () =>
  scenario((env, repo) => {
    const cwd = repo.mainRoot;
    const common = "retained line\n".repeat(200);
    const base = commitFile(cwd, "old.txt", common);
    gitIn(cwd, "update-ref", "refs/remotes/origin/main", base);
    renameSync(join(cwd, "old.txt"), join(cwd, "new.dat"));
    writeFileSync(join(cwd, "new.dat"), `\0\n${common}`);
    gitIn(cwd, "add", "-A");
    gitIn(cwd, "commit", "-qm", "rename text file and add binary bytes");
    const head = gitIn(cwd, "rev-parse", "HEAD");
    const diff = fixtureReviewDiff(cwd, base, head);
    assert.equal(diff.files, 2);
    const item = approvedReview(branch, head, {
      files: 1,
      digest: createHash("sha256").update("new.dat\tnew\tbinary\nold.txt\told\tbinary\n").digest("hex"),
      hashDigest: diff.hashDigest,
      hashOnly: [
        { path: "new.dat", side: "new" },
        { path: "old.txt", side: "old" },
      ],
    });
    installFakeRecense(env, head, [item]);
    assert.deepEqual(readApproval(repo, branch, head, "origin/main"), {
      ok: false,
      reason:
        'the approved revision shows "old.txt" without its bytes, but its old side in this commit is text of at most 1 MiB',
    });
  }));

for (const [flag, hiddenBytes] of [
  ["binary", "old\0data"],
  ["oversized", "x".repeat(1_048_577)],
] as const) {
  test(`approval refuses a ${flag} file whose new side is unshown text of exactly 1 MiB`, () =>
    scenario((env, repo) => {
      const cwd = repo.mainRoot;
      const base = commitFile(cwd, "data.dat", hiddenBytes);
      gitIn(cwd, "update-ref", "refs/remotes/origin/main", base);
      const head = commitFile(cwd, "data.dat", "x".repeat(1_048_576));
      const diff = fixtureReviewDiff(cwd, base, head, { legacy: true });
      const oldHash = createHash("sha256").update(hiddenBytes).digest("hex");
      assert.deepEqual(diff, {
        files: 1,
        digest: createHash("sha256").update(`data.dat\tnew\t${flag}\ndata.dat\told\t${flag}\n`).digest("hex"),
        hashDigest: createHash("sha256").update(`data.dat\tnew\t${flag}\ndata.dat\told\t${oldHash}\n`).digest("hex"),
        hashOnly: [{ path: "data.dat", side: "old" }],
      });
      installFakeRecense(env, head, [approvedReview(branch, head, diff)]);
      assert.deepEqual(readApproval(repo, branch, head, "origin/main"), {
        ok: false,
        reason:
          'the approved revision shows a different diff than this commit has against origin/main; a binary or large file such as "data.dat" matches only when recense recorded a hash for each of its unshown sides',
      });
      const shown = fixtureReviewDiff(cwd, base, head);
      assert.deepEqual(shown.hashOnly, [{ path: "data.dat", side: "old" }]);
      const item = approvedReview(branch, head, shown);
      installFakeRecense(env, head, [item]);
      assert.deepEqual(readApproval(repo, branch, head, "origin/main"), {
        ok: true,
        reviewId: item.id,
        revision: 1,
        hashOnlyNewPaths: [],
      });
    }));

  test(`approval accepts a shown old text side next to a ${flag} new side`, () =>
    scenario((env, repo) => {
      const cwd = repo.mainRoot;
      const path = "data.dat";
      const base = commitFile(cwd, path, "before\n");
      gitIn(cwd, "update-ref", "refs/remotes/origin/main", base);
      const head = commitFile(cwd, path, hiddenBytes);
      const diff = fixtureReviewDiff(cwd, base, head);
      assert.deepEqual(diff.hashOnly, [{ path, side: "new" }]);
      const item = approvedReview(branch, head, diff);
      installFakeRecense(env, head, [item]);
      assert.deepEqual(readApproval(repo, branch, head, "origin/main"), {
        ok: true,
        reviewId: item.id,
        revision: 1,
        hashOnlyNewPaths: [path],
      });
    }));
}

test("approval accepts both hashes for text growing past 1 MiB at the same path and refuses hidden new text", () =>
  scenario((env, repo) => {
    const cwd = repo.mainRoot;
    const base = commitFile(cwd, "large.txt", "short text");
    gitIn(cwd, "update-ref", "refs/remotes/origin/main", base);
    writeFileSync(join(cwd, "small.txt"), "x".repeat(1_048_576));
    writeFileSync(join(cwd, "large.txt"), "x".repeat(1_048_577));
    gitIn(cwd, "add", "-A");
    gitIn(cwd, "commit", "-qm", "change both files");
    const head = gitIn(cwd, "rev-parse", "HEAD");
    const diff = fixtureReviewDiff(cwd, base, head, { legacy: true });
    assert.deepEqual(diff.hashOnly, [
      { path: "large.txt", side: "new" },
      { path: "large.txt", side: "old" },
    ]);
    const valid = approvedReview(branch, head, diff);
    const hiddenText = { ...diff, hashOnly: [...diff.hashOnly, { path: "small.txt", side: "new" as const }] };
    const invalid = { ...approvedReview(branch, head, hiddenText), id: anotherId };
    installFakeRecense(env, head, [invalid]);
    assert.deepEqual(readApproval(repo, branch, head, "origin/main"), {
      ok: false,
      reason:
        'the approved revision shows "small.txt" without its bytes, but its new side in this commit is text of at most 1 MiB',
    });
    installFakeRecense(env, head, [invalid, valid]);
    assert.deepEqual(readApproval(repo, branch, head, "origin/main"), {
      ok: true,
      reviewId: valid.id,
      revision: 1,
      hashOnlyNewPaths: ["large.txt"],
    });
  }));

test("approval accepts both hashes for an edit with both sides over 25 MiB", () =>
  scenario((env, repo) => {
    const cwd = repo.mainRoot;
    const path = "large.dat";
    const base = commitFile(cwd, path, "x".repeat(26_214_401));
    gitIn(cwd, "update-ref", "refs/remotes/origin/main", base);
    const head = commitFile(cwd, path, "y".repeat(26_214_401));
    const diff = fixtureReviewDiff(cwd, base, head);
    assert.deepEqual(diff.hashOnly, [
      { path, side: "new" },
      { path, side: "old" },
    ]);
    const item = approvedReview(branch, head, diff);
    installFakeRecense(env, head, [item]);
    assert.deepEqual(readApproval(repo, branch, head, "origin/main"), {
      ok: true,
      reviewId: item.id,
      revision: 1,
      hashOnlyNewPaths: [path],
    });
  }));

test("approval quotes a printable, length-limited path when a binary or large side may explain a mismatch", () =>
  scenario((env, repo) => {
    const cwd = repo.mainRoot;
    gitIn(cwd, "commit", "--allow-empty", "-qm", "base");
    for (const [path, shown, content] of [
      ["map-海🌊.dat", "map-??.dat", "binary\0data"],
      ['a"b`c.dat', "a?b?c.dat", "binary\0data"],
      [`${"a".repeat(117)}.txt`, `${"a".repeat(117)}...`, "x".repeat(1_048_577)],
    ] as const) {
      const base = gitIn(cwd, "rev-parse", "HEAD");
      gitIn(cwd, "update-ref", "refs/remotes/origin/main", base);
      const reviewed = commitFile(cwd, path, content);
      const diff = fixtureReviewDiff(cwd, base, reviewed);
      const item = approvedReview(branch, reviewed, diff);
      installFakeRecense(env, reviewed, [item]);
      assert.deepEqual(readApproval(repo, branch, reviewed, "origin/main"), {
        ok: true,
        reviewId: item.id,
        revision: 1,
        hashOnlyNewPaths: [path],
      });
      const head = commitFile(cwd, path, `${content}changed`);
      installFakeRecense(env, head, [approvedReview(branch, head, diff)]);
      assert.deepEqual(readApproval(repo, branch, head, "origin/main"), {
        ok: false,
        reason: `the approved revision shows a different diff than this commit has against origin/main; a binary or large file such as "${shown}" matches only when recense recorded a hash for each of its unshown sides`,
      });
      assert.deepEqual(reviewDiffDigest(repo, base, head), {
        digest: fixtureReviewDiff(cwd, base, head).hashDigest,
        withoutContent: path,
        binaryOrLargeSides: new Set([`${path}\tnew`]),
      });
    }
  }));

test("a binary PNG passes with matching bytes and is named first on a mismatch even when its blob is reused", () =>
  scenario((env, repo) => {
    const cwd = repo.mainRoot;
    const base = commitFile(cwd, "b.svg", "<svg></svg>");
    gitIn(cwd, "update-ref", "refs/remotes/origin/main", base);
    rmSync(join(cwd, "b.svg"));
    writeFileSync(join(cwd, "a.PNG"), png);
    writeFileSync(join(cwd, "c.png"), png);
    gitIn(cwd, "add", "-A");
    gitIn(cwd, "commit", "-qm", "shared blob");
    const head = gitIn(cwd, "rev-parse", "HEAD");
    const diff = fixtureReviewDiff(cwd, base, head);
    const item = approvedReview(branch, head, diff);
    installFakeRecense(env, head, [item]);
    assert.deepEqual(readApproval(repo, branch, head, "origin/main"), {
      ok: true,
      reviewId: item.id,
      revision: 1,
      hashOnlyNewPaths: [],
    });
    installFakeRecense(env, head, [
      approvedReview(branch, head, { ...diff, digest: "0".repeat(64), hashDigest: "0".repeat(64) }),
    ]);
    assert.deepEqual(readApproval(repo, branch, head, "origin/main"), {
      ok: false,
      reason:
        'the approved revision shows a different diff than this commit has against origin/main; a binary or large file such as "a.PNG" matches only when recense recorded a hash for each of its unshown sides',
    });
  }));

test("approval matches mixed PNG and SVG text sides with only their hidden sides recorded", () =>
  scenario((env, repo) => {
    const cwd = repo.mainRoot;
    writeFileSync(join(cwd, "after.png"), "before\n");
    writeFileSync(join(cwd, "before.png"), png);
    gitIn(cwd, "add", "--", "before.png", "after.png");
    const base = commitFile(cwd, "icon.svg", `<svg>${" ".repeat(1_048_576)}</svg>`);
    gitIn(cwd, "update-ref", "refs/remotes/origin/main", base);
    writeFileSync(join(cwd, "after.png"), png);
    writeFileSync(join(cwd, "before.png"), "after\n");
    gitIn(cwd, "add", "--", "before.png", "after.png");
    const head = commitFile(cwd, "icon.svg", "<svg/>");
    const diff = fixtureReviewDiff(cwd, base, head);
    assert.deepEqual(diff.hashOnly, [
      { path: "after.png", side: "new" },
      { path: "before.png", side: "old" },
      { path: "icon.svg", side: "old" },
    ]);
    const item = approvedReview(branch, head, diff);
    installFakeRecense(env, head, [item]);
    assert.deepEqual(readApproval(repo, branch, head, "origin/main"), {
      ok: true,
      reviewId: item.id,
      revision: 1,
      hashOnlyNewPaths: ["after.png"],
    });
  }));

test("approval matches a NUL-free JPEG changed to one with a binary side without hash-only sides", () =>
  scenario((env, repo) => {
    const cwd = repo.mainRoot;
    const path = "photo.jpg";
    // SOI, a comment with 257 payload bytes, and EOI.
    const bytes = Buffer.concat([
      Buffer.from("ffd8fffe0103", "hex"),
      Buffer.alloc(257, 65),
      Buffer.from("ffd9", "hex"),
    ]);
    const base = commitFile(cwd, path, bytes);
    gitIn(cwd, "update-ref", "refs/remotes/origin/main", base);
    bytes[6] = 0;
    const head = commitFile(cwd, path, bytes);
    const diff = fixtureReviewDiff(cwd, base, head);
    assert.deepEqual(diff.hashOnly, []);
    const item = approvedReview(branch, head, diff);
    installFakeRecense(env, head, [item]);
    assert.deepEqual(readApproval(repo, branch, head, "origin/main"), {
      ok: true,
      reviewId: item.id,
      revision: 1,
      hashOnlyNewPaths: [],
    });
  }));

test("approval matches a binary GIF replaced by text starting with its signature", () =>
  scenario((env, repo) => {
    const cwd = repo.mainRoot;
    const path = "mixed.gif";
    const base = commitFile(cwd, path, "GIF89a\0");
    gitIn(cwd, "update-ref", "refs/remotes/origin/main", base);
    const head = commitFile(cwd, path, "GIF89a is a signature\n");
    const diff = fixtureReviewDiff(cwd, base, head);
    assert.deepEqual(diff.hashOnly, [{ path, side: "old" }]);
    const item = approvedReview(branch, head, diff);
    installFakeRecense(env, head, [item]);
    assert.deepEqual(readApproval(repo, branch, head, "origin/main"), {
      ok: true,
      reviewId: item.id,
      revision: 1,
      hashOnlyNewPaths: [],
    });
  }));

test("a binary picture that publish pairs with a renamed text path still cannot match after a mismatch", () =>
  scenario((env, repo) => {
    const cwd = repo.mainRoot;
    const tail = "x".repeat(2000);
    const base = commitFile(cwd, "old.gif", `GIF89a\0${tail}`);
    gitIn(cwd, "update-ref", "refs/remotes/origin/main", base);
    rmSync(join(cwd, "old.gif"));
    writeFileSync(join(cwd, "new.txt"), `GIF89ay${tail}`);
    gitIn(cwd, "add", "-A");
    gitIn(cwd, "commit", "-qm", "rename picture to text");
    const head = gitIn(cwd, "rev-parse", "HEAD");
    const raw = gitIn(cwd, "diff-tree", "-r", "--raw", "-M", base, head);
    assert.match(raw, /^:.* R\d+\told\.gif\tnew\.txt$/);

    installFakeRecense(env, head, [approvedReview(branch, head, { files: 1, digest: "0".repeat(64) })]);
    assert.deepEqual(readApproval(repo, branch, head, "origin/main"), {
      ok: false,
      reason:
        'the approved revision shows a different diff than this commit has against origin/main; a binary or large file such as "old.gif" matches only when recense recorded a hash for each of its unshown sides; update recense to one that reports hashDigest',
    });
    assert.deepEqual(reviewDiffDigest(repo, base, head), {
      digest: fixtureReviewDiff(cwd, base, head).digest,
      withoutContent: "old.gif",
      binaryOrLargeSides: new Set(["old.gif\told"]),
    });
  }));

test("approval reports the first applicable reason", () =>
  scenario((env, repo) => {
    for (const [items, reason] of [
      [[otherBranch, published, stale], "a newer revision was published after the approval"],
      [[{ ...published, newest: { head: sha, revision: 1 } }], "published, not approved"],
      [[otherBranch, published], "published, not approved"],
      [[{ ...approved, state: "settled" }], "published, not approved"],
      [[otherBranch, { ...approved, branch: null }], "the review of this commit names another branch"],
      [[{ ...approved, approved: null, newest: null }], "no review of this commit"],
      [[], "no review of this commit"],
    ] as const) {
      installFakeRecense(env, sha, [...items]);
      assert.deepEqual(readApproval(repo, branch, sha, "origin/main"), { ok: false, reason });
    }
  }));

test("approval rejects malformed JSON and a malformed row even after a valid approval", () =>
  scenario((env, repo) => {
    const badLists = ["non-JSON", "null", "[]", '{"items":{}}', JSON.stringify({ items: Array(1001).fill(approved) })];
    for (const invalid of [
      null,
      [],
      { ...approved, id: "review" },
      { ...approved, branch: 3 },
      { ...approved, state: null },
      { ...approved, answerWaiting: 1 },
      { ...approved, answerWaiting: "false" },
      { ...approved, answerKind: "unknown" },
      { ...approved, answerKind: false },
      ...["approved", "newest"].flatMap((key) =>
        [
          false,
          [],
          {},
          { digest: "0".repeat(64) },
          { files: 1 },
          { files: 1, digest: "A".repeat(64) },
          { files: 1, digest: "a".repeat(63) },
          ...[false, "A".repeat(64), "a".repeat(63)].map((hashDigest) => ({
            files: 1,
            digest: "a".repeat(64),
            hashDigest,
          })),
          ...[
            null,
            {},
            [null],
            [{ path: "", side: "old" }],
            [{ path: "p".repeat(4097), side: "new" }],
            [{ path: "file", side: "both" }],
            Array(20_001).fill({ path: "f", side: "old" }),
          ].map((hashOnly) => ({ files: 1, digest: "a".repeat(64), hashOnly })),
          ...[-1, 1.5, 10001, "1"].map((files) => ({ files, digest: "a".repeat(64) })),
        ].map((diff) => ({ ...approved, [key]: { ...approved.approved, diff } })),
      ),
      { ...approved, newest: undefined },
      { ...approved, approved: undefined },
      { ...approved, newest: { revision: 0, head: sha } },
      { ...approved, approved: { revision: 1.5, head: sha } },
      { ...approved, approved: { revision: 1, head: 3 } },
    ])
      badLists.push(JSON.stringify({ items: [approved, invalid] }));
    for (const stdout of badLists) {
      installFake(env, "recense", [{ stdout }]);
      assert.throws(() => readApproval(repo, branch, sha, "origin/main"), {
        code: 69,
        message: "recense returned a review list bin/wt cannot read.",
      });
    }
  }));

test("approval validates the SHA first, then requires an installed executable", () =>
  scenario((env, repo) => {
    const lookup = () => readApproval(repo, branch, sha, "origin/main");
    assert.throws(() => readApproval(repo, branch, "short", "origin/main"), { code: 2, message: "Invalid commit id." });
    const missing = "recense is not on PATH. Install recense, or set RECENSE_BIN to its absolute path.";
    assert.throws(lookup, { code: 69, message: missing });
    installFake(env, "recense", [{ code: 127 }]);
    assert.throws(lookup, { code: 69, message: missing });
    process.env.RECENSE_BIN = "recense";
    assert.throws(lookup, { code: 2, message: "RECENSE_BIN must be an absolute path." });
    process.env.RECENSE_BIN = join(env.fakeBin, "recense");
    const invalid = "RECENSE_BIN does not name an executable file.";
    assert.throws(lookup, { code: 69, message: invalid });
    chmodSync(process.env.RECENSE_BIN, 0o600);
    assert.throws(lookup, { code: 69, message: invalid });
    process.env.RECENSE_BIN = env.fakeBin;
    assert.throws(lookup, { code: 69, message: invalid });
  }));

test("approval maps old recense, timeout and other failures to dependency errors", () =>
  scenario((env, repo) => {
    const lookup = () => readApproval(repo, branch, sha, "origin/main");
    installFake(env, "recense", [{ code: 2, stderr: "Usage: recense ls [--json].\n" }]);
    for (const source of ["on PATH", "in RECENSE_BIN"]) {
      if (source === "in RECENSE_BIN") process.env.RECENSE_BIN = join(env.fakeBin, "recense");
      assert.throws(lookup, {
        code: 69,
        message: `The recense ${source} is too old to report approvals; it needs 0.20.0 or later. Update it.`,
      });
    }
    installFake(env, "recense", [{ code: 124 }]);
    assert.throws(lookup, { code: 69, message: "recense did not answer within 30 seconds." });
    installFake(env, "recense", [{ code: 1, stderr: `\x1b[31mfailed\x07\t${"x".repeat(210)}\nsecond line\n` }]);
    assert.throws(lookup, { code: 69, message: `recense ls failed: failed ${"x".repeat(193)}` });
    installFake(env, "recense", [{ code: 1, stderr: `Authorization: Bearer ${"x".repeat(20)}\nsecond line\n` }]);
    assert.throws(lookup, { code: 69, message: "recense ls failed: [line withheld: secret shape]" });
  }));

test("approval runs the selected shim by its invoked name from HOME and honors RECENSE_BIN", () =>
  scenario((env, repo) => {
    const shim = join(env.fakeBin, "shim");
    writeFileSync(
      shim,
      '#!/bin/sh\n[ "$0" = "$HOME/recense" ] && [ "$PWD" = "$HOME" ] || exit 1\nprintf \'%s\\n\' \'{"items":[]}\'\n',
      { mode: 0o755 },
    );
    const selected = join(env.home, "recense");
    symlinkSync(shim, selected);
    installFakeRecense(env, sha, [approved]);
    process.env.PATH = ["", relative(process.cwd(), env.fakeBin), env.home, env.fakeBin].join(delimiter);
    assert.equal(recenseProgram([repo.mainRoot]), selected);
    assert.deepEqual(readApproval(repo, branch, sha, "origin/main"), { ok: false, reason: "no review of this commit" });
    process.env.RECENSE_BIN = selected;
    process.env.PATH = env.fakeBin;
    assert.deepEqual(readApproval(repo, branch, sha, "origin/main"), { ok: false, reason: "no review of this commit" });
    assert.deepEqual(fakeCalls(env, "recense"), []);
  }));

test("approval refuses executables in the repository, including through a symlink on PATH", () =>
  scenario((env, repo) => {
    const executable = join(repo.mainRoot, "recense");
    writeFileSync(executable, "#!/bin/sh\nexit 7\n", { mode: 0o755 });
    symlinkSync(executable, join(env.fakeBin, "recense"));
    for (const override of ["", executable]) {
      process.env.RECENSE_BIN = override;
      assert.throws(() => readApproval(repo, branch, sha, "origin/main"), {
        code: 69,
        message:
          "The recense program lies inside this repository. bin/wt reads approvals only through an installed recense.",
      });
    }
  }));

function folderRefusal(name: string) {
  return {
    code: 69,
    message: `recense's ${name} folder lies inside this repository. bin/wt reads approvals only from your own recense state.`,
  };
}

test("approval rejects the effective folders in the repository or under a symlink to it", () =>
  scenario((env, repo) => {
    installFakeRecense(env, sha, [approved]);
    const alias = join(env.root, "alias");
    symlinkSync(repo.mainRoot, alias);
    for (const [name, folder] of [
      ["RECENSE_HOME", "state"],
      ["XDG_CONFIG_HOME", "config"],
      ["XDG_DATA_HOME", "state"],
      ["HOME", "home"],
    ] as const) {
      if (name === "XDG_DATA_HOME" && process.platform === "darwin") continue;
      for (const path of [repo.mainRoot, join(repo.worktreesDir, branch, ".wt/home"), alias, join(alias, "new")]) {
        process.env[name] = path;
        assert.throws(() => readApproval(repo, branch, sha, "origin/main"), folderRefusal(folder));
      }
      process.env[name] = `${repo.mainRoot}-other`;
      assert.doesNotThrow(() => assertRecenseEnv([repo.mainRoot]));
      delete process.env[name];
    }
    assert.deepEqual(fakeCalls(env, "recense"), []);
  }));

test("approval checks the recense child of each XDG folder and honors the state override", () =>
  scenario((env, repo) => {
    const xdg = join(env.root, "xdg");
    mkdirSync(xdg);
    symlinkSync(repo.mainRoot, join(xdg, "recense"));
    process.env.XDG_CONFIG_HOME = xdg;
    const check = () => assertRecenseEnv([repo.mainRoot]);
    assert.throws(check, folderRefusal("config"));
    delete process.env.XDG_CONFIG_HOME;
    process.env.XDG_DATA_HOME = xdg;
    if (process.platform === "darwin") assert.doesNotThrow(check);
    else assert.throws(check, folderRefusal("state"));
    process.env.RECENSE_HOME = join(env.home, "state");
    assert.doesNotThrow(check);
    process.env.RECENSE_HOME = "relative";
    assert.throws(check, { code: 69, message: "RECENSE_HOME must be an absolute path." });
  }));

test("approval also checks the old emend folders that recense would move into place", () =>
  scenario((env, repo) => {
    const check = () => assertRecenseEnv([repo.mainRoot]);
    const xdg = join(env.root, "xdg-old");
    mkdirSync(xdg);
    symlinkSync(repo.mainRoot, join(xdg, "emend"));
    process.env.XDG_CONFIG_HOME = xdg;
    assert.throws(check, folderRefusal("old config"));
    delete process.env.XDG_CONFIG_HOME;
    if (process.platform !== "darwin") {
      process.env.XDG_DATA_HOME = xdg;
      assert.throws(check, folderRefusal("old state"));
      // A state override moves no old state folder.
      process.env.RECENSE_HOME = join(env.home, "state");
      assert.doesNotThrow(check);
    }
  }));

test("approval checks the home defaults when XDG settings are missing or relative", () =>
  scenario((env, repo) => {
    const config = join(env.home, ".config");
    mkdirSync(config);
    symlinkSync(repo.mainRoot, join(config, "recense"));
    const check = () => assertRecenseEnv([repo.mainRoot]);
    assert.throws(check, folderRefusal("config"));
    process.env.XDG_CONFIG_HOME = "relative";
    assert.throws(check, folderRefusal("config"));
    process.env.XDG_CONFIG_HOME = env.root;
    const data =
      process.platform === "darwin"
        ? join(env.home, "Library", "Application Support")
        : join(env.home, ".local", "share");
    mkdirSync(data, { recursive: true });
    symlinkSync(repo.mainRoot, join(data, "recense"));
    assert.throws(check, folderRefusal("state"));
    process.env.XDG_DATA_HOME = "relative";
    assert.throws(check, folderRefusal("state"));
  }));

test("approval notes quote paths and show at most twenty before the remaining count", (t) => {
  const write = t.mock.method(process.stderr, "write", () => true);
  const paths = Array.from({ length: 22 }, (_, i) => `file-"${i}.dat`);
  reportHashOnlySides(paths);
  assert.deepEqual(
    write.mock.calls.map(({ arguments: args }) => args[0]),
    [
      ...paths.slice(0, 20).map((_, i) => `bin/wt: approved without its bytes shown in recense: "file-?${i}.dat"\n`),
      "... and 2 more\n",
    ],
  );
});

test("approval command checks HEAD or an explicit head in a linked worktree", async () => {
  const env = makeTestEnv({ ports: false });
  try {
    const { main } = makeFixture(env, { withBin: true });
    const wt = join(resolveRepo(main).worktreesDir, branch);
    gitIn(main, "worktree", "add", "-q", "-b", branch, wt);
    const launcher = join(main, "bin/wt");
    commitFile(wt, "large.txt", "x".repeat(1_048_577));
    const head = commitFile(wt, "one.bin", "a\0b");
    const item = approvedReview(branch, head, fixtureReviewDiff(wt, "origin/main", head));
    installFakeRecense(env, head, [item]);
    assert.deepEqual(await runWt(launcher, ["approval"], { cwd: wt }), {
      code: 0,
      stdout: `approved ${head} review ${item.id} revision 1\n`,
      stderr:
        'bin/wt: approved without its bytes shown in recense: "large.txt"\n' +
        'bin/wt: approved without its bytes shown in recense: "one.bin"\n',
    });
    installFakeRecense(env, sha, []);
    assert.deepEqual(await runWt(launcher, ["approval", "--head", sha], { cwd: wt }), {
      code: 1,
      stdout: "not approved: no review of this commit\n",
      stderr: "",
    });
    assert.deepEqual(await runWt(launcher, ["approval", "--branch", branch, "--head", head], { cwd: wt }), {
      code: 2,
      stdout: "",
      stderr: "--branch is only for the main checkout.\n",
    });
    assert.deepEqual(fakeCalls(env, "recense"), [["ls", "--json", "--head", sha]]);
  } finally {
    env.cleanup();
  }
});

test("approval in the main checkout requires and checks the given branch and head", async () => {
  const env = makeTestEnv({ ports: false });
  try {
    const { main } = makeFixture(env, { withBin: true });
    const query = (...args: string[]) => runWt(join(main, "bin/wt"), ["approval", ...args], { cwd: main });
    for (const args of [[], ["--branch", branch], ["--head", sha]]) {
      assert.deepEqual(await query(...args), {
        code: 2,
        stdout: "",
        stderr: "In the main checkout, run bin/wt approval --branch <name> --head <sha>.\n",
      });
    }
    assert.deepEqual(await query("--branch", "main", "--head", sha), {
      code: 2,
      stdout: "",
      stderr: "Invalid branch name.\n",
    });
    assert.deepEqual(await query("--branch", branch, "--head", "short"), {
      code: 2,
      stdout: "",
      stderr: "Invalid commit id.\n",
    });
    commitFile(main, "local", "local main");
    gitIn(main, "checkout", "-qb", branch);
    const head = commitFile(main, "one", "one");
    const args = ["--branch", branch, "--head", head];
    const item = approvedReview(branch, head, fixtureReviewDiff(main, "main", head));
    installFakeRecense(env, head, [item]);
    assert.deepEqual(await query(...args, "--onto", "main"), {
      code: 0,
      stdout: `approved ${head} review ${item.id} revision 1\n`,
      stderr: "",
    });
    assert.deepEqual(await query(...args), {
      code: 1,
      stdout: "not approved: the approved revision shows a different diff than this commit has against origin/main\n",
      stderr: "",
    });
    assert.deepEqual(await query(...args, "--onto", "topic"), {
      code: 2,
      stdout: "",
      stderr: "--onto must be origin/main or main.\n",
    });
    assert.deepEqual(await query("--branch", "feat-b", "--head", head), {
      code: 1,
      stdout: "not approved: the review of this commit names another branch\n",
      stderr: "",
    });
    const other = { ...item, id: anotherId, state: "open", approved: null, answerWaiting: true, answerKind: "go" };
    const waiting = { ...item, answerWaiting: true };
    for (const [review, id, kind] of [
      [item, anotherId, "go"],
      [{ ...waiting, answerKind: "approve" }, item.id, "approve"],
      [waiting, item.id, "unknown"],
      [{ ...waiting, answerKind: null }, item.id, "unknown"],
    ] as const) {
      installFakeRecense(env, head, [other, review]);
      assert.deepEqual(await query(...args), {
        code: 1,
        stdout: `not approved: an owner answer is waiting in review ${id}\nwaiting answer: ${kind}\n`,
        stderr: "",
      });
    }
  } finally {
    env.cleanup();
  }
});

test("approval refuses programs and state in a linked worktree outside the main checkout", () =>
  scenario((env, repo) => {
    const linked = join(env.root, "linked");
    gitIn(repo.mainRoot, "commit", "--allow-empty", "-qm", "init");
    gitIn(repo.mainRoot, "worktree", "add", "-q", "-b", branch, linked);
    installFakeRecense(env, sha, [approved]);
    const lookup = () => readApproval(repo, branch, sha, "origin/main");
    const executable = join(linked, "recense");
    process.env.RECENSE_BIN = executable;
    writeFileSync(executable, "#!/bin/sh\nexit 7\n", { mode: 0o755 });
    const programRefusal = {
      code: 69,
      message:
        "The recense program lies inside this repository. bin/wt reads approvals only through an installed recense.",
    };
    assert.throws(lookup, programRefusal);
    rmSync(executable);
    symlinkSync(join(env.fakeBin, "recense"), executable);
    assert.throws(lookup, programRefusal);
    delete process.env.RECENSE_BIN;

    const alias = join(env.root, "alias");
    symlinkSync(linked, alias);
    for (const path of [linked, alias]) {
      process.env.RECENSE_HOME = join(path, "new", "state");
      assert.throws(lookup, folderRefusal("state"));
    }
    rmSync(linked, { recursive: true });
    process.env.RECENSE_HOME = join(linked, "state");
    assert.throws(lookup, folderRefusal("state"));
    const parentAlias = join(env.root, "parent-alias");
    symlinkSync(env.root, parentAlias);
    process.env.RECENSE_HOME = join(parentAlias, "linked", "state");
    assert.throws(lookup, folderRefusal("state"));
    assert.deepEqual(fakeCalls(env, "recense"), []);
  }));

test("approval stops before calling recense if it cannot list the worktrees", () =>
  scenario((env, repo) => {
    installFakeRecense(env, sha, [approved]);
    rmSync(join(env.fakeBin, "git"));
    assert.throws(() => readApproval(repo, branch, sha, "origin/main"), {
      code: 69,
      message: "Could not determine this repository's worktree paths. bin/wt cannot check the approval.",
    });
    assert.deepEqual(fakeCalls(env, "recense"), []);
  }));
