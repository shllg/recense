import { pubStylesheetSafe, type RenderedBlock, type SourceContent } from "@recense/contract";
import { fromHtml } from "hast-util-from-html";
import { toString as hastText } from "hast-util-to-string";
import { type HtmlLookTheme, htmlLookThemeVars, stripHtmlLook } from "../html-look-file.ts";
import { HTML_ELEMENT_LIMIT, parseDocHtml } from "../place/html.ts";
import type { HtmlElement as Element, HtmlRoot as Root } from "./blocks.ts";
import {
  asciiLower,
  type CssContext,
  CssStack,
  CssTextBuffer,
  type CssToken,
  checkDownloadCss,
  closeCss,
  cssCloser,
  cssOpener,
  cssTokenize,
  cssTrivia,
  escapeCssToken,
  isImageFunction,
  isImageSet,
  isIndirectReference,
  utf8Length,
} from "./download-css.ts";
import {
  type AssetState,
  absoluteLink,
  blocksContent,
  copiedReviewNote,
  type DownloadAsset,
  type DownloadRenderTheme,
  type DownloadResolver,
  type DownloadWork,
  downloadLookStyles,
  downloadStyles,
  downloadThemeBase,
  type ElementContent,
  element,
  escapeCssText,
  fileThreads,
  frame,
  headMetas,
  note,
  type PageInput,
  READING_STYLES,
  rel,
  resolverState,
  serialize,
  stripAttributes,
  style,
  THREAD_STYLES,
  type ThreadContext,
  text,
  threadCards,
  threadSection,
  withThreads,
} from "./download-page.ts";
import type { FileThreads } from "./download-threads.ts";
import { syntaxColors } from "./syntax-theme.ts";

export type {
  DownloadAsset,
  DownloadDetails,
  DownloadRenderTheme,
  DownloadResolver,
  DownloadWork,
  ResolveResult,
} from "./download-page.ts";
export { createDownloadWork, DOWNLOAD_FILE_CSP } from "./download-page.ts";
export { buildWriteupDownload } from "./download-writeup.ts";

type RootContent = Root["children"][number];

export async function buildCommentsDownload(
  input: PageInput & { threads: FileThreads; elsewhere?: boolean },
): Promise<string> {
  const state = resolverState(input.resolveMedia, input.inlineBudget, input.pause, input.work);
  const content = await withThreads(input.threads, state, async () => []);
  if (!content.length)
    content.push(
      element("p", [
        text(input.elsewhere ? "The comments are in the doc files of this download." : "No sent comments."),
      ]),
    );
  return frame(
    { ...input, title: `${input.title} — comments`, details: { ...input.details, links: undefined } },
    content,
    state.tooLarge,
    true,
  );
}
export async function buildDocDownload(
  input: PageInput & {
    content:
      | { kind: "markdown"; blocks: RenderedBlock[] }
      | { kind: "source"; lines: SourceContent["lines"]; unrendered?: true };
  },
): Promise<string> {
  const state = resolverState(input.resolveMedia, input.inlineBudget, input.pause, input.work);
  const source = input.content;
  const content = await withThreads(input.threads, state, async (ctx) => {
    if (source.kind === "markdown") return blocksContent(source.blocks, state, ctx);
    if (source.unrendered) return [element("p", [text("This file could not be shown.")])];
    const pre = (lines: ElementContent[]) =>
      element("pre", [element("code", lines)], { className: ["shiki", "em-source"] });
    const result: ElementContent[] = [];
    let lines: ElementContent[] = [];
    let count = 0;
    for (const [index, line] of source.lines.entries()) {
      if (count) lines.push(text("\n"));
      count++;
      lines.push(
        element(
          "span",
          line.map((token) => {
            if (token.syntax && Object.hasOwn(syntaxColors, token.syntax))
              return element("span", [text(token.text)], { style: `color:${syntaxColors[token.syntax]}` });
            const colors = (["light", "dark"] as const).flatMap((mode) => {
              const color = token[mode];
              return color && /^#[0-9a-fA-F]{3,8}$/.test(color) ? [`--shiki-${mode}:${color}`] : [];
            });
            return element("span", [text(token.text)], colors.length ? { style: colors.join(";") } : {});
          }),
          { className: ["line"] },
        ),
      );
      const cards = ctx ? await threadCards(ctx.threads.lines.get(index + 1), ctx) : [];
      if (cards.length) {
        result.push(pre(lines), ...cards);
        lines = [];
        count = 0;
      }
    }
    // Without threads this is the one pre of before, also for a file with no lines.
    if (lines.length || !result.length) result.push(pre(lines));
    return result;
  });
  return frame(input, content, state.tooLarge, input.threads !== undefined);
}

