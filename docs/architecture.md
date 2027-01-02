# Architecture

recense is a local-first review tool for plans, documents and code. One distributable,
`@shllg/recense`, contains the Node command and server together with the built browser app. Hub
mode is a setting of the same app. This page describes the intended runtime; the initial
workspace scaffold implements the version command and a minimal browser shell.

## Repository boundaries

| Path | Responsibility |
| --- | --- |
| `apps/recense` | The CLI, local server, MCP endpoint and headless service. Serves the web build. |
| `apps/web` | The React and Vite browser app. |
| `packages/contract` | Shared schemas for the API, review manifest, file roles and capabilities, and the pure rules both apps apply to them, such as item search and view matching. |
| `packages/core` | Pure logic for safe Markdown blocks, block ids, comment placement and topics. |
| `plugin` | The Claude Code plugin. `plugin/skills` holds the skills for creating reviews, handling reviewer feedback, publishing docs and giving second opinions. |
| `docs` | The versioned API contract and architecture; `docs/skills` holds skills an agent reads from a link, never shipped or installed. |
| `sync` | Surfaces shared with hunk-review-skill and synthetic fixtures. |
| `bin` | Repository tools outside the published package. `bin/wt` manages worktrees and pull requests. `bin/findings` records findings, follow-ups and retro notes locally. `bin/gemini-review` runs one sandboxed Gemini review of a change. `bin/box` runs a gate's tests, build and harness on an optional remote box. The first three are Node scripts with no dependencies. The code and tests of `bin/wt` and `bin/findings` live in `bin/lib/wt`, those of `bin/gemini-review` in `bin/lib/gemini`. |

Core has no Node-only or browser-only APIs; WebCrypto is allowed. Both apps can use it without
introducing a runtime dependency on the other app. Contract and core expose their TypeScript
sources to workspace consumers. Vite builds the browser app first; esbuild bundles the CLI
as Node 24 ESM, then copies the browser output into `apps/recense/dist/web`. The runtime requires
Node >=24.18.0; SQLite warning behavior has been verified on Node 24.18.0 and 26.12.0.

`@recense/contract/rules` is the contract's entry without zod. It exports the plain functions and
constants behind some of the schemas, such as the path, color and frame message rules. The script
recense adds to HTML docs (the bridge, `apps/recense/src/server/content/bridge/`) checks messages
with them, so both sides apply the same rules. Bridge code imports values from the contract only
through this entry; types may come from `@recense/contract`. No module that `rules.ts` exports may
import zod: the bridge build fails when anything from `node_modules` enters the script. Core and
the web app also use this entry when they need a rule without its schema.

## The main checkout's `.wt` folder

`.wt/` is gitignored. Each worktree's own `.wt` holds that worktree's state, which `bin/wt setup`
starts: `worktree.json`, its task (the issue snapshot or the findings bundle) and its own recense
state folder, `home`. The main checkout's `.wt` holds what several sessions share. This map names
each part and what writes it; it does not describe what the parts contain.

| Part | Written by | May be deleted |
| --- | --- | --- |
| `loop/journal.md` | The work loop session (`.claude/loop.md`). | No. The loop reads it on every pass, also after a restart: without it, the loop could start again an issue whose spawn failed, or one it started whose branch, worktree and pull request are gone. |
| `loop/message-<n>.md` | The work loop session, for `bin/wt agent prompt --issue <n>`, which sends the worker the file's path and hash. | Yes, once the worker has read it. |
| `reviews/<worktree>/` | `/e-pr-finalize` and `/e-merge-local` make one `review.*` folder per hand-off; recense writes the review and its saved results into it. | No. `bin/wt cleanup` removes it when it removes the worktree. Until then, `/e-merge-local`, and `/e-pr-merge` run in the PR's worktree, check it before a merge and stop when it is missing, and a new worktree for the same branch keeps using it. |
| `ledger/archive/<branch>/run-<n>/` | Before removing the worktree, `bin/wt cleanup` copies the change's issue snapshot, findings bundle, review log, review findings, decisions and bundle reasons here. Each `/` in the branch name is written as `%2F`. Reusing a branch name adds a run. A retry with identical files reuses the latest run. The archive can hold private security findings, so it stays on this machine. | Yes, by the owner. Nothing prunes the archive. It holds the only copy of that review record. |
| `perf/` | `pnpm perf`, which the work loop runs weekly. | Yes, but the history report then loses the earlier runs. |
| `outside/<n>/` | `/e-outside`, for an outside contributor's pull request or issue. | Not while `/e-outside` may run again for it: after a merge, it still reads the saved approval there until it records it as handled. |
| `issue-<slug>.md`, `spawn-<slug>.md`, their `-title.txt` files and image copies | `/e-issue` and `/e-spawn`, run in the main checkout. | Yes, once the skill run that wrote them has ended. Each skill deletes them itself when it finishes. |
| `groom-<time>.json`, `groom-<time>-items.json` | `/e-groom`: the questions of one grooming session's Ask, and the ledger items each question stands for. | Not while that session runs. The session deletes both at its end. |
| Files for one run, such as a merge message, a pull request body, fetched pull request comments, the gate receipt `gate.json` and the `bundle-base` cache | A skill or script run in the main checkout, which writes them to its checkout's `.wt` as it does in a worktree: for example `/e-pr-merge`, `pnpm gate` and `pnpm bundle:diff`. | Yes, between runs: the next run writes them again. Without `gate.json`, the next gate cannot skip a head it already passed. |

