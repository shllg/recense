import {
  LIMITS,
  type PublishLinks,
  parsePinPercentages,
  type RenderedBlock,
  type RenderedWriteup,
  ThemeBase,
  ThemeColor,
} from "@recense/contract";
import { fromHtml } from "hast-util-from-html";
import rehypeStringify from "rehype-stringify";
import { unified } from "unified";
import { recommendationLabel } from "../link/content.ts";
import { HTML_ELEMENT_LIMIT, parseDocHtml } from "../place/html.ts";
import type { DownloadLook } from "../theme/download.ts";
import { resolveTheme } from "../theme/theme.ts";
import type { HtmlElement as Element, HtmlRoot as Root } from "./blocks.ts";
import { utf8Length } from "./download-css.ts";
import { type DownloadComment, type DownloadThread, type FileThreads, threadOrder } from "./download-threads.ts";
import { MEDIA_URL_PREFIX } from "./sanitize.ts";
import { syntaxColors } from "./syntax-theme.ts";

export type ElementContent = Element["children"][number];
type Properties = Element["properties"];
type Text = Extract<ElementContent, { type: "text" }>;

export const DOWNLOAD_FILE_CSP =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; media-src data:; base-uri 'none'; form-action 'none'";
export type DownloadAsset = { mediaType: string; bytes: Uint8Array };
export type ResolveResult = DownloadAsset | null | "too-large";
export type DownloadResolver = (path: string) => Promise<ResolveResult>;
export type DownloadDetails = {
  project: string | null;
  branch: string | null;
  seq: number;
  publishedAt: string;
  links: PublishLinks | undefined;
};
const cssWork = Symbol("download CSS work");
const commentWork = Symbol("download comment bytes");
/** Opaque work allowance shared by all files in one download. */
export type DownloadWork = { [cssWork]: number; [commentWork]: number };
export function createDownloadWork(commentBytes: number = LIMITS.downloadCommentBytes): DownloadWork {
  return { [cssWork]: 0, [commentWork]: commentBytes };
}

export type DownloadRenderTheme = ThemeBase | DownloadLook;

export type PageInput = {
  title: string;
  theme?: DownloadRenderTheme;
  details: DownloadDetails;
  resolveMedia: DownloadResolver;
  inlineBudget?: number;
  pause?: () => Promise<void>;
  work?: DownloadWork;
  threads?: FileThreads;
};

const STYLESHEET_LIMIT = 64;
const CSS_WORK_BYTES = 64 * 1024 * 1024;
const CSS_PAUSE_BYTES = 1024 * 1024;
const REFERENCE_PAUSE_COUNT = 1000;
const BASE64_CHUNK_BYTES = 3 * 1024 * 1024;

function syntaxStyles(base: ThemeBase): string {
  const colors = resolveTheme(base);
  return Object.values(syntaxColors)
    .map((value) => {
      const token = value.slice(6, -1) as keyof typeof colors;
      return `--${token}:${colors[token]}`;
    })
    .join(";");
}

