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
- Tests run here only without that file or without the box's AWS profile (with `BOX_NO_LOCAL=1` a
  missing profile is red). Anything else that keeps them off a box, `RECENSE_BOX=0` too, is red with
  the reason and the next step: your own or the owner's. Do only that step. `RECENSE_GATE_LOCAL=1`
  forces a local run: an owner-only switch, which agents never set.
- `verify:static` checks files and messages. Sent commits that main lacks also pass a push's checks
  before the pack: names, emails, history overrides, a global or system identity, the terms list.
- A base goes along only when HEAD builds on it and `origin/main` (without it, `main`) holds it: the
  merge base with main, or `RECENSE_GATE_BASE` for a quick gate. Without one, every Vitest file runs.
- Red with nothing sent: uncommitted changes, an assume-unchanged or skip-worktree flag, an ignored
  file that would go along, sits under `plugin/` (not an excluded `.cc-writes` path) or has a name that
  is not UTF-8, a `.env` or `.env.local` in the main checkout, or a `.box.conf` line that is no comment
  or `NAME="literal"` of its five names. `box status` must route to a box (`box up` once per device).
- These checks hold at dispatch: `box` uploads after it leased, and again when it reruns after a
  reclaim, so nothing may write in a worktree while its own gate runs.
- Green needs the gate's own result line and exit 0. A refusal (exit `69`, such as the box limit) and
  a failed box setup are red at once. A lost session or final spot reclaim gets one more box first.

## What leaves this machine

The whole list, from the source of the installed `box` and `box-aws`. A gate that tests here sends nothing.

- Files: the worktree's tracked and untracked, not git-ignored files, minus `BOX_SYNC_EXCLUDE` in
  `.box.conf`, never `.git`, `.env` or `.env.local`. Also the device's `box-prep` script.
- `.gate/head.pack`: HEAD's commit and tree, a base commit's whole tree, and the commits from it to HEAD
  and their parents, with messages and author and committer names and emails.
- From the device's `recense.conf`, unchecked: `BOX_UPLOAD` and `BOX_SYNC_KEEP_IGNORED` paths, excluded
  ones too (it must keep `.gate/head.pack`), and with `BOX_UPLOAD_ENV=1` the main checkout's `.env`
  files. `.box.conf` empties `BOX_GIT_REFS` (no history bundle), but cannot empty `BOX_UPLOAD`.
- In the SSH session: `env` with the `RECENSE_GATE_NONCE`, `_HEAD`, `_MAIN` and `_CHANGED` ids,
  `RECENSE_HARNESS` and `RECENSE_TEST_WORKERS`, then `node scripts/gate.ts --heavy` (`--quick`). The
  worktree's folder name (or `WORKTREE_SLUG` in `.env.worktree`), from the branch name. The project
  name, the umask, a run nonce, `box`'s own shell functions, and the device's test database prefix,
  worker and run limits and `BOX_UNSET` names. No other local environment variable. Set there:
  `BOX_REMOTE`, `DB_NAME_TEST`, `PARALLEL_WORKERS`, `MISE_TRUSTED_CONFIG_PATHS`, `LANG`, `LC_ALL`, `PATH`.
- Remote paths: `/work/crabbox/<project>/<folder>/repo`, lock, owner and slot files beside it, and
  `~/.local/bin/box-prep`. `box-aws` also runs fixed probes there that name the project.
- To AWS at an instance start: tags `box:managed`, `box:project`, `box:device` (short hostname) and
  `box:market`; the key pair name `box-<short hostname>`; the box SSH public key with its comment; the
  instance type; and this device's public IPv4 address (learned from `checkip.amazonaws.com`) in a
  rule of the security group `box-ssh-<short hostname>`. API calls filter by the project name.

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
  once more. Still refused: run `<main>/bin/wt notify blocked` and report this reason. It is no test
  failure, so do not debug it, and never run the tests here instead, with `RECENSE_GATE_LOCAL=1` or otherwise.
- Fix a failure in what the change touches at its root cause.
- A timeout or flaky failure in a file the change does not touch: run the gate once more. Never run the
  file here.
- A second red gate on one head for the same untouched file: stop, run
  `<main>/bin/wt notify blocked`, and name the file and its error. Never stack reruns.
