# UI guide

How to change what the reviewer sees in `apps/web`. Section 1 holds the north star and the UX
principles: the direction every change moves in. Sections 2 to 10 hold the rules. Each rule names a
value, a token, a behaviour or a state that must exist. Breaking a rule, or making a principle's
check worse, is a defect; anything beyond the principles and the rules is taste. Check at desktop
1600×1000 and phone 390×844, in Light and Dark (`localStorage["recense.theme"]` = `light` or
`dark`, then reload). Values live in `apps/web/src/styles/`; where a rule and the code differ, the
code wins and the rule gets fixed. The principles are targets: where the code still falls short of
one, an issue moves the code and its rule toward it. A rule marked **Planned (#N)** describes what
issue #N builds. Until that issue lands, the rule's **Today** note describes the code, and the gap
is no defect; new code does not copy what the note describes. The issue removes the mark and the
note. `.claude/rules/content-isolation.md` comes first.

## 1. North star and UX principles

**North star: the content is the interface.** The reviewer's attention belongs to the agent's work:
the writeup, the pubs and, when they choose, the diff. recense should feel like paper, not like a
tool.

Each principle has a rule and a check that measures it. Where a rule in sections 2 to 10 still
differs from a principle, that rule describes today's code and stays until an issue changes it.

1. **Content first; chrome recedes.**
   - Rule: the reading surface gets the screen. Chrome is quiet text on hairlines, with fills only
     for a state. Headers fold away while reading.
   - Check: measure the content share of the viewport. A change never lowers it.
2. **Decision first, detail on demand.**
   - Rule: every surface opens with what the reviewer must decide. Detail is one deliberate step
     away, at most two levels deep. The first screen holds about four groups.
   - Check: at 1280×800 and 390×844, the ask (decisions owed, TL;DR) shows without scrolling.
3. **Writeups and pubs lead; the diff is ranked, chunked and honest.**
   - Rule: reading comes first. When the reviewer opens the diff, it follows topic rank, then
     reading order, never the alphabet. One topic reads as one chunk with a clear start and end.
     Viewed state follows the file's content. Coverage shows calmly at Approve.
   - Check: file order matches the topic order; a changed file loses its viewed mark; Approve
     names what was not viewed, without blocking.
4. **Comfortable reading by default.**
   - Rule: a browser with nothing stored starts at Narrow, with about 60 to 75 characters per
     prose line. The reader's width choice persists, so readers who prefer longer lines keep them.
     Code, tables and diagrams may use the full column. Prose stays at 16 px or more, with a line
     height near 1.6. Light and dark both stay first-class.
   - Check: count characters per prose line at 1280, 1600 and 1920 px with the default width.
5. **The accent is scarce.**
   - Rule: ochre marks only Needs you, open questions, the reviewer's unsent work, Send and focus. Links are text
     colour with an underline. New in this revision uses the violet of "Changed in revision N".
     Red stays for errors and High risk.
   - Check: count accent elements on the opening screen.
6. **Quiet, not hidden.**
   - Rule: actions used on every review stay in reach: comment, Send, Approve. An action for one
     item shows when the reader points at it, focuses it or picks it, never as a permanent icon
     beside every paragraph. A pick or text selection offers Cancel, Copy link and Comment in one
     bottom bar. Copy link copies one URL that opens the review at that spot and confirms with "Link copied".
   - Check: on the phone, count controls that are not content in the first screen.
7. **Never move under the reader; resume exactly.**
   - Rule: live updates never shift what the reader sees. Position, open folds and unsent drafts
     come back per review. A returning reviewer sees what changed since they looked.
   - Check: no layout shift during a live update; reload restores the reading position.
8. **State is calm and certain.**
   - Rule: every review answers three questions at a glance: reviewed, changed, PR state
     (`VISION.md`). Agent state is one word, a mark and a time. No motion that never ends.
   - Check: after five seconds, nothing on screen moves without the reader's action.
9. **Configurable within guarantees.**
   - Rule: the default theme is the product. Keep settings to theme, text size, width, density,
     Changes level and PDF previews.
     Themes change semantic tokens only; contrast is checked when a theme loads; density changes
     chrome, never reading text or touch targets.
   - Check: every theme passes the readability pairs; tap targets stay 40 px or more at every
     density.

Three rules carry principles 1, 6, 7 and 8 into commenting. Each lists the gaps that remain as
known exceptions, not to copy.

- **Writing a comment never makes the page talk.**
  - Rule: while the reviewer writes, only the composer changes. Nothing outside it reports on the
    draft, and no action greys out because of it.
  - Check: type in a new composer; nothing outside the composer changes.
  - Known exceptions, not to copy: the Send bar's "1 unsaved comment" notice shows while the
    reviewer types (section 3), and Send and Approve grey out while a draft exists (section 2,
    rule 9). The notice is still needed for a kept draft out of view (#484).
- **A saved comment stays where it was written.**
  - Rule: saving turns the composer into the comment's card in the same place. The reading
    position stays.
  - Check: save a comment; its card shows under its anchor and the passage does not move.
  - Known exceptions, not to copy: the writeup and Markdown docs and pubs fold a saved comment
    into a numbered chip, and HTML and PDF docs and pubs keep a modal sheet open.
- **A fix the reviewer asked for reads as done.**
  - Rule: a thread the agent fixed reads as addressed, never as lost or as a warning
    (section 2, rule 9).
  - Check: answer a thread Fixed, publish a revision without its text; the thread reads "Addressed
    in rev N" and shows no warning.
  - Known exception, not to copy: an addressed thread shows the old text only, because recense
    does not record which block replaced a changed one.

## 2. Core rules

1. **Content first.** Writeup, docs and diff fill the page. Chrome is `--fg-2` and `--fg-3` text
   on `--border-1` hairlines. Fills appear only for a state.
2. **One meaning per colour.** Ochre marks only Needs you, open questions, the reviewer's unsent work, Send and focus.
   The Needs you inbox dot and card edge use `--needs-you`.
   Unsent counts, drafts and the composer use `--accent`, `--accent-text`, `--accent-tint` and `--thread-open`.
   Send uses the `send` button. Focus uses `--focus-color` and `--border-focus`.
   Links use text colour with an underline. Selection, current items, picked text and comment marks are neutral.
   Blue is the agent (`--agent-waiting`, `--thread-sent`).
   Violet marks changes since an earlier revision, including the New in this revision card edge (`--changed-line`).
   Teal is topic navigation (`--topic-*`). Green and red mark added and deleted lines, success and danger.
   Green also marks Approved. Warnings are orange (`--warning-*`). Informational callouts use `--info-*`.
3. **Colour never works alone.** Every state also shows a word, an icon or a dot shape.
4. **One card for written words.** Composer, comment, second opinion, agent reply and agent note share `.em-card`.
   A new comment's composer under its anchor uses the bare variant of the card
   (section 5, Cards).
5. **The frame stays put; panes scroll.** On the inbox, review, Settings and Devices pages
   `document.scrollingElement.scrollHeight <= innerHeight`; the top bar never moves.
6. **The page never moves under the reader.** No live update switches the revision, takes focus
   or shifts the pane being read.
7. **Nothing essential hides behind hover.** Keyboard focus reveals the action. On touch, tapping a paragraph
   or Markdown heading picks it. The bottom bar offers Cancel, Copy link and Comment for a pick or selection.
8. **Choices stay in the browser**: pane mode, widths, text sizes, Changes level, PDF previews,
   diff layout, wrap, agent notes, resolved threads, file order, topic details and inbox collapse in `localStorage` key
   `recense.layout.v1` (`lib/layout-store.ts`), with the Tabs move marked in
   `recense.layout.tabs-default`; the theme in `recense.theme`, an own theme's text in
   `recense.theme.custom`. The browser remembers hidden contributors by item, machine name and
   label in `recense.hidden-contributors.v1`, up to 600 choices across items. Filtering still
   works for the open item if storage is unavailable.
   **One URL, one view**: `?tab=` and the other parameters work on any
   screen.
9. **Fixed behaviours**, each a defect when missing:
   - A new revision shows the banner "Revision N is ready." with **Show**; the page never
     switches revision by itself.
   - Send and Approve are disabled on an older revision ("Revision N is newer. Switch to it to
     send or approve."). On desktop the header's button reads "Approve revision N"; on the phone it
     reads "Approve". On an unchanged Needs you row in the newest revision, a plain
     **Accept** or the **Recommended** choice goes out with approval. It has no note and
     no choice set aside. Every other unsent comment blocks Approve. A different pick,
     a pick on a row without a recommendation, a Decline, a note or a written answer needs Send.
     When only row answers block approval, the reason reads "Send your answers under Needs you first. The agent has to act on them."
     Choosing **Follow** disables the button and shortcut and closes any approval dialog.
     The reason reads "Send the picks you follow first, or leave them open."
     Open rows and unanswered questions allow approval. The "Approve revision N?" dialog
     counts open rows and rows whose answers go out with the approval. If any open row has
     a recommendation, it adds "For an open row with a recommended option, the agent goes with that option."
     Two unsent answers on a row with options need Send first. On a pub or review
     it also says how many questions remain unanswered, if any. An unsent answer to a
     question in the set blocks Approve.
   - On the phone a Send takes two taps: the bar's **Send** opens the "Send feedback" sheet, whose
     button names the count and the revision ("Send N … on revision N"). The full-screen Ask summary names the
     count on its button and sends answers and comments in one tap. Instructions stay in the
     Send sheet. With no feedback the button reads **Send answers** and stays disabled.
     Even when no questions remain, unsent comments keep **Send** available and **Show**
     opens Comments.
   - Every choice the reviewer picks saves immediately, including each toggle on a multiple-choice question.
     In Questions, yes-no and single choices move on unless the note is open. A pick keeps the saved
     note and leaves unfinished text in the editor. **Next** only moves on.
     **Save note** and **Save changes** in Comments require a change to the answer text.
     An unsaved note or an open edit in Comments blocks **Send** and **Approve**. An empty card
     note counts as an edit only when it clears saved text. **Cancel** discards the card's note draft.
   - Below the options, a tally counts each contributor's latest pick, even when their comments
     are hidden. Multiple choices count as one set. **Reasons** shows who picked what and why.
     For picks from an earlier revision, **Reasons** shows “Picked on revision N” even when
     the question is unchanged. A change to the context alone leaves the pick in the tally.
     Dismissed picks and picks marked **Question changed** for the displayed revision stay out
     of the tally. After a draft or answer settles the question, only **Reasons** keeps the
     marker for an outdated pick. The answer thread's own change marker still applies.
     In Comments, a pick offers **View question** and **Dismiss** or **Restore**. Once sent,
     a followed pick cannot be dismissed. A later Send changes the decision by answering the
     question or following new picks.
   - **Take** saves one contributor's picks as answer drafts for unanswered questions.
     An unsaved note on any question blocks **Take** with “Save or discard your notes on the
     questions first.” Other comment drafts leave **Take** available.
     If their current picks changed since the page last loaded them, Take saves nothing and the page
     reloads the picks for another look.
     Picks alone leave questions open. The summary offers **Follow agent picks** for all eligible
     questions or **Follow** on one row. The current picks must agree on a choice set that
     differs from any standing decision. None may have been followed before. **Leave open** is the default
     and returns when the picks change. Each Send button counts questions with followed picks
     separately from answers and comments. Each question counts once, even when several contributors agree.
     **You followed** names the standing decision for this wording, even when contributors
     replace their picks or all replacements are dismissed. The summary adds **Agents now pick**
     with the new choices when agents agree on a different set, or **Newer picks differ** when
     they disagree. Earlier decisions do not count as newer recommendations. Without a standing
     decision, **Agents pick** and **Picks differ** use every pick in the tally.
     **Reasons** and Comments mark standing picks with **You followed this** and earlier ones
     with **You followed this earlier**. A replaced standing pick stays in **Reasons** without
     a vote in the tally or a **Take** button. Older revisions and read-only reviews show picks without
     **Take** or **Follow**.
   - Clearing the last choice keeps a saved note. If clearing it would delete an answer
     with an unfinished note or an unsaved edit in Comments, the card asks the reader
     to save or discard the edit first. A note stays with the answer being edited.
   - Editing an answer on the card or in Comments keeps choices set aside if this
     revision no longer offers them. If a choice is offered again, saving the edit
     removes it from the answer unless the reader picks it again. If picks and set-aside
     choices together would exceed six, the edit drops the earliest set-aside choices first.
   - When this revision lacks a saved pick, the card shows the answer as text.
     The card and Comments name the newest revision only if it asks the question and accepts
     the saved picks. Otherwise they say the question is no longer asked in the newest revision.
   - While an answer saves and the revision reloads, picks, **Save note**, **Delete**
     and **Send** wait. The card note stays editable during saves, refreshes and Send.
     Comment edits are read-only during Send.
     Text entered while saving stays in the editor for the next save.
     If the save fails, the reader can try again with the same input. If the reload fails,
     **Retry** reloads the feedback without saving again. The summary and the Send bar
     count answers and comments in the same revision. **Send** waits if the count differs
     from the review total. Answer changes wait while **Send** runs.
   - A clean note editor on the card follows the latest saved answer. In Comments, an edit
     follows changes to the saved choices while its text matches the saved note.
     If the note changes elsewhere, Comments keeps the reader's text.
     When an answer changes under unsaved text, the reader can check the change and
     try again. When two devices save at once, the last save wins.
   - In Comments, **Answer on the card** and **View question** open the card in Questions.
     For a Needs you row, **Answer on the card** opens the row in Writeup.
     **Resume** opens a question note on its card and a thread edit or reply in Comments.
     **Comment on review** from Questions opens the editor in Comments.
     If the comment was sent or deleted, Unsaved comments shows the full edit with
     **Copy text** and **Discard** in place of **Resume**. A reply whose thread is missing
     from the loaded, unfiltered thread list offers the same choices on every revision.
     Those controls keep focus and copy status during a background refresh.
     Comments offers **Delete** on every unsent answer, including the newest and answers
     to removed questions. Question threads have the same **Resolve** and **Reopen**
     actions as other threads. The card and summary also show each earlier unsent
     answer with **Delete**.
   - A Send confirms with a toast, and focus stays where it was. The header's
     agent status keeps the state after the toast goes, also when the reader returns to the
     review. When no agent picks up in time, or recense cannot reach its server, the toast says so
     and offers **How to resume**, which opens the resume command the Send bar offers.
   - Never guess a thread's place. Show it at its exact place, under **Addressed** or under
     **Unplaced**. A thread on hidden text appears under **Comments on hidden text** with the note
     "The writeup no longer shows the text this comment is on."
   - A thread whose latest agent answer is Fixed, and whose text is gone in a
     revision published after that answer, reads "Addressed in rev N" ("revision N" for screen
     readers) with no warning. In Comments it lists under its own group, **Addressed**.
     **Unplaced** keeps the threads lost without such an answer and ambiguous matches.
   - Only the reviewer resolves or reopens a thread; an agent reply shows an outcome badge.
   - **Resolve** and **Reopen** change the thread in place. The view stays put.
     The `r` key resolves the focused card or the open thread (section 7).
   - On a second opinion, **Adopt** opens an editable reply with “I agree with this comment.
     Please address it.” and the caret at the end. An existing draft takes precedence.
     The sentence stays in this tab until the first edit or the reply closes. The suggestion
     alone never blocks Send or Approve. **Save comment** posts the text shown, even without an edit.
     Erasing the sentence leaves the field empty. **Reply** skips the prefill.
     **Cancel**, Escape and **Dismiss** keep any text the reviewer typed.
     **Resume** opens a kept reply on its card in Comments, even under **Dismissed**.
     Saving reopens the thread if needed and makes it a regular one with an unsent reply.
   - **Dismiss** or the resolve key resolves a second opinion and removes it from the reading
     surfaces. “Comment dismissed” offers **Undo**. The closed **Dismissed** fold in Comments
     shows the count and offers **Restore** on each card. A link to one opens that fold.
     Unless the reader moved focus, **Restore** and **Undo** focus the restored card or,
     for a closed passage popover, its chip. **Undo** leaves the popover closed.
   - Above the Comments list, a fold counts contributor comments, including those in mixed and
     dismissed threads, and says how many are hidden. Each contributor has **Hide** or **Show**.
     **Delete all…** appears only if at least one of their comments can be deleted.
     The dialog confirms that the reviewer's replies and followed picks stay. Hiding removes
     only that contributor's comments across the item. Threads with a reviewer reply keep
     their actions. A direct link still shows its thread.
   - Counts on tabs, files, topics, docs, passage chips and group headings keep threads with
     only contributor comments separate. A muted +N beside the regular count announces
     “3 from a contributor” or “3 from 2 contributors”. A 14 px comment icon before it sets it
     apart from line totals; the passage chip and the phone tab leave the icon out. Only visible
     second opinions count.
   - A file's role is the one the agent set; the UI never infers it from the file type.
   - Empty tabs stay hidden except Comments. A pub or review with a question set opens
     on its usual content. Its Questions tab (`?tab=questions`) sits between Docs and Comments.
     The address selects the tab only. A filled accent badge counts open questions.
     At zero the badge disappears and the tab stays. An Ask keeps Questions first
     (`?tab=writeup`) without a badge.

## 3. Layout and density

- Breakpoints from `useLayout()` (`lib/layout.ts`): phone below 768 px, tablet 768–1279 px,
  desktop from 1280 px; CSS uses `max-width: 767px` and `min-width: 768px`. No other viewport
  breakpoint; pane thresholds, such as the diff's 760 px, measure the pane.
- `.em-app` is an `h-dvh` column: top bar (`--topbar-h`), content, and on a review the Send bar
  (at least `--sendbar-h`; 52 px on the phone), then the phone tab bar. At regular density the
  top bar is 48 px and the Send bar 56 px.
- On desktop and tablet the review header normally fits one line. The title truncates, followed by
  agent status, state badges, the revision picker, ⋯, Approve and Send. On a narrow tablet, if the
  status and badges would leave the title less than 7.5rem, the revision picker and actions move to
  a second row. The ⋯ menu starts with Comment on review, Download… and Review details…, followed
  by the review's existing actions.
- On desktop and tablet the bottom Send bar shows for unsent comments, an instruction draft or an
  unsaved comment draft. When a draft blocks Send and Approve, all three layouts show the reason
  with **Show**, which opens Comments and focuses Unsaved comments. On the full-screen Ask summary,
  **Show** opens the first unsaved question note in card order when there is one.
  When the bar is hidden, pressing Send in the header opens it and focuses Instructions.
  The instructions shortcut also opens and focuses the field. An opened empty bar closes with
  Close or Escape in the field. With feedback ready, the header’s Send submits it.

| Review page | Desktop | Tablet | Phone |
|---|---|---|---|
| Inbox | Pane, 280 px default, drag 220–520 px; collapses to a 52 px rail | 52 px rail; opens as a left sheet | Own page, via the back link and More |
| Reading and diff | Tabs by default; Split from View → Panes | As desktop | One pane, bottom tabs |

- Split: the reading pane starts at `clamp(420px, 42%, 760px)` of the area, minimum 360 px, saved
  as a share; the diff keeps at least 440 px. A diff pane under 760 px renders Unified, with Split
  disabled and titled "Widen the diff pane for Split". Resize handles: 8 px hit area, a 1 px
  `--border-1` line that turns 3 px `--border-strong` on hover, focus and drag; double-click or Enter
  resets. In Split, Questions opens beside the diff. On an Ask with diff files,
  switching from Diff to Split opens Questions.
- In the diff, a line composer keeps its commented line in view, below the
  sticky headers.
- Full-page views (inbox at `/`, Items at `/items`, Settings and its pages Integrations and the
  theme sample, Devices) use one centred column, `max-width: 760px`, 20 px side padding, 32 px top
  and 80 px bottom.
- A review opened from Items shows "Back to items" beside the wordmark on desktop and tablet.
- Reading column (`.em-reading-column`): View → Reading width offers Narrow 56ch (the default for
  a browser with nothing stored), Comfortable 1024 px and Wide 1248 px. A stored layout keeps its
  width. A layout saved without a valid width reads as Comfortable. From 768 px a 56 px left
  gutter holds change bars and, with a fine hovering pointer, the comment icon and a ⋯ menu with
  Comment and Copy link. Heading blocks take comments like paragraphs. Right padding
  is 32–56 px. Below 768 px, both sides have 40 px of padding. HTML docs in recense's look follow the same measure and text sizes.
- No sideways page scroll: `scrollWidth <= innerWidth`. Code, tables, diffs and long paths scroll
  or truncate inside their own box.
- Density: a theme picks compact, regular or roomy; `<html data-density>` sets `--density` to
  0.75, 1 or 1.25 (`styles/density.css`). Compact falls back to regular on any coarse pointer, so
  tap targets never shrink. `--touch-min`, `--tab-touch` and `--tabbar-h` never scale.
- Sizes at regular density: UI text 14 px (`--type-body`), controls 13 px (`--type-ui`), meta
  12 px. Heights `sm` 28 px, `md` 32 px (default), `lg` 40 px for Button, IconButton and fields
  alike; tab rows 40 px. Heights and spacing scale with `--density`; text sizes do not.
- Spacing from `--space-*` (2, 4, 6, 8, 10, 12, 16, 20, 24, 32, 40, 48, 64 px at regular) or the
  equal Tailwind steps; both scale with `--density`. A hand-set px in CSS uses
  `calc(Npx * var(--density))`. No new off-grid value, and no Tailwind `leading-<n>` in TSX (it
  scales with `--spacing`; `styles/density.test.ts`).
- Radii: `--radius-sm` 5 px small controls, `--radius-md` 7 px buttons and fields, `--radius-lg`
  10 px cards and menus, `--radius-xl` 14 px sheets and dialogs, `--radius-full` pills. Known
  exceptions, not to copy: `.em-writeup-card` 12 px, `.em-term-card` 8 px.
- Elevation: `--shadow-1` resting cards and buttons, `--shadow-2` hovered or focused cards and
  popovers, `--shadow-3` menus, dialogs, sheets, toasts. Layers: `--z-sticky` 10, `--z-bar` 20,
  `--z-sheet` 40 (content +1, menus +2), `--z-toast` 60, `--z-tooltip` 70; plain 1–4 only inside
  one component.

## 4. Type and colour tokens

Type (`styles/typography.css`):

- `--font-sans` and `--font-mono` default to Geist and JetBrains Mono. Six more are bundled in
  `apps/web/src/fonts/` and download only when a theme names them: Inter, Roboto, Atkinson
  Hyperlegible Next, Geist Mono, Roboto Mono, Fira Code (`lib/built-in-fonts.ts`). A theme can
  also bring font files from its own folder. Use the variables or `font-sans`/`font-mono`, never
  a family name. Nothing comes from another host. A CSS mono declaration also sets
  `font-feature-settings: var(--mono-features)` (no ligatures); TSX uses `font-mono`, never an
  arbitrary `[font:…]` utility (`styles.test.ts`).
- Sizes `--text-11` to `--text-40` (Tailwind `text-11` to `text-40`), never `text-xs`, `text-sm`
  or `text-base`. No new off-scale size; the 9.5–11.5 px values belong to counters and badges.
  Known exceptions, not to copy: the topic chip 12.5 px and topic title 19 px
  (`styles/reading.css`), the inbox jump number 10 px.
- Roles: `--type-h1` 600 24 px (page titles), `--type-h2` 600 18 px, `--type-h3` 600 15 px,
  `--type-body` 400 14/1.55, `--type-ui` 500 13 px, `--type-meta` 400 12 px, `--type-label` 500
  12 px, `--type-path` 13 px mono, `--type-prose` 16/1.7 (writeup, Markdown docs), `--type-code`
  13/1.6 mono (diff code). The reader picks prose at 15–18 px and code at 12–15 px, so prose and
  diff code use these roles and never a fixed px size.

Colour (`styles/colors.css`; Tailwind names in `styles/theme.css`: `--bg-surface` is `bg-surface`,
`--fg-2` is `text-fg-2`, `--border-1` is `border-line-1`):

| Group | Tokens | Use |
|---|---|---|
| Surfaces | `--bg-app`, `--bg-surface`, `--bg-sunken`, `--bg-raised`, `--bg-inverse` | Page; panes, cards; card heads, wells; menus; tooltips, toasts |
| Interaction | `--bg-hover`, `--bg-active`, `--bg-selected`, `--bg-overlay` | Hover; pressed or current; selected; behind overlays |
| Text | `--fg-1`, `--fg-2`, `--fg-3`, `--fg-disabled`, `--fg-inverse`, `--fg-link`, `--fg-link-hover` | Primary; secondary; meta and placeholders |
| Lines | `--border-1`, `--border-2`, `--border-strong`, `--border-focus`, `--focus-color`, `--focus-ring` | Hairlines; control edges; hovered controls; focus |
| Reading | `--bg-reading`, `--bg-reading-card`, `--fg-reading`, `--fg-reading-muted`, `--fg-reading-strong` | Writeup, docs, comment bodies |
| Accent | `--accent`, `-hover`, `-press`, `-fg`, `--accent-text`, `--accent-tint`, `--accent-tint-2`, `--needs-you` | Needs you, open questions, unsent work, Send and focus |
| Comment marks | `--mark-bg`, `--mark-bg-active`, `--mark-line` | Neutral highlights and underlines on commented text |
| Feedback | `--{success,info,warning,danger}-{fg,bg,solid}` | Results, errors, callouts |
| Review | `--state-{open,approved,settled,snoozed}-{fg,bg}`, `--agent-{waiting,working,none,approved}`, `--thread-{open,sent,answered,resolved}`, `--outcome-{fixed,explained,held,declined}-{fg,bg}`, `--changed-{fg,bg,line}`, `--topic-{fg,bg,bg-2,solid,line,on-solid}`, `--origin-{1…8}-{bg,fg}` | Status words, badges, bars |
| Diff | `--syn-{keyword,type,function,string,number,comment,punct,plain}`, `--diff-{add,del}-{bg,word,hover,fg}`, `--diff-gutter`, `--diff-hunk-bg`, `--diff-select-bg` | Syntax and change colours |

- No colour literal (hex, `rgb()`, `hsl()`, `oklch()`) outside `colors.css` and the shadow tokens
  in `spacing.css`. The exceptions: white behind an HTML doc that keeps its own look; the
  `theme-color` meta defaults in `lib/theme.ts`; the per-mode diagram class palette in
  `components/reading/mermaid-classes.ts`. A colour derived from a token (`oklch(from var(--x)
  …)`) is fine.
- Use a semantic token (chrome the app ones, writeup, docs and comment bodies the reading ones); a
  scale step only where none fits. Ochre scale steps belong in `colors.css`. Never Tailwind's
  palette (`text-neutral-500`, `bg-blue-600`).
- Dark mode and themes come only from token values: no `dark:` variant and no
  `prefers-color-scheme` query in a component. `<html data-theme>` carries Light, Dark or a
  theme's base. A user theme sets token values and the font variables inline on `<html>`, and
  its density as `data-density` (compact or roomy; regular sets none). A dark override in
  `colors.css`, `spacing.css` or `prose.css` exists twice: under
  `:root:not([data-theme="light"])` in the dark media query and under `[data-theme="dark"]`.
- A new colour token is a contract change: add it in order to the three blocks of `colors.css`,
  to `packages/core/src/theme/bases.ts`, to `THEME_TOKENS` in `packages/contract/src/themes.ts`,
  and to the Themes section of `docs/api.md` with its readability pairs (`styles/themes.test.ts`).
  It also shows on the theme sample page (`routes/theme-sample.tsx`), whose test fails when a
  theme token appears nowhere.
- The readability pairs in `docs/api.md` hold in both bases: text 4.5:1, syntax colours 3:1. The
  seven surface tokens and `--fg-1`, `--fg-2`, `--fg-3` stay opaque.
- Topic risk words (High, Medium, Low) are text colour only, no fill or border; only High uses
  `--danger-fg`.
- Diagram change classes (added green, changed amber, removed red and dashed) come from
  `mermaid-classes.ts`, one palette per mode; the legend sits inside the diagram.

## 5. Components and states

- Inbox rows show a 14 px tag icon and tag names after the branch in its meta colour. The branch
  ellipsizes first. Compact rows and phones show the first name and +N. The full inbox page shows
  up to three names separated by ·, then +N. Each name links to Items filtered by that tag.
  +N opens a menu of links to the remaining tags. Edit tags… opens a 320 px Dialog in the menu's
  place or a bottom Sheet on the phone. Save tags uses the neutral primary button.

Build with `components/ui/`: Button, IconButton, Tabs, SegmentedControl, Select, TextField,
Textarea, Checkbox, RadioGroup, Menu, Dialog, Sheet, Tooltip, Toast, Banner, Kbd, Icon,
CopyTextMenu, PairingCodeInput. Never a second version of one. A new library, an icon set
included, needs the owner's approval.

- Icons: lucide-react through `Icon`, stroke 1.75, 16 px (14 with `sm`, 18 with `lg`),
  `aria-hidden` unless it carries meaning. An icon-only control is an IconButton whose `label` is
  its accessible name and tooltip (350 ms).
- The `primary` button is the neutral main action, at most one per bar, card, dialog or sheet.
  A pressed choice in a Needs you row uses the same fill. It does not count as a main action.
  Only Send uses the accent-filled `send` button. The default is `secondary`.
  Quiet actions and Cancel use `ghost`. Approve uses `approve`. Delete, retire and revoke use `danger`.
  A destructive action confirms in a Dialog whose least destructive button has `data-autofocus`.
- Status has one component each; reuse it, never restyle a state in place: StateBadge (Open,
  Approved, Retired), SnoozeBadge, AgentStatus (Agent waiting: ringed dot that pulses three times;
  Not picked up yet: hollow dot; Picked up: grey dot and time; Approved: check), ThreadStateBadge
  (Unsent: dashed ring; Resolved: hollow ring), OutcomeBadge, ChangedMarker, OriginBadge (8 tints by
  machine id).
- The proof-kind pill (`.em-proof-kind`) sits at the start of the item's first line. It is filled
  for Ran, tinted with a solid border for Read, and dashed for Reasoned.
- Cards (`.em-card`, `styles/threads.css`): 1 px `--border-1`, `--radius-lg`, `--shadow-1`; a
  36 px `--bg-sunken` head with the target in `--type-path` and a state pill; a 3 px left bar in
  `--thread-open` (draft or unsent), `--border-strong` (open), `--thread-sent` or `--thread-answered`.
  A resolved card has no bar. Hover uses a `--border-strong` edge, a 3 px `--bg-hover` ring and `--shadow-2`.
  The thread card head ends in an always-shown ⋯ menu with Copy link, which opens the thread in place
  in the newest revision or in Comments when it has no place there, with a note naming an older link's revision.
  A jump target (`data-jump`) uses the same edge with a 3 px `--bg-active` ring. A linked block
  gets a neutral tint, extending through its section for a heading. An older link names its
  revision in a dismissible note, which also explains a fallback or a missing spot.
  The composer has an `--accent` edge. A card with focus inside has a `--border-focus` edge and a 3 px `--accent-tint-2` ring.
  A card fills its column and never widens it; Split stays 50/50.
- A thread with only contributor comments uses `.em-card[data-contributor-only]` on
  `--bg-sunken` with a **Second opinion** pill. In every thread the byline shows the
  verified machine name followed by “calls itself ‘label’”. Both names are isolated text.
  A dismissed one is not dimmed, so its text keeps 4.5:1.
- A new comment's composer under its anchor is the bare variant of the card
  (`.em-composer--inline`): no head, no state pill and no repeated quote, because the anchor sits
  right above it. Its field grows with the text. A composer in a sheet, in the Comments tab, or
  for a reply or an edit keeps today's card.
- The inbox field combines a view button with a chevron, Search items, Clear search while typing,
  and Open items. One small field border and focus ring surround the group. The view name
  ellipsizes within 40 % of the field. Its menu lists the views as radio choices, then Open items.
  Choosing a view clears search. The page summary counts the selected view across machines.
- Inbox and Items use the same search. Each word matches letters in order within a title, branch,
  machine name or project, ignoring case. Search accepts up to 200 characters and eight words.
  A valid search opens matching sections until cleared. An empty search result shows "No items match
  your search." with Clear search. An empty view shows "No items in Reviews." (with the view's
  name) and Choose another view. All keeps the empty-inbox message.
- The collapsed rail shows the selected view across all folds. Open items carries the view and valid search.
- Inbox sections: Pinned (open at start, above Active), Active (open at start, foldable),
  Snoozed, groups, Done. A pinned item also shows a pin mark in its own section. The first ten
  open rows show a jump number (`data-jump-number`) for Alt+1 to Alt+0; a folded section has none.
- Inbox rows: a row that needs the reviewer gets a `--needs-you` dot and medium weight. Approved and
  done rows sit at 60 % opacity until hover, focus or current; a moved row is 50 % and no link.
- Row actions: right-click, Shift+F10 or the menu key opens the review's actions menu; on touch a
  left swipe reveals a 56 px ⋯ button. The menu is the same in the pane, the page, the tablet
  sheet and the collapsed rail. Escape returns focus to the row; when the action hides the row,
  focus moves to a neighbour.
- Pinned order: the drag grip shows only with a fine, hovering pointer, never on the phone. Move
  up and Move down in the row menu work on every device; a screen reader hears the new place.
- Text for an agent to paste is a `CopyPrompt`: a mono well and a Copy button that reads "Copied"
  and announces the result in a `role="status"` line, not a toast.
- Banner: info, warning, danger or neutral; at least 40 px; one action at most, plus dismiss;
  role `status`, `alert` for danger. Toast (`useToast`): one at a time, bottom centre above the
  Send and tab bars, polite, only for the result of a one-shot action ("Link copied").
  A toast offers at most one action, such as **How to resume** after a Send. The same action
  stays reachable after the toast goes. A toast stays for 3.2 s without an action or 8 s with
  one. Its timer pauses on hover or focus and restarts in full when both leave.
- Overlays: Dialog (`alertdialog`, `min(440px, 92%)`) for a decision; Sheet (right 400 px, left
  340 px, bottom up to 85 % of the visual viewport, or full) for a panel; Menu for actions or
  choices. Dialogs and sheets dim the page with `--bg-overlay`. A Dialog picked from a menu opens in
  the menu's place on tablet and desktop, from the corner the menu grew from, and shifts to stay 8 px
  inside the window. Every other Dialog, and every Dialog on the phone, opens centred.

States. A part that can be in one of these states shows it:

- **Empty:** an `--fg-3` sentence naming what is empty, plus the next step or a way out: "No
  comments yet." with "Pick a paragraph or select text in the writeup or a doc, or click a line in the diff.".
- **Loading:** a `role="status"` line "Loading <thing>…" where the content will appear. A waiting
  button uses `loading` (spinner, `aria-busy`, inactive). No skeletons, no page-wide spinner.
- **Error:** a `role="alert"` sentence "Could not <verb> <thing>." with **Retry** or "Try again."
  in place of the content; a failed one-shot action shows a danger toast with `mutationMessage`;
  a field error uses the field's `error` prop. Never a raw error code or stack trace.
- **Disabled:** native `disabled` (`aria-disabled` with `asChild`), opacity .48 on Button and .45
  on IconButton and menu items, `cursor: not-allowed`. A disabled main action says why in one
  sentence, through `aria-describedby`. Approve shows its reason in its Tooltip. The header Send shows its reason in its
  Tooltip while it opens Instructions and otherwise in `title`.
- **Hover:** `--bg-hover` on ghost controls and rows, `--bg-sunken` with `--border-strong` on
  secondary buttons, `--fg-link-hover` on links. Hover changes colour and shadow, never layout.
- **Active.** Pressed controls use `--bg-active`. A pressed Button moves 0.5 px down.
  Send turns `--accent-press`. The primary fill mixes toward `--bg-surface`, lightening in light
  mode and darkening in dark mode.
- **Selected or current**, in ARIA as well as colour: a tab has `aria-selected` and a 2 px
  `--fg-1` underline; a phone tab `aria-current="page"` and a 2 px `--fg-1` top bar; an
  inbox row `aria-current="page"` and `--bg-active`; a segment `aria-checked` and `--bg-raised`;
  a toggle IconButton `aria-pressed` or `aria-expanded` and `--bg-active`; a menu choice a check.
- A picked reading block has a 5 % tint of `--fg-reading`. The block with an open composer has a
  `--mark-line` outline.
  Active and selected source lines use `--fg-1` for the line number and its bar.
  Commented source lines use `--mark-line` for the bar.
- Browser-selected text uses `--fg-inverse` on `--bg-inverse`.
  On inverse surfaces it uses `--fg-1` on `--bg-surface`.

## 6. Writeup and docs

- The writeup runs in four layers: Decide, Frame, Topics, Trail. `DepthMarker` follows the
  scroll: in the reading tab row on desktop and tablet, compact in the header on the phone. A
  layer without content shows at 0.4 opacity; the current one has `aria-current="step"`. On an
  item with a Questions tab, the tabs and the marker wrap onto further lines when they do not
  fit, so no tab or count scrolls out of view.
- On desktop and tablet the opening card ends with a full-width foot. A `--border-1` hairline
  separates the `--bg-sunken` well from the prose. The facts wrap in `--type-meta` and `--fg-2`
  without an accent. They show the machine, project and area, branch, commits, line totals, file
  and doc counts, related reviews and Links. Without an opening card the same well closes the
  first group as its own bordered box. Review details… lists the same facts on every tab,
  including reviews without a writeup.
- The opening is one-line rows in two groups, Risk then Frame. The topic index has one line per
  topic in importance order: rank, title, risk word, summary; each line jumps to its topic.
- Writeup cards (`.em-writeup-card`): TL;DR, New in this revision (from revision 2) and Needs
  you, each 1 px `--border-1` on `--bg-reading-card` with a 3 px left bar (Needs you
  `--needs-you`, New `--changed-line`). New shows four lines, then "and N more" in a fold.
- **Needs you · K of N answered** counts up to four rows. The status goes from "N decisions"
  to "K of N answered" to "All N answered". The inbox counts open rows. Rows stay in the
  writeup. The Questions tab counts only questions from the file.
  Older rows without questions keep their text and topic link.
  - A Decide row with options shows two to six buttons in order. The recommended button
    says **Recommended**. Other Decide rows, Accept and Confirm drift offer **Accept** and
    **Decline** with thumbs. **Comment** adds a note with or without a choice.
    One press saves an unsent answer. Press another button to switch or the same one
    to clear the choice. A saved note stays.
    Answer rows offer **Write an answer** and require text. Mark the row's text to leave
    an ordinary comment.
  - After Send the row shows the picked label, **Accepted** or **Declined** for the thumbs,
    any saved text, the agent's replies and **Change answer**.
    An unchanged row keeps its draft. A changed row shows **Question changed** and lists
    any choices set aside. A pick matches by id and label. When an older revision lacks
    that choice, the row shows the saved answer as text and leaves every button unpressed.
    The reviewer can edit the note on a revision that offers the pick. Option rows reserve
    space for **Unsent** before the first pick.
    Drafts on removed rows follow under **No longer asked** with
    **Delete**, even when no rows remain.
- Changes defaults to Full. Changes since an earlier revision show as `ChangedMarker` ("Changed in rev N", "revision N" for
  screen readers) with a violet line. A run's label opens the comment that asked for the change.
  With several matches it announces the count and opens the first unresolved one in reading order,
  or the first if all are resolved.
  A closed Details or glossary fold whose block changed shows
  the marker in its summary until it opens. HTML docs draw the same 2 px violet line 12 px left
  of the text, with one unbroken bar per run. A box counts as one widget only when the doc marks
  it with `data-recense-widget`. A change inside it puts one bar beside the whole box. The same label
  sits at the top of the changed block, 6 px above its text or 14 px above the text of an h2, h3 or h4.
  Docs shown as source draw the same bar beside the changed lines, with one label at the top
  of each mark. Source bars follow changed text parts, so edits confined to link targets, link definitions,
  attributes or markup the sanitizer drops leave the lines unmarked. Quiet halves the bar width to 1 px at 55% opacity and reveals the label on hover or tap. In the
  reading column, keyboard focus also reveals it. Closed summaries and comment cards show only the
  History icon, with the revision available to screen readers. Off hides all change marks and
  restores Show in place on comment cards. The New in this revision card appears at every level.
- Callouts (`> [!NOTE]`, `TIP`, `IMPORTANT`, `WARNING`, `CAUTION`): notes in `--info-fg` on
  `--bg-sunken`, orange warnings in `--warning-fg` on `--warning-bg` (`styles/prose.css`). The label
  comes from `::before`, never text, so block ids stay.
- A Before and After image pair offers Before, After and Side by side; a third image with alt
  text "Diff" adds a Diff mode.
- At every width the reading column shows a recording's caption and first frame or a quiet `--bg-sunken` placeholder.
  Playback starts on tap, without autoplay, muted autoplay or looping. Native controls offer play, seek, full screen
  and speed where supported. An unsupported format or decoding error shows “This device can't play this recording. Open it on a computer.”
  The Enlarge recording button beside the caption opens the lightbox at the same position, playing or paused. Closing it or stepping away leaves the inline player paused at the last position. Comments anchor to the recording block and caption.
- A changed image in the diff offers Before, After and Side by side. An added image shows After, and a deleted image shows Before.
  Each picture opens in the lightbox. A side over 25 MiB shows a Not shown line. An SVG offers Pictures and Text.
- Hover cards (`.em-term-card`, 20 rem, `--bg-raised`, `--shadow-3`, `--z-tooltip`): a glossary
  term or an issue or PR number opens one on hover, focus or tap, a term also on Enter or Space.
  A number without a recorded title stays a plain link.

Agent content (detail in `.claude/rules/content-isolation.md`, `doc-navigation.md` and
`frame-messages.md`):

- Writeup, Markdown docs and comment bodies arrive as sanitized HTML; only `BlockView.tsx` puts
  them on the page. HTML docs show only in their sandboxed frame; Mermaid draws in its own
  frames.
- In an HTML doc, a tap or keyboard focus picks a paragraph inside the frame. The bridge tints
  it with 5 % of its text colour. The same comment bar outside the frame quotes its first words.
  Links and controls keep their own tap actions.
- App CSS never reaches into a frame. An HTML pub gets recense's look by default; only
  `<meta name="recense-look" content="custom">` opts out. A doc in recense's look gets
  `styles/pub.css` (built into `pub-frame.css` from the same tokens) and follows the Light, Dark
  or System pick and an own theme through `recense:theme`; a doc without dark styles stays light.
  Changing the pub style, a frame attribute or the bridge needs `recense-security-reviewer`.
- Diff text renders through `@pierre/diffs` with the `recense` syntax theme on `--syn-*`
  (`components/diff/theme.ts`); style around it, never put HTML into it.

### Before and After viewports and Wipe

- In a writeup or Markdown doc, Viewport comes before the comparison modes. Its buttons follow
  the order of the shots. Long names end in an ellipsis. The first viewport starts selected.
  One choice applies to every pair in the block. A pair missing that viewport shows its first.
- Changing viewport keeps the mode when available. Diff appears for a viewport with a Diff image.
  Wipe appears between Side by side and Diff for Before and After shots of the same pixel size.
  A pair without the selected mode stays side by side. When no pair offers it, Side by side
  becomes selected.
- Wipe shows Before on the left and After on the right, with the effect below. The divider starts
  halfway across and keeps its position across viewports. Drag its line or round grip, or focus it
  and use the arrow keys (2 percentage points), Page Up or Page Down (10), Home or End.
  The line has a full-height `--touch-min` target. A tap to either side opens that shot in the lightbox.

Pins

- Numbered badges mark points and outlined boxes on After shots and standalone writeup images.
  The badges stay the same size as the picture scales. Tapping the image opens the lightbox.
- After, Side by side and Wipe show the active viewport's pins and selectable notes.
  Before and Diff hide them. The Wipe divider leaves pins visible on both sides.
- Notes follow the effect on a single pair. Each number matches its marker, even if publish
  dropped another pin. Reviewers can select a note to comment on it.

### PDF pages

Click or tap a page, or focus it and press Enter or Space, to pick it. A 2 px outline
marks the page and the comment bar shows “Page N” with Cancel and Comment. Comment opens
the composer in the Comments sheet on the right, or at the bottom on a phone.
Each page's top-right marker counts its open threads. Press it to open the sheet at
that page's first thread. The sheet lists comments in page order. **Show page N** scrolls
to the page and closes the sheet on a phone.

## 7. Keyboard and focus

- Every control is reachable with Tab in visual order and has an accessible name.
- `:focus-visible` shows `--focus-ring` (2 px `--bg-surface` gap, 2 px `--focus-color`) through
  `focusRing` in `ui/utils.ts`. Tabs use a 2 px inset `--focus-color` ring. Text fields use
  `--border-focus` with a 3 px `--accent-tint-2` glow. A thread card with focus inside uses a
  `--border-focus` edge. `outline: none` without one of these is a defect. An element only script
  focuses (`tabIndex={-1}`: headings, panes) shows no ring.
- A composite widget is one tab stop with arrow keys: Tabs, SegmentedControl and RadioGroup
  (arrows, Home, End), Menu. A resize handle is `role="separator"` with `aria-valuenow`: Left and
  Right move 16 px, 64 px with Shift; Home and End go to the limits; Enter resets.
- On tablet and desktop, the current question takes focus when its pane appears unless
  focus is in the tab row. With focus on the card or its action buttons, ← answers No,
  → answers Yes and ↑ moves on. Keys 1–6 pick or toggle an option, including on keyboards
  that need Shift to type digits. The card keeps its keys from switching tabs even while
  saving or reloading. Links and other content keep their own keys. N opens the note and
  Backspace goes back. Enter on the card moves on. A focused button keeps its usual Enter action.
  Enter opens or closes **Reasons** even while answer controls are locked.
  If a refresh removes **Reasons** while it has focus, focus returns to the same question card.
  The Questions group in `?` lists these keys.
- The pickable paragraphs in a reader or HTML doc frame share one Tab stop. In the app,
  `aria-describedby` points to a hidden hint. In an HTML doc frame, the stop carries the hint in
  `aria-description`. When the doc's own `aria-describedby` names an element there, the bridge
  adds its hidden hint element to that list instead. The hint names the current comment key and
  the Up and Down keys. On a phone or with the comment key off, it names only Up and Down.
  Keyboard focus picks the paragraph and keeps the focus ring. Up and Down move the pick and focus.
  In the app, Tab from the paragraph stop reaches its gutter ⋯ when shown. Enter, Space or Down
  opens its menu. Tab through links, thread marks or Contents to reach the comment bar. The app's comment
  key acts on the shown offer even after focus moves to a link or the reading pane.
  Focus entering an app field, form, thread popover or open overlay ends the offer.
  In an HTML doc frame, moving focus away leaves the pick in place. The comment key acts on the focused pick,
  or on a selection with focus on the body, a pickable paragraph or an element holding the whole
  selection. Esc clears the same offer and still reaches the doc. Doc fields, the glossary card and
  controls inside an open shadow tree keep their keys. With a closed shadow root on a paragraph or
  the element holding a selection, the frame cannot tell focus inside the root from focus on its host.
  Up and Down move the pick only from the paragraph Tab stop. The frame checks that stop when it
  gains focus and before Tab or Shift+Tab moves focus.
  If the bar closes with focus still in it, focus returns to the passage, the reading pane for a
  folded passage, or the HTML doc wrapper.
- Overlays keep focus inside. A Dialog focuses its `data-autofocus` button, a Sheet its content or
  `initialFocus`. Escape closes the innermost layer only (composer, popover, menu, sheet, dialog).
  While a Radix menu, dialog or sheet is open, Tooltips can open only on controls inside it.
  Inside one of these layers, Escape closes the Tooltip first.
  When none of these is open, Escape also reaches the app layer beneath the Tooltip.
  On close focus returns to the opener or a named fallback, never to `<body>`.
- A Tooltip opens on hover and on keyboard focus. It never opens when the app
  moves focus itself, such as back to the opener after a close.
- ⌘↵ or Ctrl+↵ saves a comment, and sends from the instructions field.
- A command shortcut needs a default in `SHORTCUT_DEFAULTS` (`packages/contract/src/settings.ts`),
  a label in `shortcutLabels` (`lib/shortcuts.ts`) and a handler through `useShortcut`.
  `ShortcutProvider` is the only global command listener. The command then shows in the `?`
  dialog and in Settings → Keyboard shortcuts, where it can be changed or turned off.
- `?` lists the bindings. Its Paragraphs group lists ↑, ↓, the current comment key and Esc.
  Defaults include j/k next and previous review, 1–5 tabs, q Questions on a pub, review or Ask
  (also 1 on an Ask), n/p file,
  v viewed, `.`/`,` thread, c comment on the pick or selection, r resolve the focused card or open thread,
  s instructions, Shift+A approve, z snooze,
  Shift+P pin, Alt+1 to Alt+0 inbox rows, Ctrl or ⌘+Shift+P the palette.
- The palette ("Search reviews and commands") lists commands and a "Reviews and pubs" group;
  done items rank below the rest.
- Shortcuts never fire in a text field, a select or contenteditable, with Alt (except Alt+digit,
  the inbox jump keys) or during IME composition. Dialogs, sheets and menus block shortcuts
  with two exceptions. A focused thread card in a sheet keeps its Resolve key. When the tablet
  inbox sheet is the only open overlay, its view and search keys work and j/k move focus between
  its rows. A handler that cannot act returns `false`.
- A key shown in the UI comes from the current binding through `keyLabel`; never write a
  changeable key into a label. When a shortcut presses a control, its Tooltip says what it does
  in a few words, then shows the key. Put the key and `aria-keyshortcuts` on the control the key acts
  on now. Both move when the target changes, as on the current file’s viewed mark. A menu row
  shows its key at the right only when the key acts on the same review. A field that a key only
  focuses gets `aria-keyshortcuts` and no Tooltip. Inbox page rows have no Tooltip, show the jump
  key in their number badge and carry `aria-keyshortcuts`. An off key or a disabled control shows no key.
- Announce without moving focus: `role="status"` for changes,
  `role="alert"` for failures.

## 8. Phone

Below 768 px; check at 390×844.

- One pane at a time. The top bar shows "‹ Items" on a review opened from Items, "‹ Inbox" on other
  reviews and the wordmark elsewhere. The bar is `--topbar-h` plus the top safe area, with the ⋯
  More menu on the right.
- An Ask with diff files or doc resources keeps the bottom tabs and opens on Questions.
  An Ask with only questions opens full screen. Close returns to Items when opened there,
  otherwise Inbox, even while questions load or if loading fails.
  Position and progress sit above the scrolling prompt and context. On a yes-no question,
  swipe right for Yes, left for No or up for Later. When the card can only show the
  answer as text, swiping up still moves on and sideways swipes do nothing. While a
  pick saves, the card ignores further swipes. The buttons offer the same choices.
  Notes open in the bottom sheet. Pinch zoom stays available.
  The review remembers the current question or summary across tab switches and reloads.
  A new revision keeps the current question if it is still in the deck. From a summary,
  the new revision opens on its first card.
  A newer revision keeps its **Show** banner above the cards and summary.
  A changed question carries **Question changed** on its card and summary row. Unsent answers
  to questions no longer in the set follow the cards in the summary under **No longer asked**.
  **Open comments** on the summary reaches the thread actions, including **Delete**.
  Resuming a local note for a removed question opens its **No longer asked** row in the
  summary, where the only action for the note is **Discard**.
- The Needs you buttons stay in each row at touch size. Short options can share a line.
  Long labels wrap inside the button and stay visible in full. Notes and written answers open
  in a bottom sheet. Closing it returns focus to the button that opened it.
- On the inbox page the view button opens a bottom sheet titled "Switch view", with 44 px view
  choices and an Open items row. Closing returns focus to the view button.
- Pubs and reviews keep the bottom tabs in view while answering. The order is Writeup,
  Files N/M, Docs, Questions, Comments, Diff. Each tab is 48 px tall (`--tab-touch`),
  with an 18 px icon over an 11 px label. Comments shows "unsent / not resolved / all",
  filled with accent while anything is unsent. On Questions and Comments the badge sits
  2 px right of the icon. The icon and badge centre together. The tabs share the width equally.
  With a Questions tab in the row, each tab gets the room its label and badge need, at least
  `--touch-min`.
- The Send bar sits above the tabs: unsent count and revision, Approve and Send at `lg`. Send
  opens the bottom sheet "Send feedback": mode cards, instructions and a full-width button that
  names the count and the revision.
- Phone paragraphs have no gutter comment icon or ⋯ menu. Tap a paragraph or a Markdown heading to pick it, or select text. The comment
  bar takes the Send bar's place, quotes the passage, and offers Cancel, Copy link and Comment with a fixed
  minimum button height of 44 px at every density. Copy link is icon-only with the accessible name "Copy link".
  With a keyboard, Tab through intervening links
  and controls to Comment and press Enter. Focus entering a field, form, thread popover or open
  overlay in the app ends the offer and brings back the Send bar.
- A new comment's composer opens in a bottom sheet. In a passage's comment sheet, **Adopt**
  and **Reply** focus the existing reply field in the footer. Closing the sheet or stepping
  to another thread drops the unedited Adopt sentence. Bottom sheets sit above
  the on-screen keyboard (`--keyboard-inset`), so the keyboard never covers the field.
- The More menu holds what desktop bars hold. Update items come first when an update waits. On a
  review: on the Diff tab the file list, then Refresh, Search reviews and commands, Copy link,
  Comment on review, Download, text sizes, Changes, Long lines, on the Diff tab Agent notes, then Inbox,
  Items, Devices, Settings. Elsewhere: Refresh, Search, Items, Devices, Settings, Pair a device. Every
  desktop action has a phone place, except Panes, Reading width, Split or Unified, resize handles,
  inbox collapse, the pin drag grip and Review details. The phone header shows the review details.
- Diffs are always Unified; long lines follow Scroll or Wrap; a path truncates from its start and
  keeps the file name.
- In a diff, swipe from a line number to scroll or tap it to comment on that line. To comment on
  a range, hold a line number for about half a second, then drag.
- Touch targets at least 40×40 px (`--touch-min`); menu, palette and list rows 44 px on coarse
  pointers; tabs 48 px. Buttons in the composer and the Send sheet use `lg`.
- Text entry is 16 px on touch screens (`styles/touch-fields.css`) so iOS does not zoom; a field
  already at 16 px or more sets `data-own-size`. The page stays zoomable.
- Top bar, tab bar and bottom and full sheets pad with `env(safe-area-inset-*)`; nothing tappable
  sits under the home indicator.
- Shortcuts are off; nothing depends on one. Actions revealed by hover have a touch equivalent.

## 9. Motion

- `--dur-1` 90 ms for hover, press, colour and tooltips; `--dur-2` 160 ms for overlay and dialog
  fades; `--dur-3` 240 ms for sheets and toasts; `--dur-pulse` 1600 ms for the Agent waiting dot
  only. Entrances ease with `--ease-out`. Reuse the keyframes `em-fade`, `em-sheet-up`,
  `em-sheet-right`, `em-sheet-left`, `em-tooltip`, `em-pulse` and `em-spin`.
- On a phone, a yes-no card follows a touch drag. A short drag returns over `--dur-2`. A decision
  by swipe or button moves the card off screen over `--dur-3` with `--ease-out`. Reduced motion
  keeps the pending choice word and replaces the card in place.
- Motion only confirms a change: an overlay or toast arrives, a control answers, a spinner waits,
  a new inbox row fades from `--bg-active` over 1 s. When waiting starts, the waiting dot pulses
  three times (4.8 s), then holds still. Its ring sets it apart from the grey Picked up dot.
  The review header also shows the words "Agent waiting", and an inbox row names the dot
  "Agent waiting" for screen readers. Only spinners loop, and only while work runs. No decorative
  motion and no entrance over 240 ms.
- Animate opacity, transform, colour and shadow only, never size or position; a resize drag
  follows the pointer. Jumps to a thread, file, topic or heading are instant, never smooth.
- CSS animations and transitions only. `prefers-reduced-motion: reduce` cuts each to 1 ms and runs
  every animation once (`animation-iteration-count: 1` in `styles/base.css`) so it shows its end
  state and holds still. The waiting dot stays still and spinners stand still, while `aria-busy` and
  the inactive button keep the busy state clear. One-off highlights such as the inbox arrival are
  skipped there.

## 10. Copy

`docs/standards.md`, section "UI text", holds the wording rules. This section adds the app's
patterns only.

- Counts use `plural()` from `lib/count.ts`: "1 comment", "2 comments".
- Write "revision" in sentences and buttons. "rev N" only in compact badges, with "revision N" for
  screen readers, as ChangedMarker does.
- Labels and buttons use sentence case; a button names its action with a verb ("Clear filter").
- Mode labels come from `MODE_LABELS`, outcome names from the contract; never retype them. Their
  wording is shared with hunk-review-skill under the sync rule in `AGENTS.md`.