/** Resolve once, with browser path semantics, but never let a reference pick an origin. */
function assetPath(ref: string, basePath: string): string | null {
  ref = ref.trim();
  if (!ref || /^[a-z][a-z0-9+.-]*:/i.test(ref) || ref.startsWith("//") || /[\\\p{Cc}]/u.test(ref)) return null;
  try {
    const url = new URL(ref, `https://download.invalid/${basePath.split("/").map(encodeURIComponent).join("/")}`);
    if (url.origin !== "https://download.invalid") return null;
    const segments = url.pathname.slice(1).split("/").map(decodeURIComponent);
    if (segments.some((segment) => /[/\\\p{Cc}]/u.test(segment))) return null;
    return segments.join("/");
  } catch {
    return null;
  }
}
const fragment = (value: string) => /^#[^\s]*$/.test(value);
const referenceFragment = (value: string) => (value.includes("#") ? value.slice(value.indexOf("#")) : "");
const resourceType = (asset: DownloadAsset) =>
  /^(?:(?:image|audio|video|font)\/[^;\s]+|text\/vtt)$/i.test(asset.mediaType);
const mediaData = /^data:(?:image\/[^;,\s]+|audio\/[^;,\s]+|video\/[^;,\s]+|text\/vtt)(?:;[^,]*)?,/i;
const cssQuote = (value: string) =>
  `"${value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("<", "\\3c ")
    .replaceAll("&", "\\26 ")
    .replace(/\r\n|[\r\n\f]/g, "\\a ")}"`;

async function resourceUrl(value: string, basePath: string, state: AssetState, css = false): Promise<string | null> {
  const pending = state.reference();
  if (pending) await pending;
  if (fragment(value)) return value;
  if ((css ? /^data:/i : mediaData).test(value)) return state.take(utf8Length(value)) ? value : null;
  const path = assetPath(value, basePath);
  const asset = path ? await state.get(path) : null;
  return asset && resourceType(asset) ? state.data(asset, referenceFragment(value)) : null;
}

const CSS_REFERENCE_CONTEXT = 4;
const CSS_IMAGE_SET_CONTEXT = 8;
const IMPORT_PRELUDE_TOKENS = 64;
const IMPORT_PRELUDE_BYTES = 4096;
// Retain only unsafe function offsets, not tokens or bracket objects.
async function nestedImageSets(css: string, state: AssetState): Promise<Set<number>> {
  const nested = new Set<number>();
  const stack = new CssStack();
  const images = new CssStack(true);
  const references = new CssStack(true);
  const indirectStarts = new CssStack(true);
  let indirectCount = 0;
  for (const token of cssTokenize(css)) {
    const pending = state.tokenizedCss(utf8Length(css, token.start, token.end));
    if (pending) await pending;
    const name = token.kind === "function" ? asciiLower(token.value) : "";
    if (isIndirectReference(name)) indirectCount++;
    const opener = cssOpener(token);
    if (opener) {
      const image = isImageSet(name);
      const reference = isImageFunction(name);
      if (image) {
        const parent = images.top();
        if (parent !== undefined) nested.add(parent);
        images.push(token.start);
      }
      if (reference) {
        references.push(token.start);
        indirectStarts.push(indirectCount);
      }
      stack.push(opener | (image ? CSS_IMAGE_SET_CONTEXT : 0) | (reference ? CSS_REFERENCE_CONTEXT : 0));
    } else {
      const closed = closeCss(stack, token);
      if (closed & CSS_IMAGE_SET_CONTEXT) images.pop();
      if (closed & CSS_REFERENCE_CONTEXT) {
        const offset = references.pop();
        if (indirectStarts.pop() !== indirectCount && offset !== undefined) nested.add(offset);
      }
    }
  }
  // CSS closes open functions at EOF as well.
  while (references.length) {
    const offset = references.pop();
    if (indirectStarts.pop() !== indirectCount && offset !== undefined) nested.add(offset);
  }
  return nested;
}
function cssWritten(token: CssToken, css: string): string {
  const raw = css.slice(token.start, token.end);
  if (token.kind === "comment")
    return raw.replaceAll("<", "\\3c ").replaceAll("&", "\\26 ") + (token.unterminated ? "*/" : "");
  if (token.kind === "cdo") return " ";
  if (token.kind === "delim" && token.value === "&") return "&/**/";
  const written = escapeCssToken(raw, token.kind, token.end === css.length);
  return written + (token.kind === "string" && token.unterminated ? raw.charAt(0) : "");
}
const dangerousAfterLessThan = (value: string) => /^[a-z/!?]/i.test(value);

