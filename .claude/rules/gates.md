---
paths:
  - ".wt/gate.json"
  - "scripts/gate.ts"
  - "scripts/harness.ts"
  - "bin/box"
  - ".box.conf"
  - "vitest.config.ts"
---

# Gates

Two commands check a change. Both size their local test runs so that three gates fit on one
machine at once: Vitest and the harness use a quarter of the cores each, and
`RECENSE_TEST_WORKERS` (a count such as `3`, or a share such as `40%`) changes that. On a box, the
heavy checks use `100%` unless the caller set the variable; at the box limit two gates share one. CI keeps the tools'
defaults and always runs everything.

- `pnpm gate --quick`: `verify:static`, `check:budget`, the Vitest tests the change can reach and
  the harness files the change can affect. No build. `verify:static` and `check:budget` run here; the
  Vitest and harness tests run through `bin/box`, like the full gate's heavy checks, so commit first. Vitest runs
  `vitest run --changed` against the merge base with main: the tests that import a changed file, and the whole suite
  when a file matched by `forceRerunTriggers` in `vitest.config.ts` changed (CSS, HTML, Markdown,
  JSON, SQL and some folders). A test that reads TypeScript source as text runs only when it
  imports the change; the full gate runs it.
- `pnpm gate`: everything `pnpm verify` checks, in the same order. `verify:static` runs here; the
  tests, the build and the harness run through `bin/box`, so an optional remote box takes them
  when one is set up, and this machine runs them only where none is ("The box").

`pnpm verify` and `pnpm test:harness` run every harness file. The gate picks harness files from
the paths changed since main: a change to anything but product code and docs runs every file, a
product-only change runs the few that read product files. `RECENSE_HARNESS=all` runs every file.

## The box

- `bin/box --check` exits 0 only when `box` is on PATH and `~/.config/box/recense.conf` exists.
  `RECENSE_BOX=0` turns the box off, which makes a gate red where that file exists.
- Tests run on this machine only without that file or without the box's AWS profile (a device whose
  config sets `BOX_NO_LOCAL=1` is red without the profile). Anything else
  that keeps them off a box makes the gate red with the reason and the fix. `RECENSE_GATE_LOCAL=1`
  forces a local run: an owner-only switch, which agents never set.
- What leaves this machine: the worktree's files minus `BOX_SYNC_EXCLUDE` in `.box.conf`, and
  `.gate/head.pack`: HEAD's commit and tree, plus a base commit's whole tree and the commits from it
  to HEAD and their parents, with their messages and author and committer names and emails.
  `check:public` in `verify:static` checks the files and messages before dispatch. The names and
  emails of the sent commits that main does not hold are checked as a push does, before the pack is
  written. The full gate's base is the merge base with `origin/main` (or `main`); the quick gate's comes from
  `harness.mergeBase`, which takes the newer of the two and honours `RECENSE_GATE_BASE`. A base that
  HEAD does not build on, or that `origin/main` (without it, `main`) does not hold, is not sent, and
  the box runs every Vitest file. The device's
  `~/.config/box/recense.conf` can add files that the gate neither checks nor names, with `BOX_UPLOAD`
  and `BOX_SYNC_KEEP_IGNORED` (the empty `BOX_UPLOAD` in `.box.conf` resets nothing) and env files
  with `BOX_UPLOAD_ENV=1`. It must hold `BOX_SYNC_KEEP_IGNORED=".gate/head.pack"`. The gate is red
  and sends nothing when the tree has uncommitted changes, a tracked file is marked assume-unchanged
  or skip-worktree, an ignored file would go along, sits under `plugin/` or has a name that is not
  valid UTF-8, the main checkout has a `.env` or `.env.local`, which a device with `BOX_UPLOAD_ENV=1` uploads, or
  `.box.conf` holds more than comments and `NAME="literal"` lines for its four names. `box status`
  must say runs go to a box, so `box up` once per device. These tree checks hold at dispatch only:
  `box`'s own on-demand rerun after a reclaim uploads the worktree again without them.
- Green needs the result line of the gate's own heavy run and a zero exit; the dispatcher's exit
  status alone never counts. A refusal (`bin/box` exits `69`, for example at the box limit or with
  the budget stop on) and a box that cannot set up its copy are red at once. A lost SSH session or a
  final spot reclaim, before or after the result line, gets one more run on a box, then is red.

## When

- While building and before each review round: `pnpm gate --quick` at the committed head. Run
  `pnpm bundle:diff --json .wt/bundle-diff.json` after it; it builds only when a bundle input
  changed.
- Once before the hand-off: `pnpm gate` at the head you push.
- On the PR path, CI is the full gate after the push. A later fix needs `pnpm gate --quick` before
  its push and green CI before the next hand-off, not another `pnpm gate`.
- A local landing has no CI: run `RECENSE_HARNESS=all pnpm gate` at the head that lands.
- A green run on a clean tree writes `.wt/gate.json`. The gate then skips the same head, tree and
  base it already passed; `--force` runs it again. A run removes the receipt when it starts, and a
  run during which HEAD or the tree changed is red.

## Side by side

- Run a gate whenever you need one, beside other workers' gates, Codex builds, finisher passes
  and review rounds. Ask nobody for a slot and wait for no load threshold.
- Run one gate of your own at a time.

## A red gate

- The box refused the run (the red step names its reason): wait about five minutes and run the gate
  once more. Still refused: run `<main>/bin/wt notify blocked` with the reason. It is no test
  failure, so do not debug it, and never run the tests here instead, with `RECENSE_GATE_LOCAL=1` or otherwise.
- Fix a failure in what the change touches at its root cause.
- A timeout or flaky failure in a file the change does not touch: run that file alone on a box, at the
  same head: `BOX_NO_LOCAL=1 bin/box sh -c 'pnpm install --frozen-lockfile && pnpm exec vitest run <file>'`,
  with `node --test <file>` for a harness file under `scripts/` or `bin/lib/wt/`. Never run it here. Green
  alone: run the gate once more. Red alone: it is a real failure; trace it. `not a git repository` means a
  box without the gate's snapshot: that is no result, so run the gate once more.
- A second red gate on one head for the same untouched file: stop, run
  `<main>/bin/wt notify blocked`, and name the file and its error. Never stack reruns.
