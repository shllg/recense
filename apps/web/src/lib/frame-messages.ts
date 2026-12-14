import {
  ChangeLevel,
  DocHeading,
  FilePath,
  FileView,
  FrameRect,
  HtmlDocChanges,
  HtmlDocPosition,
  HtmlSpanTarget,
  LIMITS,
  PassageFingerprint,
  RepoUrl,
  ThemeBase,
  ThemeValid,
  ThreadView,
} from "@recense/contract";
import {
  DIAGRAM_COUNT_MAX,
  DIAGRAM_DIMENSION_MAX,
  DIAGRAM_REQUEST_MAX,
  DIAGRAM_SOURCE_MAX,
  DIAGRAM_SVG_MAX,
  DIAGRAM_TOTAL_MAX,
  FRAME_LIMITS,
  ISSUE_REFS,
} from "@recense/contract/rules";
import { codePxSchema, proseSizeSchema, readingWidthSchema } from "./layout-store.ts";

export const HtmlPosition = HtmlDocPosition;
export type HtmlPosition = typeof HtmlPosition._output;

// Reuse the contract's Zod schemas and limits without a second web dependency on Zod.
const span = HtmlSpanTarget.pick({ quote: true, prefix: true, suffix: true }).strict();
const empty = HtmlSpanTarget.pick({}).strict();
const literal = <T extends string>(value: T) =>
  HtmlSpanTarget.shape.quote.refine((text) => text === value).transform(() => value);
const threadId = ThreadView.shape.id;

export {
  DIAGRAM_COUNT_MAX,
  DIAGRAM_DIMENSION_MAX,
  DIAGRAM_REQUEST_MAX,
  DIAGRAM_SOURCE_MAX,
  DIAGRAM_SVG_MAX,
  DIAGRAM_TOTAL_MAX,
} from "@recense/contract/rules";

const request = ThreadView.shape.createdOn.max(DIAGRAM_REQUEST_MAX);
const dimension = ThreadView.shape.createdOn.max(DIAGRAM_DIMENSION_MAX);
const svg = FileView.shape.mediaType
  .min(1)
  .max(DIAGRAM_SVG_MAX)
  .refine((text) => text.isWellFormed() && text.startsWith("<svg"));
const diagramResult = empty.extend({ svg, width: dimension, height: dimension });
const diagramFailure = empty.extend({
  svg: FileView.shape.mediaType
    .nullable()
    .refine((value) => value === null)
    .transform(() => null),
});
export const DiagramReply = diagramResult
  .extend({ type: literal("svg") })
  .or(diagramFailure.extend({ type: literal("svg") }));
export type DiagramReply = typeof DiagramReply._output;
const diagrams = empty
  .extend({
    type: literal("recense:diagrams"),
    request,
    diagrams: empty
      .extend({
        source: FileView.shape.mediaType
          .min(1)
          .max(DIAGRAM_SOURCE_MAX)
          .refine((text) => text.isWellFormed()),
        mode: ThemeBase,
        width: dimension,
      })
      .array()
      .min(1)
      .max(DIAGRAM_COUNT_MAX),
  })
  .refine(({ diagrams }) => diagrams.reduce((total, diagram) => total + diagram.source.length, 0) <= DIAGRAM_TOTAL_MAX);
export type DiagramJob = typeof diagrams._output;
const diagramAddress = {
  type: literal("recense:diagram"),
  request,
  index: FileView.shape.order.max(DIAGRAM_COUNT_MAX - 1),
};
const image = empty.extend({
  path: FileView.shape.mediaType.max(LIMITS.pathChars).refine((path) => path.isWellFormed()),
  caption: FileView.shape.mediaType.max(LIMITS.quoteChars).refine((caption) => caption.isWellFormed()),
});
const gallery = empty
  .extend({
    type: literal("recense:image"),
    images: image.array().min(1).max(LIMITS.filesPerRevision),
    index: FileView.shape.order,
  })
  .refine(({ images, index }) => index < images.length)
  .refine(
    ({ images }) => images.reduce((total, image) => total + image.path.length + image.caption.length, 0) <= 1_000_000,
  );
