# Using recense

Day-to-day use of the `recense` command: its settings, and how to publish a doc for review. To
install and set up recense first, start with [setup.md](setup.md).

## Configure

`recense config` lists the global configuration. `recense config add docRoots <folder>` lets agents publish docs
from a folder outside their repository. `recense config set openBrowser true` makes `recense` open your
browser instead of printing a one-time sign-in link. Run these yourself, never through an agent:
they change what your agents may publish.

The old state-folder config is copied once, only if the global config is missing, then renamed
`config.json.migrated`. An existing global config wins without merging the old file.
`RECENSE_HOME` moves only state; set `XDG_CONFIG_HOME` too for a separate config.
For `docRoots`, `openBrowser` and `projects`, publish and bare `recense` ignore a global config whose path or
links lie inside a repository holding the working directory, and warn. `recense config` refuses
there. An old state config inside such a repository is never read, copied or renamed.
A home-rooted dotfiles repository does not count. The server reads only `approvedActiveHours`, `approvedActiveLimit`, `doneDays` and `keys`
from the file and does not apply this check. A config path set by a repository's environment
is not detected when recense runs from a folder outside every repository.
If `XDG_CONFIG_HOME` is absolute, `recense service install` records it at install time.
Reinstall the service after changing it.

Approved reviews stay in Active for 12 hours by default. Set `approvedActiveHours` in the global
config file to whole hours from 0 to 720, or use Settings → Inbox to override it for this server;
Reset falls back to the file, then the default, and 0 moves approvals out of Active at once.
Active keeps at most 5 approved reviews by default, choosing the newest approvals. Set
`approvedActiveLimit` in the global config file to a whole number from 0 to 200, or override it
in Settings → Inbox; 0 keeps none.

Done shows items last changed in the past 14 days by default. Its heading has no count.
Set `doneDays` in the global config file to a whole number from 0 to 365, or change
“Keep done items in the inbox for” under Settings → Inbox. An item in inbox Done with a live
pin stays in Pinned and Done even after the window ends. Set it to 0 to keep only pinned items in Done.

Open Settings → Done to find ungrouped approved or retired reviews and pubs outside the bin,
including older items. Like the bin, it excludes moved local copies.
Search by title, machine, branch or project with the command palette's
fuzzy matching, or filter by kind, machine and project. Search and filters cover the whole list.
Choose “Show older” for the next page, or open a row to read its newest revision.

Active shows reviews that need you first (agent waiting, then unsent comments), followed by
To review, Answered and Approved. The newest change comes first inside each group.
A pub stays in To review after you send comments on it.

Keyboard shortcuts work on desktop and tablet. Press `?` to list them. Settings → Keyboard shortcuts
changes, turns off or resets a key. Alt+1 to Alt+9 and Alt+0 (⌥1 to ⌥9 and ⌥0 on a Mac) open the
first ten rows from the top, as the small numbers in the inbox and inbox pane show: Pinned, Active,
Snoozed, the groups and Done. A folded section's rows get no number, and the count goes on in the
next open section. An item pinned and shown in its own section too gets its number in Pinned.
With a filter set, only the rows shown count. The collapsed rail numbers its own list, pinned
items first, in the chosen view. It ignores folds and search and stops after ten.
recense keeps these keys while its page has focus, also where the browser uses them to switch tabs.
Settings can switch rows 1 to 9 to Ctrl (⌘ on a Mac), leaving row ten without a key, or turn them
all off to give them back to the browser. Ctrl+0 (⌘0 on a Mac) keeps resetting the browser's zoom.
Ctrl+Shift+P (⌘⇧P on a Mac) opens the command palette. Type a few letters of a command, or find
any review or pub outside the bin by title, branch, project or machine. This includes done items
older than the Done window and items the inbox does not list. An issue number finds the branch that
carries it. Done items appear after the rest. When more items match than the palette lists,
the last row in “Reviews and pubs” opens them all in Items. Move with the arrow keys and press Enter
to open the chosen item or run the command. Firefox keeps that key for a private window, so pick another one in
Settings there. In the config file, use
`"keys": { "inbox.next": "j", "file.toggleViewed": "shift+v", "review.snooze": null }`.
`null` turns a shortcut off. A key is one letter, digit or punctuation character, or `shift+`,
`mod+` or `mod+shift+` followed by a letter, or `alt+` or `mod+` followed by a digit.
`mod` means Ctrl, or ⌘ on a Mac.
See [api.md](api.md) for the command ids.

### Project settings

Save defaults for a repository or a folder in your global config. Check which entry applies
where you are. Agents run only this read form. Make changes yourself: every `recense config`
command that changes the file needs a terminal.

```sh
recense config project
```

In a repository, recense matches the `origin` remote. SSH and HTTPS addresses for the same
host and path share an entry. Path case matters. To stop publish from sending the repository's
web address with its reviews and pubs, run this inside the repository.

```sh
recense config project set omitRepoUrl true
```

Publish then sends no `repoUrl`, even when the manifest sets one, and drops any issue titles.
Issue numbers stay plain text. Publish still sends the manifest's `links` as written; the review
agent skips issue title lookups and adds no pull request or issue link of that repository. To
allow links again, run

```sh
recense config project set omitRepoUrl false
```

Outside a repository, set a project name for docs in the current folder and its subfolders.
`--project` overrides this name. The folder still needs permission through `docRoots`.

```sh
recense config project set name "Design notes"
```

