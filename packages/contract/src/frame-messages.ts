import { z } from "zod";
import { DocHeading, FrameRect, HtmlDocPosition } from "./doc.ts";
import { IssueRef, issueRefsOf, RepoUrl } from "./links.ts";
import { FilePath } from "./review.ts";
import { PassageFingerprint } from "./review-link.ts";
import {
  CODE_SIZES,
  DIAGRAM_COUNT_MAX,
  DIAGRAM_DIMENSION_MAX,
  DIAGRAM_REQUEST_MAX,
  DIAGRAM_SOURCE_MAX,
  DIAGRAM_SVG_MAX,
  DIAGRAM_TOTAL_MAX,
  FRAME_FRAGMENT_CHARS,
  FRAME_GALLERY_CHARS,
  FRAME_LIMITS,
  FRAME_TO_PARENT as fromFrame,
  ISSUE_REFS,
  isCleanDocTitle,
  isDiagramSvg,
  isFrameHint,
  isFrameRecord,
  isFrameShortcut,
  isFrameThemeRecord,
  isPdfPath,
  isPdfPreviewPng,
  PDF_EMBED_REQUEST_MAX,
  PDF_PAGE_LIMIT,
  PROSE_SIZES,
  READING_WIDTHS,
  PARENT_TO_FRAME as toFrame,
} from "./rules.ts";
import { HtmlSpanTarget } from "./target.ts";
import { ThemeBase, ThemeColor, ThemeScaleStep } from "./themes.ts";
import { ChangeLevel, HtmlDocChanges } from "./views.ts";

export const HtmlPosition = HtmlDocPosition;
export type HtmlPosition = z.infer<typeof HtmlPosition>;
export const ReadingWidth = z.enum(READING_WIDTHS);
export type ReadingWidth = z.infer<typeof ReadingWidth>;
export const ProseSize = z.literal(PROSE_SIZES);
export const CodePx = z.literal(CODE_SIZES);

const threadId = z.uuid();
const span = HtmlSpanTarget.pick({ quote: true, prefix: true, suffix: true }).strict();
const request = z.int().positive().max(DIAGRAM_REQUEST_MAX);
const dimension = z.int().positive().max(DIAGRAM_DIMENSION_MAX);
const wellFormed = (text: string) => text.isWellFormed();
const diagramResult = z.strictObject({
  svg: z.string().min(1).max(DIAGRAM_SVG_MAX).refine(isDiagramSvg),
  width: dimension,
  height: dimension,
});
const diagramFailure = z.strictObject({ svg: z.null() });
export const DiagramReply = z.union([
  diagramResult.extend({ type: z.literal("svg") }),
  diagramFailure.extend({ type: z.literal("svg") }),
]);
export type DiagramReply = z.infer<typeof DiagramReply>;
const diagrams = z
  .strictObject({
    type: z.literal(fromFrame.diagrams),
    request,
    diagrams: z
      .array(
        z.strictObject({
          source: z.string().min(1).max(DIAGRAM_SOURCE_MAX).refine(wellFormed),
          mode: ThemeBase,
          width: dimension,
        }),
      )
      .min(1)
      .max(DIAGRAM_COUNT_MAX),
  })
  .refine(({ diagrams }) => diagrams.reduce((total, diagram) => total + diagram.source.length, 0) <= DIAGRAM_TOTAL_MAX);
export type DiagramJob = z.infer<typeof diagrams>;
const diagramAddress = {
  type: z.literal(toFrame.diagram),
  request,
  index: z
    .int()
    .min(0)
    .max(DIAGRAM_COUNT_MAX - 1),
};
const pdfRequest = z.int().positive().max(PDF_EMBED_REQUEST_MAX);
const pdfEmbeds = z.strictObject({
  type: z.literal(fromFrame.pdfEmbeds),
  request: pdfRequest,
  paths: z
    .array(FilePath)
    .min(1)
    .max(FRAME_LIMITS.resourcesPerRevision)
    .refine((paths) => new Set(paths).size === paths.length),
});
const pdfEmbed = z.strictObject({
  type: z.literal(toFrame.pdfEmbed),
  request: pdfRequest,
  path: FilePath.refine(isPdfPath),
  title: z.string().refine(isCleanDocTitle).nullable(),
  pages: z.int().positive().max(PDF_PAGE_LIMIT).nullable(),
  state: z.enum(["drawing", "failed"]),
});
const image = z.strictObject({
  path: z.string().max(FRAME_LIMITS.pathChars).refine(wellFormed),
  caption: z.string().max(FRAME_LIMITS.quoteChars).refine(wellFormed),
});
const gallery = z
  .strictObject({
    type: z.literal(fromFrame.image),
    images: z.array(image).min(1).max(FRAME_LIMITS.filesPerRevision),
    index: z
      .int()
      .min(0)
      .max(FRAME_LIMITS.filesPerRevision - 1),
  })
  .refine(({ images, index }) => index < images.length)
  .refine(
    ({ images }) =>
      images.reduce((total, image) => total + image.path.length + image.caption.length, 0) <= FRAME_GALLERY_CHARS,
  );