/** Only a bounded import prelude reaches this parser (64 tokens, 4 KiB). */
function cssImport(tokens: CssToken[], css: string): { reference: string; open: string; close: string } | null {
  const ends = new Uint8Array(tokens.length);
  const stack = new CssStack();
  for (const [index, token] of tokens.entries()) {
    if (token.unterminated || token.kind === "bad-string" || token.kind === "bad-url") return null;
    ends[index] = index;
    if (cssOpener(token)) {
      ends[index] = tokens.length;
      stack.push(index);
    } else {
      const open = stack.top();
      const opener = open === undefined ? undefined : tokens[open];
      if (open !== undefined && opener && cssCloser(token) === cssOpener(opener)) {
        ends[open] = index;
        stack.pop();
      }
    }
  }
  const after = (index: number) => Math.min((ends[index] ?? index) + 1, tokens.length);
  const skipTrivia = (index: number, end = tokens.length) => {
    while (index < end) {
      const token = tokens[index];
      if (!token || !cssTrivia(token)) break;
      index++;
    }
    return index;
  };
  let index = skipTrivia(0);
  const ref = tokens[index];
  let reference: string | null = null;
  if (ref?.kind === "string" || ref?.kind === "url") reference = ref.value;
  else if (ref?.kind === "function" && asciiLower(ref.value) === "url") {
    const end = ends[index] ?? tokens.length;
    const arg = skipTrivia(index + 1, end);
    const token = tokens[arg];
    if (token?.kind === "string" && skipTrivia(arg + 1, end) === end) reference = token.value;
  }
  if (reference === null) return null;
  index = after(index);
  for (let i = index; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token) break;
    if (
      token.kind === "url" ||
      token.kind === "bad-url" ||
      (token.kind === "function" &&
        ["url", "src", "image", "image-set", "-webkit-image-set"].includes(asciiLower(token.value))) ||
      (token.kind === "punct" && "{}".includes(token.value))
    )
      return null;
  }
  const writtenRange = (start: number, end: number) => {
    const parts: string[] = [];
    let previous = "";
    for (let i = start; i < end; i++) {
      const token = tokens[i];
      if (!token) break;
      let value = token.kind === "comment" ? " " : cssWritten(token, css);
      if (previous === "<" && dangerousAfterLessThan(value)) value = ` ${value}`;
      parts.push(value);
      if (value) previous = value.charAt(value.length - 1);
    }
    return parts.join("");
  };
  const wrappers: string[] = [];
  index = skipTrivia(index);
  let token = tokens[index];
  if (token && asciiLower(token.value) === "layer") {
    if (token.kind === "ident") {
      wrappers.push("@layer { ");
      index++;
    } else if (token.kind === "function") {
      wrappers.push(`@layer ${writtenRange(index + 1, ends[index] ?? tokens.length).trim()} { `);
      index = after(index);
    }
  }
  index = skipTrivia(index);
  token = tokens[index];
  if (token?.kind === "function" && asciiLower(token.value) === "supports") {
    wrappers.push(`@supports (${writtenRange(index + 1, ends[index] ?? tokens.length)}) { `);
    index = after(index);
  }
  const media = writtenRange(index, tokens.length).trim();
  if (media) wrappers.push(`@media ${media} { `);
  return { reference, open: wrappers.join(""), close: " }".repeat(wrappers.length) };
}

