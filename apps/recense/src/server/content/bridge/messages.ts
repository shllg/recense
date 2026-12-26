import type { ParentToFrame } from "@recense/contract";
import {
  CODE_SIZES,
  DIAGRAM_COUNT_MAX,
  DIAGRAM_DIMENSION_MAX,
  DIAGRAM_REQUEST_MAX,
  DIAGRAM_SVG_MAX,
  FRAME_CHANGE_LEVELS,
  FRAME_HASH,
  FRAME_LIMITS,
  FRAME_TAG,
  FRAME_THEME_MODES,
  FRAME_UUID,
  FRAME_FIELDS as fields,
  ISSUE_REFS,
  ISSUE_STATES,
  isCleanDocTitle,
  isDiagramSvg,
  isFilePath,
  isFrameHint,
  isFrameRecord,
  isFrameShortcut,
  isFrameThemeRecord,
  isPdfPath,
  isPdfPreviewPng,
  isPlainIssueTitle,
  isRepoUrl,
  isThemeColor,
  PDF_EMBED_REQUEST_MAX,
  PDF_PAGE_LIMIT,
  PROSE_SIZES,
  READING_WIDTHS,
  THEME_SCALE_STEPS,
  PARENT_TO_FRAME as toFrame,
  withinCharacterLimit,
} from "@recense/contract/rules";

type Data = Record<string, unknown>;
export type ParentMessage<T extends ParentToFrame["type"]> = Extract<ParentToFrame, { type: T }>;

function exact(
  data: Data,
  fields: readonly string[] | { required: readonly string[]; optional: string; allowUndefined: boolean },
) {
  const required = "required" in fields ? fields.required : fields;
  let count = required.length;
  if ("optional" in fields && Object.hasOwn(data, fields.optional)) {
    if (!fields.allowUndefined && data[fields.optional] === undefined) return false;
    count++;
  }
  return Reflect.ownKeys(data).length === count && required.every((key) => Object.hasOwn(data, key));
}

