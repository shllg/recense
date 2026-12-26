import { cleanDocTitle } from "./clean-doc-title.ts";
import { FRAME_LIMITS } from "./frame-limits.ts";

export const FRAME_TO_PARENT = {
  ready: "recense:ready",
  anchor: "recense:anchor",
  ambiguous: "recense:ambiguous",
  pick: "recense:pick",
  unpick: "recense:unpick",
  comment: "recense:comment",
  deselect: "recense:deselect",
  navigate: "recense:navigate",
  issue: "recense:issue",
  position: "recense:position",
  jumped: "recense:jumped",
  image: "recense:image",
  diagrams: "recense:diagrams",
  pdfEmbeds: "recense:pdf-embeds",
  threadClick: "recense:thread-click",
  threadRect: "recense:thread-rect",
} as const;

export const PARENT_TO_FRAME = {
  layout: "recense:layout",
  theme: "recense:theme",
  repo: "recense:repo",
  docs: "recense:docs",
  highlight: "recense:highlight",
  scroll: "recense:scroll",
  jump: "recense:jump",
  jumpClear: "recense:jump-clear",
  goto: "recense:goto",
  changed: "recense:changed",
  diagram: "recense:diagram",
  pdfEmbed: "recense:pdf-embed",
  commenting: "recense:commenting",
  clearSelection: "recense:clear-selection",
  showThread: "recense:show-thread",
} as const;

export const FRAME_MESSAGE_TYPES = {
  toParent: /* @__PURE__ */ Object.values(FRAME_TO_PARENT),
  toFrame: /* @__PURE__ */ Object.values(PARENT_TO_FRAME),
};

export const FRAME_FIELDS = {
  layout: ["type", "wide"],
  layoutPreferences: ["type", "wide", "width", "prose", "code"],
  theme: ["type", "mode", "scales", "tokens"],
  repo: { required: ["type", "url"], optional: "issues", allowUndefined: false },
  issueRef: ["number", "title", "state"],
  docs: ["type", "paths"],
  highlight: ["type", "anchors"],
  anchor: { required: ["threadId", "quote", "prefix", "suffix"], optional: "asked", allowUndefined: false },
  asked: ["on", "resolved"],
  scroll: ["type", "threadId"],
  jump: ["type", "prefixLength", "quoteLength", "suffixLength", "hash", "tag"],
  jumpClear: ["type"],
  goto: { required: ["type", "heading", "label"], optional: "fraction", allowUndefined: true },
  changed: { required: ["type", "parts", "marks"], optional: "level", allowUndefined: false },
  mark: ["index", "revision"],
  diagram: ["type", "request", "index", "svg", "width", "height"],
  diagramFailure: ["type", "request", "index", "svg"],
  pdfEmbed: ["type", "request", "path", "title", "pages", "state"],
  pdfDrawn: ["type", "request", "path", "title", "pages", "state", "png"],
  commenting: { required: ["type", "enabled", "key"], optional: "hint", allowUndefined: false },
  commentKey: ["key", "mod", "altKey", "shiftKey"],
  clearSelection: ["type"],
  showThread: ["type", "threadId", "reveal"],
} as const;

export const READING_WIDTHS = ["comfortable", "wide", "narrow"] as const;
export const PROSE_SIZES = [15, 16, 17, 18] as const;
export const CODE_SIZES = [12, 13, 14, 15] as const;
export const FRAME_THEME_MODES = ["dark", "light"] as const;
export const FRAME_CHANGE_LEVELS = ["full", "quiet", "off"] as const;
export const FRAME_HASH = /^[0-9a-f]{16}$/;
export const FRAME_TAG = /^[0-9a-f]{32}$/;
export const FRAME_FRAGMENT_CHARS = 1024;
export const FRAME_GALLERY_CHARS = 1_000_000;
export const FRAME_THEME_KEY_CHARS = 40;
export const FRAME_THEME_ENTRIES = 256;
export const FRAME_THEME_KEY = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const FRAME_UUID =
  /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/;

// A structured-cloned record can also come from a different realm.
export function isFrameRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === null || Object.getPrototypeOf(prototype) === null;
}

export function isFrameThemeRecord(value: unknown): value is Record<string, unknown> {
  if (!isFrameRecord(value)) return false;
  const keys = Reflect.ownKeys(value);
  return (
    keys.length <= FRAME_THEME_ENTRIES &&
    keys.every((key) => typeof key === "string" && key.length <= FRAME_THEME_KEY_CHARS && FRAME_THEME_KEY.test(key))
  );
}

export function isFrameShortcut(key: string, mod: boolean, altKey: boolean, shiftKey: boolean | null) {
  return (
    /^[!-~]$/.test(key) && key === key.toLowerCase() && (shiftKey !== null || (!/[a-z]/.test(key) && !mod && !altKey))
  );
}

export function isFrameHint(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= FRAME_LIMITS.commentHintChars &&
    !/\p{Cc}/u.test(value)
  );
}

export function isDiagramSvg(text: string) {
  return text.startsWith("<svg") && text.isWellFormed();
}

export const PDF_EMBED_REQUEST_MAX = 2_147_483_647;
export const PDF_PAGE_LIMIT = 100000;
export const PDF_THUMB_LIMITS = {
  minWidth: 32,
  maxWidth: 256,
  maxSide: 1024,
  pngBytes: 1024 * 1024,
} as const;
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
export function isPdfPreviewPng(value: unknown): value is ArrayBuffer {
  if (
    !(value instanceof ArrayBuffer) ||
    value.byteLength < PNG_SIGNATURE.length ||
    value.byteLength > PDF_THUMB_LIMITS.pngBytes
  )
    return false;
  const bytes = new Uint8Array(value);
  return PNG_SIGNATURE.every((byte, i) => bytes[i] === byte);
}
export function isCleanDocTitle(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= FRAME_LIMITS.titleChars &&
    cleanDocTitle(value) === value
  );
}
