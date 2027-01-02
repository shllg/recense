import { z } from "zod";
import { AgentNotes, validateAgentNotes } from "./agent-note.ts";
import { DocTitle, DocView, docViewOf, fileNamespace, validateDocView } from "./doc.ts";
import { normalizeGlossaryForm, validGlossaryForm } from "./glossary-form.ts";
import { LIMITS } from "./limits.ts";
import { ManifestIssueRefs, PublishLinks, RepoUrl } from "./links.ts";
import { MediaPins } from "./media-pins.ts";
import { NEEDS_YOU_PATH } from "./needs-you.ts";
import { isPdfPath } from "./path-rules.ts";
import { isPlainWriteupLine } from "./plain-text.ts";
import { plainLine, type QuestionOption, QuestionOptions } from "./question-options.ts";
import { FileFlag, FilePath, FileRole, FileStatus, OTHER_TOPIC, TopicMeta, TopicSlug } from "./review.ts";
import { PublishTags } from "./tags.ts";
import { WriteupSectionKey } from "./writeup-sections.ts";

const encoder = new TextEncoder();
const markdown = z
  .string()
  .refine(
    (text) => encoder.encode(text).byteLength <= LIMITS.writeupSectionBytes,
    "writeup section exceeds the UTF-8 byte limit",
  );
const nonBlankMarkdown = markdown.refine((text) => /\S/.test(text), "must not be blank");

/** Accepted from older agents; shape and size are checked, never topic agreement, and it is never shown. */
export const ReviewVerdict = z
  .object({
    level: z.enum(["skim", "topics", "everything"]),
    topics: z.array(TopicSlug).min(1).max(LIMITS.topicsPerReview).optional(),
    reason: nonBlankMarkdown,
  })
  .superRefine((review, ctx) => {
    if (review.level === "topics" && review.topics === undefined) {
      ctx.addIssue({ code: "custom", path: ["topics"], message: "the topics level names one or more topics" });
    }
    if (review.level !== "topics" && review.topics !== undefined) {
      ctx.addIssue({ code: "custom", path: ["topics"], message: "only the topics level names topics" });
    }
    const seen = new Set<string>();
    for (const [index, slug] of (review.topics ?? []).entries()) {
      if (seen.has(slug)) {
        ctx.addIssue({ code: "custom", path: ["topics", index], message: "duplicate topic slug" });
      }
      seen.add(slug);
    }
  });
export type ReviewVerdict = z.infer<typeof ReviewVerdict>;

export { normalizeGlossaryForm } from "./glossary-form.ts";
export const GlossaryForm = z
  .string()
  .min(1)
  .max(LIMITS.glossaryTermChars)
  .superRefine((text, ctx) => {
    validGlossaryForm(text, (message) => ctx.addIssue({ code: "custom", message }));
  });

export const GlossaryEntry = z.object({
  term: GlossaryForm,
  definition: z
    .string()
    .min(1)
    .max(LIMITS.glossaryDefinitionChars)
    .refine((text) => /\S/.test(text), "glossary definition must not be blank"),
  aliases: z.array(GlossaryForm).max(LIMITS.glossaryAliases).optional(),
});
export type GlossaryEntry = z.infer<typeof GlossaryEntry>;

export const Glossary = z
  .array(GlossaryEntry)
  .max(LIMITS.glossaryTerms)
  .superRefine((entries, ctx) => {
    const seen = new Set<string>();
    for (const [index, entry] of entries.entries()) {
      for (const [formIndex, form] of [entry.term, ...(entry.aliases ?? [])].entries()) {
        const key = normalizeGlossaryForm(form).toLowerCase();
        if (seen.has(key))
          ctx.addIssue({
            code: "custom",
            path: formIndex === 0 ? [index, "term"] : [index, "aliases", formIndex - 1],
            message: "duplicate glossary term",
          });
        seen.add(key);
      }
    }
  });
export type Glossary = z.infer<typeof Glossary>;

export const WriteupArea = z
  .string()
  .min(1)
  .max(LIMITS.areaChars)
  .refine((text) => /\S/.test(text), "area must not be blank")
  .refine((text) => text.isWellFormed(), "area must be well-formed UTF-16")
  .refine(isPlainWriteupLine, "area must be plain visible text");
export type WriteupArea = z.infer<typeof WriteupArea>;

export const NEWS_TARGETS_FEATURE = "news-targets";
export const NewInRevisionSection = WriteupSectionKey.exclude(["newInRevision", "needsYou", "review"]);
export type NewInRevisionSection = z.infer<typeof NewInRevisionSection>;