For docs published outside the current worktree, the deepest folder that contains all the docs,
question sets and PDFs wins. This works even when you publish from a different repository.
Changes apply to the current folder's own entry. To clear its name, run

```sh
recense config project remove name
```

Both repositories and folders can have default tags. recense combines the manifest's tags,
`--tag` values, the repository's default tags and the doc folder's, in that order. The first
spelling wins. A publish carries at most eight distinct tags, default tags included, and is
refused above that. Add a tag with

```sh
recense config project add tags evening
```

Remove it with

```sh
recense config project remove tags evening
```

List all entries under `projects`. To remove one, use its exact key from the list.

```sh
recense config list
recense config remove projects example.com/acme/widgets
```

### Themes

To make your own theme, ask a coding agent such as Claude Code or Codex.
Settings → Appearance shows the text to paste, with a Copy button.
It links to the [recense-theme skill](skills/recense-theme/SKILL.md) at the running version's tag,
or at `main` for a build without a release.
Write what you want after "What I want:". This example links to `main`:

```text prompt
Make me a custom theme for recense. Read the skill at https://raw.githubusercontent.com/shllg/recense/refs/heads/main/docs/skills/recense-theme/SKILL.md and follow it.

What I want: a dark theme called forest, with deep green backgrounds and a warm amber accent. Keep it easy to read.
```

Other wishes work the same way, such as "a light theme called paper, with warm off-white
backgrounds and blue links" or "a theme called mono, based on Dark, with Iosevka for code and
Inter for text". The agent copies Dark, Light or one of your themes with `recense theme copy`,
changes only what you asked for and runs `recense theme check` until the theme is valid.
The skill is never installed. Then pick the theme in Settings → Appearance.

Themes live in the `themes` folder beside recense's global `config.json`, on the server your
browser reaches. `recense theme copy dark mine` writes `themes/mine/theme.json`.
You can also use `light` or another theme as the source. Each theme has its own folder.
`recense theme list` shows valid and refused themes. `recense theme check mine` reports
invalid values and text that is too faint to read, including syntax colours on `bg-sunken` code blocks,
diff lines, changed words, hovered lines (including context lines on `bg-hover` over `bg-surface`)
and selected lines.
Body text and plain code need 4.5 to 1 contrast; the seven syntax highlight colours need 3 to 1.
Inserted and deleted code tokens (`diff-add-fg` / `diff-del-fg`) need 3 to 1 on `bg-sunken`.
For docs shown as source, recense tests all ten code colours on `bg-reading` and on two
backgrounds composited over it, `mark-bg` (commented rows) and `accent-tint`.
Plain code needs 4.5 to 1 and the other nine colours need 3 to 1.
Choose `bg-selected` so code stays readable on active and selected rows.
The load check skips code on that background.
Diagram text colours `fg-1`, `fg-2` and `fg-3` must be opaque: the frame receives one colour per
Mermaid variable, and Mermaid draws it on several backgrounds. They need 4.5 to 1 on `bg-surface`
and `bg-sunken`. `fg-1` also needs 4.5 to 1 on `topic-bg-2` for notes, composited over both
`bg-surface` and the diagram's `bg-sunken`. Mermaid draws edge-label and state-label boxes at
half opacity over the diagram background; no check covers that blend yet.
The Download also checks `fg-reading` and
`fg-reading-strong` at 4.5 to 1, and `fg-reading-muted` at 3 to 1, on `bg-sunken` and on
`diff-add-bg` / `diff-del-bg` composited over `bg-sunken`.

The CLI commands refuse a themes folder whose path, real path or symlink hops lie inside a repository
holding the working directory, with the same home-rooted dotfiles exception as `recense config`.
The server reads this folder without that check, like `keys` and `approvedActiveHours`.

