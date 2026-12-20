---
paths:
  - "apps/web/pdf-frame.*"
  - "apps/web/vite.config.ts"
  - "apps/web/build/service-worker.ts"
  - "apps/web/src/components/reading/Pdf*"
  - "apps/web/src/components/reading/pdf-bytes.ts"
  - "apps/web/src/components/reading/DocView.tsx"
  - "apps/web/src/components/reading/HtmlDocFrame.tsx"
  - "apps/web/src/components/reading/BlockView.tsx"
  - "apps/web/src/lib/doc-view.ts"
  - "apps/web/src/pdf-*"
  - "packages/contract/src/frame-pdf.ts"
  - "packages/contract/src/publish.ts"
  - "packages/contract/src/manifest.ts"
  - "packages/core/src/assets.ts"
  - "packages/core/src/render/pdf-card.ts"
  - "apps/recense/src/server/http/headers.ts"
  - "apps/recense/src/server/publish/pdf-info.ts"
  - "apps/recense/src/server/publish/media.ts"
  - "apps/recense/src/server/publish/ingest.ts"
  - "apps/recense/src/server/publish/render.ts"
  - "apps/recense/src/server/publish/work.ts"
  - "apps/recense/src/server/routes/reviews.ts"
  - "apps/recense/src/server/import/**"
  - "apps/recense/src/server/media.ts"
  - "apps/recense/src/server/routes/media.ts"
  - "apps/recense/src/server/content/bridge/dom.ts"
  - "apps/recense/src/server/content/bridge/main.ts"
  - "apps/recense/src/server/content/bridge/pdf-embeds.ts"
  - "apps/recense/src/cli/publish/resources.ts"
  - "apps/recense/src/cli/publish/assets.ts"
  - "apps/recense/src/cli/publish/shortcut-assets.ts"
  - "apps/recense/src/cli/publish/resolve.ts"
  - "apps/recense/src/cli/publish/shortcut.ts"
  - "apps/recense/src/cli/publish/shortcut-walk.ts"
  - "apps/recense/src/cli/publish/destination.ts"
  - "apps/recense/src/cli/attach/**"
---

# PDF resources

A PDF that a review carries is agent-supplied bytes, as hostile as an HTML doc. A PDF reader is a
large parser that has had script-execution flaws (CVE-2024-4367). `content-isolation.md`,
`doc-navigation.md` and `frame-messages.md` still apply in full; these rules add to them. Any
change here needs `recense-security-reviewer`.

- A resource is a parentless asset whose path ends in `.pdf`, at most `LIMITS.assetBytes`, whose
  first 1024 bytes hold `%PDF-`. Publish and import check that; a PDF is never a parented asset.
- The CLI takes a PDF a Markdown or HTML doc links to only from inside that doc's folder, as it
  takes images; one the writeup links to from inside the repo or published root. Every asset
  guard applies (real path, Git, published folders, symlinks, secrets). An HTML doc's links are
  the bridge's, read from a tree parsed as the frame parses it (scripting on, real namespaces,
  open declarative shadow roots): `a` and `area` `href`, SVG `a` `href` or `xlink:href`,
  HTML `embed src`, `object data` and `iframe src` without `srcdoc`. Not
  carried: a link with a query, or any PDF link of an HTML doc with a `<base href>`, which the
  bridge may resolve elsewhere. Two names for one real file are one PDF. A Markdown doc's
  image syntax (including `img`) takes a PDF under the same guards as a link.
- `recense publish` takes a PDF its folder walk finds with the walk's guards, and a named PDF with
  a named doc's checks (real path, roots, Git, a visible name) plus the signature check; one inside
  a folder argument also gets the private-key scan. A named `.pdf` whose real file is not one is
  refused. A pub of only PDFs takes its title from the first PDF's reader title, else its file
  name, and the app opens that PDF first.
- The server reads only a title and a page count, with its own bounded reader in the publish
  worker: every byte it scans counts against a work budget, and inflation, sections,
  object-stream reads and depth are capped; any limit ends with `null`s, never a throw. It never
  renders a PDF and never runs pdf.js.
- The media route serves a PDF only to its owner, with the stored `application/pdf`,
  `Content-Disposition: attachment` and its sandbox CSP, so no browser viewer runs it on the app
  origin. The app reads the bytes with `fetch` and hands them to the viewer frame.
- A link to a resource of the same revision counts as a link to a doc for the resolver, the
  hardener (`?tab=docs&doc=<path>`, no heading) and `recense:navigate`; the parent opens only a
  doc or resource of the same revision.
- The viewer is one frame for the open PDF, from `/pdf-frame.html`, `sandbox="allow-scripts"`
  without `allow-same-origin`, built like the Mermaid frame: one classic script with a bundled,
  pinned pdf.js legacy build, its worker and its CMaps, run in the frame (no `Worker`, no
  WebAssembly, no network). Its polyfills and the frame's own cover the app's browser floor. The
  service worker never precaches that script. Its CSP is `sandbox allow-scripts; default-src
  'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'none'; worker-src 'none';
  frame-src 'none'`, with `X-Frame-Options: SAMEORIGIN` on that path only.
- The frame takes messages only from its parent, and bytes only as an `ArrayBuffer` within the
  limit. It never enables XFA, scripting, forms or the annotation layer, never reads
  attachments, JavaScript actions or form fields, and never saves or prints.
- The frame keeps at most `MAX_DRAWN_PAGES` pages and `MAX_DRAWN_PIXELS` canvas pixels drawn,
  nearest the view first. Fit never goes below `MIN_FIT`. A zoom-out step or pinch stops at the
  smallest of 25%, Fit and the zoom it is at, so it never enlarges the page.
- A link inside a PDF: only an `http:`, `https:` or `mailto:` URL, on a click, goes to the parent
  as `recense:pdf-link`. The parent parses it with the contract and opens it with
  `noopener,noreferrer` in a new tab; anything else does nothing. The frame never navigates.
- Messages are defined once, in `packages/contract/src/frame-pdf.ts`; the parent accepts one only
  from its frame's `contentWindow`, after that frame's ready.
- Only a Markdown doc's resolved PDF image outside a link gets a server-made card linking to
  page 1. Draw one `recense:pdf-thumb` at a time in a fresh hidden frame with viewer options.
  Device settings cap images at 16,777,216 or 134,217,728 pixels. Off draws nothing.
  Use 32–256 CSS px, up to 2×, 1024 px per side, 1 MiB PNG, 1–100000 pages and a 20 s timeout.
  Check the pending request and PNG signature. Keep the full path and fixed box.
- The frame sends `recense:pdf-pick` for a page and `recense:pdf-mark` for a marker. The parent
  accepts either only after ready and `recense:pdf-loaded`, for a page within the loaded count.
  It accepts picks only while commenting is enabled.
  The parent accepts picks and marks only while the frame element holds focus in the parent
  and during a user activation where the browser reports one. A mark never opens the Comments
  sheet while the sheet or a composer is open.
- The parent sends `recense:pdf-comments` for commenting state, the picked page and per-page counts,
  and `recense:pdf-goto` to show a page. The frame takes only page numbers and counts for
  comments, never comment text. It keeps the latest state before load and drops early jumps.
- `PdfFrame.tsx` and the PDF frame tests are content boundaries for the UI finisher.
- Tests build their PDFs in code; no PDF file is committed.