export const NewInRevisionItem = z
  .object({
    text: z
      .string()
      .min(1)
      .max(LIMITS.newInRevisionChars)
      .refine((text) => /\S/.test(text), "newInRevision text must not be blank")
      .refine((text) => text.isWellFormed(), "newInRevision text must be well-formed UTF-16")
      .refine((text) => !/[\r\n\u2028\u2029]/u.test(text), "newInRevision text must be one line"),
    topic: TopicSlug.optional(),
    section: NewInRevisionSection.optional(),
    doc: FilePath.refine(
      (path) => !/[<>\u2028\u2029]/u.test(path),
      "expected a one-line doc path without markup",
    ).optional(),
    thread: z.uuid().optional(),
    quote: z
      .string()
      .min(1)
      .max(LIMITS.newInRevisionQuoteChars)
      .refine((quote) => /\S/.test(quote), "newInRevision quote must not be blank")
      .refine((quote) => /[^\s\p{White_Space}*_`]/u.test(quote), "newInRevision quote must contain text")
      .refine((quote) => quote.isWellFormed(), "newInRevision quote must be well-formed UTF-16")
      .refine((quote) => !/[\r\n\u2028\u2029]/u.test(quote), "newInRevision quote must be one line")
      .optional(),
  })
  .refine((item) => item.topic === undefined || item.section === undefined, {
    path: ["section"],
    message: "a newInRevision item names a topic or a section, not both",
  })
  .refine((item) => item.thread === undefined || item.doc === undefined, {
    path: ["thread"],
    message: "a newInRevision item names a doc or a thread, not both",
  })
  .refine((item) => item.doc === undefined || item.quote !== undefined, {
    path: ["quote"],
    message: "a newInRevision doc line needs a quote",
  })
  .refine((item) => item.thread === undefined || item.quote === undefined, {
    path: ["quote"],
    message: "a newInRevision thread line takes no quote",
  });
export type NewInRevisionItem = z.infer<typeof NewInRevisionItem>;

export function validateNewInRevisionTargets(
  items: NewInRevisionItem[] | undefined,
  files: { role: string; path: string }[],
  topics: ReadonlySet<string>,
  ctx: z.RefinementCtx,
) {
  for (const [index, item] of (items ?? []).entries()) {
    if (item.topic !== undefined && !topics.has(item.topic)) {
      ctx.addIssue({
        code: "custom",
        path: ["writeup", "newInRevision", index, "topic"],
        message: "newInRevision topic is not declared",
      });
    }
    if (item.doc !== undefined && !files.some((file) => file.role === "doc" && file.path === item.doc)) {
      ctx.addIssue({
        code: "custom",
        path: ["writeup", "newInRevision", index, "doc"],
        message: "newInRevision doc is not a doc in this revision",
      });
    }
  }
}

export const NeedsYouKind = z.enum(["decide", "accept", "confirm-drift", "answer"]);
export type NeedsYouKind = z.infer<typeof NeedsYouKind>;

export const NeedsYouPrompt = z.object({
  kind: NeedsYouKind,
  text: plainLine(LIMITS.needsYouChars),
});
export function validateNeedsYouOptions(row: { kind: NeedsYouKind; options?: QuestionOption[] }, ctx: z.RefinementCtx) {
  if (row.options && row.kind !== "decide")
    ctx.addIssue({ code: "custom", path: ["options"], message: "only decide rows take options" });
  // Older tabs send thumb ids without ever showing these labels.
  for (const [index, { id }] of (row.options ?? []).entries())
    if (id === "yes" || id === "no")
      ctx.addIssue({
        code: "custom",
        path: ["options", index, "id"],
        message: "yes and no are reserved for Accept and Decline",
      });
}

export const NeedsYouItem = NeedsYouPrompt.extend({
  topic: TopicSlug.optional(),
  options: QuestionOptions,
}).superRefine(validateNeedsYouOptions);
export type NeedsYouItem = z.infer<typeof NeedsYouItem>;

export function validateNeedsYouTopics(
  items: NeedsYouItem[] | undefined,
  topics: ReadonlySet<string>,
  ctx: z.RefinementCtx,
) {
  for (const [index, item] of (items ?? []).entries()) {
    if (item.topic !== undefined && !topics.has(item.topic)) {
      ctx.addIssue({
        code: "custom",
        path: ["writeup", "needsYou", index, "topic"],
        message: "needsYou topic is not declared",
      });
    }
  }
}

export const CheckedKind = z.enum(["ran", "read", "reasoned"]);
export type CheckedKind = z.infer<typeof CheckedKind>;

export const CheckedItem = z.object({ kind: CheckedKind, text: nonBlankMarkdown });
export type CheckedItem = z.infer<typeof CheckedItem>;

export const CheckedList = z
  .array(CheckedItem)
  .min(1, "at least 1 item")
  .max(LIMITS.checkedItems, `at most ${LIMITS.checkedItems} checked items`)
  .refine(
    (items) =>
      items.reduce((bytes, item) => bytes + encoder.encode(item.text).byteLength, 0) <= LIMITS.writeupSectionBytes,
    "writeup section exceeds the UTF-8 byte limit",
  );
export type CheckedList = z.infer<typeof CheckedList>;

const writeupInput = z.object({
  overview: markdown,
  tldr: markdown,
  whyItMatters: nonBlankMarkdown.optional(),
  newInRevision: z.array(NewInRevisionItem).max(LIMITS.newInRevisionItems, "at most 12 newInRevision items").optional(),
  needsYou: z
    .array(NeedsYouItem)
    .max(LIMITS.needsYouItems, `at most ${LIMITS.needsYouItems} needsYou items`)
    .optional(),
  area: WriteupArea.optional(),
  review: ReviewVerdict.optional(),
  checked: z.union([nonBlankMarkdown, CheckedList]).optional(),
  notChecked: nonBlankMarkdown.optional(),
  outOfScope: markdown.optional(),
  whereToLook: markdown.optional(),
  context: markdown.optional(),
  deviations: nonBlankMarkdown.optional(),
  decisions: markdown.nullable(),
  glossary: z.union([markdown, Glossary]).optional(),
  topics: z
    .record(TopicSlug, z.object({ why: markdown, example: markdown.optional(), body: markdown.optional() }))
    .refine((topics) => Object.keys(topics).length <= LIMITS.topicsPerReview, "too many writeup topics")
    .transform((topics) => Object.assign(Object.create(null) as typeof topics, topics)),
});
export type WriteupInput = z.infer<typeof writeupInput>;

export const WriteupInput = writeupInput.refine((writeup) => {
  return (
    writeupMarkdown(writeup).reduce<number>((bytes, section) => bytes + encoder.encode(section ?? "").byteLength, 0) <=
    LIMITS.writeupBytes
  );
}, "writeup exceeds the total UTF-8 byte limit");

export function writeupMarkdown(writeup: WriteupInput): (string | null | undefined)[] {
  const labels = Array.isArray(writeup.glossary)
    ? writeup.glossary.flatMap((entry) => [entry.term, ...(entry.aliases ?? [])])
    : [];
  return [...shownWriteupMarkdown(writeup), ...labels, writeup.review?.reason];
}

/** True when no shown writeup text has non-whitespace content; the hidden verdict reason counts only toward byte limits. */
export function writeupIsEmpty(writeup: WriteupInput): boolean {
  return shownWriteupMarkdown(writeup).every((section) => !section?.trim());
}

export function needsYouCount(writeup: WriteupInput): number | null {
  return writeup.needsYou === undefined ? null : writeup.needsYou.length;
}

export function shownWriteupMarkdown(writeup: WriteupInput): (string | null | undefined)[] {
  return [
    writeup.overview,
    writeup.tldr,
    ...(writeup.whyItMatters !== undefined ? [writeup.whyItMatters] : []),
    ...(writeup.newInRevision ?? []).map((item) => item.text),
    ...(writeup.needsYou ?? []).map((item) => item.text),
    ...(Array.isArray(writeup.checked) ? writeup.checked.map((item) => item.text) : [writeup.checked]),
    writeup.notChecked,
    writeup.outOfScope,
    writeup.whereToLook,
    writeup.context,
    writeup.deviations,
    writeup.decisions,
    ...(Array.isArray(writeup.glossary) ? writeup.glossary.map((entry) => entry.definition) : [writeup.glossary]),
    ...Object.values(writeup.topics).flatMap((topic) => [topic.why, topic.example, topic.body]),
  ];
}

const commit = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/, "expected a full commit hash");
export const PreparedDoc = z.enum(["included", "deleted", "differs-from-head", "refused"]);
export type PreparedDoc = z.infer<typeof PreparedDoc>;

const lineCount = z.number().int().nonnegative().max(LIMITS.diffSideBytes);
export const PreparedFile = z
  .object({
    status: FileStatus,
    oldPath: FilePath.optional(),
    added: lineCount.optional(),
    removed: lineCount.optional(),
    flag: FileFlag.optional(),
    lockfile: z.literal(true).optional(),
    doc: PreparedDoc.optional(),
    docRefusal: z
      .string()
      .min(1)
      .max(LIMITS.errorMessageChars)
      .regex(/^[^\r\n\v\f\u0085\u2028\u2029]+$/u)
      .optional(),
  })
  .refine((file) => file.docRefusal === undefined || file.doc === "refused", {
    path: ["docRefusal"],
    message: "only a refused doc has a refusal reason",
  });
export type PreparedFile = z.infer<typeof PreparedFile>;

const source = z
  .string()
  .min(1)
  .max(LIMITS.pathChars)
  .refine((path) => path.isWellFormed(), "source must be well-formed UTF-16")
  .refine(
    (path) => !Array.from(path).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127),
    "source must not contain control characters",
  );

/** Types a writeup or Markdown doc may embed. SVG is a scriptable document. */
export const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "avif"]);
export const VIDEO_EXTENSIONS = new Set(["mp4", "webm"]);
export const MEDIA_EXTENSIONS = new Set([...IMAGE_EXTENSIONS, ...VIDEO_EXTENSIONS]);

export function mediaExtension(path: string): string {
  return path.split(".").at(-1)?.toLowerCase() ?? "";
}

export const RESOURCES_FEATURE = "pdf-resources";
export const PDF_HEAD_BYTES = 1024;

export { isPdfPath };

export function pdfSignatureError(head: Uint8Array): string | undefined {
  if (!String.fromCharCode(...head.subarray(0, PDF_HEAD_BYTES)).includes("%PDF-")) return "resource is not a PDF";
}

export function isBareRecordingPath(path: string): boolean {
  const filename = path.slice(path.lastIndexOf("/") + 1);
  return VIDEO_EXTENSIONS.has(filename.toLowerCase());
}

export function hasMediaExtension(path: string): boolean {
  // Historical reviews can use a bare image extension as the whole path.
  return MEDIA_EXTENSIONS.has(mediaExtension(path)) && !isBareRecordingPath(path);
}

export const RECORDING_HEAD_BYTES = 1024;
const mp4MajorBrands = new Set([
  "isom",
  "iso2",
  "iso3",
  "iso4",
  "iso5",
  "iso6",
  "iso7",
  "iso8",
  "iso9",
  "mp41",
  "mp42",
  "avc1",
  "M4V ",
  "M4VH",
  "M4VP",
  "dash",
]);

/** An EBML ID keeps its width marker. A size drops it and reserves the all-ones value. */
function ebmlVint(bytes: Uint8Array, offset: number, kind: "id" | "size") {
  const first = bytes[offset];
  if (!first) return;
  let marker = 0x80;
  let width = 1;
  while (first < marker) {
    marker /= 2;
    width++;
  }
  const next = offset + width;
  if (next > bytes.length || (kind === "id" && width > 4)) return;
  let value = kind === "id" ? first : first - marker;
  let unknownSize = kind === "size" && value === marker - 1;
  for (const byte of bytes.subarray(offset + 1, next)) {
    value = value * 256 + byte;
    unknownSize &&= byte === 0xff;
  }
  if (!unknownSize) return { value, next };
}

function webmDocType(head: Uint8Array): string | undefined {
  const headerSize = ebmlVint(head, 4, "size");
  if (!headerSize || headerSize.value > head.length - headerSize.next) return;
  const header = head.subarray(headerSize.next, headerSize.next + headerSize.value);
  let offset = 0;
  while (offset < header.length) {
    const id = ebmlVint(header, offset, "id");
    if (!id) return;
    const size = ebmlVint(header, id.next, "size");
    if (!size || size.value > header.length - size.next) return;
    offset = size.next + size.value;
    if (id.value === 0x4282) {
      let end = offset;
      while (end > size.next && header[end - 1] === 0) end--;
      return String.fromCharCode(...header.subarray(size.next, end));
    }
  }
}

const mp4Error = "media is not an MP4 recording";
const webmError = "media is not a WebM recording";

/** Hub import keeps the container check for revisions published before the major brand and DocType rule. */
export function recordingContainerError(extension: string, head: Uint8Array): string | undefined {
  if (extension === "mp4" && String.fromCharCode(...head.subarray(4, 8)) !== "ftyp") return mp4Error;
  if (extension === "webm" && (head[0] !== 0x1a || head[1] !== 0x45 || head[2] !== 0xdf || head[3] !== 0xa3))
    return webmError;
}

/** Publish checks the container and the MP4 major brand or WebM DocType within the first 1024 bytes. */
export function recordingSignatureError(extension: string, head: Uint8Array): string | undefined {
  const bytes = head.subarray(0, RECORDING_HEAD_BYTES);
  const containerError = recordingContainerError(extension, bytes);
  if (containerError) return containerError;
  if (extension === "mp4") {
    const boxSize = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);
    const brandOffset = boxSize === 1 ? 16 : 8;
    if (bytes.length < brandOffset + 4) return mp4Error;
    const brand = String.fromCharCode(...bytes.subarray(brandOffset, brandOffset + 4));
    if (mp4MajorBrands.has(brand)) return;
    return /^[A-Za-z0-9 ]{4}$/.test(brand)
      ? `${mp4Error} (major brand "${brand}")`
      : `${mp4Error} (unknown major brand)`;
  }
  if (extension === "webm") {
    const docType = webmDocType(bytes);
    if (docType === "webm") return;
    return docType && /^[A-Za-z0-9_-]{1,32}$/.test(docType) ? `${webmError} (DocType "${docType}")` : webmError;
  }
}

export function validateQuestionFilePath(file: { role: string; path: string }, ctx: z.RefinementCtx) {
  if (file.role === "questions" && file.path === NEEDS_YOU_PATH)
    ctx.addIssue({ code: "custom", path: ["path"], message: "path reserved for Needs you questions" });
}

export function validateQuestionFileCount(files: { role: string }[], ctx: z.RefinementCtx) {
  const first = files.findIndex((file) => file.role === "questions");
  if (first < 0) return;
  for (let i = first + 1; i < files.length; i++) {
    if (files[i]?.role === "questions")
      ctx.addIssue({ code: "custom", path: ["files", i, "role"], message: "at most one questions file per revision" });
  }
}

// The publish request shares the fields, but only manifest readers need the file checks.
export const manifestFields = {
  tags: PublishTags.optional(),
  title: z
    .string()
    .min(1)
    .max(LIMITS.titleChars)
    .refine((title) => /\S/.test(title), "title must not be blank"),
  base: commit.optional(),
  head: z.union([commit, z.literal("worktree")]).optional(),
  main: z.union([z.literal("writeup"), FilePath]).optional(),
};

export const PublishManifest = /* @__PURE__ */ z
  .object({
    tags: manifestFields.tags,
    version: z.literal(1),
    title: manifestFields.title,
    base: manifestFields.base,
    head: manifestFields.head,
    main: manifestFields.main,
    topics: z.array(TopicMeta).max(LIMITS.topicsPerReview),
    files: z
      .array(
        z
          .object({
            path: FilePath,
            role: FileRole.exclude(["asset"]),
            topic: TopicSlug.optional(),
            source: source.optional(),
            title: DocTitle.optional(),
            view: DocView.optional(),
            notes: AgentNotes.optional(),
            prepared: PreparedFile.optional(),
          })
          .superRefine(validateDocView)
          .superRefine(validateQuestionFilePath)
          .refine((file) => file.role === "doc" || file.title === undefined, {
            path: ["title"],
            message: "only doc files have titles",
          })
          .refine((file) => file.role === "diff" || file.notes === undefined, {
            path: ["notes"],
            message: "only diff files have agent notes",
          })
          .refine((file) => file.role === "diff" || file.prepared === undefined, {
            path: ["prepared"],
            message: "only diff files have prepared facts",
          })
          .refine((file) => file.prepared?.doc === undefined || docViewOf({ path: file.path }) === "rendered", {
            path: ["prepared", "doc"],
            message: "only Markdown and HTML paths have a prepared doc result",
          }),
      )
      .max(LIMITS.filesPerRevision),
    resources: z
      .array(z.object({ path: FilePath, source: source.refine(isPdfPath, "source must be a PDF").optional() }))
      .max(LIMITS.resourcesPerRevision)
      .optional(),
    media: z
      .array(z.object({ path: FilePath, source: source.optional(), pins: MediaPins.optional() }))
      .max(LIMITS.mediaPerRevision)
      .optional(),
    writeup: WriteupInput,
    links: PublishLinks.optional(),
    issueRefs: ManifestIssueRefs.optional(),
    intentReview: z.uuid().optional(),
    // null opts out of the address the CLI derives from the remote. A string that is not
    // https://host/owner/name is dropped, and the CLI derives one instead.
    repoUrl: RepoUrl.nullable().optional().catch(undefined),
  })
  .superRefine((manifest, ctx) => {
    if (manifest.intentReview !== undefined && manifest.writeup.deviations === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["writeup", "deviations"],
        message: "deviations is required with intentReview",
      });
    } else if (manifest.writeup.deviations !== undefined && manifest.intentReview === undefined) {
      ctx.addIssue({ code: "custom", path: ["intentReview"], message: "intentReview is required with deviations" });
    }
    validateQuestionFileCount(manifest.files, ctx);
    validateAgentNotes(manifest.files, ctx);
    if (
      manifest.main !== undefined &&
      manifest.main !== "writeup" &&
      !manifest.files.some((file) => file.role === "doc" && file.path === manifest.main)
    ) {
      ctx.addIssue({ code: "custom", path: ["main"], message: "main is not a doc of this revision" });
    }
    if ((manifest.base === undefined) !== (manifest.head === undefined)) {
      ctx.addIssue({
        code: "custom",
        path: [manifest.base === undefined ? "base" : "head"],
        message: "base and head must be supplied together",
      });
    }
    const topics = new Set<string>();
    for (const [index, topic] of manifest.topics.entries()) {
      if (topic.slug === OTHER_TOPIC.slug) {
        ctx.addIssue({ code: "custom", path: ["topics", index, "slug"], message: "topic slug other is reserved" });
      }
      if (topics.has(topic.slug)) {
        ctx.addIssue({ code: "custom", path: ["topics", index, "slug"], message: "duplicate topic slug" });
      }
      topics.add(topic.slug);
    }
    validateNewInRevisionTargets(manifest.writeup.newInRevision, manifest.files, topics, ctx);
    validateNeedsYouTopics(manifest.writeup.needsYou, topics, ctx);
    const paths = new Set<string>();
    for (const [index, file] of manifest.files.entries()) {
      const key = `${fileNamespace(file)}:${file.path}`;
      if (paths.has(key)) {
        ctx.addIssue({ code: "custom", path: ["files", index, "path"], message: "duplicate file path" });
      }
      paths.add(key);
      if (file.topic !== undefined && !topics.has(file.topic)) {
        ctx.addIssue({ code: "custom", path: ["files", index, "topic"], message: "file topic is not declared" });
      }
    }
    const docPaths = new Set(manifest.files.filter((file) => file.role === "doc").map((file) => file.path));
    const mediaPaths = new Set<string>();
    for (const [index, item] of (manifest.media ?? []).entries()) {
      const issue = (message: string) => ctx.addIssue({ code: "custom", path: ["media", index, "path"], message });
      if (item.pins && VIDEO_EXTENSIONS.has(mediaExtension(item.path))) issue("pins apply only to images");
      if (!hasMediaExtension(item.path)) issue("media must be an image or a recording (MP4 or WebM)");
      if (item.path.split("/").some((part) => part.startsWith("."))) issue("media path must not be hidden");
      if (item.path.includes(":")) issue("media path must not contain a colon");
      if (mediaPaths.has(item.path)) issue("duplicate media path");
      mediaPaths.add(item.path);
      if (docPaths.has(item.path)) issue("media path is already a doc");
    }
    const resources = new Set<string>();
    for (const [index, item] of (manifest.resources ?? []).entries()) {
      const issue = (message: string) => ctx.addIssue({ code: "custom", path: ["resources", index, "path"], message });
      if (!isPdfPath(item.path)) issue("resource must be a PDF");
      if (item.path.split("/").some((part) => part.startsWith("."))) issue("resource path must not be hidden");
      if (item.path.includes(":")) issue("resource path must not contain a colon");
      if (docPaths.has(item.path) || mediaPaths.has(item.path)) issue("resource path is already a doc or media");
      if (resources.has(item.path)) issue("duplicate resource path");
      resources.add(item.path);
    }
    for (const slug of Object.keys(manifest.writeup.topics)) {
      if (!topics.has(slug)) {
        ctx.addIssue({ code: "custom", path: ["writeup", "topics", slug], message: "writeup topic is not declared" });
      }
    }
  });
export type PublishManifest = z.infer<typeof PublishManifest>;
