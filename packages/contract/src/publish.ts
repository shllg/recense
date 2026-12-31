import { z } from "zod";
import { AgentNotes, validateAgentNotes } from "./agent-note.ts";
import { DiffImage, diffImageType } from "./diff-image.ts";
import { DocTitle, DocView, fileNamespace, isRenderedHtmlDoc, isRenderedMarkdownDoc, validateDocView } from "./doc.ts";
import { LIMITS } from "./limits.ts";
import { PublishMeta } from "./links.ts";
import {
  hasMediaExtension,
  IMAGE_EXTENSIONS,
  isPdfPath,
  MEDIA_EXTENSIONS,
  mediaExtension,
  PublishManifest,
  validateNewInRevisionTargets,
  validateQuestionFileCount,
  validateQuestionFilePath,
  WriteupInput,
} from "./manifest.ts";
import { MediaPinsEntry } from "./media-pins.ts";
import { FileFlag, FilePath, FileRole, FileStatus, OTHER_TOPIC, TopicMeta, TopicSlug } from "./review.ts";

export const ASSET_EXTENSIONS = new Set(
  "js mjs css png jpg jpeg gif svg webp avif ico bmp woff woff2 ttf otf mp4 webm ogg mp3 wav m4a".split(" "),
);

// The manifest module defines the set so it can validate `media` without importing this module.
export { MEDIA_EXTENSIONS };

export const Sha256 = z
  .string()
  .length(64)
  .regex(/^[0-9a-f]{64}$/);
export const FLAGGED_TEXT_SIDE_FEATURE = "flagged-text-side";
export const KEEP_RETIRED_FEATURE = "keep-retired";

export const PublishFile = z
  .object({
    path: FilePath,
    title: DocTitle.optional(),
    view: DocView.optional(),
    oldPath: FilePath.nullable(),
    role: FileRole,
    status: FileStatus.optional(),
    topic: TopicSlug.optional(),
    oldBlob: Sha256.nullable(),
    newBlob: Sha256.nullable(),
    oldHash: Sha256.nullable().optional(),
    newHash: Sha256.nullable().optional(),
    flag: FileFlag.nullable(),
    parent: FilePath.optional(),
    assets: z.array(FilePath).max(LIMITS.filesPerRevision).optional(),
    notes: AgentNotes.optional(),
    image: DiffImage.optional(),
  })
  .superRefine(validateDocView)
  .superRefine(validateQuestionFilePath)
  .superRefine((file, ctx) => {
    if (file.role !== "questions") return;
    for (const field of [
      "parent",
      "assets",
      "image",
      "flag",
      "status",
      "oldPath",
      "oldBlob",
      "oldHash",
      "newHash",
    ] as const) {
      if (file[field] != null)
        ctx.addIssue({ code: "custom", path: [field], message: `questions files cannot have ${field}` });
    }
    if (!file.newBlob)
      ctx.addIssue({ code: "custom", path: ["newBlob"], message: "questions files require a new blob" });
  })
  .refine((file) => file.role === "doc" || file.title === undefined, {
    path: ["title"],
    message: "only doc files have titles",
  })
  .refine((file) => file.role === "diff" || file.notes === undefined, {
    path: ["notes"],
    message: "only diff files have agent notes",
  });
