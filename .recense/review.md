# Review guide

recense-review reads this file from a review's base commit, so a branch cannot soften its own
review. It ranks and folds topics with it and never drops a file. `AGENTS.md` holds the working
rules; this file only says where a review should look hardest.

## Risky paths

A slip in these paths does the most harm. This list only ranks topics; `AGENTS.md`, its rule
files and the review manager decide which reviewers run. It names the web app's reading, frame and
PDF files, not all of `apps/web/src/`, so a routine UI change ranks by its own weight. Rank a change
here first and name the failure given here.

- `apps/recense/src/server/auth/`, `packages/contract/src/auth.ts`: sessions, bearer tokens and
  pairing codes. A slip lets a bearer token act as the reviewer and create a comment, a Send or an
  approval.
- `apps/recense/src/cli/attach/`, `apps/recense/src/server/routes/pairings.ts`: pairing and
  attach. A slip joins a machine the owner never paired, or sends reviews to the wrong hub.
- `apps/recense/src/server/app.ts`, `apps/recense/src/server/http/host-guard.ts`,
  `apps/recense/src/server/http/origin-guard.ts`, `apps/recense/src/server/serve.ts`: the route
  scopes, the bind address and the Host and Origin checks. A slip exposes the server beyond
  loopback, lets another site's page call the API, or opens a route to the wrong token.
- `apps/recense/src/server/`, `apps/recense/src/db/`, `apps/recense/src/store/`: owner isolation. A
  query without the `owner_id` filter shows one owner's reviews to another, or answers `403` where
  it must answer `404`.
- `packages/contract/`, `docs/api.md`: the v1 API contract and the schemas the server, the
  app, the frames and the CLI share. A slip lets a request carry what the server must refuse,
  or breaks a versioned field.
- `apps/recense/drizzle/*.sql`: committed migrations. A changed or removed migration breaks
  every database that already ran it.
- `packages/core/src/render/`, `packages/core/src/passage/`, `packages/core/src/link/`,
  `packages/core/src/links*.ts`, `packages/core/src/html-rules.ts`,
  `packages/core/src/clean-doc-title.ts`, `packages/core/src/doc-title.ts`,
  `packages/core/src/hover-card.ts`, `packages/core/src/place/`, `packages/core/src/assets.ts`,
  `apps/recense/src/server/content/`, `apps/recense/src/server/http/headers.ts`,
  `apps/recense/build-bridge.ts`, `apps/web/public/`, `apps/web/src/sw.ts`, `apps/web/build/`:
  rendering of agent content, doc links and the content path. A slip runs agent-written HTML,
  scripts or styles on the app origin.
- `apps/web/*-frame.*`, `apps/web/vite.config.ts`, `packages/contract/src/frame-*.ts`,
  `apps/web/src/components/reading/HtmlDocFrame.tsx`,
  `apps/web/src/components/reading/MermaidBlock.tsx`,
  `apps/web/src/components/reading/Pdf*`,
  `apps/web/src/components/reading/HtmlDiagramRenderer.tsx`,
  `apps/web/src/components/reading/use-frame-messages.ts`,
  `apps/web/src/components/reading/use-html-threads.ts`,
  `apps/web/src/components/reading/BlockView.tsx`, `apps/web/src/components/reading/DocView.tsx`,
  `apps/web/src/lib/doc-view.ts`, `apps/web/src/pdf-*`: the sandboxed content frames, the PDF viewer
  and their parents. A loosened sandbox or message check lets a doc frame reach the app.
- `apps/recense/src/server/mailbox/`, `apps/recense/src/server/routes/sends.ts`,
  `apps/recense/src/server/stored-wait-watcher.ts`, `apps/recense/src/cli/commands/wait.ts`,
  `packages/contract/src/send.ts`, `packages/contract/src/wait.ts`: hand-off, wait, take and
  claim. A slip delivers a Send twice or to no one, or accepts a stale revision.
- `apps/recense/src/mcp/`: the MCP endpoint. A slip lets a tool there act with more rights than
  the agent's token has.
- `apps/recense/src/cli/`, `apps/recense/bin/`, `apps/recense/src/state/`: the CLI, its file and
  git access, its config and the tokens on disk. A slip reads a file outside the repository and
  the doc roots, runs code from the repository under review, or leaks a token.
- `plugin/skills/`, `docs/skills/`, `apps/recense/src/build/skill-copy-filter.ts`: skills agents
  install or follow from a link. Text there runs as instructions on other people's machines.
- `.recense/review.md`: this guide. A slip folds or unranks a risky path in later reviews.
- `.claude/`, `AGENTS.md`, `CLAUDE.md`, `.codex/`, `.github/`, `.box.conf`, `bin/`,
  `scripts/`: guards, agent rules and skills, CI, the gate box and the merge and push
  checks. A loosened rule lets an agent push `main`, read a secret, skip a gate or publish private
  text.
- `package.json` files, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `.pnpmfile.mjs`: dependencies
  and install scripts. New code runs on every install and in the published package.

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
