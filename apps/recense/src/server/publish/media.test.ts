import { IMAGE_EXTENSIONS, VIDEO_EXTENSIONS } from "@recense/contract";
import { expect, test } from "vitest";
import { IMAGE_TYPES, MEDIA_TYPES, RECORDING_TYPES } from "../media.ts";
import { mediaType } from "./media.ts";

test("media types come from an own-property extension map", () => {
  expect(mediaType("page.HTML")).toBe("text/html");
  expect(mediaType("asset.svg")).toBe("image/svg+xml");
  for (const extension of ["__proto__", "constructor", "toString", "unknown"])
    expect(mediaType(`file.${extension}`)).toBe("text/plain");
});

test("the app origin allows only the reviewed image, recording and PDF types", () => {
  expect(MEDIA_TYPES).toEqual([
    "image/png",
    "image/jpeg",
    "image/gif",
    "image/webp",
    "image/avif",
    "video/mp4",
    "video/webm",
    "application/pdf",
  ]);
});

test("storage accounts for every writeup image and recording extension", () => {
  for (const ext of IMAGE_EXTENSIONS) expect(IMAGE_TYPES).toContain(mediaType(`asset.${ext}`));
  for (const ext of VIDEO_EXTENSIONS) expect(RECORDING_TYPES).toContain(mediaType(`asset.${ext}`));
});