// Reading tokens keep the exported page independent of the app and its fonts.
export const READING_STYLES = {
  base: `
:root{color-scheme:light dark;--bg:oklch(.985 .001 260);--sunken:oklch(.968 .002 260);--fg:oklch(.49 .004 260);--strong:oklch(.18 .004 260);--muted:oklch(.55 .004 260);--border:oklch(.895 .003 260);--link:oklch(.42 .09 60);${syntaxStyles("light")}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:400 16px/1.7 ui-sans-serif,system-ui,sans-serif}.em-download{max-width:68ch;margin:auto;padding:32px 20px;overflow-wrap:break-word}h1,h2,h3,h5,h6,strong,code{color:var(--strong)}h1{font-size:24px;line-height:1.2;letter-spacing:-.015em;margin:0 0 16px}h2{font-size:19px;line-height:1.3;letter-spacing:-.01em;margin:36px 0 12px}h3{font-size:16px;line-height:1.35;margin:24px 0 6px}h4{font:600 11px/1.3 ui-monospace,"SF Mono",Menlo,monospace;text-transform:uppercase;letter-spacing:.04em}h1,h2,h3{font-weight:600}p,ul,ol{margin:0 0 12px}ul,ol{padding-left:22px}li{margin:6px 0}a{color:var(--link)}a :is(strong,code){color:inherit}.em-doc-link{color:inherit}code{font:400 .84em/1 ui-monospace,"SF Mono",Menlo,monospace;padding:2px 4px;border:1px solid var(--border);border-radius:4px;background:var(--sunken)}pre{margin:0 0 14px;padding:12px 14px;border:1px solid var(--border);border-radius:6px;background:var(--sunken);overflow:auto;font:400 12px/1.6 ui-monospace,"SF Mono",Menlo,monospace}pre code{padding:0;border:0;background:none;font:inherit}pre:not([class]) code{color:var(--syn-plain)}.shiki{background-color:var(--shiki-light-bg,var(--sunken))}.shiki,.shiki span{color:var(--shiki-light,var(--syn-plain))}blockquote{margin:0 0 12px;padding-left:14px;border-left:2px solid var(--border)}table{display:block;max-width:100%;overflow-x:auto;border-collapse:collapse;margin:0 0 14px;font-size:14px}th,td{text-align:left;padding:6px 10px;border-bottom:1px solid var(--border)}th{font-weight:500}hr{border:0;border-top:1px solid var(--border);margin:24px 0}img{max-width:100%;height:auto}:is(.recense-media,.emend-media){display:inline-block;max-width:100%;vertical-align:top}:is(.recense-media,.emend-media) img{display:block;border-radius:6px}:is(.recense-media-caption,.emend-media-caption){display:block;margin-top:6px;overflow-wrap:anywhere}.em-meta,.recense-media-note,:is(.recense-media-caption,.emend-media-caption),figcaption,footer,.em-topic-blast,.em-link-host{font:400 12px/1.4 ui-sans-serif,system-ui,sans-serif;color:var(--muted)}.em-links{list-style:none;padding:0}.em-link-host{margin-left:6px}.em-diagram{margin:16px 0}.em-diagram figcaption{margin-bottom:6px}.em-download-note{padding:12px 14px;border:1px solid var(--border);border-radius:6px;background:var(--sunken)}footer{border-top:1px solid var(--border);margin-top:36px;padding-top:16px}
`,
  dark: `:root{--bg:oklch(.18 .004 260);--sunken:oklch(.125 .004 260);--fg:oklch(.79 .004 260);--strong:oklch(.895 .003 260);--muted:oklch(.7 .004 260);--border:oklch(.25 .004 260);--link:oklch(.85 .14 81);${syntaxStyles("dark")}}.shiki{background-color:var(--shiki-dark-bg,var(--sunken))}.shiki,.shiki span{color:var(--shiki-dark,var(--syn-plain))}`,
};
const PIN_STYLES = `
.recense-media-pinned{display:inline-grid;grid-template-columns:minmax(0,1fr)}
.recense-media-pinned>img,.recense-media-pins{grid-area:1/1}
.recense-media-pinned>.recense-media-caption{width:0;min-width:100%}
.recense-media-pins{position:relative;pointer-events:none}
.recense-media-pin{position:absolute}
.recense-media-pin:not([data-recense-pin$=" 0 0"]){outline:2px solid var(--strong);box-shadow:0 0 0 3px var(--bg)}
.recense-media-pin::before,.recense-media-pin-number{display:inline-grid;place-items:center;width:20px;height:20px;border-radius:50%;font-size:12px;font-weight:600;background:var(--strong);color:var(--bg)}
.recense-media-pin::before{content:attr(data-recense-pin-number);position:absolute;top:0;left:0;transform:translate(-50%,-50%);box-shadow:0 0 0 2px var(--bg)}
.recense-media-pin-notes,.recense-media-pin-note,.recense-media-effect{display:block;margin-top:6px;overflow-wrap:anywhere}
`;
const PROOF_STYLES = `
.em-proofs{list-style:none;padding-left:0;margin-left:0}
.em-proofs>li{display:flow-root}
.em-proof-kind{float:inline-start;margin-inline-end:8px;margin-top:3.35px;padding:1px 7px;border:1px solid var(--muted);border-radius:1em;font-size:11px;font-weight:500;line-height:1.5}
.em-proofs>li>.em-proof-kind+*{margin-top:0}
[data-proof-kind=ran]>.em-proof-kind{background:var(--strong);color:var(--bg);border-color:var(--strong)}
[data-proof-kind=read]>.em-proof-kind{background:var(--sunken);color:var(--strong)}
[data-proof-kind=reasoned]>.em-proof-kind{border-style:dashed;background:transparent;color:var(--fg)}
`;
export const THREAD_STYLES = {
  base: `
.em-threads{margin:24px 0}.em-thread{margin:12px 0;padding:10px 14px;border:1px solid var(--border,#d4d4d8);border-left:3px solid var(--link,#7c5a1e);border-radius:6px;background:var(--sunken,#f7f7f8);color:var(--fg,#3f3f46);font:400 14px/1.55 ui-sans-serif,system-ui,sans-serif;text-align:left}.em-thread[data-state=resolved]{border-left-color:var(--muted,#71717a)}.em-thread-head,.em-thread-note,.em-thread-omitted,.em-comment-head{margin:0 0 6px;font-size:12px;line-height:1.4;color:var(--muted,#71717a)}.em-thread-where,.em-comment-head strong{color:var(--strong,#18181b)}.em-thread-quote{margin:0 0 8px;padding-left:10px;border-left:2px solid var(--border,#d4d4d8)}.em-thread-quote p{margin:0}.em-thread-lines{margin:0 0 8px;padding:8px 10px;overflow:auto;font:400 12px/1.5 ui-monospace,"SF Mono",Menlo,monospace}.em-comments{margin:0;padding:0}.em-comment{margin:8px 0 0;padding-top:8px;border-top:1px solid var(--border,#d4d4d8)}.em-comment:first-child{margin-top:0;padding-top:0;border-top:0}.em-comment-text{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}.em-comment-body{overflow-wrap:anywhere}.em-comment-body>*{margin-top:0}.em-comment-body>:last-child{margin-bottom:0}
`,
  dark: `.em-thread{border-color:var(--border,#3f3f46);background:var(--sunken,#1c1c1f);color:var(--fg,#d4d4d8)}.em-thread-head,.em-thread-note,.em-thread-omitted,.em-comment-head{color:var(--muted,#a1a1aa)}.em-thread-where,.em-comment-head strong{color:var(--strong,#f4f4f5)}.em-thread-quote,.em-comment{border-color:var(--border,#3f3f46)}`,
};
const DIFF_STYLES = {
  base: `
.em-diff-file{margin:20px 0 8px;font:600 12px/1.5 ui-monospace,"SF Mono",Menlo,monospace;color:var(--strong);text-transform:none;overflow-wrap:anywhere}.em-diff{overflow:auto;font-size:12px}.em-diff-line{display:inline-block;min-width:100%}.em-diff-add{background:oklch(.94 .04 145)}.em-diff-delete{background:oklch(.94 .04 25)}.em-diff-numbers,.em-diff-hunk,.em-diff-marker{color:var(--muted)}.em-diff-numbers{user-select:none}
`,
  dark: `.em-diff-add{background:oklch(.27 .04 145)}.em-diff-delete{background:oklch(.27 .04 25)}`,
};
// Only these built-in styles pass here; keep System's CSS bytes unchanged.
export function downloadStyles(styles: { base: string; dark: string }, selection?: DownloadRenderTheme): string {
  const theme = downloadThemeBase(selection);
  const base = styles.base.replace("color-scheme:light dark;", `color-scheme:${theme ?? "light dark"};`);
  if (theme === "light") return base;
  return `${base}${theme === "dark" ? styles.dark : `@media(prefers-color-scheme:dark){${styles.dark}}`}\n`;
}
export function downloadThemeBase(theme?: DownloadRenderTheme): ThemeBase | undefined {
  return theme === undefined ? undefined : ThemeBase.parse(typeof theme === "object" ? theme.base : theme);
}