export type PublishFile = z.infer<typeof PublishFile>;
export const PublishRequest = z
  .object({
    tags: PublishManifest.shape.tags,
    reviewId: z.uuid().optional(),
    keepRetired: z.literal(true).optional(),
    reviewKey: Sha256,
    repo: z.object({ key: Sha256, name: z.string().min(1).max(LIMITS.titleChars) }).nullable(),
    branch: z.string().min(1).max(LIMITS.pathChars).nullable(),
    title: PublishManifest.shape.title,
    base: PublishManifest.shape.base.unwrap().nullable(),
    head: PublishManifest.shape.head.unwrap().nullable(),
    main: PublishManifest.shape.main,
    topics: z.array(TopicMeta).max(LIMITS.topicsPerReview + 1),
    writeup: WriteupInput,
    mediaPins: z.array(MediaPinsEntry).max(LIMITS.mediaPerRevision).optional(),
    ...PublishMeta.shape,
    intentReview: z.uuid().optional(),
    files: z.array(PublishFile).max(LIMITS.filesPerRevision),
  })
  .superRefine((request, ctx) => {
    if (request.intentReview !== undefined && request.writeup.deviations === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["writeup", "deviations"],
        message: "deviations is required with intentReview",
      });
    } else if (request.writeup.deviations !== undefined && request.intentReview === undefined) {
      ctx.addIssue({ code: "custom", path: ["intentReview"], message: "intentReview is required with deviations" });
    }
    if (request.reviewId !== undefined && request.reviewId === request.intentReview) {
      ctx.addIssue({ code: "custom", path: ["intentReview"], message: "a review cannot be its own intent review" });
    }
    validateQuestionFileCount(request.files, ctx);
    validateAgentNotes(request.files, ctx);
    if (
      request.main !== undefined &&
      request.main !== "writeup" &&
      !request.files.some((file) => file.role === "doc" && file.path === request.main)
    ) {
      ctx.addIssue({ code: "custom", path: ["main"], message: "main is not a doc of this revision" });
    }
    const issue = (message: string) => ctx.addIssue({ code: "custom", message });
    if ((request.base === null) !== (request.head === null)) issue("base and head must be supplied together");
    const topics = new Set(request.topics.map((topic) => topic.slug));
    if (topics.size !== request.topics.length) issue("duplicate topic slug");
    if (request.topics.filter((t) => t.slug !== OTHER_TOPIC.slug).length > LIMITS.topicsPerReview)
      issue("too many topics");
    const other = request.topics.find((t) => t.slug === OTHER_TOPIC.slug);
    if (other && (other.importance !== 100 || other.title !== OTHER_TOPIC.title || request.topics.at(-1) !== other))
      issue("Other changes must rank last");
    const keys = new Set(request.files.map((file) => `${fileNamespace(file)}:${file.path}`));
    const paths = new Map(
      request.files.filter((file) => fileNamespace(file) === "doc").map((file) => [file.path, file]),
    );
    if (keys.size !== request.files.length) issue("duplicate file path in namespace");
    const pinned = new Set<string>();
    for (const [index, { path }] of (request.mediaPins ?? []).entries()) {
      const file = paths.get(path);
      if (
        pinned.has(path) ||
        file?.role !== "asset" ||
        file.parent !== undefined ||
        !IMAGE_EXTENSIONS.has(mediaExtension(path))
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["mediaPins", index, "path"],
          message: "pins name a media image of this revision",
        });
      }
      pinned.add(path);
    }
    const htmlAssets = new Set(request.files.filter(isRenderedHtmlDoc).flatMap((file) => file.assets ?? []));
    const docPaths = new Set(request.files.filter((file) => file.role === "doc").map((file) => file.path));
    let resourceCount = 0;
    let mediaCount = 0;
    for (const file of request.files) {
      if (file.image) {
        if (file.role !== "diff") issue("only diff files have image sides");
        if (!file.status) issue("image sides require a file status");
        if ((file.image.old === null) !== (file.status === "added")) issue("only an added image has no old side");
        if ((file.image.new === null) !== (file.status === "deleted")) issue("only a deleted image has no new side");
        if (file.image.old && !diffImageType(file.oldPath ?? file.path)) issue("unsupported old image extension");
        if (file.image.new && !diffImageType(file.path)) issue("unsupported new image extension");
        for (const side of ["old", "new"] as const) {
          const image = file.image[side];
          const text = side === "old" ? file.oldBlob : file.newBlob;
          if (text && image && (!("blob" in image) || image.blob !== text))
            issue(`the ${side} image must use the same blob as its text`);
        }
      }
      if (file.topic && !topics.has(file.topic)) issue("file topic is not declared");
      const markdown = isRenderedMarkdownDoc(file);
      if (isRenderedHtmlDoc(file) || markdown) {
        if (!markdown && !file.assets) issue("HTML docs must list their assets");
        const folder = file.path.slice(0, file.path.lastIndexOf("/") + 1);
        if (file.assets && new Set(file.assets).size !== file.assets.length) issue("duplicate doc asset reference");
        for (const path of file.assets ?? []) {
          if (paths.get(path)?.role !== "asset" || !path.startsWith(folder))
            issue("doc assets must be request assets inside the doc folder");
          if (markdown && (!hasMediaExtension(path) || path.split("/").some((part) => part.startsWith("."))))
            issue("Markdown assets must be visible images or recordings (MP4 or WebM)");
        }
      } else if (file.assets !== undefined) issue("only rendered docs list assets");
      if (file.role === "asset" && file.parent === undefined) {
        const pdf = isPdfPath(file.path);
        if (docPaths.has(file.path)) issue("media path is already a doc");
        if (pdf) resourceCount++;
        else mediaCount++;
        if ((!pdf && !hasMediaExtension(file.path)) || file.path.split("/").some((part) => part.startsWith(".")))
          issue("media must be a visible image, recording (MP4 or WebM), or PDF");
        if (file.path.includes(":")) issue("media path must not contain a colon");
        if (file.topic !== undefined || file.assets !== undefined || file.notes !== undefined)
          issue("media has no topic, assets or notes");
        if (htmlAssets.has(file.path)) issue("media is already a doc asset");
      } else if (file.role === "asset") {
        const parent = file.parent ? paths.get(file.parent) : undefined;
        if (!parent || (!isRenderedHtmlDoc(parent) && !isRenderedMarkdownDoc(parent)))
          issue("asset parent must be a rendered HTML or Markdown doc");
        const folder = parent?.path.slice(0, parent.path.lastIndexOf("/") + 1);
        const allowed =
          parent && isRenderedMarkdownDoc(parent)
            ? hasMediaExtension(file.path)
            : ASSET_EXTENSIONS.has(mediaExtension(file.path));
        if (
          !allowed ||
          folder === undefined ||
          !file.path.startsWith(folder) ||
          file.path.split("/").some((part) => part.startsWith("."))
        )
          issue("asset must be a visible allowed file inside its parent folder");
      } else if (file.parent !== undefined) issue("only assets have a parent");
      if (
        file.role !== "diff" &&
        (file.oldBlob !== null || file.oldPath !== null || file.newBlob === null || file.flag !== null)
      )
        issue("non-diff files require one unflagged new blob");
      if ((file.oldHash || file.newHash) && (file.role !== "diff" || file.flag === null))
        issue("only flagged diff files carry side hashes");
      if (file.flag !== null) {
        if (
          (file.status === "added" && (file.oldBlob || file.oldHash)) ||
          (file.status === "deleted" && (file.newBlob || file.newHash))
        )
          issue("a flagged file carries nothing on a missing side");
        const hidesOld = file.status !== "added" && file.oldBlob === null;
        const hidesNew = file.status !== "deleted" && file.newBlob === null;
        if (!hidesOld && !hidesNew) issue("a flagged file hides at least one side");
        if ((file.oldBlob && file.oldHash) || (file.newBlob && file.newHash))
          issue("a side carries a blob or a hash, not both");
      }
    }
    if (resourceCount > LIMITS.resourcesPerRevision) issue("too many resources");
    if (mediaCount > LIMITS.mediaPerRevision) issue("too many media files");
    for (const slug of Object.keys(request.writeup.topics))
      if (!topics.has(slug)) issue("writeup topic is not declared");
    validateNewInRevisionTargets(request.writeup.newInRevision, request.files, topics, ctx);
    for (const [index, item] of (request.writeup.needsYou ?? []).entries())
      if (item.topic !== undefined && !topics.has(item.topic))
        ctx.addIssue({
          code: "custom",
          path: ["writeup", "needsYou", index, "topic"],
          message: "needsYou topic is not declared",
        });
  });
export type PublishRequest = z.infer<typeof PublishRequest>;