const modifier = FileView.shape.hasOld;
const commentKey = empty
  .extend({
    key: FileView.shape.mediaType
      .length(1)
      .regex(/^[!-~]$/)
      .refine((key) => key === key.toLowerCase()),
    mod: modifier,
    altKey: modifier,
    shiftKey: modifier.nullable(),
  })
  .refine((key) => key.shiftKey !== null || (!/[a-z]/.test(key.key) && !key.mod && !key.altKey));
export type FrameCommentKey = typeof commentKey._output;

export const FrameToParent = span
  .extend({ type: literal("recense:anchor") })
  .or(span.extend({ type: literal("recense:pick") }))
  .or(empty.extend({ type: literal("recense:ambiguous") }))
  .or(empty.extend({ type: literal("recense:unpick") }))
  .or(empty.extend({ type: literal("recense:comment") }))
  .or(empty.extend({ type: literal("recense:thread-click"), threadId: threadId.nullable() }))
  .or(empty.extend({ type: literal("recense:thread-rect"), threadId, rect: FrameRect.nullable() }))
  .or(empty.extend({ type: literal("recense:ready") }))
  .or(empty.extend({ type: literal("recense:jumped"), found: modifier }))
  .or(empty.extend({ type: literal("recense:deselect") }))
  .or(empty.extend({ type: literal("recense:issue"), number: ThreadView.shape.createdOn.max(ISSUE_REFS.maxNumber) }))
  .or(HtmlPosition.safeExtend({ type: literal("recense:position") }))
  .or(gallery)
  .or(diagrams)
  .or(
    empty.extend({
      type: literal("recense:navigate"),
      path: FilePath,
      fragment: FileView.shape.mediaType.max(1024).refine((fragment) => fragment.isWellFormed()),
    }),
  );
export type DocNavigation = Extract<typeof FrameToParent._output, { type: "recense:navigate" }>;
export const ParentToFrame = empty
  .extend({ type: literal("recense:highlight"), anchors: span.extend({ threadId }).array() })
  .or(PassageFingerprint.extend({ type: literal("recense:jump") }))
  .or(empty.extend({ type: literal("recense:jump-clear") }))
  .or(empty.extend({ type: literal("recense:clear-selection") }))
  .or(
    empty.extend({
      type: literal("recense:commenting"),
      enabled: modifier,
      key: commentKey.nullable(),
      hint: FileView.shape.mediaType
        .refine((hint) => hint.length >= 1 && hint.length <= FRAME_LIMITS.commentHintChars)
        .regex(/^[^\p{Cc}]+$/u),
    }),
  )
  .or(empty.extend({ type: literal("recense:repo"), url: RepoUrl }))
  .or(HtmlDocChanges.safeExtend({ type: literal("recense:changed"), level: ChangeLevel.optional() }).strict())
  .or(diagramResult.extend(diagramAddress))
  .or(diagramFailure.extend(diagramAddress))
  .or(empty.extend({ type: literal("recense:layout"), wide: FileView.shape.hasOld }))
  .or(
    empty.extend({
      type: literal("recense:layout"),
      wide: FileView.shape.hasOld,
      width: readingWidthSchema,
      prose: proseSizeSchema,
      code: codePxSchema,
    }),
  )
  .or(
    empty.extend({
      type: literal("recense:theme"),
      mode: ThemeBase,
      scales: ThemeValid.shape.scales,
      tokens: ThemeValid.shape.tokens,
    }),
  )
  .or(empty.extend({ type: literal("recense:show-thread"), threadId: threadId.nullable(), reveal: modifier }))
  .or(empty.extend({ type: literal("recense:scroll"), threadId }))
  .or(
    empty.extend({
      type: literal("recense:goto"),
      heading: HtmlPosition.shape.heading.unwrap(),
      label: DocHeading.shape.text,
      fraction: HtmlPosition.shape.fraction.optional(),
    }),
  )
  .or(empty.extend({ type: literal("recense:docs"), paths: FilePath.array() }));
export type ParentToFrame = typeof ParentToFrame._output;