export function downloadLookStyles(theme?: DownloadRenderTheme): string | null {
  if (theme === undefined || typeof theme === "string") return null;
  ThemeBase.parse(theme.base);
  const syntax = [
    ["synPlain", "syn-plain"],
    ["synKeyword", "syn-keyword"],
    ["synType", "syn-type"],
    ["synFunction", "syn-function"],
    ["synString", "syn-string"],
    ["synNumber", "syn-number"],
    ["synComment", "syn-comment"],
    ["synPunct", "syn-punct"],
    ["diffAddFg", "diff-add-fg"],
    ["diffDelFg", "diff-del-fg"],
  ] as const;
  // Check every value before composing any CSS, including values unused on this page.
  const keys = [
    "bg",
    "sunken",
    "fg",
    "strong",
    "muted",
    "border",
    "link",
    "diffAdd",
    "diffDel",
    ...syntax.map(([key]) => key),
  ] as const;
  const colors = Object.fromEntries(keys.map((key) => [key, ThemeColor.parse(theme.colors[key])]));
  return (
    `:root{${keys
      .slice(0, 7)
      .map((key) => `--${key}:${colors[key]}`)
      .join(";")};${syntax.map(([key, token]) => `--${token}:${colors[key]}`).join(";")}}` +
    `.em-diff-add{background:${colors.diffAdd}}.em-diff-delete{background:${colors.diffDel}}`
  );
}
export const rel = ["noopener", "noreferrer", "nofollow"];
const imageTypes = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"]);
export const text = (value: string): Text => ({ type: "text", value });
export const element = (tagName: string, children: ElementContent[] = [], properties: Properties = {}): Element => ({
  type: "element",
  tagName,
  properties,
  children,
});
// Style text is raw HTML to the serializer, even in SVG and MathML.
export const escapeCssText = (css: string) => css.replace(/<(?=[a-z/!?])/gi, "\\3c ");
const style = (css: string, properties: Properties = {}) => element("style", [text(escapeCssText(css))], properties);
export const serialize = (tree: Root) =>
  `\uFEFF${unified().use(rehypeStringify, { allowDangerousCharacters: false }).stringify(tree)}`;