`bin/wt` and `bin/findings` keep the worktree and findings registries in `.git/recense-wt`.
The findings registry, called the ledger, also holds follow-ups and retro notes. An item that became
a GitHub issue leaves the open list and keeps its record with the issue number.

## One machine

The global config is a plain JSON object in `$XDG_CONFIG_HOME/recense/config.json` when
`XDG_CONFIG_HOME` is absolute, else `~/.config/recense/config.json`, on Linux and macOS.
The file or its folder may be a symlink. An old `config.json` in the state folder is copied only
when the global file is missing. An exclusive create lets only one concurrent migration win.
The old file is renamed `config.json.migrated`. When a global file already exists, the old file
is kept under that name without merging, and the CLI prints a warning. A failed rename does not
fail the command. If the global file cannot be created, the old values apply only for that run.

For `docRoots`, `openBrowser` and `projects`, publish and bare `recense` ignore a config file whose path or
links lie inside a repository holding the working directory. They warn; `recense config` refuses
that global file. An old state config inside such a repository is never read, copied or renamed.
An old config outside it can still supply values in memory. A dotfiles repository rooted at the
home folder does not count. The server reads only `approvedActiveHours`, `approvedActiveLimit`, `doneDays` and `keys` from the file
and does not apply this check. Known limit: a config path set by a repository's environment is not detected
when recense runs from a folder outside every repository.

Settings have defaults. The config file's `approvedActiveHours` sets how long approved reviews
stay in Active. A value set in Settings is stored per owner in that server's database and wins.
Clearing it falls back to the file, then the default of 12 hours. `approvedActiveLimit` caps the
number of approved reviews in Active the same way, keeping the newest approvals (5 by default).
The file's `keys` sets keyboard
shortcuts the same way: a stored key wins, then the file, then the default. Each server, hub or attached
machine, reads only its own file and database. Settings do not sync between servers.

The default `recense` command starts a server if needed and prints a one-time sign-in link; it opens
the browser only when the global `config.json` sets `"openBrowser": true`. `recense config`
lists and changes this file's `docRoots`, `openBrowser` and `projects`. The `projects` map holds
default tags, repository address preferences and folder names by origin remote or real folder path.
Each publish or bare `recense` call reads them again, so no server or restart is needed.
Outside a terminal it prints no link or
pairing code. This keeps links out of agent output; it does not stop a
process that can open a terminal, read the state folder, or, with `openBrowser` on, choose the
opener.
Publish re-checks each stored doc root and refuses one that is not a real path or that `recense config add` would refuse.
`recense serve` runs without opening a browser; `recense service install` installs a systemd
user unit or a launchd agent. The server binds `127.0.0.1:3636` unless `--host` or `--tailscale`
explicitly widens access. `recense serve --public-url <url>` names the HTTPS origin behind the
user's own proxy and widens no bind. There is no telemetry.
If `XDG_CONFIG_HOME` is absolute, the service install records it. Reinstall after changing it.