const commentKey = z
  .strictObject({
    key: z.string(),
    mod: z.boolean(),
    altKey: z.boolean(),
    shiftKey: z.boolean().nullable(),
  })
  .refine(({ key, mod, altKey, shiftKey }) => isFrameShortcut(key, mod, altKey, shiftKey));
export type FrameCommentKey = z.infer<typeof commentKey>;
export const FrameToParent = z.discriminatedUnion("type", [
  span.extend({ type: z.literal(fromFrame.anchor) }),
  span.extend({ type: z.literal(fromFrame.pick) }),
  z.strictObject({ type: z.literal(fromFrame.ambiguous) }),
  z.strictObject({ type: z.literal(fromFrame.unpick) }),
  z.strictObject({ type: z.literal(fromFrame.comment) }),
  z.strictObject({ type: z.literal(fromFrame.threadClick), threadId: threadId.nullable() }),
  z.strictObject({ type: z.literal(fromFrame.threadRect), threadId, rect: FrameRect.nullable() }),
  z.strictObject({ type: z.literal(fromFrame.ready) }),
  z.strictObject({ type: z.literal(fromFrame.jumped), found: z.boolean() }),
  z.strictObject({ type: z.literal(fromFrame.deselect) }),
  z.strictObject({ type: z.literal(fromFrame.issue), number: z.int().positive().max(ISSUE_REFS.maxNumber) }),
  HtmlPosition.safeExtend({ type: z.literal(fromFrame.position) }),
  gallery,
  diagrams,
  pdfEmbeds,
  z.strictObject({
    type: z.literal(fromFrame.navigate),
    path: FilePath,
    fragment: z.string().max(FRAME_FRAGMENT_CHARS).refine(wellFormed),
  }),
]);
export type FrameToParent = z.infer<typeof FrameToParent>;
export type DocNavigation = Extract<FrameToParent, { type: typeof fromFrame.navigate }>;

// Check the raw map before z.record parses its values and strips __proto__.
const themeRecord = z.custom<Record<string, unknown>>(isFrameThemeRecord);
const layout = z.strictObject({ type: z.literal(toFrame.layout), wide: z.boolean() });
const asked = z.strictObject({ on: z.int().positive(), resolved: z.boolean() });
const highlightAnchor = span.extend({
  threadId,
  asked: z.preprocess((value: z.input<typeof asked>) => (isFrameRecord(value) ? value : null), asked).exactOptional(),
});
const mark = HtmlDocChanges.shape.marks.element.strict();
const frameMark = z.preprocess((value: z.input<typeof mark>) => (isFrameRecord(value) ? value : null), mark);
const frameIssue = z.preprocess((value: IssueRef) => (isFrameRecord(value) ? value : null), IssueRef.strict());
export const ParentToFrame = z.union([
  z.strictObject({ type: z.literal(toFrame.highlight), anchors: z.array(highlightAnchor) }),
  PassageFingerprint.extend({ type: z.literal(toFrame.jump) }),
  z.strictObject({ type: z.literal(toFrame.jumpClear) }),
  z.strictObject({ type: z.literal(toFrame.clearSelection) }),
  z.strictObject({
    type: z.literal(toFrame.commenting),
    enabled: z.boolean(),
    key: commentKey.nullable(),
    hint: z.string().refine(isFrameHint).exactOptional(),
  }),
  z.strictObject({
    type: z.literal(toFrame.repo),
    url: RepoUrl,
    issues: issueRefsOf(frameIssue).exactOptional(),
  }),
  HtmlDocChanges.safeExtend({
    type: z.literal(toFrame.changed),
    level: ChangeLevel.exactOptional(),
    marks: z.array(frameMark).max(FRAME_LIMITS.htmlPartsPerDoc),
  }).strict(),
  diagramResult.extend(diagramAddress).refine(({ svg }) => svg.length <= DIAGRAM_SVG_MAX),
  diagramFailure.extend(diagramAddress),
  pdfEmbed,
  pdfEmbed.extend({ state: z.literal("drawn"), png: z.custom<ArrayBuffer>(isPdfPreviewPng) }),
  layout,
  layout.extend({ width: ReadingWidth, prose: ProseSize, code: CodePx }),
  z.strictObject({
    type: z.literal(toFrame.theme),
    mode: ThemeBase,
    scales: themeRecord.pipe(z.record(z.string(), ThemeColor)),
    tokens: themeRecord.pipe(z.record(z.string(), z.union([ThemeColor, ThemeScaleStep]))),
  }),
  z.strictObject({ type: z.literal(toFrame.showThread), threadId: threadId.nullable(), reveal: z.boolean() }),
  z.strictObject({ type: z.literal(toFrame.scroll), threadId }),
  z.strictObject({
    type: z.literal(toFrame.goto),
    heading: HtmlPosition.shape.heading.unwrap(),
    label: DocHeading.shape.text,
    fraction: HtmlPosition.shape.fraction.optional(),
  }),
  z.strictObject({ type: z.literal(toFrame.docs), paths: z.array(FilePath) }),
]);
export type ParentToFrame = z.infer<typeof ParentToFrame>;