async function rewriteCss(
  css: string,
  basePath: string,
  state: AssetState,
  chain: string[] = [],
  context: CssContext = "stylesheet",
): Promise<string | null> {
  // Imported sheets share the work budget; only their final joined text is validated.
  if (state.beginCss(css) === null) return null;
  const nested = await nestedImageSets(css, state);
  const checkpoint = state.used;
  const output = new CssTextBuffer();
  let last = "";
  let sourceStart = -1;
  let sourceEnd = 0;
  const flushSource = () => {
    if (sourceStart < 0) return;
    output.push(css.slice(sourceStart, sourceEnd));
    sourceStart = -1;
  };
  const append = (value: string, charged = 0) => {
    if (last === "<" && dangerousAfterLessThan(value)) value = ` ${value}`;
    if (!state.take(utf8Length(value) - charged)) return false;
    flushSource();
    if (value) last = value.charAt(value.length - 1);
    output.push(value);
    return true;
  };
  // A replacement must not combine its neighbours into a new CSS token.
  const replace = (value: string, charged = 0) => append(`/**/${value}/**/`, charged);
  const boundary = () => append("/**/");
  const appendSource = (token: CssToken) => {
    if (last === "<" && dangerousAfterLessThan(css.charAt(token.start)) && !append(" ")) return false;
    if (!state.take(utf8Length(css, token.start, token.end))) return false;
    if (sourceEnd !== token.start) flushSource();
    if (sourceStart < 0) sourceStart = token.start;
    sourceEnd = token.end;
    last = css.charAt(token.end - 1);
    return true;
  };
  const appendToken = (token: CssToken) => {
    if (token.kind === "delim" && token.value === "&") return append(cssWritten(token, css));
    // These tokens cannot contain an HTML opener internally. Avoid allocating a piece per delimiter.
    if (["punct", "delim", "space", "number", "percentage", "cdc"].includes(token.kind)) return appendSource(token);
    const value = cssWritten(token, css);
    if (value === css.slice(token.start, token.end)) return appendSource(token);
    return token.kind === "cdo" ? replace(value) : append(value);
  };
  const drop = () => {
    state.used = checkpoint;
    return null;
  };
  const appendReference = async (value: string | null, quoted = false) => {
    const before = state.used;
    const uri = value === null ? null : await resourceUrl(value, basePath, state, true);
    const quotedUri = cssQuote(uri ?? "data:,");
    if (replace(quoted ? quotedUri : `url(${quotedUri})`, state.used - before)) return true;
    state.used = before;
    return replace(quoted ? '"data:,"' : 'url("data:,")');
  };
  const tokens = cssTokenize(css);
  let pending: Promise<void> | undefined;
  let tokenBytes = 0;
  const next = (): CssToken | undefined => {
    const result = tokens.next();
    if (result.done) return;
    tokenBytes = utf8Length(css, result.value.start, result.value.end);
    pending = state.tokenizedCss(tokenBytes);
    return result.value;
  };
  // Consume a component value without retaining its tokens. A reference accepts just one string.
  const consumeBlock = async (closer: number, reference = false): Promise<string | null> => {
    const stack = new CssStack();
    stack.push(closer);
    let value: string | null = null;
    let valid = true;
    for (let token = next(); token; token = next()) {
      if (pending) await pending;
      const open = cssOpener(token);
      if (!open && closeCss(stack, token) && !stack.length) break;
      if (reference && !cssTrivia(token)) {
        if (stack.length === 1 && token.kind === "string" && value === null) value = token.value;
        else valid = false;
      }
      if (open) stack.push(open);
    }
    return valid ? value : null;
  };
  const consumeImport = async (): Promise<CssToken[] | null> => {
    const prelude: CssToken[] = [];
    const stack = new CssStack();
    let bytes = 0;
    let oversized = false;
    for (let token = next(); token; token = next()) {
      if (pending) await pending;
      if (!stack.length && token.kind === "punct") {
        if (token.value === ";") break;
        if (token.value === "{") {
          await consumeBlock(3);
          return null;
        }
      }
      bytes += tokenBytes;
      if (!oversized) {
        if (bytes > IMPORT_PRELUDE_BYTES || prelude.length === IMPORT_PRELUDE_TOKENS) {
          oversized = true;
          state.tooLarge = true;
          prelude.length = 0;
        } else prelude.push(token);
      }
      const opener = cssOpener(token);
      if (opener) stack.push(opener);
      else closeCss(stack, token);
    }
    return oversized ? null : prelude;
  };
  const contexts = new CssStack();
  let namespace = false;
  for (let token = next(); token; token = next()) {
    if (pending) await pending;
    if (namespace) {
      if (!contexts.length && token.kind === "punct" && ";{}".includes(token.value)) {
        namespace = false;
      } else {
        if (!appendToken(token)) return drop();
        const opener = cssOpener(token);
        if (opener) contexts.push(opener);
        else closeCss(contexts, token);
        continue;
      }
      // Leave the terminator to the normal token handling below.
    }
    const name = token.kind === "at" || token.kind === "function" ? asciiLower(token.value) : "";
    if (token.kind === "at" && name === "charset") {
      if (!boundary()) return drop();
      for (let part = next(); part; part = next()) {
        if (pending) await pending;
        if (part.kind === "punct" && part.value === ";") break;
      }
      if (!boundary()) return drop();
      continue;
    }
    if (token.kind === "at" && name === "namespace" && context === "stylesheet" && !contexts.length) {
      // Namespace URLs are identifiers, never fetched. Preserve the prelude without buffering it.
      if (!appendToken(token)) return drop();
      namespace = true;
      continue;
    }
    if (token.kind === "at" && name === "import") {
      if (!boundary()) return drop();
      const prelude = await consumeImport();
      const rule = prelude ? cssImport(prelude, css) : null;
      const path = rule ? assetPath(rule.reference, basePath) : null;
      if (path && rule && chain.length < 4 && !chain.includes(path)) {
        const asset = await state.stylesheet(path);
        if (asset) {
          const before = state.used;
          if (state.take(utf8Length(rule.open) + utf8Length(rule.close))) {
            const imported = await rewriteCss(new TextDecoder().decode(asset.bytes), path, state, [...chain, path]);
            if (imported !== null) {
              if (!append(rule.open + imported + rule.close, state.used - before)) return drop();
            } else state.used = before;
          }
        }
      }
      if (!boundary()) return drop();
      continue;
    }
    if (token.kind === "url" || token.kind === "bad-url") {
      if (!(await appendReference(token.kind === "url" ? token.value : null))) return drop();
    } else if (token.kind === "function" && (name === "url" || name === "src")) {
      const reference = await consumeBlock(1, true);
      if (!(await appendReference(reference))) return drop();
    } else if (token.kind === "function" && nested.has(token.start)) {
      if (!replace("none")) return drop();
      await consumeBlock(1);
    } else {
      if (token.kind === "string" && (contexts.top() ?? 0) & CSS_REFERENCE_CONTEXT) {
        if (!(await appendReference(token.value, true))) return drop();
      } else if (!appendToken(token)) return drop();
      const opener = cssOpener(token);
      if (opener) {
        const reference = token.kind === "function" && isImageFunction(name);
        contexts.push(opener | (reference ? CSS_REFERENCE_CONTEXT : 0));
      } else closeCss(contexts, token);
    }
  }
  flushSource();
  return output.finish();
}