Agent commands never start a server. `publish`, `wait`, `feedback`, `read`, `reply` and the MCP
tools except `post_second_opinion` use a discovered server's API or open the same local state
directly when discovery finds no server. `recense opinion` and MCP `post_second_opinion`
require a running server to verify the machine and refuse direct mode.
A running wait retries a dropped, refused or cut-off connection to a local server or an HTTPS
hub, and a 502, 503 or 504 from an HTTPS hub.
An OS or sandbox denial ends the wait at once, and so does losing a plain-HTTP hub. Retry pauses
grow with jitter. Each local retry finds the server again and checks its proof. After 30 seconds
of retries, the wait switches to direct mode if discovery still finds no proven server. Attached
publish, wait, feedback, read, reply, opinion and MCP tools use the hub. Pairing a phone happens
on the hub. Only the reviewer command `recense`, explicit `recense serve`, and the service start
a server. While an owner has an open stream, the server reads
direct waits every 2 seconds and emits `waiting` for each review that has an unexpired direct wait
in one of two successive reads but not in the other, so an ended or expired wait emits too.
One read sends at most 32 such events per owner. The rest follow on later reads.
Changes that cancel out between reads emit nothing.
Other direct writes appear on the browser's next load. A direct wait polls every second, renewing a
30-second database waiter every 10 seconds so a later server can show that the agent is waiting.
A killed wait's row stops counting after 30 seconds and the next wait removes expired rows for
that owner. A challenge timeout or hidden pid can select direct mode while a server is running;
shared claims and transactions keep writes safe, but a newer CLI may migrate the database under
a running older server. The lock that guards blob cleanup after a review delete or media removal
holds only inside the server, so a direct publish that reuses the same content at that moment
can lose a file. Publishing that content again restores it.
When the server confirms or receives a blob, it holds the file for that owner for 15 minutes.
Only media removal defers cleanup of a held file. Review deletion ignores the hold.
The hold lives in the server process, so a restart ends it. The file can be freed between the
server's check and the commit if more than 15 minutes pass, the server restarts or a review
is deleted. If that happens, a publish fails with `blob_missing` and an import with 400
`invalid_request`. Publishing or importing the same content again uploads the file again.
Failed or deferred cleanups stay pending. The next media removal retries them unless the owner
uploads the same content, which cancels the cleanup.
A signal after a hand-off is claimed leaves it unconfirmed, and it is offered again after the lease.

State is one SQLite database and a content-addressed blob store with SHA-256 names. `RECENSE_HOME`
overrides the platform data location: the XDG data directory on Linux, Application Support on
macOS. It moves only state; set `XDG_CONFIG_HOME` too for a separate config.

A `question_sets` row references a revision's source and rendered question blobs.
`revision_questions` holds each question's prompt, options and fingerprint. `threads.question_id`
identifies its single answer thread in the review. `comments.answer` stores the selected and dropped choices
with their labels and the fingerprint of the question the reviewer answered. The comment body holds the note.

`grants` stores each item's second-opinion code hash, scopes, issuer, expiry and revocation.
`contributors` records the machine name and session label. The grant, agent token and label
identify a session. `comments.contributor_id` identifies the contributor on comments with author
`contributor`. A contributor's pick has its own thread with a question target and a null
`threads.question_id`. The comment holds the reasons. A `picks` row holds the question id,
option ids and labels, fingerprint and the Send id if the reviewer followed it.
Attach copies these identities, comments and picks without grants or token ids.
An older hub without `contributor-picks` leaves items with picks on the original machine.

CLI and MCP takes opt into picks when the server advertises `contributor-picks`.
Only the selected options of picks with `stands: true` carry the reviewer's decision.
A changed or removed question cancels that decision. So does a later Send that answers
the same question or follows another pick on it. Send order follows insertion order.

Each instance has a stable id and a name, defaulting to the hostname.
Both live in the state folder's `instance.json`, which recense creates once and never rewrites. If
that file is deleted, the next server start or direct-mode command creates a new instance.
Earlier reviews stay on the server. Agents can use `recense read` with a copied link to read any
of the owner's reviews, while `publish`, `wait`, `feedback` and `reply` work only with the new
instance's reviews.
The next server start also revokes the old instance's admin and agent tokens and writes new ones.
Tests always use temporary state directories.
Inbox groups live in `review_groups` and `review_group_members`, scoped to the owner on this
server; every reviewer device sees them, while agents and attach/import do not copy or expose them.
Inbox pins live in `review_pins`, scoped to the owner on this server; every reviewer device sees
them, while agents and attach/import neither copy nor expose them.