function integer(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
}
function string(value: unknown, min: number, max: number): value is string {
  return typeof value === "string" && value.length >= min && value.length <= max;
}
function characters(value: unknown, max: number): value is string {
  return typeof value === "string" && withinCharacterLimit(value, max);
}
function oneOf(values: readonly unknown[], value: unknown) {
  return values.includes(value);
}
function uuid(value: unknown) {
  return typeof value === "string" && FRAME_UUID.test(value);
}
function array(value: unknown, check: (entry: unknown) => boolean) {
  if (!Array.isArray(value)) return false;
  for (const entry of value) if (!check(entry)) return false;
  return true;
}
function anchor(value: unknown) {
  return (
    isFrameRecord(value) &&
    exact(value, fields.anchor) &&
    uuid(value.threadId) &&
    (value.asked === undefined ||
      (isFrameRecord(value.asked) &&
        exact(value.asked, fields.asked) &&
        integer(value.asked.on, 1, Number.MAX_SAFE_INTEGER) &&
        typeof value.asked.resolved === "boolean")) &&
    characters(value.quote, FRAME_LIMITS.quoteChars) &&
    value.quote !== "" &&
    characters(value.prefix, FRAME_LIMITS.prefixSuffixChars) &&
    characters(value.suffix, FRAME_LIMITS.prefixSuffixChars)
  );
}
function commentKey(value: unknown) {
  return (
    isFrameRecord(value) &&
    exact(value, fields.commentKey) &&
    typeof value.key === "string" &&
    typeof value.mod === "boolean" &&
    typeof value.altKey === "boolean" &&
    (typeof value.shiftKey === "boolean" || value.shiftKey === null) &&
    isFrameShortcut(value.key, value.mod, value.altKey, value.shiftKey)
  );
}
function validIssues(value: unknown) {
  if (!Array.isArray(value) || value.length > ISSUE_REFS.perRevision) return false;
  const seen = new Set<number>();
  for (const entry of value) {
    if (
      !isFrameRecord(entry) ||
      !exact(entry, fields.issueRef) ||
      !integer(entry.number, 1, ISSUE_REFS.maxNumber) ||
      seen.has(entry.number) ||
      !characters(entry.title, ISSUE_REFS.titleChars) ||
      !isPlainIssueTitle(entry.title) ||
      !oneOf(ISSUE_STATES, entry.state)
    )
      return false;
    seen.add(entry.number);
  }
  return true;
}
function changed(data: Data) {
  if (
    !exact(data, fields.changed) ||
    (data.level !== undefined && !oneOf(FRAME_CHANGE_LEVELS, data.level)) ||
    !integer(data.parts, 0, FRAME_LIMITS.htmlPartsPerDoc) ||
    !Array.isArray(data.marks) ||
    data.marks.length > data.parts
  )
    return false;
  let previous = -1;
  for (const mark of data.marks) {
    if (
      !isFrameRecord(mark) ||
      !exact(mark, fields.mark) ||
      !integer(mark.index, previous + 1, data.parts - 1) ||
      !integer(mark.revision, 1, Number.MAX_SAFE_INTEGER)
    )
      return false;
    previous = mark.index;
  }
  return true;
}
function diagram(data: Data) {
  if (!integer(data.request, 1, DIAGRAM_REQUEST_MAX) || !integer(data.index, 0, DIAGRAM_COUNT_MAX - 1)) return false;
  if (data.svg === null) return exact(data, fields.diagramFailure);
  return (
    exact(data, fields.diagram) &&
    string(data.svg, 1, DIAGRAM_SVG_MAX) &&
    isDiagramSvg(data.svg) &&
    integer(data.width, 1, DIAGRAM_DIMENSION_MAX) &&
    integer(data.height, 1, DIAGRAM_DIMENSION_MAX)
  );
}
function pdfEmbed(data: Data) {
  return (
    integer(data.request, 1, PDF_EMBED_REQUEST_MAX) &&
    isFilePath(data.path) &&
    isPdfPath(data.path) &&
    (data.title === null || isCleanDocTitle(data.title)) &&
    (data.pages === null || integer(data.pages, 1, PDF_PAGE_LIMIT)) &&
    (data.state === "drawn"
      ? exact(data, fields.pdfDrawn) && isPdfPreviewPng(data.png)
      : (data.state === "drawing" || data.state === "failed") && exact(data, fields.pdfEmbed))
  );
}
const checks = {
  [toFrame.layout]: (data) =>
    typeof data.wide === "boolean" &&
    (exact(data, fields.layout) ||
      (exact(data, fields.layoutPreferences) &&
        oneOf(READING_WIDTHS, data.width) &&
        oneOf(PROSE_SIZES, data.prose) &&
        oneOf(CODE_SIZES, data.code))),
  [toFrame.theme]: (data) =>
    exact(data, fields.theme) &&
    oneOf(FRAME_THEME_MODES, data.mode) &&
    isFrameThemeRecord(data.scales) &&
    Object.values(data.scales).every(isThemeColor) &&
    isFrameThemeRecord(data.tokens) &&
    Object.values(data.tokens).every((value) => isThemeColor(value) || oneOf(THEME_SCALE_STEPS, value)),
  [toFrame.repo]: (data, Url) =>
    exact(data, fields.repo) &&
    typeof data.url === "string" &&
    isRepoUrl(data.url, Url) &&
    (data.issues === undefined || validIssues(data.issues)),
  [toFrame.docs]: (data) => exact(data, fields.docs) && array(data.paths, isFilePath),
  [toFrame.highlight]: (data) => exact(data, fields.highlight) && array(data.anchors, anchor),
  [toFrame.scroll]: (data) => exact(data, fields.scroll) && uuid(data.threadId),
  [toFrame.jump]: (data) =>
    exact(data, fields.jump) &&
    integer(data.prefixLength, 0, FRAME_LIMITS.prefixSuffixChars) &&
    integer(data.suffixLength, 0, FRAME_LIMITS.prefixSuffixChars) &&
    integer(data.quoteLength, 1, FRAME_LIMITS.quoteChars) &&
    typeof data.hash === "string" &&
    FRAME_HASH.test(data.hash) &&
    typeof data.tag === "string" &&
    FRAME_TAG.test(data.tag),
  [toFrame.jumpClear]: (data) => exact(data, fields.jumpClear),
  [toFrame.clearSelection]: (data) => exact(data, fields.clearSelection),
  [toFrame.goto]: (data) =>
    exact(data, fields.goto) &&
    integer(data.heading, 0, FRAME_LIMITS.headingsPerDoc - 1) &&
    characters(data.label, FRAME_LIMITS.headingTextChars) &&
    (data.fraction === undefined || (typeof data.fraction === "number" && data.fraction >= 0 && data.fraction <= 1)),
  [toFrame.changed]: changed,
  [toFrame.diagram]: diagram,
  [toFrame.pdfEmbed]: pdfEmbed,
  [toFrame.commenting]: (data) =>
    exact(data, fields.commenting) &&
    typeof data.enabled === "boolean" &&
    (data.key === null || commentKey(data.key)) &&
    (data.hint === undefined || isFrameHint(data.hint)),
  [toFrame.showThread]: (data) =>
    exact(data, fields.showThread) &&
    (data.threadId === null || uuid(data.threadId)) &&
    typeof data.reveal === "boolean",
} satisfies Record<ParentToFrame["type"], (data: Data, Url: typeof URL) => boolean>;

export function parentMessage(data: unknown, Url = URL): ParentToFrame | null {
  if (!isFrameRecord(data) || typeof data.type !== "string" || !Object.hasOwn(checks, data.type)) return null;
  return checks[data.type as keyof typeof checks](data, Url) ? (data as ParentToFrame) : null;
}