/** Check once, after imports and HTML escaping, on exactly the text the file will contain. */
async function finalCss(
  css: string,
  basePath: string,
  state: AssetState,
  chain: string[] = [],
  context: CssContext = "stylesheet",
): Promise<string | null> {
  const checkpoint = state.used;
  const rewritten = await rewriteCss(css, basePath, state, chain, context);
  if (rewritten === null) return null;
  const written = escapeCssText(rewritten);
  if (
    (written !== rewritten && !state.take(utf8Length(written) - utf8Length(rewritten))) ||
    state.beginCss(written) === null
  ) {
    state.used = checkpoint;
    return null;
  }
  const checked = await checkDownloadCss(written, (bytes) => state.tokenizedCss(bytes), context);
  if (checked === null) {
    state.tooLarge = true;
    state.used = checkpoint;
  }
  return checked;
}

// HTML srcset candidates: only whitespace ends a URL; trailing commas end a candidate.
function srcsetCandidates(value: string): { ref: string; descriptors: string[] }[] {
  const candidates: { ref: string; descriptors: string[] }[] = [];
  let offset = 0;
  while (offset < value.length) {
    while (/[\t\n\f\r ,]/.test(value[offset] ?? "")) offset++;
    const start = offset;
    while (offset < value.length && !/[\t\n\f\r ]/.test(value[offset] ?? "")) offset++;
    let urlEnd = offset;
    while (urlEnd > start && value[urlEnd - 1] === ",") urlEnd--;
    const ref = value.slice(start, urlEnd);
    if (!ref) break;
    if (urlEnd < offset || value[offset] === ",") {
      candidates.push({ ref, descriptors: [] });
      if (value[offset] === ",") offset++;
      continue;
    }
    let stop = offset;
    let parentheses = 0;
    while (stop < value.length) {
      const char = value[stop];
      if (char === "," && parentheses === 0) break;
      if (char === "(") parentheses++;
      else if (char === ")" && parentheses > 0) parentheses--;
      stop++;
    }
    const descriptors = value.slice(offset, stop).trim();
    candidates.push({ ref, descriptors: descriptors ? descriptors.split(/\s+/) : [] });
    offset = stop + 1;
  }
  return candidates;
}