A valid Markdown `chart` fence becomes a chart block the app draws as SVG, and downloads keep it as labelled source.

HTML pubs keep their content sandbox and allow only recense's bridge script. The bridge sends
`pre.mermaid` and `pre > code.language-mermaid` sources to the app, which renders them sequentially
in its sandboxed Mermaid frame.
The app relays scrubbed SVG text without inserting it into its DOM. The content frame shows each
diagram as a data-URL image in a closed shadow root and keeps the original source nodes for
comments. Custom pages use the same path. Downloads and `recense look` keep diagrams as source.
For a page in recense's look, the content route colours `pre > code.language-*` blocks with the
server's Shiki highlighter. It replaces only the text between the `code` tags with styled spans that
hold the same text.

For a PDF resource, the server's publish worker reads the title and page count within byte,
inflation and nesting limits. The media route serves the original bytes as an attachment to the
owner. The app transfers them to a sandboxed PDF viewer frame with an opaque origin.
The frame draws nearby pages with a bundled pdf.js parser, worker code and compressed CMaps.
Its CSP blocks fetch, XHR, sockets, workers and frames. It allows scripts only from the app's own
origin. A clicked web or mail link goes back to the parent, which validates the URL and opens it in
a new tab.

## Items

An item is a review, a pub or an Ask. Its id is the review id and its kind comes from the newest revision.
`apps/recense/src/db/repo/items.ts` reads items from `reviews`. A parent `items` table comes with
the first kind that can exist without a review revision.

Each owner has a set of named `tags` on this server. Each `item_tags` row records one contributor's
assignment to an item. The reviewer and the item's machine can each contribute. The read model
shows each tag once per item. Every reviewer device for that owner sees the same tags. Attach
copies agent contributions by name to a hub advertising `agent-tags`. Reviewer contributions stay
local. Tag edits leave item activity, inbox order, snooze and waits alone.

## Attached machines and the phone

An always-on machine can serve as the hub. `recense serve --tailscale` exposes its server through
Tailscale Serve HTTPS. `recense serve --public-url <url>` uses the user's own HTTPS proxy instead
and widens no bind. Pairing provides a one-time link, QR code and code for browser sessions.
A phone opens the same web app and can install it with Add to Home Screen. Its session has
reviewer privileges only.

A laptop attaches with `recense attach <pairing-link>`, storing the hub URL and a machine token.
Its CLI then publishes to and waits on the hub; it does not need a local server. The default
command prints the hub address, or opens it when the global `config.json` sets
`"openBrowser": true`. An unpaired browser sees the pairing page.

Attach records the pairing origin in a private `attach.pending` file before it asks the hub for
a token, and removes it once the attachment is saved. If a crash leaves that marker or a
`hub.token` without `attach.json`, the next attach or detach, holding `attach.lock`, revokes the
token only at the recorded origin, never sends a token that has no valid marker, and removes the
marker last. A token recense receives but does not keep is revoked at once; when the hub does not
confirm it, the error says to revoke the machine in the hub's devices.

Attach copies existing local reviews, including revisions, files, threads, comments,
Sends and open deliveries, while retaining review ids. A hub without the `diff-images` feature
receives reviews without their diff pictures and shows the affected files as text diffs or file
summaries. Repeating attach skips reviews already on the hub, so they never gain the omitted pictures.
Local copies become read-only links to the hub. Once attach marks a local copy as moved,
media removal on that machine keeps all its media, including files shared with other reviews.
This protects the files while attach uploads them. Detach makes new reviews local;
reviews already on the hub stay there. There is no two-way synchronization in the MVP.
A copy whose outcome is unknown keeps the review read-only here and says "Run recense attach
again"; the next attach finishes it. Only one attach runs at a time per state directory.

Reviews on the hub belong to its owner. Each records its origin instance, shown as an inbox
badge. A machine token can cross instances to read links to any of the owner's items or to post
a second-opinion batch with a valid code for that one item. Take and reply stay with the
machine's own reviews. If the hub is unreachable,
publish fails at once with one error line and changes nothing. A wait that cannot reach the hub
at startup also fails at once. A running wait that loses its HTTPS hub retries until its timeout;
if the hub is still unreachable then, the wait fails with the hub error line. Offline queuing is
deferred.
