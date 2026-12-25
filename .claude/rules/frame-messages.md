---
paths:
  - "packages/contract/**"
  - "packages/core/src/links.ts"
  - "packages/core/src/passage/**"
  - "packages/core/src/render/issue-reference.ts"
  - "apps/recense/build-bridge.ts"
  - "apps/recense/src/server/content/**"
  - "apps/web/src/**"
  - "apps/web/*-frame.*"
  - "docs/api.md"
---

# Frame messages

Messages between the app and its frames, in both directions. They guard what an agent-written
page may ask the app to do. `content-isolation.md` and `doc-navigation.md` still apply in full.
Any change here needs `recense-security-reviewer`. The PDF frame's own messages:
`pdf-resources.md`. In the app, `apps/web/src/components/reading/use-frame-messages.ts` parses
what an HTML doc frame sends and `HtmlDocFrame.tsx` posts to it; in the frame, the bridge in
`apps/recense/src/server/content/bridge/` does both.

- Frame messages are defined once, in `packages/contract/src/frame-*.ts` and the contract files
  they import for field rules (such as `target.ts`, `doc.ts`, `views.ts`, `themes.ts`,
  `path-rules.ts`); the bridge checks the same rules. Read this file, `content-isolation.md` and
  `doc-navigation.md` before changing a frame field's rule in any of them.
- Frame messages: the parent accepts a message only when `event.source` is that frame's
  `contentWindow` and it parses with the contract's limits. After ready, `recense:commenting` enables
  picks and names the comment key and the app's own plain-text paragraph hint. `recense:anchor` and
  `recense:pick` propose anchors, shown to and saved only by the reviewer. `recense:ambiguous` asks
  for a longer passage. `recense:comment` carries nothing and opens the composer only for the
  parent's offer from that frame.
  `recense:unpick` drops a pick; `recense:clear-selection` clears both. The parent posts only
  that doc's quotes into the frame, never comment bodies; a `recense:highlight` anchor may add
  `asked`: a revision number and whether the thread is resolved. A link to another doc arrives as
  `recense:navigate`; the parent opens only a doc of the same revision, in that doc's own section.
  `recense:jump` (three bounded lengths, two hashes, exact keys, no text) goes only to its doc's
  ready frame until it navigates away. A unique match only gets a `recense-jump` highlight
  (constructed sheet, layer `recense`), its diagram source, a centring scroll, a position report
  and `recense:jumped`; the parent takes only its `found` from the current trusted frame for its
  pending jump. `recense:jump-clear` removes it.
  No doc script runs, so only recense's code can send. After a load it did not cause, the parent takes
  nothing from the frame until it reloads it.
- `recense:goto` carries only a declared heading and is posted only to a ready frame that has not
  navigated away. `recense:position` is accepted only from the current trusted frame after its
  ready, parsed with zod, with a declared heading and a fraction in [0, 1].
- `recense:layout` goes first to each ready frame. `wide` is the app's 768px breakpoint boolean.
  Only recense's look gets the View menu's `width` (`comfortable`, `wide`, `narrow`), `prose` (15 to 18)
  and `code` (12 to 15). The bridge rejects the whole message, `wide` included, for partial or
  invalid preferences. It sets only root `data-recense-layout` (`wide` or `narrow`), `data-recense-width`,
  `data-recense-prose`, `data-recense-code` and their pre-rename `data-emend-*` twins.
  On change, return to a live pin's heading and fraction. A `recense:goto` or layout return pins
  only if the frame and heading are laid out after reveal. A clamped landing keeps the target.
  With no live pin, hold reading-line text or an element only on a scrolled rendered path. If the
  hold fails, return to the old heading and fraction. With no anchor, return only if the heading's
  rendered path was scrolled before the change. An unpinned, unscrolled doc stays put.
- `recense:theme` carries only `mode` and theme colours to a ready frame in recense's look that has not
  navigated away; a light-only frame receives only `light`. The content path's `theme` query picks
  one of two fixed start tags, never writes the raw query and never overrides a light-only doc.
  The bridge validates every key and value and ignores the whole message on any invalid entry; it
  sets only `data-theme` on the root and one constructed stylesheet in layer `recense`.
- Thread frame messages: `recense:thread-click` carries a
  thread id or `null`, and the app opens only an id it sent that frame in its latest
  `recense:highlight`. A click on a passage sends it, and so does the bridge's own change label in
  a closed shadow root, which first reveals the passage as `recense:show-thread` with `reveal`
  does. `recense:show-thread` names the open thread or none; with `reveal` and a
  found quote, the bridge opens its `details`, scrolls it the least distance into view and sends
  `recense:position` when the position changed. `recense:thread-rect` goes only for the shown
  thread: its passage box in integers within `FRAME_LIMITS.rectPx`, or `null`, after a show or a
  highlight, and at most once per animation frame after a scroll, resize, root resize, layout
  event, or a layout, changed, diagram or theme message.
- Diagrams: after ready, the bridge sends `recense:diagrams` with only the text of HTML
  `pre.mermaid` elements and of HTML `pre` elements whose only element child is a
  `code.language-mermaid` (at most 50, each up to 50,000 characters, 1,000,000 in all), a mode and a
  width each. An applied theme, a colour-scheme change, and the end or cancel of a transition or
  animation on an element that holds a diagram check the modes again; only a changed mode sends a
  new request.
  The app takes it only from a ready frame that has not navigated away, draws one diagram at a
  time in one hidden Mermaid frame, never puts the SVG into its own DOM, and relays it as
  `recense:diagram` only to that frame generation. The bridge accepts only the current request and
  a valid index, shows the SVG only as a `data:` image in a closed shadow root, and never changes
  the source `pre`'s text. Comments anchor in that text as in any HTML doc, and it shows below the
  image while a quote's range touches it.
- PDF embeds send `recense:pdf-embeds` after docs with up to 50 unique paths. Only the current
  ready frame gets `recense:pdf-embed` for this revision's PDFs, first metadata, then a checked
  PNG or failure. Match generation, request and path. Use text and a local revocable PNG blob
  only in a closed shadow root. Activate through `recense:navigate` without a fragment.
- Issue frame messages: `recense:repo` carries only a checked
  repo URL and optional issue refs that pass the contract's `IssueRef` rules to a ready frame; one
  invalid entry refuses the whole message. The bridge wraps `#123` text in its own links, never in
  code, pre, a or non-HTML elements, and draws a ref's card only as text in a closed shadow root,
  as the glossary card. A click on its own link, or the card's button, posts `recense:issue` with
  only the number; a touch tap with a collapsed selection and no modifier key on a link with a ref
  opens the card and posts nothing. The parent opens only its own `repoUrl` with that number,
  never a URL from the frame.