const htmlRemoved = new Set([
  "script",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "portal",
  "base",
  "template",
  "noscript",
]);
const htmlAttributes = new Set(["ping", "srcdoc", "formaction", "action", "integrity", "nonce", "download", "target"]);
const animationTags = new Set(["set", "animate", "animatemotion", "animatetransform"]);
// SVG HAST uses camelCase; HTML elements retain hyphenated or lowercase attribute names.
const cssResourceAttributes = new Set([
  "fill",
  "stroke",
  "filter",
  "clippath",
  "mask",
  "markerstart",
  "markermid",
  "markerend",
  "cursor",
  "values",
  "from",
  "to",
  "by",
  "marker",
]);
export async function buildOmittedDownload(input: {
  title: string;
  theme?: DownloadRenderTheme;
  threads?: FileThreads;
  inlineBudget?: number;
  pause?: () => Promise<void>;
  work?: DownloadWork;
}): Promise<string> {
  const lookStyles = downloadLookStyles(input.theme);
  const content: ElementContent[] = [note()];
  if (input.threads) {
    const state = resolverState(async () => null, input.inlineBudget, input.pause, input.work);
    const ctx: ThreadContext = { threads: input.threads, emitted: new Set(), state };
    content.push(...(await threadSection("Comments on the whole review", input.threads.top, ctx)));
    content.push(...(await threadSection("Comments on this doc", fileThreads(input.threads), ctx, true)));
    content.splice(1, 0, ...copiedReviewNote(ctx));
  }
  return serialize({
    type: "root",
    children: [
      { type: "doctype" },
      element(
        "html",
        [
          element("head", [
            ...headMetas(),
            ...(input.theme
              ? [element("meta", [], { name: "color-scheme", content: downloadThemeBase(input.theme) })]
              : []),
            element("title", [text(input.title)]),
            style(downloadStyles(READING_STYLES, input.theme)),
            ...(input.threads ? [style(downloadStyles(THREAD_STYLES, input.theme))] : []),
            ...(lookStyles ? [style(lookStyles)] : []),
          ]),
          element("body", content),
        ],
        { lang: "en" },
      ),
    ],
  });
}
export async function buildHtmlDocDownload(input: {
  html: string;
  docPath: string;
  title: string;
  theme?: DownloadRenderTheme;
  look?: { css: string; mode?: "light" | "dark"; theme?: HtmlLookTheme };
  resolveAsset: DownloadResolver;
  inlineBudget?: number;
  pause?: () => Promise<void>;
  work?: DownloadWork;
}): Promise<string> {
  downloadLookStyles(input.theme);
  const source = input.look ? stripHtmlLook(input.html) : input.html;
  if (!parseDocHtml(source, HTML_ELEMENT_LIMIT))
    return buildOmittedDownload({ title: input.title, theme: input.theme });
  const tree = fromHtml(source);
  const state = resolverState(input.resolveAsset, input.inlineBudget, input.pause, input.work);
  const resource = (value: string) => resourceUrl(value, input.docPath, state);
  async function walk(parent: Root | Element): Promise<void> {
    const children: RootContent[] = [];
    for (const node of parent.children) {
      if (node.type !== "element") {
        if (node.type !== "comment") children.push(node);
        continue;
      }
      const visited = state.element();
      if (visited) await visited;
      const tag = node.tagName.toLowerCase();
      const isLink = tag === "a" || tag === "area";
      if (htmlRemoved.has(tag) || (tag === "meta" && ("httpEquiv" in node.properties || "charSet" in node.properties)))
        continue;
      if (animationTags.has(tag)) {
        const attribute = String(node.properties.attributeName ?? "")
          .trim()
          .toLowerCase();
        if (attribute === "href" || attribute.endsWith(":href")) continue;
      }
      if (tag === "form") {
        await walk(node);
        children.push(...node.children);
        continue;
      }
      stripAttributes(node, htmlAttributes);
      if (tag === "link") {
        const rels = String(node.properties.rel ?? "")
          .toLowerCase()
          .split(/[\s,]+/);
        const path =
          rels.includes("stylesheet") && !rels.includes("alternate") && !("disabled" in node.properties)
            ? assetPath(String(node.properties.href ?? ""), input.docPath)
            : null;
        const asset = path ? await state.stylesheet(path) : null;
        if (path && asset) {
          const css = await finalCss(new TextDecoder().decode(asset.bytes), path, state, [path]);
          if (css !== null) children.push(style(css, node.properties.media ? { media: node.properties.media } : {}));
        }
        continue;
      }
      if (typeof node.properties.style === "string") {
        const css = await finalCss(node.properties.style, input.docPath, state, [], "attribute");
        if (css === null) delete node.properties.style;
        else node.properties.style = css;
      }
      if (tag === "html") delete node.properties.manifest;
      for (const [key, raw] of Object.entries(node.properties)) {
        if (!cssResourceAttributes.has(key.toLowerCase().replaceAll("-", ""))) continue;
        const value = String(raw);
        if (
          state.beginCss(value) === null ||
          (await checkDownloadCss(value, (bytes) => state.tokenizedCss(bytes), "attribute", "fragment")) === null
        )
          delete node.properties[key];
      }
      const resources = [
        "data",
        "background",
        "src",
        ...(tag === "video" ? ["poster"] : []),
        ...(!isLink ? ["href", "xLinkHref"] : []),
      ];
      for (const key of resources) {
        if (!(key in node.properties)) continue;
        if (!(tag === "image" || tag === "feimage") && (key === "href" || key === "xLinkHref")) {
          if (!fragment(String(node.properties[key]))) delete node.properties[key];
          continue;
        }
        const value = await resource(String(node.properties[key]));
        if (value === null) delete node.properties[key];
        else node.properties[key] = value;
      }
      if ((tag === "img" || tag === "source") && node.properties.srcSet) {
        const candidates: string[] = [];
        for (const { ref, descriptors } of srcsetCandidates(String(node.properties.srcSet))) {
          if (!ref || !descriptors.every((item) => /^\d+(?:\.\d+)?[wxh]$/.test(item))) continue;
          const value = await resource(ref);
          if (value) candidates.push([value, ...descriptors].join(" "));
        }
        if (candidates.length) node.properties.srcSet = candidates.join(", ");
        else delete node.properties.srcSet;
      }
      if (isLink)
        for (const key of ["href", "xLinkHref"]) {
          const value = String(node.properties[key] ?? "");
          if (absoluteLink(value)) node.properties.rel = rel;
          else if (!fragment(value)) delete node.properties[key];
        }
      if (tag === "style") {
        const css = await finalCss(hastText(node), input.docPath, state);
        if (css !== null) children.push(style(css, node.properties));
        continue;
      }
      await walk(node);
      children.push(node);
    }
    // A doctype belongs only to the root; fromHtml enforces this when parsing.
    if (parent.type === "root") parent.children = children;
    else parent.children = children.filter((node): node is ElementContent => node.type !== "doctype");
  }
  await walk(tree);
  let html = tree.children.find((node): node is Element => node.type === "element" && node.tagName === "html");
  if (!html) {
    html = element("html");
    tree.children.push(html);
  }
  let head = html.children.find((node): node is Element => node.type === "element" && node.tagName === "head");
  if (!head) {
    head = element("head");
    html.children.unshift(head);
  }
  if (input.look?.mode) html.properties.dataTheme = input.look.mode;
  const lookStyles: Element[] = [];
  if (input.look) {
    if (!pubStylesheetSafe(input.look.css)) throw new Error("Unsafe pub stylesheet");
    lookStyles.push(style(input.look.css));
    if (input.look.theme)
      lookStyles.push(style(`@layer recense{:root:root:root{${htmlLookThemeVars(input.look.theme)}}}`));
  }
  head.children.unshift(...headMetas(), ...lookStyles);
  if (!head.children.some((node) => node.type === "element" && node.tagName === "title"))
    head.children.push(element("title", [text(input.title)]));
  let body = html.children.find((node): node is Element => node.type === "element" && node.tagName === "body");
  if (!body) {
    body = element("body");
    html.children.push(body);
  }
  if (state.tooLarge) body.children.unshift(note());
  if (!tree.children.some((node) => node.type === "doctype")) tree.children.unshift({ type: "doctype" });
  return serialize(tree);
}
