# Review guide

recense-review reads this file from a review's base commit, so a branch cannot soften its own
review. It ranks and folds topics with it and never drops a file. `AGENTS.md` holds the working
rules; this file only says where a review should look hardest.

## Risky paths

A change here gets `recense-security-reviewer` (`AGENTS.md`, "Who does what"). Rank it first and
name the failure given here.

- `apps/recense/src/server/auth/`, `packages/contract/src/auth.ts`: sessions, bearer tokens and
  pairing codes. A slip lets a bearer token act as the reviewer and create a comment, a Send or an
  approval.
- `apps/recense/src/cli/attach/`, `apps/recense/src/server/routes/pairings.ts`: pairing and
  attach. A slip joins a machine the owner never paired, or sends reviews to the wrong hub.
- `apps/recense/src/db/repo/`, `apps/recense/src/server/routes/`: owner isolation. A query without
  the `owner_id` filter shows one owner's reviews to another, or answers `403` where it must
  answer `404`.
- `packages/core/src/render/`, `apps/recense/src/server/content/`,
  `apps/recense/src/server/http/headers.ts`: rendering of agent content and the content path. A
  slip runs agent-written HTML, scripts or styles on the app origin.
- `apps/web/*-frame.*`, `packages/contract/src/frame-*.ts`: the sandboxed content frames. A
  loosened sandbox or message check lets a doc frame reach the app.
- `apps/recense/src/server/mailbox/`, `apps/recense/src/server/routes/sends.ts`,
  `apps/recense/src/cli/commands/wait.ts`, `packages/contract/src/wait.ts`: hand-off, wait, take
  and claim. A slip delivers a Send twice or to no one, or accepts a stale revision.
- `apps/recense/src/mcp/`: the MCP endpoint. A slip lets a tool there act with more rights than
  the agent's token has.
- `apps/recense/src/cli/git.ts`, `apps/recense/src/cli/publish/`: the CLI's file and git access.
  A slip reads a file outside the repository and the doc roots, or runs code from the repository
  under review.
- `.claude/hooks/`, `.claude/settings.json`, `.codex/`, `.github/workflows/`, `.box.conf`,
  `bin/box`: guards, CI and the gate box. A loosened rule lets an agent push `main`, read a secret
  or skip a gate.
- `docs/skills/`: skills an agent follows from a link. Text there runs as instructions on other
  people's machines.
- `package.json` files, `pnpm-lock.yaml`, `.pnpmfile.mjs`: dependencies. New code runs on every
  install and in the published package.

## Generated paths

- `apps/recense/drizzle/meta/`: drizzle-kit writes `_journal.json` and one `NNNN_snapshot.json`
  per migration. Review the SQL migration in `apps/recense/drizzle/` instead.

## Design docs

- `VISION.md` says what recense is for; `docs/architecture.md` says how it is built.
- `docs/api.md` is the v1 contract; `docs/ui.md` and `docs/react.md` guide the web app.
- The plan of record lives outside this repository; issues name its tasks.

## Screenshots

- `pnpm screenshots` takes the docs' product shots from the synthetic demo data.
- The UI finisher records changed flows into `.wt/ui/` with its sealed headless browser.
