import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkBudget, SKILL_MAX_BYTES } from "./check-budget.ts";

const temps: string[] = [];

after(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

interface TreeOptions {
  agents?: string;
  claude?: string;
  rule?: string;
  skills?: Record<string, string | null>;
}

const VALID_RULE = '---\npaths:\n  - "cli/**"\n---\n\n# Rule\n';

function makeTree(options: TreeOptions = {}): string {
  const root = mkdtempSync(path.join(tmpdir(), "budget-"));
  temps.push(root);
  mkdirSync(path.join(root, ".claude", "rules"), { recursive: true });
  mkdirSync(path.join(root, ".claude", "agents"), { recursive: true });
  writeFileSync(
    path.join(root, "AGENTS.md"),
    options.agents ?? "# Rules\n\nRead `.claude/rules/cli.md` first.\n",
  );
  writeFileSync(path.join(root, "CLAUDE.md"), options.claude ?? "@AGENTS.md\n");
  writeFileSync(path.join(root, ".claude", "rules", "cli.md"), options.rule ?? VALID_RULE);
  writeFileSync(
    path.join(root, ".claude", "agents", "worker.md"),
    "---\nname: worker\nmodel: sonnet\n---\n\nBody.\n",
  );
  for (const rel of Object.keys(SKILL_MAX_BYTES)) {
    const body = options.skills?.[rel];
    if (body === null) continue;
    const file = path.join(root, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, body ?? "# Skill\n");
  }
  return root;
}

test("a valid tree passes", () => {
  const { errors, summary } = checkBudget(makeTree());
  assert.deepEqual(errors, []);
  const count = Object.keys(SKILL_MAX_BYTES).length;
  assert.match(
    summary,
    new RegExp(String.raw`^check:budget ok: AGENTS\.md \d+/16384 bytes, 1 rules, 1 agents, ${count} skill files$`),
  );
});

test("an AGENTS.md over the limit fails", () => {
  const body = "# Rules\n`.claude/rules/cli.md`\n";
  const { errors } = checkBudget(makeTree({ agents: body + "x".repeat(16385 - body.length) }));
  assert.equal(errors.length, 1);
  assert.ok(errors[0]);
  assert.match(errors[0], /AGENTS\.md is 16385 bytes/);
});

test("an AGENTS.md of exactly the limit passes", () => {
  const body = "# Rules\n`.claude/rules/cli.md`\n";
  const { errors } = checkBudget(makeTree({ agents: body + "x".repeat(16384 - body.length) }));
  assert.deepEqual(errors, []);
});

test("a CLAUDE.md without the import fails", () => {
  const { errors } = checkBudget(makeTree({ claude: "Read AGENTS.md\n" }));
  assert.equal(errors.length, 1);
  assert.ok(errors[0]);
  assert.match(errors[0], /@AGENTS\.md/);
});

test("a rule without paths fails", () => {
  const { errors } = checkBudget(makeTree({ rule: "---\nname: x\n---\n\n# Rule\n" }));
  assert.equal(errors.length, 1);
  assert.ok(errors[0]);
  assert.match(errors[0], /cli\.md needs frontmatter with a paths: key/);
});

test("a rule with an empty paths list fails", () => {
  const { errors } = checkBudget(makeTree({ rule: "---\npaths: []\n---\n\n# Rule\n" }));
  assert.equal(errors.length, 1);
  assert.ok(errors[0]);
  assert.match(errors[0], /empty paths/);
});

test("a rule not named in AGENTS.md fails", () => {
  const { errors } = checkBudget(makeTree({ agents: "# Rules\n" }));
  assert.equal(errors.length, 1);
  assert.ok(errors[0]);
  assert.match(errors[0], /not named in AGENTS\.md/);
});

test("an agent with model inherit fails", () => {
  const root = makeTree();
  writeFileSync(
    path.join(root, ".claude", "agents", "worker.md"),
    "---\nname: worker\nmodel: inherit\n---\n\nBody.\n",
  );
  const { errors } = checkBudget(root);
  assert.equal(errors.length, 1);
  assert.ok(errors[0]);
  assert.match(errors[0], /worker\.md needs a pinned model/);
});

test("an agent without a model fails", () => {
  const root = makeTree();
  writeFileSync(path.join(root, ".claude", "agents", "worker.md"), "---\nname: worker\n---\n");
  assert.equal(checkBudget(root).errors.length, 1);
});

test("an inline paths list passes", () => {
  const { errors } = checkBudget(makeTree({ rule: '---\npaths: ["cli/**", "x/**"]\n---\n\n# Rule\n' }));
  assert.deepEqual(errors, []);
});

test("a block paths list passes", () => {
  const { errors } = checkBudget(makeTree({ rule: "---\npaths:\n  - cli/**\n  - x/**\n---\n" }));
  assert.deepEqual(errors, []);
});

test("a missing AGENTS.md fails", () => {
  const root = makeTree();
  rmSync(path.join(root, "AGENTS.md"));
  assert.ok(checkBudget(root).errors.includes("AGENTS.md is missing"));
});

test("a missing CLAUDE.md fails", () => {
  const root = makeTree();
  rmSync(path.join(root, "CLAUDE.md"));
  assert.deepEqual(checkBudget(root).errors, ["CLAUDE.md is missing"]);
});

test("a CLAUDE.md over 1024 bytes fails", () => {
  const { errors } = checkBudget(makeTree({ claude: `@AGENTS.md\n${"x".repeat(1100)}\n` }));
  assert.equal(errors.length, 1);
  assert.ok(errors[0]);
  assert.match(errors[0], /CLAUDE\.md is \d+ bytes/);
});

test("a rule over 7168 bytes fails", () => {
  const { errors } = checkBudget(makeTree({ rule: `${VALID_RULE}${"x".repeat(7200)}\n` }));
  assert.equal(errors.length, 1);
  assert.ok(errors[0]);
  assert.match(errors[0], /cli\.md is \d+ bytes; the limit is 7168/);
});

test("a rule with unterminated frontmatter fails", () => {
  const { errors } = checkBudget(makeTree({ rule: '---\npaths:\n  - "cli/**"\n\n# Rule\n' }));
  assert.equal(errors.length, 1);
  assert.ok(errors[0]);
  assert.match(errors[0], /needs frontmatter with a paths: key/);
});

test("an unindented block list passes", () => {
  const { errors } = checkBudget(makeTree({ rule: '---\npaths:\n- "cli/**"\n- "x/**"\n---\n' }));
  assert.deepEqual(errors, []);
});

test("an agent whose name differs from its file name fails", () => {
  const root = makeTree();
  writeFileSync(
    path.join(root, ".claude", "agents", "worker.md"),
    "---\nname: other\nmodel: sonnet\n---\n",
  );
  const { errors } = checkBudget(root);
  assert.equal(errors.length, 1);
  assert.ok(errors[0]);
  assert.match(errors[0], /needs name: worker/);
});

for (const file of ["writing.md", "manifest.md"]) {
  test(`the review reference ${file} one byte over its limit fails`, () => {
    const rel = `plugin/skills/recense-review/references/${file}`;
    const limit = SKILL_MAX_BYTES[rel];
    assert.ok(limit !== undefined);
    const body = `é${"x".repeat(limit - 1)}`;
    const { errors } = checkBudget(makeTree({ skills: { [rel]: body } }));
    assert.deepEqual(errors, [`${rel} is ${limit + 1} bytes; the limit is ${limit}`]);
  });
}

test("all skill files at exactly their limits pass", () => {
  const skills: Record<string, string> = {};
  for (const [rel, limit] of Object.entries(SKILL_MAX_BYTES)) skills[rel] = "x".repeat(limit);
  assert.deepEqual(checkBudget(makeTree({ skills })).errors, []);
});

for (const [rel, limit] of Object.entries(SKILL_MAX_BYTES)) {
  test(`${rel} one byte over its limit fails`, () => {
    const { errors } = checkBudget(makeTree({ skills: { [rel]: "x".repeat(limit + 1) } }));
    assert.deepEqual(errors, [`${rel} is ${limit + 1} bytes; the limit is ${limit}`]);
  });
}

test("a skill file without a byte limit fails", () => {
  const root = makeTree();
  const rel = "plugin/skills/recense-review/references/extra.md";
  writeFileSync(path.join(root, rel), "# Extra\n");
  assert.deepEqual(checkBudget(root).errors, [
    `${rel} has no byte limit; add one to SKILL_MAX_BYTES in scripts/check-budget.ts`,
  ]);
});

test("a missing skill file with a byte limit fails", () => {
  const rel = "plugin/skills/recense-review/SKILL.md";
  const { errors } = checkBudget(makeTree({ skills: { [rel]: null } }));
  assert.deepEqual(errors, [`${rel} has a byte limit but is missing`]);
});

for (const rel of ["plugin/skills/notes.txt", "plugin/skills/recense-review/references/big.MD"]) {
  test(`${rel} without a byte limit fails`, () => {
    const root = makeTree();
    writeFileSync(path.join(root, rel), "Example\n");
    const { errors } = checkBudget(root);
    assert.equal(errors.length, 1);
    assert.ok(errors[0]);
    assert.ok(errors[0].includes(`${rel} has no byte limit`));
  });
}

test("dot files and dot folders under plugin/skills are ignored", () => {
  const root = makeTree();
  writeFileSync(path.join(root, "plugin/skills/.DS_Store"), "");
  mkdirSync(path.join(root, "plugin/skills/.cache"));
  writeFileSync(path.join(root, "plugin/skills/.cache/x.md"), "# Example\n");
  const skillDir = path.join(root, "plugin/skills/recense-review");
  writeFileSync(path.join(skillDir, ".draft.md"), "# Draft\n");
  mkdirSync(path.join(skillDir, ".notes"));
  writeFileSync(path.join(skillDir, ".notes/x.md"), "# Example\n");
  assert.deepEqual(checkBudget(root).errors, []);
});

test("the real repo passes", () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  assert.deepEqual(checkBudget(root).errors, []);
});
