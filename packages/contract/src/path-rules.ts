import { FRAME_LIMITS } from "./frame-limits.ts";

export const PATH_SEGMENT_CHARS = 255;
export function isPdfPath(path: string): boolean {
  return path.toLowerCase().endsWith(".pdf");
}
export const wellFormedPath = (path: string) => path.isWellFormed();
export const boundedPathSegments = (path: string) => path.split("/").every((part) => part.length <= PATH_SEGMENT_CHARS);
export const relativeFilePath = (path: string) =>
  !path.startsWith("/") &&
  !/^[a-z]:/i.test(path) &&
  !path.includes("\\") &&
  !Array.from(path).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) &&
  !/[\u0080-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u206f\ufeff]/u.test(path) &&
  path
    .split("/")
    .every(
      (part) =>
        part !== "" &&
        part !== "." &&
        part !== ".." &&
        ![".git", "git~1"].includes(part.toLowerCase().replace(/[. ]+$/, "")),
    );

// Zod string length limits count Unicode code points.
export function withinCharacterLimit(value: string, limit: number) {
  return value.length <= limit || (value.length <= 2 * limit && Array.from(value).length <= limit);
}

export function isFilePath(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    withinCharacterLimit(value, FRAME_LIMITS.pathChars) &&
    wellFormedPath(value) &&
    boundedPathSegments(value) &&
    relativeFilePath(value)
  );
}
