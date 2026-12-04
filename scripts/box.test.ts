import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const wrapper = fileURLToPath(new URL("../bin/box", import.meta.url));

function fixture(t: TestContext, dispatcher = true, config = true) {
  const temp = mkdtempSync(join(tmpdir(), "recense-box-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const bin = join(temp, "bin");
  const xdg = join(temp, "config");
  mkdirSync(bin);
  writeFileSync(join(bin, "example"), '#!/bin/sh\nprintf "local <%s>\\n" "$@"\n', { mode: 0o755 });
  if (dispatcher) writeFileSync(join(bin, "box"), '#!/bin/sh\nprintf "box <%s>\\n" "$@"\n', { mode: 0o755 });
  if (config) {
    mkdirSync(join(xdg, "box"), { recursive: true });
    writeFileSync(join(xdg, "box/recense.conf"), "");
  }
  return (args: string[], env = {}) => spawnSync(wrapper, args, {
    env: { PATH: bin, HOME: temp, XDG_CONFIG_HOME: xdg, ...env }, encoding: "utf8",
  });
}

for (const [scenario, dispatcher, config, disabled] of [
  ["no dispatcher", false, true, false],
  ["no config", true, false, false],
  ["disabled", true, true, true],
] as const) test(`${scenario} executes the original command locally`, (t) => {
  const run = fixture(t, dispatcher, config);
  const env = disabled ? { RECENSE_BOX: "0" } : {};
  const check = run(["--check"], env);
  assert.equal(check.status, 1);
  assert.equal(check.stdout + check.stderr, "");
  const child = run(["example", "two words"], env);
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout, "local <two words>\n");
});

test("a configured dispatcher receives each argument unchanged", (t) => {
  const run = fixture(t);
  const check = run(["--check"]);
  assert.equal(check.status, 0);
  assert.equal(check.stdout + check.stderr, "");
  assert.equal(run(["--check", "argument"]).stdout, "box <--check>\nbox <argument>\n");
  const child = run(["example", "", "two words", "*"]);
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout, "box <example>\nbox <>\nbox <two words>\nbox <*>\n");
});

test("a failing command's status passes through", (t) => {
  assert.equal(fixture(t, false)(["/bin/sh", "-c", "exit 37"]).status, 37);
});

test("no command prints usage on stderr and exits 2", (t) => {
  const child = fixture(t)([]);
  assert.equal(child.status, 2);
  assert.match(child.stderr, /usage:/i);
  assert.equal(child.stdout, "");
});
