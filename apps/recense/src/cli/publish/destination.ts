import {
  AGENT_NOTE_QUOTES_FEATURE,
  DIFF_IMAGES_FEATURE,
  diffImageBlobs,
  FLAGGED_TEXT_SIDE_FEATURE,
  isPdfPath,
  KEEP_RETIRED_FEATURE,
  MEDIA_PINS_FEATURE,
  NEEDS_YOU_OPTIONS_FEATURE,
  NEWS_TARGETS_FEATURE,
  type PublishRequest,
  plural,
  QUESTIONS_FEATURE,
  RESOURCES_FEATURE,
  type WriteupInput,
  writeupIsEmpty,
} from "@recense/contract";
import { VERSION } from "../../version.ts";
import { escapeReference } from "../escape.ts";
import { CliError } from "../http.ts";
import { requireAgentTags } from "../tag-options.ts";
import type { BlobSource } from "./upload.ts";

export function newsTargetIndex(items: WriteupInput["newInRevision"]) {
  return items?.findIndex((item) => item.doc !== undefined || item.thread !== undefined) ?? -1;
}

function withoutFlaggedTextSide(file: PublishRequest["files"][number]): PublishRequest["files"][number] {
  if (file.role !== "diff" || file.flag === null || (file.oldBlob === null && file.newBlob === null)) return file;
  return {
    ...file,
    oldHash: file.oldHash ?? file.oldBlob,
    newHash: file.newHash ?? null,
    oldBlob: null,
    newBlob: null,
  };
}

export function publishForDestination(
  request: PublishRequest,
  blobs: Map<string, BlobSource>,
  features: readonly string[],
  warn: (line: string) => void = (line) => process.stderr.write(line),
): { request: PublishRequest; blobs: Map<string, BlobSource> } {
  if (request.keepRetired && !features.includes(KEEP_RETIRED_FEATURE))
    throw new CliError(`Update the recense server to ${VERSION} to publish with --keep-retired.`);
  if (request.files.some((f) => f.role === "questions") && !features.includes(QUESTIONS_FEATURE))
    throw new CliError(`Update the recense server to ${VERSION} to publish questions.`);
  if (request.tags?.length) requireAgentTags(features);
  if (!features.includes(NEWS_TARGETS_FEATURE)) {
    const index = newsTargetIndex(request.writeup.newInRevision);
    if (index >= 0)
      throw new CliError(
        `writeup.newInRevision.${index}: the recense server needs an update to jump to a doc or a thread.`,
      );
  }
  if (!features.includes(AGENT_NOTE_QUOTES_FEATURE)) {
    for (const file of request.files) {
      const index = file.notes?.findIndex((note) => note.quote !== undefined) ?? -1;
      if (index >= 0)
        throw new CliError(
          `Agent note ${index} in ${escapeReference(file.path)}: the recense server needs an update to place note quotes.`,
        );
    }
  }
  let files = request.files;
  if (!features.includes(RESOURCES_FEATURE)) {
    files = files.filter((f) => !(f.role === "asset" && f.parent === undefined && isPdfPath(f.path)));
    const dropped = request.files.length - files.length;
    if (dropped) {
      if (!files.length && writeupIsEmpty(request.writeup))
        throw new CliError(`Update the recense server to ${VERSION} to publish a PDF.`);
      warn(`${dropped} ${plural(dropped, "PDF")} left out: the recense server needs an update`.concat("\n"));
    } else files = request.files;
  }
  if (!features.includes(DIFF_IMAGES_FEATURE) && files.some((f) => f.image))
    files = files.map(({ image: _image, ...file }) => file);
  if (!features.includes(FLAGGED_TEXT_SIDE_FEATURE)) {
    const compatible = files.map(withoutFlaggedTextSide);
    if (compatible.some((file, i) => file !== files[i])) files = compatible;
  }
  let destination = request;
  if (request.mediaPins && !features.includes(MEDIA_PINS_FEATURE)) {
    const { mediaPins, ...withoutPins } = request;
    destination = withoutPins;
    if (mediaPins.length) warn("pins left out: the recense server needs an update\n");
  }
  const rows = request.writeup.needsYou;
  if (!features.includes(NEEDS_YOU_OPTIONS_FEATURE) && rows?.some((row) => row.options)) {
    const needsYou = rows.map(({ options: _options, ...row }) => row);
    destination = { ...destination, writeup: { ...destination.writeup, needsYou } };
    warn("options on Needs you rows left out, so no answer picks one: the recense server needs an update\n");
  }
  if (files === request.files) return { request: destination, blobs };
  const referenced = new Set(files.flatMap((file) => [file.oldBlob, file.newBlob, ...diffImageBlobs(file.image)]));
  return { request: { ...destination, files }, blobs: new Map([...blobs].filter(([hash]) => referenced.has(hash))) };
}