Edit `themes/mine/theme.json` to change colours or set `fonts.text` and `fonts.code` to a built-in font
(Geist, Inter, Roboto, Atkinson Hyperlegible Next, JetBrains Mono, Geist Mono, Roboto Mono or Fira Code)
or an installed font name.
Built-in names use recense's copy even when that font is installed.
The built-in files cover Latin and most Latin Extended letters in upright text.
Italic files cover basic Latin and Latin-1 only.
Most Vietnamese letters with tone marks and other scripts fall back to a system font.
To use another font on every device, including your phone, put its files in `themes/fonts/` and name them in `fonts.files`;
see [api.md](api.md#themes) for the format and limits. `recense theme check mine` reports missing or refused font files.
Recense's fonts stay as fallbacks. Each file names a Dark or Light base; omitted values use that
base. A token can reference a scale step, so changing that step recolours every token built on
it. A token set to a colour keeps its own value. The surfaces `bg-app`, `bg-surface`, `bg-sunken`,
`bg-raised`, `bg-reading`, `bg-reading-card` and `bg-inverse`, and the diagram text colours `fg-1`,
`fg-2` and `fg-3`, must be opaque, including when set through a scale reference.
See [api.md](api.md#themes) for the file format and readability pairs.

A theme can set `density` to `"compact"`, `"regular"` (the default) or `"roomy"` to change spacing, never text size.
On touch screens, compact keeps regular spacing so tap targets keep their size.

Recense lists up to 50 theme folders in name order. Each `theme.json` is at most 32 KiB.
The names `system`, `dark`, `light` and `fonts` are reserved.
The shared `fonts` folder, top-level files and dot entries are ignored. A symlink counts only when it points to a folder;
links to files, missing targets and link loops are skipped like top-level files.
Keep the `themes` folder at 1000 entries
or fewer, including hidden files and other entries; a larger folder shows a folder error and no themes.

Pick the theme in Settings → Appearance on each device, including your phone. Saving the file
updates open pages within a few seconds. Before accepting HTTP requests, the server waits at
most one second for a baseline of the themes. A baseline ready in time sends no event. If
it takes longer, the server starts anyway. The first fingerprint keeps running and sends one
theme event when it finishes. Stopping the watcher prevents that event. The server checks every
two seconds after the wait, even without open pages, and skips checks while one is running. A
hung fingerprint leaves the watcher idle without blocking server startup or shutdown.

Each tab runs one theme fetch at a time. It fetches at start, when the picked name changes in
this or another tab, on a theme event, and when the event stream opens. Several triggers during
a fetch queue one more fetch after it ends. Results count only for the name still picked when
they arrive. An error keeps the current version and waits for another trigger. Stopping the sync
aborts its fetch and ignores its result; System, Dark and Light need no theme fetch.

Each tab keeps its own last valid version. It ignores other tabs' saved copies of a theme it
already holds. The browser saves a bare `ThemeValid` in `recense.theme.custom`, without a timestamp.
That saved copy seeds a tab at load or on a switch to a theme it does not hold, if the name matches.
The tab parses it only when it needs a seed and the text or name changed. After a fetch for the
still-picked name, a valid entry updates the held version and the saved copy if they differ.
Identical writes are skipped. An unchanged state causes no notification or CSS update. If a file
becomes invalid or disappears, the tab keeps its held version and Settings shows why.

Selecting in Settings keeps the version the tab holds for that name, else adopts a matching
saved copy, else uses the selected entry. It saves that version before writing the pick so other
tabs can find it. The pick change starts a sync. Settings' list has its own query; theme events
cancel any pending list fetch before refreshing it. Stream open also refreshes older queries.
The pick applies to this device only.

Download links read the tab's store. System passes no theme; Dark and Light pass themselves.
A custom name is passed when the tab's check for that name found it valid. Otherwise the link
uses the base of its held version for that name, or passes no theme if none is held. See the API's
[Themes section](api.md#themes) for the complete pairs and sync rules.

## Publish a doc

Publish a PDF or any UTF-8 text file to get a review URL.

```sh
recense publish docs/plan.html
```

It prints the review URL, such as `http://127.0.0.1:3636/r/<review-id>`.

`recense publish paper.pdf` publishes the PDF on its own. The pub opens in the built-in viewer.
If you name a PDF over 25 MiB, recense refuses it and reports the file name and the limit.

After editing a PDF or text file, publish the same path to add a revision at the same URL. Use `--key plan`
to keep one review when the generated file's path changes, or `--new` to start a separate review.
`--review <id>` updates a review directly. Add `--json` for the full result; the `--manifest` form
continues to print JSON. Markdown and HTML render by default; other text files show their whole
source with line numbers and syntax highlighting where available. `--source` shows every text doc as
source, including Markdown and HTML, in the path shortcut only. It cannot combine with
`--manifest`; a manifest sets `view: "source"` per doc instead. For example,
`recense publish --source notes.md` keeps Markdown syntax literal. Source docs must be valid UTF-8
without NUL and at most 1 MiB. PDF is the only binary format you can publish directly.

A folder walk skips names that look like secrets (Markdown and HTML files publish whatever their
name), folders named exactly `secret`, `secrets`, `credential` or `credentials` in any case below
the folder argument, binary files other than PDFs, files that are too large or unreadable, and files
shown as source that hold a private key (walked Markdown and HTML that render are not scanned).
Below a folder argument, a doc asset inside such a folder or holding a private key is not uploaded
either. A file or folder named explicitly is published as named, so never name a credential file or
a secrets folder explicitly. Name a public file the walk skipped, such as `passwords.ts`, to publish
it. Skip warnings stop after 20 (`SHORTCUT_LIMITS.warnings`), followed by a count of additional
skips. Each folder argument still gets a summary line counting the published files. CSS and
JavaScript files in a folder also appear as source docs, even when an HTML doc uses them as assets.

A review can carry up to 50 PDFs of up to 25 MiB each. List a PDF in the manifest with
`"resources": [{ "path": "spec.pdf" }]`, or link to it with `[Read the spec](spec.pdf)`.
For writeup links, keep the PDF inside the repository or published root and use a path from that root.
For Markdown and HTML links, keep it inside the linking document's folder and use a path from there.

Embed a PDF with Markdown image syntax (`![Spec](spec.pdf)`) or an HTML `embed`, `object` or
`iframe` to show a card with the first page, title and page count. Tap the card to open the viewer.
If your device is short on memory, go to **Settings → PDF previews** and choose **Lighter**
to skip large images or **Off** to skip drawing previews.

The files and folders you name must include at least one text document or PDF.
You can publish a folder of PDFs on its own. With only PDFs, recense opens the first PDF in
review path order. Use `--title` to name the pub. Otherwise recense uses that PDF's title
from its metadata or, if unavailable, its file name.

In the Docs tab, open a PDF under
**Resources** to read it in the built-in viewer. Pages fit the pane width when you open the PDF.
Use the − and + buttons to zoom, or select the percentage between them to fit the width again.
You can also pinch with two fingers or zoom with Ctrl and the scroll wheel. On the keyboard,
use Ctrl (Command on Mac) with + or − to zoom and with 0 to fit the width.

You can name several files or a folder. A folder bundles its visible text files and PDFs with the
images and assets its documents reference; dotfiles, `.git/` and `node_modules/` are skipped. Symlinks
leaving the folder are refused. Markdown docs show local PNG, JPEG, GIF, WebP and AVIF images
referenced relative to the doc, such as `![Alt](shots/before.png)`. Remote image URLs do not show.
Markdown image paths use the renderer's local-path rules: `./shots/before.png` is allowed;
encoded separators such as `shots%2Fbefore.png` and secret-looking names such as `api-key.png`
are skipped with a warning. Images are found in a worker under the render timeout. If discovery
fails or times out, publish warns once with an escaped doc reference and the fixed reason
`published without images: image discovery failed or timed out`; the doc still publishes, with
no images. If the image-reference byte cap is reached, publish warns once for that doc:
`some images left out: too many image references`. The images found before the cap still publish.
These rules also apply to `--manifest`.

The default key uses the instance and the sorted, distinct real input paths, so reordering the
arguments keeps the URL. Adding files inside a named folder also keeps it; changing the set of
input paths needs `--key` to keep one review.

Use `recense publish --questions questions.json` to publish an Ask. Add doc paths to publish
the questions with a document. On a pub or review, the **Questions** tab shows how many
questions are open. On a phone, look for it in the bottom row. The next **Send** delivers
your answers together with your comments. Open questions do not block **Approve**.

The questions file uses the same allowed roots as published docs.
With `--manifest`, declare the file with role `questions`.

```json
{"version":1,"questions":[{"id":"keep-summary","type":"yes-no","prompt":"Keep the summary?"}]}
```

Agents use `--keep-retired` for an Ask's follow-up rounds. If the reviewer retired the review,
the command refuses to publish a new revision and leaves the review retired.

`--main <path>` selects the opening text doc, using its bundled path or its path from the current
directory. Otherwise recense picks the only doc, `index.html`, the only HTML doc, `index.md`,
`README.md`, the only Markdown doc, then the first doc in path order. The title comes from
`--title`, that doc's HTML title or first Markdown `#` heading, then its filename, capped at 200
characters. A source main doc uses its filename as the inferred title.

Docs must be in the current worktree or an allowed `docRoots` folder. For another folder, run
`recense config add docRoots <folder>` yourself first; temporary folders need permission too.
Publishing while the server is stopped saves the review and prints its URL; run `recense` or
`recense service install` to open it. An attached machine publishes to its hub.

### An HTML file in recense's look

Give a local HTML file recense's look before opening it on its own:

```sh
recense look docs/plan.html
```

The command changes the file in place. Run it again after editing; a second run without changes
writes nothing. The file follows the reader's light or dark mode. When exactly one theme is valid,
it uses that theme's colours. Pick one with `--theme <name>`, or use `--no-theme` for recense's own
colours. With several valid themes, it uses recense's own colours and says how to pick one.
A page marked `<meta name="recense-look" content="custom">` stays unchanged.
The file stays self-contained, adding about 200 KB for the default fonts. Publishing still works
the same. Diagrams remain source text when the file opens outside recense.

## Hand a review link to an agent

Use **Copy link** on a paragraph, heading, topic, HTML passage or comment thread.
Paste the link into the agent with the task you want it to carry out.

```text prompt
Read this link with recense and file an issue for the missing test it describes.
http://localhost:3636/r/11111111-1111-4111-8111-111111111111?tab=writeup&from=1#block-checked-abcd1234
```

The agent can use the MCP tool `read_link` or run the command with the copied URL in quotes.

```sh
recense read 'http://localhost:3636/r/11111111-1111-4111-8111-111111111111?tab=writeup&from=1#block-checked-abcd1234'
```

```text
{"reviewId":"11111111-1111-4111-8111-111111111111","title":"Search tests","linkedRevision":1,"latestRevision":2,"revision":2,"spot":"paragraph","where":{"area":"writeup","section":"Checked"},"markdown":"Search still needs a test for an empty query."}
```

A link to a whole item, as the address bar shows it, returns its newest revision: the writeup,
topics, docs, the diff with line numbers, questions and comment threads, each with the ids a
comment would point at. Paste it into the agent the same way. A large item comes in pages, each
readable on its own. When the JSON has `next`, read the next page with the same link and that
value.

```sh
recense read 'http://localhost:3636/r/11111111-1111-4111-8111-111111111111' --next 3.2.14.1024
```

An attached machine reads from its configured hub, even when the link names localhost.
If the spot moved or disappeared, the JSON includes a `note` explaining which content you received.

## Get a second opinion

Open the item's menu and choose **Get a second opinion**. Paste the copied text into another
agent session. The first line, `Use the recense-opinion skill to give a second opinion:`, names
the skill, which the agent gets with [recense's other skills](setup/agents.md). The second line
is the command, `recense opinion '<link>' --code op_…`. Use the full code from the clipboard.

The code works for 24 hours on the server's own machine or a machine paired with that server.
Keep the server running. To revoke all active codes for this item, choose
**Revoke second-opinion codes** in the same menu.

The agent follows the skill and the printed guide to read the whole item, using `--next` for
any further pages.

```sh
recense read 'http://localhost:3636/r/11111111-1111-4111-8111-111111111111'
```

Suppose `recense read` shows `Retry **every** request after a timeout.` in revision 2.
The agent copies the block ID and quotes plain words that appear exactly once in that block.
It leaves out the Markdown markers, link URLs and backslash escapes that the read adds to
writeup and Markdown doc text. It quotes code, HTML page text and topic summaries exactly
as shown. In this example, the quote in `opinion.json` is `Retry every request`.

```json
{
  "revision": 2,
  "label": "Checkout",
  "summary": "Test what happens when the store saves an order but the response times out.",
  "comments": [
    {
      "target": {
        "kind": "writeup-span",
        "blockId": "overview-4f7ca8e9",
        "quote": "Retry every request"
      },
      "body": "Could a retry place the same order twice? Reuse the order ID on each attempt."
    }
  ]
}
```

The agent posts the batch with the same code, shortened here.

```sh
recense opinion 'http://localhost:3636/r/11111111-1111-4111-8111-111111111111' --code op_… --post opinion.json
```

You see the comment beside the passage and the summary on the item. A muted **Second opinion**
card shows the verified machine name. The agent chooses the label after “calls itself”.
The separate +N count shows visible second opinions.

- **Adopt** opens a reply with “I agree with this comment. Please address it.” You can save it
  as written or edit it first. **Reply** starts blank. Both show any draft you already wrote.
  Closing the reply before you edit it leaves no draft of the suggested sentence. A saved
  reply counts as one of your unsent comments.
- **Dismiss** sets a point aside. Choose **Undo** right away or open **Dismissed** in
  **Comments** and choose **Restore** later.
- Open the contributor count at the top of **Comments** to **Hide** or **Show** a contributor
  across this item in this browser. A direct link still opens the thread. **Delete all…**
  permanently removes that contributor's comments on this item, including dismissed ones.
  Picks you followed in a Send stay. If those are the only comments left, **Delete all…** disappears.
  Your own saved replies stay. If a thread disappears while you have a draft reply,
  **Unsaved comments** in **Comments** keeps the text with **Copy text** and **Discard**.

When you press **Send**, the author agent acts on your comments, instructions and any picks you follow.
A comment you replied to goes with your reply. Dismissed comments stay out. Other second
opinions go along as context, even if you hid them.

### Ask another agent to recommend options

On an Ask, paste the second-opinion command into another project's session.
Add a prompt that says what to check.

```text prompt
Check how the warehouse imports orders. Should the shop retry a failed export within the hour?
Pick Yes or No on the Ask and cite the code that handles duplicate orders.
Skip questions the warehouse can't help with.
```

Each pick shows the contributor's recommendation and reasons. The question stays open.
For earlier picks, **Reasons** shows which revision the contributor read. Changing only
the context leaves the question unchanged, so the pick still counts.
You can take one contributor's picks as answer drafts, edit them and send your answers.
Save or discard any unfinished notes on the questions before you press **Take**.
**Take** saves nothing if the picks changed since the page last loaded them.
It takes that contributor's picks for all open questions, so check the drafts before **Send**.
For an unanswered question, you can follow agreed picks on Send or leave it open.
If picks disagree, answer the question yourself or leave it open. A changed question needs a fresh pick.
Before approving a review, send the picks you chose to follow or choose **Leave open**.
After Send you can change your decision by answering the question or following new picks when
**Follow** appears again. Followed picks stay in Comments without **Dismiss**.
The author agent acts only on the options you followed or answered. The reasons stay context.

## Tag items for later

Give a report a tag when you publish it, then use the same name to find it.

```sh
recense publish report.md --tag evening
recense ls --tag evening
```

Agents can see every tag on their own machine's items and remove only the tags they added.
Replace `<id>` with the item id from `recense ls`.

```sh
recense tags <id> --add later
recense tags <id> --remove later
```

```text prompt
Publish your finished report with the tag evening so I can find it when I review your work tonight.
```

## List your reviews and check the connection

`recense ls` lists the reviews this machine published, newest first, one line each: id, state, last
update, title and URL. It also lists snoozed and finished reviews, and it never shows comments. The
update time is UTC. Add `--json` for one JSON object with an `items` list. It shows at most the
newest 100. Each JSON item also carries its `tags`, its `branch`, the `newest` revision and the `approved`
revision. Each revision is `{ revision, head, diff }`, or `null` when there is no such revision.
`head` is a full commit id, `worktree` or `null`. The `diff` gives the number of code diff files
and a digest of their old and new sides. A review of docs or a plan alone has zero diff files.
`turn` is `agent` after a Send on the newest revision that has not been set aside, `reviewer`
otherwise, or `null` for an approved or retired review or one without a revision.
`answerWaiting` is true while a Send still awaits delivery confirmation and has not been set aside.
An approval of an older revision counts only while a delivery holds it with a live lease.
`answerKind` is `go` if any Go waits, `approve` if only approvals wait, or `null` if nothing waits.
Listing takes nothing, and a later Send can change the kind before you take the answer.
An older server or hub that omits `diff`, `answerWaiting` or `answerKind` gives you `null` for that field.
A local copy of a review moved to a hub reports `null` for all three fields because its Sends and
deliveries now live on the hub.

To check which commit an approval covers, run `recense ls --json --head <sha>` with the full commit
id (40 or 64 lowercase hex characters). It lists only reviews whose approved or newest revision has
that head. The publisher supplies the head and branch. To rely on an approval, require
`approved.head` equal to `<sha>`, `approved.revision` equal to `newest.revision` and the expected
`branch`. Require `approved.diff.digest` to equal the digest of your change from its merge base
to `<sha>`, using the rule in [docs/api.md](api.md). A match means the revision held exactly those
file versions, without proving the reviewer opened each one or checking file modes. For a change
with a binary file or a side over 1 MiB, you can accept a matching `approved.diff.hashDigest`
only after checking every `hashOnly` side against your own copy as docs/api.md describes. Also require
`answerWaiting` to be `false`. If your agent takes an approval that is not yet confirmed together
with a later Go, the approval is set aside and the review reopens. A Send after a confirmed
approval does not revoke it. Once that Send is confirmed too, the item still reads as approved with
`answerWaiting: false`, and the list cannot show that the Send happened. Any agent on the same
machine can take and confirm the review's answers. Keep a record of every answer taken for the
review, for example by letting one agent take them all. Do not merge while any feedback taken
after the approval is unhandled. Only a new revision clears the approval. A Go answered with
replies alone, such as an `explain` Go, leaves it in place.

An item with `newest.head` equal to `<sha>` and `approved: null` means the commit is published
but has no approval on this review.
Listing reads only, takes no comments and changes nothing.

`recense status` shows whether this machine is `local` or `attached`, the server or hub address,
the hub name when attached, this machine's instance name, whether the server or hub answers, and
the `recense` version. Add `--json` for the same fields as JSON, where `address: none` and
`instance: none` in the human form are `null`. It prints no token, creates no file, and reports a
server or hub that does not answer instead of failing. Use `--line` for the branch's review in
[Claude Code's status line](#show-the-review-in-claude-codes-status-line).

## Show the review in Claude Code's status line

`recense status --line` prints one short line, such as `recense r3 · your turn`,
`recense r3 · agent's turn`, `recense r5 · approved` or `recense r5 · retired`.
It shows the review that `recense publish` made for the current folder's branch on this machine.
When the server does not report whose turn it is, an open review shows only `recense r3`.
Any of these lines ends with `· branch moved` when the branch's commit differs from the revision
the line shows, the approved one for an approved review, such as
`recense r5 · approved · branch moved`: the approval no longer covers the branch's head.
A commit, amend, reset or rebase after the publish all count.
A revision published from the working tree never shows it.
It needs a server or hub that lists `agent-review-key` (this recense version or newer) and prints nothing otherwise.

It prints nothing when the branch has no review, when no server or hub answers, and on any other error.
When the check for a moved branch fails, or the branch changes while the line is built, it prints
the line without `· branch moved`.
It always exits 0. It reads only, never starts a server and never prompts.
It also prints nothing when the recense it runs is installed inside the repository.
The command gives up after 2 seconds; `RECENSE_STATUS_LINE_DEADLINE_MS` (100 to 10000 milliseconds) changes that.

Paste this prompt into Claude Code:

```text prompt
Add recense to my Claude Code status line. In my ~/.claude/settings.json, add a statusLine setting of type command that runs recense status --line.

Keep any existing status line by printing both: the existing command's output, a separator, then recense's line. Show me the change before saving it.
```

Settings → Integrations shows the same prompt, with a Copy button.

Without an existing status line, the setting should look like this:

```json
{ "statusLine": { "type": "command", "command": "recense status --line" } }
```

Claude Code runs the command after each assistant message and shows its output below the prompt;
it passes session data on standard input, which `recense status --line` ignores: it uses the folder
it runs in.

## Add screen recordings to reviews

A review writeup or a Markdown doc can show short MP4 or WebM recordings of UI flows.
recense plays them on tap at every width, with the alt text as the caption.
It does not record them: each project records its UI with its own tool, such as chrome-devtools-mcp or Playwright for a web app.

Paste this prompt into a project's coding agent, such as Claude Code or Codex.
The agent picks a recording tool, records one test flow and, once you agree, writes the setup into the project's agent instructions, so later sessions record the same way:

```text prompt
Set up screen recordings for this project, so you can attach short recordings of UI flows to recense reviews.

1. Pick how to record this project's UI without opening a window on my screen. For a web app, use what the project or your setup already has: chrome-devtools-mcp's screencast_start and screencast_stop, or Playwright's video recording. Otherwise, propose a tool and ask me before you add anything.
2. Record one short test flow on this machine. Check that the file plays and shows the flow.
3. Write the setup where this project keeps its agent instructions: the tool, how to start the app, its address, how to sign in, where recordings go (a folder git ignores), which changes get a recording, and what a recording may show if this team already has a rule about that; do not make one up. Never write a password or token into it.

Rules for every recording:
- Real time, one to one: never trim, pause, cut or speed up a recording, also not while you think. Plan the steps before you start recording, and give each step time on screen so a reviewer can follow it.
- One flow per recording. Aim for under 90 seconds. Go past 3 minutes only with the reason in the caption.
- Save as MP4 or WebM. When ffmpeg is installed, convert to H.264 MP4 so phones can play it. Without ffmpeg, tell me once that some phones can't play the recordings.
- Attach recordings to the recense review as the recense-review skill describes.

Show me the setup before you save it.
```

Settings → Integrations shows the same prompt, with a Copy button.

For example, take a web app that runs with `pnpm dev` at `http://localhost:5173`, in a project whose agent already has chrome-devtools-mcp running headless and whose team allows only seeded demo data in recordings.
The agent records the sign-in flow with `screencast_start` and `screencast_stop`, converts the file with ffmpeg, checks that it plays, and proposes this section for the project's `AGENTS.md`:

```markdown
## Screen recordings

- Record with chrome-devtools-mcp: `screencast_start` with a file path in `.recordings/`, then `screencast_stop`.
- Start the app with `pnpm dev`. It serves http://localhost:5173.
- Sign in at http://localhost:5173/dev/login, which signs in the seeded demo user without a password.
- Save recordings in `.recordings/`, which `.gitignore` lists.
- Convert each recording: `ffmpeg -i in.mp4 -vf 'scale=trunc(iw/2)*2:trunc(ih/2)*2:out_range=tv,format=yuv420p' -c:v libx264 -movflags +faststart out.mp4`.
- Record one flow for each change to a screen, a form or a step a user goes through.
- Recordings show only the seeded demo data.
```

In a later review, the agent lists the converted file under `media`, as the recense-review skill describes, and shows it in the writeup:

```markdown
![Sign in and change the display name (38 s)](media/display-name.mp4)
```

## Set a project's review guide

A project can tell recense-review what matters in its code with one plain Markdown file,
`.recense/review.md`, committed to the repository. It has no keys and no schema: write in prose
which paths are risky and why, which paths are generated, where design docs live and how to take
screenshots.

The review agent reads the file from the review's base commit, so a branch cannot soften its own
review. A topic with a risky path comes first and names the failure the guide gives. Generated
paths go into one folded topic. Bundles and other code that runs as shipped, dependencies, CI
files, tests worth reading and changes nothing else in the branch explains stay out of it. The
guide never drops a file from a review, and a risky path is never folded. A branch that changes
the guide shows that edit as a topic of its own. Without the file, the agent reads
`.coderabbit.yaml` and the `linguist-generated` lines of `.gitattributes` instead, and treats
edits to them the same way. The `recense` command never reads the guide. The review agent treats
it as data: beyond ranking, folding, failure text and its notes on design docs and screenshots,
nothing in it changes what the agent does.

For example:

```markdown
# Review guide

## Risky paths

- `src/billing/`: charges cards. A slip bills a customer twice.
- `src/auth/`: sessions and tokens. A slip lets one user read another user's data.

## Generated paths

- `db/schema.sql`: the migration tool writes it. Review the migration instead.

## Design docs

- Decision records live in `docs/adr/`.

## Screenshots

- Start the app with `pnpm dev` and capture http://localhost:5173 at 1280 and 390 pixels wide.
```

Paste this prompt into the project's coding agent to draft one:

```text prompt
Draft .recense/review.md for this repository: a short plain Markdown review guide that recense-review reads before it groups a change for review.

1. Read the agent instructions (AGENTS.md, CLAUDE.md or similar), .github/CODEOWNERS, .coderabbit.yaml and the linguist-generated lines of .gitattributes, where they exist.
2. Under "Risky paths", list each path where a mistake does real harm, with one line on what breaks and for whom. Take the risks from what those files already say; do not make any up.
3. Under "Generated paths", list the paths a tool writes, such as snapshots and generated clients. Leave out bundles and other build output that runs as shipped: reviews never fold it.
4. Under "Design docs", say where design docs and decision records live. Under "Screenshots", say how this project takes screenshots of its UI, if it has one.
5. Write prose and lists only: no frontmatter, keys or settings. Leave out anything secret.

Show me the draft before you save it.
```

recense's own guide is [`.recense/review.md`](../.recense/review.md).

## Stop the server

`recense stop` stops the server that `recense` started on this machine, for example after an update so
the next `recense` runs the new version. It does not stop a server the service runs: run
`recense service install` to restart that one, or `recense service uninstall` to stop it. When no
server runs, it removes a Tailscale Serve route that a crashed `recense serve --tailscale` left.

## A look around

The inbox lists reviews and published docs, with the ones that need you first. A phone shows
the same groups as a desktop. Choose All, Reviews or Pubs at the start of the search field.
Reviews includes published docs with a waiting agent. Search the chosen view with up to eight
words and 200 characters. Each word matches letters in order within a title, branch, machine
name or project, ignoring case. For example, “qr” finds “Quarterly report”. Choose “Open items”
in the inbox or its collapsed rail to carry that search into Items.
Choose “Move to group…” in a review's or doc's ⋯ menu to keep it in a named group, with its own
section between Snoozed and Done. Rename or delete a group from the group's ⋯ menu.
Deleting a group makes its items eligible for the usual inbox sections. An unpinned item
that has left Active and aged out of Done is still available in Settings → Done unless it is a
moved local copy.

Choose “Pin” in a review's or doc's ⋯ menu, or “Pin or unpin the review” in the command palette
(Shift+P), to keep it in Pinned at the top of the inbox. A new pin joins at the bottom of Pinned.
Drag a pinned row with the mouse to move it, or choose “Move up” or “Move down” in its row menu
(right-click, Shift+F10 or the menu key, or a left swipe and ⋯ on a touch screen).
With a filter set, a row moves past the next shown pinned row. The order shows on every device.
A pinned item that would be in Active shows only in Pinned. One in Snoozed, a group or Done
shows in both, with a pin mark in its own section. “Unpin” takes it out of Pinned.

Right-click an inbox row for actions such as Pin and Move to group. On desktop and tablet,
the review's ⋯ menu also offers Comment on review, Download and Review details.
On a focused row, press Shift+F10 or the menu key. On a touch screen, swipe left and tap ⋯.

<p>
  <img src="images/inbox-desktop.png" alt="The inbox on a desktop, with six reviews and docs" width="73%"
  >&emsp;<img src="images/inbox-phone.png" alt="The inbox on a phone" width="21%">
</p>

A plan or other doc that comes with a review opens next to its diff, with its diagrams drawn and
your comments beside the text. A tinted passage, or the count in the margin, opens its thread
beside the text. Press `,` and `.` to step through the comments.

HTML pages use `<pre class="mermaid">` containing Mermaid source. recense draws it in light and
dark mode, also on custom pages. The page's own scripts never run.
`<pre><code class="language-mermaid">` works too.
Escape `<` as `&lt;` and `&` as `&amp;` in the source, because recense reads the `pre`'s text.

In recense's look, `<pre><code class="language-ts">` shows its code in the same colours as a
Markdown doc, in light and dark mode. A block without a language, or with one recense does not colour,
stays plain.

Diagrams colour the classes `blue`, `orange`, `purple`, `yellow`, `teal`, `tan` and `pink` as group
fills in light and dark. They mark states with `breaks` (red), `mayBreak` (orange), `bugPath` (a blue
border) and `repeats` (a dashed purple border) in both modes. These are the names the statechart
skill writes. The colours apply to states, composite states, flowchart nodes and subgraphs.
A mark shows over a group fill. A `classDef` for one of these names in the diagram wins over
recense's colours for that class. A hand-drawn diagram (`look: handDrawn`) keeps Mermaid's sketched
fills, so give it a `classDef` instead.
In light and dark, a change graph marks parts with `added` (green), `changed` (amber) and `removed`
(red with a dashed border, so it reads without colour). A `classDef` for these names wins too.

![A plan doc with a state diagram and a comment thread](images/doc-desktop.png)

Your saved comments stay unsent until you press Send. The Comments tab lists them and counts
[second opinions](#get-a-second-opinion) separately. The Send bar lets you pick how the agent
should act on your comments.

![The Comments tab with three unsent comments and the Send button](images/send-desktop.png)

On desktop and tablet, choose Download in the review's ⋯ menu. On a phone, choose Download in the
top bar's More menu. This saves the current revision as one HTML file that opens offline in any
browser, so you can send it to someone who cannot reach recense. A code review's file holds
its writeup; a published doc's file holds that doc. Downloads leave PDFs out, so downloading a pub
with only PDFs saves an empty page. Tick Code diff to add each topic's changed files
and their added and removed lines after the writeup. You can tick docs to add them. With any doc
ticked, the download is a ZIP holding the writeup file (or the pub's base doc) and one HTML file
per selected doc. Rendered and source views of the same path are separate choices; source choices
say “source” beside the path. Links between files stay plain text. Diagrams show as their source
text. Tick Comments and replies to add the sent comments and the agent's replies next to their
text; unsent comments stay out. File names are made safe for Windows too. Size and CSS processing
limits are shared across the download. A doc that does not fit is replaced by a page with its
title and a left-out note.

An HTML doc's comments come in a separate list or file, never inside the doc.

## Coming from emend

recense was called emend until 0.17.1 and was published as `@shllg/emend`. The same project, with a new
name. To move over:

1. Stop the old server, or the old service: `emend stop`, or `systemctl --user stop emend` on Linux,
   `launchctl bootout gui/$(id -u)/dev.emend.server` on macOS.
2. Uninstall the old package, so that its `emend` command does not clash with the new one: for
   example `npm uninstall -g @shllg/emend`.
3. Install the new one: `npm install -g @shllg/recense`. The `emend` command stays for now, prints one
   line that says it is now `recense`, and runs `recense`. It goes away in a later release.
4. Run `recense`. On first start it moves your state folder (`~/.local/share/emend`, on macOS
   `~/Library/Application Support/emend`) and your config folder (`~/.config/emend`) to their `recense`
   names. Every start also renames the database file `emend.db` (with its `-wal` and `-shm` files) to
   `recense.db` in the state folder it uses, so a folder you picked with `EMEND_HOME` or `RECENSE_HOME`
   keeps its place and gets the new file name. Only a run without either variable moves the folders, so a
   worktree or a test run never moves your real ones; with a variable set, a config folder that still has
   the old name is read in place. recense deletes nothing. It refuses, and moves nothing, while any
   process still holds the old database (a server, or an `emend wait`): it names the process id; stop it
   (`recense stop` reaches an old server too), then run `recense` again. On a system where recense cannot
   see open files, it asks you to rename the three database files yourself. When both state folders
   exist, one line on stderr says that the old one is left alone. `EMEND_STATUS_LINE_DEADLINE_MS` is read
   as `RECENSE_STATUS_LINE_DEADLINE_MS`.
5. If you used the service, run `recense service install`. It reads the old service's options and its
   `EMEND_HOME`, stops the old `emend` service and waits for it, moves the state, installs the `recense`
   service with the same options (the old `EMEND_HOME` becomes `RECENSE_HOME`), and only then removes the
   old unit. If a step fails, the old service runs again or the new unit is already written with the old
   options, so run the same command again. `recense service status` says when an old one is still
   installed.
6. Reinstall the Claude Code plugin as `recense`: `claude plugin marketplace add shllg/recense@release`,
   then `claude plugin install recense@recense` (in your own terminal). Run `recense skills install`: it
   replaces the old `emend-*` skill links with `recense-*` ones.

`recense update` updates `@shllg/recense` only. It leaves an old `@shllg/emend` install alone, and `emend update`
never learns about the new name, so do steps 2 and 3 once by hand. The refusal in step 4 clears when no process
holds the old database any more: stop that process, or reboot, and run `recense` again.

Browsers pair again only when you also moved to another address; a signed-in browser stays signed in,
and its saved settings move over on the first load.