export const note = () =>
  element("p", [text("Some content was left out of this download because it passed a size or processing limit.")], {
    className: ["em-download-note"],
  });
export const headMetas = () => [
  element("meta", [], { charSet: "utf-8" }),
  element("meta", [], { httpEquiv: ["Content-Security-Policy"], content: DOWNLOAD_FILE_CSP }),
  element("meta", [], { name: "referrer", content: "no-referrer" }),
];
export function absoluteLink(value: string): boolean {
  try {
    return ["http:", "https:", "mailto:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}
async function dataUri(asset: DownloadAsset, pause?: () => Promise<void>): Promise<string> {
  const encoded: string[] = [];
  for (let offset = 0; offset < asset.bytes.length; offset += BASE64_CHUNK_BYTES) {
    if (offset) await pause?.();
    const end = Math.min(offset + BASE64_CHUNK_BYTES, asset.bytes.length);
    const chunks: string[] = [];
    for (let i = offset; i < end; i += 0x8000)
      chunks.push(String.fromCharCode(...asset.bytes.subarray(i, Math.min(i + 0x8000, end))));
    encoded.push(btoa(chunks.join("")));
  }
  return `data:${asset.mediaType};base64,${encoded.join("")}`;
}
export function resolverState(
  resolve: DownloadResolver,
  inlineBudget: number = LIMITS.downloadInlineBytes,
  pause?: () => Promise<void>,
  work: DownloadWork = createDownloadWork(),
  removedMedia?: ReadonlyMap<string, string>,
) {
  const cache = new Map<string, Promise<DownloadAsset | null>>();
  let stylesheets = 0;
  let cssSincePause = 0;
  let referencesSincePause = 0;
  let elementsSincePause = 0;
  const state = {
    removedMedia,
    tooLarge: false,
    used: 0,
    pause,
    take(length: number): boolean {
      if (length > inlineBudget - state.used) {
        state.tooLarge = true;
        return false;
      }
      state.used += length;
      return true;
    },
    commentLeft(): number {
      return work[commentWork];
    },
    takeComment(length: number): boolean {
      if (length > work[commentWork]) {
        state.tooLarge = true;
        return false;
      }
      work[commentWork] -= length;
      return true;
    },
    reference(): Promise<void> | undefined {
      referencesSincePause++;
      if (referencesSincePause < REFERENCE_PAUSE_COUNT) return;
      referencesSincePause = 0;
      return pause?.();
    },
    element(): Promise<void> | undefined {
      if (++elementsSincePause < 1000) return;
      elementsSincePause = 0;
      return pause?.();
    },
    cssAvailable(): boolean {
      if (work[cssWork] < CSS_WORK_BYTES) return true;
      state.tooLarge = true;
      return false;
    },
    beginCss(css: string): number | null {
      if (!state.cssAvailable()) return null;
      const bytes = utf8Length(css);
      if (bytes > CSS_WORK_BYTES - work[cssWork]) {
        work[cssWork] = CSS_WORK_BYTES;
        state.tooLarge = true;
        return null;
      }
      // Charge the whole occurrence before rewriting; dropping output never refunds this work.
      work[cssWork] += bytes;
      return bytes;
    },
    tokenizedCss(bytes: number): Promise<void> | undefined {
      if (!pause) return;
      cssSincePause += bytes;
      if (cssSincePause < CSS_PAUSE_BYTES) return;
      return (async () => {
        while (cssSincePause >= CSS_PAUSE_BYTES) {
          cssSincePause -= CSS_PAUSE_BYTES;
          await pause();
        }
      })();
    },
    async data(asset: DownloadAsset, suffix = ""): Promise<string | null> {
      const length =
        utf8Length(`data:${asset.mediaType};base64,`) + 4 * Math.ceil(asset.bytes.length / 3) + utf8Length(suffix);
      return state.take(length) ? (await dataUri(asset, pause)) + suffix : null;
    },
    get(path: string): Promise<DownloadAsset | null> {
      let result = cache.get(path);
      if (!result) {
        result = resolve(path).then((asset) => {
          if (asset === "too-large") {
            state.tooLarge = true;
            return null;
          }
          return asset;
        });
        cache.set(path, result);
      }
      return result;
    },
    async stylesheet(path: string): Promise<DownloadAsset | null> {
      const pending = state.reference();
      if (pending) await pending;
      if (!state.cssAvailable()) return null;
      if (stylesheets >= STYLESHEET_LIMIT) {
        state.tooLarge = true;
        return null;
      }
      const asset = await state.get(path);
      if (asset?.mediaType !== "text/css") return null;
      // Reserve each occurrence before following its imports, including repeated paths.
      stylesheets++;
      return asset;
    },
  };
  return state;
}
export type AssetState = ReturnType<typeof resolverState>;
export function frame(
  input: PageInput & { writeup?: RenderedWriteup },
  content: ElementContent[],
  tooLarge: boolean,
  threadStyles = false,
  diffStyles = false,
): string {
  const lookStyles = downloadLookStyles(input.theme);
  const { title, details } = input;
  const hasPins = input.writeup?.sections.some(({ blocks }) =>
    blocks.some(({ html }) => html.includes("recense-media-pinned")),
  );
  const links = (details.links ?? []).flatMap((link) => {
    try {
      const url = new URL(link.url);
      if (url.protocol !== "https:" || url.username || url.password) return [];
      return [
        element("li", [
          element("a", [text(link.label)], { href: url.href, rel }),
          element("span", [text(url.host)], { className: ["em-link-host"] }),
        ]),
      ];
    } catch {
      return [];
    }
  });
  const meta = [
    details.project,
    details.branch,
    `Revision ${details.seq}`,
    new Date(details.publishedAt).toISOString().slice(0, 10),
  ]
    .filter((part) => part !== null)
    .join(" · ");
  return serialize({
    type: "root",
    children: [
      { type: "doctype" },
      element(
        "html",
        [
          element("head", [
            ...headMetas(),
            element("meta", [], { name: "viewport", content: "width=device-width, initial-scale=1" }),
            element("meta", [], { name: "color-scheme", content: downloadThemeBase(input.theme) ?? "light dark" }),
            element("title", [text(title)]),
            style(downloadStyles(READING_STYLES, input.theme)),
            ...(hasPins ? [style(PIN_STYLES)] : []),
            ...(input.writeup?.checked ? [style(PROOF_STYLES)] : []),
            ...(threadStyles ? [style(downloadStyles(THREAD_STYLES, input.theme))] : []),
            ...(diffStyles ? [style(downloadStyles(DIFF_STYLES, input.theme))] : []),
            ...(lookStyles ? [style(lookStyles)] : []),
          ]),
          element("body", [
            element(
              "main",
              [
                ...(tooLarge ? [note()] : []),
                element("header", [
                  element("h1", [text(title)]),
                  element("p", [text(meta)], { className: ["em-meta"] }),
                  ...(links.length ? [element("ul", links, { className: ["em-links"] })] : []),
                ]),
                ...content,
                element("footer", [text("Downloaded from recense.")]),
              ],
              { className: ["em-download"] },
            ),
          ]),
        ],
        { lang: "en" },
      ),
    ],
  });
}
const blockRemoved = new Set([
  "script",
  "style",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "portal",
  "link",
  "meta",
  "base",
  "form",
  "template",
  "noscript",
]);
const blockAttributes = new Set(["ping", "srcset", "srcdoc", "formaction", "action"]);
export function stripAttributes(el: Element, removed: Set<string>) {
  for (const key of Object.keys(el.properties))
    if (/^on/i.test(key) || removed.has(key.toLowerCase())) delete el.properties[key];
}
async function transformBlocks(
  parent: Root | Element,
  state: AssetState,
  options: { imageAlt?: boolean } = {},
): Promise<void> {
  const children: ElementContent[] = [];
  for (const node of parent.children) {
    if (node.type === "text") {
      children.push(node);
      continue;
    }
    if (node.type !== "element") continue;
    const visited = state.element();
    if (visited) await visited;
    if (blockRemoved.has(node.tagName.toLowerCase())) continue;
    if (node.tagName === "span" && node.properties.className?.includes("recense-media-pins")) {
      // Only a successfully inlined image still immediately precedes its layer.
      const image = children.at(-1);
      if (
        parent.type !== "element" ||
        parent.tagName !== "span" ||
        !parent.properties.className?.includes("recense-media") ||
        !parent.properties.className.includes("recense-media-sized") ||
        image?.type !== "element" ||
        image.tagName !== "img"
      )
        continue;
    }
    if (node.tagName === "span" && node.properties.className?.includes("recense-media-pin")) {
      if (parent.type !== "element" || !parent.properties.className?.includes("recense-media-pins")) continue;
      const value = node.properties.dataRecensePin;
      const percentages = typeof value === "string" && parsePinPercentages(value);
      if (!percentages) continue;
      const [left, top, width, height] = percentages;
      node.properties.style = `left:${left}%;top:${top}%;width:${width}%;height:${height}%`;
    }
    if (state.removedMedia && (node.tagName === "img" || node.tagName === "video")) {
      const date = state.removedMedia.get(String(node.properties.src));
      if (date) {
        const label = node.tagName === "video" ? "Recording" : "Image";
        children.push(
          element("span", [text(`${label} removed to free space on ${date}`)], { className: ["recense-media-note"] }),
        );
        continue;
      }
    }
    if (node.tagName === "video") {
      children.push(
        element("span", [text("Recording not included in the download.")], { className: ["recense-media-note"] }),
      );
      continue;
    }
    stripAttributes(node, blockAttributes);
    if (typeof node.properties.style === "string" && /url\s*\(|expression\s*\(/i.test(node.properties.style))
      delete node.properties.style;
    if (node.tagName === "img") {
      const pending = state.reference();
      if (pending) await pending;
      const src = String(node.properties.src ?? "");
      const hash = src.startsWith(MEDIA_URL_PREFIX) ? src.slice(MEDIA_URL_PREFIX.length) : "";
      const asset = /^[0-9a-f]{64}$/.test(hash) ? await state.get(hash) : null;
      const uri = asset && imageTypes.has(asset.mediaType) ? await state.data(asset) : null;
      if (uri === null) {
        const alt = node.properties.alt;
        if (options.imageAlt && typeof alt === "string" && alt.length) children.push(text(alt));
        continue;
      }
      node.properties.src = uri;
    }
    if (node.tagName === "a") {
      if (absoluteLink(String(node.properties.href ?? ""))) {
        node.properties.rel = rel;
        delete node.properties.target;
        delete node.properties.download;
      } else {
        node.tagName = "span";
        node.properties = { className: ["em-doc-link"] };
      }
    }
    await transformBlocks(node, state, options);
    children.push(node);
  }
  parent.children = children;
}
/** Threads of one file and the ones a page has already shown. */
type ThreadContext = { threads: FileThreads; emitted: Set<DownloadThread>; state: AssetState; hasCards?: boolean };
const stateLabels = { open: "Open", sent: "Sent", answered: "Answered", resolved: "Resolved" } as const;
const authorLabels = { user: "Reviewer", agent: "Agent", contributor: "Second opinion" } as const;
const outcomeLabels = { fixed: "Fixed", explained: "Explained", held: "Held", declined: "Declined" } as const;
function commentTime(ms: number): ElementContent {
  const iso = new Date(ms).toISOString();
  return element("time", [text(`${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`)], { dateTime: iso });
}
export function copiedReviewNote(ctx: ThreadContext): ElementContent[] {
  if (!ctx.hasCards || ctx.threads.copiedAt === undefined) return [];
  return [
    element(
      "p",
      [
        text("This review was copied from another machine on "),
        commentTime(ctx.threads.copiedAt),
        text(". Comments, Sends and approvals before then were made there."),
      ],
      { className: ["em-thread-note"] },
    ),
  ];
}
function hasCommentContent(node: Root | Element): boolean {
  return node.children.some((child) =>
    child.type === "text"
      ? child.value.trim().length > 0
      : child.type === "element" && (child.tagName === "img" || hasCommentContent(child)),
  );
}
async function commentBody(comment: DownloadComment, state: AssetState): Promise<Element> {
  const plain = () => element("p", [text(comment.body)], { className: ["em-comment-text"] });
  if (comment.html === null || !parseDocHtml(comment.html, HTML_ELEMENT_LIMIT)) return plain();
  // The same filtering as writeup blocks: no scripts, handlers, frames, styles or remote loads.
  const tree = fromHtml(comment.html, { fragment: true });
  await transformBlocks(tree, state, { imageAlt: true });
  if (!hasCommentContent(tree)) return plain();
  return element(
    "div",
    tree.children.filter((node): node is ElementContent => node.type !== "doctype"),
    { className: ["em-comment-body"] },
  );
}
const omittedThread = () =>
  element("p", [text("A comment thread was left out here because it passed the size limit for comments.")], {
    className: ["em-thread-omitted"],
  });
async function threadCard(thread: DownloadThread, state: AssetState, showWhere: boolean): Promise<Element> {
  await state.pause?.();
  const excerpt = thread.quote ?? thread.lines?.join("\n") ?? "";
  const bound = utf8Length(excerpt);
  if (bound > state.commentLeft()) {
    state.takeComment(bound);
    return omittedThread();
  }
  const items: ElementContent[] = [];
  const list = element("div", [], { className: ["em-comments"], role: "list" });
  const card = element(
    "aside",
    [
      element(
        "p",
        [
          ...(showWhere
            ? [element("span", [text(thread.where)], { className: ["em-thread-where"] }), text(" · ")]
            : []),
          element("span", [text(stateLabels[thread.state])], { className: ["em-thread-state"] }),
        ],
        { className: ["em-thread-head"] },
      ),
      ...(thread.note ? [element("p", [text(thread.note)], { className: ["em-thread-note"] })] : []),
      ...(thread.quote !== undefined
        ? [element("blockquote", [element("p", [text(excerpt)])], { className: ["em-thread-quote"] })]
        : thread.lines
          ? [element("pre", [element("code", [text(excerpt)])], { className: ["em-thread-lines"] })]
          : []),
      list,
    ],
    { className: ["em-thread"], dataState: thread.state },
  );
  let bytes = utf8Length(serialize({ type: "root", children: [card] }).slice(1));
  if (bytes <= state.commentLeft()) {
    for (const comment of thread.comments) {
      if (items.length) await state.pause?.();
      const item = element(
        "div",
        [
          element(
            "p",
            [
              element("strong", [text(authorLabels[comment.author])]),
              ...(comment.contributor ? [text(` · ${comment.contributor.name} (${comment.contributor.label})`)] : []),
              ...(comment.outcome ? [text(` · ${outcomeLabels[comment.outcome]}`)] : []),
              text(" · "),
              commentTime(comment.createdAt),
            ],
            { className: ["em-comment-head"] },
          ),
          ...(comment.choiceLine ? [element("p", [text(`Answer: ${comment.choiceLine}`)])] : []),
          ...(comment.pickLabels
            ? [
                element("p", [
                  text(`${recommendationLabel(comment.questionChanged)}: ${comment.pickLabels.join(", ")}`),
                ]),
              ]
            : []),
          await commentBody(comment, state),
        ],
        { className: ["em-comment"], role: "listitem", dataAuthor: comment.author },
      );
      bytes += utf8Length(serialize({ type: "root", children: [item] }).slice(1));
      if (bytes > state.commentLeft()) break;
      items.push(item);
    }
  }
  if (state.takeComment(bytes)) {
    list.children = items;
    return card;
  }
  return omittedThread();
}
/** Cards for threads this page has not shown yet; marks them shown. */
export async function threadCards(list: DownloadThread[] | undefined, ctx: ThreadContext, showWhere = false) {
  const cards: ElementContent[] = [];
  for (const thread of list ?? []) {
    if (ctx.emitted.has(thread)) continue;
    ctx.emitted.add(thread);
    const card = await threadCard(thread, ctx.state, showWhere);
    if (card.tagName === "aside") ctx.hasCards = true;
    cards.push(card);
  }
  return cards;
}
export async function threadSection(
  heading: string,
  list: DownloadThread[],
  ctx: ThreadContext,
  showWhere = false,
): Promise<ElementContent[]> {
  const cards = await threadCards(list, ctx, showWhere);
  return cards.length
    ? [element("section", [element("h2", [text(heading)]), ...cards], { className: ["em-threads"] })]
    : [];
}
/** Whole-review threads first, the page content, then every thread that found no place on the page. */
export async function withThreads(
  threads: FileThreads | undefined,
  state: AssetState,
  build: (ctx?: ThreadContext) => Promise<ElementContent[]>,
): Promise<ElementContent[]> {
  const parts = await threadParts(threads, state, build);
  return [...parts.top, ...parts.content, ...parts.tail];
}
async function threadParts(
  threads: FileThreads | undefined,
  state: AssetState,
  build: (ctx?: ThreadContext) => Promise<ElementContent[]>,
): Promise<{ top: ElementContent[]; content: ElementContent[]; tail: ElementContent[] }> {
  if (!threads) return { top: [], content: await build(), tail: [] };
  const ctx: ThreadContext = { threads, emitted: new Set(), state };
  const top = await threadSection("Comments on the whole review", threads.top, ctx);
  const content = await build(ctx);
  const tail = await threadSection("Comments on hidden text", threads.hidden, ctx, true);
  const other = fileThreads(threads).filter((thread) => !ctx.emitted.has(thread));
  tail.push(...(await threadSection("Other comments", other, ctx, true)));
  top.unshift(...copiedReviewNote(ctx));
  return { top, content, tail };
}
export function fileThreads(threads: FileThreads): DownloadThread[] {
  return [
    ...threads.hidden,
    ...threads.end,
    ...[...threads.blocks.values(), ...threads.topics.values(), ...threads.lines.values()].flat(),
    ...[...threads.diff.values()].flatMap((file) => [
      ...file.whole,
      ...[...file.old.values(), ...file.new.values()].flat(),
    ]),
  ].sort((a, b) => threadOrder(a) - threadOrder(b));
}
export async function blocksContent(
  blocks: RenderedBlock[],
  state: AssetState,
  ctx?: ThreadContext,
): Promise<ElementContent[]> {
  const children: ElementContent[] = [];
  for (const block of blocks) {
    if (block.kind === "diagram" || block.kind === "chart") {
      children.push(
        element(
          "figure",
          [
            element("figcaption", [text(block.kind === "chart" ? "Chart" : "Mermaid diagram")]),
            element("pre", [element("code", [text(block.source ?? block.text)])]),
          ],
          { className: ["em-diagram"] },
        ),
      );
    } else {
      if (!parseDocHtml(block.html, HTML_ELEMENT_LIMIT)) {
        state.tooLarge = true;
        continue;
      }
      const tree = fromHtml(block.html, { fragment: true });
      await transformBlocks(tree, state);
      children.push(...tree.children.filter((node): node is ElementContent => node.type !== "doctype"));
    }
    if (ctx) children.push(...(await threadCards(ctx.threads.blocks.get(block.id), ctx)));
  }
  return children;
}

export type { ThreadContext };
export { style };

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
